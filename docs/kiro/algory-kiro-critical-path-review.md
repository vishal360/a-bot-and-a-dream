# ALGORY critical-path review (independent, read-only)

Date 2026-11-30. Reviewed published `735b957387d4ca1d0fb3464ec83d8facda0cba6c` (`origin/main`) with `git show`; nothing run against private data. Facts marked **[reported]** come from the operator's November 30 handoff and were not verified here.

## 1. What changed since my last audit, and what still holds

Verified in source at `735b957`:

- My BTC patches landed (archive audit, candles, breakout `draft-2`, evaluator, witness, feed diagnostic). The evaluator is now `btc-execution-evaluator/v3` and calls `matchIocWithFee` (`src/paper-fee-matching.ts`), which keeps `matchIOC` for whole-bps rates and computes fractional fees via `src/fee-rate.ts` ppm. `src/paper-math.ts` is unchanged.
- **The evaluator's consumption policy changed** from my per-intent release to "cumulative consumption by side and price throughout the window" (`POLICIES.consumption`). That matches paper, but see §6.
- Fee profile: `research/lighter-btc-standard-fee.json`, Standard tier, regular IOC, 0/0 bps (published schedule plus declared tier, not an observed account).
- Statistics: `research/btc_trial_statistics.py` (arch stationary bootstrap, paired, seeded, `inconclusive` below declared minimums). Holdout protocol: `src/research-holdouts.ts` with four gates (`sustained-feed`, `funding-semantics`, `fee-tier`, `evaluation-runner`).
- Workbench: `research/workbench` pins `@langchain/langgraph 1.7.5` and `@langchain/langgraph-checkpoint-sqlite 1.1.1` in its own package.
- `docs/BTC_PREREGISTRATION_DRAFT.md` still lists as missing: latency allowance, size, spread/slippage, bootstrap parameters, drawdown bound, minimum trades, holdout disposition and the frozen hash.

My earlier architecture verdict still holds: ALGORY is the single authority; reuse sits behind narrow boundaries. Nothing at `735b957` contradicts it.

## 2. The next three irreversible decisions

1. **Holdout disposition.** Either prove `[2026-10-29, 2026-11-28)` was never inspected for this hypothesis, or declare it development data and use a prospective window. *Recommendation:* declare it development. The candles were acquired, hash-checked, parsed and funding-aligned for exactly this window, and several sessions have reasoned about its contents; proof of non-use will not survive review. Once opened it can never be "untouched" again.
2. **Preregistration freeze.** Parameters (24/12), cost cases, latency, size, `meanBlockPeriods`, `replications`, `confidenceBps`, `minimumPeriods`, `minimumTrades`, drawdown bound and rejection rules, hashed into the registry. Every later change is a new trial.
3. **Prospective window start and length.** This commits calendar time and fixes which feed/data qualification covers it. Choosing it before the observer verdict and the stats-gap question are settled risks a void window.

Lesser but sticky: evaluator identity (`v3` plus consumption policy) becomes part of the frozen runner hash; changing it after the freeze is a new trial.

## 3. Too-early bets to cut now

From the 35/83 backlog **[reported]**, park everything that does not move decisions 1–3:

- Multi-role Workbench expansion beyond the restart/duplicate test (Researcher → Designer → reviewer graphs, more personas).
- QuantStats/tearsheet polish, Lightweight Charts migration, terminal UI work.
- Nautilus rc9 environment and same-capture comparison (needs a converter and a sealed capture first; adds no evidence about edge).
- Testnet signer vectors and drills (P6; only after a candidate survives).
- OpenBB, TimesFM, Optuna, Qlib, RD-Agent, challenger loops (need a qualified champion).
- A second candidate strategy (multiplicity before the first is even scored).

## 4. Realistic no-edge and inconclusive outcomes

These are planning estimates from typical BTC behaviour, not measurements of this archive.

