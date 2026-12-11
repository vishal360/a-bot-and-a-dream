"""Challenge a predeclared BTC exposure benchmark on synthetic equity only."""

import json

from btc_trial_statistics import SCHEMA, estimate


CAPITAL = 100_000_000
PERIODS = 30 * 24
EXPOSURE_BPS = 2_500
BOOTSTRAP = {
    "confidenceBps": 9500, "meanBlockPeriods": 24, "replications": 500,
    "seed": 1429675, "minimumPeriods": PERIODS, "minimumTrades": 25,
}
# Name, funded drift in quote micros per hour, known candidate BTC exposure,
# residual after model costs, and placeholder completed cycles.
CASES = (
    ("rally-with-residual", 40_000, 2_500, 5_000, 25),
    ("rally-with-beta-only", 40_000, 2_500, 0, 25),
    ("rally-with-exposure-drift", 40_000, 5_000, 0, 25),
    ("selloff-with-residual", -40_000, 2_500, 5_000, 25),
    ("residual-with-insufficient-cycles", 40_000, 2_500, 5_000, 24),
)


def equity_grid(drift, candidate_exposure_bps, residual):
    funded = candidate = CAPITAL
    for hour in range(PERIODS + 1):
        yield {
            "timeMs": hour * 3_600_000, "candidateMicros": candidate,
            "flatMicros": CAPITAL, "fundedHoldMicros": funded,
        }
        change = drift + (hour % 13 - 6) * 4_000
        funded += change
        candidate += change * candidate_exposure_bps // 10_000 + residual


def sample(points, cycles):
    return estimate({
        "schema": SCHEMA, "capitalMicros": CAPITAL, "periodMs": 3_600_000,
        "closedRoundTrips": cycles, "bootstrap": BOOTSTRAP, "points": points,
    })


def strictly_positive_lower_bounds(result):
    return result["status"] == "estimated" and all(
        interval["lower"] > 0 for interval in result["intervals"].values()
    )


def report():
    rows = []
    for name, drift, exposure, residual, cycles in CASES:
        full = list(equity_grid(drift, exposure, residual))
        # Make a cash + funded buy-and-hold mix with its initial weights fixed.
        # All the scaled equity changes in this fixture are exact quote micros.
        mixed = [dict(row, fundedHoldMicros=CAPITAL + (
            row["fundedHoldMicros"] - CAPITAL
        ) * EXPOSURE_BPS // 10_000) for row in full]
        raw, matched = sample(full, cycles), sample(mixed, cycles)
        rows.append({
            "case": name, "fixtureExposureBps": exposure, "cycles": cycles,
            "flatExcessMicros": raw["excessMicros"]["flat"],
            "fundedExcessMicros": raw["excessMicros"]["fundedHold"],
            "fixedMixExcessMicros": matched["excessMicros"]["fundedHold"],
            "cashAndFundedLowerBoundsPositive": strictly_positive_lower_bounds(raw),
            "cashAndFixedMixLowerBoundsPositive": strictly_positive_lower_bounds(matched),
            "sampleStatus": matched["status"],
            "sampleReasons": matched["reasons"],
        })
    return {
        "schema": "algory-btc-benchmark-rehearsal-v1", "scope": "synthetic-equity-only",
        "fixedBenchmarkExposureBps": EXPOSURE_BPS, "bootstrap": BOOTSTRAP,
        "rows": rows, "scoredTrial": False, "executionAuthorized": False,
    }


if __name__ == "__main__":
    print(json.dumps(report(), indent=2, allow_nan=False))
