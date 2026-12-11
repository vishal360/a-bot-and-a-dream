"""Execute Carbon 4 code-contract and statistical discriminators (C4-1 through C4-7)."""
import argparse
import asyncio
import hashlib
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REVIEW_ROOT = HERE.parents[1]
ARCH_DEPS = Path("/tmp/algory-carbon4-pydeps")
if ARCH_DEPS.exists() and str(ARCH_DEPS) not in sys.path:
    sys.path.insert(0, str(ARCH_DEPS))

import numpy as np
from scipy.stats import poisson
from arch.bootstrap import StationaryBootstrap

BUN = REVIEW_ROOT / ".tools/node_modules/@oven/bun-linux-x64/bin/bun"
SEED = 2026120404
TASK_ID = "T-26e4359e1f8c"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run_code_discriminators() -> dict:
    env = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    if ARCH_DEPS.exists():
        existing = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{ARCH_DEPS}:{existing}" if existing else str(ARCH_DEPS)
    proc = subprocess.run(
        [str(BUN), str(HERE / "code_discriminators.ts")],
        capture_output=True,
        text=True,
        env=env,
        timeout=60,
        check=True,
    )
    return json.loads(proc.stdout)


def compute_empirical_cadence_discriminators() -> dict:
    # Published signal inventory in upstream/docs/QUALIA_STRATEGY_RESEARCH.md (zero return data used):
    yearly_entries = [116, 89, 99, 108, 117]
    total_hours = 43_824
    total_entries = sum(yearly_entries)
    assert total_entries == 529
    rate_per_hour = total_entries / total_hours
    rate_per_day = rate_per_hour * 24.0
    min_year_rate_per_day = min(yearly_entries) / 365.0

    windows = {}
    for label, hours in [
        ("recorder_72h_cap", 72),
        ("ideal_plan_85h_floor", 85),
        ("continuity_verifier_744h_cap", 744),
        ("evaluator_750h_hard_cap", 750),
    ]:
        exec_hours = max(0, hours - 25)
        lam = exec_hours * rate_per_hour
        prob_ge_30 = float(1.0 - poisson.cdf(29, lam))
        windows[label] = {
            "window_hours": hours,
            "executable_hours": exec_hours,
            "expected_round_trips_mean_rate": round(lam, 4),
            "poisson_prob_ge_30_trips": prob_ge_30,
        }

    # Find smallest H such that Poisson(max(0, H-25)*rate_per_hour >= 30) >= 0.80
    h_80 = 25
    while 1.0 - poisson.cdf(29, (h_80 - 25) * rate_per_hour) < 0.80:
        h_80 += 1

    return {
        "total_hours_verified": total_hours,
        "total_entries_5yr": total_entries,
        "mean_entries_per_day": round(rate_per_day, 6),
        "min_year_entries_per_day": round(min_year_rate_per_day, 6),
        "windows": windows,
        "hours_for_80pct_prob_of_30_trips": h_80,
        "days_for_80pct_prob_of_30_trips": round(h_80 / 24.0, 2),
        "ratio_to_evaluator_750h_cap": round(h_80 / 750.0, 3),
    }


