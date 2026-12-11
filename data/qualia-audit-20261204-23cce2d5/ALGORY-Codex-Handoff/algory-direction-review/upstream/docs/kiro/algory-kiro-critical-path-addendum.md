# ALGORY critical-path review: addendum and errata

Date 2026-12-01. Supersedes the affected parts of `algory-kiro-critical-path-review.md` (sha256 `a3946e99…`). Read-only review of published `735b957387d4ca1d0fb3464ec83d8facda0cba6c`; nothing executed. **[reported]** marks facts from the operator that I could not verify.

## 1. Errata

| # | Earlier statement | Correction |
|---|---|---|
| E1 | "110 stale events in the first 361 minutes … ~440/day … likely acceptance fail driven by the stats channel." | The 110 figure is in `docs/CONTINUE_ALGORY.md` for run `aac7d65b…` at a 2026-11-29 heartbeat. It does **not** describe the active retry and must not be relied on. **[reported]** Active retry at 2026-12-01 03:54 IST, about 4 h 37 m: 7 stale events, 7 disconnects, 0 sequence gaps, 0 recording errors. Acceptance depends on the duration of unhealthy intervals, the 30 s longest-interval limit and the 99% fraction, not on event counts. No prediction is made; the verdict is pending. |
| E2 | "The funded long re-enters every hour", so cumulative consumption mostly hurts it. | Wrong. In `runLane` the desired position is `orderQuantity` when long and the intent is `desired − pos`; once filled, the benchmark creates no further buys. The `consumed` map is per lane and window-long. It affects partial entries, retries within an intent, top-ups after partial fills, and the candidate's later round trips at revisited prices. The direction and size of the effect is an empirical question; measure it, do not assume it. |
| E3 | "Lower bound ≤ 0 under the adverse case = economic rejection." | Wrong. A lower bound at or below the threshold only means **no promotion**. If the interval still contains the preregistered minimum meaningful edge, the result is statistically inconclusive unless the policy predeclares a conservative fail rule. See §2. |
| E4 | "5–15 closed round trips in 30 days", "excess volatility 8–15% a month", "only >10%/month is detectable" presented as planning estimates. | These are **scenarios** under stated assumptions (§3.4), not measurements. The real numbers must come from the development-lane procedure in §3. |
| E5 | "Data gap → window void" without timing. | Classification depends on whether the failure occurs before or after registry admission. See §2. |
| E6 | Stats channel named as "the likely acceptance blocker". | Withdrawn (depended on E1). Whether hourly execution evidence needs fresh 5 s `market_stats` stays an open scoping question to decide in advance, not a prediction. |

## 2. Outcome taxonomy

Notation: `m` = preregistered minimum meaningful edge, per period on the statistics worker's scale (mean paired equity change over initial capital). `[L, U]` = the worker's interval for candidate minus benchmark under the declared adverse cost case. "Admission" = the registry accepting the frozen trial for its window.

| Class | Exact criterion | Trial consumed | Action |
|---|---|---|---|
| **Infrastructure, before admission** | Gate open (observer not verified, funding semantics, fee tier, runner hash) or any failure before the registry row exists | No | Fix; no attempt recorded as scored |
| **Infrastructure, after admission** | Process or worker crash, timeout, disk error after admission | Not by itself | Deterministic recompute on byte-identical inputs is allowed. The report hash must reproduce; any difference voids the attempt with reason `nondeterministic` |
| **Invalid data** | Evaluator or worker refuses input (exit 2, null grid point, stale or missing mark, lane mismatch), or coverage of the admitted window below the preregistered `c_min` | Window is **void**, recorded | Register a new window. Never patch, extend or impute the old one |
| **Underpowered** | Worker returns `inconclusive` for `minimum-periods` or `minimum-trades` | Yes (window spent) | Stay flat, no promotion. Retry only with new data under the same frozen protocol, counted toward multiplicity |
| **Statistically inconclusive** | Worker `estimated`; not a pass and not a fail below | Yes | Stay flat, no promotion; unless the prereg says inconclusive counts as fail |
| **Economic threshold failure** | `U < m` against funded hold **or** against flat (strict) | Yes | Retire the hypothesis; any redesign is a new trial with new data |
| **Screen pass** | `L > m` (strict) against **both** funded hold and flat, drawdown ≤ bound, closed round trips ≥ `minimumTrades` | Yes | Earns forward paper only; no capital |