- **Trade count.** A 24-hour-high entry / 12-hour-low exit on hourly bars typically triggers a few times a week. A 30-day window gives on the order of 5–15 closed round trips; 60 days roughly double. Overlapping hourly returns inside a trade are not independent samples.
- **Dependence.** With a mean block of about 24 hours, 720 hourly points give roughly 30 effective blocks. That is the real sample size, not 720.
- **Detectability.** BTC daily volatility is typically 2–4%. A long/flat rule's excess over funded buy-and-hold has 30-day volatility on the order of 8–15%. To push a 90% lower bound above zero in 30 days, the true excess would need to be well over 10% a month. Any realistic edge will most likely be **`inconclusive`**, not `estimated` with a positive bound.
- **Costs are not the binding constraint.** At Standard 0 bps fees, BTC spread and small-size slippage are a fraction of a basis point to a few bps per side. With ~10 round trips a month that is tens of bps, which is small against volatility. Funding (hourly, typically small) matters mainly against the funded long benchmark. Latency at 300 ms rarely matters for hourly decisions. The cost sensitivity cases should still include an adverse spread/slippage case and a fractional-tier case (0.5 and 2.8 bps).
- **Predeclare these exact outcomes** (map statistics output to a decision before freezing):
  - `inconclusive` (below `minimumPeriods` or `minimumTrades`): stay flat; the window is spent; no redesign on the same data.
  - `estimated`, lower bound ≤ 0 against flat or funded long under the adverse cost case: **economic rejection / no edge**, stay flat.
  - `estimated`, lower bound > 0 against both under the adverse case, drawdown within bound, trade count met: **candidate survives the screen**, which only earns forward paper, not capital.
  - Report exposure fraction beside every comparison; a long/flat rule beating flat in a rising month is exposure, not skill.

**Implication.** Before freezing, compute the minimum detectable excess for the chosen window from declared assumptions (no data). If it is implausibly large, either extend the prospective window (e.g. 90 days) or accept that the first window can only reject large failures. Say which in the preregistration.

## 5. Qualified data versus structural scores

| Output | What it proves | What it does not |
|---|---|---|
| Archive audit, structural preflight, fixture smoke, parity fixtures, Workbench dashboard | Inputs are well-formed, hashed, aligned, and code paths behave on synthetic cases | Anything economic |
| Screening candles + funding through the evaluator's open-proxy lane | A screen under a labelled proxy fill | Fills, slippage, capacity |
| Evaluator on qualified captures inside a registered window | Modelled execution under declared policies | Venue truth, account fees, account funding |
| Forward paper on a frozen release | Prospective modelled behaviour | Live execution |

Rules worth enforcing in code:

- Every result carries a lane label (`synthetic-fixture`, `screening-proxy`, `execution-evidence`, `prospective`). The registry refuses mixing lanes in one comparison.
- A structural pass never produces a number that looks like a return. Keep smoke reports free of equity curves on non-fixture data.
- "Qualified" requires provenance, continuity at the required cadence, and a declared claim. The audited archive snapshot (0 complete UTC hours **[reported]**) is not qualified execution evidence for an hourly strategy, however clean its hashes.

## 6. Reuse and prospects: common mistakes

- **Nautilus.** rc9 as evaluator (qualifies a different simulator than forward paper); running mainnet (startup integrator approval and referral are account actions); comparing without a capture converter (book history is not available through it). Comparator only, testnet only, after the converter exists.
- **Vibe-Trading.** Hosting its app beside ALGORY creates a second research store. Contracts and artifact handoffs only.
- **LangGraph.** Treating the checkpoint SQLite as truth; graph retries re-running a backtest and admitting a duplicate trial; nodes reaching the registry or holdout without an idempotency key (thread, node, input hash). Its checkpoint must stay discardable.
- **QuantStats.** Default 252-day annualisation on 24/7 hourly data; feeding gross returns. It must only render reconciled net equity.
- **arch.** Picking block length or confidence after seeing results.
- **Fixtures (Hummingbot, Agent Kit).** Treating old payloads as the current API.
- **Prospects.** Reading paper parity, preflight passes, Workbench recovery or observer health as evidence of edge. None of them is.
- **Consumption policy.** Window-long cumulative consumption is conservative and compounds: in a 30-day window, price levels revisited weeks later have their observed size reduced by earlier simulated fills that the real book replaced long ago. This biases toward missed fills, especially for the funded long that re-enters every hour. Decide before freezing whether that bias is intended; report the count of attempts limited by prior consumption either way.

## 7. Observer or data failure versus economic rejection

**[reported]** The sustained run `aac7d65b…` showed 110 stale events in its first 361 minutes, while short runs reached 100%. At that rate (~440/day) the 99% healthy criterion allows under 2 s of unhealthy time per event; a likely outcome is a **feed-acceptance fail driven by the public stats channel**, not by book sequencing.

| Event | Classification | Trial consumed? | What to do |
|---|---|---|---|
| Observer fails (stats gaps, clock, recording) | Infrastructure | No | Diagnose, fix or re-scope the claim, rerun acceptance. Do not change the hypothesis or thresholds. |
| Prospective data gap during a registered window | Data failure | Predeclared: window **void** if coverage < declared minimum | Record a void attempt; register a new window; never extend or patch the old one. |
| Evaluator refuses inputs (stale marks, null grid) | Data failure | Same as above | Fix provenance; do not relax refusal. |
| `inconclusive` | Insufficient evidence | Yes | Stay flat; new data needed for any retry. |
| Lower bound ≤ 0 | Economic rejection | Yes | Retire the hypothesis; any new design is a new trial with new data and counts toward multiplicity. |

