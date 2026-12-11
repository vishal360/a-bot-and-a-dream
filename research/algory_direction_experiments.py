"""CPU-only design experiments. No market prices, holdouts, trial state or orders."""

import json
import math
import random
from statistics import NormalDist


def poisson_tail(mean, minimum):
    """P[count >= minimum] for a Poisson count with known mean."""
    if minimum > mean:
        term = math.exp(-mean + minimum * math.log(mean) - math.lgamma(minimum + 1))
        terms = [term]
        k = minimum
        while term > terms[0] * 1e-16:
            k += 1
            term *= mean / k
            terms.append(term)
        return math.fsum(terms)
    return max(0.0, 1.0 - math.fsum(
        math.exp(-mean + k * math.log(mean) - math.lgamma(k + 1))
        for k in range(minimum)
    ))


def sample_sensitivity():
    # The middle rate is a scenario loosely informed by the published descriptive
    # inventory of 529 Binance entry signals in five years. It is not a fill rate.
    return [
        {
            "utc_days": days,
            "assumed_closed_trades_per_day_after_warmup": rate,
            "idealized_probability_at_least_10": poisson_tail((days - 25 / 24) * rate, 10),
            "idealized_probability_at_least_30": poisson_tail((days - 25 / 24) * rate, 30),
        }
        for days in (7, 30, 90, 180)
        for rate in (0.1, 0.29, 0.6)
    ]


def continuity_sensitivity():
    return [
        {
            "assumed_breaks_per_hour": rate,
            "zero_break_probability_25h": math.exp(-25 * rate),
            "zero_break_probability_85h": math.exp(-85 * rate),
        }
        for rate in (0.01, 0.05, 0.1, 1)
    ]


def false_discovery(attempts, correlation, runs=20_000, seed=1429675):
    """All attempts are null. Development scores share an equicorrelated component."""
    rng = random.Random(seed)
    normal = NormalDist()
    nominal = normal.inv_cdf(0.95)
    corrected = normal.inv_cdf(1 - 0.05 / attempts)
    common, individual = math.sqrt(correlation), math.sqrt(1 - correlation)
    naive_passes = corrected_passes = repeated_passes = 0
    for _ in range(runs):
        factor = common * rng.gauss(0, 1)
        winner = max(factor + individual * rng.gauss(0, 1) for _ in range(attempts))
        # A fresh independent null score for the winner selected in development.
        validation = rng.gauss(0, 1)
        naive_passes += winner > nominal
        corrected_passes += winner > corrected
        repeated_passes += winner > nominal and validation > nominal
    return {
        "attempts": attempts, "correlation": correlation, "runs": runs, "seed": seed,
        "any_nominal_pass": naive_passes / runs,
        "any_bonferroni_pass": corrected_passes / runs,
        "development_winner_also_passes_fresh_validation": repeated_passes / runs,
        "independent_nominal_reference": 1 - 0.95 ** attempts if correlation == 0 else None,
    }


def main():
    report = {
        "schema": "algory-direction-experiments-v1",
        "scope": {"synthetic_or_analytical_only": True, "strategy_evaluated": False, "execution_authorized": False},
        "sample_sensitivity": sample_sensitivity(),
        "continuity_sensitivity": continuity_sensitivity(),
        "false_discovery": [false_discovery(n, rho) for n in (1, 12, 50) for rho in (0, 0.6)],
    }
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
