"""Independently replay the two fixed Lighter development rules and exact quote accounts."""
import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path

from verify_btc_funding_coverage import pinned_json, require

TREND = "btc-hourly-trend-breadth-v1"
AUCTION = "btc-hourly-failed-auction-v1"
DAY_MS = 86_400_000
ATOM = 100_000_000
BPS = 10_000


def digest(body):
    return hashlib.sha256(json.dumps(body, separators=(",", ":")).encode()).hexdigest()


def positions(rule, bars):
    result = [False] * len(bars)
    first = 8 if rule == TREND else 6
    entered = None
    for i in range(first, len(bars) - 1):
        _, high, low, close, _, _ = bars[i]
        if entered is not None:
            if i - entered == 4 or (rule == TREND and close <= bars[i - 1][3] <= bars[i - 2][3]):
                entered = None
        elif rule == TREND:
            closes = [row[3] for row in bars[i - 8:i + 1]]
            if sum(right > left for left, right in zip(closes, closes[1:])) >= 6 and (close - closes[0]) * BPS >= closes[0] * 35:
                entered = i
        elif rule == AUCTION:
            support = min(row[2] for row in bars[i - 6:i])
            if low < support < close and (high - close) * 4 <= high - low:
                entered = i
        else:
            raise ValueError("Unknown frozen development rule")
        result[i + 1] = entered is not None
    return result, first + 1