The crucial rule: a data or observer failure must never be quietly turned into a rerun on the same window, and an economic rejection must never be reclassified as a data failure.

## 8. First-week checklist

| # | Task | Repo anchor | Stop rule |
|---|---|---|---|
| 1 | Read the completed observer report; record pass/fail and the cause class | `scripts/inspect-lighter-acceptance.ts`, `docs/CONTINUE_ALGORY.md` run ID | If fail: open an infrastructure item; do not start a prospective window |
| 2 | Decide holdout disposition (recommend: development) and record it | `src/research-holdouts.ts`, `docs/BTC_PREREGISTRATION_DRAFT.md` | If anyone wants to "prove non-use", require registry evidence or default to development |
| 3 | Compute minimum detectable excess from declared assumptions; choose window length | `docs/BTC_TRIAL_STATISTICS.md`, `research/btc_trial_statistics.py` plan fields | If 30 days cannot reject anything smaller than ~10%/month, extend or state the limitation |
| 4 | Fill every missing preregistration value, including void-window coverage minimum and outcome mapping (§4) | `docs/BTC_PREREGISTRATION_DRAFT.md` | No value derived from looking at returns |
| 5 | Decide the consumption policy for the frozen runner and add a counter for consumption-limited attempts | `src/btc-execution-evaluator.ts` `POLICIES.consumption` | Policy change after freeze = new trial |
| 6 | Add the negative fixtures below | `tests/btc-execution-evaluator.test.ts`, `tests/btc-statistics-input.test.ts`, `tests/research-holdouts.test.ts`, `tests/research-trials.test.ts` | Any fixture that passes when it should refuse blocks the freeze |
| 7 | Freeze: hash prereg + runner + fee profile + stats worker into the protocol; leave gates open until evidenced | `scripts/research-holdouts.ts`, `src/research-holdouts.ts` | No freeze while `sustained-feed` or `funding-semantics` lacks evidence, unless the prereg explicitly scopes the claim without it |
| 8 | Run only the Workbench restart/duplicate test; freeze other Workbench scope | `research/workbench/test/jobs.test.ts` | Exactly one admitted trial row after kill/resume, or stop Workbench work |

### Negative fixture acceptance examples (each must refuse or classify, never score)

1. Statistics request where the candidate grid has one `null` point mid-window → refused (no imputation).
2. Funded-long grid offset by one hour from candidate → "grids differ in time or cadence".
3. `minimumTrades` = 5 with 4 closed round trips → `inconclusive`, null intervals.
4. Holdout protocol with `sustained-feed` marked satisfied but evidence hash not matching the report bytes → protocol invalid.
5. Second scored attempt on an already opened prospective window → registry refusal.
6. Prereg hash changed after window registration → registry refusal.
7. Evaluator fed a screening-proxy lane result into an execution-evidence comparison → refused (requires lane labels).
8. Fee profile with tier `standard` but costs declaring 2.8 bps → `fee-tier` gate mismatch.
9. Observer report with `samplePassed: false` cited as sustained-feed evidence → gate stays open.
10. Workbench node replayed after crash with the same idempotency key → no second registry row.

## 9. Disagreements and alternatives to bring to Codex

1. **Default the historical holdout to development** rather than trying to prove non-use; the protocol already supports a prospective lane.
2. **Plan for `inconclusive` as the base case** and size the prospective window from a minimum-detectable-effect calculation before freezing. A 30-day window is mostly a large-failure filter.
3. **The stats channel is the likely acceptance blocker.** Decide in advance, as a separate recorded claim, whether an hourly strategy's execution evidence needs fresh `market_stats` at 5 s at all, or only book continuity plus hourly funding. That is a different, preregistered scope, not a relabel of the 24-hour verdict.
4. **Revisit window-long cumulative consumption** for the frozen runner, or at least measure its effect on the funded benchmark, before it becomes part of the trial identity.
5. **Cut the Workbench to one restart/duplicate test** until a scored trial exists; the agentic workflow has no evidence to work on yet.
6. **Lane labels enforced in the registry**, not only in docs.

## 10. Needs local verification

- The completed 24-hour observer report and its inspection result.
- Registry contents for any prior evaluation touching `[2026-10-29, 2026-11-28)`.
- The 35/83 backlog list itself.
- Whether `btc-evaluator-smoke.ts` ever ran on real candles rather than fixtures.
- Actual BTC spread/depth at the intended size from qualified captures.
