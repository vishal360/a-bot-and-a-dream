"""Compute paired BTC research statistics from already reconciled equity points."""

import hashlib
import json
import math
import sys
from importlib.metadata import version


SCHEMA = "algory-btc-trial-statistics-v1"
MAX_BYTES = 4 * 1024 * 1024
MAX_POINTS = 10_001
MAX_SAFE_INT = 2**53 - 1
SERIES = ("candidateMicros", "flatMicros", "fundedHoldMicros")


def object_fields(value, names, label):
    if not isinstance(value, dict) or value.keys() != set(names):
        raise ValueError(f"Invalid {label} fields")
    return value


def integer(value, low, high, name):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"Invalid or out-of-range {name}")
    return value


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON field")
        result[key] = value
    return result


def reject_number(_):
    raise ValueError("Nonfinite JSON number")


def quantstats_comparison(points):
    if len(points) < 2 or any(point[field] <= 0 for point in points for field in SERIES):
        return {"status": "inconclusive", "reason": "requires-multiple-positive-equity-samples", "lanes": None}

    import pandas as pd
    import quantstats as qs

    lanes = {}
    # QuantStats drawdown expects a datetime index. The metric uses sample order only.
    order = pd.date_range('2000-01-02', periods=len(points), freq='h')
    for name, field in zip(("candidate", "flat", "fundedHold"), SERIES):
        values = [point[field] for point in points]
        returns = pd.Series([(current - previous) / previous for previous, current in zip(values, values[1:])])
        compounded = float(qs.stats.comp(returns))
        drawdown = float(qs.stats.max_drawdown(pd.Series(values, index=order)))
        peak = values[0]
        expected_drawdown = 0.0
        for value in values:
            peak = max(peak, value)
            expected_drawdown = min(expected_drawdown, (value - peak) / peak)
        expected_return = (values[-1] - values[0]) / values[0]
        if not (math.isclose(compounded, expected_return, rel_tol=1e-9, abs_tol=1e-12) and
                math.isclose(drawdown, expected_drawdown, rel_tol=1e-9, abs_tol=1e-12)):
            raise ValueError("QuantStats result failed reconciliation against the supplied equity")
        lanes[name] = {"compoundedReturn": compounded, "maxDrawdown": drawdown,
                       "changeMicros": str(values[-1] - values[0])}
    return {"status": "descriptive", "scope": "common-window-sampled-equity", "version": version("quantstats"),
            "startMs": points[0]["timeMs"], "endMs": points[-1]["timeMs"], "lanes": lanes}