def ceil(numerator, denominator):
    return -(-numerator // denominator)


def ledger(series, targets, allocation, capital, bps, high_funding=False, hourly_exposure=None):
    cash, units, peak, max_loss, exits, exposure = capital, 0, capital, 0, 0, 0
    daily = [capital]

    def observe(equity):
        nonlocal peak, max_loss
        require(equity > 0 and cash >= 0, "Development account exceeded its collateral")
        peak = max(peak, equity)
        max_loss = max(max_loss, peak - equity)

    for i, ((op, _, _, close, lower, upper), target) in enumerate(zip(series, targets, strict=True)):
        cash += units * (upper if high_funding else lower) // ATOM
        observe(cash + units * op // ATOM)
        if units and not target:
            cash += units * op * (BPS - bps) // (ATOM * BPS)
            units = 0
            exits += 1
        elif target and allocation and not units:
            budget = cash * allocation // BPS
            units = budget * ATOM * BPS // (op * (BPS + bps))
            cash -= ceil(units * op * (BPS + bps), ATOM * BPS)
        equity = cash + units * op // ATOM
        observe(equity)
        open_exposure = units * op * BPS // (ATOM * equity)
        exposure += open_exposure
        if hourly_exposure is not None:
            hourly_exposure.append(open_exposure)
        end_mark = cash + units * close * (BPS - bps if i == len(series) - 1 else BPS) // (ATOM * BPS)
        observe(end_mark)
        if (i + 1) % 24 == 0:
            daily.append(end_mark)
    return daily, exits, max_loss, exposure // len(series), bool(units)


def opportunity_blocks(series, times, family):
    blocks = []
    for start in range(0, len(series), 720):
        candidates = []
        for rule in family:
            targets, _ = positions(rule, series[start:start + 720])
            closed = sum(left and not right for left, right in zip(targets, targets[1:]))
            candidates.append({"rule": rule, "closedCycles": closed, "at75Percent": closed * 3 // 4})
        blocks.append({"fromMs": times[start], "toMs": times[start + 719] + DAY_MS // 24, "candidates": candidates})
    return blocks


def verify(plan, report, tape, exposure_blocks=False):
    family, policy = plan["family"], plan["policy"]
    require(family == [TREND, AUCTION] and tape["market"] == plan["market"] == "lighter-btc-1" and
            tape["window"] == plan["development"]["window"] and plan["confirmation"]["mode"] == "prospective-custody" and
            report["phase"] == "development" and report["custodyReceiptSha256"] is None and
            all(report["authority"][name] is False for name in ("promotionAuthorized", "paperAuthorized", "ordersAuthorized")), "Unexpected campaign scope")
    raw = tape["bars"]
    series = [tuple(int(Decimal(row[field]) * 1_000_000) for field in ("open", "high", "low", "close")) +
              tuple(int(row["funding"][field]) for field in ("lowMicrosPerBtc", "highMicrosPerBtc")) for row in raw]
    start = tape["window"]["fromMs"]
    times = [row["time"] for row in raw]
    require(len(times) == 2160 and times == list(range(start, start + 90 * DAY_MS, DAY_MS // 24)) and
            opportunity_blocks(series, times, family) == report["opportunityBlocks"], "Independent opportunity counts differ")
    variants = report["evaluation"]["trials"]
    require([record["rule"] for record in variants] == family, "Report omitted a candidate")
    capital = policy["capitalMicros"]
    floor = ceil(capital * policy["minimumExcessBps"], BPS)
    loss_limit = capital * policy["maximumDrawdownBps"] // BPS
    failed = []
    exposure_rows = []
    for record in variants:
        targets, eligible = positions(record["rule"], series)
        _, _, _, exposure, _ = ledger(series, targets, 9000, capital, 5)
        require([row["cost"] for row in record["scenarios"]] == [2, 5, 10], "Unexpected cost grid")
        defeats = []
        for s in record["scenarios"]:
            cost = s["cost"]
            trace = exposure_blocks and cost == 5
            candidate_hours, matched_hours = ([], []) if trace else (None, None)
            candidate, cycles, drawdown, _, open_at_end = ledger(series, targets, 9000, capital, cost,
                                                                hourly_exposure=candidate_hours)
            matched, *_ = ledger(series, [i >= eligible for i in range(len(series))], exposure, capital, cost,
                                 high_funding=True, hourly_exposure=matched_hours)
            if trace:
                require(len(candidate_hours) == len(matched_hours) == len(times), "Incomplete hourly exposure")
                for begin, end in [(0, len(times)), (0, 720), (720, 1440), (1440, 2160)]:
                    exposure_rows.append(dict(rule=record["rule"], fromMs=times[begin], toMs=times[end - 1] + DAY_MS // 24,
                                              hours=end - begin, candidateBpsHours=sum(candidate_hours[begin:end]),
                                              benchmarkBpsHours=sum(matched_hours[begin:end])))
            cash_excess, matched_excess = candidate[-1] - capital, candidate[-1] - matched[-1]
            expected = (cycles, drawdown, exposure, open_at_end, cash_excess, matched_excess)
            actual = (s["closedCycles"], int(s["drawdownMicros"]), s["exposureBps"], s["openAtEnd"], int(s["excessCashMicros"]), int(s["excessMatchedMicros"]))
            require(expected == actual and s["failure"] is None, f"Independent ledger differs for {record['rule']} at {cost} bps")
            workers = s["intervals"]
            if cost == 5:
                require(len(workers) == 2, "Required paired workers absent")
                points = [dict(timeMs=start + i * DAY_MS, candidateMicros=a, flatMicros=capital, fundedHoldMicros=b)
                          for i, (a, b) in enumerate(zip(candidate, matched, strict=True))]
                for block, observed in zip((7, 14), workers, strict=True):
                    bootstrap = dict(confidenceBps=9750, meanBlockPeriods=block, replications=5000, seed=policy["seed"], minimumPeriods=90, minimumTrades=25)
                    worker_input = dict(schema="algory-btc-trial-statistics-v1", capitalMicros=capital, periodMs=DAY_MS,
                                        closedRoundTrips=cycles, points=points, bootstrap=bootstrap)
                    require(digest(worker_input) == observed["inputSha256"] == observed["worker"]["inputSha256"], "Statistics request differs from independent ledger")
            else:
                require(not workers, "Unexpected worker outside reference cost")
            if cost in (5, 10) and (cycles < 25 or min(cash_excess, matched_excess) <= floor or drawdown > loss_limit):
                defeats.append(cost)
        require(defeats and record["passed"] is False, "Independent economic failure could not be verified")
        failed.append({"rule": record["rule"], "failedCostBps": defeats})
    require(report["evaluation"]["survivor"] is None, "Parked report names a survivor")
    result = {"rules": len(failed), "portfolios": len(failed) * 6, "workerRequests": len(failed) * 2, "parked": failed}
    if exposure_blocks:
        result.update(costBps=5, hourlyExposure=exposure_rows, planSha256=report["planSha256"],
                      tapeSha256=report["tapeSha256"], promotionAuthorized=False)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("result_sha256")
    parser.add_argument("--exposure-blocks", action="store_true", help="Report continuous-account exposure sums at 5 bps")
    args = parser.parse_args()
    plan, _ = pinned_json(args.directory / "plan.json", args.plan_sha256, 128 * 1024)
    report, _ = pinned_json(args.directory / "development-report.json", args.result_sha256, 2 * 1024 * 1024)
    tape_pin = plan["development"]["sha256"]
    tape, _ = pinned_json(args.directory / "development-tape.json", tape_pin, 8 * 1024 * 1024)
    pinned_json(args.directory / "development-source.json", plan["development"]["sourceEvidenceSha256"], 2 * 1024 * 1024)
    require(report["planSha256"] == args.plan_sha256 and report["tapeSha256"] == tape_pin, "Report identity differs")
    result = verify(plan, report, tape, args.exposure_blocks)
    if args.exposure_blocks:
        result["reportSha256"] = args.result_sha256
    print(json.dumps(result))
