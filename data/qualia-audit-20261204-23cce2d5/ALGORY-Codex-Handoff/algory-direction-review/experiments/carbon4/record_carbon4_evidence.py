#!/usr/bin/env python3
"""
Record Carbon 4 independent verification metrics and statistical checks to the Qualia runtime knowledge graph.
Offline CPU computation only; zero venue/network calls; zero mutation of upstream/.
"""

import asyncio
import math
import numpy as np
import qualia


def exact_binomial_upper_tail(k_min: int, n: int, p: float = 0.5) -> float:
    total = 0.0
    for k in range(k_min, n + 1):
        log_c = math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1)
        total += math.exp(log_c + k * math.log(p) + (n - k) * math.log(1.0 - p))
    return min(1.0, total)


def stationary_bootstrap_indices(n: int, mean_block: float, reps: int, rng: np.random.Generator) -> np.ndarray:
    p = 1.0 / mean_block
    idx = np.empty((reps, n), dtype=np.int64)
    idx[:, 0] = rng.integers(0, n, size=reps)
    jumps = rng.random((reps, n - 1)) < p
    random_starts = rng.integers(0, n, size=(reps, n - 1))
    for t in range(1, n):
        idx[:, t] = np.where(jumps[:, t - 1], random_starts[:, t - 1], (idx[:, t - 1] + 1) % n)
    return idx


async def main() -> None:
    azure_captures_per_hour = 96_260 / 2_000  # 48.13
    max_admissible_hours_1000_cap = 1_000 / azure_captures_per_hour  # 20.777...
    captures_needed_25h = math.ceil(25 * azure_captures_per_hour)  # 1204
    captures_needed_720h = math.ceil(720 * azure_captures_per_hour)  # 34654

    entries_per_hour = 529 / 43_824
    mean_hours_between_entries = 43_824 / 529  # 82.8431...
    expected_entries_72h = 47 * entries_per_hour
    expected_entries_744h = 719 * entries_per_hour
    days_for_30_expected_trades = (25 + 30 / entries_per_hour) / 24.0

    # Asymptotic single-benchmark power table across candidate evaluation horizons
    z_crit = 1.959963984540054
    z_80 = 0.8416212335729143
    window_rows = []
    row_ids = []
    for win_id, label, total_h, exec_h in [
        ("recorder-72h", "72h single-run recorder max", 72, 47),
        ("holdout-744h", "744h (31d) protocol ceiling", 744, 719),
        ("screen-2160h", "2160h (90d) venue candle screen", 2160, 2135),
        ("val-17520h", "17520h (2y) historical validation", 17520, 17495),
        ("full-43824h", "43824h (5y) full archive", 43824, 43799),
    ]:
        t_years = exec_h / 8760.0
        p_sr05 = 0.5 * math.erfc((z_crit - 0.5 * math.sqrt(t_years)) / math.sqrt(2.0))
        p_sr10 = 0.5 * math.erfc((z_crit - 1.0 * math.sqrt(t_years)) / math.sqrt(2.0))
        p_sr15 = 0.5 * math.erfc((z_crit - 1.5 * math.sqrt(t_years)) / math.sqrt(2.0))
        sr_for_80pct_power = (z_crit + z_80) / math.sqrt(t_years)
        exp_trades = exec_h * entries_per_hour
        window_rows.append({
            "window_label": label,
            "total_hours": int(total_h),
            "executable_hours": int(exec_h),
            "expected_breakout_entries": round(float(exp_trades), 2),
            "power_sr_0_5": round(float(p_sr05), 4),
            "power_sr_1_0": round(float(p_sr10), 4),
            "power_sr_1_5": round(float(p_sr15), 4),
            "sr_needed_for_80pct_power": round(float(sr_for_80pct_power), 2),
        })
        row_ids.append(f"carbon4:{win_id}")

    table = qualia.table("carbon4-horizon-power", title="Carbon 4 horizon trade expectations and Sharpe power", replace_own=True)
    table_receipt = await table.write(window_rows, row_ids=row_ids)
    await table.flush()

    # Single-trade warmup-contaminated stationary bootstrap false-pass verification
    det_H = 96
    det_cand = np.zeros(det_H)
    det_hold = np.zeros(det_H)
    det_hold[:25] = -0.0016
    det_cand[26:62] = 0.0007
    det_hold[26:62] = 0.0007
    det_cand[62] = -0.0020
    det_hold[62] = -0.0020
    det_hold[63:] = -0.0005
    det_idx = stationary_bootstrap_indices(det_H, mean_block=4.0, reps=1000, rng=np.random.default_rng(7))
    single_trade_lo_flat = float(np.percentile(det_cand[det_idx].mean(axis=1), 2.5))
    single_trade_lo_hold = float(np.percentile((det_cand - det_hold)[det_idx].mean(axis=1), 2.5))
    single_trade_passes_both = bool(single_trade_lo_flat > 0.0 and single_trade_lo_hold > 0.0)

    agent_promo_55_100_pvalue = round(exact_binomial_upper_tail(55, 100, 0.5), 6)
    min_release_disarm_gap_days = 30 - 21
    oms_product_0p1btc_8_4_overflow_ratio = round((10_000_000 * 1_000_000_000) / (2**53 - 1), 4)

    r1 = await qualia.add_evidence("max_admissible_hours_1000_cap", description="Maximum BTC holdout hours admissible under checkHoldoutProvenance 1000-capture ceiling at 48.13 captures/h")
    r2 = await qualia.add_evidence("captures_needed_720h", description="Rolled 2000-frame captures required for a 720-hour (30-day) BTC holdout at the observed Azure frame rate")
    r3 = await qualia.add_evidence("mean_hours_between_entries", description="Mean hours between btc-hourly-breakout-draft entry signals over 43,824 verified BTC perpetual hours (exceeding the 24h shadow-veto ledger limit)")
    r4 = await qualia.add_evidence("days_for_30_expected_trades", description="Expected calendar days including 25h warmup required to accumulate 30 hourly breakout trades at 12.071 entries per 1000h")
    r5 = await qualia.add_evidence("single_trade_passes_both", description="Whether a 96-hour 1-round-trip path with -4% warmup BTC drift clears both 95% stationary-bootstrap lower bounds")
    r6 = await qualia.add_evidence("agent_promo_55_100_pvalue", description="Exact one-sided fair-coin binomial p-value at AgentPromotion threshold 55/100")
    r7 = await qualia.add_evidence("min_release_disarm_gap_days", description="Minimum mandatory expired-release disarm gap in days between non-overlapping 30d paper releases under 21d forward-age limit")
    r8 = await qualia.add_evidence("oms_product_0p1btc_8_4_overflow_ratio", description="Ratio of 0.1 BTC at $100,000 integer product (8 size / 4 price decimals) to Number.MAX_SAFE_INTEGER in ExecutionCoordinator")

    print("TABLE_RECEIPT:", table_receipt)
    for name, rec in [("r1", r1), ("r2", r2), ("r3", r3), ("r4", r4), ("r5", r5), ("r6", r6), ("r7", r7), ("r8", r8)]:
        print(name, rec)


if __name__ == "__main__":
    asyncio.run(main())
