"""Join pinned book coverage and isolated IOC probes without scoring a strategy."""
import argparse
from datetime import date
import hashlib
import json
from pathlib import Path

from btc_book_signal_coverage import HOUR, LOOKBACK, MAX_RECEIPT_GAP, MOVE_BANDS
from btc_execution_cost_envelope import AGE, DATES, DAY, DELAYS, LIMITS, MICROS, STEP
from verify_btc_funding_coverage import pinned_json, require

SIZE = "0.015"
FULL_ATOMS = "1500"
SIDES = {"buy", "sell"}
BOOK_SCHEMA = "algory-lighter-btc-book-signal-coverage-v1"
IOC_SCHEMA = "algory-lighter-btc-execution-cost-envelope-v1"


def probe_cost(scenario):
    fills = scenario["fills"]
    if scenario["quote"] is None:
        require(not fills, "Missing IOC quote cannot contain fills")
        return None
    selected = [fill for fill in fills if fill["requested"] == SIZE]
    require(len(selected) == 2 and {fill["side"] for fill in selected} == SIDES, "Both sized IOC probes are required")
    costs = []
    for fill in selected:
        require(fill["status"] in {"filled", "partial", "no-depth"}, "Unexpected IOC status")
        if fill["status"] == "filled":
            require(fill["filledAtoms"] == FULL_ATOMS and type(fill["costVsCandleMilliBps"]) is int, "Invalid full IOC probe")
            costs.append(fill["costVsCandleMilliBps"])
    return max(costs) if len(costs) == len(SIDES) else None


def pair_decisions(book, ioc, start):
    schedule = list(range(start + STEP, start + DAY, STEP))
    require([row["timeUs"] for row in book] == [row["timeUs"] for row in ioc] == schedule, "Book and IOC schedules differ")
    rows = []
    for feature, probes in zip(book, ioc, strict=True):
        delta = feature["imbalanceDeltaPpm"]
        reasons, move = feature["unavailableReasons"], feature["priorCandleMove"]
        available = not reasons
        require(isinstance(reasons, list) and move in MOVE_BANDS and
                (type(delta) is int and abs(delta) <= 2 * MICROS if available else delta is None), "Invalid feature availability")
        scenarios = probes["scenarios"]
        require(tuple(s["delayMs"] for s in scenarios) == DELAYS, "IOC delays differ")
        rows.append((feature["timeUs"], move, available, [probe_cost(s) for s in scenarios]))
    return rows


def summarize(rows):
    scenarios = []
    book_inputs = sum(row[2] for row in rows)
    for i, delay in enumerate(DELAYS):
        full = [row for row in rows if row[3][i] is not None]
        joined = [row[3][i] for row in full if row[2]]
        scenarios.append({"delayMs": delay, "bothModeledFull": len(full), "bookAndBothModeledFull": len(joined),
                          "bookAndBothWithinCost": {str(bps): sum(cost <= 1000 * bps for cost in joined) for bps in LIMITS}})
    return {"scheduled": len(rows), "bookInputs": book_inputs, "scenarios": scenarios}


def paired_inputs(feature_path, feature_pin, envelope_path, envelope_pin):
    feature, _ = pinned_json(feature_path, feature_pin, 2 * 1024 * 1024)
    envelope, _ = pinned_json(envelope_path, envelope_pin, 8 * 1024 * 1024)
    require(feature["schema"] == BOOK_SCHEMA and envelope["schema"] == IOC_SCHEMA and
            feature["inventorySha256"] == envelope["snapshotInventorySha256"] and
            feature["priorCandlesSha256"] == envelope["candleSha256"] and
            set(feature["days"]) == set(envelope["days"]) == set(DATES) and
            feature["policy"] == {"decisionStepUs": STEP, "lookbackUs": LOOKBACK, "maxPublicationAgeUs": AGE,
                                  "maxFreshReceiptGapUs": MAX_RECEIPT_GAP, "levelsPerSide": 5, "market": 1},
            "Feature and execution input evidence differs")
    days = {}
    for label in DATES:
        book, ioc = feature["days"][label], envelope["days"][label]
        require(book["snapshotRows"] == ioc["snapshotRows"], "Source snapshot row counts differ")
        start = (date.fromisoformat(label) - date(1970, 1, 1)).days * DAY
        days[label] = pair_decisions(book["decisions"], ioc["decisions"], start)
    return feature, days


def compare(feature_path, feature_pin, envelope_path, envelope_pin):
    _, days = paired_inputs(feature_path, feature_pin, envelope_path, envelope_pin)
    rows = [row for day in days.values() for row in day]
    return {
        "schema": "algory-lighter-btc-book-execution-coverage-v1", "bookCoverageSha256": feature_pin,
        "executionEnvelopeSha256": envelope_pin, "quantityBtc": SIZE,
        "overall": summarize(rows), "daily": {label: summarize(day) for label, day in days.items()},
        "fourHourUtc": {str(hour): summarize([row for row in rows if hour <= row[0] % DAY // HOUR < hour + 4])
                        for hour in range(0, 24, 4)},
        "priorCandleMove": {band: summarize([row for row in rows if row[1] == band]) for band in MOVE_BANDS},
        "authority": {"developmentOnly": True, "actualFillsObserved": False,
                      "strategyScored": False, "executionCoverageQualified": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("run", "verify"))
    parser.add_argument("book_coverage", type=Path)
    parser.add_argument("book_sha256")
    parser.add_argument("execution_envelope", type=Path)
    parser.add_argument("envelope_sha256")
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    report = compare(args.book_coverage, args.book_sha256, args.execution_envelope, args.envelope_sha256)
    raw = (json.dumps(report, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if args.action == "run":
        with args.report.open("xb") as output:
            output.write(raw)
    else:
        require(args.report.stat().st_size == len(raw) and args.report.read_bytes() == raw, "Book execution coverage differs from the retained result")
    print(json.dumps({"reportSha256": hashlib.sha256(raw).hexdigest(), **report["overall"]}))
