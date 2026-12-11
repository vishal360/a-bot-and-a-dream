# ALGORY direction review

See the [original Carbon 4 playbook and full Qualia review archive](QUALIA_REVIEW_ARCHIVE.md) for the detailed P0-P8 execution guidance and companion evidence.

December 4, 2026. Review base `1429675713a9afb08bd8ed291252715b0875d5ca`. This records the independent local experiments prepared for the [Quadrillion assignment](QUALIA_ALGORY_DIRECTION_BRIEF.md). The operator later provided the six reviewer conversations and the Carbon 4 playbook offline. The [BTC roadmap](BTC_ROADMAP.md#p1--trial-protocol-and-one-fixed-btc-rule) records the integrated changes.

After the review, ALGORY sealed the price-only development campaign on 2021–2023. All three rules lagged matched exposure even at the lowest tested cost of 2 bps each way. Park that batch and keep its locked validation unopened. Use the next development budget to find out whether a distinct Lighter BTC hypothesis has a feasible observation rate and enough margin after costs to justify confirmation. A valid feasibility result specifies the required executable fills, observation horizon, storage and coverage cost, and the effects the test can credibly distinguish. [Development evidence](BTC_HISTORY_SCREEN.md#frozen-20212023-development-campaign)

## Recommended direction

Keep ALGORY's terminal, order and ledger boundaries. Reorder the research around the **shortest credible way to falsify an after-cost edge**. Test the candidate's opportunity rate and evidence availability before investing in a long continuous holdout, more agent roles, or a migration. Let workers compete on replaceable research jobs under one trial registry. Start independent execution parity offline. Reopen the first strategy and venue decision if the evidence budget cannot support a useful trial.

The strongest alternative is a narrower research-and-paper terminal with a portable evidence store, a proven independent replay engine, and a better-instrumented first market. The current capture and funding constraints justify testing that option. A full UI migration is less urgent. It has no direct effect on whether an honest BTC test can run, and we would have to re-verify the order path, incident recovery and controlled release.

| Option | What it improves | Main uncertainty | Commit or stop condition |
| --- | --- | --- | --- |
| Keep the current stack and first candidate | Lowest migration cost. Strong existing custody, deterministic replay and paper boundaries. | One candidate may take months to produce the needed sample. Strict whole-window capture may repeatedly fail. | Continue only if measured opportunity rate, coverage and funding imply a feasible test budget. |
| Keep the terminal, make replay and research workers interchangeable | Lets ALGORY compare independent engines and scale evidence queries while preserving orders and trial custody. | Different engines can silently disagree on inventory, timestamps and liquidity. | Replace a component after same-tape parity and a reproducible speed, coverage or maintenance win. |
| Change the first candidate or research venue | May deliver enough eligible observations and better data without rebuilding the product. | Higher-frequency rules may spend their apparent advantage on execution. Cross-venue data can exaggerate validation. | Change one assumption at a time, and require same-venue coverage, conservative costs and useful prospective power. |
| Move the terminal wholesale | Gains established UX or connector integrations if a concrete workload requires them. | Introduces a second owner for recovery, order intents or risk during migration. | Consider only if a portable prototype reproduces the ledger/release invariants and wins a measured workload by enough to repay the migration. |
| Make AI the trading policy now | Fast idea generation. | Easily confuses search breadth with evidence. Hard to attribute, audit and reproduce. | Keep model research and dissent outside execution. Promote a specific role after a blind comparison, including cost and false-approval rate. |

## What the local checks found

### 1. Trade sample and calendar time

The verified draft reaches its first eligible close at hour 25. It needs at least 27 complete hours to allow one round trip inside a half-open window, or 85 for 30 round trips under perfect sequencing and fills. Re-running the descriptive Binance inventory yielded 529 entries across 1,826 days, about 0.29 signals a day. Signal counts are available for the full archive. Development-only counts varied from 89 to 116 entries per year. This is a cross-venue decision-frequency reference. It supplies no execution, profitability or Lighter trade-rate estimate. [Confirmed source and split](QUALIA_STRATEGY_RESEARCH.md)

For a simple Poisson **scenario** assuming 0.29 closed trades a day after warmup, the chance of at least 10 trades is 33.38% in 30 days. The chance of at least 30 is about 22.83% in 90 days and 99.96% in 180 days. A count floor says nothing about statistical power for a specific excess return. A 31-day protocol and 72-hour recorder are much shorter than parts of this scenario. Replacing the recorder limit alone would leave the candidate sample problem. [Plan arithmetic](BTC_PREREGISTRATION_DRAFT.md#plan-only-review)

### 2. Feed availability and continuous evidence

The passing 24-hour feed observation had 98 disconnects and 94 stale events. The separate exact-hour capture passed without a disconnect. Both observations are valid under their respective criteria. Neither supports projecting an all-day zero-break rate. Under a hypothetical Poisson rate of 0.05 continuity breaks an hour, zero-break probability is 28.65% for 25 hours and 1.43% for 85. This is a sensitivity calculation using an assumed rate. The historical events may cluster, and the two collection conditions differ. [Published observation](CLOUD_ACCEPTANCE.md#azure-student-subscription) · [Exact-hour replay](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)

Test an alternative **before changing the holdout contract**. Keep raw snapshot-rooted segments immutable. For a lower-frequency rule, prove continuous executable evidence around every decision, every IOC and mark interval, and all intervals that can affect exposure, downtime protection or settlement. Verify a causal warmup series separately. Exclude or conservatively bound intervals under predeclared rules. Missing funding, missing marks with open exposure, unresolved orders or unsupported exposure across gaps must still block a clean score. Trial selection must not depend on selecting only profitable or calm intervals. A synthetic comparison against uninterrupted ground truth is the first test. If it cannot preserve conservative bounds, keep the current strict evidence rule and change strategy or data sources instead.

### 3. Multiplicity from agents and optimizers

The CPU script ran 20,000 seeded null batches for every attempt count and correlation assumption. Choosing the best of 12 independent attempts with a nominal 5% threshold produced at least one false pass in **46.03%** of batches. At 50, it was **92.30%**. With 0.6 equicorrelation the corresponding observed results were 23.31% and 38.80%. Bonferroni produced 4.75% and 4.50% in the independent cases. A fresh independent null score of the 12-attempt winner dropped the joint pass rate to 2.40%. Model outputs and market signals can be dependent in more complex ways than this synthetic generator. Preserve the entire attempt family, include human selection and AI search, and test the actual procedure under clustered nulls before trusting it.

### 4. Exact funding marks and proxy prices

The read-only Binance probe sampled 15 BTCUSDT funding events across five UTC days and retained 20 response hashes and bodies. All nine January 1 events sampled in 2021–2023 lacked an exact funding mark. For six events with populated marks in June and July 2026, the same-minute open exactly matched three, and the previous-minute close matched one. Maximum absolute differences were 0.0171 bps and 0.3164 bps of **mark price** respectively. These are not P&L errors. The diagnostic rejects exact substitution and does not estimate full-history bias. A separate conservative sensitivity bound may make a proxy useful in development. Keep the 2024–2025 validation score sealed. [Binance endpoint definitions](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data)

Lighter documents hourly settlements. Public pool arithmetic and public rates still leave the account's signed cash flows, eligibility at the boundary, effective precision and finality open. The least expensive next action is to define which exact authenticated readback or venue artifact would establish those facts before considering any order. [Lighter funding](https://docs.lighter.xyz/trading/funding) · [Current corroboration](LIGHTER_FUNDING_EVIDENCE.md)

## Proposed ordering

1. **Measure feasibility first.** Close and independently replay the current 25-hour warmup capture. Use predeclared development samples to estimate strategy opportunity rate, observed data gaps and capture/storage cost. Compare a small family of candidate designs by sample feasibility, turnover and evidence availability before any return ranking. Keep continuously captured intervals and disjoint intervals separately accounted.
2. **Reconcile the execution ground truth.** Build one fixed IOC parity tape and reproduce the first divergent event against an independent reference. Use clear funding ordering and fixed-point receipts. Determine what account or venue evidence is still missing. Separate end-to-end timing from stated venue delay and distinguish modeled fills from actual venue fills. Advance P0–P2 together.
3. **Separate development from confirmation.** Decide whether an admitted price-only Binance development screen answers the right question. Keep costs declared and output provisional. Use a new, future Lighter window with a frozen candidate, realistic sample policy and complete provenance for confirmation. Revisit the candidate or venue if continuity, power or funding fails the budget test.
4. **Make models earn a role.** In P3, run deterministic checks and one model on the same blind, sealed cases before the second reviewer or a larger agent team. Measure missed critical faults, unsupported claims, cost and abstentions. Invest in the UI surfaces the operator uses to inspect evidence, rerun, stop and recover. Hold P4 model veto and the challenger loop until there is a measured baseline.
5. **Preserve controlled release.** P5–P6 drills, transport and restore verification can proceed with synthetic data and no capital exposure. Keep P7–P8 dependent on forward economics, independent operations evidence, bounded operator authorization and a measured ability to stop.

This ordering preserves the existing roadmap gates pending independent review. The concrete proposed changes are earlier feasibility and parity milestones, a competing data-coverage design test, and a model role benchmark before agent expansion.

### Roadmap changes to test

| Stage | Keep or move forward | Condition for further investment |
| --- | --- | --- |
| P0 data and funding | Keep continuous recorder and watchdog. Move up a paired-site gap diagnostic, size/depth inventory, storage budget, lag measurement and funding-boundary proof. Use the known-factor IOC parity fixture to exercise crossed, exhausted, stale and recovering books. | Advance a changed continuity contract only after a reference simulation and a same-venue data audit. Obtain independent corroboration of actual routing and settlement. Keep raw and derived lineage separate. |
| P1 protocol and robust scoring | Keep the one-use holdout book, custody, causal prefix test, fixed costs and paired benchmark. Add sample feasibility, an exposure-matched null with feasible granularity, documented stopping rule, actual model family size, and stress redundancy analysis. Route all real development evaluations through admission. | Freeze only a tractable protocol with immutable source hashes, realistic observed opportunity rate, enough dependence-adjusted observations, verified funding, and a benchmark valuation convention. A short warmup pass is an intermediate engineering milestone. |
| P2 forward paper | Keep canonical paper routing, inventory and ledger. Move replay-to-paper shadow reconciliation and failure fixtures before a full Fleet promotion UI. Include no-trade intervals and unresolved orders. | Start only against the qualified frozen candidate. Show order event lineage, costs, risk and reasons in Fleet. Compare forward performance and execution error against a predeclared band. |
| P3 Workbench | Keep durable jobs, cancellation, retry, typed tools, and exact-hash transcripts. Move evidence drill-down, rerun and blind Reviewer measurement ahead of more tools. Test Researcher and Reviewer against a deterministic evidence brief. | Introduce Designer and Adviser after the tool and output contracts have practical decisions to improve. Add charts as the periods, fills, marks and gaps become available. Reserve request/token budgets and check reproducibility on real provider dispatch before expanding. |
| P4 shadow and challengers | Defer model-veto performance claims. Use one measured, frozen benchmark and record all attempted variants. | Evaluate paired net costs and foregone winners, with a meaningful count of disagreements. Start the challenger loop only for a qualified champion with fresh windows. |
| P5 releases | Keep independent signature, exact config pins, single candidate slot and auditable rollback. Test crash recovery and revoked, expired or substituted approval offline. | Activate only when a real qualified candidate can pass the policy. Keep the slot parked if restored authority has expired. |
| P6 operations | Move up a clean-host synthetic restore and watchdog failure drill. Keep signer verification offline until the official vectors pass. Prepare tests for account-wide reservations, duplicate requests, partials, ambiguous submission, restart, emergency flatten and alert decay. | Networked testnet drills require explicit testnet authority, expected account semantics and reconciliation. Separate backup custody from the collector. Check monitors can detect loss of the collector itself. |
| P7–P8 pilot and scale | Keep independent promotion gates. Set a bounded loss and visible stop conditions before a canary. | Require repeated eligible evidence before increasing size. Track capacity, adverse selection, drawdown, drift, rollback and the paper-to-live gap. |

## Next milestone: reproducible Stage A qualification

The [Stage A workflow](BTC_STAGE_A.md) and its [Stage B admission](BTC_HOLDOUT_RUNNER.md) now connect the historical audit to the exact execution rule. The production evidence work centers on vetted source tapes, a viable candidate, and independent settlement and archive custody.

Keep Lighter BTC market 1 as the execution target and use the next research budget to answer whether any candidate merits prospective execution evidence. The sealed Binance development batch failed its matched benchmark at 2 bps per side, the Lighter range-release rule fell short on trade count, and the funding-boundary reclaim lost 1.62 bps per cycle at 2 bps per side. The 24-hour acceptance result establishes sustained feed health. The 25-hour observation checks recording through warmup. Both are infrastructure evidence. [Development results](BTC_HISTORY_SCREEN.md#frozen-20212023-development-campaign) · [Lighter opportunity budget](BTC_SIGNAL_FEASIBILITY.md) · [Funding-boundary results](BTC_FUNDING_BOUNDARY_SCREEN.md) · [Observer evidence](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)

1. Build the Stage A result producer before opening any confirmation window. Reuse the trial registry and pinned statistical worker. Bind the candidate, full attempt family, input bytes, chronology, cost and funding scenarios, and evaluator to the result. Freeze the exposure-matched comparator using development data. Test synthetic passes, economic failures, insufficient observations, market-regime dependence, and leakage. The existing production runner checks a signed Stage A summary and its digest. This milestone adds independently reproducible evidence behind that summary. [Runner contract](BTC_HOLDOUT_RUNNER.md) · [Statistics worker](BTC_TRIAL_STATISTICS.md)
2. Admit a small, predeclared development batch only when each hypothesis has a distinct mechanism and a plausible route to enough executable fills. Use the weakest development block, conservative fill assumptions and paired block uncertainty to estimate the calendar and data budget before choosing a candidate. A planning example is 34 opportunities in 30 days to target at least 25 completed cycles at an illustrative 75% completion rate. The count is a floor. Estimate power separately, including dependence and the whole attempted family. Open a fresh locked window for at most one survivor.
3. Park the batch if no candidate clears the predeclared cost, benchmark, drawdown and power requirements. Compare a short independently sourced Lighter depth sample and its cost against the observed collector budget before committing to a longer recording. If neither source can support a useful test, document an evidence-based venue decision before opening any alternative confirmation window. An alternative venue would start a new evidence chain.

In parallel, preserve and independently verify the finalized Azure archive, pursue authenticated read-only account funding history with appropriate provenance, and rehearse off-host restore. These tracks remove later blockers without using confirmation data or sending orders.

## December 5 decision after the first funded campaign

Keep the two-stage architecture. The first funded Lighter family is parked. At 5 bps per side, trend breadth and failed auction finished 0.70% and 13.79% below cash, respectively. The same-venue execution envelope showed 109 partial or unavailable orders out of 1,722 scheduled 0.015 BTC probes at 300 ms. At 1,500 ms, twelve full fills cost more than 5 bps against the candle open. Cheap or easy fills cannot be assumed for a new signal. [Funded campaign](BTC_FUNDED_DEVELOPMENT.md) · [Execution envelope](BTC_EXECUTION_COST_ENVELOPE.md)

The next research budget should test **incremental information**. Start with one proposed Lighter hypothesis using timestamped changes in displayed book imbalance. Compare it with a fixed price-and-volatility-only control at the same decision times, alongside cash and the frozen exposure-matched benchmark. Use venue trades with documented aggressor side only if a review can establish common clock semantics and causal availability from retained bytes. The already qualified earlier candles are development inputs. The three public depth days can establish field quality and coverage limitations.

1. Audit how many scheduled decisions have inputs known strictly before each decision. Include missing and stale observations and check whether observed coverage concentrates in calm hours. Freeze a feasible rule, its time convention, baseline, costs, family size and stopping policy before seeing returns. Price any additional data after verifying the source inventory and estimated observation requirement.
2. Use the weakest eligible development block, dependence, partial IOC completion and delay tails to estimate the evidence needed. Check whether plausible incremental returns would survive the existing 5 bps per side reference and 10 bps stress. Park before confirmation if coverage, power or either benchmark comparison fails. Keep all tested configurations in the registry.
3. If one candidate clears development, reserve a fresh, independently held confirmation window for that candidate. Use Stage B to measure execution and settlement fidelity. Keep exact-hour and extended Azure runs as recording and warmup evidence. Complete off-host restore and authenticated read-only settlement corroboration in parallel.
4. If Lighter inputs cannot support a credible test within the declared budget, compare publicly auditable BTC data coverage and execution measurability at one alternative venue. Start a separate evidence chain before considering execution there.

The near-term deliverable is a reproducible decision to advance or park the hypothesis. Workbench should display that evidence and let a reviewer verify exact citations. Additional model roles can earn a place through a blinded comparison once meaningful cases and a deterministic baseline are available.

The fixed initial book audit is complete. The feature was available on 814 of 861 decisions, and a single count-only book filter narrowed 87 comparable price opportunities to 22. Seventeen of those coincided with the 700 ms and 5 bps isolated IOC proxy. A separate raw tape corroborated the largest normalized gap. The next evidence increment is a representative development source and honest opportunity, coverage and power estimates across longer dated blocks. [Book feasibility audit](BTC_BOOK_SIGNAL_FEASIBILITY.md)

The native trade tape and a separate capture agreed on 523,303 December 1
trade IDs, prices, sizes, sides and venue timestamps. A 30-second
lookback at the fixed exit contained 199 trades received before its cutoff.
This supports evaluating trade-flow availability across more fixed dates.
Require observed receipt before each decision and report daily missingness
before freezing a rule. The November 28 case shows 397 venue trades during
a missing book interval, so the two data types need separate coverage tests.
[Trade arrival evidence](BTC_BOOK_IOC_FEASIBILITY.md#venue-trade-activity-and-independent-arrivals)

The fixed September 1, November 1 and December 1 grids now cover 861 five-minute decisions. At least one timely trade from each side appeared at 858 decisions. On November 1, two decisions with native activity had zero timely corroborated trades. Use those cases to validate an explicit missing-input policy based on live receipt and continuity evidence. Freeze the causal rule and the price-only control before evaluating any returns. [Trade-flow coverage](BTC_BOOK_IOC_FEASIBILITY.md#trade-flow-coverage-across-the-five-minute-grid)

The raw receipt replay now reproduces the three November exclusions and resumed coverage after the gap. Eight observed cutoffs matched all 1,276 counts from the native trade comparison. The existing price-only control and fixed buy-volume filter each selected the same single cutoff. Keep this as data-quality evidence. A representative common-input sample and cost-bound, matched strategy comparison still need to earn any investment of research or execution budget. [Raw continuity and control](BTC_BOOK_IOC_FEASIBILITY.md#raw-trade-continuity-and-price-only-comparison)

The broader June–August check separates the two rules on 92 price opportunities and independently replays the receipt-based trade calculation and separate IOC endpoint evidence. The filter removes 48 opportunities, including 36 with full base-case endpoint probes. Only half of the 70 full endpoint pairs meet the normalized receipt-continuity proxy through the hold. Verify the complete raw paths for both kept and removed opportunities and report unresolved intervals before allocating a scored strategy trial. [Matched development comparison](BTC_BOOK_IOC_FEASIBILITY.md#matched-juneaugust-trade-and-depth-comparison)

The completed raw sample confirms 58 of 70 held paths at the frozen size and base costs. It recovers 24 normalized exclusions, and 12 paths remain unresolved. Even this improved execution evidence leaves a ceiling of 21 nonoverlapping kept opportunities across three days. Keep both filter groups and the unresolved intervals when planning a representative after-cost study. Account settlement evidence remains required for qualified evaluation. [Rooted replay](BTC_BOOK_IOC_FEASIBILITY.md#raw-replay-of-all-70-holding-paths)

The next audit restored the full 93-signal denominator and assessed occupancy in decision order. Seven partial entries closed at actual modeled size, and four exits left inventory. The ceiling stayed at 21 full-size cost-bounded cycles for the candidate. Park this rule before scoring. Revisit admission when the shared calendar, qualified continuous history, and authenticated settlement support the fixed paired comparison. [Pre-score audit](BTC_BOOK_IOC_FEASIBILITY.md#complete-signal-denominator-and-pre-score-decision) · [Calendar readback](BTC_RESEARCH_CALENDAR.md#december-6-registry-readback)

For three missing exits, the provider's observed native nonce chain extends to
a fresh event even though earlier timing breaches invalidated the strict book.
A replay experiment can now compare exact reconstructed states from a retained
chain with independently rooted snapshots. Keep reportable quote state,
continuous holding coverage and executable quotes as separate measures.
[Native sequence and freshness diagnosis](BTC_BOOK_IOC_FEASIBILITY.md#native-sequence-and-freshness-diagnosis)

The first exact state comparison matched all 20 shared December 1 nonces,
including 11 states already received by both collectors before the fixed exit.
Extend the comparison to other exclusion patterns before changing the archive
or production policy. [December 1 reconstruction](BTC_BOOK_IOC_FEASIBILITY.md#december-1-reconstructed-depth-compared-with-a-strict-independent-tape)

The fixed week yields 58 potential recoveries from 69 strict exclusions and
shows three cases in which both rebuilt endpoints straddle a break. The
November 1 parallel tapes also capture recovery on one provider while the
other is still silent. These are the positive and negative controls for the
next recovery policy review. Require a separately verified snapshot and a
fresh continuity record before allowing an affected interval into the study.
[Weekly recovery audit](BTC_BOOK_IOC_FEASIBILITY.md#recovery-coverage-across-the-full-recorded-week)

The 30-minute December 1 case gives separate state, clock, and selection
checks. Both sources agreed on all 5,396 common states. Only the independent
tape met the strict holding clocks for the full period. Keep source choice
fixed before execution simulation so a reconstructed quote cannot substitute
for the selected tape's timing evidence.
[Holding source reconciliation](BTC_BOOK_IOC_FEASIBILITY.md#full-december-1-holding-path-across-both-archives)

## Reproduce the local checks

```powershell
python -B research/algory_direction_experiments.py
python -B -m unittest discover -s research -p 'test_algory_*.py'
python -B research/algory_funding_mark_probe.py data/roadmap-operator-kit/algory-direction-binance-mark-originals.json
bun research/qualia_signal_inventory.ts
```

The regenerated synthetic JSON is byte-identical across fresh local runs. Its LF file SHA-256 is `a146c37277f2f4c9f69d79d68264fa57fd60f8769622ff495f3994ef5e7fe257`. The files `algory-direction-experiments.json`, `algory-direction-binance-mark-originals.json` and `algory-direction-binance-mark-summary.json` are under the local `data/roadmap-operator-kit/` directory. The replay utility reparses every recorded response, checks hashes, and reproduces all 15 public diagnostic rows. Raw venue inputs stay in local evidence storage. The Qualia brief can be sent using the public repo and findings without uploading the raw files.

The four new Python tests passed. Six focused Bun checks passed, including one-use admission and artifact sealing through the actual Python statistics worker.

## Quadrillion access

The signed-in Brave window was visible in the app list. Browser control stopped because it could not verify the current URL. No workspace action was submitted. Quadrillion documents an optional Codex Hillclimb preview for bounded search against a frozen evaluator. It requires a supplied local bundle and its own Cloud login. No installed helper or local bundle was found, and the signed-in tab does not connect that route on its own. [Official Hillclimb documentation](https://docs.quadrillion.ai/hillclimb)
