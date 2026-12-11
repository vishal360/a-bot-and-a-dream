"""Publish BTC archive-watch liveness and check it from a separate host."""

import argparse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
from http.client import HTTPException
import json
from pathlib import Path
import re
import stat
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, build_opener
from uuid import UUID

from acceptance_dashboard import NoRedirect


MAX_BYTES = 16 * 1024
PUBLISHER_DEADLINE_SECONDS = 45
WATCHDOG_DEADLINE_SECONDS = 45
CLOCK_TOLERANCE_SECONDS = 5
MIRROR_SCHEMA = "algory-btc-archive-mirror-v1"
RECEIPT_SCHEMA = "algory-btc-archive-remote-check-v1"
RECORDER_STATES = {
    "starting": "starting", "healthy": "recording", "degraded": "recording",
    "verifying": "verifying", "failed": "failed", "verified": "verified",
    "unverified-final": "verified",
}
WATCH_STATES = {*RECORDER_STATES, "stale", "missing", "invalid"}
FINAL_STATES = {"failed", "verified", "unverified-final"}
SAFE_STATES = {"starting", "healthy", "verifying", "archive-replay-attested"}
# Match assessBtcArchiveHeartbeat in scripts/watch-btc-archive.ts.
HEARTBEAT_DEADLINES = {"starting": 60, "recording": 45, "verifying": 1800}
COUNTERS = ("accepted", "disconnects", "stale", "gaps", "recordingFailures")
TERMINAL_STOP = "recorder-finalized"
BUDGET_STOP = "watch-budget-ended"


def now_utc():
    return datetime.now(timezone.utc)


