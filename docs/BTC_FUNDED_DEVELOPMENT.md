# First funded Lighter BTC development family

This research preregisters two fixed long/flat hypotheses for Lighter BTC perpetual, market 1. The August 30 through November 27, 2026 UTC tape has informed earlier research. This run treats all 90 days as development. The reserved 2024–2025 history remains sealed. The test produces hypothetical returns and has no Paper, trading or promotion authority. [Funding tape and source evidence](BTC_STAGE_A.md)

## Frozen before the opportunity preview

- **Hourly trend breadth.** Require six positive close-to-close changes among the previous eight changes and a gain of at least 35 bps from the close eight hours earlier to the current completed close. Hold at most four hours. Exit earlier after two consecutive nonpositive close-to-close changes. The hypothesis is that directional participation across several hours can sustain follow-through even without clearing a prior high.
- **Hourly failed auction.** Require the completed hour to trade strictly below the lowest low of the preceding six complete hours, close strictly above that level and finish within the top quarter of its own range. Hold for four hours. The hypothesis is that a rejected breach can mean revert. Hourly candles show the price path at bar resolution. They do not identify order flow or its cause.
- A close sets the target for the following open. Start flat. An exit consumes that decision and there is no same-close re-entry. The separate opportunity previews restart at the first hour of each 30-day block and report actual completed signals and a 75% completion sensitivity. Trade counts inform prospective data budgets and are not realized fills.
- Score the whole two-rule family with the Stage A funding bounds, 2, 5 and 10 bps one-way costs, cash and the fixed development-calibrated exposure benchmark, 25 closed trades, the existing 7-day and 14-day block-bootstrap policy, and seed `20261205`. Initial modeled capital is $10,000. Require 25 bps of cumulative excess over both comparators and cap marked drawdown at 12% of initial modeled capital. The 2 bps scenario is diagnostic. The 10 bps scenario must clear the economic floor and drawdown cap.

The prospective-custody commitment covers `[2026-12-06 00:00, 2027-03-06 00:00)` UTC. The only eligible candidate would be the survivor sealed before that window starts. A custodian independently pins the completed tape and source after the window closes. The developer retains the plan digest and can run the development phase without confirmation bytes. The interval is protected while an admitted development phase is running or has a survivor. A parked result releases the unused reservation. The current Stage B evaluator still needs a reviewed adapter for either new rule before a passing historical result could be used for Lighter execution research.

## Sealed result

The December 5 campaign parked both hypotheses after one admission. Trend breadth's nominal cycles in the three independent 30-day blocks were 22, 24 and 13. Failed auction's were 28, 21 and 25. At the 75% completion sensitivity those counts were 16, 18 and 9, and 21, 15 and 18 respectively. Over the continuous 90-day accounting tape, the policies closed 61 and 75 cycles, respectively. Only the opportunity previews reset signal state and positions at block starts; the 90-day accounting paths do not.

| Candidate | Excess over cash at 2 bps | Excess over cash at 5 bps | Excess over matched exposure at 5 bps | Excess over cash at 10 bps |
| --- | ---: | ---: | ---: | ---: |
| Trend breadth | +2.63% | −0.70% | +1.50% | −6.00% |
| Failed auction | −10.23% | −13.79% | −10.59% | −19.42% |

All percentages use initial simulated capital. At 5 bps per side, trend breadth's 7-day and 14-day intervals both overlapped the economic floor. Its point estimate failed the cash floor. Failed auction lost against both comparators and its marked drawdown reached 17.35% of starting capital against the frozen 12% limit. Keep both rules parked. A revised rule would need a separate development window and fresh registration.

The real trial ID is `e2f71c7c-ef25-b479-751e-5aba8b72f11c`. Plan SHA-256 `2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e`. Opportunity preview SHA-256 `2888644d6374c7870e13294fbd1f0ff25d832eddcf4dc103e0ec0b10bf42e35f`. Report SHA-256 `79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af`. The independent Python implementation matched all 12 account paths and the four exact bootstrap requests. Production replay reproduced the sealed result from the original workspace and the extracted engine bundle. Confirmation refused before opening its tape. The local evidence directory is `data/funding-evidence/btc-stage-a-funded-candidate-family-20261205`.

The portable `reproduction-complete.zip` holds the frozen engine, both source datasets, registry receipt and result. All 127 archived files matched on extraction. Archive SHA-256 `41aac7f81ca38039ee5d8468e1b3bdba86aac82637f2a572af5d2e04d6ec39f2`. The ZIP remains local pending independent backup custody. The registry inspection uses the original durable registry or a verified restore of it.

```powershell
$dir = 'data/funding-evidence/btc-stage-a-funded-candidate-family-20261205'
$plan = '2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e'
$result = '79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af'
bun scripts/btc-stage-a.ts inspect $dir $plan development
python -B research/verify_btc_funded_development.py $dir $plan $result
```

## Item 43: exposure of the fixed benchmark through time

The fixed buy-and-hold allocation was sized from the candidate's full-period exposure. That does not guarantee the two accounts have similar BTC exposure in each part of the trial. We checked the sealed August 30 to November 28 development window at 5 bps per side, retaining capital, open positions and funding across the two block boundaries. The table gives mean hourly BTC notional as basis points of each account's contemporaneous equity. Each cell is **candidate / benchmark**; these are exposures, not returns.

