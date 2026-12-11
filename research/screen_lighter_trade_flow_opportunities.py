"""Compare a fixed timely trade-flow filter with the existing price-only control."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import re

from btc_book_opportunity import CLOSES, STEP_MS, candle_closes, price_opportunity
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require

ATOM = re.compile(r"(?:0|[1-9]\d{0,19})", re.ASCII)
MISSING = {"no-receipt", "stale-receipt", "incomplete-lookback", "no-ordinary-trades"}
INSTANTS = [
    "2026-09-01T00:05", "2026-09-01T00:10",
    "2026-11-01T12:00", "2026-11-01T12:05", "2026-11-01T12:10",
    "2026-11-01T12:15", "2026-11-01T12:20", "2026-11-01T12:25",
    "2026-12-01T09:05", "2026-12-01T09:10", "2026-12-01T09:15",
]


def decision(row, closes):
    time_ms, status = row["decisionMs"], row["status"]
    buy, sell, count, age = (row[key] for key in ("buyAtoms", "sellAtoms", "ordinaryTrades", "receiptAgeNs"))
    require(type(time_ms) is int and time_ms > 0 and time_ms % STEP_MS == 0, "Invalid five-minute trade cutoff")
    positive = None
    if status == "observed":
        require(all(isinstance(value, str) and ATOM.fullmatch(value) for value in (buy, sell, age)) and
                int(buy) + int(sell) > 0 and 0 < int(age) <= 5_000_000_000 and type(count) is int and count > 0,
                "Invalid observed trade flow")
        positive = int(buy) > int(sell)
    else:
        require(status in MISSING and buy is None and sell is None and count is None, "Unavailable flow must have no trade features")
    price = price_opportunity(closes, time_ms * 1000)
    return {"decisionMs": time_ms, "tradeAvailability": status, "priceOpportunity": price,
            "aggressiveBuyVolumeDominates": positive, "tradeFilteredOpportunity": None if positive is None or price is None else price and positive}


def summarize(decisions):
    return {
        "scheduled": len(decisions),
        "priceInputsMissing": sum(row["priceOpportunity"] is None for row in decisions),
        "commonInputs": sum(row["tradeFilteredOpportunity"] is not None for row in decisions),
        "priceOpportunities": sum(row["priceOpportunity"] is True for row in decisions),
        "priceOpportunitiesOnCommonInputs": sum(row["priceOpportunity"] is True and row["tradeFilteredOpportunity"] is not None
                                               for row in decisions),
        "priceOpportunitiesWithoutTradeInput": sum(row["priceOpportunity"] is True and row["tradeFilteredOpportunity"] is None
                                                   for row in decisions),
        "tradeFilteredOpportunities": sum(row["tradeFilteredOpportunity"] is True for row in decisions),
    }


def merge_closes(closes, partition):
    require(partition, "Empty candle partition")
    for close_time, price in partition.items():
        require(close_time not in closes or closes[close_time] == price, "Overlapping candle closes disagree")
        closes[close_time] = price


def screen(report_path, report_pin, candles, pins):
    report, _ = pinned_json(report_path, report_pin, 32 * 1024)
    require(report["schema"] == "algory-lighter-btc-trade-continuity-audit-v1" and report["marketId"] == 1 and
            report["lookbackSeconds"] == 30 and report["maximumReceiptGapSeconds"] == 5 and
            report["developmentOnly"] is True and report["tradeCoverageQualified"] is False and
            report["strategyScored"] is False and report["ordersAuthorized"] is False,
            "Expected a pinned development trade continuity report")
    expected = [int(datetime.fromisoformat(value + "+00:00").timestamp()) * 1000 for value in INSTANTS]
    require([row["decisionMs"] for row in report["decisions"]] == expected, "Trade decision schedule differs from the fixed plan")
    closes = {}
    for path, pin in zip(candles, pins, strict=True):
        rows, _ = pinned_json(path, pin, 8 * 1024 * 1024)
        merge_closes(closes, candle_closes(rows))
    decisions = [decision(row, closes) for row in report["decisions"]]
    daily = {day: summarize([row for row in decisions if
                            datetime.fromtimestamp(row["decisionMs"] / 1000, timezone.utc).date().isoformat() == day])
             for day in dict.fromkeys(value[:10] for value in INSTANTS)}
    return {"schema": "algory-lighter-btc-trade-opportunities-v1", "marketId": 1, "continuityReportSha256": report_pin,
            "candleSha256": list(pins), "policy": {"closeCount": CLOSES, "priceChangeMultiple": 2,
            "nominalLagBars": 1, "tradeLookbackSeconds": 30, "tradeFilter": "aggressive-buy-volume-greater-than-sell"},
            "totals": summarize(decisions), "daily": daily, "decisions": decisions, "developmentOnly": True,
            "strategyScored": False, "ordersAuthorized": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("continuity", type=Path)
    parser.add_argument("continuity_sha256")
    parser.add_argument("earlier_candles", type=Path)
    parser.add_argument("earlier_sha256")
    parser.add_argument("later_candles", type=Path)
    parser.add_argument("later_sha256")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    output = args.output.absolute()
    require(output.resolve() == output, "Trade opportunity output resolves through an alias")
    result = screen(args.continuity, args.continuity_sha256, (args.earlier_candles, args.later_candles),
                    (args.earlier_sha256, args.later_sha256))
    print(canonical({"reportSha256": bind_file(output, result), **result["totals"]}).decode(), end="")
