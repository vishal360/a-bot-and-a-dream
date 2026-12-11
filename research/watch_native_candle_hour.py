"""Launch and monitor one bounded, public native BTC candle capture."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
HOUR = 3_600_000
REST_FINALITY_MS = 60_000  # FINALITY_MARGIN_MS in src/lighter-candles.ts


def now_ms():
    return time.time_ns() // 1_000_000


def publish(directory, status, **values):
    record = {"status": status, "checkedAtMs": now_ms(), "watchdogPid": os.getpid(), **values}
    path = directory / "watch.tmp"
    with path.open("w", encoding="utf-8") as stream:
        json.dump(record, stream)
        stream.flush()
        os.fsync(stream.fileno())
    destination = directory / "watch.json"
    # External status readers can briefly hold the previous receipt open.
    for attempt in range(21):
        try:
            path.replace(destination)
            return
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (5, 32) or attempt == 20:
                raise
            time.sleep(0.05)


def detached(command, log):
    flags = {}
    if os.name == "nt":
        flags["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        flags["start_new_session"] = True
    return subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log,
                            stderr=subprocess.STDOUT, close_fds=True, **flags)


def read_heartbeat(directory, pid):
    path = directory / "capture.ndjson.heartbeat.json"
    try:
        with path.open("rb") as stream:
            raw = stream.read(8193)
    except FileNotFoundError:
        return None
    if len(raw) > 8192:
        raise ValueError("oversized recorder heartbeat")
    beat = json.loads(raw)
    if beat["pid"] != pid or type(beat["updatedAtMs"]) is not int:
        raise ValueError("heartbeat does not identify the running collector")
    return beat


def live_heartbeat_ms(directory, pid):
    if os.name != "nt":
        beat = read_heartbeat(directory, pid)
        return beat["updatedAtMs"] if beat else None

    # Bun's Windows rename cannot replace an open destination, even with
    # FILE_SHARE_DELETE. FindFirst/NextFile supplies the timestamp and size
    # from the directory without opening the file. Read and identify the full
    # terminal heartbeat only once the collector can no longer replace it.
    with os.scandir(directory) as entries:
        for entry in entries:
            if entry.name == "capture.ndjson.heartbeat.json":
                info = entry.stat(follow_symlinks=False)
                if info.st_size > 8192:
                    raise ValueError("oversized recorder heartbeat")
                return info.st_mtime_ns // 1_000_000
    return None


def utc(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def run_report(command, path, log):
    # Redirect to a new file so even a timeout leaves the CLI's output for diagnosis.
    with path.open("xb") as out:
        proc = subprocess.run(command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=out,
                              stderr=log, timeout=60)
    return proc.returncode


def cross_check(directory, bun, start, receipt, log):
    end = start + HOUR
    ready = end + REST_FINALITY_MS
    phase = "rest-finality"
    try:
        deadline = time.monotonic() + 90
        publish(directory, phase, restStatus="pending", finalityAtMs=ready, **receipt)
        while (remaining := ready - now_ms()) > 0:
            budget = deadline - time.monotonic()
            if budget <= 0:
                raise ValueError("REST finality wait timed out")
            time.sleep(min(5, remaining / 1000, budget))

        phase = "rest-fetch"
        publish(directory, phase, restStatus="pending", **receipt)
        bundle = directory / "rest-bundle"
        fetch_report = directory / "rest-fetch.json"
        code = run_report([bun, str(ROOT / "scripts/fetch-lighter-btc-candles.ts"),
                           "--from", utc(start), "--to", utc(end), "--out", str(bundle)],
                          fetch_report, log)
        receipt["fetchExit"] = code
        fetch = json.loads(fetch_report.read_bytes())
        receipt["fetchStatus"] = fetch["status"]
        if fetch["output"] != str(bundle):
            raise ValueError("REST fetch reported an unexpected output directory")
        # The comparator needs a pin over the exact manifest bytes, not bundleSha256.
        with (bundle / "manifest.json").open("rb") as stream:
            raw = stream.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError("oversized REST manifest")
        receipt["manifestSha256"] = hashlib.sha256(raw).hexdigest()
        receipt["bundleSha256"] = fetch["bundleSha256"]
        if code != 0 or fetch["status"] != "sealed":
            raise ValueError(f"REST fetch exited {code}: {fetch['status']}")

        phase = "rest-compare"
        publish(directory, phase, restStatus="pending", **receipt)
        comparison = directory / "comparison.json"
        code = run_report([bun, str(ROOT / "scripts/compare-lighter-btc-candle-hour.ts"),
                           str(directory / "capture.ndjson"), receipt["sha256"], str(bundle),
                           receipt["manifestSha256"]], comparison, log)
        receipt["comparisonExit"] = code
        result = json.loads(comparison.read_bytes())
        receipt["comparison"] = result["status"]
        if code != 0 or result["status"] != "hour-match":
            raise ValueError(f"REST comparison exited {code}: {result['status']}")
        if (result["native"]["sourceSha256"] != receipt["sha256"] or
                result["rest"]["manifestSha256"] != receipt["manifestSha256"] or
                result["rest"]["bundleSha256"] != receipt["bundleSha256"] or
                (result["rest"]["fromMs"], result["rest"]["toMs"]) != (start, end)):
            raise ValueError("comparison did not verify the requested sources and hour")
    except Exception as exc:
        publish(directory, "failed", restStatus="failed", failedStage=phase, reason=str(exc), **receipt)
        return False
    publish(directory, "verified", restStatus="verified", **receipt)
    return True


def monitor(directory, command, bun, start, deadline, interval=2, stale=20, rest_cross_check=True):
    with (directory / "collector.log").open("xb") as log:
        child = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        launched = time.monotonic()
        try:
            while child.poll() is None:
                heartbeat_ms = live_heartbeat_ms(directory, child.pid)
                if time.monotonic() >= deadline:
                    raise ValueError("collector exceeded its monotonic run deadline")
                if heartbeat_ms is not None:
                    age = now_ms() - heartbeat_ms
                    if not -1000 <= age <= stale * 1000:
                        raise ValueError("stale recorder heartbeat or regressed clock")
                elif time.monotonic() - launched > stale:
                    raise ValueError("collector never published a heartbeat")
                publish(directory, "collecting", collectorPid=child.pid,
                        heartbeatAtMs=heartbeat_ms, hourStartMs=start,
                        heartbeatClock="file-mtime" if os.name == "nt" else "recorder-wall")
                time.sleep(interval)
            beat = read_heartbeat(directory, child.pid)
            if not beat or beat.get("status") not in ("completed", "failed") or not re.fullmatch(
                    r"[0-9a-f]{64}", str(beat.get("sha256", ""))):
                raise ValueError(f"collector exited {child.returncode} without a pinned terminal heartbeat")
            command = [bun, str(ROOT / "scripts/inspect-lighter-btc-candle-hour.ts"),
                       str(directory / "capture.ndjson"), beat["sha256"]]
            receipt = dict(collectorPid=child.pid, collectorExit=child.returncode,
                           sha256=beat["sha256"], hourStartMs=start)
            inspection = directory / "inspection.json"
            try:
                code = run_report(command, inspection, log)
                result = json.loads(inspection.read_bytes())
                receipt["inspection"] = result["status"]
                if (child.returncode != 0 or beat["status"] != "completed" or code != 0 or
                        result["status"] != "hourly-match" or result["sourceSha256"] != beat["sha256"] or
                        (result["startMs"], result["endMs"]) != (start, start + HOUR)):
                    raise ValueError("native hour inspection did not verify")
                clocks = result["clockEvidence"]
                if (clocks["status"] != "receipt-clocks-verified" or clocks["pid"] != child.pid or
                        clocks["runId"] != beat["runId"] or clocks["observations"] != beat["count"] or
                        clocks["closedMs"] != beat["closedMs"] or clocks["terminalStatus"] != "target-reached"):
                    raise ValueError("native recorder identity or terminal inventory differs from heartbeat")
                receipt["runId"] = clocks["runId"]
            except Exception as exc:
                publish(directory, "failed", nativeStatus="failed", restStatus="not-run",
                        reason=str(exc), **receipt)
                return False
            receipt["nativeStatus"] = "verified"
            if rest_cross_check:
                return cross_check(directory, bun, start, receipt, log)
            publish(directory, "verified", restStatus="disabled", **receipt)
            return True
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=10)


def supervise(directory, bun, start, rest_cross_check=True):
    try:
        wait = (start - now_ms()) / 1000 - 60
        launch_at = time.monotonic() + max(0, wait)
        while time.monotonic() < launch_at:
            publish(directory, "scheduled", hourStartMs=start)
            time.sleep(min(5, max(0, launch_at - time.monotonic())))
        if not 0 < start - now_ms() <= 300_000:
            raise ValueError("missed pre-window launch time")
        iso = datetime.fromtimestamp(start / 1000, timezone.utc).strftime("%Y-%m-%dT%H:00:00.000Z")
        command = [bun, str(ROOT / "scripts/record-lighter-btc-candle-hour.ts"),
                   "--output", str(directory / "capture.ndjson"), "--hour-start", iso]
        return monitor(directory, command, bun, start, time.monotonic() + 3900,
                       rest_cross_check=rest_cross_check)
    except Exception as exc:
        publish(directory, "failed", nativeStatus="failed", restStatus="not-run", reason=str(exc), hourStartMs=start)
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="new directory under an existing parent")
    parser.add_argument("--bun", default="bun")
    parser.add_argument("--hour-start", required=True, help="UTC YYYY-MM-DDTHH:00:00Z")
    parser.add_argument("--no-rest-cross-check", action="store_true",
                        help="stop after native inspection; skip the default one-hour REST comparison")
    parser.add_argument("--supervise", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    start = int(datetime.strptime(args.hour_start, "%Y-%m-%dT%H:00:00Z").replace(tzinfo=timezone.utc).timestamp()) * 1000
    directory = args.directory.resolve()
    bun = shutil.which(args.bun)
    if not bun:
        parser.error("Bun executable unavailable")
    if args.supervise:
        # Only the first supervisor can claim this directory.
        with (directory / "supervisor.claim").open("x") as stream:
            stream.write(str(os.getpid()))
        return 0 if supervise(directory, bun, start, not args.no_rest_cross_check) else 1
    if not 10_000 <= start - now_ms() <= HOUR:
        parser.error("select a future UTC hour within one hour and at least ten seconds away")
    directory.mkdir()
    with (directory / "watchdog.log").open("xb") as log:
        command = [sys.executable, str(Path(__file__).resolve()), str(directory), "--bun", bun,
                   "--hour-start", args.hour_start, "--supervise"]
        if args.no_rest_cross_check:
            command.append("--no-rest-cross-check")
        child = detached(command, log)
    print(json.dumps({"watchdogPid": child.pid, "statusPath": str(directory / "watch.json")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
