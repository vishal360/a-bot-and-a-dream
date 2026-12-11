"""Measure the longest observed receipt-to-receipt span in the 11-day development block."""
import argparse
from datetime import timedelta
from pathlib import Path

import duckdb

from audit_lighter_full_hour_windows import DATA, INPUTS, START, intervals
from audit_lighter_run_endings import utc
from collect_lighter_free_depth import bind_file, retained
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_depth_range import HOUR

LIMIT = 1_500_000_000


def audit():
    hours = []
    for directory, pin, count in INPUTS:
        root = DATA / directory
        report, _ = pinned_json(root / "clock-and-nonce-audit-v2.json", pin, 1 << 20)
        inventory, _ = pinned_json(root / "sources.json", report["inventorySha256"], 1 << 20)
        require(report["authority"]["developmentOnly"] is True and report["market"] == inventory["market"] == 1
                and report["policy"]["maxReceiptGapNs"] == LIMIT and len(inventory["hours"]) == count
                and len(report["hours"]) == count, "Unexpected development inputs")
        for row, source in zip(report["hours"], inventory["hours"], strict=True):
            start = START + timedelta(hours=len(hours))
            identity = start.date().isoformat(), start.hour
            require((row["date"], row["hour"]) == (source["date"], source["hour"]) == identity
                    and row["state"] == source["status"] == "available", "Incomplete or noncontiguous inventory")
            hours.append((root / start.strftime("%Y-%m-%dT%H"), row, source, int(start.timestamp()) * 10**9))
    spans = list(intervals([row["maxReceiptGapNs"] <= LIMIT for _, row, _, _ in hours]))
    longest_block = max(length for length, _ in spans)
    # A receipt span as long as that block contains >= length-1 whole UTC hours.
    # Check the adjoining hour on either side; each contains a gap or is outside the data.
    candidates = [(length, start) for length, start in spans if length >= longest_block - 1]
    results = []
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        for length, index in candidates:
            first = previous = best = None
            source_pins = {}
            for folder, row, source, start in hours[max(0, index - 1):index + length + 1]:
                require(retained(folder, row["date"], row["hour"]) == source, "Unpinned raw source")
                times = db.execute("SELECT DISTINCT received_time FROM read_parquet(?) ORDER BY received_time",
                                   [str(folder / source["file"])]).fetchall()
                require(times and start <= times[0][0] <= times[-1][0] < start + HOUR, "Receipt outside source hour")
                last_in_hour = start
                largest_gap = 0
                for (stamp,) in times:
                    largest_gap = max(largest_gap, stamp - last_in_hour)
                    last_in_hour = stamp
                    if previous is None or stamp - previous > LIMIT:
                        first = stamp
                    previous = stamp
                    if best is None or stamp - first > best[1] - best[0]:
                        best = first, stamp
                require(max(largest_gap, start + HOUR - last_in_hour) == row["maxReceiptGapNs"],
                        "Raw receipt gaps differ from pinned audit")
                require(retained(folder, row["date"], row["hour"]) == source, "Raw source changed during replay")
                source_pins[folder.name] = source["sha256"]
            results.append({"firstReceiptUtc": utc(best[0]), "lastReceiptUtc": utc(best[1]),
                            "durationNs": best[1] - best[0], "sourcePins": source_pins})
    maximum = max(row["durationNs"] for row in results)
    require(maximum >= longest_block * HOUR, "Candidate reduction did not prove a global maximum")
    return {"scope": "BTC market 1, receipt-to-receipt only", "developmentOnly": True, "market": 1,
            "scheduledHours": len(hours), "maxGapNs": LIMIT, "clockAuditPins": [pin for _, pin, _ in INPUTS],
            "longestWholeHourBlock": longest_block, "candidates": results, "maximumDurationNs": maximum,
            "continuousRecorderLineageVerified": False, "executionQualified": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    report = audit()
    print("receipt sha256:", bind_file(args.receipt, report))
    for row in report["candidates"]:
        print(row["firstReceiptUtc"], row["lastReceiptUtc"], row["durationNs"], "ns")
