#!/usr/bin/env python3
"""Download and validate Binance USD-M BTCUSDT hourly monthly archives.

Run: python algory-qualia-results/02-history/collect_binance_history.py
The canonical CSV is written only if every requested month passes all checks.
Use --start/--end and --root for a separate smoke test; --no-evidence skips the
Qualia table for that test. The production defaults cover 2021-01 to 2025-12.
"""
import argparse
import asyncio
import calendar
import concurrent.futures
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
import urllib.request
import zipfile
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

import qualia
from tqdm import tqdm

COLUMNS = ["open_time_ms", "open", "high", "low", "close", "volume", "close_time_ms", "quote_volume", "trades", "taker_buy_base", "taker_buy_quote", "ignore"]
BASE = "https://data.binance.vision/data/futures/um/monthly/klines/BTCUSDT/1h"
HOUR_MS = 3_600_000
DEFAULT_ROOT = "algory-qualia-results/02-history"


def months_between(start, end):
    sy, sm = map(int, start.split("-"))
    ey, em = map(int, end.split("-"))
    if not (1 <= sm <= 12 and 1 <= em <= 12 and (sy, sm) <= (ey, em)):
        raise ValueError("invalid month interval")
    for index in range(sy * 12 + sm - 1, ey * 12 + em):
        yield index // 12, index % 12 + 1


def atomic_bytes(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=".partial-")
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(payload)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": "qualia-btc-history/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def month_bounds(year, month):
    start = datetime(year, month, 1, tzinfo=timezone.utc)
    end_year, end_month = (year + 1, 1) if month == 12 else (year, month + 1)
    end = datetime(end_year, end_month, 1, tzinfo=timezone.utc)
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


def validate_archive(data, filename, year, month):
    start, end = month_bounds(year, month)
    expected = set(range(start, end, HOUR_MS))
    rows = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        expected_csv = filename.removesuffix(".zip") + ".csv"
        if names != [expected_csv]:
            raise ValueError(f"unexpected archive members: {names}")
        with archive.open(names[0]) as entry:
            reader = csv.reader(io.TextIOWrapper(entry, encoding="utf-8-sig", newline=""))
            for line_number, row in enumerate(reader, 1):
                if line_number == 1 and row and row[0] == "open_time":
                    continue
                if len(row) != len(COLUMNS):
                    raise ValueError(f"line {line_number}: expected 12 columns, got {len(row)}")
                try:
                    timestamp, close_time, trades = int(row[0]), int(row[6]), int(row[8])
                    o, h, l, c, volume = map(Decimal, row[1:6])
                    quote = Decimal(row[7])
                    taker_base, taker_quote = map(Decimal, row[9:11])
                except (ValueError, InvalidOperation) as exc:
                    raise ValueError(f"line {line_number}: malformed number: {exc}") from exc
                values = (o, h, l, c, volume, quote, taker_base, taker_quote)
                if not all(value.is_finite() for value in values):
                    raise ValueError(f"line {line_number}: nonfinite numeric field")
                if not (start <= timestamp < end and timestamp % HOUR_MS == 0 and close_time == timestamp + HOUR_MS - 1):
                    raise ValueError(f"line {line_number}: timestamp outside month or not an hourly bar")
                if not (0 < l <= min(o, c) <= max(o, c) <= h and volume >= 0 and quote >= 0 and taker_base >= 0 and taker_quote >= 0 and trades >= 0):
                    raise ValueError(f"line {line_number}: inconsistent OHLC or negative activity")
                rows.append(row)
    times = [int(row[0]) for row in rows]
    observed = set(times)
    duplicates = len(times) - len(observed)
    missing = len(expected - observed)
    if duplicates or missing or len(rows) != len(expected) or times != sorted(times):
        raise ValueError(f"coverage failure: observed={len(rows)} duplicate={duplicates} missing={missing} sorted={times == sorted(times)}")
    return rows, duplicates, missing


