"""Evaluate the four Item 43 allocation/rule alternatives on one shared null path."""

import numpy as np

from item43_campaign_funded import CAPITAL, DAYS, DRAWDOWN_LIMIT, EXCESS_FLOOR, _bootstrap_indices
from item43_selection_null import RULES, market, signs
from verify_btc_funded_development import BPS, ledger, positions


def _bootstrap_result(candidate, matched, levels):
    changes = np.diff(candidate)
    pairs = np.column_stack((changes, changes - np.diff(matched))) / CAPITAL
    floor = EXCESS_FLOOR / CAPITAL / DAYS
    percentiles = [100 * (1 - level / BPS) / 2 for level in levels]
    passed = {str(level): True for level in levels}
    bounds = {}
    for block in (7, 14):
        means = pairs[_bootstrap_indices(block)].mean(axis=1)
        lower = np.percentile(means, percentiles, axis=0)
        bounds[str(block)] = {}
        for level, (flat, hold) in zip(levels, lower, strict=True):
            key = str(level)
            bounds[str(block)][key] = {"flat": float(flat), "fundedHold": float(hold)}
            if not (flat > floor and hold > floor):
                passed[key] = False
    return dict(gate="estimated", passed=passed, candidateMarks=candidate,
                matchedMarks=matched, lowerBounds=bounds)


def _evaluate_rule(name, allocation, bars, targets, hold, levels):
    result = dict(name=name, allocationBps=allocation, passed={str(level): False for level in levels})
    for cost in (5, 10):
        candidate, cycles, drawdown, exposure, _ = ledger(bars, targets, allocation, CAPITAL, cost)
        if cycles < 25:
            return dict(result, gate=f"cycles:{cost}")
        if drawdown > DRAWDOWN_LIMIT:
            return dict(result, gate=f"drawdown:{cost}")
        if candidate[-1] - CAPITAL <= EXCESS_FLOOR:
            return dict(result, gate=f"flat:{cost}")

        # The stressed hold uses the exposure measured at the base cost.
        if cost == 5:
            matched_allocation = exposure
            if not 1 <= matched_allocation <= 9500:
                return dict(result, gate="exposure:5")
        matched, *_ = ledger(bars, hold, matched_allocation, CAPITAL, cost)
        if candidate[-1] - matched[-1] <= EXCESS_FLOOR:
            return dict(result, gate=f"fundedHold:{cost}")
        if cost == 5:
            base_candidate, base_matched = candidate, matched
            base_cycles = cycles

    result["closedRoundTrips"] = base_cycles
    result.update(_bootstrap_result(base_candidate, base_matched, levels))
    return result


def evaluate_path(seed, step, confidence_levels):
    """Return ordered Stage A results; confidence levels are given in basis points."""
    levels = tuple(confidence_levels)
    if not levels or any(not 0 < level < BPS for level in levels):
        raise ValueError("Expected confidence levels between 0 and 10000 basis points")
    bars, path_hash = market(signs(seed, 25_920), step, 6_000_000)
    schedules = {}
    for name in RULES:
        targets, first = positions(name, bars)
        schedules[name] = targets, [hour >= first for hour in range(len(bars))]
    rules = [_evaluate_rule(name, allocation, bars, *schedules[name], levels)
             for allocation in (8000, 9000) for name in RULES]
    return {"pathSha256": path_hash, "rules": rules}