def instant(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)", value
    ):
        raise ValueError("UTC timestamp required")
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def natural(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def bounded_json(stream):
    data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Status exceeds the byte limit")
    value = json.loads(data.decode("utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value, data


def file_json(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError("An ordinary status or configuration file is required")
    with path.open("rb") as stream:
        return bounded_json(stream)


def capability(config, action):
    run_id = config["runId"]
    if not isinstance(run_id, str) or str(UUID(run_id)) != run_id:
        raise ValueError("A canonical BTC archive run ID is required")
    url = config["writeUrl" if action == "publish" else "readUrl"]
    if not isinstance(url, str) or len(url) > 8192 or re.search(r"\s", url):
        raise ValueError("Invalid archive blob capability")
    parts = urlsplit(url)
    query = parse_qs(parts.query, keep_blank_values=True, max_num_fields=32)
    allowed_permissions = (["w"], ["cw"]) if action == "publish" else (["r"],)
    valid_path = re.fullmatch(r"/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]/btc-archive-watch/" + run_id + r"\.json", parts.path)
    if (parts.scheme != "https" or not re.fullmatch(r"[a-z0-9]{3,24}\.blob\.core\.windows\.net(?::443)?", parts.netloc)
            or not valid_path or parts.fragment or any(len(values) != 1 for values in query.values())
            or query.get("sr") != ["b"] or query.get("spr") != ["https"]
            or query.get("sp") not in allowed_permissions or not query.get("sig", [""])[0]):
        raise ValueError("A run-scoped Azure blob capability with minimal permissions is required")
    return run_id, url


def watchdog_fields(watch, run_id):
    # Project only liveness and bounded public counters. The local reason may contain paths.
    state = watch["state"]
    recorder = watch["recorderState"]
    watching = watch["watching"]
    stop = watch["stopReason"]
    replay = watch["diskReplayVerified"]
    digest = watch["sourceSha256"]
    checked_at = instant(watch["checkedAt"])
    heartbeat = watch["heartbeatAt"]
    heartbeat_at = instant(heartbeat) if heartbeat is not None else None
    counters = watch["counts"]
    if (watch.get("schema") != "algory-btc-archive-watch-v1" or watch.get("runId") != run_id
            or watch.get("ordersAuthorized") is not False
            or watch.get("executionQualified") is not False or state not in WATCH_STATES
            or recorder not in (*RECORDER_STATES.values(), None)
            or (state in RECORDER_STATES and recorder != RECORDER_STATES[state])
            or (state in RECORDER_STATES and heartbeat_at is None)
            or (heartbeat_at and (heartbeat_at - checked_at).total_seconds() > CLOCK_TOLERANCE_SECONDS)
            or (digest is not None and not (isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest)))
            or (state in RECORDER_STATES and digest is None)
            or type(watching) is not bool or type(replay) is not bool
            or (state in FINAL_STATES and (watching or stop != TERMINAL_STOP))
            or (state not in FINAL_STATES and stop != (None if watching else BUDGET_STOP))
            or (state == "verified" and not replay) or (replay and state not in {"verified", "failed"})
            or (state in {"healthy", "degraded"} and counters is None)):
        raise ValueError("Invalid archive watchdog sample")
    if state == "stale":
        # A live watchdog retains the phase, timestamp and status-file digest
        # when it observes a missed recorder deadline.
        if (recorder not in HEARTBEAT_DEADLINES or heartbeat_at is None or digest is None
                or (recorder == "recording" and counters is None)
                or (checked_at - heartbeat_at).total_seconds() <= HEARTBEAT_DEADLINES[recorder]):
            raise ValueError("Inconsistent stale recorder evidence")
    if counters is not None:
        if not isinstance(counters, dict) or any(not natural(counters.get(key)) for key in COUNTERS):
            raise ValueError("Invalid archive watchdog counters")
        counters = {key: counters[key] for key in COUNTERS}
    return {"schema": watch["schema"], "runId": run_id, "state": state, "recorderState": recorder, "watching": watching,
            "stopReason": stop, "diskReplayVerified": replay, "sourceSha256": digest, "checkedAt": watch["checkedAt"],
            "heartbeatAt": heartbeat, "counts": counters, "ordersAuthorized": False, "executionQualified": False}


def blob_opener():
    return build_opener(NoRedirect())


def publish(config, clock=now_utc, opener=None):
    run_id, url = capability(config, "publish")
    file = Path(config["watchDirectory"]) / "current.json"
    try:
        if file.parent.is_symlink() or not file.parent.is_dir():
            raise ValueError("An existing watchdog directory is required")
        watch = watchdog_fields(file_json(file)[0], run_id)
    except (OSError, ValueError, KeyError, TypeError):
        # Refresh the mirror with an explicit error. Never recycle an old healthy sample.
        watch = None
    record = {"schema": MIRROR_SCHEMA, "runId": run_id, "publishedAt": clock().isoformat(), "watch": watch}
    body = json.dumps(record, separators=(",", ":")).encode("utf-8")
    request = Request(url, method="PUT", data=body, headers={
        "x-ms-blob-type": "BlockBlob", "Content-Type": "application/json",
        "x-ms-blob-cache-control": "no-store", "x-ms-version": "2023-11-03",
    })
    with (opener or blob_opener()).open(request, timeout=10) as response:
        if response.status != 201:
            raise ValueError("Archive mirror publication was rejected")
    return {"schema": MIRROR_SCHEMA, "runId": run_id, "publishedAt": record["publishedAt"],
            "state": watch["state"] if watch is not None else "watchdog-unavailable"}


def classify(watch, published_at, cloud_at):
    publish_age = (cloud_at - published_at).total_seconds()
    if publish_age < -CLOCK_TOLERANCE_SECONDS:
        return "clock-invalid"
    if watch is not None:
        checked_at = instant(watch["checkedAt"])
        if (min(published_at, cloud_at) - checked_at).total_seconds() < -CLOCK_TOLERANCE_SECONDS:
            return "clock-invalid"
        if watch["heartbeatAt"] and (cloud_at - instant(watch["heartbeatAt"])).total_seconds() < -CLOCK_TOLERANCE_SECONDS:
            return "clock-invalid"
        if watch["state"] in FINAL_STATES:
            return "archive-replay-attested" if watch["state"] == "verified" else watch["state"]
    if publish_age > PUBLISHER_DEADLINE_SECONDS:
        return "publisher-stale"
    if watch is None:
        return "watchdog-unavailable"
    if not watch["watching"]:
        return "watchdog-stopped"
    if (cloud_at - instant(watch["checkedAt"])).total_seconds() > WATCHDOG_DEADLINE_SECONDS:
        return "watchdog-stale"
    if watch["state"] == "stale":
        return "recorder-stale"
    if watch["state"] in {"starting", "healthy", "degraded", "verifying"}:
        deadline = HEARTBEAT_DEADLINES[RECORDER_STATES[watch["state"]]]
        if (cloud_at - instant(watch["heartbeatAt"])).total_seconds() > deadline:
            return "recorder-stale"
    return watch["state"]


def inspect(config, opener=None):
    run_id, url = capability(config, "inspect")
    receipt = {"schema": RECEIPT_SCHEMA, "runId": run_id, "state": "mirror-unreachable", "checkedAt": now_utc().isoformat(),
               "cloudAt": None, "publishedAt": None, "mirrorSha256": None, "watch": None,
               "ordersAuthorized": False, "executionQualified": False}
    try:
        request = Request(url, headers={"Cache-Control": "no-cache", "x-ms-version": "2023-11-03"})
        with (opener or blob_opener()).open(request, timeout=10) as response:
            if response.status != 200:
                return receipt
            try:
                mirror, body = bounded_json(response)
                cloud_at = parsedate_to_datetime(response.headers["Date"])
                if cloud_at.utcoffset() != timezone.utc.utcoffset(None):
                    raise ValueError("UTC Azure response date required")
                published_at = instant(mirror["publishedAt"])
                if mirror.get("schema") != MIRROR_SCHEMA or mirror.get("runId") != run_id:
                    raise ValueError("Unexpected BTC archive mirror")
                watch = None if mirror["watch"] is None else watchdog_fields(mirror["watch"], run_id)
            except (ValueError, KeyError, TypeError, OverflowError):
                return {**receipt, "state": "invalid-mirror"}
    except (OSError, HTTPException):
        return receipt
    # Publication and heartbeat ages use the service clock. A cached response
    # can freeze that clock too, so bound its age at read completion.
    read_at = now_utc()
    if abs((read_at - cloud_at).total_seconds()) > CLOCK_TOLERANCE_SECONDS:
        state = "clock-invalid"
    else:
        state = classify(watch, published_at, cloud_at)
    receipt["checkedAt"] = read_at.isoformat()
    return {**receipt, "cloudAt": cloud_at.isoformat(), "publishedAt": mirror["publishedAt"],
            "mirrorSha256": hashlib.sha256(body).hexdigest(), "state": state, "watch": watch}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("publish", "inspect"))
    parser.add_argument("config", type=Path)
    parser.add_argument("--text", action="store_true", help="Show a compact terminal view")
    args = parser.parse_args()
    try:
        config = file_json(args.config)[0]
        result = publish(config) if args.action == "publish" else inspect(config)
    except Exception:
        # Network and parsing errors can include the SAS or local paths.
        if args.text:
            print("Status check failed. Check the local configuration and Azure blob capability.")
        else:
            print(json.dumps({"state": "command-failed", "action": args.action}))
        return 2
    if args.text:
        print(f"Run {result['runId']} | {result['state']}")
        if result["publishedAt"]:
            print(f"Mirror published {result['publishedAt']}")
        watch = result.get("watch")
        if watch:
            print(f"Watchdog checked {watch['checkedAt']} | recorder heartbeat {watch['heartbeatAt'] or 'unavailable'}")
            if watch["counts"]:
                counts = watch["counts"]
                print(f"{counts['accepted']} frames | {counts['disconnects']} disconnects | "
                      f"{counts['stale']} stale events | {counts['gaps']} gaps | {counts['recordingFailures']} write failures")
    else:
        print(json.dumps(result, separators=(",", ":")))
    if args.action == "publish":
        return 2 if result["state"] == "watchdog-unavailable" else 0
    return 0 if result["state"] in SAFE_STATES else 1 if result["state"] == "failed" else 2


if __name__ == "__main__":
    raise SystemExit(main())
