#!/usr/bin/env python3
"""
Blind Phase (Step 1) standalone mathematical & boundary verification for Carbon 4 audit.
Reads NO review artifacts in algory-direction-review/*.md and mutates NOTHING in upstream/.
"""

import json
import math
from pathlib import Path
import numpy as np


def exact_binomial_upper_tail(k_min: int, n: int, p: float = 0.5) -> float:
    total = 0.0
    for k in range(k_min, n + 1):
        log_c = math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1)
        total += math.exp(log_c + k * math.log(p) + (n - k) * math.log(1.0 - p))
    return min(1.0, total)


def stationary_bootstrap_indices(n: int, mean_block: float, reps: int, rng: np.random.Generator) -> np.ndarray:
    """Politis & Romano (1994) stationary bootstrap index generator matching arch."""
    p = 1.0 / mean_block
    idx = np.empty((reps, n), dtype=np.int64)
    idx[:, 0] = rng.integers(0, n, size=reps)
    jumps = rng.random((reps, n - 1)) < p
    random_starts = rng.integers(0, n, size=(reps, n - 1))
    for t in range(1, n):
        idx[:, t] = np.where(jumps[:, t - 1], random_starts[:, t - 1], (idx[:, t - 1] + 1) % n)
    return idx


def main() -> None:
    rng = np.random.default_rng(20261204)

    # 1. CD-01: Holdout provenance capture-count & roll-ID limits vs Azure empirical frame rate
    azure_frames_per_hour = 96_260
    max_frames_per_capture = 2_000
    captures_per_hour = azure_frames_per_hour / max_frames_per_capture  # 48.13
    max_provenance_captures = 1_000
    max_admissible_hours_at_azure_rate = max_provenance_captures / captures_per_hour
    captures_for_25h_warmup = math.ceil(25 * captures_per_hour)
    captures_for_720h_holdout = math.ceil(720 * captures_per_hour)

    # 2. MS-04: Trade frequency, recorder cap (72h), evaluator cap (750h), and power
    hist_hours = 43_824
    hist_entries = 529
    entries_per_hour = hist_entries / hist_hours
    hours_per_entry = hist_hours / hist_entries
    expected_entries_72h_recorder = max(0, 72 - 25) * entries_per_hour
    expected_entries_744h_protocol = max(0, 744 - 25) * entries_per_hour
    hours_needed_for_30_expected_trades = 25 + 30 / entries_per_hour
    days_needed_for_30_expected_trades = hours_needed_for_30_expected_trades / 24.0

    # Gaussian power to clear one-sided alpha/2 = 0.025 (95% two-sided lower > 0) for annualized SR
    hours_per_year = 365 * 24
    power_by_window = {}
    for label, hours in [("72h_recorder_max", 47), ("744h_31d_evaluator_max", 719), ("2160h_90d_screen", 2135), ("8760h_1y", 8735), ("17520h_2y", 17495)]:
        t_years = hours / hours_per_year
        row = {}
        for sr in [0.5, 0.75, 1.0, 1.5]:
            # P(Z > z_0.975 - SR * sqrt(T_years)) for a single benchmark; joint across 2 correlated benchmarks is even lower
            z_crit = 1.959963984540054
            ncp = sr * math.sqrt(t_years)
            # normal survival function via erfc
            p_pass_single = 0.5 * math.erfc((z_crit - ncp) / math.sqrt(2.0))
            row[f"SR_{sr}"] = round(p_pass_single, 4)
        power_by_window[label] = row

    # 3. MS-01: Single-trade / pure random-walk false approval under minimumTrades=1
    # Simulate 2,000 pure driftless GBM BTC paths over 168 hours (7 days, 24h warmup + 144h live),
    # 24h high entry / 12h low exit, zero true alpha, and check how often StationaryBootstrap
    # gives lower > 0 vs BOTH flat and fundedHold when closedTrades >= 1.
    n_paths = 2_000
    H = 168
    sigma_h = 0.006  # ~56% annualized BTC vol
    false_pass_both = 0
    false_pass_flat = 0
    one_trade_paths_passing_flat = 0
    eligible_paths = 0
    for _ in range(n_paths):
        rets = rng.normal(0.0, sigma_h, size=H)
        prices = 100_000.0 * np.exp(np.cumsum(np.concatenate([[0.0], rets])))
        # Bar highs/lows approximated from open/close + intrabar range
        opens = prices[:-1]
        closes = prices[1:]
        intrabar = np.abs(rng.normal(0.0, sigma_h * 0.5, size=H))
        highs = np.maximum(opens, closes) * (1.0 + intrabar)
        lows = np.minimum(opens, closes) * (1.0 - intrabar)

        pos = np.zeros(H, dtype=np.float64)
        state = 0
        closed_trips = 0
        # Signal at close of bar t (for t >= 24) takes effect in bar t+1
        for t in range(24, H - 1):
            entry_lvl = np.max(highs[t - 24 : t])
            exit_lvl = np.min(lows[t - 12 : t])
            if state == 0 and closes[t] > entry_lvl:
                state = 1
            elif state == 1 and closes[t] < exit_lvl:
                state = 0
                closed_trips += 1
            pos[t + 1] = float(state)

        if closed_trips < 1:
            continue
        eligible_paths += 1
        cand_inc = pos * rets
        hold_inc = rets  # fundedHold enters at bar 0!
        diff_flat = cand_inc
        diff_hold = cand_inc - hold_inc
        idx = stationary_bootstrap_indices(H, mean_block=6.0, reps=500, rng=rng)
        boot_flat = diff_flat[idx].mean(axis=1)
        boot_hold = diff_hold[idx].mean(axis=1)
        lo_flat = float(np.percentile(boot_flat, 2.5))
        lo_hold = float(np.percentile(boot_hold, 2.5))
        if lo_flat > 0.0:
            false_pass_flat += 1
            if closed_trips == 1:
                one_trade_paths_passing_flat += 1
        if lo_flat > 0.0 and lo_hold > 0.0:
            false_pass_both += 1

    # Also construct a concrete 1-round-trip deterministic example showing N=1 trade passing BOTH floors:
    # Hours 0..24: BTC drops -4% during warmup (candidate is forced flat -> beats fundedHold by +4%!)
    # Hours 25..72: Candidate breaks out and rides a steady +2.5% trend, then exits on a 1-bar dip and stays flat while BTC drops -1.5% in hours 73..96.
    det_H = 96
    det_cand = np.zeros(det_H)
    det_hold = np.zeros(det_H)
    det_hold[:25] = -0.0016  # -4.0% during warmup while candidate is forced flat!
    det_cand[26:62] = 0.0007  # +2.52% across 36 hours (1 single trade!)
    det_hold[26:62] = 0.0007
    det_cand[62] = -0.0020   # exit bar
    det_hold[62] = -0.0020
    det_hold[63:] = -0.0005  # mild drift down after exit
    det_idx = stationary_bootstrap_indices(det_H, mean_block=4.0, reps=1000, rng=np.random.default_rng(7))
    det_lo_flat = float(np.percentile(det_cand[det_idx].mean(axis=1), 2.5))
    det_lo_hold = float(np.percentile((det_cand - det_hold)[det_idx].mean(axis=1), 2.5))

    # 4. CD-12: ExecutionCoordinator JS Number overflow threshold on baseAtoms * priceAtoms
    max_safe = 2**53 - 1
    btc_01_notional_8_4 = (10_000_000) * (1_000_000_000)  # 0.1 BTC (8 dec) * $100,000.0000 (4 dec) = 10^16 > 2^53-1

    # 5. MS-06: AgentPromotion 55/100 fair-coin binomial p-value & negative expectancy counterexample
    binom_p_55_100 = exact_binomial_upper_tail(55, 100, 0.5)
    neg_exp_55_wins_1bp_45_losses_10bp = (55 * 0.01 - 45 * 0.10) / 100.0  # -0.0395% per call, yet passes 55% gate!

    # 6. CD-11: Paper release manifest mandatory disarm gap
    max_forward_age_at_use_days = 21
    min_successor_forward_days = 30
    min_disarm_gap_days = min_successor_forward_days - max_forward_age_at_use_days  # 9 days minimum dead gap

    summary = {
        "cd01_azure_captures_per_hour": round(captures_per_hour, 2),
        "cd01_max_admissible_hours_under_1000_cap": round(max_admissible_hours_at_azure_rate, 2),
        "cd01_captures_needed_25h": captures_for_25h_warmup,
        "cd01_captures_needed_720h": captures_for_720h_holdout,
        "ms04_entries_per_1000h": round(entries_per_hour * 1000, 3),
        "ms04_mean_hours_between_entries": round(hours_per_entry, 2),
        "ms04_expected_entries_in_72h_recorder": round(expected_entries_72h_recorder, 3),
        "ms04_expected_entries_in_744h_holdout": round(expected_entries_744h_protocol, 2),
        "ms04_days_needed_for_30_expected_trades": round(days_needed_for_30_expected_trades, 1),
        "ms04_gaussian_power_single_benchmark": power_by_window,
        "ms01_zero_alpha_eligible_paths": eligible_paths,
        "ms01_zero_alpha_false_pass_flat_rate": round(false_pass_flat / eligible_paths, 4),
        "ms01_zero_alpha_false_pass_both_rate": round(false_pass_both / eligible_paths, 4),
        "ms01_one_trade_paths_passing_flat": one_trade_paths_passing_flat,
        "ms01_single_trade_counterexample_passes_both": bool(det_lo_flat > 0 and det_lo_hold > 0),
        "ms01_single_trade_lo_flat": round(det_lo_flat, 6),
        "ms01_single_trade_lo_hold": round(det_lo_hold, 6),
        "cd12_max_safe_integer": max_safe,
        "cd12_0p1_btc_at_100k_8dec_4dec_product": btc_01_notional_8_4,
        "cd12_overflows_max_safe_integer": btc_01_notional_8_4 > max_safe,
        "ms06_agent_promotion_55_of_100_p_value": round(binom_p_55_100, 6),
        "ms06_negative_expectancy_passing_gate_pct": round(neg_exp_55_wins_1bp_45_losses_10bp, 5),
        "cd11_min_mandatory_disarm_gap_days": min_disarm_gap_days,
    }
    out_path = Path("algory-direction-review/experiments/carbon4/blind-math-verification.json")
    out_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
