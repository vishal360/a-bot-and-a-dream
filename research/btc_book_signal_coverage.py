"""Audit causal book-imbalance inputs on three fixed Lighter development days."""
import argparse
from collections import Counter
from fractions import Fraction
import hashlib
import json
from pathlib import Path

from btc_execution_cost_envelope import AGE, DAY, MICROS, STEP, parse_book, pinned_snapshot_days, read_snapshots
from verify_btc_funding_coverage import pinned_json, require

LOOKBACK = 30 * MICROS
MAX_RECEIPT_GAP = 1_500_000
HOUR = 3600 * MICROS
MOVE_BANDS = ("below-5-bps", "5-to-25-bps", "at-least-25-bps")


def prior_moves(candles):
    result = {}
    for candle in candles:
        opened, closed = candle["openTime"], candle["closeTime"]
        start, end = Fraction(candle["open"]), Fraction(candle["close"])
        require(type(opened) is int and opened >= 0 and opened % (STEP // 1000) == 0 and
                closed == opened + STEP // 1000 - 1 and start > 0 and end > 0, "Invalid prior candle")
        following = (closed + 1) * 1000
        require(following not in result, "Duplicate prior candle")
        magnitude = abs(end - start) * 10_000 / start
        result[following] = MOVE_BANDS[0 if magnitude < 5 else 1 if magnitude < 25 else 2]
    return result


def quote_at(cutoff, latest, conflict):
    if latest is None:
        return {"status": "no-earlier-receipt"}
    ordinal, publication, receipt, levels = latest
    require(receipt < cutoff, "Simultaneous or future receipt at a cutoff")
    identity = {"row": ordinal, "publicationUs": publication, "receiptUs": receipt}
    if conflict:
        return {**identity, "status": "ambiguous-receipt"}
    if publication > receipt:
        return {**identity, "status": "publication-after-receipt"}
    if cutoff - publication > AGE:
        return {**identity, "status": "stale"}
    try:
        book = parse_book(levels)
    except ValueError:
        return {**identity, "status": "invalid-ladder"}
    if not book or any(len(side) != 5 for side in book):
        return {**identity, "status": "incomplete-ladder"}
    ask_amount, bid_amount = (sum(quantity for _, quantity in side) for side in book)
    imbalance = (bid_amount - ask_amount) / (bid_amount + ask_amount)
    return {**identity, "status": "usable", "imbalancePpm": round(imbalance * MICROS)}


def audit_day(rows, start, moves):
    decisions = range(start + STEP, start + DAY, STEP)
    cutoffs = [cutoff for decision in decisions for cutoff in (decision - LOOKBACK, decision)]
    results = []
    latest, conflicted = None, False
    previous_receipt, day_max_gap = start, 0
    count = future_publications = conflicting_receipts = cutoff_index = 0
    active_start = active_last = active_max_gap = 0
    active_fresh_receipts = 0
    earlier = None

    def seal(cutoff):
        nonlocal cutoff_index, active_start, active_last, active_max_gap, active_fresh_receipts, earlier
        quote = quote_at(cutoff, latest, conflicted)
        if cutoff_index % 2 == 0:
            earlier = quote
            active_start = active_last = cutoff
            active_max_gap = active_fresh_receipts = 0
        else:
            require(active_start == cutoff - LOOKBACK and earlier is not None, "Invalid paired audit schedule")
            move = moves.get(cutoff)
            require(move in MOVE_BANDS, "Pinned prior candle absent for a scheduled decision")
            gap = max(active_max_gap, cutoff - active_last)
            reasons = [f"{name}:{endpoint['status']}" for name, endpoint in (("earlier", earlier), ("decision", quote))
                       if endpoint["status"] != "usable"]
            if gap > MAX_RECEIPT_GAP:
                reasons.append("receipt-gap")
            delta = quote["imbalancePpm"] - earlier["imbalancePpm"] if not reasons else None
            results.append({"timeUs": cutoff, "priorCandleMove": move, "earlier": earlier, "decision": quote,
                            "largestFreshReceiptGapUs": gap, "freshReceiptInstants": active_fresh_receipts,
                            "unavailableReasons": reasons, "imbalanceDeltaPpm": delta})
        cutoff_index += 1

    for count, (publication, receipt, levels) in enumerate(rows, 1):
        require(start <= receipt < start + DAY and receipt >= previous_receipt, "Snapshot receipts are outside their UTC day or regress")
        while cutoff_index < len(cutoffs) and cutoffs[cutoff_index] <= receipt:
            seal(cutoffs[cutoff_index])
        if latest is not None and latest[2] == receipt:
            if not conflicted and (latest[1] != publication or latest[3] != levels):
                conflicting_receipts += 1
                conflicted = True
        else:
            latest = (count, publication, receipt, levels)
            conflicted = False
        day_max_gap = max(day_max_gap, receipt - previous_receipt)
        previous_receipt = receipt
        future_publications += publication > receipt
        if cutoff_index % 2 and 0 <= receipt - publication <= AGE and (not active_fresh_receipts or receipt > active_last):
            active_max_gap = max(active_max_gap, receipt - active_last)
            active_last = receipt
            active_fresh_receipts += 1
    require(count > 0, "Empty snapshot day")
    while cutoff_index < len(cutoffs):
        seal(cutoffs[cutoff_index])
    return {"snapshotRows": count, "publicationAfterReceiptRows": future_publications,
            "conflictingReceiptInstants": conflicting_receipts, "largestRawReceiptGapUs": max(day_max_gap, start + DAY - previous_receipt),
            "decisions": results}


def coverage(rows):
    reasons = Counter(reason for row in rows for reason in row["unavailableReasons"])
    available = sum(not row["unavailableReasons"] for row in rows)
    return {"scheduled": len(rows), "available": available, "unavailable": len(rows) - available,
            "reasons": dict(sorted(reasons.items())),
            "worstFreshReceiptGapUs": max((row["largestFreshReceiptGapUs"] for row in rows), default=None)}


def replay(inventory, inventory_pin, candles, candle_pin):
    candle_rows, _ = pinned_json(candles, candle_pin, 8 * 1024 * 1024)
    moves = prior_moves(candle_rows)
    days = {label: audit_day(read_snapshots(path), start, moves)
            for label, start, path in pinned_snapshot_days(inventory, inventory_pin)}
    rows = [row for day in days.values() for row in day["decisions"]]
    require(len(rows) == 861, "Fixed decision population differs")
    return {
        "schema": "algory-lighter-btc-book-signal-coverage-v1",
        "inventorySha256": inventory_pin, "priorCandlesSha256": candle_pin,
        "policy": {"decisionStepUs": STEP, "lookbackUs": LOOKBACK, "maxPublicationAgeUs": AGE,
                   "maxFreshReceiptGapUs": MAX_RECEIPT_GAP, "levelsPerSide": 5, "market": 1},
        "days": days, "overall": coverage(rows),
        "daily": {label: coverage(day["decisions"]) for label, day in days.items()},
        "fourHourUtc": {str(hour): coverage([row for row in rows if hour <= row["timeUs"] % DAY // HOUR < hour + 4])
                        for hour in range(0, 24, 4)},
        "priorCandleMove": {band: coverage([row for row in rows if row["priorCandleMove"] == band]) for band in MOVE_BANDS},
        "authority": {"developmentOnly": True, "strategyScored": False, "liveAvailabilityVerified": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("run", "verify"))
    parser.add_argument("inventory", type=Path)
    parser.add_argument("inventory_sha256")
    parser.add_argument("candles", type=Path)
    parser.add_argument("candles_sha256")
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    report = replay(args.inventory, args.inventory_sha256, args.candles, args.candles_sha256)
    raw = (json.dumps(report, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if args.action == "run":
        with args.report.open("xb") as output:
            output.write(raw)
    else:
        require(args.report.stat().st_size == len(raw) and args.report.read_bytes() == raw, "Book signal coverage differs from the retained result")
    print(json.dumps({"reportSha256": hashlib.sha256(raw).hexdigest(), **report["overall"]}))
