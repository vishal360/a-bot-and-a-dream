#!/usr/bin/env python3
"""Verify exported rows against every stored source archive and checksum."""
import asyncio
import csv
import hashlib
import io
import json
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import qualia

ROOT = Path(__file__).parent
COLUMNS = ["open_time_ms", "open", "high", "low", "close", "volume", "close_time_ms", "quote_volume", "trades", "taker_buy_base", "taker_buy_quote", "ignore"]


def main():
    manifest = json.loads((ROOT / "source-manifest.json").read_text())
    assert manifest["start_month"] == "2021-01" and manifest["end_month"] == "2025-12"
    assert len(manifest["months"]) == 60 and manifest["failed_months"] == 0
    csv_path = ROOT / "data" / "btcusdt-1h.csv"
    assert hashlib.sha256(csv_path.read_bytes()).hexdigest() == manifest["canonical_sha256"]
    count = 0
    start = int(datetime(2021, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    with csv_path.open(newline="", encoding="utf-8") as exported:
        reader = csv.reader(exported)
        assert next(reader) == COLUMNS
        for month in manifest["months"]:
            name = f"BTCUSDT-1h-{month['month']}.zip"
            source = ROOT / "raw" / name
            checksum = (ROOT / "raw" / (name + ".CHECKSUM")).read_text().strip()
            match = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?([^\s]+)", checksum)
            assert match and match.group(2) == name
            assert hashlib.sha256(source.read_bytes()).hexdigest() == match.group(1).lower() == month["sha256"]
            source_count = 0
            with zipfile.ZipFile(source) as archive:
                with archive.open(name[:-4] + ".csv") as raw:
                    source_reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
                    for raw_row in source_reader:
                        if raw_row and raw_row[0] == "open_time":
                            continue
                        exported_row = next(reader)
                        assert raw_row == exported_row, f"row {count}: differs from source"
                        assert int(exported_row[0]) == start + count * 3_600_000
                        count += 1
                        source_count += 1
            assert source_count == month["expected_hours"] == month["observed_hours"]
        assert next(reader, None) is None
    assert count == 43824
    canonical_sha256 = hashlib.sha256(csv_path.read_bytes()).hexdigest()
    async def capture(canonical_sha256, rows_match_sources):
        digest_receipt = await qualia.add_evidence("canonical_sha256", description="SHA-256 of the independently verified canonical Binance BTCUSDT hourly CSV")
        rows_receipt = await qualia.add_evidence("rows_match_sources", description="The exported rows match all verified source archive rows exactly and form a continuous hourly series")
        print("Digest evidence:", digest_receipt)
        print("Row verification evidence:", rows_receipt)
    asyncio.run(capture(canonical_sha256, True))
    print(f"Verified {count} exact source rows, {len(manifest['months'])} archive checksums, UTC continuity and CSV SHA-256 {canonical_sha256}.")


if __name__ == "__main__":
    main()