| Strategy | Full 90 days | First 30 days | Middle 30 days | Last 30 days |
| --- | ---: | ---: | ---: | ---: |
| Trend breadth | 866.7 / 855.7 | 1,037.7 / 874.4 | 987.5 / 913.3 | 575.0 / 779.3 |
| Failed auction | 1,249.9 / 1,233.1 | 1,412.4 / 1,260.8 | 1,087.4 / 1,311.9 | 1,249.9 / 1,126.7 |

The full-period mean differences were 11.1 and 16.8 bps, but the benchmark held 204.3 bps more exposure than trend breadth in the final block and 224.5 bps more than failed auction in the middle block. A full-window mean therefore hides differences relevant to interpreting benchmark-relative returns. Both candidates also failed against cash at both mandatory costs. This diagnostic does not refit a comparator, select a tolerance or change either verdict.

The [retained exposure sums](../data/item43-real-benchmark-exposure/evidence.json) store the sum of the ledger's integer-bps open observations and the hour count for every cell. The [original engine readback](../data/item43-real-benchmark-exposure/pinned-engine-summary.json) matched all 16 sums from the two continuous ledgers. Reproduce both checks with the plan and report pins above:

```powershell
python -B research/verify_btc_funded_development.py $dir $plan $result --exposure-blocks
python -B data/item43-real-benchmark-exposure/verify_exposure.py
```

## Item 43: which attempts the intervals cover

The [registry-to-request audit](../data/item43-development-attempt-scope/evidence.json) compares the read-only development registry through sequence 4 with the frozen plan and its sealed report. Trial `e2f71c7c-ef25-b479-751e-5aba8b72f11c` admitted two configurations with empty parameter overrides. Both appear in the plan, the registry and the report in the same order. The four distinct request hashes are recorded in the audit.

| Development registry entry | Registered configuration rows | Covered by these intervals? |
| --- | ---: | --- |
| 1. Binance price-only screen | 9: breakout, daily SMA and pullback at three costs | No; different market and sample. |
| 2. Lighter boundary-reclaim screen | 6: reclaim and shifted control at three costs | No; same candle sample, failed publication, no sealed result. |
| 3. Lighter retry of entry 2 | 6: same rule/control and cost settings | No; the retry completed and parked. |
| 4. Lighter funded Stage A | 2: trend breadth and failed auction | Yes; one 7-day and one 14-day block-length request per strategy at 5 bps per side. |

The pinned engine sets confidence in basis points to `10000 - floor(500 / family.length)`. The denominator was **2**. Each request used 5,000 stationary-bootstrap replications on 90 daily changes, seed 20261205, with nominal **97.5% two-sided marginal intervals** (1.25% per tail) against cash and the fixed funded mix. Both block lengths and both comparators had to pass; the engine did not choose the best interval. The 2-bps diagnostic and mandatory 10-bps stress had point results only.

