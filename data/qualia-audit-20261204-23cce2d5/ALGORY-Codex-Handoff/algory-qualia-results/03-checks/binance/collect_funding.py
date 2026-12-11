#!/usr/bin/env python3
"""Collect checksummed Binance USD-M funding archives without computing returns.

Production: python algory-qualia-results/03-checks/binance/collect_funding.py
For a separate smoke test use --start, --end, --root and --no-evidence.
The archive's original calc_time milliseconds and decimal rate are preserved;
no mark price is present in the monthly fundingRate archive.
"""
import argparse
import asyncio
from collections import Counter
import concurrent.futures
import csv
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile

import qualia
from tqdm import tqdm

ROOT = "algory-qualia-results/03-checks/binance"
BASE = "https://data.binance.vision/data/futures/um/monthly/fundingRate/BTCUSDT"
API = "https://fapi.binance.com/fapi/v1/fundingRate"
HOUR_MS = 3_600_000
TOLERANCE_MS = 60_000


def utc_ms(year, month):
    return int(datetime(year, month, 1, tzinfo=timezone.utc).timestamp() * 1000)


def next_month(year, month):
    return (year + 1, 1) if month == 12 else (year, month + 1)


def month_range(start, end):
    sy, sm = map(int, start.split("-"))
    ey, em = map(int, end.split("-"))
    if not (1 <= sm <= 12 and 1 <= em <= 12 and (sy, sm) <= (ey, em)):
        raise ValueError("invalid month range")
    return [(i // 12, i % 12 + 1) for i in range(sy * 12 + sm - 1, ey * 12 + em)]


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".partial-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "qualia-btc-funding/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def collect_month(year, month, root):
    month_id = f"{year:04d}-{month:02d}"
    name = f"BTCUSDT-fundingRate-{month_id}.zip"
    data_url = f"{BASE}/{name}"
    raw = root / "raw"
    detail = {"month": month_id, "archive_url": data_url, "checksum_url": data_url + ".CHECKSUM",
              "archive_path": str(raw / name), "checksum_path": str(raw / (name + ".CHECKSUM")),
              "status": "failed", "error": None}
    try:
        check_bytes = get(data_url + ".CHECKSUM")
        write_atomic(raw / (name + ".CHECKSUM"), check_bytes)
        check = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?([^\s]+)", check_bytes.decode("ascii").strip())
        if check is None or check.group(2) != name:
            raise ValueError("invalid checksum line or filename")
        expected = check.group(1).lower()
        path = raw / name
        data = path.read_bytes() if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == expected else get(data_url)
        write_atomic(path, data)
        actual = hashlib.sha256(data).hexdigest()
        detail.update(expected_sha256=expected, sha256=actual, checksum_ok=actual == expected)
        if actual != expected:
            raise ValueError("checksum mismatch")
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if archive.namelist() != [name[:-4] + ".csv"]:
                raise ValueError("unexpected ZIP members")
            with archive.open(name[:-4] + ".csv") as source:
                reader = csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig", newline=""))
                if reader.fieldnames != ["calc_time", "funding_interval_hours", "last_funding_rate"]:
                    raise ValueError(f"unexpected archive schema {reader.fieldnames}")
                records = list(reader)
        if not records:
            raise ValueError("empty archive")
        previous = -1
        start, end = utc_ms(year, month), utc_ms(*next_month(year, month))
        for row in records:
            timestamp = int(row["calc_time"])
            interval = int(row["funding_interval_hours"])
            rate = Decimal(row["last_funding_rate"])
            if not (start <= timestamp < end and timestamp > previous and interval > 0 and rate.is_finite()):
                raise ValueError(f"invalid, out-of-month, duplicate or unordered record: {row}")
            previous = timestamp
        detail.update(status="ok", records=len(records), first_calc_time_ms=int(records[0]["calc_time"]),
                      last_calc_time_ms=int(records[-1]["calc_time"]))
        return detail, records
    except Exception as exc:
        detail["error"] = f"{type(exc).__name__}: {exc}"
        return detail, []


def iso(timestamp):
    return datetime.fromtimestamp(timestamp / 1000, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def api_probe(root, start_ms):
    params = {"symbol": "BTCUSDT", "startTime": start_ms, "endTime": start_ms + 86400000 - 1, "limit": 10}
    url = API + "?" + urllib.parse.urlencode(params)
    try:
        response = get(url)
        status = 200
    except urllib.error.HTTPError as exc:
        status, response = exc.code, exc.read()
    except Exception as exc:
        return {"url": url, "http_status": None, "error": f"{type(exc).__name__}: {exc}"}
    path = root / "raw" / "funding_api_probe.json"
    write_atomic(path, response)
    return {"url": url, "http_status": status, "path": str(path), "sha256": hashlib.sha256(response).hexdigest()}


def coverage(records, start, end, all_archives_ok):
    times = [int(row["calc_time"]) for row in records]
    intervals = [int(row["funding_interval_hours"]) for row in records]
    duplicates = len(times) - len(set(times))
    ordering_ok = all(a < b for a, b in zip(times, times[1:]))
    counts = Counter(intervals)
    rates = [Decimal(row["last_funding_rate"]) for row in records]
    gaps = []
    irregular = []
    interior_missing = -1
    edge_covered = False
    if times and len(counts) == 1:
        interval_ms = intervals[0] * HOUR_MS
        interior_missing = 0
        for a, b in zip(times, times[1:]):
            delta = b - a
            multiples = max(1, round(delta / interval_ms))
            offset = abs(delta - multiples * interval_ms)
            if offset > TOLERANCE_MS:
                irregular.append({"after": iso(a), "before": iso(b), "delta_ms": delta})
            elif multiples > 1:
                interior_missing += multiples - 1
                gaps.append({"after": iso(a), "before": iso(b), "delta_ms": delta, "implied_missing": multiples - 1})
        edge_covered = abs(times[0] - start) <= TOLERANCE_MS and abs((times[-1] + interval_ms) - end) <= TOLERANCE_MS
        if irregular:
            interior_missing = -1
    if not all_archives_ok or len(counts) != 1 or irregular:
        interior_missing = -1
    complete = all_archives_ok and ordering_ok and duplicates == 0 and edge_covered and interior_missing == 0
    return {"status": "complete" if complete else "partial", "records": len(records),
            "first_settlement": iso(times[0]) if times else "", "last_settlement": iso(times[-1]) if times else "",
            "cadence_hours": ",".join(map(str, sorted(counts))), "interval_distribution": dict(sorted(counts.items())),
            "duplicate_timestamps": duplicates, "ordering_ok": ordering_ok, "edge_covered": edge_covered,
            "interior_missing_intervals": interior_missing, "gaps": gaps, "irregular_intervals": irregular,
            "positive_count": sum(rate > 0 for rate in rates), "negative_count": sum(rate < 0 for rate in rates),
            "zero_count": sum(rate == 0 for rate in rates), "tolerance_ms": TOLERANCE_MS}


def export(root, records):
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(["calc_time_ms", "calc_time_utc", "funding_interval_hours", "last_funding_rate", "mark_price"])
    for row in records:
        writer.writerow([row["calc_time"], iso(int(row["calc_time"])), row["funding_interval_hours"], row["last_funding_rate"], ""])
    path = root / "data" / "btcusdt-funding.csv"
    data = buf.getvalue().encode()
    write_atomic(path, data)
    return str(path), hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", default="2021-01")
    parser.add_argument("--end", default="2025-12")
    parser.add_argument("--root", default=ROOT)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--no-evidence", action="store_true")
    args = parser.parse_args()
    root = Path(args.root)
    months = month_range(args.start, args.end)
    start, end = utc_ms(*months[0]), utc_ms(*next_month(*months[-1]))
    results = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(collect_month, *month, root): month for month in months}
        for future in tqdm(concurrent.futures.as_completed(futures), total=len(futures), desc="Funding archives"):
            results[futures[future]] = future.result()
    details = [results[m][0] for m in months]
    records = [row for m in months for row in results[m][1]]
    stats = coverage(records, start, end, all(d["status"] == "ok" for d in details))
    csv_path, csv_sha = export(root, records)
    probe = api_probe(root, start)
    scope = ("Archive completeness inferred from verified monthly files, constant declared interval, endpoints and adjacent-event spacing within 60 seconds; "
             "calc_time is preserved exactly, mark price is absent; no inferred value substitutes for a missing rate. "
             "A -1 interior_missing_intervals means unknown, not zero; cadence changes or irregular spacing make coverage partial.")
    report = {"source": BASE, "requested_start": iso(start), "requested_end_exclusive": iso(end),
              "coverage": stats, "coverage_scope": scope, "normalized_csv": csv_path, "normalized_sha256": csv_sha,
              "mark_price": "not present in monthly archive; blank denotes unavailable, not zero", "api_probe": probe,
              "months": details}
    write_atomic(root / "coverage-report.json", (json.dumps(report, indent=2) + "\n").encode())
    print("Coverage:", json.dumps(stats))
    print("API probe:", json.dumps(probe))
    print(f"Normalized CSV: {csv_path}; SHA-256: {csv_sha}")
    if not args.no_evidence:
        record = {"venue": "Binance USD-M", "instrument": "BTCUSDT perpetual", "requested_start": iso(start),
                  "requested_end_exclusive": iso(end), "status": stats["status"], "records": stats["records"],
                  "first_settlement": stats["first_settlement"], "last_settlement": stats["last_settlement"],
                  "cadence_hours": stats["cadence_hours"], "interior_missing_intervals": stats["interior_missing_intervals"],
                  "positive_count": stats["positive_count"], "negative_count": stats["negative_count"],
                  "zero_count": stats["zero_count"], "coverage_scope": scope}
        async def capture():
            table = qualia.table("algory-funding-coverage-03", title="Funding settlement coverage", replace_own=True)
            receipt = await table.write([record], row_ids=["binance-btcusdt-2021-2025"])
            await table.flush()
            print("Table receipt:", receipt)
        asyncio.run(capture())
    if stats["status"] != "complete":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
