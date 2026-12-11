"""Known-answer conditional exposure check on one synthetic hourly schedule."""

import json
from pathlib import Path
import subprocess
import sys

from btc_benchmark_rehearsal import BOOTSTRAP, CAPITAL, EXPOSURE_BPS, PERIODS, strictly_positive_lower_bounds
from btc_trial_statistics import SCHEMA


HOUR_MS = 3_600_000
# Frozen before any equity is built. These are exposures to the unit funded
# change, measured against initial capital, not fractions of current equity.
CONDITIONAL_BPS = {"first-half": 5_000, "second-half": 0}


def schedule():
    for hour in range(PERIODS):
        hour_of_day = hour % 24
        regime = "first-half" if hour_of_day < 12 else "second-half"
        candidate_bps = 5_000 if hour_of_day < 12 else 0
        control_bps = CONDITIONAL_BPS[regime]
        drift = 40_000 if regime == "first-half" else -24_000
        shock = 48_000 if hour % 2 == 0 else -48_000
        yield regime, candidate_bps, control_bps, drift + shock


def report():
    initial = {"timeMs": 0, "flatMicros": CAPITAL, "candidateMicros": CAPITAL, "fundedHoldMicros": CAPITAL}
    grids = {"fixed": [initial], "conditional": [initial]}
    exposure_sums = {"candidate": 0, "fixed": 0, "conditional": 0}
    hours = dict.fromkeys(CONDITIONAL_BPS, 0)
    candidate = CAPITAL
    previous_bps = cycles = 0
    for hour, (regime, candidate_bps, control_bps, change) in enumerate(schedule(), start=1):
        hours[regime] += 1
        exposure_sums["candidate"] += candidate_bps
        cycles += int(previous_bps > 0 and candidate_bps == 0)
        previous_bps = candidate_bps
        candidate += change * candidate_bps // 10_000
        for name, benchmark_bps in (("fixed", EXPOSURE_BPS), ("conditional", control_bps)):
            exposure_sums[name] += benchmark_bps
            benchmark = grids[name][-1]["fundedHoldMicros"] + change * benchmark_bps // 10_000
            grids[name].append({"timeMs": hour * HOUR_MS, "flatMicros": CAPITAL,
                                "candidateMicros": candidate, "fundedHoldMicros": benchmark})

    comparisons = {}
    for name, points in grids.items():
        request = {"schema": SCHEMA, "capitalMicros": CAPITAL, "periodMs": HOUR_MS,
                   "closedRoundTrips": cycles, "bootstrap": BOOTSTRAP, "points": points}
        data = json.dumps(request, sort_keys=True, separators=(",", ":")).encode("utf-8")
        worker = Path(__file__).with_name("btc_trial_statistics.py")
        process = subprocess.run([sys.executable, "-B", worker], input=data, capture_output=True, check=True)
        result = json.loads(process.stdout)
        comparisons[name] = {**result, "bothLowerBoundsPositive": strictly_positive_lower_bounds(result)}
    return {
        "schema": "algory-btc-regime-exposure-rehearsal-v1", "scope": "synthetic-equity-only",
        "regimeHours": hours, "conditionalExposureBps": CONDITIONAL_BPS,
        "meanExposureBps": {name: total / PERIODS for name, total in exposure_sums.items()},
        "comparisons": comparisons, "scoredTrial": False, "executionAuthorized": False,
    }


if __name__ == "__main__":
    print(json.dumps(report(), indent=2, allow_nan=False))