Ties (`L = m` or `U = m`) are inconclusive. Optional conservative rule, if chosen before freezing: treat statistically inconclusive as fail.

### Criterion examples (m = 0.00005 per hour, about 3.6% over 720 h; illustrative only)

| vs funded hold `[L, U]` | vs flat `[L, U]` | Other | Class |
|---|---|---|---|
| `[0.00007, 0.00030]` | `[0.00006, 0.00025]` | DD ok, trades ok | Screen pass |
| `[0.00002, 0.00030]` | `[0.00006, 0.00025]` | — | Inconclusive (L vs hold below m) |
| `[−0.00010, 0.00040]` | `[−0.00005, 0.00050]` | — | Inconclusive |
| `[−0.00030, 0.00004]` | `[0.00001, 0.00020]` | — | Economic failure (U vs hold < m) |
| `[0.00005, 0.00020]` | `[0.00008, 0.00030]` | — | Inconclusive (tie at m) |
| any | any | worker `minimum-trades` | Underpowered |
| — | — | one null grid point | Invalid data, window void |
| `[0.00007, 0.00030]` | `[0.00006, 0.00025]` | DD > bound | Fail (risk bound), not pass |

### Tests for the future decision-policy function (specification, not code)

1. Each row above maps to exactly its class.
2. Ties at `m` are inconclusive; `L > m` and `U < m` are strict.
3. Pass requires both benchmarks; economic fail triggers on either.
4. Worker `inconclusive` never reaches interval comparison.
5. Invalid input never yields `inconclusive` or `fail`; it yields `void`.
6. Recompute after a post-admission crash with identical input hash returns the identical report hash; a differing hash yields `void: nondeterministic`.
7. A pre-admission gate failure yields no scored registry row.
8. Changing `m`, `c_min`, adverse cost case or the conservative rule after admission is refused.
9. The function takes no prospective outcome as input when computing `m` or power (only frozen plan values).

## 3. Minimum detectable effect and power, on the development lane only

### 3.1 Inputs

- **Development lane:** the screening bundle `[2026-08-30, 2026-11-28)` with aligned public funding, recommended (in the first review) to be declared development in full. Run the frozen candidate and both benchmarks once through the evaluator's screening-proxy lane; register it as a development attempt in the trials registry. It is not a scored trial and must not be used to change parameters.
- **Prospective outcomes:** never used. Only the frozen plan values (window length, cost cases, `meanBlockPeriods`, `confidenceBps`, minimums) enter the calculation.

### 3.2 Dependence and block length

1. Form hourly paired differences `d_t = Δcandidate_t − Δbenchmark_t` over initial capital, separately for funded hold and flat.
2. Estimate a stationary-bootstrap block length on `d_t` with `arch.bootstrap.optimal_block_length` (Politis–White), development data only.
3. Set `meanBlockPeriods = max(PW estimate, median candidate holding period in hours)`, rounded up. The holding-period floor keeps within-trade dependence inside blocks.
4. Freeze it, and record sensitivity at 0.5× and 2× (report only; the frozen value decides).

### 3.3 Power by simulation through the exact worker

For each candidate effect `δ` on a grid:

1. Draw `R` (e.g. 1,000) stationary-bootstrap resamples of the development `d_t` with the frozen block length, each of the prospective length `N_p` hours.
2. Demean each resample and add `δ` per period (the null-shifted alternative).
3. Rebuild candidate and benchmark equity grids from those differences and feed them to `research/btc_trial_statistics.py` with the frozen plan.
4. Power(δ) = share of resamples classified as screen pass vs that benchmark.

MDE = smallest `δ` with power ≥ 0.8 against **both** benchmarks. Compare MDE with `m`. If `m < MDE`, the trial cannot reliably detect the edge it claims to care about.

