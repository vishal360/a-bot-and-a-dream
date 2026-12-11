"""Reproduce the fixed Lighter feasibility receipt independently with Decimal prices."""
import argparse
import hashlib
import json
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

HOUR = 3_600_000
DAY = 24 * HOUR
FIVE_MINUTES = 300_000


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def body_digest(body):
    return digest(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_anchored(path, field, expected):
    record = json.loads(path.read_bytes())
    require(record.pop(field) == expected == body_digest(record), f"{field} differs from the external pin")
    return record


def reconstruct_prices(raw, plan):
    sample = plan["sample"]
    require(digest(raw) == sample["candleSha256"], "Development candle pin mismatch")
    rows = json.loads(raw, parse_float=Decimal)
    expected = (sample["toMs"] - sample["fromMs"]) // FIVE_MINUTES
    require(len(rows) == expected and expected % 12 == 0, "Unexpected candle count")
    for index, row in enumerate(rows):
        start = sample["fromMs"] + index * FIVE_MINUTES
        require(row["openTime"] == start and row["closeTime"] == start + FIVE_MINUTES - 1, "Non-contiguous candles")
    return [
        (Decimal(rows[index + 11]["close"]), max(row["high"] for row in rows[index:index + 12]),
         min(row["low"] for row in rows[index:index + 12]))
        for index in range(0, len(rows), 12)
    ]


def entry_signal(rule, prices, index):
    close, high, low = prices[index]
    if rule["id"] == "hourly-shock-reversion-v1":
        drop = (1 - Fraction(close) / Fraction(prices[index - 1][0])) * 10_000
        return (
            rule["minimumHourlyDropBps"] <= drop <= rule["maximumHourlyDropBps"]
            and high > low
            and Fraction(close - low) / Fraction(high - low) * 100 >= rule["minimumCloseInRangePct"]
        )
    require(rule["id"] == "hourly-range-release-v1", "Unknown fixed hypothesis")
    start = index - rule["compressionHours"]
    compressed = prices[start:index]
    reference = prices[start - rule["referenceHours"]:start]
    compressed_range = Fraction(sum(bar[1] - bar[2] for bar in compressed)) / len(compressed)
    reference_range = Fraction(sum(bar[1] - bar[2] for bar in reference)) / len(reference)
    return (
        reference_range > 0 and compressed_range > 0
        and compressed_range * 100 <= reference_range * rule["maximumCompressedRangePct"]
        and (high - low) * 100 >= compressed_range * rule["minimumBreakoutRangePct"]
        and close > max(bar[1] for bar in compressed)
    )


def reconstruct_candidate(rule, prices, start, warmup, assumptions):
    entries, exits = [], []
    index = warmup
    while index < len(prices) - 1:
        if not entry_signal(rule, prices, index):
            index += 1
            continue
        entries.append(start + (index + 1) * HOUR)
        index += rule["holdHours"]
        if index < len(prices) - 1:
            exits.append(start + (index + 1) * HOUR)
        index += 1
    terminal_open = len(entries) > len(exits)
    held = len(exits) * rule["holdHours"]
    if terminal_open:
        held += (start + len(prices) * HOUR - entries[-1]) // HOUR
    orders = len(entries) + len(exits)
    turnover = orders * assumptions["referenceQuoteUsd"]
    return {
        "id": rule["id"], "entries": entries, "exits": exits, "heldHours": held, "orderIntents": orders,
        "activeUtcDays": len({time // DAY for time in entries}), "openAtWindowEnd": terminal_open,
        "completedSignalCycles": len(exits), "capacity": [
            {"completionPct": percent, "impliedCompletedCycles": len(exits) * percent // 100}
            for percent in assumptions["completionPct"]
        ],
        "referenceTurnoverUsd": turnover, "frictionSensitivity": [
            {"bps": bps, "impliedFrictionMicros": str(turnover * bps * 100)}
            for bps in assumptions["frictionBpsOneWay"]
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candle_path", type=Path)
    parser.add_argument("plan_path", type=Path)
    parser.add_argument("report_path", type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("report_sha256")
    args = parser.parse_args()
    plan = read_anchored(args.plan_path, "planSha256", args.plan_sha256)
    report = read_anchored(args.report_path, "reportSha256", args.report_sha256)
    sample, assumptions = plan["sample"], plan["assumptions"]
    prices = reconstruct_prices(args.candle_path.read_bytes(), plan)
    block_hours = sample["blockDays"] * 24
    require(len(prices) == 3 * block_hours, "Plan must contain three separate development blocks")
    require(report["planSha256"] == args.plan_sha256 and report["scope"] == plan["scope"], "Report plan or scope mismatch")
    blocks = []
    for offset in range(0, len(prices), block_hours):
        start = sample["fromMs"] + offset * HOUR
        blocks.append({
            "fromMs": start, "toMs": start + block_hours * HOUR,
            "candidates": [
                reconstruct_candidate(rule, prices[offset:offset + block_hours], start, sample["warmupHours"], assumptions)
                for rule in plan["candidates"]
            ],
        })
    require(report["blocks"] == blocks, "Independent opportunity counts or order-intent timestamps differ")
    threshold_index = assumptions["completionPct"].index(assumptions["screenAtPct"])
    decisions = []
    for index, rule in enumerate(plan["candidates"]):
        capacity = [block["candidates"][index]["capacity"][threshold_index]["impliedCompletedCycles"] for block in blocks]
        decisions.append({
            "id": rule["id"], "capacities": capacity,
            "outcome": "passes-opportunity-screen" if min(capacity) >= assumptions["minimumCompletedCyclesPerBlock"]
            else "insufficient-signal-capacity",
        })
    require(report["decision"] == decisions, "Independent feasibility decisions differ")
    print(json.dumps({"verified": True, "hours": len(prices), "candidateBlocks": len(blocks) * len(decisions),
                      "planSha256": args.plan_sha256, "reportSha256": args.report_sha256}))


if __name__ == "__main__":
    main()
