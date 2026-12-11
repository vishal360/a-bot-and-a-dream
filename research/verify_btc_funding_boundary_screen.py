"""Independently reconstruct all five-minute boundary decisions and Decimal P&L."""

import argparse
import hashlib
import json
import math
from decimal import Decimal, getcontext
from pathlib import Path


getcontext().prec = 55
BAR = 300_000
BLOCK = 30 * 24 * 12


def pinned(path, sha256):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != sha256:
        raise ValueError(f"Exact-byte pin mismatch for {path.name}")
    return json.loads(raw, parse_float=Decimal)


def find_trips(rows, minute):
    selected = []
    for entry, row in enumerate(rows):
        if entry < 4 or entry + 3 >= len(rows) or row["openTime"] % (12 * BAR) != minute * 60_000:
            continue
        start, low, recovered = [rows[index]["close"] for index in (entry - 4, entry - 2, entry - 1)]
        if Decimal(low) / start <= Decimal("0.999") and Decimal(recovered) >= (Decimal(start) + 2 * low) / 3:
            selected.append({"entryIndex": entry, "exitIndex": entry + 3})
    return selected


def score(rows, trips, bps):
    fee = Decimal(bps) / 10_000
    cash = high = Decimal(1)
    worst = gross = net = Decimal(0)
    for trip in trips:
        start, finish = trip["entryIndex"], trip["exitIndex"]
        position = cash / (Decimal(rows[start]["open"]) * (1 + fee))
        end = Decimal(rows[finish]["open"])
        quote = [position * price for row in rows[start:finish] for price in (row["open"], row["close"])]
        cash = position * end * (1 - fee)
        for value in (*quote, position * end, cash):
            high = max(high, value)
            worst = max(worst, (high - value) / high)
        ratio = end / rows[start]["open"]
        gross += ratio - 1
        net += ratio * (1 - fee) / (1 + fee) - 1
    count = len(trips)
    exposure = Decimal(count * 3) / len(rows)
    hold = Decimal(rows[-1]["close"]) / (Decimal(rows[0]["open"]) * (1 + fee)) - 1
    return {"cycles": count, "exposure": exposure, "netReturn": cash - 1, "maxDrawdown": worst,
            "holdReturn": hold, "matchedReturn": hold * exposure, "excessVsMatched": cash - 1 - hold * exposure,
            "meanGrossCycleBps": gross * 10_000 / count if count else None,
            "meanNetCycleBps": net * 10_000 / count if count else None}


def compare(expected, actual, path="screen"):
    if isinstance(expected, dict) and isinstance(actual, dict) and expected.keys() == actual.keys():
        for key, value in expected.items():
            compare(value, actual[key], f"{path}.{key}")
    elif isinstance(expected, list) and isinstance(actual, list) and len(expected) == len(actual):
        for index, (left, right) in enumerate(zip(expected, actual)):
            compare(left, right, f"{path}[{index}]")
    elif isinstance(expected, Decimal) and isinstance(actual, (int, Decimal)) and math.isclose(
            expected, actual, abs_tol=2e-11, rel_tol=1e-11):
        return
    elif type(expected) is not type(actual) or expected != actual:
        raise ValueError(f"Independent reconstruction differs at {path}")


def verify(plan, report, candles):
    sample = plan["data"]
    if len(candles) != 3 * BLOCK or sample["candles"] != len(candles):
        raise ValueError("Wrong development window length")
    blocks = []
    for idx, row in enumerate(candles):
        if row["openTime"] != sample["fromMs"] + idx * BAR or row["closeTime"] != row["openTime"] + BAR - 1:
            raise ValueError("Development bar time mismatch")
        if not 0 < row["low"] <= min(row["open"], row["close"]) <= max(row["open"], row["close"]) <= row["high"]:
            raise ValueError("Development OHLC mismatch")
    for offset in range(0, len(candles), BLOCK):
        rows = candles[offset:offset + BLOCK]
        trips = {"candidate": find_trips(rows, 5), "control": find_trips(rows, 35)}
        blocks.append({"fromMs": rows[0]["openTime"], "toMs": rows[-1]["closeTime"] + 1, "trips": trips,
                       "completedCyclesAtAssumedRate": len(trips["candidate"]) * 3 // 4,
                       "scenarios": [{"costBpsOneWay": cost, **{key: score(rows, trades, cost) for key, trades in trips.items()}}
                                     for cost in (2, 5, 10)]})
    baseline, stress = [[block["scenarios"][index] for block in blocks] for index in (0, 1)]
    counts = {key: sum(block[key]["cycles"] for block in baseline) for key in ("candidate", "control")}
    means = {key: sum((block[key]["meanNetCycleBps"] or 0) * block[key]["cycles"] for block in baseline) / count
             if count else None for key, count in counts.items()}
    reasons = []
    if min(block["completedCyclesAtAssumedRate"] for block in blocks) < 25:
        reasons.append("insufficient-opportunities")
    for label, lane in (("baseline", baseline), ("stress", stress)):
        if any(min(row["candidate"]["netReturn"], row["candidate"]["excessVsMatched"]) <= 0 for row in lane):
            reasons.append(f"{label}-economics")
    if any(value is None for value in means.values()) or means["candidate"] <= means["control"]:
        reasons.append("timing-control-not-beaten")
    if blocks[-1]["toMs"] != sample["toMs"]:
        raise ValueError("Development end mismatch")
    expected = {"blocks": blocks, "candidateCycles": counts["candidate"], "controlCycles": counts["control"],
                "candidateMeanNetCycleBpsAtBaseline": means["candidate"], "controlMeanNetCycleBpsAtBaseline": means["control"],
                "verdict": "park" if reasons else "development-screen-passed", "reasons": reasons}
    compare(expected, report["screen"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("candles", "plan", "report"):
        parser.add_argument(field, type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("report_sha256")
    args = parser.parse_args()
    plan = pinned(args.plan, args.plan_sha256)
    report = pinned(args.report, args.report_sha256)
    candles = pinned(args.candles, plan["data"]["candleSha256"])
    if (report["planSha256"] != args.plan_sha256 or report["campaignId"] != plan["campaignId"]
            or report.get("retryOf") != plan.get("retryOf") or report["authority"] != plan["authority"]):
        raise ValueError("Registry report and plan identity differ")
    verify(plan, report, candles)
    print(json.dumps({"verified": True, "candles": len(candles), "trips": report["screen"]["candidateCycles"] + report["screen"]["controlCycles"],
                      "reportSha256": args.report_sha256}))
