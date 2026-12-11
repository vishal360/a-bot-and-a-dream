#!/usr/bin/env python3
"""Verify normalized CSV values against all stored, checksummed archives."""
import csv
import hashlib
import io
import json
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent


def main():
    report = json.loads((ROOT / "coverage-report.json").read_text())
    csv_path = ROOT / "data" / "btcusdt-funding.csv"
    assert hashlib.sha256(csv_path.read_bytes()).hexdigest() == report["normalized_sha256"]
    matched = 0
    with csv_path.open(encoding="utf-8", newline="") as file:
        export = csv.DictReader(file)
        assert export.fieldnames == ["calc_time_ms", "calc_time_utc", "funding_interval_hours", "last_funding_rate", "mark_price"]
        for month in report["months"]:
            assert month["status"] == "ok"
            name = "BTCUSDT-fundingRate-" + month["month"] + ".zip"
            path = ROOT / "raw" / name
            checksum = (ROOT / "raw" / (name + ".CHECKSUM")).read_text().strip()
            match = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?([^\s]+)", checksum)
            assert match and match.group(2) == name
            assert hashlib.sha256(path.read_bytes()).hexdigest() == match.group(1).lower() == month["sha256"]
            with zipfile.ZipFile(path) as archive:
                with archive.open(name[:-4] + ".csv") as source:
                    for row in csv.DictReader(io.TextIOWrapper(source, encoding="utf-8-sig", newline="")):
                        actual = next(export)
                        assert actual["calc_time_ms"] == row["calc_time"]
                        assert actual["funding_interval_hours"] == row["funding_interval_hours"]
                        assert actual["last_funding_rate"] == row["last_funding_rate"]
                        assert actual["mark_price"] == ""
                        matched += 1
        assert next(export, None) is None
    assert matched == report["coverage"]["records"]
    print(f"Verified {matched} normalized source records and {len(report['months'])} archive checksums; missing mark prices remain blank.")


if __name__ == "__main__":
    main()
