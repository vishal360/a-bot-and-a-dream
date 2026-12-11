"""Collect unclassified Lighter BTC funding-history responses, not settlements.

The official endpoint does not specify units/sign or settlement-time semantics.
Each 29-day request overlaps its neighbor by an hour to preserve boundary rows.
Use --pilot for first and last windows only; a normal run resumes saved windows.
"""
import argparse
import asyncio
import hashlib
import json
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from tqdm import tqdm
import qualia

BASE = "https://mainnet.zklighter.elliot.ai/api/v1/fundings"
OUT = Path("algory-qualia-results/03-checks/lighter")
RAW = OUT / "raw"
START = datetime(2021, 1, 1, tzinfo=timezone.utc)
END = datetime(2026, 1, 1, tzinfo=timezone.utc)
STEP = timedelta(days=29)
HOUR = timedelta(hours=1)


def utc(epoch):
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def intervals():
    current = START
    result = []
    while current < END:
        after = min(current + STEP, END)
        result.append((max(START, current - HOUR), min(END, after + HOUR)))
        current = after
    return result


def acquire(start, end):
    params = {"market_id": 1, "resolution": "1h", "start_timestamp": int(start.timestamp()), "end_timestamp": int(end.timestamp()), "count_back": 0}
    url = BASE + "?" + urllib.parse.urlencode(params)
    path = RAW / f"{int(start.timestamp())}_{int(end.timestamp())}.json"
    if not path.exists():
        request = urllib.request.Request(url, headers={"User-Agent": "Qualia research funding history"})
        with urllib.request.urlopen(request, timeout=30) as response:
            body = response.read()
        payload = json.loads(body)
        if payload.get("code") != 200 or payload.get("resolution") != "1h" or not isinstance(payload.get("fundings"), list):
            raise ValueError(f"Unexpected API response: {url}: {payload}")
        if len(payload["fundings"]) >= 750:
            raise ValueError(f"Potential API truncation: {url}")
        path.write_bytes(body)
    body = path.read_bytes()
    payload = json.loads(body)
    return {"url": url, "path": str(path), "sha256": hashlib.sha256(body).hexdigest(), "response_rows": len(payload["fundings"])}, payload["fundings"]


def collect(pilot):
    RAW.mkdir(parents=True, exist_ok=True)
    windows = intervals()
    if pilot:
        windows = [windows[0], windows[-1]]
    files = []
    rows_by_time = {}
    for start, end in tqdm(windows, desc="Funding windows"):
        info, records = acquire(start, end)
        files.append(info)
        for record in records:
            timestamp = record["timestamp"]
            if not isinstance(timestamp, int) or not (int(start.timestamp()) <= timestamp <= int(end.timestamp())):
                raise ValueError(f"Timestamp outside request: {record} {info['url']}")
            if int(START.timestamp()) <= timestamp < int(END.timestamp()):
                existing = rows_by_time.get(timestamp)
                if existing is not None and existing != record:
                    raise ValueError(f"Conflicting overlapping rows for {timestamp}")
                rows_by_time[timestamp] = record
    timestamps = sorted(rows_by_time)
    manifest = {
        "retrieved_at_utc": datetime.now(timezone.utc).isoformat(),
        "query": {"market_id": 1, "resolution": "1h", "start_inclusive": START.isoformat(), "end_exclusive": END.isoformat(), "window_days": 29, "boundary_overlap_hours": 1},
        "pilot_only": pilot,
        "source_reference": "https://docs.lighter.xyz/api/funding/fundings.md",
        "funding_rules": "https://docs.lighter.xyz/trading/funding",
        "unresolved_semantics": "The official endpoint does not specify rate units, direction meaning, value units, or whether timestamps are actual settlement instants rather than chart labels. The SDK issue https://github.com/elliottech/lighter-python/issues/182 requests clarification; no official response was found. Raw records must not be treated as verified settlements or used in scoring.",
        "coverage_limitations": "API responses are not an authoritative market inception or complete availability guarantee. Empty windows do not prove no settlements existed. Cap is 750 records per request; windows span at most 698 hours and cap-sized responses are rejected. Intersections are deduplicated by raw timestamp and must agree.",
        "candidate_distinct_rows": len(timestamps),
        "candidate_first_timestamp_utc": utc(timestamps[0]) if timestamps else None,
        "candidate_last_timestamp_utc": utc(timestamps[-1]) if timestamps else None,
        "files": files,
    }
    path = OUT / ("pilot-manifest.json" if pilot else "coverage-manifest.json")
    path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps({k: v for k, v in manifest.items() if k != "files"}, indent=2))
    return manifest


async def report(manifest):
    row = {
        "venue": "Lighter", "instrument": "BTC perpetual market 1",
        "requested_start": START.isoformat(), "requested_end_exclusive": END.isoformat(),
        "status": "unverified_settlement_semantics", "records": -1,
        "first_settlement": "unknown", "last_settlement": "unknown", "cadence_hours": "unknown",
        "interior_missing_intervals": -1, "positive_count": -1, "negative_count": -1, "zero_count": -1,
        "coverage_scope": f"{manifest['candidate_distinct_rows']} unique API history timestamps returned across overlapping 29-day windows; raw only. Settlement status, time semantics, sign and units unverified; -1 indicates unknown; empty windows do not prove absence."
    }
    table = qualia.table("algory-funding-coverage-03")
    receipt = await table.write([row], row_ids=["lighter-btc-2021-2025"])
    print("Coverage table receipt:", receipt)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pilot", action="store_true")
    args = parser.parse_args()
    manifest = collect(args.pilot)
    if not args.pilot:
        asyncio.run(report(manifest))


if __name__ == "__main__":
    main()
