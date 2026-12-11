"""Relay synthetic watchdog mirrors over an existing SSH login, without changing their bytes."""
import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from uuid import UUID

import btc_archive_monitor as monitor


SETUP_SECONDS = 600
OUTAGE_SECONDS = 480


def validate(body, run_id):
    mirror = json.loads(body)
    if mirror["schema"] != monitor.MIRROR_SCHEMA or mirror["runId"] != run_id:
        raise ValueError("Unexpected synthetic mirror or run ID")
    monitor.instant(mirror["publishedAt"])
    monitor.watchdog_fields(mirror["watch"], run_id)


def receive(run):
    # Relative to the fresh VM working directory; refuse to reuse an old run.
    run.mkdir(mode=0o700)
    print("READY", flush=True)
    previous = None
    while True:
        line = sys.stdin.buffer.readline(monitor.MAX_BYTES + 2)
        if not line:
            return
        if len(line) > monitor.MAX_BYTES + 1 or not line.endswith(b"\n"):
            raise ValueError("Incomplete or oversized mirror")
        body = line[:-1]
        validate(body, run.name)
        digest = hashlib.sha256(body).hexdigest()
        if digest != previous:
            staged = run / "mirror.partial"
            with staged.open("xb") as f:
                f.write(body)
            staged.replace(run / "mirror.json")
            previous = digest
        print(digest, flush=True)


def source_stopped_at_digest(run, digest):
    # Only the local source writes this short journal. Its last row may still
    # be in flight; don't interpret it until its terminating newline arrives.
    with (run / "source.jsonl").open("rb") as log:
        for line in log:
            if not line.endswith(b"\n"):
                break
            row = json.loads(line)
            if row["runId"] != run.name:
                raise ValueError("Unexpected source journal run ID")
            if row["event"] == "publisher-stopped":
                return row["mirrorSha256"] == digest
    return False


def stream(run, process):
    if process.stdout.readline().strip() != b"READY":
        raise ValueError("VM receiver did not start in a new run directory")
    deadline = time.monotonic() + SETUP_SECONDS
    outage = False
    first = True
    while time.monotonic() < deadline:
        _, body = monitor.file_json(run / "mirror.json")
        validate(body, run.name)
        if b"\n" in body or b"\r" in body:
            raise ValueError("Expected a single-line synthetic mirror")
        process.stdin.write(body + b"\n")
        process.stdin.flush()
        digest = hashlib.sha256(body).hexdigest()
        if process.stdout.readline().strip() != digest.encode():
            raise ValueError("VM did not acknowledge the mirror digest")
        if first:
            print("First mirror acknowledged. Start the attended reader on the VM.", flush=True)
            first = False
        if not outage and source_stopped_at_digest(run, digest):
            outage = True
            deadline = time.monotonic() + OUTAGE_SECONDS
            print("Frozen mirror acknowledged. The outage phase now has its full eight minutes.", flush=True)
        # Finish only after the attended source operator confirms reader completion.
        if (run / "relay-finished").is_file():
            return
        time.sleep(1)
    if outage:
        raise TimeoutError("SSH relay timed out after the publisher stop")
    raise TimeoutError("SSH relay setup timed out before acknowledgement of the stopped mirror")


def send(run, host, identity):
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@-]*", host):
        raise ValueError("Use your verified SSH host alias or user@host")
    cmd = ["ssh", "-T", "-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=yes",
           "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=2"]
    if identity:
        cmd += ["-i", str(identity)]
    # Only a validated UUID is interpolated into the remote shell command.
    cmd += [host, f"cd algory-watchdog-{run.name} && python3 -B scripts/azure/watchdog_ssh.py receive {run.name}"]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        try:
            with closing(proc.stdin):
                stream(run, proc)
            if proc.wait(timeout=10):
                raise ValueError("SSH receiver exited unsuccessfully")
        finally:
            if proc.poll() is None:
                proc.kill()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="role", required=True)
    sender = sub.add_parser("send")
    sender.add_argument("run", type=Path)
    sender.add_argument("host")
    sender.add_argument("--identity", type=Path)
    sub.add_parser("receive").add_argument("run", type=Path)
    args = cli.parse_args()
    try:
        if str(UUID(args.run.name)) != args.run.name:
            raise ValueError("Expected a canonical drill UUID")
        if args.role == "receive":
            if str(args.run) != args.run.name:
                raise ValueError("Expected the UUID only")
            receive(args.run)
        else:
            send(args.run, args.host, args.identity)
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as error:
        sys.exit(f"SSH drill incomplete: {error}")