def estimate(payload, *, with_quantstats=False):
    request = object_fields(payload, (
        "schema", "capitalMicros", "periodMs", "closedRoundTrips", "bootstrap", "points",
    ), "request")
    if request["schema"] != SCHEMA:
        raise ValueError("Unsupported statistics schema")
    capital = integer(request["capitalMicros"], 1, MAX_SAFE_INT, "capitalMicros")
    period = integer(request["periodMs"], 1000, 86_400_000, "periodMs")
    trips = integer(request["closedRoundTrips"], 0, MAX_SAFE_INT, "closedRoundTrips")
    plan = object_fields(request["bootstrap"], (
        "confidenceBps", "meanBlockPeriods", "replications", "seed", "minimumPeriods", "minimumTrades",
    ), "bootstrap")
    confidence = integer(plan["confidenceBps"], 8000, 9990, "confidenceBps") / 10_000
    block = integer(plan["meanBlockPeriods"], 1, MAX_POINTS - 2, "meanBlockPeriods")
    replications = integer(plan["replications"], 100, 5000, "replications")
    if replications * (1 - confidence) / 2 < 1:
        raise ValueError("Too few replications for the declared confidence tails")
    seed = integer(plan["seed"], 0, 2**32 - 1, "seed")
    minimum_periods = integer(plan["minimumPeriods"], block + 1, MAX_POINTS - 1, "minimumPeriods")
    minimum_trades = integer(plan["minimumTrades"], 1, MAX_POINTS - 1, "minimumTrades")

    points = request["points"]
    if not isinstance(points, list) or not 1 <= len(points) <= MAX_POINTS:
        raise ValueError("Invalid number of equity points")
    first_time = None
    previous = None
    last = None
    pairs = []
    for ordinal, point in enumerate(points):
        row = object_fields(point, ("timeMs", *SERIES), "equity point")
        time = integer(row["timeMs"], 0, 8_640_000_000_000_000, "timeMs")
        if first_time is None:
            if time % period:
                raise ValueError("Equity start is not UTC period-aligned")
            first_time = time
        if time != first_time + ordinal * period:
            raise ValueError("Equity points must be chronological at the declared cadence")
        last = tuple(integer(row[name], -MAX_SAFE_INT, MAX_SAFE_INT, name) for name in SERIES)
        if last[1] != capital or (ordinal == 0 and last != (capital, capital, capital)):
            raise ValueError("All series must start at capital and flat cash must remain unchanged")
        if previous is not None:
            candidate_change = last[0] - previous[0]
            pairs.append(tuple((candidate_change - (last[index] - previous[index])) / capital for index in (1, 2)))
        previous = last

    assert last is not None
    result = {
        "schema": SCHEMA,
        "status": "inconclusive",
        "periodMs": period,
        "periods": len(pairs),
        "closedRoundTrips": trips,
        "bootstrap": plan,
        "statistic": "mean-paired-equity-change-over-initial-capital-per-period",
        "excessMicros": {"flat": str(last[0] - last[1]), "fundedHold": str(last[0] - last[2])},
        "intervals": None,
        "reasons": [],
    }
    if len(pairs) < minimum_periods:
        result["reasons"].append("minimum-periods")
    if trips < minimum_trades:
        result["reasons"].append("minimum-trades")
    if with_quantstats:
        result["quantstats"] = quantstats_comparison(points)
    if result["reasons"]:
        return result

    import numpy as np
    from arch.bootstrap import StationaryBootstrap

    # Bootstrap both excess-return columns together to retain alignment and use
    # one set of block selections for the candidate and its benchmarks.
    data = np.asarray(pairs, dtype=np.float64)
    bootstrap = StationaryBootstrap(block, data, seed=seed)
    means = data.mean(axis=0)
    intervals = bootstrap.conf_int(lambda sample: sample.mean(axis=0), reps=replications,
                                   method="percentile", size=confidence)
    if not np.isfinite(intervals).all() or not np.isfinite(means).all():
        raise ValueError("Nonfinite statistic")
    result.update(status="estimated", runtime={
        "python": ".".join(str(part) for part in sys.version_info[:3]),
        "arch": version("arch"), "numpy": version("numpy"),
    }, intervals={
        name: {"mean": float(means[index]), "lower": float(intervals[0, index]),
               "upper": float(intervals[1, index])}
        for index, name in enumerate(("flat", "fundedHold"))
    })
    return result


def main():
    if sys.argv[1:] == ["--help"]:
        print("Read one algory-btc-trial-statistics-v1 JSON object on stdin and emit JSON on stdout. Optional: --quantstats.")
        return 0
    if sys.argv[1:] not in ([], ["--quantstats"]):
        print("Unsupported arguments. Use --help for the input contract.", file=sys.stderr)
        return 2
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    try:
        if len(data) > MAX_BYTES:
            raise ValueError("Statistics input exceeds byte limit")
        payload = json.loads(data.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=reject_number)
        result = estimate(payload, with_quantstats=sys.argv[1:] == ["--quantstats"])
        print(json.dumps({**result, "inputSha256": hashlib.sha256(data).hexdigest()}, allow_nan=False, sort_keys=True))
        return 0
    except (ValueError, UnicodeError, RecursionError) as error:
        print(f"Statistics input refused: {error}", file=sys.stderr)
    except ImportError:
        requirements = 'requirements-reporting.txt' if sys.argv[1:] == ['--quantstats'] else 'requirements.txt'
        print(f"Install the research dependencies from research/{requirements}.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
