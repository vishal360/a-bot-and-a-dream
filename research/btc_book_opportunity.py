"""Inventory a fixed Lighter BTC book filter and its price control without forward returns."""
import argparse
from fractions import Fraction
import hashlib
import json
from pathlib import Path
from statistics import median

from btc_book_execution_coverage import paired_inputs
from btc_execution_cost_envelope import DELAYS, STEP
from verify_btc_funding_coverage import pinned_json, require

STEP_MS = STEP // 1000
CLOSES = 14
MIN_DELTA = 100_000
DELAY = 700
COST_LIMIT = 5000


def candle_closes(candles):
    result = {}
    for row in candles:
        start, end = row["openTime"], row["closeTime"]
        require(type(start) is int and start >= 0 and start % STEP_MS == 0 and end == start + STEP_MS - 1 and
                end not in result, "Invalid or duplicated candle close")
        price = Fraction(row["close"])
        require(price > 0, "Nonpositive prior close")
        result[end] = price
    return result


def price_opportunity(closes, time_us):
    last = time_us // 1000 - STEP_MS - 1
    values = [closes.get(last - i * STEP_MS) for i in reversed(range(CLOSES))]
    if any(value is None for value in values):
        return None
    changes = [end / start - 1 for start, end in zip(values[:-1], values[1:], strict=True)]
    latest = changes[-1]
    return latest > 0 and latest >= 2 * median(abs(change) for change in changes[:-1])


def decision(closes, feature, probes):
    time, _, available, costs = probes
    require(time == feature["timeUs"], "Opportunity and execution clocks differ")
    price = price_opportunity(closes, time)
    book_opportunity = None
    if available and price is not None:
        imbalance = feature["decision"]["imbalancePpm"]
        require(type(imbalance) is int and abs(imbalance) <= 1_000_000, "Invalid endpoint imbalance")
        book_opportunity = price and imbalance > 0 and feature["imbalanceDeltaPpm"] >= MIN_DELTA
    cost = costs[DELAYS.index(DELAY)]
    return {"timeUs": time, "priceOpportunity": price, "bookOpportunity": book_opportunity,
            "bothModeledFullWithinCost": cost is not None and cost <= COST_LIMIT}


def summary(rows):
    return {
        "scheduled": len(rows), "priceHistoryMissing": sum(row["priceOpportunity"] is None for row in rows),
        "priceOpportunities": sum(row["priceOpportunity"] is True for row in rows),
        "commonInputs": sum(row["bookOpportunity"] is not None for row in rows),
        "priceOpportunitiesOnCommonInputs": sum(row["priceOpportunity"] is True and row["bookOpportunity"] is not None for row in rows),
        "priceOpportunitiesWithoutBook": sum(row["priceOpportunity"] is True and row["bookOpportunity"] is None for row in rows),
        "bookFilteredOpportunities": sum(row["bookOpportunity"] is True for row in rows),
        "bookFilteredWithIsolatedCostProbes": sum(row["bookOpportunity"] is True and row["bothModeledFullWithinCost"] for row in rows),
    }


def inventory(feature_path, feature_pin, envelope_path, envelope_pin, candle_path):
    feature, paired = paired_inputs(feature_path, feature_pin, envelope_path, envelope_pin)
    candle_pin = feature["priorCandlesSha256"]
    candle_rows, _ = pinned_json(candle_path, candle_pin, 8 * 1024 * 1024)
    closes = candle_closes(candle_rows)
    days = {label: [decision(closes, row, probes) for row, probes in zip(feature["days"][label]["decisions"], pairs, strict=True)]
            for label, pairs in paired.items()}
    return {
        "schema": "algory-lighter-btc-book-opportunity-v1", "bookCoverageSha256": feature_pin,
        "executionEnvelopeSha256": envelope_pin, "candleSha256": candle_pin,
        "policy": {"candleCloseCount": CLOSES, "delayMs": DELAY, "priceThresholdMultiple": 2,
                   "maxAdverseCostMilliBps": COST_LIMIT, "lagCompleteBars": 1, "minimumImbalanceDeltaPpm": MIN_DELTA},
        "overall": summary([row for rows in days.values() for row in rows]),
        "daily": {label: summary(rows) for label, rows in days.items()},
        "days": days,
        "authority": {"developmentOnly": True, "strategyScored": False, "roundTripsEstimated": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("run", "verify"))
    parser.add_argument("book_coverage", type=Path)
    parser.add_argument("book_sha256")
    parser.add_argument("execution_envelope", type=Path)
    parser.add_argument("envelope_sha256")
    parser.add_argument("candles", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    result = inventory(args.book_coverage, args.book_sha256, args.execution_envelope, args.envelope_sha256, args.candles)
    raw = (json.dumps(result, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if args.action == "run":
        with args.report.open("xb") as output:
            output.write(raw)
    else:
        require(args.report.stat().st_size == len(raw) and args.report.read_bytes() == raw, "Book opportunity inventory differs from the retained result")
    print(json.dumps({"reportSha256": hashlib.sha256(raw).hexdigest(), **result["overall"]}))
