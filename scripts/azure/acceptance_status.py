"""Publish a bounded acceptance status snapshot to one private Azure blob."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from datetime import datetime, timezone
from urllib.request import Request, urlopen


def utc_now():
    return datetime.now(timezone.utc)


def classify(run, service_active, now, verification=None):
    """A heartbeat establishes liveness. Only the inspector establishes a pass."""
    updated = datetime.fromisoformat(run["updatedAt"].replace("Z", "+00:00"))
    age = (now - updated).total_seconds()
    if run.get("complete"):
        if verification is None:
            return "verifying", "Verifying the completed evidence"
        if verification.get("status") == "verified-completed" and verification.get("sustainedFeedAccepted") is True:
            return "passed", "24-hour acceptance passed independent inspection"
        return "failed", "; ".join(verification.get("failures", [])) or "Completed evidence failed independent inspection"
    if run.get("phase") == "failed":
        return "failed", run.get("error") or "Observer failed before publishing its final report"
    if not service_active:
        return "stopped", "Observer stopped with no completed report"
    if age < -5:
        return "unknown", "Heartbeat timestamp is ahead of the monitoring clock"
    if age > 180:
        return "stalled", "Observer heartbeat is over three minutes old"
    if not run.get("healthy"):
        return "degraded", "Observer is running and reports an unhealthy feed"
    return "running", "BTC observer is streaming"


def snapshot(config):
    run_id = config["runId"]
    source = Path(config.get("source", "/opt/algory-acceptance/source"))
    directory = source / "data" / "acceptance" / run_id
    now = utc_now()
    run = json.loads((directory / "run.json").read_text())
    if run.get("requestedSeconds") != 86400 or run.get("symbols") != ["BTC"]:
        raise ValueError("Unexpected acceptance observation")
    active = subprocess.run(["systemctl", "is-active", "--quiet", "algory-btc-acceptance.service"], timeout=5).returncode == 0
    verification = None
    report = None
    report_path = directory / "report.json"
    if run.get("complete") and report_path.is_file():
        report = json.loads(report_path.read_text())
        digest = hashlib.sha256(report_path.read_bytes()).hexdigest()
        cache = Path(config.get("verificationCache", "/opt/algory-monitor/verification.json"))
        if cache.is_file():
            cached = json.loads(cache.read_text())
            if cached.get("reportSha256") == digest:
                verification = cached
        if verification is None:
            result = subprocess.run([
                "runuser", "-u", "algoryobserver", "--",
                "/opt/algory-acceptance/runtime/bin/bun", "run",
                "scripts/inspect-lighter-acceptance.ts", run_id,
            ], cwd=source, capture_output=True, text=True, timeout=120)
            verification = json.loads(result.stdout)
            if result.returncode != 0:
                verification["sustainedFeedAccepted"] = False
            if verification.get("reportSha256") != digest:
                raise ValueError("Inspector returned a different report identity")
            temporary = cache.with_suffix(".tmp")
            temporary.write_text(json.dumps(verification))
            os.replace(temporary, cache)
    state, message = classify(run, active, now, verification)
    report_keys = ["healthyFraction", "longestUnhealthyMs", "maximumSampleGapMs", "maximumClockDriftMs", "failures"]
    return {
        "version": 1, "runId": run_id, "publishedAt": now.isoformat(),
        "state": state, "message": message, "serviceActive": active,
        "run": run, "verification": verification,
        "report": {key: report.get(key) for key in report_keys} if report else None,
    }


def publish(config):
    try:
        record = snapshot(config)
    except Exception as error:
        record = {
            "version": 1, "runId": config["runId"], "publishedAt": utc_now().isoformat(),
            "state": "unknown", "message": "Status inspection failed (" + type(error).__name__ + ")",
        }
    body = json.dumps(record, separators=(",", ":")).encode()
    request = Request(config["writeUrl"], data=body, method="PUT", headers={
        "x-ms-blob-type": "BlockBlob", "Content-Type": "application/json",
        "Cache-Control": "no-store", "x-ms-version": "2023-11-03",
    })
    try:
        with urlopen(request, timeout=15) as response:
            if response.status != 201:
                raise RuntimeError("Snapshot upload rejected")
    except Exception:
        # A failed HTTP request can contain the signed URL. Keep it out of logs.
        raise RuntimeError("Snapshot upload failed") from None
    print(json.dumps({"runId": config["runId"], "state": record["state"], "publishedAt": record["publishedAt"]}))
    if record["state"] in ("passed", "failed"):
        subprocess.run(["systemctl", "disable", "--now", "algory-status-publisher.timer"], check=True, timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("config")
    args = parser.parse_args()
    publish(json.loads(Path(args.config).read_text()))
