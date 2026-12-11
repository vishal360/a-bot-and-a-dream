#!/usr/bin/env python3
"""Measure archive calc_time offsets from the observed eight-hour UTC grid."""
import asyncio
import csv
from pathlib import Path

import qualia

ROOT = Path(__file__).parent
PERIOD_MS = 8 * 3_600_000


def main():
    with (ROOT / "data" / "btcusdt-funding.csv").open(newline="", encoding="utf-8") as source:
        rows = list(csv.DictReader(source))
    if not rows or any(row["funding_interval_hours"] != "8" for row in rows):
        raise ValueError("grid diagnostic requires the observed all-eight-hour source series")
    offsets = [((int(row["calc_time_ms"]) + PERIOD_MS // 2) % PERIOD_MS) - PERIOD_MS // 2 for row in rows]
    record = {"records": len(rows), "before_grid": sum(x < 0 for x in offsets),
              "on_grid": sum(x == 0 for x in offsets), "after_grid": sum(x > 0 for x in offsets),
              "min_offset_ms": min(offsets), "max_offset_ms": max(offsets)}
    async def save():
        table = qualia.table("algory-binance-funding-timing-03", title="Funding timestamp offsets from eight-hour grid", replace_own=True)
        receipt = await table.write([record], row_ids=["binance-btcusdt-2021-2025"])
        await table.flush()
        print("Timing table receipt:", receipt)
    asyncio.run(save())
    print("Signed offsets (archive timestamp minus nearest grid point):", record)


if __name__ == "__main__":
    main()