def compute_dual_benchmark_and_bootstrap_discriminators() -> dict:
    # 1. Check whether StationaryBootstrap shares exact block indices across 4 stress scenarios
    rng_data = np.random.default_rng(SEED)
    s1 = rng_data.normal(0.0, 1.0, size=(120, 2))
    s2 = rng_data.normal(5.0, 2.0, size=(120, 2))
    idx_1 = [idx[0].tolist() for idx, _ in StationaryBootstrap(6, np.arange(120), seed=42).bootstrap(25)]
    bs_a = StationaryBootstrap(6, s1, seed=42)
    bs_b = StationaryBootstrap(6, s2, seed=42)
    # Extract realized sample means and verify via index reconstruction
    means_a = [sample[0].mean(axis=0).tolist() for sample, _ in bs_a.bootstrap(25)]
    means_b = [sample[0].mean(axis=0).tolist() for sample, _ in bs_b.bootstrap(25)]
    reconstructed_a = [s1[idx].mean(axis=0).tolist() for idx in idx_1]
    reconstructed_b = [s2[idx].mean(axis=0).tolist() for idx in idx_1]
    exact_shared_indices = (
        np.allclose(means_a, reconstructed_a, rtol=0, atol=1e-14)
        and np.allclose(means_b, reconstructed_b, rtol=0, atol=1e-14)
    )

    # 2. Vectorized simulation of decideBtcTrial's raw dual-hurdle vs exposure-matched benchmark
    # Hourly BTC volatility: 60% annualized -> sigma_h = 0.60 / sqrt(8760)
    hours_per_year = 8760.0
    sigma_h = 0.60 / math.sqrt(hours_per_year)
    n_paths = 2000
    rng = np.random.default_rng(SEED + 1)

    # Markov 2-state exposure process matching ~0.29 entries/day and ~45% time in market:
    # E[flat spell] = 46h, E[long spell] = 37.6h -> cycle = 83.6h (~0.287 entries/day), exposure ~45%
    p_enter = 1.0 / 46.0
    p_exit = 1.0 / 37.6

    regimes = {}
    for horizon_label, T in [("30d_720h", 720), ("90d_2160h", 2160)]:
        # Generate Markov position masks w_t in {0, 1} of shape (n_paths, T)
        u = rng.random((n_paths, T))
        w = np.zeros((n_paths, T), dtype=np.float64)
        state = (rng.random(n_paths) < (p_enter / (p_enter + p_exit))).astype(np.float64)
        for t in range(T):
            enter = (state == 0.0) & (u[:, t] < p_enter)
            leave = (state == 1.0) & (u[:, t] < p_exit)
            state = np.where(enter, 1.0, np.where(leave, 0.0, state))
            w[:, t] = state

        transitions = np.abs(np.diff(w, axis=1, prepend=0.0))
        one_way_cost = 0.00025  # 2.5 bps one-way spread/slippage cost

        # Skill alpha component: when w_t=1, conditional BTC drift is +alpha_sep*(1 - w_bar);
        # when w_t=0, conditional BTC drift is -alpha_sep*w_bar, preserving unconditional market drift!
        # Calibrate alpha_sep so post-cost annualized Sharpe vs exposure-matched benchmark is ~1.6.
        w_bar_target = p_enter / (p_enter + p_exit)
        alpha_sep = (1.85 * 0.60 / math.sqrt(w_bar_target * (1.0 - w_bar_target))) / hours_per_year

        z = rng.standard_normal((n_paths, T))
        horizon_out = {}
        for drift_label, ann_drift in [("bull_+60pct", 0.60), ("flat_0pct", 0.00), ("bear_-40pct", -0.40)]:
            mu_h = ann_drift / hours_per_year
            for skill_label, sep in [("genuine_skill_sharpe_1p6", alpha_sep), ("null_zero_skill", 0.0)]:
                # Unconditional drift of r_btc is mu_h in both skill and null cases!
                cond_shift = sep * (w - w_bar_target)
                r_btc = mu_h + cond_shift + sigma_h * z

                # Candidate return: w_t * r_btc - one_way_cost * transitions
                r_cand = w * r_btc - one_way_cost * transitions
                # Funded long benchmark: 1 * r_btc - one entry cost at t=0
                r_hold = r_btc.copy()
                r_hold[:, 0] -= one_way_cost
                # Flat benchmark: 0
                diff_flat = r_cand
                diff_hold = r_cand - r_hold

                # Exposure-matched benchmark: w_bar_i * r_hold per path
                w_bar_path = w.mean(axis=1, keepdims=True)
                diff_exp_matched = r_cand - w_bar_path * r_hold

                # HAC / block-variance normal-approximation 95% two-sided lower bound (z_0.975 = 1.95996)
                # (Since exposures are Markov blocks and shocks z are serially independent conditional on w,
                #  compute block-sum SE with 6-hour blocks matching stationary block scale.)
                n_blocks = T // 6
                def lower_95_gt_0(diff_mat: np.ndarray) -> np.ndarray:
                    blocks = diff_mat.reshape(n_paths, n_blocks, 6).sum(axis=2)
                    mean_b = blocks.mean(axis=1)
                    se_b = blocks.std(axis=1, ddof=1) / math.sqrt(n_blocks)
                    return (mean_b - 1.959963984540054 * se_b) > 0.0

                pass_flat = lower_95_gt_0(diff_flat)
                pass_hold = lower_95_gt_0(diff_hold)
                pass_dual_raw = pass_flat & pass_hold
                pass_exp_matched = lower_95_gt_0(diff_exp_matched)

                realized_excess_sharpe = float(
                    (diff_exp_matched.mean() / diff_exp_matched.std()) * math.sqrt(hours_per_year)
                )
                horizon_out[f"{drift_label}__{skill_label}"] = {
                    "realized_excess_sharpe_vs_exp_matched": round(realized_excess_sharpe, 3),
                    "pass_flat_only_rate": round(float(pass_flat.mean()), 4),
                    "pass_funded_hold_only_rate": round(float(pass_hold.mean()), 4),
                    "pass_current_dual_raw_rule_rate": round(float(pass_dual_raw.mean()), 4),
                    "pass_exposure_matched_rule_rate": round(float(pass_exp_matched.mean()), 4),
                }
        regimes[horizon_label] = horizon_out

    return {
        "stationary_bootstrap_shares_exact_block_indices_across_scenarios": bool(exact_shared_indices),
        "n_paths": n_paths,
        "regimes": regimes,
    }