The 23 development rows through admission include costs, controls and a retry; they do not represent 23 distinct hypotheses. The later IOC mechanics comparison was not a strategy selection. The funded trial accounts for its entire declared family, but its confidence setting does not incorporate the earlier search on the same Lighter candles. Neither registry membership nor the four requests establish control of the false-pass rate across that wider search. The [shared-candle null](BTC_TRIAL_STATISTICS.md#shared-candle-campaign-null-item-43) added 0/1,024 false passes at 20-bps moves and 1/1,024 at 60-bps moves when the earlier screen counted once. A [predeclared rule-selection experiment](BTC_TRIAL_STATISTICS.md#selecting-on-reused-versus-independent-paths-item-43) observed four more false passes per 1,024 pairs on reused than independent paths in each setting; both paired intervals include zero. The [synthetic admission check](BTC_TRIAL_STATISTICS.md#synthetic-selection-admission-item-43) refused an omitted configuration and counted an identical linked retry once. The [overlap fixture](BTC_TRIAL_STATISTICS.md#overlapping-synthetic-windows-item-43) required a configuration from a different digest sharing two target observations and excluded an endpoint-adjacent window. A [read-only registry comparison](BTC_TRIAL_STATISTICS.md#read-only-development-registry-overlap-item-43) traced two earlier admissions to the same 25,920 source candles; their funding lineage is not shared by the available evidence. For new trials, [Stage A development admission](BTC_TRIAL_STATISTICS.md#stage-a-development-provenance-item-43) checks shared candle provenance and the exact prior configuration IDs. The pinned historical engine still uses two choices. For new plans, [prospective Stage A worker confidence](BTC_TRIAL_STATISTICS.md#prospective-stage-a-worker-confidence-item-43) includes verified prior selectable choices alongside the frozen family. A [four-choice synthetic adjustment](BTC_TRIAL_STATISTICS.md#prior-selectable-choices-in-bootstrap-confidence-item-43) counted an exact retry once across its two admissions and reduced campaign false passes from 9 to 6 and from 9 to 3 per 2,048 paths when applied from the outset. For a [predeclared after-cost funding edge](BTC_TRIAL_STATISTICS.md#detection-power-for-an-after-cost-funding-edge-item-43), the adjustment reduced planted-rule detections from 144 to 105 per 1,024 paired paths. With the [winner and benchmark locked for an independent synthetic window](BTC_TRIAL_STATISTICS.md#locked-winners-on-independent-synthetic-windows-item-43), 30 versus 16 of 1,024 paths detected the planted rule twice; neither setting produced a repeated null pass. A predeclared [campaign-level attempt count](BTC_TRIAL_STATISTICS.md#campaign-level-attempt-count-item-43) now makes a Lighter plan list every earlier Lighter development admission (8 trials, 24 choices today), verified in the admission transaction. The next two-rule family would test at 9,981 bps. New Lighter plans must now declare it at freeze; an overlapping prior's campaign entry must claim zero. A plan can now freeze a [per-block exposure-drift limit](BTC_TRIAL_STATISTICS.md#frozen-benchmark-exposure-drift-limit-item-43) that makes a mismatched benchmark inconclusive; no value has been selected. Item 43 remains open.

Run the audit from the repository root (metadata only; no scoring, raw tapes or confirmation files):

```powershell
python -B research/audit_item43_attempt_scope.py
```

## Separate unscored development tape

A second Lighter BTC development tape covers `[2026-06-01 00:00, 2026-08-30 00:00)` UTC. It shares no timestamps with the parked campaign. We verified all 2,160 funding hours and 25,920 five-minute candles. Public June 1, July 1 and August 1 ticker exports independently matched 69 pre-boundary index calculations. The three public book sample dates have since been used for a count-only opportunity inventory. No strategy returns have been scored. Keep the tape in the development lane. [Book signal feasibility](BTC_BOOK_SIGNAL_FEASIBILITY.md)

| Material | Location | SHA-256 |
| --- | --- | --- |
| Candle manifest | `data/btc-roadmap/btc-5m-20260601-20260830-development/manifest.json` | `32e9350cce5c518fc99327dab19b1de78539d0770703d1fc36d23f7243b0a103` |
| Funding coverage | `data/funding-evidence/stage-a-development-20260601-20260830/coverage.json` | `53963b51501e25d9bf5dc02ed6620719f51327cb0dd2c19fb398a908176e779e` |
| Ticker-source inventory | `data/funding-evidence/lighter-btc-index-samples-20260601-20260830/sources.json` | `c9190198a5e2487351e657e359b12bf42618b262ef032152a9a7be46ef955dd8` |
| Stage A tape | `data/funding-evidence/btc-stage-a-development-tape-20260601-20260830/development-tape.json` | `8f7de7196a77f623781bce6bec9828ca976914a1478ad98628d691e8aea9cc72` |
| Stage A source | `data/funding-evidence/btc-stage-a-development-tape-20260601-20260830/development-source.json` | `bcf7062ad777309564e040e42f98ae9f496edec8a42667d3775b22f4a0fc4d4d` |

The offline normalizer and Stage A `check-development` both verified these pins. `scripts/fetch-tardis-btc-tickers.ts` retains the original three gzip samples for a new window. It accepts three distinct completed first-of-month dates and a new directory. Keep the coverage receipt, three public funding response bundles, ticker inventory and gzip files with the normalized tape.

## Hourly dip with a funding filter: parked before scoring

The plan was frozen before any count was read. On the June 1–August 29 tape above, **the funding-filtered hypothesis completed 20, 4 and 1 cycles in the three 30-day blocks, never reaching the 25-cycle floor. It parks before scoring.** No returns were computed and no trial was admitted.

The [fixed rule](../src/btc-stage-a-hypotheses.ts) decides at each hourly close. A flat target turns long when the close is at least 50 bps below the previous close and, for the hypothesis, the funding boundary at that hour's open cost a long nothing under the conservative bound (`lowMicrosPerBtc >= 0`). That boundary settles before the decision. The position is held for three opens; the exit consumes its decision, so there is no re-entry at the same close. Warmup is 24 hours. The price-only control is the same rule without the funding condition. Both are long/flat, refuse tapes without hourly funding, and are fixed: no parameter was varied or chosen from these counts.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 | At 75% completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hypothesis: dip with funding filter | 20 | 4 | 1 | 0/3 | 0/3 |
| Price-only control: dip alone | 63 | 31 | 20 | 2/3 | 1/3 |

Counts are completed long-to-flat transitions, restarting flat with fresh warmup in each block, as in the earlier funded-family preview. These are signal counts, not fills. The funding condition removed most opportunities: only 332 of the 2,160 hours had a nonnegative lower funding bound, falling from 175 to 103 to 54 across the three blocks. The control alone is a separate price rule and was not the hypothesis. Selecting it now would be a new hypothesis chosen after seeing these counts, so it is not promoted to scoring here.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-dip-funding-20260601/plan.json` | `9d83ad22a674daa57664c32634618c61a85beedbd934b2812252c64d10c01dee` |
| Opportunity preview | `data/funding-evidence/btc-stage-a-dip-funding-20260601/opportunities.json` | `86506a03a052e16d6b32b5785c96e820a15458026841865a37ba99119b41b359` |
| Development tape (copied, unchanged) | same directory, `development-tape.json` | `8f7de7196a77f623781bce6bec9828ca976914a1478ad98628d691e8aea9cc72` |

The plan reserves a prospective confirmation window of January 1 to April 1, 2027 that was never admitted. The operational registry was only read, never written. It still has five trial groups and no Stage A admission overlapping June–August. An [independent Python recount](../research/verify_btc_dip_opportunities.py) reproduced all six block counts from the pinned tape. Four [rule tests](../tests/btc-stage-a-hypotheses.test.ts) cover the 50-bps threshold, warmup, three-hour hold, consumed exit close, funding timing, prefix stability and refusal on a tape without hourly funding.

```powershell
$dir = 'data/funding-evidence/btc-stage-a-dip-funding-20260601'
python -B research/verify_btc_dip_opportunities.py $dir 9d83ad22a674daa57664c32634618c61a85beedbd934b2812252c64d10c01dee 86506a03a052e16d6b32b5785c96e820a15458026841865a37ba99119b41b359
bun scripts/btc-stage-a.ts opportunities $dir 9d83ad22a674daa57664c32634618c61a85beedbd934b2812252c64d10c01dee
```

The second command needs `ALGORY_RESEARCH_PYTHON` set to the pinned statistics interpreter, because the plan pins the engine. A later engine change (the relief rules below) makes the current checkout refuse it with "scorer or statistics runtime differs". All 44 pinned engine files are retained byte-for-byte under `engine-sources/` in the plan directory; restore them into a separate checkout to rerun it. The Python recount does not depend on them. This preview read the June–August development tape and should be counted when its candles are reused. Item 41 remains open.

## Shallow dip with funding relief: parked after development scoring

This is the second fixed hypothesis on the same June 1–August 29 tape. It was designed after the dip preview above, knowing only that preview's trade counts. Both its thresholds come from that knowledge: a shallower 25-bps trigger, and a relative funding condition in place of the rare nonnegative-funding hours. Its frozen plan records the earlier look in a new `priorCountPreviews` field, which pins that plan and its opportunity-preview hashes. That preview was never scored, so it adds no selectable choice to the bootstrap correction. A development admission would copy it into the registry identity.

The [rule](../src/btc-stage-a-hypotheses.ts) decides at each hourly close. A flat target turns long after a close-to-close fall of at least 25 bps. For the hypothesis, the conservative long funding cash flow at that hour's opening boundary must also be no worse than the median of the 24 preceding boundaries. The idea is a selloff without a rising cost of holding longs. The comparison uses an exact even-count median. The position is held for three opens, the exit consumes its close, and warmup is 24 hours. The price-only control drops the funding condition.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 | At 75% completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hypothesis: 25-bps dip with funding relief | 66 | 33 | 29 | **3/3** | 1/3 (49, 24, 21) |
| Price-only control: 25-bps dip alone | 101 | 78 | 60 | 3/3 | 3/3 |

The hypothesis cleared the nominal 25-cycle floor in every block, so the count budget did not park it. The margin was thin: at the 75% completion sensitivity, the second and third blocks fall to 24 and 21. These are signal counts, not fills or returns.

**Scored through the normal Stage A `develop` entry, both rules lost money against cash and the matched benchmark at every cost, including the 2-bps diagnostic. They broke the 12% drawdown limit, so the trial parked.** Trial `25eb3f95-e675-4fed-9a7c-19e9eb75f17d` is registry sequence 6. Its development admission records the prior count-only look and the January 1–April 1, 2027 confirmation reservation. The registry ignores a parked trial's reservation, and no confirmation data exists or was read.

| Rule (continuous 90 days, 90% allocation) | Cost per side | Closed cycles | vs cash | vs matched benchmark | Marked drawdown |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dip with funding relief | 2 bps | 131 | -8.91% | -10.29% | 15.78% |
| | 5 bps | 131 | -15.13% | -16.50% | 19.09% |
| | 10 bps | 131 | -24.57% | -25.92% | 26.97% |
| Price-only control | 2 bps | 245 | -6.37% | -8.95% | 16.20% |
| | 5 bps | 245 | -17.98% | -20.53% | 23.69% |
| | 10 bps | 245 | -34.21% | -36.73% | 36.99% |

Percentages are of the $10,000 starting model capital. The matched benchmark held 16.37% and 30.62% development-calibrated exposure, respectively. All four 5-bps worker intervals (7- and 14-day blocks, 97.5% confidence for two rules) returned `not-promoted`. The funding condition cut trades from 245 to 131. Even at 2 bps the filtered rule lost 8.91% against cash, so the losses are not only a cost problem. Keep both rules parked. A revised rule would need data neither rule has seen.

Before admission, the operational registry was copied with SQLite's backup API to `data/research-trials-backup-before-relief-develop-20261210.sqlite` (integrity `ok`, five groups, SHA-256 `2079ee74f1a2b5dd97155d74967706e2f40c6e22d4359e71a5309390d57ec879`). `inspect` reproduced the sealed report from a fresh process. The [independent Python replay](../research/verify_btc_relief_development.py) matched both schedules, all six candidate and benchmark ledgers and the matched allocations. It also matched all four worker request hashes, each scenario verdict, and the report's opportunity blocks against the separately sealed preview.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-funding-relief-20260601/plan.json` | `4181f2d612c92ce3c5a0708c194e4ef2193c94bbb7f9bc8aae7ffb4780fe1dac` |
| Opportunity preview | same directory, `opportunities.json` | `02d0e49f3aa227d3f2f4f02e317ecd88dbe6ca06439aa61b14f5c3b01a0721be` |
| Sealed development report | same directory, `development-report.json` | `ecac63af3f39d90a5d946987aae41152070b6e97a760b1484d9891fce6e6e788` |
| Engine sources at freeze | same directory, `engine-sources/` (44 files) | matched the plan's engine pins |

The [independent recount](../research/verify_btc_dip_opportunities.py) now handles both families and reproduced all 12 block counts. A malformed `priorCountPreviews` entry was refused at freeze, and no plan was written. Two more [rule tests](../tests/btc-stage-a-hypotheses.test.ts) cover the 25-bps boundary, the median at, below and above its exact value, funding timing and prefix stability. ```powershell
$dir = 'data/funding-evidence/btc-stage-a-funding-relief-20260601'
$plan = '4181f2d612c92ce3c5a0708c194e4ef2193c94bbb7f9bc8aae7ffb4780fe1dac'
python -B research/verify_btc_dip_opportunities.py $dir $plan 02d0e49f3aa227d3f2f4f02e317ecd88dbe6ca06439aa61b14f5c3b01a0721be
python -B research/verify_btc_relief_development.py $dir $plan ecac63af3f39d90a5d946987aae41152070b6e97a760b1484d9891fce6e6e788
bun scripts/btc-stage-a.ts inspect $dir $plan development   # needs ALGORY_RESEARCH_PYTHON and the frozen engine
```

This tape has now had two count-only looks and one scored development trial. Item 41 remains open: even a later passing score would still need measured spread and depth at the frozen size.

## Six-hour breakout with funding relief: parked before scoring (March–May tape)

This is the first hypothesis on the new [March 1–May 30 development tape](BTC_RESEARCH_CALENDAR.md#marchmay-public-inputs-retained-but-no-stage-a-tape), which had no prior looks. Its design was informed by the three parked June–August rules on a different window, which lost money as reversion trades. It tests the opposite direction: buy strength, not dips.

The [rule](../src/btc-stage-a-hypotheses.ts) decides at each hourly close. A flat target turns long when the close is above the highest high of the six prior hours; an equal close does not count. For the hypothesis, the conservative long funding cash flow at that hour's opening boundary must also be no worse than the exact median of the 24 preceding boundaries. This is the same condition as the relief rule: a breakout that is not paying a rising cost to hold longs. The position is held for three opens, the exit consumes its close, and warmup is 24 hours. The price-only control drops the funding condition.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 | At 75% completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hypothesis: six-hour breakout with funding relief | 21 | 29 | 19 | **1/3** | 0/3 |
| Price-only control: six-hour breakout alone | 37 | 50 | 32 | 3/3 | 2/3 |

**The hypothesis misses the 25-cycle floor in two of three blocks and parks before scoring.** No returns were computed and no trial was admitted; the operational registry still has six groups. The control clears the floor but was not the hypothesis. Adopting it now would be a new, count-informed hypothesis on this tape, and its plan would have to record this preview in `priorCountPreviews`.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-breakout6-20260301/plan.json` | `9a781f11df6564dfa8660e34fad5e08c923b6e737823e557a3f749dc6b2583bd` |
| Opportunity preview | same directory, `opportunities.json` | `78e2e15751a9ad170fbe1f97990c464d80159f55b19a5241b3f0b7f71fc11a5f` |
| Development tape / source | `data/funding-evidence/btc-stage-a-development-tape-20260301-20260530/` | `e8d24e9c26d36fff566345772b347466a0367d1b5f75c277cc3e32de8ffdd35b` / `1dd6c7bcc9c6f1df94b71732bfd004c1779a9de57bd2ebce6300cd2dd0957c04` |

The [independent recount](../research/verify_btc_dip_opportunities.py) reproduced all six block counts and still reproduces both June–August previews. Three [rule tests](../tests/btc-stage-a-hypotheses.test.ts) cover the strict six-hour ceiling, the lookback boundary, the median condition and prefix stability. The 44 engine source files at freeze are retained under `engine-sources/`.

```powershell
python -B research/verify_btc_dip_opportunities.py data/funding-evidence/btc-stage-a-breakout6-20260301 9a781f11df6564dfa8660e34fad5e08c923b6e737823e557a3f749dc6b2583bd 78e2e15751a9ad170fbe1f97990c464d80159f55b19a5241b3f0b7f71fc11a5f
```

This tape has had one count-only look. Item 41 remains open.

## Three-hour breakout with funding relief: positive at 5 bps, parked on uncertainty and stress (March–May tape)

This is the second hypothesis on the March–May tape. It was designed after the six-hour preview parked on trade counts, so only the lookback changed: a close above the highest high of the **three** prior hours. The funding-relief condition, three-open hold, consumed exit close and 24-hour warmup are unchanged. The plan's `priorCountPreviews` records the six-hour preview (plan `9a781f11?`, preview `78e2e157?`). The six-hour rule was refactored to share the new code, and it still reproduced its sealed preview exactly.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 | At 75% completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hypothesis: three-hour breakout with funding relief | 30 | 36 | 28 | 3/3 | 1/3 (22, 27, 21) |
| Price-only control: three-hour breakout alone | 50 | 63 | 50 | 3/3 | 3/3 |

The count budget passed, so the plan went through the normal Stage A `develop` entry against the operational registry. It became trial `a203d5b7-b109-956d-c747-d6ff6f0195d4`, registry sequence 7. The registry identity records the prior look and the January 1–April 1, 2027 confirmation reservation; a parked reservation is ignored. No confirmation data exists or was read.

**The hypothesis made money at the 5-bps reference cost but did not qualify.** Its 97.5% intervals were too wide to clear the floor. At the mandatory 10-bps stress it lost money and its drawdown exceeded the cap. Both rules parked.

| Rule (continuous 90 days, 90% allocation) | Cost per side | Closed cycles | vs cash | vs matched benchmark | Marked drawdown | Passed |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Three-hour breakout with funding relief | 2 bps (diagnostic) | 97 | +10.30% | +9.03% | 7.40% | yes |
| | 5 bps | 97 | +4.67% | +3.41% | 8.70% | no: intervals |
| | 10 bps | 97 | −4.08% | −5.33% | 12.09% | no |
| Price-only control | 2 bps (diagnostic) | 167 | +7.26% | +5.07% | 7.31% | yes |
| | 5 bps | 167 | −1.99% | −4.16% | 9.98% | no |
| | 10 bps | 167 | −15.67% | −17.82% | 23.12% | no |

At 5 bps, the hypothesis's paired 97.5% intervals for its total 90-day excess return spanned roughly −14% to +26% against cash and −14% to +23% against the matched benchmark (7-day blocks; 14-day blocks were similar). All four worker verdicts were `inconclusive: interval-overlaps-floor`. The matched benchmark held 12.12% and 20.87% exposure. The funding condition cut trades from 167 to 97, and the filtered rule did better than its control at every cost. One 90-day window cannot show whether that difference is real: the interval is about ten times the 25-bps floor. Reusing this rule or tape would be a further look at the same data.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-breakout3-20260301/plan.json` | `c3e75e4051176e3da8501a82d2e6d75ea800e5e9849987f87532ec0cffe0984c` |
| Opportunity preview | same directory, `opportunities.json` | `0d5b781971dec5581ce1939b26aab9fceb5e6f4c0f52e992a387862f34910869` |
| Sealed development report | same directory, `development-report.json` | `b4725a86a59f6c7a1ed8f4acadb0038eaea8d79ca1e2ca826e3a81d32143286a` |
| Registry backup before admission | `data/research-trials-backup-before-breakout3-develop-20261210.sqlite` | `59cd8d492f498a497c22ee4703ad294ae8c3aa47cb494b5d9ad6808634f7253e` (integrity `ok`, six groups) |

`inspect` reproduced the sealed report from a fresh process. The [independent Python recount](../research/verify_btc_dip_opportunities.py) reproduced all six block counts. The [independent ledger replay](../research/verify_btc_relief_development.py), extended to this family, matched both schedules, all six candidate and benchmark ledgers, both matched allocations, all four worker request hashes and every scenario verdict. It still verifies the June–August relief trial. The 44 engine files at freeze are under `engine-sources/`.

```powershell
$dir = 'data/funding-evidence/btc-stage-a-breakout3-20260301'
$plan = 'c3e75e4051176e3da8501a82d2e6d75ea800e5e9849987f87532ec0cffe0984c'
python -B research/verify_btc_dip_opportunities.py $dir $plan 0d5b781971dec5581ce1939b26aab9fceb5e6f4c0f52e992a387862f34910869
python -B research/verify_btc_relief_development.py $dir $plan b4725a86a59f6c7a1ed8f4acadb0038eaea8d79ca1e2ca826e3a81d32143286a
```

The March–May tape is now a protected Stage A development interval, with two count-only looks and one scored trial. Item 41 remains open.

## Three-hour breakout rerun on an earlier window: did not replicate

The unchanged three-hour breakout family, with the same rules, policy and seed, was frozen for a fresh, earlier 90-day window: `[2025-11-26, 2026-02-24)` UTC. The window touches no registered admission or reservation. The plan's new `relatedTrials` field records the March–May trial `a203d5b7?` with its plan, preview and report hashes. That field is informational; this tape had no earlier look.

**Window choice.** The first attempt, December 1 to March 1, stopped as an incomplete candle bundle. One venue bucket at 2026-02-25 15:50 UTC reported a raw low of 47,510.9 against a range of 67,251–67,516. Its quote volume fell outside the bucket's own price range, so the collector refused it. The window was shifted earlier to exclude that bucket before any count or return was computed. The incomplete bundle is retained in `data/btc-roadmap/btc-5m-20251201-20260301-development/`.

**Corroboration.** Tardis has no Lighter index data before 2026-04-17. The [probe inventory](../data/funding-evidence/lighter-btc-index-probe-20251126-20260224/sources.json) pins the HTTP 400 response bodies for December 1, January 1 and February 1. The tape was built with `--index-days 0`. Its source manifest records `indexCorroboration: {days: 0, policyDays: 3}`, and its funding claim begins "uncorroborated public funding value". The public funding pages and candle clock themselves verified for all 2,160 hours.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 |
| --- | ---: | ---: | ---: | ---: |
| Three-hour breakout with funding relief | 29 | 32 | 28 | 3/3 |
| Price-only control | 50 | 58 | 59 | 3/3 |

The count budget passed, so the plan went through `develop` against the operational registry, after a SQLite backup (integrity `ok`, seven groups, SHA-256 `09b6a8c58aee632ce6d295b5fe10d800fa7dbb8a90a5846a72c9ce3f95b568da`). It became trial `ca3c752a-7bf7-eede-0054-c2a2fd27ae8c`, registry sequence 8. **Both rules lost money at every cost and broke the 12% drawdown limit; parked.**

| Rule (continuous 90 days) | Cost per side | Closed cycles | vs cash | vs matched benchmark | Marked drawdown |
| --- | ---: | ---: | ---: | ---: | ---: |
| Breakout with funding relief | 2 bps | 93 | −8.96% | −5.51% | 16.04% |
| | 5 bps | 93 | −13.42% | −9.96% | 18.74% |
| | 10 bps | 93 | −20.37% | −16.90% | 23.10% |
| Price-only control | 5 bps | 172 | −21.83% | −15.43% | 24.88% |

All four 5-bps worker verdicts were `not-promoted: drawdown-limit`. On March–May the same rule earned +4.67% against cash at 5 bps with inconclusive intervals. Here it lost 13.42%. Read together, the two windows do not support an edge; the earlier positive result is consistent with noise within its wide interval. As before, the funding-filtered variant did less badly than its control.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-breakout3-replication-20251126/plan.json` | `cfcebc7ffffd6df5b63cddc357b90d7ebcc4b80307ef7269a9db93af3a600420` |
| Opportunity preview | same directory, `opportunities.json` | `d3ecd250c8ed38de3d58f967436f34d5db44bbff60a54070988697f394c8742f` |
| Sealed development report | same directory, `development-report.json` | `8f54abd60a05599206ae19567de8a94f7d2ee89bedcfc5c93c78896585db443c` |
| Candle manifest | `data/btc-roadmap/btc-5m-20251126-20260224-development/manifest.json` | `68f37887a0bd939d6843c8aef1b89271c5d26ebea3af04100ee9b0ddd4f48a7f` |
| Funding coverage | `data/funding-evidence/stage-a-development-20251126-20260224/coverage.json` | `75f3a65d4486bdcf8fc3d29c5f02dffae1b6065bc108a68563a462687c899d34` |
| Tape / source | `data/funding-evidence/btc-stage-a-development-tape-20251126-20260224/` | `42ed6021b7658d7eee2f1d1a466119616098d6002343eba946c34833e55d7fbe` / `f267afe24b8fc47beeeaeb114e3af6560b99d56b70eed264e4918627a43a1bdd` |

The candle verifier re-checked all 52 pages, and the coverage verifier matched all 2,160 funding hours. The tape rebuilt byte for byte, `check-development` and `inspect` passed, and the independent recount and [ledger replay](../research/verify_btc_relief_development.py) matched every count, ledger, worker request hash and verdict. The 44 engine files at freeze are under `engine-sources/`. The registry now holds eight groups, and November 26–February 24 is a protected Stage A development interval. Item 41 remains open.

## Range squeeze with funding relief: parked after development scoring (August–November 2025 tape)

This is a fifth, distinct family, frozen and tested before any look at a new 90-day window: `[2025-08-28, 2025-11-26)` UTC. The window ends at the start of the protected November–February interval and overlaps no admission or reservation. The candle bundle was sealed with all 25,920 buckets, and all 2,160 funding hours matched the candle clock. Tardis has no Lighter index data for September, October or November 2025. The [probe inventory](../data/funding-evidence/lighter-btc-index-probe-20250828-20251126/sources.json) pins the three HTTP 400 responses, and the tape was built with the labeled `--index-days 0` mode. One diagnostic stands out: the largest gap between the funding-implied index and the trade open was 57.063 bps, against a median of 1.961 bps.

The [rule](../src/btc-stage-a-hypotheses.ts) decides at each hourly close. A flat target turns long when two things hold. First, the six prior hours spanned at most 40% of the 24 prior hours' high-low range. Second, this close is above the previous close. In short, an up-close out of a compressed market. The funding variant adds the same no-worse-than-median funding condition as the earlier funding variants. The position is held for three opens, the exit consumes its close, and warmup is 24 hours. The price-only control drops the funding condition. `relatedTrials` records the three earlier trials that used the same funding condition and hold: sequences 6, 7 and 8.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 |
| --- | ---: | ---: | ---: | ---: |
| Squeeze with funding relief | 25 | 31 | 43 | 3/3 (at 75%: 1/3) |
| Price-only control | 53 | 62 | 61 | 3/3 |

The count budget passed, the first block exactly at the floor. The registry was backed up (integrity `ok`, eight groups, SHA-256 `893822eb386df1fc75793dbc0bd63c4e5568541a535a98daf7d42294fd7062fc`) and the plan went through `develop`. It became trial `ef210e5a-fcb6-6a91-6d8e-8ac6840e4a20`, registry sequence 9. **Both rules lost money at every cost and broke the 12% drawdown limit; parked.**

| Rule (continuous 90 days) | Cost per side | Closed cycles | vs cash | vs matched benchmark | Marked drawdown |
| --- | ---: | ---: | ---: | ---: | ---: |
| Squeeze with funding relief | 2 bps | 104 | −11.89% | −8.67% | 15.97% |
| | 5 bps | 104 | −16.71% | −13.47% | 18.74% |
| | 10 bps | 104 | −24.15% | −20.90% | 25.25% |
| Price-only control | 5 bps | 184 | −27.60% | −21.87% | 30.00% |

All four 5-bps worker verdicts were `not-promoted: drawdown-limit`. For the fourth time, the funding-filtered variant lost less than its price-only control. But none of the four funding variants has survived the frozen gates, and three of them lost money even at 2 bps.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-squeeze-20250828/plan.json` | `c1eb5737a1aeec8180f1ddd5e8993141cb0afc20f9da09611454b5f7897651f9` |
| Opportunity preview | same directory, `opportunities.json` | `622fba875f0a984c1e4026a4cd90efff5d1997bbb8a27f5ee0c184bc0ac797b1` |
| Sealed development report | same directory, `development-report.json` | `80c838db1dd744e31044c5557b6bc8f90be4cd10bd8d7b8578b408c3f2f347b7` |
| Candle manifest | `data/btc-roadmap/btc-5m-20250828-20251126-development/manifest.json` | `b325b532876d3643ebeccaa4c9e7fcaf2966a948c11a60d63aa096aed7c5b03e` |
| Funding coverage | `data/funding-evidence/stage-a-development-20250828-20251126/coverage.json` | `c57c27419b1cc5dc3012bf536267fa4940619b5fbbeec7d341a2d983ad7143c1` |
| Tape / source | `data/funding-evidence/btc-stage-a-development-tape-20250828-20251126/` | `1210b72cb1947996bbc46bef591868073c85c53a7890ea6e8635fcf0bfa41a3e` / `b36af2cd27c30d1dae7d6fe91218dc470f3f9fed7a0592081d862130ea4fe3fd` |

The tape rebuilt byte for byte, and `check-development` and `inspect` passed. The independent recount and [ledger replay](../research/verify_btc_relief_development.py), extended to this family, matched every block count, all six ledgers, all four worker request hashes and every verdict. Both still verify the earlier families. Two [rule tests](../tests/btc-stage-a-hypotheses.test.ts) cover the exact 40% boundary, the up-close requirement, the median condition and prefix stability. The 44 engine files are under `engine-sources/`. The registry now holds nine groups. Item 41 remains open.

## Strong close with funding relief: parked after development scoring (May–August 2025 tape)

This is a sixth family, frozen and unit-tested before any look at `[2025-05-30, 2025-08-28)` UTC. That window ends at the start of the protected August–November 2025 interval and overlaps no admission or reservation. The public candle bundle was sealed with all 25,920 buckets, all 2,160 funding hours matched the candle clock, and the candle verifier re-read all 52 pages. Tardis returned HTTP 400 for June 1, July 1 and August 1, 2025. Those responses are pinned in the [probe inventory](../data/funding-evidence/lighter-btc-index-probe-20250530-20250828/sources.json), and the tape uses the labeled `--index-days 0` mode.

The [rule](../src/btc-stage-a-hypotheses.ts) decides at each hourly close. A flat target turns long when two things hold. First, the close is in the top fifth of the hour's own high-low range. Second, that range is at least the exact median range of the 24 prior hours. In short, a wide hour that closes near its high. The funding variant adds the same no-worse-than-median funding condition. The position is held for three opens, the exit consumes its close, and warmup is 24 hours. The price-only control drops the funding condition. `relatedTrials` records sequences 6 to 9.

| Rule | Days 1–30 | Days 31–60 | Days 61–90 | Blocks at or above 25 | At 75% completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Strong close with funding relief | 38 | 39 | 43 | 3/3 | 3/3 |
| Price-only control | 60 | 63 | 65 | 3/3 | 3/3 |

This was the first funding variant to clear the count budget even at 75% completion. After a registry backup (integrity `ok`, nine groups, SHA-256 `598d9ba64ccac2cb422d1b6a2fb09f6a8b76a6bfed3641b7cb5db4a2c061a023`), it went through `develop` as trial `163b7701-a2c3-e058-17bd-2d34d5504f91`, registry sequence 10. **Both rules lost money after costs; parked.**

| Rule (continuous 90 days) | Cost per side | Closed cycles | vs cash | vs matched benchmark | Marked drawdown |
| --- | ---: | ---: | ---: | ---: | ---: |
| Strong close with funding relief | 2 bps | 123 | −0.69% | −1.28% | 7.29% |
| | 5 bps | 123 | −7.07% | −7.65% | 11.16% |
| | 10 bps | 123 | −16.80% | −17.37% | 18.02% |
| Price-only control | 2 bps | 193 | +0.74% | −0.19% | 7.20% |
| | 5 bps | 193 | −9.28% | −10.19% | 11.36% |

At 5 bps, the hypothesis's drawdown stayed within the 12% limit. Its worker intervals overlapped the floor, but the point results were negative. The control's 14-day interval fell entirely below the floor (`effect-below-floor`). Before costs both rules are close to flat. Moving from 2 to 5 bps cost the hypothesis 6.38% over 123 round trips, about 5.2 bps of capital each. At 90% allocation that matches the extra 6 bps of round-trip cost.

**Campaign tally.** Seven Lighter plans, covering six rule families, have now been frozen across five disjoint 90-day development windows. Two parked on trade counts; the other five were scored and parked. The three-hour breakout was scored twice, on March–May and November–February. Each window holds one scored trial, and June–August and March–May also hold one parked count preview each. Each trial used its own two-member correction. That controls error only within a trial. A later plan can now declare the [campaign-level attempt count](BTC_TRIAL_STATISTICS.md#campaign-level-attempt-count-item-43) for these looks.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Frozen plan | `data/funding-evidence/btc-stage-a-strong-close-20250530/plan.json` | `acc9e56ac029663ff75102372b425f1d34bfa26fd817762233c0ff6594efee5b` |
| Opportunity preview | same directory, `opportunities.json` | `1d0cf325689e466fce3812e5afd82e5e1a753a73eaea98a8c739b79f9dd3a99f` |
| Sealed development report | same directory, `development-report.json` | `3e1ac7b2865353eebd5b2ac02d424fbd0c1991875e55a1fddee18077ef186ded` |
| Candle manifest | `data/btc-roadmap/btc-5m-20250530-20250828-development/manifest.json` | `4317f5f54cb013c1af8e2a427abbd587dd7bab8cd81d5a15bc71985b3c86342f` |
| Funding coverage | `data/funding-evidence/stage-a-development-20250530-20250828/coverage.json` | `3ad74506198db5e1648527ad4fca09df8decd8c35c9f55907390add366112542` |
| Tape / source | `data/funding-evidence/btc-stage-a-development-tape-20250530-20250828/` | `6bd93e6cc93707e2a084c101f58cdda0221698067718920ae42bc66a06d7774a` / `0979509691c6cc9819197949f1c08bc48b2ccf428765f5389a1bdc876338dbd5` |

The tape rebuilt byte for byte, and `check-development` and `inspect` passed. The independent recount and [ledger replay](../research/verify_btc_relief_development.py) matched every block count, all six ledgers, all four worker request hashes and every verdict. Both still verify the squeeze trial. Two [rule tests](../tests/btc-stage-a-hypotheses.test.ts) cover the exact 80% close boundary, the exact range median, the funding condition and prefix stability. The 44 engine files are under `engine-sources/`. The registry now holds ten groups. Item 41 remains open.
