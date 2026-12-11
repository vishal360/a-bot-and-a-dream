"""Independently replay a sealed dip-relief or breakout3 development report: schedules, quote ledgers and worker requests."""
import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path
from statistics import median

from verify_btc_funded_development import DAY_MS, digest, ledger, opportunity_blocks

RELIEF, SHALLOW = "btc-hourly-dip-funding-relief-v1", "btc-hourly-dip-shallow-price-v1"
B3F, B3P = "btc-hourly-breakout3-funding-v1", "btc-hourly-breakout3-price-v1"
SQF, SQP = "btc-hourly-squeeze-funding-v1", "btc-hourly-squeeze-price-v1"
SCF, SCP = "btc-hourly-strong-close-funding-v1", "btc-hourly-strong-close-price-v1"
FAMILIES = ([RELIEF, SHALLOW], [B3F, B3P], [SQF, SQP], [SCF, SCP])


def span(rows):
    return max(row[1] for row in rows) - min(row[2] for row in rows)


def pinned(path, expected):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise SystemExit(f"{path.name}: SHA-256 mismatch")
    return json.loads(raw)


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def schedule(series, rule):
    """Long at open i+1..i+3 after the rule's trigger at close i: a >=25-bps fall or a close above
    the three prior highs, plus the funding-relief median condition for the funding variants."""
    targets, held = [], None
    for i, (_, bar_high, bar_low, close, low, _) in enumerate(series):
        targets.append(held is not None)
        if held is not None:
            if i - held >= 3:
                held = None
        elif i >= 24 and ((bar_high > bar_low and bar_high - bar_low >= median(r[1] - r[2] for r in series[i - 24:i]) and
                           (close - bar_low) * 5 >= (bar_high - bar_low) * 4) if rule in (SCF, SCP)
                          else (span(series[i - 6:i]) * 10 <= span(series[i - 24:i]) * 4 and close > series[i - 1][3]) if rule in (SQF, SQP)
                          else close > max(row[1] for row in series[i - 3:i]) if rule in (B3F, B3P)
                          else close * 10_000 <= series[i - 1][3] * 9_975):
            if rule in (SHALLOW, B3P, SQP, SCP) or low >= median(row[4] for row in series[i - 24:i]):
                held = i
    return targets, 25


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("report_sha256")
    args = parser.parse_args()
    plan = pinned(args.directory / "plan.json", args.plan_sha256)
    report = pinned(args.directory / "development-report.json", args.report_sha256)
    tape = pinned(args.directory / "development-tape.json", plan["development"]["sha256"])
    family, policy = plan["family"], plan["policy"]
    require(family in FAMILIES and report["phase"] == "development" and report["planSha256"] == args.plan_sha256 and
            report["tapeSha256"] == plan["development"]["sha256"] and tape["window"] == plan["development"]["window"] and
            report["custodyReceiptSha256"] is None and
            not any(report["authority"][k] for k in ("promotionAuthorized", "paperAuthorized", "ordersAuthorized")),
            "Unexpected report scope")
    bars = tape["bars"]
    start = tape["window"]["fromMs"]
    times = [row["time"] for row in bars]
    require(times == [start + i * 3_600_000 for i in range(2160)], "Expected 2,160 contiguous hours")
    series = [tuple(int(Decimal(row[f]) * 1_000_000) for f in ("open", "high", "low", "close")) +
              tuple(int(row["funding"][f]) for f in ("lowMicrosPerBtc", "highMicrosPerBtc")) for row in bars]
    # The sealed report's opportunity blocks must equal the separately sealed pre-score preview.
    preview = json.loads((args.directory / "opportunities.json").read_bytes())
    require(report["opportunityBlocks"] == preview["blocks"], "Report blocks differ from the pre-score preview")
    blocks = []
    for offset in range(0, 2160, 720):
        candidates = []
        for rule in family:
            t, _ = schedule(series[offset:offset + 720], rule)
            n = sum(a and not b for a, b in zip(t, t[1:]))
            candidates.append({"rule": rule, "closedCycles": n, "at75Percent": n * 3 // 4})
        blocks.append({"fromMs": times[offset], "toMs": times[offset + 719] + 3_600_000, "candidates": candidates})
    require(blocks == preview["blocks"], "Independent opportunity counts differ")
    capital = policy["capitalMicros"]
    floor = -(-capital * policy["minimumExcessBps"] // 10_000)
    loss_limit = capital * policy["maximumDrawdownBps"] // 10_000
    confidence = 10_000 - 500 // len(family)
    trials = report["evaluation"]["trials"]
    require([t["rule"] for t in trials] == family and report["evaluation"]["survivor"] is None, "Unexpected trials or survivor")
    requests = 0
    for record in trials:
        targets, eligible = schedule(series, record["rule"])
        _, _, _, exposure, _ = ledger(series, targets, 9000, capital, 5)
        require(record["exposureBps"] == exposure, f"{record['rule']}: matched allocation differs")
        joint = True
        for s, cost in zip(record["scenarios"], (2, 5, 10), strict=True):
            candidate, cycles, drawdown, _, open_at_end = ledger(series, targets, 9000, capital, cost)
            matched, *_ = ledger(series, [i >= eligible for i in range(len(series))], exposure, capital, cost, high_funding=True)
            cash, versus = candidate[-1] - capital, candidate[-1] - matched[-1]
            require((s["cost"], s["closedCycles"], int(s["drawdownMicros"]), s["openAtEnd"], int(s["excessCashMicros"]),
                     int(s["excessMatchedMicros"]), s["failure"]) == (cost, cycles, drawdown, open_at_end, cash, versus, None),
                    f"{record['rule']} at {cost} bps: ledger differs")
            economic = cycles >= 25 and min(cash, versus) > floor and drawdown <= loss_limit
            if cost == 5:
                points = [dict(timeMs=start + i * DAY_MS, candidateMicros=a, flatMicros=capital, fundedHoldMicros=b)
                          for i, (a, b) in enumerate(zip(candidate, matched, strict=True))]
                require(len(s["intervals"]) == 2, "Missing worker requests")
                for block, interval in zip((7, 14), s["intervals"], strict=True):
                    request = dict(schema="algory-btc-trial-statistics-v1", capitalMicros=capital, periodMs=DAY_MS, closedRoundTrips=cycles,
                                   points=points, bootstrap=dict(confidenceBps=confidence, meanBlockPeriods=block, replications=5000,
                                                                 seed=policy["seed"], minimumPeriods=90, minimumTrades=25))
                    require(digest(request) == interval["inputSha256"] == interval["worker"]["inputSha256"], "Worker request differs")
                    economic = economic and interval["verdict"]["verdict"] == "passed-criteria"
                    requests += 1
            else:
                require(s["intervals"] == [], "Unexpected worker request")
            require(s["passed"] is economic, f"{record['rule']} at {cost} bps: verdict differs")
            if cost != 2:
                joint = joint and economic
            print(f"{record['rule']} {cost} bps: {cycles} cycles, vs cash {cash / capital:+.2%}, vs matched {versus / capital:+.2%}, "
                  f"drawdown {drawdown / capital:.2%}, passed {economic}")
        require(record["passed"] is joint, "Joint verdict differs")
    print(f"Verified 6 ledgers, {requests} worker request hashes (confidence {confidence} bps) and both opportunity tables; outcome parked.")


if __name__ == "__main__":
    main()