Trade-count feasibility: from the development lane take closed round trips per 24 h, `r̂`. Model prospective closures as Poisson with mean `r̂ · N_p / 24`. If P(closures ≥ `minimumTrades`) < 0.8, the window is underpowered on trades regardless of δ.

Adjustments:
- Add the adverse cost case to `δ`'s required margin: the development lane uses an open-price proxy, which understates execution noise and cost.
- Report effective blocks `N_p / meanBlockPeriods`; below about 20 the bootstrap interval itself is unreliable, so treat as underpowered.

### 3.4 Scenarios (assumptions, not measurements)

- If the rule triggers about 1–3 times a week, a 720 h window has about 4–13 closures.
- If the monthly volatility of excess over funded hold is σ, a one-sided 90% bound above zero in one month needs a true excess of about `1.28σ`; at σ = 8–15% that is 10–19% a month. This assumes roughly independent monthly-scale noise and is only a sanity check against §3.3.

## 4. Can the current caps support it?

| Limit | Source | Consequence |
|---|---|---|
| Evaluator window ≤ 750 h | `EVALUATOR_LIMITS.maxWindowHours` | One prospective evaluation covers at most about 31 days |
| Funding history ≤ 750 h | `MAX_FUNDING_HOURS` in `src/replay-funding.ts` | Same bound on funding coverage per run |
| In-window warmup | `WARMUP = max(24, 12)` prior contiguous hours, bars must lie inside the window | Candidate makes no decisions for the first 24 h; the funded hold trades from hour 0. Effective candidate window is about 726 h and the comparison is exposure-mismatched at the start. Any gap restarts warmup |
| Statistics ≤ 10,001 points | `MAX_POINTS` in the worker | Not binding (about 416 days hourly) |

So the current stack supports power planning and a single ~31-day prospective window. It does not support a longer single window without changes.

Options to record before freezing (notes only):
- **Pre-window warmup:** allow bars before `fromMs` for signal state only, with no fills or funding before `fromMs`. Removes the 24 h asymmetry. Changes the runner, so decide before the freeze.
- **Longer horizon:** either raise both 750 h caps together with tests, or chain consecutive windows with carried position and cash state; both change the runner identity.
- **Accept the limitation** and state it in the prereg.

## 5. If the trial is genuinely underpowered

In order of preference:
1. **Lengthen the prospective horizon** (requires §4 change before freezing).
2. **Change the claim** to one the data can test, decided before seeing prospective data: for example "drawdown below funded hold by at least X with excess not worse than −Y", or an exposure-adjusted comparison. This is a new preregistered claim, not a reinterpretation.
3. **Run as a large-failure filter only**, stated in the prereg: an economic fail retires the rule; a pass or inconclusive only earns more data, never capital.
4. **Stop** before admission if none of the above is acceptable.

Not acceptable: lowering confidence or `m` after the fact, reusing the window, pooling other markets (out of scope), or switching to a higher-frequency variant without counting it as a new trial.

## 6. First-week priority, with the tradeoff

1. **Decision-policy spec and its tests (§2).** No data, cheap, unblocks everything. Highest priority.
2. **Warmup and 750 h decision (§4).** Must precede the freeze because it changes runner identity.
3. **Holdout disposition, then one registered development-lane run and the MDE/power calculation (§3).** Tradeoff: the run reveals the candidate's development behaviour. That is acceptable only because it is development data and registered; it must not lead to parameter changes. If you are tempted to change 24/12 after seeing it, that is a new hypothesis.
4. **Fill and freeze the preregistration** with `m`, `c_min`, adverse cost case, block length, minimums, conservative-rule choice and outcome mapping.
5. **Observer verdict.** Independent; read it when complete. It blocks admission (gate `sustained-feed`), not the work above.

Deprioritize anything else from the first review's cut list until item 4 is done.

## 7. Needs local verification

- The active retry's final report and inspection result.
- Whether any registry row already touched `[2026-08-30, 2026-11-28)` beyond acquisition and verification.
- The development-lane closure rate and `d_t` dispersion (only after the development run is registered).
- Whether `arch.optimal_block_length` is available in the pinned `arch` version on Windows.