async def maybe_write_table(results: dict) -> dict:
    import qualia

    rows = []
    row_ids = []

    def add(case: str, method: str, metric: str, unit: str, value: float, n: int):
        rid = f"{TASK_ID}:{case}:{method}:{metric}"
        row_ids.append(rid)
        rows.append({
            "case": case,
            "method": method,
            "metric": metric,
            "unit": unit,
            "value": float(value),
            "n": int(n),
        })

    c1 = results["code"]["c4_1"]
    add("c4_1_freeze_hash", "wrapper_vs_file_hash", "hashes_equal", "bool_0_1", float(c1["hashesEqual"]), 1)
    add("c4_1_freeze_hash", "wrapper_hash", "preflight_plan_rejections", "count", float(len(c1["withWrapperHash_preflightPlanIssues"])), 1)
    add("c4_1_freeze_hash", "file_hash", "fails_strategy_registry_hash", "bool_0_1", float(c1["withRuleFileHash_failsRegistryCheck"]), 1)

    c2 = results["code"]["c4_2"]
    add("c4_2_stale_boundary", "preflight", "rejected_count", "count", float(c2["preflightRejectedCount"]), 27)
    add("c4_2_stale_boundary", "preflight", "unmarkable_boundaries", "count", float(c2["unmarkableBoundaries"]), 27)
    add("c4_2_stale_boundary", "frozen_eval", "void_after_admission", "bool_0_1", float(c2["combinedVerdictAfterHoldoutAdmission"]["verdict"] == "void"), 27)

    c3 = results["code"]["c4_3"]
    outcomes = c3["attemptOutcomes"]
    add("c4_3_depletion", "cycle1_buy_100k", "filled_atoms", "atoms_1e-5_btc", float(outcomes[0]["filledAtoms"]), 1)
    add("c4_3_depletion", "cycle2_revisit_100k", "filled_atoms", "atoms_1e-5_btc", float(outcomes[2]["filledAtoms"]), 1)

    c4 = results["code"]["c4_4"]
    add("c4_4_sub10_quote", "btc_evaluator_v3", "filled_atoms", "atoms_1e-5_btc", float(c4["sub10DollarOrder_0_00007_BTC_at_100k"]["evaluatorFilledAtoms"]), 1)
    add("c4_4_sub10_quote", "paper_engine", "rejected", "bool_0_1", float(c4["sub10DollarOrder_0_00007_BTC_at_100k"]["paperRejectedError"] is not None), 1)
    add("c4_4_exact_capital", "btc_evaluator_v3", "filled_atoms", "atoms_1e-5_btc", float(c4["exactCapitalOrder_1000_USD_at_0_fee"]["evaluatorFilledAtoms"]), 1)
    add("c4_4_exact_capital", "paper_engine", "rejected", "bool_0_1", float(c4["exactCapitalOrder_1000_USD_at_0_fee"]["paperRejectedError"] is not None), 1)

    c5 = results["code"]["c4_5"]
    add("c4_5_depth_cap", "5_levels_sliced_65s", "max_hours_at_azure_fps", "hours", float(c5["sliced65SecPerHourMaxHoursAt5Levels"]), 96260)

    c6 = results["cadence"]
    for w_name, w_info in c6["windows"].items():
        add(f"c4_6_{w_name}", "empirical_5yr_rate", "expected_round_trips", "trades", float(w_info["expected_round_trips_mean_rate"]), 43824)
        add(f"c4_6_{w_name}", "empirical_5yr_rate", "prob_ge_30_trips", "probability", float(w_info["poisson_prob_ge_30_trips"]), 43824)
    add("c4_6_30_trip_target", "empirical_5yr_rate", "hours_for_80pct_prob", "hours", float(c6["hours_for_80pct_prob_of_30_trips"]), 43824)

    c7 = results["dual_benchmark"]
    add("c4_7_bootstrap_seed", "stationary_bootstrap", "exact_shared_indices", "bool_0_1", float(c7["stationary_bootstrap_shares_exact_block_indices_across_scenarios"]), 25)
    for horizon, reg_map in c7["regimes"].items():
        for key, vals in reg_map.items():
            add(f"c4_7_{horizon}_{key}", "current_dual_raw_rule", "pass_rate", "probability", vals["pass_current_dual_raw_rule_rate"], c7["n_paths"])
            add(f"c4_7_{horizon}_{key}", "exposure_matched_rule", "pass_rate", "probability", vals["pass_exposure_matched_rule_rate"], c7["n_paths"])

    tbl = qualia.table(
        "algory-carbon4-discriminators-v2",
        title="Calibrated Carbon 4 code and statistical discriminator checks",
    )
    return await tbl.write(rows, row_ids=row_ids)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--capture", action="store_true")
    args = parser.parse_args()

    t0 = time.perf_counter()
    payload = {
        "schema": "algory-carbon4-discriminators-v1",
        "seed": SEED,
        "upstream_commit": "1429675713a9afb08bd8ed291252715b0875d5ca",
        "code": run_code_discriminators(),
        "cadence": compute_empirical_cadence_discriminators(),
        "dual_benchmark": compute_dual_benchmark_and_bootstrap_discriminators(),
    }
    encoded = (json.dumps(payload, indent=2, sort_keys=True) + "\n").encode()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(encoded)
    elapsed = round(time.perf_counter() - t0, 3)
    summary = {"out": str(args.out), "sha256": sha256_bytes(encoded), "elapsed_seconds": elapsed}
    if args.capture:
        receipt = asyncio.run(maybe_write_table(payload))
        summary["table_receipt"] = receipt
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
