"""Attended two-host synthetic watchdog drill. The reader never writes to the shared run."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import subprocess
import os
from pathlib import Path
import secrets
import socket
import sys
from tempfile import TemporaryDirectory
import time
from uuid import UUID

import btc_archive_monitor as monitor


def utc():
    return monitor.now_utc().isoformat()


def emit(stream, run, event, **fields):
    row = dict(runId=run.name, host=socket.gethostname(), at=utc(), event=event, synthetic=True, **fields)
    stream.write(json.dumps(row, separators=(",", ":")) + "\n")
    stream.flush()
    os.fsync(stream.fileno())


def replace_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, separators=(",", ":")), encoding="utf-8")
    # A simultaneous Windows reader can briefly deny rename.
    for attempt in range(6):
        try:
            temp.replace(path)
            return
        except PermissionError:
            if attempt == 5:
                raise
            time.sleep(0.05)


def watchdog(run, local, stop):
    with (run / "watchdog.jsonl").open("x", encoding="utf-8") as log:
        tick = 0
        while not stop.exists():
            tick += 1
            stamp = utc()
            counts = dict.fromkeys(monitor.COUNTERS, 0)
            counts["accepted"] = tick
            watch = dict(schema="algory-btc-archive-watch-v1", runId=run.name,
                         state="healthy", recorderState="recording", watching=True, stopReason=None,
                         diskReplayVerified=False, checkedAt=stamp, heartbeatAt=stamp, counts=counts,
                         sourceSha256=hashlib.sha256(f"{run.name}:{tick}".encode()).hexdigest(),
                         ordersAuthorized=False, executionQualified=False)
            replace_json(local / "watch.json", watch)
            emit(log, run, "synthetic-watchdog-tick", tick=tick)
            time.sleep(2)


def publisher(run, local, stop):
    while not stop.exists():
        try:
            watch = monitor.watchdog_fields(monitor.file_json(local / "watch.json")[0], run.name)
        except FileNotFoundError:
            time.sleep(0.1)
            continue
        replace_json(run / "mirror.json", dict(schema=monitor.MIRROR_SCHEMA, runId=run.name,
                                               publishedAt=utc(), watch=watch))
        time.sleep(2)


@contextmanager
def running(worker, run, local):
    stop = local / (worker.__name__ + ".stop")
    stop.unlink(missing_ok=True)
    process = subprocess.Popen([sys.executable, "-B", __file__, "_worker", str(run),
                                worker.__name__, str(local)], stdin=subprocess.DEVNULL)
    try:
        yield process
    finally:
        stop.touch()
        try:
            status = process.wait(8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise RuntimeError(f"{worker.__name__} did not stop normally")
        if status:
            raise RuntimeError(f"{worker.__name__} exited {status}")


def source(run):
    run.mkdir()  # Require a new, empty run; never reuse old evidence.
    with TemporaryDirectory() as scratch, (run / "source.jsonl").open("x", encoding="utf-8") as log:
        local = Path(scratch)
        with running(watchdog, run, local) as watcher:
            with running(publisher, run, local) as first:
                emit(log, run, "started", publisherPid=first.pid, watchdogPid=watcher.pid)
                input("Start the reader. Press Enter ONLY after it reports healthy: ")
            frozen, body = monitor.file_json(run / "mirror.json")
            digest = hashlib.sha256(body).hexdigest()
            emit(log, run, "publisher-stopped", publisherPid=first.pid, watchdogPid=watcher.pid,
                 mirrorSha256=digest, tick=frozen["watch"]["counts"]["accepted"])
            print("Publisher stopped for 65 seconds; synthetic watchdog continues.", flush=True)
            time.sleep(65)
            watch = monitor.file_json(local / "watch.json")[0]
            if (watcher.poll() is not None or watch["counts"]["accepted"] <= frozen["watch"]["counts"]["accepted"]
                    or monitor.file_json(run / "mirror.json")[1] != body):
                raise ValueError("Publisher isolation or watchdog progression not established")
            with running(publisher, run, local) as second:
                for _ in range(50):
                    current, new_body = monitor.file_json(run / "mirror.json")
                    if new_body != body:
                        break
                    time.sleep(0.2)
                else:
                    raise ValueError("Publisher did not resume")
                emit(log, run, "publisher-resumed", publisherPid=second.pid, watchdogPid=watcher.pid,
                     tick=current["watch"]["counts"]["accepted"])
                input("Publisher resumed. Press Enter after the reader finishes: ")


SETUP_SECONDS = 900
ACK_SECONDS = 300
RECOVERY_SECONDS = 60


def read_acknowledgement(deadline):
    # Let the OS console handle line editing. A separate process can be stopped
    # even mid-line on Windows, where select() cannot wait on a console.
    command = [sys.executable, "-I", "-S", "-c",
               "import sys; sys.stdout.buffer.write(sys.stdin.buffer.readline())"]
    with subprocess.Popen(command, stdin=sys.stdin, stdout=subprocess.PIPE) as console:
        try:
            line, _ = console.communicate(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            console.kill()
            console.communicate()
            raise TimeoutError("Console input timed out") from None
        if console.returncode:
            raise RuntimeError("Could not read the acknowledgement from the console")
        if not line:
            raise EOFError("Reader console closed before acknowledgement")
        return line.decode("utf-8").strip()


def reader_timeout(log, run, phase, seconds, rehearsal, **fields):
    emit(log, run, "timeout", phase=phase, timeoutSeconds=seconds, rehearsal=rehearsal, **fields)
    raise TimeoutError(f"Reader {phase} timed out after {seconds} seconds")


def reader(run, target, rehearsal):
    if not rehearsal and not sys.stdin.isatty():
        raise ValueError("Operator acknowledgement requires an interactive reader terminal")
    if target.resolve().is_relative_to(run.resolve()):
        raise ValueError("Keep the reader receipt outside the shared run directory")
    with target.open("x", encoding="utf-8") as log:
        stage = "initial"
        end = time.monotonic() + SETUP_SECONDS
        print(f"Waiting up to {SETUP_SECONDS}s for healthy publication followed by a stale alert.", flush=True)
        while time.monotonic() < end:
            mirror, body = monitor.file_json(run / "mirror.json")
            if mirror["schema"] != monitor.MIRROR_SCHEMA or mirror["runId"] != run.name:
                raise ValueError("Wrong run or mirror schema")
            watch = monitor.watchdog_fields(mirror["watch"], run.name)
            now = monitor.now_utc()
            state = monitor.classify(watch, monitor.instant(mirror["publishedAt"]), now)
            evidence = dict(state=state, mirrorSha256=hashlib.sha256(body).hexdigest(),
                            publishedAt=mirror["publishedAt"], tick=watch["counts"]["accepted"],
                            readerAt=now.isoformat(), rehearsal=rehearsal)
            if time.monotonic() >= end:
                break
            if stage == "initial" and state == "healthy":
                emit(log, run, "healthy", **evidence)
                print("HEALTHY: tell the source operator to pause publication.", flush=True)
                stage = "watching"
            elif stage == "watching" and state == "publisher-stale":
                code = secrets.token_hex(4)
                prompt = ("Rehearsal: skipping operator acknowledgement." if rehearsal else
                          f"Type the alert ID and press Enter within {ACK_SECONDS}s:")
                print(f"ALERT: publisher-stale for {run.name}. Alert ID: {code}\n{prompt}", flush=True)
                displayed = time.monotonic()
                emit(log, run, "alert-displayed", alertId=code, channel="reader-console", **evidence)
                if rehearsal:
                    end = displayed + RECOVERY_SECONDS
                    emit(log, run, "rehearsal-only-no-operator", alertId=code)
                else:
                    ack_deadline = displayed + ACK_SECONDS
                    try:
                        answer = read_acknowledgement(ack_deadline)
                    except TimeoutError:
                        reader_timeout(log, run, "acknowledgement", ACK_SECONDS, rehearsal, alertId=code)
                    acknowledged = time.monotonic()
                    if acknowledged >= ack_deadline:
                        reader_timeout(log, run, "acknowledgement", ACK_SECONDS, rehearsal, alertId=code)
                    if answer != code:
                        raise ValueError("Alert acknowledgement did not match")
                    end = acknowledged + RECOVERY_SECONDS
                    emit(log, run, "operator-acknowledged", alertId=code, channel="reader-console")
                print(f"Waiting up to {RECOVERY_SECONDS}s for fresh publication.", flush=True)
                stale = evidence
                stage = "alerted"
                continue
            elif stage == "alerted" and state == "healthy":
                if (evidence["mirrorSha256"] == stale["mirrorSha256"] or evidence["tick"] <= stale["tick"]
                        or monitor.instant(evidence["publishedAt"]) <= monitor.instant(stale["publishedAt"])):
                    raise ValueError("Fresh publisher and watchdog progression not established")
                emit(log, run, "recovered", **evidence)
                print("RECOVERED: fresh publication and advancing watchdog tick.", flush=True)
                return
            elif state not in {"healthy", "publisher-stale"} or stage == "initial":
                emit(log, run, "unexpected-state", **evidence)
                raise ValueError(f"Unexpected {state} in {stage}")
            time.sleep(min(1, max(0, end - time.monotonic())))
        if stage == "alerted":
            reader_timeout(log, run, "recovery", RECOVERY_SECONDS, rehearsal, alertId=code)
        reader_timeout(log, run, "setup", SETUP_SECONDS, rehearsal)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="role", required=True)
    sub.add_parser("source").add_argument("run", type=Path)
    read = sub.add_parser("reader")
    read.add_argument("run", type=Path)
    read.add_argument("receipt", type=Path)
    read.add_argument("--rehearsal", action="store_true", help="Do not claim operator delivery")
    child = sub.add_parser("_worker")
    child.add_argument("run", type=Path)
    child.add_argument("worker", choices=("watchdog", "publisher"))
    child.add_argument("local", type=Path)
    args = cli.parse_args()
    try:
        if str(UUID(args.run.name)) != args.run.name:
            raise ValueError("Use a new canonical UUID as the run directory name")
        if args.role == "_worker":
            worker = watchdog if args.worker == "watchdog" else publisher
            worker(args.run, args.local, args.local / (args.worker + ".stop"))
        elif args.role == "source":
            source(args.run)
        else:
            reader(args.run, args.receipt, args.rehearsal)
    except (EOFError, OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        sys.exit(f"Drill incomplete: {error}")
