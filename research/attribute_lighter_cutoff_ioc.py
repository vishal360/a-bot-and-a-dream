"""Describe fixed six-hour blocks of the pinned December 6-8 development IOC probe."""
from datetime import datetime, timezone
from math import ceil
from pathlib import Path

from verify_btc_funding_coverage import pinned_json, require


REPORT = (Path(__file__).resolve().parents[1] / "data" / "lighter-free-depth-20261206-20261208"
          / "cutoff-ioc-700ms" / "report.json")
REPORT_SHA = "fe0928aa3f88957196683238747231b211d6a1547d547e2ee9f88c15582e58d6"
START = datetime(2026, 12, 6, tzinfo=timezone.utc)
STEP_MS = 300_000
PER_BLOCK = 72


def summarize(rows):
    usable = sum(row["sides"]["buy"]["status"] != "unavailable" for row in rows)
    require(all((row["sides"]["buy"]["status"] == "unavailable") ==
                (row["sides"]["sell"]["status"] == "unavailable") for row in rows),
            "Cannot use a shared book coverage count")
    pairs = []
    for side in ("buy", "sell"):
        probes = [row["sides"][side] for row in rows]
        full = [p for p in probes if p["status"] == "filled"]
        costs = sorted(p["fill"]["costVsMidMilliBps"] for p in full)
        inside = sum(p["within5Bps"] for p in full)
        partial = sum(p["status"] == "partial" for p in probes)
        require(len(full) + partial == usable, "Unexpected usable-book disposition")
        p95 = costs[ceil(0.95 * len(costs)) - 1] / 1000 if costs else None
        pairs.append((inside, len(full) - inside, partial, p95))
    return usable, pairs


def main():
    report, _ = pinned_json(REPORT, REPORT_SHA, 1 << 20)
    rows = report["observations"]
    start_ms = int(START.timestamp()) * 1000
    expected = [start_ms + i * STEP_MS for i in range(1, 865)]
    require([r["timeMs"] for r in rows] == expected, "Unexpected development clock")
    print("day blockStartUTC scheduled usable buy(in5 out5 partial p95bps) sell(in5 out5 partial p95bps)")
    blocks = [rows[i:i + PER_BLOCK] for i in range(0, len(rows), PER_BLOCK)]
    for day in (0, 1, 2, None):
        for block in range(4):
            sample = (blocks[day * 4 + block] if day is not None else
                      [row for group in blocks[block::4] for row in group])
            usable, sides = summarize(sample)
            label = f"2026-12-{6 + day:02d}" if day is not None else "pooled"
            print(label, f"{6 * block:02d}:00", len(sample), usable, *sides)


if __name__ == "__main__":
    main()
