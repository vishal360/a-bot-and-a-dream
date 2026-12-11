"""Synthetic boolean gate from src/btc-funding-boundary-screen.ts (price only)."""

import numpy as np


BLOCK_BARS = 30 * 24 * 12


def _cycle_ratios(opens, cents, anchor):
    # Each block starts on the hour. The signal needs three prior bars,
    # and both the next-open entry and its exit must be inside this block.
    signal = np.arange(anchor, BLOCK_BARS - 4, 12)
    signal = signal[signal >= 3]
    prior = cents[signal - 3]
    low = cents[signal - 1]
    drop = prior - low
    # drop / prior >= 10 / 10_000, using exact integer cents.
    qualifies = (drop >= (prior + 999) // 1000) & (3 * (cents[signal] - low) >= drop)
    entry = signal[qualifies] + 1
    return opens[entry + 3] / opens[entry]


def _weighted_baseline_bps(ratios):
    # Preserve the frozen screen's cycle-weighted block means.
    factors = ratios * (9998 / 10002)
    count = ratios.size
    if not count:
        return 0.0
    net_sum = np.cumsum(factors - 1)[-1]
    return net_sum * 10_000 / count * count


def evaluate(opens, closes) -> bool:
    """Apply the frozen earlier screen to 90 synthetic days of five-minute bars.

    Prices are float64 dollars in whole cents. opens includes one extra
    terminal open; the screen marks each hold benchmark at its block's last close.
    """
    opens = np.asarray(opens, dtype=np.float64)
    closes = np.asarray(closes, dtype=np.float64)
    if opens.shape != (3 * BLOCK_BARS + 1,) or closes.shape != (3 * BLOCK_BARS,):
        raise ValueError("Expected 25921 opens and 25920 closes")
    if not all(np.isfinite(p).all() and (p > 0).all() for p in (opens, closes)):
        raise ValueError("Expected finite positive prices")
    scaled = np.rint(closes * 100)
    if (scaled > 2**53 - 1).any() or not np.array_equal(scaled / 100, closes):
        raise ValueError("Expected closes in exact whole cents")
    cents = scaled.astype(np.int64)

    candidate_sum = control_sum = 0.0
    candidate_count = control_count = 0
    for start in range(0, closes.size, BLOCK_BARS):
        stop = start + BLOCK_BARS
        block_opens = opens[start:stop]
        block_cents = cents[start:stop]
        candidate = _cycle_ratios(block_opens, block_cents, 0)
        count = candidate.size
        if count * 75 // 100 < 25:
            return False

        exposure = count * 3 / BLOCK_BARS
        for bps in (2, 5):
            factors = candidate * ((10_000 - bps) / (10_000 + bps))
            net = np.prod(factors) - 1
            hold = closes[stop - 1] / block_opens[0] / (1 + bps / 10_000) - 1
            if not (net > 0 and net > exposure * hold):
                return False

        control = _cycle_ratios(block_opens, block_cents, 6)
        candidate_count += count
        control_count += control.size
        candidate_sum += _weighted_baseline_bps(candidate)
        control_sum += _weighted_baseline_bps(control)

    return bool(control_count and candidate_sum / candidate_count > control_sum / control_count)
