"""Synthetic 90-day funded-family gate using the frozen schedules and quote ledger."""
from functools import lru_cache

import numpy as np

from verify_btc_funded_development import AUCTION, BPS, TREND, ledger, positions

DAYS = 90
CAPITAL = 10_000_000_000  # quote micros
EXCESS_FLOOR = CAPITAL * 25 // BPS
DRAWDOWN_LIMIT = CAPITAL * 1200 // BPS
BOOTSTRAP_SEED = 20261205


def _hourly_bars(opens, closes):
    opens = np.asarray(opens, dtype=np.float64)
    closes = np.asarray(closes, dtype=np.float64)
    if opens.shape != (25_921,) or closes.shape != (25_920,):
        raise ValueError("Expected 25921 opens (including terminal) and 25920 closes")
    if not np.array_equal(opens[1:], closes):
        raise ValueError("Each five-minute close must equal the next open")
    if not np.isfinite(opens).all() or (opens <= 0).any():
        raise ValueError("Expected finite positive prices")
    cents = np.rint(opens * 100)
    if (cents > 2**53 - 1).any() or not np.array_equal(cents / 100, opens):
        raise ValueError("Expected prices in whole cents")

    # The shared boundary belongs to both hours: each OHLC spans 13 endpoints.
    endpoints = np.lib.stride_tricks.sliding_window_view(cents.astype(np.int64), 13)[::12]
    ohlc = np.column_stack((endpoints[:, 0], endpoints.max(axis=1),
                            endpoints.min(axis=1), endpoints[:, -1]))
    # Python ints keep the verifier's atom/quote-micro products exact.
    return [(op * 10_000, high * 10_000, low * 10_000, close * 10_000, 0, 0)
            for op, high, low, close in ohlc.tolist()]


@lru_cache(maxsize=2)
def _bootstrap_indices(block):
    from arch.bootstrap import StationaryBootstrap

    sampler = StationaryBootstrap(block, np.arange(DAYS), seed=BOOTSTRAP_SEED)
    indices = np.empty((5000, DAYS), dtype=np.uint8)
    for row in indices:
        row[:] = sampler.update_indices()
    indices.setflags(write=False)
    return indices


def _intervals_pass(candidate, matched):
    changes = np.diff(candidate)
    pairs = np.column_stack((changes, changes - np.diff(matched))) / CAPITAL
    floor = EXCESS_FLOOR / CAPITAL / DAYS
    for block in (7, 14):
        means = pairs[_bootstrap_indices(block)].mean(axis=1)
        lower = np.percentile(means, 100 * (1 - 0.975) / 2, axis=0)
        if not (lower > floor).all():
            return False
    return True


def _rule_passes(rule, bars):
    targets, first = positions(rule, bars)
    hold = [hour >= first for hour in range(len(bars))]
    for cost in (5, 10):
        candidate, cycles, drawdown, exposure, _ = ledger(bars, targets, 9000, CAPITAL, cost)
        if cycles < 25 or drawdown > DRAWDOWN_LIMIT or candidate[-1] - CAPITAL <= EXCESS_FLOOR:
            return False
        if cost == 5:
            matched_allocation = exposure
            if not 1 <= matched_allocation <= 9500:
                return False
        matched, *_ = ledger(bars, hold, matched_allocation, CAPITAL, cost)
        if candidate[-1] - matched[-1] <= EXCESS_FLOOR:
            return False
        if cost == 5:
            reference = candidate, matched
    return _intervals_pass(*reference)


def evaluate(opens, closes, seed=BOOTSTRAP_SEED) -> tuple[bool, bool]:
    """Return (trend, failed auction) for a synthetic path in whole-cent dollars."""
    if seed != BOOTSTRAP_SEED:
        raise ValueError("The funded campaign uses bootstrap seed 20261205 for every path")
    bars = _hourly_bars(opens, closes)
    return _rule_passes(TREND, bars), _rule_passes(AUCTION, bars)
