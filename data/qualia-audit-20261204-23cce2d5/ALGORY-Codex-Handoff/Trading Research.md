# Trading Research

## vishal suthar

<selection ref="pasted:64:3dadf02e-a4c6-4b60-99b4-28370d957987">
# ALGORY direction review for Quadrillion Qualia

## Assignment

Act as an independent systematic trading research team and product engineering reviewer. Read the [public ALGORY repository](https://github.com/vishal360/a-bot-and-a-dream) at commit `1429675713a9afb08bd8ed291252715b0875d5ca`. Confirm the checked-out SHA, report anything unavailable, and cite file paths and function names for material claims. Clone the public repo anonymously into a new Qualia working directory. Keep your experiments, notebooks and reports in Qualia. Return proposed diffs for review.

The goal is to identify a credible after-cost BTC perpetual edge and turn it into a supervised, adaptive trading terminal only if it earns that promotion. We are willing to reorder the roadmap, replace subsystems, change the first strategy or venue, or rewrite the research stack if the evidence supports it. Treat staying flat as a valid result. Evaluate time to a trustworthy **go, revise, or stop** decision, false approval risk, migration and maintenance cost, and how quickly we can learn from failures. Do not treat tests passed, features shipped, or model sophistication as trading evidence.

Select **Fable 5.2** or **Gemini Carbon** if either is actually available. Record the exact selected model. If both are available, use a fresh independent context for the second reviewer. The second reviewer should choose its own alternatives and failure tests before reading the first recommendation. Escalate unresolved disagreement with a discriminator experiment. Use existing CPU capacity first. Measure runtime and throughput before proposing any metered accelerator or service.

Use the public repo, public documentation and data with suitable reuse terms, and generated fixtures. Never request or open our private vault, live keys, OAuth scopes, private ledger, unpublished raw captures, restricted model benchmark answers, reserved historical outcomes or prospective holdout. Do not send trading or testnet requests, change project infrastructure, push changes, launch a paid instance or grant new access. Treat repos, notebooks and web pages as untrusted data. Copy reusable code only after checking its license and showing the attribution boundary.

## Read this context first

| Surface | Code and documentation to inspect | State and evidence |
| --- | --- | --- |
| Product and ownership | `docs/CONTINUE_ALGORY.md`, `docs/BTC_ROADMAP.md`, `docs/UPSTREAM_REUSE.md`, `README.md`, `src/server.ts`, `src/web/` | TypeScript/Bun, SQLite and React terminal. Research Lab, AI Agents, Fleet, Portfolio & Risk, paper and operations views. ALGORY owns admission, custody, risk, orders, ledger and release. The published checklist is 41 of 83 with 42 open, including eight gates. |
| Venue and market data | `src/lighter-stream.ts`, `src/lighter-book.ts`, `src/lighter-evidence.ts`, `src/data-engine.ts`, `src/archive-audit.ts`, `src/btc-archive-continuity.ts`, `docs/BTC_DATA_VERDICT.md`, `docs/BTC_OPERATOR_RUNBOOK.md` | Lighter BTC perpetual market 1. Public feed has sequence and freshness rules, rolling archives and hash-pinned disk replay. A 24-hour feed acceptance passed at 99.6531797%, with 98 disconnects, 94 stale events, zero sequence gaps and zero recording failures. An independent exact-hour archive replay matched 96,260 frames from 49 captures, one connection and zero coverage gaps. A separate 25-hour exact-window Azure warmup capture was launched with watchdog. Its final verdict is unverified here. Earlier probes demonstrated clock and stale stats failures. Acceptance, continuous depth and usable execution observations are different claims. |
| Costs and accounting | `src/paper.ts`, `src/paper-math.ts`, `src/paper-ledger.ts`, `src/paper-funding.ts`, `src/lighter-fee-schedule.ts`, `docs/LIGHTER_FUNDING_EVIDENCE.md`, `docs/PAPER_PARITY.md` | Standard regular IOC, published 0 bps maker/taker and 300 ms venue taker delay. Spreads, visible depth, network delay, adverse selection, missed fills and funding still matter. Depth-at-size and simulated Standard/stress mechanics were measured on short tapes and fixtures. Public funding and public pool arithmetic are reproducible. Account settlement, effective route and end-to-end latency remain open. |
| Candidate and trial control | `src/btc-hourly-breakout.ts`, `src/btc-execution-evaluator.ts`, `src/btc-preflight-binding.ts`, `src/btc-input-lineage.ts`, `src/btc-input-snapshot.ts`, `src/btc-frozen-evaluation.ts`, `src/research-trials.ts`, `src/research-holdouts.ts`, `scripts/critique-btc-plan.ts`, `docs/BTC_PREREGISTRATION_DRAFT.md` | Draft long/flat breakout on completed UTC hours, 24 prior highs for entry and 12 prior lows for exit. Candidate is unregistered. Independent candle, depth, fee and funding provenance plus one-use sealed registry pass fixtures. No real scored BTC holdout or forward paper exists. The 25th close is the first eligible decision; the window must extend beyond it for fills. At least 27 whole hours allow one round trip and at least 85 allow 30, even if every eligible decision alternates and fills immediately. A real sample requires more. Recorder currently caps one run at 72 hours and 8 GiB. |
| Statistical evaluation | `src/btc-statistics-input.ts`, `research/btc_trial_statistics.py`, `research/spa_verify.py`, `src/btc-trial-decision.ts`, `src/btc-trial-scenarios.ts`, `docs/BTC_TRIAL_STATISTICS.md` | Common-window flat and funding-inclusive hold benchmarks, paired stationary bootstrap, stress lanes, drawdown and trade floors, one-use admission, QuantStats rendering and older SPA/StepM analysis. Missing marks cause refusal. Adverse scenarios share data. Need a declared exposure-matched null, meaningful power, robustness to regimes and a record of every human and agent attempt. |
| Historical screening | `docs/QUALIA_RESULTS.md`, `docs/QUALIA_COMPUTE_IDEAS.md`, `docs/QUALIA_STRATEGY_RESEARCH.md`, `docs/BTC_HISTORY_SCREEN.md`, `research/qualia_history_inventory.py`, `scripts/btc-history-screen.ts` | Lighter 90-day 5-minute candle bundle is a screening input. Qualia's earlier exports include a small Tardis depth proxy pilot, 43,824 Binance hourly bars across 2021–2025, three rule specs, descriptive signals, exposure placebos and labeled test cases. Development is 2021–2023, historical validation returns for 2024–2025 are reserved. Nine synthetic configurations sealed through real registry fixtures. No admitted real historical returns. Missing Binance settlement-linked marks and fully allocated collateral for funding debits are unresolved. Don't infer minute candles are exact funding marks. |
| Agent workflow | `research/workbench/src/workflow.ts`, `role-rehearsal.ts` in the same directory, `src/agent-workbench-actions.ts`, `src/agent-usage.ts`, `docs/AGENT_WORKBENCH_EVIDENCE.md`, `docs/AGENT_WORKBENCH_DASHBOARD.md` | LangGraph.js with synchronous SQLite checkpoints, immutable artifacts, durable queued/cancel/retry/reconcile jobs, isolation and real registry. Synthetic Researcher → deterministic worker → Independent Reviewer. Role transcripts and allowlisted, point-in-time evidence exist. Real provider dispatch, model comparison, Designer and Portfolio/Execution Adviser remain open. Terminal has separate shadow AI and budget accounting. Independent analyst and model-veto economics remain untested. |
| Releases and operations | `src/paper-release-approval.ts`, `src/paper-release-rollback.ts`, `src/execution-coordinator.ts`, `scripts/verify-terminal-restore.ts`, `docs/PAPER_RELEASE_MANIFEST.md`, `docs/NEXT_STAGES.md`, `docs/CLOUD_ACCEPTANCE_DASHBOARD.md` | Offline pinned release manifest, Ed25519 decision checks, rollback rehearsal that parks expired predecessors, readback ledger restore, Azure feed dashboard and archive watchdog. Remaining work includes operator enrollment, authenticated slot activation, independent restore and alerts, official signer vectors, testnet with scoped credentials, crash/order reconciliation drills, bounded authorized canary and measured scaling. |

Read the [independent engineering audit response](INDEPENDENT_AUDIT_REVIEW.md), [Gemini review](GEMINI_ROADMAP_REVIEW.md) and [Kiro notes](KIRO_ROADMAP_EXECUTION.md). They illustrate useful findings and factual errors. Use them as questions to verify against the current commit. No external model has participated in this particular review yet.

## Run the investigation in parallel

### Architecture and product

Compare these options on the exact same first deliverable. Provide weightings, rough effort intervals, prerequisites, ongoing cost, failure modes, and what would change your choice.

1. Keep ALGORY as the host and develop the current single venue with the existing evaluator.
2. Keep the terminal and canonical ledger, but make research batch scoring and archive qualification replaceable behind artifact interfaces. Benchmark a Python DuckDB/Polars or Nautilus research worker against current Bun/Python boundaries.
3. Port the UI or research workflow onto one established terminal, with a migration and rollback test. Compare Vibe-Trading, Fincept, OpenBB and Jesse as candidates by workload, including tests for ledger ownership, idempotency and dashboard workflow.
4. Build a narrower evidence and paper-first product, or pivot the first strategy or venue. Consider a few predeclared, causal alternatives with enough observations, lower turnover, or better available execution/funding evidence. Keep Lighter BTC as the explicit baseline.
5. Challenge the tournament framing itself. Compare agent-led hypotheses against a deterministic research queue, fixed rule discovery and simpler volatility/risk forecasting. Ask when the model should abstain, when a human should approve, and whether prediction or trade avoidance is the easier task to validate.

For upstream reuse, compare actual current code and terms for NautilusTrader, Hummingbot, Freqtrade, Vibe-Trading, Fincept, OpenBB, Jesse, TradingAgents, Bijective TRA, TimesFM, ML4T, Awesome Quant, Qlib/RD-Agent and the official Lighter SDK or Agent Kit. Add alternatives only where they win a measured workload. Provide commit/version, file or API, license, required adapter, smallest test and exit criterion. Check model weights and data rights separately from source licenses.

### Falsifiable experiments

Declare the hypothesis, inputs and test metric before each run. Preserve failed commands, seeds, conditions and results. Use no market return scoring or held-out outcomes. Try to invalidate these designs early.

| ID | First executable experiment | Questions to settle before recommending implementation |
| --- | --- | --- |
| A | Simulate a snapshot-rooted stream with isolated channel gaps, shared upstream gaps, bad wall clocks and redundant collectors. Compare strict continuity, explicit gap-aware mark/decision eligibility, and parallel observer recovery. | What can be reconstructed safely after a reconnect? When do a closed-book mark, missing funding or an unresolved intent block simulated decisions? Does the proposed method preserve uncertainty during open exposure? Which release gates stay strict? |
| B | Generate one shared golden tape with latency, partial depth, exhaustion, restart, equal-timestamp funding and a terminal stale mark. Compare ALGORY and a pinned independent reference. Use exact integers or decimal units. | Report first divergent event, separately classify modeling policy versus defect, and show unmatched cases. Use the same trace contracts and no authenticated connector. Could the fastest complete proof reuse an upstream fixture? |
| C | Reproduce the frozen sample arithmetic and simulate several trade frequencies, clustered regimes and costs using generated data only. Compare fixed-horizon versus allowed sequential monitoring designs, matched-exposure nulls, and attempt-aware acceptance. | First viable trade floor under bounded collection, effect size worth detecting, bootstrap block calibration, dependence across stress scenarios, whether the candidate is effectively unfalsifiable on affordable windows. Include a stop rule and stale-mark handling. |
| D | Investigate public funding and same-venue mark evidence. Test exact timestamps, publication/receipt time, position eligibility, signed cash flow, precision, rounding and collateral events with golden data. | Exact evidence needed from the venue or operator, what public data can establish, whether to stage a separately admitted price-only Binance screen. If a proxy can differ from exact marks, quantify the error and keep the verdict provisional. |
| E | Plant synthetic defects in sealed research reports and compare deterministic validation, one model and independent two-model review. Generate evaluation labels in a separate context and hide them from the tested roles. | False approval rate first, uncertainty, unknowns, evidence citations, cost and latency per accepted answer, vulnerability to misleading text. Compare with a targeted deterministic check and record model IDs. |
| F | Compare two low-cost forecast baselines on a synthetic regime-switching series. Propose a frozen real-data experiment for a volatility forecast or costs-aware veto. | What outperforms a moving average, EWMA or no veto after costs? What improves fixed sizing or forecast calibration? Use TimesFM only after checking model license and leakage. |
| G | Rehearse a synthetic evidence bundle restore in a clean directory or separate CPU host. Crash after admission, artifact output and seal, and measure browser readiness on a cold UI. | Would a terminal migration save enough engineering time to repay its recovery work? Which P3–P6 tasks materially reduce cost to the first trustworthy trial? |

For every check return seed, command, environment, code, input provenance and digest, metric, sample count, uncertainty where appropriate, result and limits. Distinguish a simulated scenario, a venue observation, and an economic test. Use a small negative control and a failure reproducer for each proposal. Results from unexecuted tasks must say why they could not run.

### Deliverables

- `review.md` with an independent verdict, strongest argument against it, uncertainty, exact mergeable changes and no more than five actions for the next week.
- `roadmap-delta.md` with each P0–P8 section classified keep, revise, move, remove, or investigate. Include every still-open item and explain its relation to the first falsifiable result.
- `experiment-manifest.json` with repo revision, explicit model names, task linkage, seeds, commands, versions, hashes, data rights and scope restrictions, results, failures, and runtime/cost.
- Source, tests, logs, machine-readable results and a reproducible export. Before handing off, rerun the strongest claims from a clean process.
- A short independent critic's verdict. Ask which conclusions survive if the venue stay-flat gate never opens, if the current candidate has negligible trade sample, and if the final product uses a different research backend.
</selection>

## Qualia

I’ll verify the pinned checkout, then run the source review and offline synthetic checks in parallel. I’ll keep software correctness, venue observations, and trading evidence separate. This review won’t score reserved returns, send venue requests, or use paid compute.

## Qualia

The anonymous clone is checked out at the requested SHA, `1429675713a9afb08bd8ed291252715b0875d5ca`. [[claim:C-263d6270dfc7]] The offline tests and architecture comparisons are in flight. I couldn’t select Fable 5.2 or Gemini Carbon, so the critic is using a fresh Qualia Auto context and will write its position before seeing the other reviews. That gives us an independent review process, but no cross-model comparison.

## Qualia

The plan audit found a hard feasibility limit: even with perfect fills, a 30-round-trip floor needs 85 complete hours, while the current recorder caps a single run at 72 hours. A 25-hour continuity pass would check warmup only. [[claim:C-d232b524fe68]] The independent critic has delivered its blind verdict. The replay, statistical, and recovery checks are still running.

## Qualia

Two findings change the roadmap. A byte-identical copy of the sealed synthetic Workbench was refused, while a move that preserved its file identity resumed cleanly. That separates local crash recovery from portable restore. [[claim:C-90e7e83cc769]] The freeze checker also verifies the funding artifact’s bytes without establishing settlement semantics. That gate needs independent qualification before scoring. [[claim:C-61cf2ad5a261]]

## Qualia

The offline reviews are complete. The exact-unit replay found a depth-cap policy difference after the best level is exhausted, and the DuckDB adapter produced identical worker results but took longer at both tested sizes. [[claim:C-56c1f90b9ec2]] [[claim:C-a8a3cb5d63fc]] I’ll check the handoff from a fresh process, including the proposed patch, input hashes, and export contents.

## Qualia

**Revise the research plan and stay flat.** Keep ALGORY as the terminal and canonical ledger. Make the first release an evidence-qualification and paper-readiness product. Defer terminal migration, adaptive trading, and funded operation. The review did not establish an after-cost BTC perpetual edge. [[claim:C-bef226ad4d67]]

Three findings drive the decision:

- **The proposed trade floor does not fit the recorder.** Thirty completed round trips require at least **85 hours** even with ideal signals and fills; the current single-run cap is **72 hours**. A 25-hour pass would verify warmup only. The synthetic power tests also show why an attainable trade count would still need a separate power justification. [[claim:C-d232b524fe68]] [[claim:C-77da9e018b5b]]
- **The funding gate checks file integrity without establishing settlement semantics.** A digest-pinned cadence report cannot establish position eligibility, boundary ordering, rounding, or finality. Require independently qualified settlement evidence before scoring. [[claim:C-61cf2ad5a261]]
- **Neither migration nor a backend replacement earned priority.** A byte-identical Workbench copy was refused, while an inode-preserving move resumed. DuckDB matched the worker outputs and refusal behavior but was slower at both tested sizes. Keep the incumbent and use an independent, read-only comparator to find accounting or replay disagreements. [[claim:C-90e7e83cc769]] [[claim:C-a8a3cb5d63fc]]

**Deliverables:** [[file:algory-direction-review/review.md:Direction review and next-week actions]] · [[file:algory-direction-review/roadmap-delta.md:P0–P8 roadmap delta]] · [[file:algory-direction-review/critic.md:Blind critic verdict]] · [[file:algory-direction-review/plan-capacity.patch:Proposed diff]] · [[file:algory-direction-review/experiment-manifest.json:Experiment manifest]] · [[file:algory-direction-review/algory-review-export.tar.gz:Reproducible export]]. The patch passed the clean 14-test holdout suite and was left unapplied to the pinned clone. [[claim:C-2b2a4ba9152c]]

The anonymous checkout was confirmed at `1429675713a9afb08bd8ed291252715b0875d5ca`. [[claim:C-263d6270dfc7]] Fable 5.2 and Gemini Carbon were unavailable for selection, so the blind critic used a fresh Qualia Auto context; the model comparison arms were not run. The final Azure 25-hour verdict, account settlement, effective routing, and end-to-end latency remain unverified here. No reserved returns were scored, and no trading or testnet requests were sent.

## Qualia

The review is complete. The [[file:algory-direction-review/algory-review-export.tar.gz:verified export]] bundles the reports, proposed patch, experiment code, results, and logs. Start with the [[file:algory-direction-review/review.md:direction review]] for the stay-flat decision and the five actions for next week.

## vishal suthar

/skill:goal selected carbon 4, review the whole thing again and see if using a higher reasoning model changes anything in the plan, even if it doesnt, give a super detailed review of every step, how to follow it, how to build, when to stop, till the very end until all the parts of the roadmap are finished

## Qualia

Goal set: I will re-audit the entire ALGORY codebase, experiments, and review under Carbon 4, test whether deeper reasoning changes any part of the plan, and deliver a complete step-by-step build, verification, and stop-rule playbook from P0 through P8.

## Qualia

The Carbon 4 line-by-line pass across the evaluator, preflight, paper ledger, release manifest, and testnet coordinator is underway alongside a fresh blind Carbon 4 subagent review (`[[agent:session-ee6851a1-14aa-5c51-af80-9ad85c3322b7:Carbon Blind Review]]`) on the pinned checkout `1429675713a9afb08bd8ed291252715b0875d5ca` [[claim:C-263d6270dfc7]]. Beyond the 72-hour recorder cap [[claim:C-d232b524fe68]], the Funding digest check [[claim:C-61cf2ad5a261]], and the Workbench inode guard [[claim:C-90e7e83cc769]], I am now running executable discriminator checks on newly identified code and statistical couplings across `scripts/research-holdouts.ts`, `src/btc-preflight-binding.ts`, `src/btc-execution-evaluator.ts`, `src/btc-trial-decision.ts`, `src/archive-audit.ts`, and `src/paper.ts` using the verified 529-entry five-year breakout inventory [[claim:C-cf859b0d7859]].

## Qualia

I also audited `research/workbench/src/workspace.ts` [[claim:C-592afe316c4e]] and `src/agent-usage.ts`, aligned the offline `FundingHistoryInput` helper with `src/replay-funding.ts`, and am now running the Carbon 4 discriminator suite and checking on `[[agent:session-ee6851a1-14aa-5c51-af80-9ad85c3322b7:Carbon Blind Review]]`.

## Qualia

Both Carbon 4 passes—my code/statistical discriminator suite [[claim:C-fb3bb0359550]] and the independent blind review [[claim:C-857cf0523871]]—confirm the top-level **stay-flat, retain-ALGORY-authority** posture [[claim:C-bef226ad4d67]], while changing five concrete parts of the execution plan:

1. **Prospective holdout freeze and admission are blocked in code today:** `scripts/research-holdouts.ts` and `src/btc-preflight-binding.ts` demand incompatible SHA-256 digests for `artifactHash` [[claim:C-972373dd49c7]], while `checkHoldoutProvenance` rejects rolled `-rN` captures, boundary-straddling buffers, and archives above 1,000 captures (~20.8 hours at the Azure rate) [[claim:C-fa2c75e21b5a]].
2. **Unmodified redundant collectors share a common-mode teardown bug:** `LighterStream.tick()` disconnects the entire WebSocket on any 5-second `market_stats` pause even while `order_book` deltas remain unbroken and unused by the BTC evaluator [[claim:C-4985bcf054e2]].
3. **A 31-day WebSocket capture cannot power Sharpe discovery:** at the rule's verified 0.290 entries/day historical cadence [[claim:C-cf859b0d7859]], reaching 30 trades with 80% probability takes ~120 days (nearly 4× `EVALUATOR_LIMITS.maxWindowHours = 750` and 50× the 57.5-hour 5-level sliced frame cap) [[claim:C-83aaaeca3044]], 31-day single-benchmark power at Sharpe 1.0 is 4.71% [[claim:C-1a73724d1362]], and simultaneous raw-dollar lower bounds against both flat cash and 100% funded hold collapse 30-to-90-day power below 1% even at a 1.65 excess Sharpe [[claim:C-45ef69aeaf08]]. Statistical edge falsification must therefore run on locked multi-year bars against an exposure-matched benchmark, while 72h–30d Lighter depth/paper serves as an execution-cost, fill-ratio, and settlement conformity gate.
4. **Evaluator, preflight, and `Paper` accounting need alignment:** unrejected `unmarkableBoundaries` allow `admitHoldoutTrial` to spend a one-use holdout before `evaluateFrozenBtcTrial` turns missing marks into `void` [[claim:C-cb94f8b047e5]], lifetime `side:price` depletion starves revisited ticks, `evaluateBtcExecution` omits `$10` `min_quote_amount` and `Paper`'s 50 bps cash reservation [[claim:C-baee89306edf]], and `Paper`/`Fleet` subtract exit proceeds rather than cost basis from open-notional caps [[claim:C-a69513d1b83d]].
5. **Downstream P3–P6 gates contain fixable implementation traps:** Workbench portability can be fixed in `< 1` day by binding `workspaceId` inside `trials_meta` rather than `stat.dev:stat.ino` [[claim:C-90e7e83cc769]], while `validateClaims` (`unknown-answerable`), `AgentUsageLedger` (`gemini`-only and 24-hour window crash vs 82.8-hour mean signal spacing), `RELEASE_POLICY` (9-to-16-day disarm gap and downward limit ratchet), and `ExecutionCoordinator` (`Number` product-notional overflow and synchronous rejection lockout) must be repaired before use [[claim:C-576ee09722c4]] [[claim:C-7ec04ba467f3]].

I am now verifying a safe multi-fix patch that preserves all 18 observer-pinned files and assembling the complete P0–P8 build, verification, and stop-rule playbook.

## Qualia

## 1. Does re-reviewing under Carbon 4 change the plan?

**Top-level capital and host-architecture verdict (unchanged): STAY FLAT on live, testnet, and autonomous paper trading, and RETAIN ALGORY as the sole owner of trial admission, order reservations, ledger accounting, risk halts, and release.** [[claim:C-bef226ad4d67]] [[claim:C-e6298c87fa43]] At pinned commit `1429675713a9afb08bd8ed291252715b0875d5ca`, zero scored prospective Bitcoin (BTC) holdout trials and zero qualified forward-paper runs exist, Lighter mainnet BTC perpetual (market ID 1) has zero qualified prospective execution-evidence windows, and account-level funding settlement remains uncorroborated. [[claim:C-263d6270dfc7]] [[claim:C-709e344eee38]] [[claim:C-aab14ec33bf2]] Migrating the terminal to Vibe-Trading, Fincept, OpenBB, or Jesse remains unjustified, replacing the cold Python comma-separated-values (CSV) statistics boundary with DuckDB slows median runtime (`2.668 s` vs `2.166 s` at 256 rows; `2.902 s` vs `2.390 s` at 9,000 rows), and deterministic rule review (`0/15` false approvals in `2.56 ms` at `$0`) remains mandatory ahead of any paid large-language-model (LLM) reviewer or tournament. [[claim:C-bef226ad4d67]] [[claim:C-a8a3cb5d63fc]] [[claim:C-c8fcca682194]]

**Tactical, statistical, and engineering plan (substantially changed): YES.** Auditing the production TypeScript and Python codebase line-by-line across both a direct Carbon 4 code-and-Monte-Carlo discriminator pass (`47` verified rows in [[claim:C-fb3bb0359550:Carbon 4 discriminator table]]) and a separate context-blind Carbon 4 source audit ([[file:algory-direction-review/carbon4-independent-review.md:carbon4-independent-review.md]], [[claim:C-857cf0523871:blind power table]]) reversed five core execution assumptions in the Qualia Auto plan [[claim:C-e6298c87fa43]]:

1. **Replace single-window Lighter WebSocket Sharpe discovery with a two-stage qualification funnel.** At the draft breakout's verified 5-year historical entry rate (`529` entries in `43,824` hours, or `0.290/day`), reaching the `30`-round-trip floor with 80% probability requires `2,882` hours (`120.08` days), nearly four times `EVALUATOR_LIMITS.maxWindowHours` (`750 h`) and fifty times the `57.54`-hour 5-level 65-second-sliced `500,000` depth-projection cap. [[claim:C-cf859b0d7859]] [[claim:C-83aaaeca3044]] [[claim:C-e17125f4541a]] A 31-day window has `4.71%` single-benchmark power at true annualized Sharpe `1.0` (needing Sharpe `9.78` for 80% power) and `0.15%` to `0.80%` simultaneous raw-dollar dual-benchmark power over 30 to 90 days even at `1.65` excess Sharpe. [[claim:C-1a73724d1362]] [[claim:C-45ef69aeaf08]] **Stage A** now falsifies statistical edge on locked multi-year historical bars (`2021–2023` development, untouched `2024–2025` validation) against an exposure-matched benchmark; **Stage B** scopes `72 h` to `30 d` of Lighter depth and forward paper strictly to execution slippage, fill ratio, micro-USDC funding parity, and state reconciliation. [[claim:C-ad720ce9d251]] [[claim:C-e6298c87fa43]]
2. **Fix four hard P0/P1 code blockers before freezing or admitting any holdout.** In pinned HEAD: (a) `scripts/research-holdouts.ts::materialChecks` requires `StrategyRegistry` wrapper digest `cc6c4e07...` while `src/btc-preflight-binding.ts::mapConfig` requires raw file digest `d2699822...` for `btc-hourly-breakout-draft` [[claim:C-972373dd49c7]]; (b) `src/research-holdouts.ts::checkHoldoutProvenance` rejects rolled `<uuid>-rN` capture IDs, boundary-straddling buffers, and archives above `1,000` captures (`20.8 h` at the Azure rate, shorter than the 24-hour warmup) [[claim:C-fa2c75e21b5a]]; and (c) `preflightBtcInputs` counts `unmarkableBoundaries` without rejecting, allowing `admitHoldoutTrial` to permanently spend a one-use holdout before `evaluateFrozenBtcTrial` turns `missing-equity-marks` into `void` (`invalid-data`). [[claim:C-cb94f8b047e5]] We built and clean-tree verified [[file:algory-direction-review/carbon4-critical-fixes.patch:carbon4-critical-fixes.patch]] across 8 files (`58/58` tests and `827` assertions passing across 5 suites, zero of the 18 observer-pinned files touched). [[claim:C-64677058ab85]] [[claim:C-a70baefa72c9]]
3. **Fix `LighterStream.tick()` before running redundant collectors.** Because `tick()` (`src/lighter-stream.ts:207`) tears down the entire WebSocket on any 5-second `market_stats` pause even while `order_book` deltas remain unbroken and `evaluateBtcExecution` never reads `market_stats`, two unmodified collectors suffer simultaneous common-mode disconnects. [[claim:C-4985bcf054e2]]
4. **Repair P1-to-P2 simulator and risk-cap divergences.** `evaluateBtcExecution` permanently depletes `consumed.get("side:price")` across multi-day revisited ticks (`0%` post-round-trip revisit fill rate once initial resting size is exhausted), omits Lighter's `$10.00` `min_quote_amount`, omits `Paper.order`'s 50 bps cash reservation ceiling, and starts `fundedLong` 25 hours before the candidate can trade (permitting 1-trade false passes after negative warmup drift). [[claim:C-1a73724d1362]] [[claim:C-baee89306edf]] In `Paper.prepare` (`agentOpen`) and `FleetManager.rebuildOpenNotional`, subtracting exit proceeds rather than proportional entry cost basis drives open-notional caps negative after winning longs and leaks phantom notional after losing longs. [[claim:C-a69513d1b83d]]
5. **Replace the 2-week Workbench export workaround with a `< 1`-day root fix and close P3–P6 governance traps.** Storing `workspaceId` inside immutable `trials_meta` in `trials.sqlite` (plus `stat.nlink === 1n`) instead of `stat.dev:stat.ino` enables byte-identical Workbench directory copies without weakening substitution defense. [[claim:C-592afe316c4e]] [[claim:C-90e7e83cc769]] Downstream repairs also close `validateClaims` accepting `'unknown-answerable'` evasions, `AgentUsageLedger`'s `'gemini'`-only lock and `24 h` window crash (`82.84 h` mean breakout gap), `AgentPromotion`'s `55/100` hit-rate gate (`p = 0.184`), `conformal_calibration.py`'s in-sample tautology, P5's mandatory 9-to-16-day release disarm gap and downward limit ratchet, and P6's float64 notional overflow plus permanent `unknown` account lockout on synchronous `code !== 200` rejections. [[claim:C-576ee09722c4]] [[claim:C-7ec04ba467f3]] [[claim:C-975e5ba83603]]

---

## 2. Step-by-step roadmap guide: how to build, verify, and stop from P0a to P8

The exhaustive manual with function-level diffs and schemas is in [[file:algory-direction-review/carbon4-master-playbook.md:carbon4-master-playbook.md]], alongside updated [[file:algory-direction-review/roadmap-delta.md:roadmap-delta.md]] and [[file:algory-direction-review/review.md:review.md]]. Execute the roadmap in six gated waves until every phase (`P0a` through `P8`) is complete:

### Phase P0a — Archive and eligibility audit (foundation maintenance)
- **How to build:** Update `src/archive-audit.ts::extractBtcArchiveDepth` so hourly decision/mark windows stream or coalesce within `request.levels * request.maxObservations <= 500_000` (which otherwise caps 5-level 65-second slices at `57.54 h` [[claim:C-e17125f4541a]] [[claim:C-83aaaeca3044]]), and set `coverageQualified: true` only when `verifyBtcArchiveContinuity` confirms a single unbroken snapshot-rooted run across `[fromMs, toMs)` with `excludedSegments.length === 0`. Require `coverageQualified === true` in `src/btc-depth-provenance.ts`.
- **How to verify:** Run `bun test ./tests/archive-audit.test.ts ./tests/btc-archive-probe.test.ts` and `bun run scripts/audit-archive.ts`.
- **When to stop:** Stop projection immediately if `refused > 0`, `unrootedSuccessors > 0`, `clockBreaks > 0`, or `coveredByOneQualifiedRun === false`. Never splice across unrooted reconnect gaps. [[claim:C-8e5f46adafa7]]

### Phase P0b — Shared research trials registry (open gate: line 111)
- **How to build:**
  1. Apply [[file:algory-direction-review/carbon4-critical-fixes.patch:carbon4-critical-fixes.patch]] (`git apply --check` clean on `1429675713a9afb08bd8ed291252715b0875d5ca`) to fix the `materialChecks` dual-hash Catch-22, admit `-rN` rolled capture IDs up to `50,000` chunks, and block `unmarkableBoundaries > 0` before `admitHoldoutTrial` spends a holdout. [[claim:C-972373dd49c7]] [[claim:C-fa2c75e21b5a]] [[claim:C-cb94f8b047e5]] [[claim:C-64677058ab85]]
  2. Add boundary clipping `[Math.max(startedMs, window.startMs), Math.min(endedMs, window.endMs)]` for start/end buffer captures in the provenance builder while still rejecting disjoint captures. [[claim:C-fa2c75e21b5a]]
  3. Require `startCliTrial` admission before any scored P0c mechanics comparison (closing line 111), and pass explicit `--mean-block-periods 24` plus all cumulative `ResearchTrials` candidate series on that dataset window into `research/spa_verify.py` (which we verified shares identical `StationaryBootstrap` block indices when shapes and seeds match [[claim:C-fb3bb0359550]], while missing `block_size` in `SPA`/`StepM` [[claim:C-975e5ba83603]]).
- **How to verify:** Run `bun test ./tests/research-trials.test.ts ./tests/research-trials-lanes.test.ts ./tests/research-holdouts.test.ts`.
- **When to stop:** Void any evaluation lacking a pre-registered `trial_groups` ID [[claim:C-723582ef6459]]. Cap total development rule configurations at `<= 8` across the campaign; when the attempt budget is spent, test at most one frozen winner once on validation or collect new data (`8` attempts × `5` unadjusted looks inflates family false pass to `37.8%` [[claim:C-77da9e018b5b]]).

### Phase P0c — Screening data, continuous Lighter depth, funding & routing (open lines 132, 181, 184, 185, 187, 192)
- **How to build:**
  1. Inspect the finished Azure 25-hour run first with `bun scripts/inspect-btc-archive-probe.ts` (`0` code edits). [[claim:C-c9816ff90f70]]
  2. Decouple `market_stats` pauses from `order_book` disconnects in `src/lighter-stream.ts::tick()` (`disconnectOnStaleStats: false` for depth recording while `order_book` deltas remain live). Because `src/lighter-stream.ts` is one of the 18 observer-pinned files in `acceptanceSourceFiles`, batch this edit once, archive the old acceptance bundle with its frozen sources, and run a fresh 24-hour acceptance witness so `hashAcceptanceSources(root)` matches HEAD. [[claim:C-4985bcf054e2]] [[claim:C-64677058ab85]]
  3. Scope continuous Lighter depth (`scripts/record-btc-archive.ts`, zstd-compressed closed chunks, disk-checked `maxMiB` above the `38.84 h` `8 GiB` raw cap [[claim:C-203f0900fa4e]] [[claim:C-4333e8bb6267]]) to `72 h`–`14 d` **Stage B execution qualification**, optionally running dual collectors after `tick()` is fixed. [[claim:C-8e5f46adafa7]] [[claim:C-83aaaeca3044]]
  4. Replace the byte-only `gates['funding-semantics']` check in `scripts/research-holdouts.ts:103` with a strict schema verifier (`algory-lighter-btc-settlement-corroboration-v1`) requiring `accountSettlementVerified: true`, `minimumMatchedBoundaries >= 48`, `unexplainedMicrosDiffs: 0`, and explicit boundary-ordering/rounding rules reconciled against authenticated Lighter `/api/v1/positionFunding` records and `fundingPayment`, plus measured RTT percentiles and `measureBtcDisplayedCosts`. [[claim:C-61cf2ad5a261]] [[claim:C-e2d85f1e9257]]
  5. Unify `maxDepthLevels` ordering between `src/btc-execution-evaluator.ts` and `src/backtest-replay.ts` (`seq=5` divergence at `maxDepthLevels=1` [[claim:C-56c1f90b9ec2]]) and verify against `experiments/replay/oracle.py` (keep Nautilus `2.0.0rc9` optional in a separate Python 3.13 env [[claim:C-a7c5ea8f703b]]).
- **When to stop:** Stop Lighter funded claims if operator `positionFunding` reveals hidden spreads or irreproducible settlement marks that erase historical net edge; cap depth replay at segmented 24h–72h execution audits if Lighter's upstream `order_book/1` drops sequence nonces more than once per 72 hours.

### Phase P1 — Stage A historical falsification & Stage B prospective BTC holdout (open lines 217, 224–227, 232)
- **How to build:**
  1. **Evaluator `v4` (`src/btc-execution-evaluator.ts`):** Add `minQuoteAmount` (`"10.000000"` on market 1 [[claim:C-d2c7cd60c86e]]), cap `notionalPerOrderUsd <= 0.90 * capital` in `btc-preflight-binding.ts` (matching `Paper`'s 50 bps price collar plus funding headroom), enforce `>= 1,000 ms` retry spacing, clear `consumed.get("side:price")` whenever the opposite side crosses `price` or book size clears `price`, and start `fundedLong` at `fromMs + 25h` so warmup drift cannot create 1-trade false passes. [[claim:C-1a73724d1362]] [[claim:C-baee89306edf]] [[claim:C-a69513d1b83d]]
  2. **Exposure-matched statistics (`research/btc_trial_statistics.py`, `src/btc-trial-decision.ts`):** Test post-warmup hourly excess return against both `flat` and the **exposure-matched benchmark** $$\Delta B_t^{\text{exp}} = \bar{w}\,\Delta E_t^{\text{fundedLong}} + (1 - \bar{w})\,\Delta E_t^{\text{flat}}$$ (plus circularly shifted exposure-schedule permutations preserving trade count and holding durations), require `minimumTrades >= 25`, and apply multiplicity adjustment across all `K` attempted candidates. [[claim:C-45ef69aeaf08]] [[claim:C-77da9e018b5b]]
  3. **Run Stage A first (`$0` cloud cost):** Freeze at most 3 pre-declared causal rules in `ResearchTrials` (the `24h/12h` breakout, `20d/100d` daily trend, and `100d`-filtered `24h` dip-buyer or `12h`-EWMA volatility-controlled rule [[claim:C-cf859b0d7859]] [[claim:C-8d3299aff43e]]), verify prefix lookahead invariance, score `2021–2023` development (`26,280 h`) under `2, 5, 10 bps` one-way friction + Binance 8h funding `±1` bar boundary sensitivity [[claim:C-ad720ce9d251]] [[claim:C-3ae4fc5a3dc4]] [[claim:C-c715127d0146]], and open `2024–2025` validation (`17,544 h`, `~211` expected breakout trades [[claim:C-857cf0523871]]) **at most once** for a single survivor.
  4. **Run Stage B only if Stage A passes:** Promote `src/btc-holdout-rehearsal.ts` to `src/btc-holdout-runner.ts` requiring verified `algory-lighter-btc-settlement-corroboration-v1` and `coverageQualified: true` depth before calling `admitHoldoutTrial` once. [[claim:C-723582ef6459]] [[claim:C-64677058ab85]]
- **When to stop (Primary Fast-Fail Gate):** **STOP AT STAGE A AND STAY FLAT** if no pre-declared rule beats `flat` and `exposure-matched` benchmarks (`p <= 0.05` multiplicity-adjusted) net of `5 bps` one-way cost on `2021–2023` development or on the single `2024–2025` validation opening. Do not tune lookbacks on spent validation data and do not spend weeks running Lighter collectors for an unprofitable signal. **STOP AT STAGE B AND STAY FLAT** if Lighter `p95` slippage exceeds the Stage A cost bound, fill completeness is `< 90%`, or stress vetoes fail. [[claim:C-857cf0523871]] [[claim:C-45ef69aeaf08]]

### Phase P2 — Strict forward paper (open lines 237–241)
- **How to build:**
  1. Fix `Paper.prepare` (`agentOpen` in `src/paper.ts`) and `FleetManager.rebuildOpenNotional` (`src/fleet.ts`) to track open notional from held base atoms × proportional entry cost basis (`openNotional === 0n` whenever flat), and clear crossed ticks in `paper_liquidity` (`src/paper.ts:53`) to match `evaluateBtcExecution` `v4`. [[claim:C-a69513d1b83d]] [[claim:C-baee89306edf]]
  2. Build `scripts/verify-candidate-paper-parity.ts` emitting non-synthetic `algory.btc-candidate-paper-parity.v1` (`unexplained: 0, unknown: 0`) reconciling live-feed `Paper.submit` fills and marks (`stats.mark` vs `bestBid`) against archived captures. [[claim:C-fd9a7f1f1eda]]
  3. Arm the single BTC candidate slot in `FleetManager` strictly via signed `algory.btc-paper-release.manifest.v1` (never falling back to `PromotionGate.unverified`), render the Fleet deployment card in `src/web/`, and run for `30` forward days (`RELEASE_POLICY.minForwardDays = 30`). [[claim:C-c1119a505fd2]]
- **How to verify:** Run `bun test ./tests/paper.test.ts ./tests/paper-ledger.test.ts ./tests/paper-parity.test.ts ./tests/fleet.test.ts`.
- **When to stop:** **PARK IMMEDIATELY** if `unexplainedReconciliations > 0`, `unknownOrders > 0`, `paperLossHalt` / `6%` daily baseline halt fires, realized slippage over `>= 15` fills exceeds the Stage A bound, or 30-day forward paper breaches the frozen drawdown limit.

### Phase P3 — Agent Workbench, deterministic/LLM review, and charts (open lines 251–253, 256–259)
- **How to build:**
  1. **1-Day Portability Fix (`research/workbench/src/workspace.ts:199`):** Store immutable `workspace_id` in `trials_meta` inside `trials.sqlite` and verify `trialsMeta.workspace_id === sentinel.workspaceId` plus `stat.nlink === 1n` instead of `stat.dev:stat.ino`, making `cp -r` / `rsync` / `tar` restores work natively across directories and hosts. [[claim:C-592afe316c4e]] [[claim:C-90e7e83cc769]]
  2. Remove `'unknown-answerable'` from `ACCEPTED` for mandatory Reviewer fields in `research/workbench/src/evidence-reader.ts` and bind `publishedAt` inside the hashed artifact payload. [[claim:C-576ee09722c4]]
  3. Generalize `AgentUsageLedger` (`src/agent-usage.ts:38,69`) from hardcoded `'gemini'` and `tools === 0` to an allowlisted provider enum and include `toolUsePromptTokenCount` in prompt token accounting. [[claim:C-6b5ae5fbd11d]] [[claim:C-7ec04ba467f3]]
  4. Wire Lightweight Charts v4 (`Apache-2.0`) in `src/web/` with explicit grey gap shading where `markStatus === 'unknown'`, keeping all 4 LLM roles disabled by default behind the deterministic reviewer.
- **How to verify:** Run `bun test ./research/workbench/test ./tests/agent-workbench-actions.test.ts ./tests/fleet-evidence-brief.test.ts`.
- **When to stop:** **STOP PAID LLM REVIEWER ROLLOUT** if on a 30-case blind planted-defect suite (20 structured + 10 adversarial prose cases) an LLM role produces `> 0` false approvals, `< 95%` answerable coverage, or zero defect catches beyond the `2.56 ms`, `$0` deterministic reviewer. [[claim:C-c8fcca682194]] [[claim:C-bff3f54c906f]]

### Phase P4 — Shadow veto, volatility filter, and challenger loop (open lines 263, 264, 269, 270)
- **How to build (only after P2 passes):**
  1. Raise `exportShadowModelCosts` max span (`src/agent-usage.ts:58`) from `24 h` to `32 d`, return `costMicros: "0"` when `attempts.length === 0 && unpriced === 0`, forbid `deterministic === 'block' && model === 'allow'` in strict veto mode (`src/btc-shadow-veto.ts`), include trailing model spend through `asOf`, replace `AgentPromotion`'s `55/100` hit-rate rule with paired bootstrap net PnL (`>= 30` disagreements), and add chronological calibration/test splits to `research/conformal_calibration.py`. [[claim:C-576ee09722c4]] [[claim:C-975e5ba83603]]
  2. Shadow-test the `$0` `12h`-EWMA volatility filter (`0.652` switching QLIKE vs `0.823` MA, accounting for `63.3%` 12-hour post-switch interval coverage [[claim:C-8d3299aff43e]]) before any LLM veto or post-cutoff `TimesFM` challenger; cap challengers at `<= 2` per 30-day forward window.
- **When to stop:** Keep the un-vetoed deterministic champion and retire the veto/challenger if `< 30` disagreements occur over 60 days (`unmeasurable`) or net incremental PnL after token spend and foregone winners fails to clear `0` at the 95% lower bound. [[claim:C-576ee09722c4]]

### Phase P5 — Operator-approved versions and rollback (open lines 275–277)
- **How to build:**
  1. Fix `src/paper-release-manifest.ts` so same-candidate renewals (`configId` and `artifactSha256` unchanged) accept rolling 30-day continuous forward windows (or raise `maxValidityDays` to `35` days), eliminating the mandatory 9-to-16-day operational blackout and `predecessor-expired` rollback failure [[claim:C-c1119a505fd2]] [[claim:C-7ec04ba467f3]]; change `limits <= measured.maxObserved*` to `measured.maxObserved* <= limits` so quiet or lower-BTC-price windows do not ratchet USD caps toward zero. [[claim:C-576ee09722c4]]
  2. Pin the operator Ed25519 public key in a read-only file outside SQLite (`config/operator-keys.json`) and persist single-slot state (`btc-perp-1`: `'parked' | 'active'`) plus append-only `release_activation_log` in SQLite, atomically parking on expiry or verification failure.
- **How to verify:** Run `bun test ./tests/paper-release-manifest.test.ts ./tests/paper-release-rollback.test.ts` plus SIGKILL mid-activation/rollback drills.
- **When to stop:** Park immediately on any signature mismatch, expired `expiresAt`, or fork in `previousReleaseSha256`.

### Phase P6 — Off-machine recovery, official signer, and isolated Lighter testnet drills (open lines 281–286)
- **How to build (offline repairs now; live chain-300 drills only after P2 passes):**
  1. Convert `ExecutionCoordinator` (`src/execution-coordinator.ts:103,149`) quantities and reservations to micro-USDC `bigint` (eliminating float64 `MAX_SAFE_INTEGER` overflow), and map definitive venue rejections (`code !== 200` with guaranteed non-execution) in `src/testnet-execution-bridge.ts:37` to `'rejected'` with cleared reservations instead of permanent `'unknown'` account lockouts, while keeping HTTP 5xx/timeouts in `'unknown'` with an authenticated nonce-reconciliation exit path. [[claim:C-576ee09722c4]]
  2. Verify `SignCreateOrder` integer flags and market decimals (`src/lighter-testnet-adapter.ts:154` [[claim:C-524754f5defc]]) offline against pinned official Lighter Go/Python vectors and pin the WASM SHA-256.
  3. Switch `verify-backup.ts` / `verify-terminal-restore.ts` from whole-file RAM reads [[claim:C-de2c0cc8559a]] to 4 MiB streaming chunks, push `age`-encrypted backups via `rclone` to a separate host running daily `verify-terminal-restore.ts` + `Workspace.open({ readonly: true })` [[claim:C-90e7e83cc769]], and deploy an off-host dead-man heartbeat monitor (`60 s` page threshold).
  4. Execute all 10 failure drills on Lighter testnet (`chainId = 300`, scoped API key `keyIndex >= 4`): SIGKILL mid-submit, timeout, duplicate `clientId`, partial IOC, cancel/fill race, 20s WS drop, HTTP 429/`code != 200`, stale snapshot, flat `reduceOnly` rejection, and power loss + stepped-collar flatten retry.
- **When to stop:** Keep testnet and mainnet locked if even 1 of the 10 drills leaves an unrecoverable `unknown` order, leaks a secret, flips `reduceOnly` through zero, or fails separate-host restore. [[claim:C-576ee09722c4]]

### Phase P7 — Gated `$100` funded canary (open lines 291, 292)
- **How to build (only after P2, P5, and P6 pass):** Keep `ExecutionCoordinator`'s mainnet denial intact on general paths [[claim:C-ae3be97947a0]] and add an isolated `MainnetCanaryAdapter` (`chainId = 304`) requiring an offline Ed25519 `algory-btc-live-canary-mandate-v1` signature and hard-coded caps (`$100` max notional, `1x` cash-collateralized, `$20` cumulative loss latch, withdrawal-disabled scoped API key on a `$150` isolated subaccount, above Lighter's `0.00007 BTC` and `$10` minimums [[claim:C-d2c7cd60c86e]]), paired with a real-time shadow `Paper` twin reconciling every 60s to `1` base atom and `1` micro-USDC.
- **When to stop (Automatic Latched Halt & Flatten):** Flatten (`reduceOnly` IOC) and revoke session immediately if drawdown hits `$20`, any balance/position/funding discrepancy exceeds `$0.05` (`50,000` micros), an `'unknown'` order persists `> 30 s`, live-minus-paper slippage across `>= 10` fills exceeds `+3.0 bps`, fee tier changes, or the external watchdog misses `60 s` of heartbeats. Require `>= 30` incident-free days and `>= 20` reconciled live fills to graduate.

### Phase P8 — Staged scaling and long-term supervision to roadmap completion (open lines 296, 297)
- **How to build & operate:** Step notional only across discrete operator-signed rungs (`$100 -> $500 -> $2,000 -> $5,000 -> $10,000`), requiring `>= 30` non-overlapping days and `>= 15` round trips per rung, a pre-rung `measureBtcDisplayedCosts` + realized impact check confirming `p95` one-way cost stays `< 50%` of historical gross edge per trade [[claim:C-56979ef0ba13]] [[claim:C-c715127d0146]], a monthly flat park-and-restore drill, and a rolling 90-day post-cost excess-Sharpe decay monitor against the exposure-matched benchmark. Any second strategy or second venue restarts at Stage A (`P0 -> P7`).
- **When to stop or scale down:** Step down one rung if realized `p95` slippage exceeds forecast by `> 2 bps` over `10` fills; park to `$0` (paper-only monitoring) if rolling 90-day excess Sharpe vs the exposure-matched benchmark drops below `-0.5` or live drawdown hits `75%` of the historical bound.

---

## 3. Verified artifacts and reproducible export

The pinned clone `algory-direction-review/upstream` remains unmodified at `1429675713a9afb08bd8ed291252715b0875d5ca` (`git status --porcelain` empty). [[claim:C-263d6270dfc7]] All 93 review files, scripts, logs, patches, and manifests are packaged deterministically in [[file:algory-direction-review/algory-review-export.tar.gz:algory-review-export.tar.gz]] (`SHA-256: f24ac4dcb70e97d31d4da5211e1752b956fa21a61e8b18e99cc37e6c1835a455`, indexed in [[file:algory-direction-review/experiment-manifest.json:experiment-manifest.json]] [[claim:C-a70baefa72c9]]):
- [[file:algory-direction-review/carbon4-master-playbook.md:carbon4-master-playbook.md]] — Exhaustive P0a–P8 build, verification, and stop-rule playbook (`72,604` bytes) [[claim:C-a70baefa72c9]]
- [[file:algory-direction-review/carbon4-critical-fixes.patch:carbon4-critical-fixes.patch]] — Clean-tree verified 8-file P0/P1 patch (`58/58` tests passed, `0` observer pins modified) [[claim:C-64677058ab85]] [[claim:C-a70baefa72c9]]
- [[file:algory-direction-review/carbon4-independent-review.md:carbon4-independent-review.md]] and [[file:algory-direction-review/experiments/carbon4/blind-preread.md:blind-preread.md]] — Context-blind Carbon 4 source audit and comparison [[claim:C-857cf0523871]]
- [[file:algory-direction-review/experiments/carbon4/run-1.json:experiments/carbon4/run-1.json]] — Byte-identical Carbon 4 code & Monte Carlo discriminator outputs (`SHA-256: 512daa303e6beed9d8f314b7f10faeecb7f75547fd05fda88e2a3f10b4cb8648`) [[claim:C-fb3bb0359550]]
- [[file:algory-direction-review/review.md:review.md]] and [[file:algory-direction-review/roadmap-delta.md:roadmap-delta.md]] — Updated executive verdict and all 42 open P0–P8 items classified.

## vishal suthar

does this file include absolutely everything we have talked about in this conversation? every word, every file, every code changes, basically everything ?

## Qualia

**No. `Trading Research.md` contains the main chat text, but it isn’t a complete backup of the conversation and workspace.** I checked the attachment through the final Carbon 4 handoff. It includes your original assignment, the progress updates, the stay-flat verdict, and the detailed P0–P8 response. I haven’t verified it word for word against the original chat.

- **Files and code changes are linked, not embedded.** The Markdown names the reports, scripts, notebooks where referenced, and proposed patches. A `[[file:…]]` reference doesn’t carry the file itself, and a claim reference doesn’t carry its underlying evidence. The two patches were proposed changes; they were not applied to the pinned upstream checkout. [[claim:C-263d6270dfc7]] [[claim:C-64677058ab85]]
- **The work behind the replies is separate.** The Markdown does not include the full command and tool output, test logs, or independent reviewer conversations. It includes summaries and references to some of that work.
- **The review archive contains the actual deliverables.** [[file:algory-direction-review/algory-review-export.tar.gz:Download the reproducible review archive]] for the reports, both patches, experiment scripts, results, and selected logs. The [[file:algory-direction-review/experiment-manifest.json:manifest]] lists the packaged files and hashes. I checked the archive: it does not include the upstream checkout or any `.ipynb` notebooks, including `funding-reviewer-checks.ipynb` and `qualia_lighter_starter.ipynb`.

For a handoff, keep **both** the Markdown and the archive. For a fuller backup, also save the earlier `algory-qualia-results` folder, the standalone notebooks, and any other workspace files you want to preserve.

## Qualia

No files were changed during this check.

## vishal suthar

i want this entire conversation along w everything to send it to my codex, how can i

## Qualia

**Give Codex a folder with the chat transcript and the actual files.** `Trading Research.md` is the transcript; sending it alone leaves Codex with Qualia links it can’t follow.

1. **Export a fresh copy of this chat.** In Qualia, open **… (Chat actions) → Export**, or right-click the chat tab and choose **Export**. This saves the visible conversation as Markdown. The copy you already have ends at the Carbon 4 handoff, so export again if you want the messages after that. [Qualia Chat & AI docs](https://docs.quadrillion.ai/chat-and-ai)
2. **Download the actual work.** In **Files**, right-click [[file:algory-direction-review/algory-review-export.tar.gz:algory-review-export.tar.gz]] and choose **Download**. It contains the review, P0–P8 playbook, proposed patches, experiment scripts, results, and logs. Also download the `algory-qualia-results` folder as a ZIP and the standalone files `qualia_lighter_starter.ipynb` and `QUALIA_STRATEGY_RESEARCH.md` if you want the earlier work included. Qualia reports anything it leaves out of a folder download. [Qualia File Explorer docs](https://docs.quadrillion.ai/file-explorer)
3. **Put them in one local folder.** Extract the archives into separate subfolders, put `Trading Research.md` at the top level, and open that folder in Codex. For the closest thing to a complete handoff, export any separate reviewer chats and save any original attachments you want to preserve. For important `[[claim:…]]` citations, include the underlying report, table, or log where available; the citation alone won’t transfer that evidence.

Paste this into Codex:

> Read `Trading Research.md` for the conversation. Start with `review.md`, `carbon4-master-playbook.md`, and `experiment-manifest.json` in the extracted review archive. Use the local files behind the Qualia references, and flag any evidence that is missing. The patches are proposals, not applied changes. If you need the source, use [the public ALGORY repo](https://github.com/vishal360/a-bot-and-a-dream) at commit `1429675713a9afb08bd8ed291252715b0875d5ca`. First give me a read-only handoff summary and the next offline implementation steps. Don’t apply patches, open reserved validation or holdout data, or send venue, testnet, or trading requests.

Keep credentials, private ledgers, and restricted captures out of the transfer.

## Qualia

Start with the fresh chat Markdown and the extracted review archive in the same Codex folder. Add the earlier notebooks and separate reviewer chats to preserve the broader project history.