def collect_month(year, month, root):
    month_id = f"{year:04d}-{month:02d}"
    filename = f"BTCUSDT-1h-{month_id}.zip"
    archive_path = root / "raw" / filename
    checksum_path = root / "raw" / (filename + ".CHECKSUM")
    expected_hours = calendar.monthrange(year, month)[1] * 24
    record = {"year": year, "month": month, "expected_hours": expected_hours,
              "observed_hours": -1, "duplicate_hours": -1, "missing_hours": -1,
              "checksum_ok": False, "sha256": "", "status": "failed"}
    detail = {"month": month_id, "archive_url": f"{BASE}/{filename}",
              "checksum_url": f"{BASE}/{filename}.CHECKSUM", "archive_path": str(archive_path),
              "checksum_path": str(checksum_path)}
    try:
        checksum_bytes = fetch(detail["checksum_url"])
        atomic_bytes(checksum_path, checksum_bytes)
        checksum_text = checksum_bytes.decode("ascii").strip()
        match = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?([^\s]+)", checksum_text)
        if not match or match.group(2) != filename:
            raise ValueError(f"invalid checksum record: {checksum_text!r}")
        expected_digest = match.group(1).lower()
        if archive_path.exists() and hashlib.sha256(archive_path.read_bytes()).hexdigest() == expected_digest:
            data = archive_path.read_bytes()
        else:
            data = fetch(detail["archive_url"])
            atomic_bytes(archive_path, data)
        digest = hashlib.sha256(data).hexdigest()
        record["sha256"] = digest
        record["checksum_ok"] = digest == expected_digest
        detail["expected_sha256"] = expected_digest
        if not record["checksum_ok"]:
            raise ValueError("SHA-256 checksum mismatch")
        rows, duplicates, missing = validate_archive(data, filename, year, month)
        record.update(observed_hours=len(rows), duplicate_hours=duplicates, missing_hours=missing, status="ok")
        detail["error"] = None
        return record, detail, rows
    except Exception as exc:
        detail["error"] = f"{type(exc).__name__}: {exc}"
        return record, detail, []


def export_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=".partial-", text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as output:
            writer = csv.writer(output, lineterminator="\n")
            writer.writerow(COLUMNS)
            writer.writerows(rows)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", default="2021-01")
    parser.add_argument("--end", default="2025-12")
    parser.add_argument("--root", default=DEFAULT_ROOT)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--no-evidence", action="store_true")
    args = parser.parse_args()
    root = Path(args.root)
    months = list(months_between(args.start, args.end))
    results = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = {executor.submit(collect_month, y, m, root): (y, m) for y, m in months}
        for future in tqdm(concurrent.futures.as_completed(futures), total=len(futures), desc="Monthly archives"):
            results[futures[future]] = future.result()
    records = [results[key][0] for key in months]
    details = [results[key][1] for key in months]
    failures = [detail for record, detail in zip(records, details) if record["status"] != "ok"]
    canonical = root / "data" / "btcusdt-1h.csv"
    if failures:
        if canonical.exists():
            canonical.unlink()
        canonical_digest = None
    else:
        rows = [row for key in months for row in results[key][2]]
        start, _ = month_bounds(*months[0])
        _, end = month_bounds(*months[-1])
        if len(rows) != (end - start) // HOUR_MS or any(int(row[0]) != start + i * HOUR_MS for i, row in enumerate(rows)):
            raise RuntimeError("cross-month continuity validation failed")
        if args.start == "2021-01" and args.end == "2025-12" and len(rows) != 43824:
            raise RuntimeError(f"unexpected five-year row count: {len(rows)}")
        export_csv(canonical, rows)
        canonical_digest = hashlib.sha256(canonical.read_bytes()).hexdigest()
    manifest = {"source": BASE, "start_month": args.start, "end_month": args.end,
                "canonical_csv": str(canonical) if not failures else None,
                "canonical_sha256": canonical_digest, "expected_hours": sum(r["expected_hours"] for r in records),
                "observed_hours": sum(r["observed_hours"] for r in records if r["observed_hours"] >= 0),
                "failed_months": len(failures), "months": [{**r, **d} for r, d in zip(records, details)],
                "unknown_counts_sentinel": -1}
    atomic_bytes(root / "source-manifest.json", (json.dumps(manifest, indent=2) + "\n").encode())
    print(f"Months: {len(months)}; failed: {len(failures)}; validated hours: {manifest['observed_hours']}; expected: {manifest['expected_hours']}")
    for failure in failures:
        print(f"FAILED {failure['month']}: {failure['error']}")
    if not args.no_evidence:
        async def record_results():
            table = qualia.table("algory-binance-history-months", title="Binance BTCUSDT hourly archive checks by month", replace_own=True)
            receipt = await table.write(records, row_ids=[f"{y:04d}-{m:02d}" for y, m in months])
            await table.flush()
            print("Table receipt:", receipt)
        asyncio.run(record_results())
    if failures:
        raise SystemExit(1)
    print(f"Canonical CSV: {canonical}; SHA-256: {canonical_digest}")


if __name__ == "__main__":
    main()
