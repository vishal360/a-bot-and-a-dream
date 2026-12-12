# BTC paired trial statistics

The research evaluator can use `research/btc_trial_statistics.py` to calculate paired uncertainty over already reconciled equity. It uses `arch` stationary block bootstrap with a declared seed and the same block selections for both benchmarks. The statistics process accepts no paths, market credentials, order tools, trial database or holdout authority. A frozen entry point must admit the trial before invoking it on real data.

Run it with the dependencies in `research/requirements.txt`. Send one UTF-8 JSON object on standard input and read one JSON object on standard output. An invalid request exits 2 and emits no result on standard output. An eligible series produces `estimated`. A series below the declared sample or trade minimum produces `inconclusive` with reason codes and null intervals. Both are calculation outcomes and require the caller's own decision policy.

The request fields are `schema` (`algory-btc-trial-statistics-v1`), `capitalMicros`, `periodMs`, `closedRoundTrips`, `bootstrap` and `points`. Bootstrap fields are `confidenceBps`, `meanBlockPeriods`, `replications`, `seed`, `minimumPeriods` and `minimumTrades`. Freeze these before seeing results. Each point has `timeMs`, `candidateMicros`, `flatMicros` and `fundedHoldMicros`, all integers. Provide a starting point before any fills with identical initial capital across all three series, followed by aligned, chronological points at exactly the declared cadence. Flat remains constant. Use the same accounting and mark policy for candidate and funded benchmark. Refuse missing or stale marks at the caller. The process refuses null values or gaps.

The evaluator adapter checks the complete hourly grid and equal starting cash through warmup. It sends the shared `scoringStartMs` cash point as the first worker point. The next point supplies the first paired return. The adapter refuses a grid without an executable scoring interval.

The reported intervals describe the mean paired per-period change in equity, normalized by initial capital. The result also records exact common-window excess in quote micros as decimal strings, bootstrap settings, count and exact input SHA-256. Persist the report and bind worker code and dependencies into the evaluation identity. Portfolio approvals, economic rejection thresholds and multiplicity remain in the trial protocol.

`src/btc-trial-decision.ts` implements the per-scenario rule using the verified paired statistics. It reconciles the worker's sample counts and terminal excess with the common equity grid and computes peak-to-trough drawdown in quote micros. Each total excess floor in quote micros is divided by initial capital and the number of periods to match the worker's interval units. Both lower bounds must clear their floors strictly. An upper bound strictly below either floor or excessive drawdown prevents promotion. Ties are inconclusive. Invalid data, unavailable evaluation and insufficient sample have separate outcomes.

Run `bun scripts/btc-evaluator-smoke.ts --decision` to exercise the Standard and adverse synthetic cases through the actual Python worker and decision rule, with illustrative fixture thresholds. Both cases were inconclusive because their intervals crossed the floors.

### Mandatory scenario rehearsal

Run `bun scripts/btc-evaluator-smoke.ts --stress-rehearsal` with the pinned Python environment. It evaluates regular Standard IOC plus three one-variable changes over the same synthetic bars, depth, funding and hourly grid. Delay increases from 300 to 700 ms, the fee comparison uses the published Plus taker rate of 0.5 bps, and the depth stress allows only one price level. The synthetic book has two levels so the depth cap changes fills. The CLI verifies each worker response against the exact request hash, includes the per-scenario decisions, and requires all four to pass. An invalid or unavailable scenario prevents an economic verdict. A completed failure is a veto. Remaining uncertainty is reported as inconclusive. [Fee schedule](https://docs.lighter.xyz/trading/trading-fees)

The December 2 Windows rehearsal returned inconclusive across all four cases, with 36 periods and one round trip each. The base and stress measurements share a window and cannot be counted as independent evidence. The rehearsal uses illustrative economic thresholds. Binding measured parameters, preregistered stress thresholds and joint resampling to the one-use registry is still required for a real trial.

`bun test ./tests/btc-preflight-binding.test.ts` also exercises a separate freeze-to-seal rehearsal. It uses a temporary registry, fixture gate references, a simulated clock, and synthetic candle, depth and funding rows. It checks the plan commitment before registration, refusal of early admission, exact inputs and committed scenarios after admission, hash-bound result sealing, database reopen, idempotent resealing, conflict refusal and one-use enforcement. The runner rejects a stats response for different input bytes, a different bootstrap plan, an unsupported statistic or sample reasons inconsistent with the inputs. Missing observations, invalid responses and unavailable workers are distinct outcomes. The fixture's capture metadata carries no coverage or funding attestation.

To exercise the registered fixture with the actual worker, point `ALGORY_RESEARCH_PYTHON` at a Python environment with `research/requirements.txt` installed and run the following. On December 3 the Python worker returned estimates for all four scenarios, with the combined result **inconclusive** under the committed fixture thresholds.

```powershell
$env:ALGORY_VERIFY_REAL_BTC_WORKER = '1'
bun test ./tests/btc-preflight-binding.test.ts -t 'synthetic freeze'
```

### Isolated one-use runner

`src/btc-holdout-rehearsal.ts` exclusively creates a temporary registry and result directory. It verifies the current engine and rederives the pinned candle, depth, metadata and funding lineage before atomically consuming the registration through the existing registry API. It derives the registry funding reference from the same private bytes the evaluator reads. Only the winning admission starts the worker. It flushes a full result to disk, publishes it exclusively, then seals the exact artifact SHA-256 and outcome in SQLite. A read-only inspection opens a fresh connection and compares the result with the registered plan, window, input digests, and terminal seal. An interrupted, unsealed trial stays consumed. Its artifacts remain unsealed evidence, and inspection never reruns the worker.

The integration test rejected early admission and a mismatched lineage pin, raced two submissions, saw only four worker calls, reopened the registry and rejected an edited result. Run `bun test ./tests/btc-preflight-binding.test.ts -t 'raw source lineage passes'` with `ALGORY_VERIFY_REAL_BTC_WORKER=1` to verify the same path using the Python worker. This ran successfully on Windows on December 3. The synthetic report grants neither promotion nor orders. Production admission still needs independently verified prospective custody, continuous execution evidence, corroborated account settlement, and review of the real entry point.

The production entry now applies those checks and verifies an offline operator signature before admission. The admission test exercises unsigned drafting, signature rejection, expiry, four real worker scenarios, one-use refusal and sealed readback in a temporary registry. [Production one-use runner](BTC_HOLDOUT_RUNNER.md)

Inspect a retained rehearsal with a separate process and a read-only SQLite connection.

```powershell
bun scripts/inspect-btc-holdout-rehearsal.ts <rehearsal-directory> <registration-id>
```

Exit 0 reports a verified artifact, exit 1 reports a registration without a sealed result, and exit 2 reports invalid input or an unreproducible artifact. The integration test checks the separate process both before and after editing the artifact.

`bun run scripts/btc-evaluator-smoke.ts --statistics` exercises the Standard and Standard adverse fixtures from the repository root. Both have zero modeled fees. The adverse case widens the spread and increases modeled delay. Add `--fee-matrix` to evaluate all 10 public rates with the same base execution inputs. The output records each tier’s published taker delay separately. Set `ALGORY_RESEARCH_PYTHON` to the Python executable with the research dependencies installed if the default `python` is a different environment. The bridge checks each lane against the same UTC hourly grid and returns explicit missing-mark reasons before sending complete series to Python. [Lighter trading fees](https://docs.lighter.xyz/trading/trading-fees)

Install `research/requirements-reporting.txt` to enable the descriptive QuantStats export. Run `bun run scripts/btc-evaluator-smoke.ts --quantstats` for both fixtures, or pass `--quantstats` to the Python worker for validated input you already have. The JSON section reports compounded return, sampled peak-to-trough drawdown, and exact quote-micro changes for candidate, flat and funded hold on the same grid. Each QuantStats result is independently reconciled against the input equity. Nonpositive valuations or a missing return interval make this section inconclusive. The export takes no benchmark ticker or external data. [QuantStats methodology](https://github.com/ranaroussi/quantstats#available-methods)

```powershell
python -m unittest discover -s research -p test_btc_trial_statistics.py
```

## Fixed-exposure benchmark rehearsal

The December 5 synthetic rehearsal used the real paired statistics worker on 720 hourly changes per case. It compared the current cash and fully funded pair against cash and an initially 25% funded mix. The same bootstrap settings and synthetic candidate were used for both comparisons. The check asks whether both lower bounds exceed zero. This is a benchmark design test with stipulated BTC exposure and trade counts.

| Synthetic case | Cash plus fully funded | Cash plus fixed exposure mix |
| --- | --- | --- |
| Rally, 25% exposure, positive residual | Fails funded comparison | Clears both |
| Rally, 25% exposure, no residual | Fails funded comparison | Fails matched comparison |
| Rally, 50% exposure, no residual | Fails funded comparison | Clears both from higher BTC exposure alone |
| Selloff, 25% exposure, positive residual | Fails cash comparison | Fails cash comparison |
| Positive residual with 24 of 25 required cycles | Inconclusive | Inconclusive |

For a fresh candidate, pin any reference exposure using development inputs and specify an exposure-drift rule before confirmation. Measure executed notional exposure on the same causal time grid as the reference. Treat an exposure mismatch beyond the preregistered tolerance as inconclusive. Keep cash, fully funded BTC and the matched reference visible. Validate false positives, power and the limits of any shifted schedule null before using the design for promotion. In particular, a fixed mix can still miss differences in conditional exposure across market regimes. The current scored admission policy continues to use the committed benchmarks and floors.

Run with the Python environment from `research/requirements.txt`.

```powershell
python -B research/btc_benchmark_rehearsal.py
python -B -m unittest discover -s research -p 'test_btc_benchmark_rehearsal.py'
```

### Item 43: continuous benchmark exposure

The [parked development trial](BTC_FUNDED_DEVELOPMENT.md#item-43-exposure-of-the-fixed-benchmark-through-time) had full-period mean exposure differences of 11.1 and 16.8 bps, but the fixed benchmark exceeded failed auction by 224.5 bps of equity in the middle 30 days. No matching tolerance was selected. The [attempt-scope audit](BTC_FUNDED_DEVELOPMENT.md#item-43-which-attempts-the-intervals-cover) matched all four 5-bps requests to the two frozen configurations. The correction excluded the earlier Lighter boundary screen and its retry on the same candle sample. Both accounting paths ran continuously across all 2,160 hourly opens; neither candidate was promoted.

### Equal mean exposure, different exposure by regime (item 43)

The earlier equal-exposure null held exposure constant every hour; its false pass required a mismatch in *average* exposure. This additional known-answer fixture keeps average exposure identical. For each of 30 synthetic days, the candidate takes 50% of the funded change in hours 0-11 and 0% in hours 12-23. Both the fixed 25% mix and the candidate therefore average exactly 2,500 bps across 720 hours. The conditional control is fixed in advance at 50%/0% by the same clock. The interval's start hour determines the label before its change is applied. Funded changes average +40,000 / -24,000 quote micros in the two regimes, with alternating +48,000 / -48,000 shocks in both. Neither label reveals the sign. The candidate earns its prescribed exposure times that change, with zero added residual each hour.

| Comparator | Candidate excess (quote micros) | Mean hourly excess (bps of initial capital) | Paired 95% interval (bps/hour) |
| --- | ---: | ---: | ---: |
| Cash (identical in both runs) | +7,200,000 | 1.000 | [0.92415, 1.07365] |
| Fixed 25% mix | +5,760,000 | 0.800 | [0.77693, 0.82251] |
| Predeclared conditional control | 0 | 0 | [0, 0] |

Only the fixed mix clears the rehearsal's strict rule that **both** cash and comparator lower bounds exceed zero. Its excess is entirely explained by holding more exposure in the higher-drift regime. Both comparisons use the same candidate, grid, 30 synthetic long/flat cycles, and real paired worker (Python 3.11.9, arch 8.0.0, NumPy 2.4.6). The worker resamples paired hourly changes with the same stationary-block schedule: mean block 24 hours, 500 replications, seed 1429675; floors 720 periods and 25 cycles.

The exact zero is a construction check: the conditional control specifies the known exposure, without estimating it from candidate PnL. Exposure means sensitivity to a unit funded change relative to initial capital, not measured executed notional. This one deterministic path models no fills, fees or funding settlements; it does not estimate a false-pass rate, power, or the value of timing a real market regime. Item 43 remains open for real benchmark design and family correction. No scored policy changed.

Reproduce the JSON receipt (including both worker input SHA-256s and unrounded intervals) and its regression tests from the repository root. The local receipt is `data/btc-regime-exposure-rehearsal.json`.

```powershell
$py = 'data/btc-statistics-test-env/Scripts/python.exe'
& $py -B research/btc_regime_exposure_rehearsal.py
& $py -B -m unittest discover -s research -p 'test_btc_regime_exposure_rehearsal.py'
```

### Synthetic false-pass frequency and detection power (item 43)

The [plan](../research/item43_synthetic_power_plan.json) fixed 200 independent synthetic families, all seeds, three effect sizes, two benchmarks and the family decision before running the paired worker. In each 720-hour path both members take 50% funded exposure in the first half of each day and none in the second. They share market shocks and have separate, serially dependent residuals during exposed hours. B always has zero residual edge in expectation; A's mean residual edge per hour is set by the scenario. The same paths and bootstrap draws are reused across scenarios, so the rows cannot be pooled as independent trials.

| Control | A's mean effect (bps/hour of initial capital) | Event counted | Families | Rate (95% Wilson interval) |
| --- | ---: | --- | ---: | ---: |
| Conditional exposure | 0 | Either zero-edge member passes | 12/200 | 6.0% (3.5-10.2%) |
| Conditional exposure | 0.2 | A detected | 47/200 | 23.5% (18.2-29.8%) |
| Conditional exposure | 0.6 | A detected | 187/200 | 93.5% (89.2-96.2%) |
| Fixed 25% exposure | 0 | Either zero-edge member passes | 200/200 | 100% (98.1-100%) |

The family target was 5% one-sided. Bonferroni across the two members gives a 2.5% lower tail per member (the existing worker's two-sided 95% interval). A pass requires both lower bounds, against cash and against the selected benchmark, to exceed zero. The fixed mix is a separate misspecification diagnostic. Its 100% null pass rate concerns claims of residual edge; the timing exposure itself really does beat that mismatched benchmark in these paths. Under the conditional null A passed 9 times and B 3 times. The B-only passes are not detections of A. The worker used 500 stationary bootstrap replications per evaluation with a 24-hour mean block length. All 1,600 worker evaluations are represented in the receipt.

The intervals in the table measure Monte Carlo uncertainty across families. The 6% estimate does not establish a violation of the nominal 5% target or certify control of it. The smaller effect frequently went undetected. These rates depend on this noise process, exposure schedule, horizon and two-member family. They do not estimate market power or cover a larger adaptive search. The known-edge increments are stipulated synthetic equity changes, not trades net of measured venue costs. No production threshold, benchmark or trial was changed.

**Verification.** Plan SHA-256 (LF): `dabab4ce8a129e53b8cc25522f227d4fcfa9bdc0e6b9b4c0c351dfcdaf87c45e`. [Full receipt](../data/item43-synthetic-power-v1.json) SHA-256: `5ea31411c9820fed6e0f7d08f0d1361e4d3ccc806698b109ca43067591f7065d`. It retains each member's lower bounds and the worker versions. Runs with six and four processes produced identical bytes; an independently constructed path matched the worker JSON CLI. From the repository root, supply a **new** output filename:

```powershell
$py = 'data/btc-statistics-test-env/Scripts/python.exe'
& $py -B research/item43_synthetic_power.py data/item43-power-replay.json --jobs 4
& $py -B -m unittest discover -s research -p test_item43_synthetic_power.py -v
```

### Dependence and family size stress test (item 43)

The [frozen factorial plan](../research/item43_dependence_family_plan.json) varied the number of hourly innovations in each moving sum and the number of candidates in the search. All four cells used the same 200 seeds, matched time-of-day exposure and 720-hour horizon. A 27-sign sum scaled by 8,000 has the same active-hour variance as a 3-sign sum scaled by 24,000; the former shares shocks over longer lags. The plan held the worker's 24-hour average block length and 500 bootstrap replications fixed. One-sided Bonferroni cutoffs were 2.5% per candidate for two and 1.25% for four. These correspond to just 12.5 and 6.25 expected draws per lower tail. The primary two-member, short-noise baseline is reused from its pinned receipt. All other cells are newly computed.

Each cell below reports events out of 200 independent families; parentheses give marginal 95% Wilson intervals for the rate. Power counts detection of A, the only member with a stipulated edge. Effects are average bps/hour of initial capital.

| Noise sum | Candidates | Global-null family false pass | Detect 0.2 bps/hour | Detect 0.6 bps/hour |
| --- | ---: | ---: | ---: | ---: |
| 3 hours | 2 | 12 (3.5–10.2%) | 47 (18.2–29.8%) | 187 (89.2–96.2%) |
| 3 hours | 4 | 21 (7.0–15.5%) | 34 (12.4–22.8%) | 181 (85.6–93.8%) |
| 27 hours | 2 | 17 (5.4–13.2%) | 29 (10.3–20.0%) | 93 (39.7–53.4%) |
| 27 hours | 4 | 27 (9.4–18.9%) | 19 (6.2–14.4%) | 82 (34.4–47.9%) |

At four candidates, extending dependence raised observed family false passes by 3 percentage points and reduced detection of the larger edge by 49.5 points. At 27 hours, expanding from two candidates to four raised observed false passes by 5 points and reduced that detection rate by 5.5 points. Comparisons reuse the same paths; these are descriptive paired changes. In the combined stress case the estimated family false-pass rate was 13.5%, with the marginal interval entirely above the nominal 5%. The correction did not deliver nominal calibration for this simulated process with these worker settings. The study does not isolate the contributions of finite tail resolution and the worker's block bootstrap, and does not select a replacement cutoff.

The [receipt](../data/item43-dependence-family-v2.json) contains 3,200 new evaluations plus the 800 reused baseline lower-bound pairs. Four- and eight-process runs produced identical bytes (SHA-256 `d36e310836e732f6cb63b6affc710652117b53e87a5beca43efb628812dcbc31`). All 12 counts were independently recomputed; an independently constructed four-member, 27-hour null path reproduced the final family's D bounds via the JSON worker CLI. Reproduce with a new output path:

```powershell
& data/btc-statistics-test-env/Scripts/python.exe -B research/item43_dependence_family.py data/item43-dependence-family-replay.json --jobs 4
```

### Bootstrap replication and block-length sensitivity (item 43)

On 200 fresh synthetic families, all four settings exceeded the nominal 5% family false-pass rate. The [plan](../research/item43_bootstrap_sensitivity_plan.json) was pinned before the run. It held the 27-hour residual sum, four candidates, time-of-day exposure control, 720-hour horizon and both one-sided decision hurdles fixed. Bonferroni gives a 1.25% lower tail per candidate, or 6.25 versus 25 expected bootstrap draws in that tail at 500 versus 2,000 replications. The 24-hour/500 cell below uses fresh seeds, not the earlier stress receipt.

| Mean block | Replications | Any false pass under null | Detect A at 0.2 bps/hour | Detect A at 0.6 bps/hour |
| ---: | ---: | ---: | ---: | ---: |
| 24 hours | 500 | 35/200 (17.5%) | 20/200 (10.0%) | 79/200 (39.5%) |
| 24 hours | 2,000 | 29/200 (14.5%) | 22/200 (11.0%) | 77/200 (38.5%) |
| 72 hours | 500 | 31/200 (15.5%) | 20/200 (10.0%) | 85/200 (42.5%) |
| 72 hours | 2,000 | 31/200 (15.5%) | 18/200 (9.0%) | 84/200 (42.0%) |

With paths held fixed, increasing replication at 24 hours removed six null passes and added none. At 72 hours it removed two and added two: equal counts masked four changes of verdict. Lengthening blocks reduced the false-pass rate by 2 percentage points at 500 draws but increased it by 1 point at 2,000. The descriptive interaction (replication effect at 72 minus that at 24 hours) was +3 points for null passes, -2 for smaller-edge detection and +0.5 for larger-edge detection. The receipt records gains and losses for every one-factor comparison. These are paired comparisons, not independent samples.

The marginal Wilson 95% intervals for the four null rates were 12.9–23.4%, 10.3–20.0%, 11.1–21.2% and 11.1–21.2%, respectively. More draws improved tail resolution; neither change yielded nominal calibration in this synthetic setting. These measurements do not select production settings, evaluate other data-generating processes or measure actual BTC strategy power.

[Full receipt](../data/item43-bootstrap-sensitivity-v3.json), SHA-256 `5f9c4c4e16affaca1ab8979404a043d4b1e48c04f8943b4b5a0827b46b78b479`: 4,800 new worker evaluations, both lower bounds for every evaluation, marginal Wilson intervals and paired contrasts. Reproduce from the repository root with a new output path:

```powershell
& data/btc-statistics-test-env/Scripts/python.exe -B research/item43_bootstrap_sensitivity.py data/item43-bootstrap-sensitivity-replay.json --jobs 4
```

### Shared-candle campaign null (item 43)

The [frozen simulation plan](../research/item43_campaign_null_plan.json) compares the registered Lighter boundary screen (sequence 2, retried as 3) and the funded family (sequence 4) on the same 90-day synthetic market. Each five-minute move was equally likely to be positive or negative, with zero expected price change and zero funding. Both volatility settings used the same 1,024 seeds; the settings are reported separately. The retry reused the same decision. The shifted control and cost scenarios were not additional candidates.

| Five-minute move | Neither passed | Earlier screen alone | Funded family alone | Both | Any screen passed | Increase over funded family, percentage points (95% Wilson interval) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 bps | 1,017 | 0 | 7 | 0 | 7/1,024 (0.684%) | 0.000 [0.000, 0.374] |
| 60 bps | 1,020 | 1 | 3 | 0 | 4/1,024 (0.391%) | 0.098 [0.017, 0.551] |

At 60 bps the only added pass was the descriptive boundary screen, at seed 13502268; both funded rules failed on that path. The campaign endpoint counts any registered screen clearing its own gate. The extra pass would not have qualified a funded strategy. The intervals quantify Monte Carlo sampling uncertainty for these fixed rules and null markets. They do not measure adaptive selection of the rules, bound errors under other market processes, or justify promotion.

[Path decisions and rates](../data/item43-shared-campaign-null/evidence.json), SHA-256 `469f8eb68873b9103a7bb7ec995dc837276a1a9572bf574ae1e164ab2dbcc340`. Independent readback reproduced all 2,048 path hashes, both paired tables and all Wilson intervals. The [original-engine checks](../data/item43-shared-campaign-null/synthetic-engine-readback.json) reproduced one passing example for each of the three rules, including the added screen pass. The [screen parity checks](../data/item43-shared-campaign-null/synthetic-screen-verdict-results.json) matched all 11 synthetic controls.

Verify the retained results from the repository root:

```powershell
data/btc-statistics-test-env/Scripts/python.exe -B research/verify_item43_campaign_null.py data/item43-shared-campaign-null/evidence.json 469f8eb68873b9103a7bb7ec995dc837276a1a9572bf574ae1e164ab2dbcc340
```

### Selecting on reused versus independent paths (item 43)

The [predeclared screen](../research/item43_selection_null_plan.json) ranks trend breadth and failed auction by ending equity after 5 bps per side on one synthetic 90-day path. It selects the higher score even if both lost money (ties go to trend breadth), then locks that rule for both evaluations. One evaluation reuses the screening path; the other uses an independently seeded path with the same volatility. Both apply the same 5- and 10-bps gates and the original two-rule confidence correction. This is a hypothetical selection procedure; it makes no assumption that the historical boundary screen selected these rules.

| Five-minute move | Reused path passed | Independent path passed | Both passed | Neither passed | Reuse minus independent (percentage points; conservative 95% interval) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 bps | 7/1,024 (0.684%) | 3/1,024 (0.293%) | 0 | 1,014 | +0.391 [-0.710, +1.473] |
| 60 bps | 4/1,024 (0.391%) | 0/1,024 (0.000%) | 0 | 1,020 | +0.391 [-0.341, +1.098] |

Trend breadth was selected on 676 paths at 20 bps and 616 at 60 bps; there were no ties. Reuse produced four more false passes per setting. The paired intervals include zero: neither the direction nor the size of an effect is established at this precision. The intervals combine exact binomial bounds on the two discordance probabilities. They describe sampling uncertainty within each simulated market. The settings share random directions and are not pooled.

The [per-path receipt](../data/item43-selection-null/evidence.json) retains both scores, the locked choice, both path hashes and both decisions for every pair. Its SHA-256 is `2b193ea89f0de68548098b105aa4d357e95e34efd98b9eb5d83aaa6b78f9bfbe`. Independent readback reproduced all 4,096 path hashes, checked all 2,048 choices against the recorded scores, and recomputed both paired tables and confidence intervals. The [pinned engine readback](../data/item43-selection-null/synthetic-engine-readback.json) matched both screening scores and both evaluation decisions for four pairs, including a reuse-only pass and an independent-only pass. Verify the receipt or reproduce it to a new output path:

```powershell
data/btc-statistics-test-env/Scripts/python.exe -B research/verify_item43_selection_null.py data/item43-selection-null/evidence.json --sha256 2b193ea89f0de68548098b105aa4d357e95e34efd98b9eb5d83aaa6b78f9bfbe
data/btc-statistics-test-env/Scripts/python.exe -B research/item43_selection_null.py "$env:TEMP/item43-selection-reproduction.json"
```

### Synthetic selection admission (item 43)

The [admission check](../src/btc-selection-admission.ts) uses a private in-memory registry. For the original fixture without window metadata, it reads all screen groups with the exact sample digest. It compares the declared members with the registered **trial ID and configuration ID**, including failed executions. Naming both rules is insufficient if a parameter variant is missing. The declaration fixes the ranking method (highest net equity at 5 bps) and tie break (first declared); successful admission records the ordered policy hash, census hash and candidate rows before any scoring.

| Rehearsal | Admission result |
| --- | --- |
| Declare both rules but omit `rule-a-16` | Refused; registry stayed at two groups. |
| Include all three configurations | Admitted; two screen records, one distinct attempt, three configurations. |

The failed original and its completed retry remain separate records. A retry counts once only when its explicit link resolves to an earlier attempt on the same sample and its registry evaluation hash matches, including candidates, parameters, inputs and engine. An unlinked execution counts separately. No scoring or historical registry access occurs. The windowed fixture below extends that check to different sample digests.

[Receipt](../data/item43-selection-admission/evidence.json), SHA-256 `a8fec40aa98156f3c474718e055de1566672e6cfa2b7d157c11bda0cfbd3a78b`. Reproduce with `bun scripts/rehearse-btc-selection-admission.ts`; run the omission, retry, and ordering controls with `bun test ./tests/btc-selection-admission.test.ts`.

### Overlapping synthetic windows (item 43)

The [fixture](../scripts/rehearse-btc-overlap-admission.ts) hashes three different slices of one synthetic price series. The target covers `[1000, 3000)` ms. The screen on `[2000, 4000)` shares observations at 2000 and 2500 ms with the target. Omitting its registered configuration refused admission and left the registry at three groups. Declaring both configurations succeeded and added one selection row. The screen on `[3000, 5000)` was correctly excluded: it touches the target at its exclusive endpoint, even though it overlaps the second screen.

Admission derives the target window from registered metadata. A caller cannot narrow it or fall back to exact-digest matching by omitting the window. Missing or contradictory window metadata blocks windowed admission. This establishes direct time overlap in a single synthetic series; it does not establish shared provenance across real feeds or quantify a false-pass rate.

[Per-window observations and admission receipt](../data/item43-overlap-admission/evidence.json), SHA-256 `df9f6882dbf3fe2c3d3326d3545d55583e5abb2e1c09587a528b0e94d2d6aad6`. Reproduce with `bun scripts/rehearse-btc-overlap-admission.ts`.

### Read-only development registry overlap (item 43)

A SQLite read transaction in read-only mode compared the four history-walkforward admissions through funded trial sequence 4. The target was Lighter BTC market 1, [2026-08-30 00:00, 2026-11-28 00:00) UTC. Sequence 1 (Binance, nine configuration rows) was disjoint. Sequences 2 and 3 (boundary screen and retry, six rows each) had **full**, not partial, time overlap with sequence 4 (two funded rules).

The three Lighter admissions have different registry input digests. Sequences 2 and 3 registered the five-minute candle file and its source manifest directly. Sequence 4 registered a different, derived tape; its pinned development source leads through a hashed coverage receipt to the **same candle and manifest hashes**. The sealed manifest identifies 25,920 unique five-minute buckets and zero missing buckets. These metadata establish common upstream prices. The boundary screens did not register corresponding funding or index inputs; there is no basis to count those observations as shared, or to infer identical scoring rows, fills, or independence from different tape hashes. No tape or confirmation file was opened.

A dry comparison of the funded family with the overlap policy leaves 12 prior (admission, configuration) rows uncovered. The failed screen and its linked retry registered the same six rule/control and cost IDs but have different engine and evaluation hashes; they do not meet the synthetic gate's exact-retry exemption. The 14 rows in the overlap represent eight distinct configuration IDs, **not** 14 independent hypotheses. There was no real partly overlapping or coincident-clock-only peer in this snapshot. Negative controls with absent or changed source identity on the same clock returned unresolved.

[Read-only audit](../research/audit_item43_registry_overlap.py) ? [Snapshot query, input pins and per-row receipt](../data/item43-registry-overlap/evidence.json). Run `python -B research/audit_item43_registry_overlap.py` from the repository root. The canonical LF receipt SHA-256 is `8ca207204bb4dbfb1b8fa95c8ce6341634a15cfdf48f6309b5cd5c7a636b53f6`. This is a retrospective membership check, not a new admission or statistical correction.

### Stage A development provenance (item 43)

The normal Stage A `freeze` accepts an optional proposal field, `priorConfigurations`: an array of unique `<prior trial UUID>/<configId>` strings. Omitting it declares no prior configurations. On Lighter, `develop` can read a local `development-coverage.json` whose exact bytes match `coverageReceiptSha256` in the pinned `development-source.json`. The receipt binds the BTC market, development window and five-minute candle count to the candle file and source manifest hashes. A derived tape hash alone cannot establish that two trials used the same candles.

Before inserting the development trial, the registry scans earlier `history-walkforward` admissions inside the same SQLite `BEGIN IMMEDIATE` transaction. It compares registered windows as half-open intervals, `[fromMs, toMs)`:

| Earlier admission | Development admission rule |
| --- | --- |
| Missing or invalid clock | Refuse: overlap cannot be ruled out. |
| Disjoint window, including a shared endpoint only | No declaration for that admission. |
| Overlapping Lighter boundary screen | Verify the registered candle and source manifest hashes against the receipt, including the candle count. Require every represented prior configuration by its trial-qualified ID, including configurations from failed executions. |
| Overlap with unresolved provenance | Refuse even if every prior ID was declared. |

The declaration must match the required IDs exactly: omissions and extras both block insertion. A linked rerun represents its earlier execution only if the registry verifies the same evaluation hash; repeating a configuration name is insufficient. The existing Stage A window non-reuse rule still applies across market labels. Declaring a prior configuration cannot authorize reuse of a protected Stage A window.

The pinned historical funded trial keeps its two-member correction. For the original provenance check, the 9 disposable SQLite admission tests and 5 end-to-end freeze/run tests passed, along with the 7 existing Stage A tests using the pinned statistics worker. In the omission, conflicting-manifest and altered-receipt cases the development tape was absent; each returned its specific admission error, left only the prior row on reopen, and wrote no report. The endpoint-adjacent control and the fully declared overlap both admitted and parked the synthetic flat strategy. See [registry tests](../tests/btc-development-provenance.test.ts) and [entry-point tests](../tests/btc-stage-a-provenance-entry.test.ts).

### Prior selectable choices in bootstrap confidence (item 43)

The [frozen synthetic plan](../research/item43_prior_adjustment_plan.json) allocates a 500-bps nominal error budget over selectable configurations: two-sided confidence in bps is `10000 - floor(500 / choices)`. Each screen can pass either trend breadth or failed auction. The prior screen invests 80% of available cash; the current one invests 90%. That gives **four** choices even though the signals are correlated. The explicitly linked, identical retry adds **zero**. A new execution is counted separately; a changed evaluation claiming to be a retry is refused. The 5-bps baseline and 10-bps stress must both pass; neither the two comparators nor the two block lengths are selectable.

The comparison uses 2,048 new synthetic price paths per five-minute step size, zero funding and no predictive signal. Every alternative sees the same market within a path. Both arms use the same ledger, drawdown and economic floors, 5,000 stationary-bootstrap draws and 7-/14-day blocks. Only the confidence level changes: 97.5% per configuration with each two-rule screen treated separately, or 98.75% with all four choices declared before the first screen.

| Five-minute move | Current screen: family-only ? adjusted | Any campaign pass: family-only ? adjusted from outset | Any campaign pass if only current screen tightens | Reduction from adjusting both screens, percentage points (exact 95% interval) |
| --- | ---: | ---: | ---: | ---: |
| 20 bps | 9 ? 6 | 9 ? 6 | 9 | 0.146 [0.030, 0.427] |
| 60 bps | 6 ? 2 | 9 ? 3 | 9 | 0.293 [0.108, 0.637] |

Counts are out of 2,048 per row; the two settings share random signs and are not pooled. No path gained a pass under stricter confidence. Because the two tests were nested on identical draws, the exact binomial interval for the proportion losing a campaign pass is also an interval for the paired reduction. It describes Monte Carlo uncertainty in these fixed nulls. The experiment neither bounds errors under other market processes nor measures the power lost against a real signal. Tightening only the current screen could not undo earlier passes.

[Per-path receipt](../data/item43-prior-adjustment/evidence.json), SHA-256 `49ac196e9b7eaba3e30d2d555ea8154ff81c72d316585ea4e275d31772e382e2`. Plan SHA-256: `9521897d64f81983d25d11ff1a54be3ecb8586b07e273a3edb66d9cf5c061a6d`. Reproduce the paired experiment with [the runner](../research/item43_prior_adjustment.py) and a new output path. To verify without running another campaign:

```powershell
data/btc-statistics-test-env/Scripts/python.exe -B research/test_item43_prior_adjustment.py
data/btc-statistics-test-env/Scripts/python.exe -B research/verify_item43_prior_adjustment.py data/item43-prior-adjustment/evidence.json 49ac196e9b7eaba3e30d2d555ea8154ff81c72d316585ea4e275d31772e382e2
```

Independent verification regenerated all 4,096 path hashes and both paired summaries. For seed 29458001 at 20 bps, the pinned statistics worker confirmed the earlier trend rule passed at 97.5% and failed at 98.75%. The four accounting tests passed, including changed-retry refusal and counting an unlinked execution separately.

The two prior selectable configurations are a synthetic design choice; the historical registry's 12 earlier rows are not evidence for that denominator. The pinned historical engine used two choices (9750 bps); the parked verdicts stand.

### Prospective Stage A worker confidence (item 43)

For a new Stage A plan, the denominator is the **full frozen family size plus the number of verified prior selectable configurations**. The registry checks two declarations for shared-candle overlaps:

- `priorConfigurations` must identify every represented configuration in every role, including controls and diagnostics. IDs are qualified by the original execution: a verified, linked exact retry adds no choices; a separate execution counts even if its configuration names repeat.
- `priorSelectableConfigurations` may name the exact subset eligible for selection. If omitted, the plan counts all of `priorConfigurations`. The registry verifies the subset against each earlier screen's frozen `selectableConfigIds`; if the screen lacks that list, all its configurations count as selectable. A control can be excluded from the denominator only when the screen's declaration supports that exclusion. Omissions or extras in either declaration block admission.

Before scoring, Stage A validates the denominator and sets each bootstrap request's two-sided confidence to `10000 - floor(500 / choices)` bps. Two current rules plus two verified prior choices give 9875 bps. The maximum is **50 total choices** (9990 bps); a larger denominator is refused rather than capped. Confirmation evaluates the selected rule with the locked development denominator, including the full original family. This adjustment does not establish false-pass calibration or settle the benchmark and risk bounds. Item 43 remains open.

[Disposable SQLite worker tests](../tests/btc-stage-a-provenance-entry.test.ts) ran the same synthetic 90-day tape through freeze, development and sealed replay. Trend breadth completed 40 round trips and failed auction completed 70. All four 5-bps worker requests (two rules at 7- and 14-day blocks) returned estimated intervals in each case:

| Verified prior selectable choices | Denominator | Worker confidence |
| --- | ---: | ---: |
| None | 2 | 97.5% |
| Two | 4 | 98.75% |
| The same two plus their linked, identical rerun | 4 | 98.75% |

All four request hashes and both comparator lower bounds matched between the adjusted case and its exact rerun. For trend breadth at 7-day blocks, the lower bound against cash moved from -0.00106345152639 to -0.00111204802597 in daily return units. Each sealed report reproduced on inspection; all three synthetic runs parked.

### Detection power for an after-cost funding edge (item 43)

The [plan](../research/item43_after_cost_power_plan.json) was frozen before generating 1,024 new 90-day paths. The price innovations have no directional edge. Instead, one hour after a trend entry every incumbent long receives a synthetic funding credit worth 35 bps of the entry price. The funded benchmark receives the same per-BTC payment if it holds inventory. At flat prices the credit nets 25 bps of entry notional at the 5-bps per-side cost and 15 bps at the 10-bps stress. Actual price moves, drawdowns, trade counts and benchmark returns can still prevent detection.

The primary endpoint is detection of trend breadth at either predeclared allocation, 80% or 90%. A failed-auction pass alone cannot count. The confidence settings use identical paths, accounts, gates and bootstrap draws. Rates include all paths, even those failing before the bootstrap.

| Detection endpoint | 97.5% confidence | 98.75% confidence | Paired loss, percentage points (exact 95% interval) |
| --- | ---: | ---: | ---: |
| Planted trend at either allocation (primary) | 144/1,024 (14.06%) | 105/1,024 (10.25%) | 3.81 [2.72, 5.17] |
| Current 90% trend alone | 143/1,024 (13.96%) | 105/1,024 (10.25%) | 3.71 [2.64, 5.06] |
| Any of the four configurations | 144/1,024 (14.06%) | 105/1,024 (10.25%) | 3.81 [2.72, 5.17] |

For the primary endpoint, 105 paths passed both settings, 39 passed only at 97.5%, none passed only at 98.75%, and 880 passed neither. Because the pass sets are nested, the exact binomial interval for the 39 lost detections is a paired interval for the reduction. It measures Monte Carlo uncertainty under this particular premium and cost model. It does not establish that BTC offers the premium, or justify weakening the correction.

The [per-path receipt](../data/item43-after-cost-power/evidence.json) binds the price and funding hashes, trial gates and source versions. Independent verification reproduced all 1,024 price and funding paths and the three paired tables. The original statistics worker matched both block lengths and confidence settings on the first estimated trend case and the first lost primary detection (seeds 30100002 and 30100043). From the repository root:

```powershell
data/btc-statistics-test-env/Scripts/python.exe -B research/verify_item43_after_cost_power.py data/item43-after-cost-power/evidence.json c1d479bcb89594bb4b051cd36ef9ed874bb178f13b2d7c241562635e60af72b5
```

To regenerate, run [the paired experiment](../research/item43_after_cost_power.py) with a new output filename. Frozen plan SHA-256: `bf90b2bc26ce27feed419c19ccec1f2abe998238e05f1cadfb2c5cf36daea49b`. Item 43 remains open.

### Locked winners on independent synthetic windows (item 43)

The [follow-up plan](../research/item43_locked_replication_plan.json) asks whether a current rule that passed development also passes **a second 90-day window without changing the rule or its funded benchmark allocation**. It reuses the sealed 20-bps development results from the zero-funding null and the 35-bps planted funding edge above. The current family can select either rule at 90% allocation; the prior 80% configurations affect the four-choice confidence correction but cannot be selected. This distinction leaves 143 eligible current winners at 97.5% in the edge cell, rather than the 144 detections at *either* allocation in the earlier study.

Before generating any follow-up prices, the [lock file](../data/item43-locked-replication/locks.json) recorded the winner and its 5-bps development exposure, or no selection, for every path at both confidence levels. Passing current rules were ranked by terminal excess over the matched account, with ties settled in frozen family order. No development bootstrap was rerun. The [synthetic runner](../scripts/replay-btc-synthetic-replication.ts) generated one fresh fair-sign market per eligible path and sent each surviving arm through the actual Stage A evaluator and Python worker with its original benchmark allocation. The arms share prices, funding and bootstrap draws. A parked arm never gets a second draw.

| Synthetic endpoint | Development winners: 97.5% / 98.75% | Passed both windows at 97.5% | Passed both windows at 98.75% | Paired rate loss, percentage points (95% bound) |
| --- | ---: | ---: | ---: | ---: |
| Planted trend selected and detected | 143 / 105 | 30/1,024 (2.93%) | 16/1,024 (1.56%) | 1.37 [0.00, 2.95] |
| Either rule under zero funding and no price edge | 9 / 6 | 0/2,048 | 0/2,048 | 0.00 [0.00, 0.20] |

The table includes every development path. **Among selected trend winners**, 30/143 (20.98%) and 16/105 (15.24%) repeated. All 16 stricter successes also passed the looser policy; 14 passed only at 97.5%, none only at 98.75%, and 994 passed neither two-window test. The secondary endpoint counting any repeated winner in the edge cell had the same counts. Of the 14 looser-only repetitions, eight had no stricter development lock and six failed the stricter follow-up with the same lock. Of the 105 stricter winners, 30 failed a sample, drawdown or point-return requirement in the new window; 59 cleared those requirements but missed an interval floor; 16 passed. The null had only nine eligible follow-up paths, so zero repeats does not certify false-pass control.

The marginal 95% bounds describe the paired rate **difference**, conditional on the retained development decisions and independent simulated follow-up draws. The predeclared Hoeffding bound allows the two settings to choose different winners: each unselected pair contributes a fixed zero, identical selections have nested pass sets, and different eligible selections can produce a gain or a loss. The bound for the power difference includes zero. This study does not estimate how often BTC supplies the planted credit, set a benchmark-drift tolerance, or satisfy holdout custody.

**Verification.** [Independent readback](../research/verify_item43_locked_replication.py) reproduced the locks for all 3,072 development paths, all 152 follow-up price/funding paths, both benchmark comparisons, and all 526 worker request hashes (518 estimated responses, eight below the trade minimum). In 148 of 152 selected rule/path pairs, the independently calculated follow-up exposure differed from the development allocation; the worker requests matched the **locked** account. All three endpoint tables and conditional bounds reproduced. Five controls cover ranking, ties, excluded prior configurations, missing versus parked arms, and different winners across confidence levels. A one-basis-point change to a locked exposure, even with a recomputed lock-file digest, was refused before scoring and produced no output. A separate in-memory substitution of the refitted benchmark return was also refused. In disposable Git checkouts, all 15 pinned plan and source files retained their exact digests with autocrlf both enabled and disabled.

From the repository root, with the retained [receipt](../data/item43-locked-replication/evidence.json):

```powershell
$py = 'data/btc-statistics-test-env/Scripts/python.exe'
$dir = 'data/item43-locked-replication'
$locks = '07e127f61d596fa510bf9b0ebbd56c97c8136cb272d2ae07679c226a5d1f2ce7'
$result = '1d395f59a3b6c0d4f357610f0656fad59e783bd0b33b040264fbcaab785ef4ee'
& $py -B research/verify_item43_locked_replication.py "$dir/locks.json" $locks "$dir/evidence.json" $result
& $py -B research/test_item43_locked_replication.py -v
```

To reproduce both stages, put Bun 1.4.4 on PATH. Run [the driver](../research/item43_locked_replication.py) with `lock <new-lock-file>`, then `run <new-lock-file> <printed-lock-sha256> <new-result-file>`. It refuses existing output files and checks the lock against the pinned development receipts before scoring. Plan SHA-256: `34afcf071172b9e3a98d9e9f1d7cf2a61bee0f348d8ab74d13ec5fba208a63cb`. Neither historical trial nor any real confirmation data was opened. Item 43 remains open.

### Frozen benchmark exposure-drift limit (item 43)

A Stage A plan may now freeze `policy.maximumBlockExposureDriftBps`, a whole number from 1 to 9,500. The evaluator then records hourly open BTC exposure, in bps of each account's current equity, for the candidate and its matched benchmark in every cost scenario. It splits the window into `floor(days / 30)` contiguous blocks of whole UTC days; a 96-day tape gives three 32-day blocks. Each scenario reports the integer mean for both accounts in each block, their difference, and whether every absolute difference is within the limit. A block beyond the limit makes that scenario fail, so the candidate cannot clear. Worker requests, intervals and the other gates are unchanged and retained. Confirmation uses the same frozen limit with the locked development allocation.

Plans without the field produce the same reports as before, with no added trace. This was verified on the cleared synthetic breakout: with a 9,500-bps limit, the result matched the legacy output except for the trace. At a limit equal to the widest block difference the candidate cleared; one basis point lower, it did not, and the worker request hashes were identical. Out-of-range, fractional, null and string limits are refused before scoring. The Workbench evidence reader refuses plans that include this field, because its fact checks do not reproduce the extra gate.

No tolerance has been selected. The parked development trial's widest gap was 224.5 bps, and the [locked synthetic follow-up](#locked-winners-on-independent-synthetic-windows-item-43) found that refitting would have changed the allocation in 148 of 152 windows. Neither result picks a value. A real plan must freeze the limit before its development tape is read. The locked follow-up study's verifier now reads the original `src/btc-stage-a.ts` bytes from `data/item43-locked-replication/pinned-sources/` when the working tree differs; rerunning that study needs those bytes restored. Item 43 remains open.

### Campaign-level attempt count (item 43)

A Lighter Stage A plan can now freeze `campaignTrials`: every earlier Lighter development admission in the registry, each with the number of selectable choices it adds. That covers boundary screens and Stage A development trials, including failed ones. Inside the same `BEGIN IMMEDIATE` transaction as the new development admission, the registry checks the list before any tape is read:

- An omitted admission, an unregistered extra trial or a duplicate entry is refused, and so is any count that differs from what the registry supports.
- A Stage A trial adds its full family size.
- A boundary screen adds its frozen `selectableConfigIds`, or all of its candidates if it has none.
- A linked exact rerun with a matching evaluation hash adds zero. So does a trial whose configurations are already declared as overlapping priors, because those are counted under `priorSelectableConfigurations`. A linked retry with a different evaluation counts again.

The runner adds the declared choices to the bootstrap denominator: confidence is `10000 - floor(500 / (family + overlapping selectable priors + campaign choices))`. The total stays within the worker's 50-choice cap (9,990 bps), checked at freeze. Confirmation reuses the same frozen count.

| Check (disposable SQLite unless noted) | Result |
| --- | --- |
| Boundary screen with `selectableConfigIds: []`, a legacy two-candidate screen, its exact rerun, a two-rule Stage A trial and a failed one-rule trial | Admitted only with claims 0, 2, 0, 2 and 1. Omitting the failed trial, claiming 2 for the rerun, claiming 1 for the legacy screen, listing a Binance trial or listing a duplicate was refused, and none of these attempts added a row. |
| Freeze without `campaignTrials` on Lighter | Refused before a plan is written. |
| Freeze, `develop` and `inspect` with three campaign choices and one current rule | Both 5-bps worker requests used 9,875 bps and returned estimated intervals. The report reproduced on inspection, and the registry identity kept the declaration. A malformed trial ID was refused at freeze without writing a plan. |
| Copy of the operational registry (`VACUUM INTO` from a read-only connection) | The derived declaration of 8 Lighter development trials and 24 choices was accepted. Those are sequences 2 and 3 (six boundary-screen configurations each; the linked retry has a different evaluation, so it counts again) and Stage A sequences 4 and 6–10 (two each). **A two-rule family next in this campaign would use 9,981 bps, against 9,750 for its own family alone.** |

**`freeze` now refuses a new Lighter plan that omits `campaignTrials`.** An empty list is accepted only where the registry has no Lighter development trial; otherwise admission refuses it. Plans frozen before this rule still load, inspect and replay with their original denominator. Sealed reports and earlier trials are unchanged. The campaign check runs last in the admission transaction, so window and reservation refusals keep their specific reasons. Two disposable-registry tests cover the overlap rule. A boundary screen declared through `priorConfigurations` must claim 0 campaign choices: claims of 2 or 1 were refused with no new row, and 0 was admitted. The same screen on a disjoint window must claim its two configurations: claiming 0 was refused. The [four-choice power study](#detection-power-for-an-after-cost-funding-edge-item-43) shows the price: a larger denominator lowers power at the same time as it reduces false passes. The campaign correction is still Bonferroni-style and does not estimate dependence between windows. Run `bun test ./tests/btc-stage-a-campaign.test.ts` with `ALGORY_VERIFY_REAL_BTC_WORKER=1` and the pinned `ALGORY_RESEARCH_PYTHON`. Item 43 remains open.

## Paired shadow veto

```powershell
bun scripts/btc-shadow-veto.ts '<paired-bundle.json>' '<retained-input-sha256>' '<frozen-protocol-sha256>' '<as-of-utc>'
```

The bundle uses schema `algory-btc-shadow-veto-v1`. `protocol` pins `candidateSha256`, `evaluatorPlanSha256`, canonical UTC `frozenAt`, and the sample floors `minimumPairs` and `minimumDisagreements`. Its SHA-256 is over key-sorted canonical JSON with no trailing newline. Retain that pin when freezing and the exact file pin separately when the bundle is sealed.

`pairs` contains a chronological series of isolated flat-to-flat opportunities. Each row carries `id`, `decidedAt`, `closedAt`, `deterministic` and `model` actions, `modelRecordedAt`, `afterCostPnlMicros`, `counterfactualRecordedAt`, `counterfactualSha256`, `modelCostMicros` and `usageReceiptSha256`. Times are canonical UTC. The model must answer by the decision time. A missing model answer uses the deterministic action and still includes any attributable provider cost. The common, fixed-sizing counterfactual is eligible only after the window closes. Money values are decimal integer quote micro strings. A missing cost or outcome has null evidence fields and makes the economics unavailable. An independently supported zero uses `"0"` and a receipt. The caller supplies the exact evidence pins from the evaluator and usage ledger.

The report computes exact paired PnL, costs, foregone winners and avoided losses. It refuses overlapping exposure windows and repeated usage receipts. Exit `1` means unmeasurable, `3` means descriptive, and `64` means the comparison inputs were refused. Even a positive descriptive difference grants no promotion, paper activation, or execution. Real forward collection and independent verification of the referenced evidence remain required.

### Model usage receipts

```powershell
bun scripts/btc-shadow-model-costs.ts '<sealed-snapshot.sqlite>' '<retained-snapshot-sha256>' '<dedicated-experiment-role>' '<from-utc>' '<to-utc>'
```

Use a dedicated model role and a half-open UTC window. A receipt may span multiple UTC days between sparse decisions; the limit is 10,000 matching attempts per receipt. The tool reads the independently pinned standalone snapshot in read-only mode, includes each matching attempt, and recomputes estimates from its stored token counts and rate card. An empty window or any unpriced attempt leaves the result unknown. The receipt prices only observed token usage in USD micros. It does not authenticate an invoice. Freeze the stated quote-currency conversion before using a receipt in a shadow comparison.

For integrated readback, include `modelCostPolicy` in the frozen shadow protocol with a dedicated `role` and positive decimal integer strings `quoteNumerator` and `quoteDenominator`. Append `--ledger <snapshot.sqlite> <retained-snapshot-sha256>` to the paired comparison command. The engine assigns requests in half-open intervals from the freeze or previous decision up to the next decision, rederives each receipt from that snapshot, and rounds converted quote cost up to a whole micro. The receipt hash and converted amount must match the pair. This mode reports `sealed-ledger-readback`. The original structural mode reports `declared` and remains available for fixture rehearsals. For example, if decisions fall on Monday and Thursday, a request at the Monday decision belongs to the Thursday pair. Sum USD micros over that entire interval before rounding the conversion once. Requests at or after the final decision are outside the comparison. A matching role and timestamp establish interval attribution only: the reader does not verify a reservation-to-decision graph link. The sample floors count pairs and disagreements, not distinct decision days.

### Checking explicit decision-to-attempt links (v2)

To require decision identity during replay, freeze `modelCostPolicy.usageBinding` as `"pinned-pair-attempts-v1"` alongside the role and conversion ratio. Use comparison schema `algory-btc-shadow-veto-v2`. Capture the reservation UUIDs for each decision when the fixture or collector dispatches its model calls, including failed calls and retries. Seal that declaration separately from the comparison and retain its exact-file SHA-256. Without captured linkage, only the v1 interval attribution is available; do not reconstruct the declaration from a receipt.

```powershell
bun scripts/btc-shadow-veto.ts '<comparison.json>' '<input-sha256>' '<protocol-sha256>' '<as-of-utc>' --ledger '<snapshot.sqlite>' '<snapshot-sha256>' --decision-links '<links.json>' '<links-sha256>'
```

The links file has this shape (replace the example values with the recorded evidence):

```json
{
  "schema": "algory-shadow-decision-links-v1",
  "protocolSha256": "<frozen-protocol-sha256>",
  "links": [{
    "pairId": "pair-1",
    "decidedAt": "2026-01-01T01:00:00.000Z",
    "deterministic": "allow",
    "model": "block",
    "modelRecordedAt": "2026-01-01T00:45:00.000Z",
    "attemptIds": ["00000000-0000-4000-8000-000000000001"]
  }]
}
```

Each pair requires one matching entry in comparison order. Its UUID list must match the **entire** dedicated-role receipt in ledger order (`created_at, id`), including every attempt in the half-open charge window. The comparator checks that each returned start time is canonical UTC and falls at or after the freeze or previous decision and strictly before this decision. A UUID cannot be used twice. An answered pair requires at least one ledger response and all its attempts must have started by `modelRecordedAt`. An unavailable pair may declare an empty list only for an empty window. V2 requires the receipt hash even for empty or unpriced windows: in those cases `modelCostMicros` stays null and the report is unmeasurable. A missing declaration, mismatched pin, or inconsistent linkage refuses replay (exit 64).

The v2 report binds the links file digest and labels cost evidence `declared-pair-attempts-checked-against-sealed-ledger`. The ledger records reservation identity, start time and eventual outcome; it contains no decision graph edge, response content or completion timestamp. Agreement with the pinned declaration therefore does not establish which response produced the action or when it arrived (`graphCausalityVerified: false`). V1 command lines, receipt format, reports and digests are unchanged.

No current forward component produces that edge. The [agent runtime](../src/agent-runtime.ts) consumes provider text for directional proposals; it does not select a veto response for a frozen pair. The [Workbench dispatcher](../scripts/workbench-btc-role-dispatch.ts) verifies response bytes for a historical Stage A review. Neither supplies the reservation, consumed response digest, observed completion time and resulting action for the same forward pair. Record these at decision time along with the no-answer fallback and the independent deterministic counterfactual. A later timestamp join cannot recover them.

Isolated replay: `bun test ./tests/btc-shadow-model-costs.test.ts ./tests/btc-shadow-veto.test.ts`. The fixture captures UUIDs from temporary SQLite reservations, seals the inputs and invokes the comparison CLI; it needs no provider or account.

### Item 66: disposable response-consumption check

The [fixture](../tests/btc-shadow-veto-consumption.test.ts) checks which synthetic response the decision consumed ([receipt](../data/item66-shadow-veto-consumption/evidence.json)). Two answered reservations were charged. The consumer selected the second one, hashed its raw response bytes, and recorded completion on the synthetic clock at 00:00:00.999 UTC, one millisecond before the decision. Replay reproduced the block and rejected both the other reservation and a rehashed allow response offered as evidence of a block. Completion exactly at the deadline is timely; one millisecond late cannot explain the veto. Without a consumed response, replay returned the frozen deterministic action and left both completion time and response digest null. Run `bun test ./tests/btc-shadow-veto-consumption.test.ts` to reproduce. Legacy v2 still verifies only the declared attempt links and reports `graphCausalityVerified: false`. Item 66 remains open: the fixture supplies no prospective paired decisions or no-model counterfactuals from a forward run.

### Item 66: synthetic no-model outcome

A fresh [one-decision fixture](../tests/btc-shadow-counterfactual.test.ts) binds an executable rule and cost policy before the simulated dispatch. The earlier consumption-only fixture has a different protocol digest and retains its null P&L. In this fixture the last two observed prices rose before the reservation, so the no-model rule allowed a 0.015 BTC long. It entered at the first price strictly after the decision and exited at the price exactly one second after the decision. The higher intervening tick was not an eligible exit.

| Component | Quote micros |
|---|---:|
| Exit notional minus entry notional | -1,500,000 |
| Entry cost (5 bps, rounded up) | 750,001 |
| Exit cost (5 bps, rounded up) | 749,251 |
| No-model P&L after both costs | **-2,999,252** |
| Veto P&L after estimated model cost | **-2** |
| Veto minus no-model | **+2,999,250** |

The [receipt](../data/item66-shadow-counterfactual/evidence.json) retains the rule, policy, tape, consumed decision, usage receipt, comparator row and report. The [fixture comparator](../src/btc-shadow-counterfactual-fixture.ts) checks the replayed result against the claimed outcome and the row before aggregating P&L. Changing the claim to -2,999,251 and rehashing both the outcome and comparison still failed. The ordinary v2 CLI has no price-replay input; a declared outcome digest alone is not verification.

Reproduce with `bun test ./tests/btc-shadow-counterfactual.test.ts`. Set `ALGORY_SHADOW_COUNTERFACTUAL_RECEIPT` to a new file to retain the fixture output, then run `python -B research/verify_shadow_counterfactual_fixture.py <receipt>` for independent integer arithmetic and digest checks. The numbers describe one invented price path under modeled friction, not a forward result, measured provider bill or evidence of veto skill.

### Item 66: foregone winner and avoided loss

The [paired fixture](../tests/btc-shadow-counterfactual.test.ts) pins the original loss tape and a second, profitable tape in order before simulated dispatch. Both use the same frozen signal, size (0.015 BTC), entry, exit and 5 bps per-leg cost rule. Two new reservations in one disposable usage ledger each returned a timely block. The [receipt](../data/item66-shadow-veto-paired-paths/evidence.json) contains the exact inputs, both usage receipts and the single v2 comparison across both decisions.

| Decision | No-model P&L after trading costs (quote micros) | Veto P&L after modeled call cost | Veto minus no-model |
|---|---:|---:|---:|
| Avoided loss | -2,999,252 | -2 | +2,999,250 |
| Foregone winner | +4,496,998 | -5 | -4,497,003 |
| **Both** | **+1,497,746** | **-7** | **-1,497,753** |

The combined replay rejected a rehashed zero-profit winner, an omitted second call cost and a substituted second tape. Run `bun test ./tests/btc-shadow-counterfactual.test.ts`, or set `ALGORY_SHADOW_PAIRED_PATHS_RECEIPT` to a new file to retain another run. Independently check the retained evidence with `python -B research/verify_shadow_veto_paired_paths.py --expected-frozen-paths-sha256 c610d2332bb0d8672052bebf8811ccf11ba6e675708d600e3c55fa5bd6d7e57b`. These deliberately chosen paths verify attribution and arithmetic only; item 66 still needs prospective paired evidence.

### Item 66: crash after usage commit

The [fixture](../tests/btc-shadow-veto-crash-gap.test.ts) compares distinct attempts on the same frozen pair. In the interrupted attempt, the worker commits priced usage for 3 prompt tokens and 4 output tokens (modeled cost: 7 USD micros). The worker then kills its own process before writing the decision from memory to disk.

The [evidence record](../data/item66-shadow-veto-crash-gap/evidence.json) separates what survived the crash from what the consumer did. The committed usage supports the modeled cost, but consumption is unknown: a missing decision does not establish a deterministic fallback. No action or P&L can be attributed to that attempt. The positive control persists a block for its own attempt; it cannot supply the missing decision for the interrupted attempt. The [independent verifier](../research/verify_shadow_veto_crash_gap.py) checks both cases. This fixture does not supply prospective paired evidence. Run `bun test ./tests/btc-shadow-veto-crash-gap.test.ts` to reproduce, or `python -B research/verify_shadow_veto_crash_gap.py` to check the retained files without starting another worker.

### Item 66: wrong-model pricing

The [synthetic pricing test](../tests/btc-shadow-wrong-model-pricing.test.ts) freezes the dedicated role, dispatched model and spend policy before recording usage. The two models in the policy have different valid rate cards. Ordinary ledger replay verifies that the stored tokens, rate and estimate agree. To also check *which* card belongs to that dispatch, pass the independently retained plan digest:

```sh
bun scripts/btc-shadow-model-costs.ts <snapshot.sqlite> <snapshot-sha256> <role> <from-utc> <to-utc> --fixture-pricing <plan.json> <frozen-plan-sha256>
```

The [receipt](../data/item66-shadow-wrong-model-pricing/evidence.json) compares the genuine charge with a copy priced at the second model's rate. The altered copy has a valid new snapshot digest and a self-consistent usage receipt. Pricing replay rejects it against the original plan; changing the recorded model as well does not repair the mismatch. These are requested-model estimates, not evidence of which model served a live request or what a provider billed. The optional check does not change the ordinary receipt format. Reproduce with `bun test ./tests/btc-shadow-wrong-model-pricing.test.ts`.

### Item 66: paired pricing replay

For the [synthetic paired comparator test](../tests/btc-shadow-paired-pricing.test.ts), append `--fixture-pricing` to the file-backed v2 replay:

```sh
bun scripts/btc-shadow-veto.ts <comparison.json> <comparison-sha256> <protocol-sha256> <as-of-utc> --ledger <snapshot.sqlite> <snapshot-sha256> --decision-links <links.json> <links-sha256> --fixture-pricing <plan.json> <pre-dispatch-plan-sha256>
```

The comparator reads the frozen plan once and checks the stored model and card in each cost window before aggregating P&L. A successful CLI result includes the pricing file digest (`fixturePricingFileSha256`) alongside the input file digest; the inner v2 report digest is unchanged. Without the optional plan, replay verifies internal ledger arithmetic only.

The [fixture evidence](../data/item66-shadow-paired-pricing/evidence.json) keeps the independently pinned pricing plan and decision links fixed while substituting and rehashing the ledger, usage receipt and comparison. The genuine 20-micro charge passes; the 50-micro charge on the other valid card exits 64 with no P&L report. Reproduce with `bun test ./tests/btc-shadow-paired-pricing.test.ts`. These are synthetic estimates; the test supplies no billed cost or forward comparison.

### Item 66: synthetic paired uncertainty

The two shadow arms share a frozen grid of equally spaced hourly decisions. The per-decision net differences in quote micros are `[8, 8, -4, -4]` repeated four times. Each four-decision group sums to +8: across 16 pairs the total is +32 quote micros and the mean is +2 quote micros per decision.

The [Python example](../research/item66_shadow_uncertainty.py) uses the existing stationary-block statistics worker with a declared 95% confidence level, 1,000 draws, seed 6601 and a mean block length of 3 hourly decisions. The 95% interval for the mean veto-minus-no-model difference is [-0.25, +4.25] quote micros per decision. It includes zero. Rotating one lane by one decision preserves both totals and the mean but changes the interval; an identical shock applied to both lanes leaves the paired interval unchanged. Its 15-pair prefix is insufficient and returns a null interval. This sample rule is specific to the fixture; it sets no production threshold.

From the repository root, print the evidence JSON to stdout:

```sh
data/btc-statistics-test-env/Scripts/python.exe -B research/item66_shadow_uncertainty.py
```

To write a new file, append `--output <new-file>`. See the [fixture test](../research/test_item66_shadow_uncertainty.py) and [evidence JSON](../data/item66-shadow-uncertainty/evidence.json). The example adds no prospective evidence; item 66 and the roadmap count are unchanged.

### Item 66: priced v2 uncertainty

The [v2 fixture](../research/item66_shadow_priced_series.ts) keeps the same hourly outcomes and frozen bootstrap plan as the v1 example. Each of the 16 decision windows has one synthetic ledger reservation. The [replay](../research/item66_shadow_priced_uncertainty.py) calls the file-backed comparator with the pinned input, ledger, decision links and pre-dispatch pricing plan. Only an accepted report for those inputs is passed to the uncertainty calculation.

The genuine ledger contributes 48 modeled quote micros (1:1 conversion). The verified worker input digest matches the v1 reference: total paired difference +32, mean +2 and 95% interval [-0.25, +4.25] quote micros per decision. On a separate ledger copy, the hour-13 charge changes from 2 to 50 under another valid rate card. The snapshot, all cost receipts and the comparison bundle are rehashed. Without the pricing plan, v2 accepts the altered 96-micro total and reports a net difference of -16. With pricing, it exits 64: `Shadow rate differs from frozen card`. No interval or partial-sample report is emitted. These checks cover estimated usage costs and linked reservations, not provider billing or forward response consumption.

To replay the [retained evidence](../data/item66-shadow-priced-uncertainty/evidence.json) from the repository root:

```powershell
$python = 'data/btc-statistics-test-env/Scripts/python.exe'
$runner = 'research/item66_shadow_priced_uncertainty.py'
$dir = 'data/item66-shadow-priced-uncertainty'
$pin = 'ec2e9d25e41705301069fdfd1d8be3d631080d4b78bc147b8219b3d7a419344a'
& $python -B $runner replay $dir $pin genuine
& $python -B $runner replay $dir $pin wrongRate
```

Use `create <new-directory>` instead of `replay` to generate a fresh fixture and print its own manifest pin. The [regression tests](../research/test_item66_shadow_priced_uncertainty.py) check that the wrong-rate path never calls the estimator.

### Item 66: priced v2 with missing token usage

The fixture copies the synthetic ledger while the hour-13 reservation is still open. Both branches finalize that reservation as a response under the same frozen model and rate card. Only the control supplies its token counts. The [missing-usage receipt](../data/item66-shadow-missing-usage/missing-usage.cost-13.json) retains the reservation ID and reports `unpriced: 1`, with null usage, estimate and cost. The other 15 attempts retain their original usage and charges.

The [paired replay](../data/item66-shadow-missing-usage/evidence.json) retains 16 ordered decision rows, 8 disagreements, 0 missing outcomes and 1 missing cost. It reports `unmeasurable` with reason `missing-model-costs`; both aggregate economics and the interval are null. The estimator is not called. The controls reject replacing the unknown cost with zero or removing the pair, even after recomputing the altered file pins.

Replay the retained fixture from the repository root:

```powershell
& data/btc-statistics-test-env/Scripts/python.exe -B research/item66_shadow_priced_uncertainty.py replay data/item66-shadow-missing-usage e22123d8d5638e1297600da724cd9d2c0cac83aeaa68850666213810dc500589 missingUsage
```

## Stage A null calibration (Phase 1, 2026-12)

This section measures the production Stage A gate on null tapes, explains where the older 14.5–17.5% figure came from, and records the decision. It was written from the receipt below before any change to the gate. No change was made: `src/btc-stage-a.ts` and `research/btc_trial_statistics.py` are unchanged.

### Pre-registration

The [plan](../research/stage_a_null_calibration_plan.json) was committed alone in `ec0316b` (2026-12-12), before any harness code existed. Its LF SHA-256 is `0aee8d2de9bd4b1357c0603e3cb02a7170a1b3a87ea8866e7180665f6e085e1b`, and the measurement CLI refuses to run against other plan bytes. The plan fixes the gate (`evaluateStageA` on the registered funded family `btc-hourly-trend-breadth-v1` and `btc-hourly-failed-auction-v1`, prior selectable count 2, so m = 4 and `confidenceBps` 9875; 90-day window from 2026-01-01; capital $10,000, 25 bps excess floor, 12% drawdown limit, bootstrap seed 20261205). It also fixes the PRNG, the three null processes, the seed sets, the endpoint (at most 10 false passes of 200 families per process), the diagnostics, the tightening procedure and the CI cadence rule. The measurement seed set (families 0–199) was run once; no shard crashed, so nothing was rerun.

### The three null processes

Every process has zero expected price drift: each five-minute substep multiplies the price by (1 + s) or (1 − s) with equal probability, so prices are a martingale and no price-reading rule has an edge before costs.

- **iid:** s = 0.00173 (about 0.6% hourly SD), zero funding.
- **dependent-residual:** prices exactly as iid. Funding is a 27-day moving sum of independent daily signs, so the funding residual's autocorrelation decays over 27 days, longer than both bootstrap blocks (7 and 14 days). The evaluated rules never read funding, and the funding stream is independent of prices, so the expected funding earned by a rule's position against its matched exposure is zero. This is the dependence stress the earlier worker study pointed at, built so the production rules can see it.
- **volatility-regimes:** s switches between 0.000866 and 0.003464 with probability 1/240 per hour (mean regime length 10 days), zero funding. Volatility clusters but the drift stays zero.

### Measured false passes (primary endpoint)

A false pass is a family where `evaluateStageA(...).survivor !== null`. Intervals are 95% Wilson intervals.

| Null process | False passes | Rate | Wilson 95% | Acceptance (≤ 10/200) |
| --- | ---: | ---: | ---: | --- |
| iid | 0/200 | 0.0% | 0.0–1.9% | met |
| dependent-residual | 0/200 | 0.0% | 0.0–1.9% | met |
| volatility-regimes | 1/200 | 0.5% | 0.1–2.8% | met |

The one false pass is volatility-regimes family 129, with `btc-hourly-failed-auction-v1` as survivor at 14.5% exposure. 200 families cannot certify a 5% rate in general, but every upper bound here is below 3%.

[Receipt](../research/stage_a_null_calibration_measurement_receipt.json): 600 rows (both rules, both cost-5 interval blocks, both lanes, with means and bounds), LF SHA-256 `fd2557175ce30b3dd1ec119e5dcd2a6be140d0bc40a587c656683316290b7623`. Runtime: Bun 1.4.4 on win32; statistics worker Python 3.12.16, arch 8.0.0, numpy 2.5.5 from `research/.venv`. Six shards ran in parallel on a 16-thread Windows 11 machine: wall time 1,412,640 ms (23.5 min), summed compute 8,406,495 ms (140.1 min, about 14 s per family). Reproduce with `bun scripts/stage-a-null-calibration.ts run --plan research/stage_a_null_calibration_plan.json --seed-set measurement --shard i/6 --out <temp file>` for i = 0–5, then `merge`; the rows are deterministic.

### Pre-registered diagnostics

These are descriptive and are not acceptance criteria. Computed by `bun scripts/stage-a-null-diagnosis.ts --receipt research/stage_a_null_calibration_measurement_receipt.json --plan research/stage_a_null_calibration_plan.json`.

Per-rule marginal passes were 0/200 for both rules on iid and dependent-residual, and 0/200 (trend breadth) and 1/200 (failed auction) on volatility-regimes. The statistical criterion (both cost-5 interval verdicts `passed-criteria`, ignoring the point-excess, cycle, exposure and drawdown conditions) was met by 0, 0 and 1 families. So the non-interval conditions did not reject any family that the intervals passed. Trend breadth had too few closed cycles for an interval in 6, 8 and 5 families; those rows are excluded from the SD ratios below.

The bootstrap SD ratio is the median over families of (mean − lower) / 2.4977, divided by the across-family sample SD of the mean. A ratio below 1 means the interval is narrower than the true sampling spread.

| Null process | Rule | Flat, 7 d | Flat, 14 d | Funded hold, 7 d | Funded hold, 14 d |
| --- | --- | ---: | ---: | ---: | ---: |
| iid | trend breadth | 0.986 | 0.902 | 1.017 | 0.923 |
| iid | failed auction | 0.941 | 0.845 | 0.909 | 0.816 |
| dependent-residual | trend breadth | 0.653 | 0.618 | 0.831 | 0.752 |
| dependent-residual | failed auction | 0.567 | 0.555 | 0.740 | 0.673 |
| volatility-regimes | trend breadth | 0.887 | 0.800 | 0.870 | 0.772 |
| volatility-regimes | failed auction | 0.988 | 0.893 | 0.981 | 0.887 |

The horizon factor (families 0–99 at 180 and 360 days) applies only to a process over the acceptance limit, so it was not run.

### Where the 14.5–17.5% figure came from

The 14.5–17.5% figures are from the [bootstrap replication and block-length sensitivity study](#bootstrap-replication-and-block-length-sensitivity-item-43) above (`research/item43_bootstrap_sensitivity.py`). That study called the paired statistics worker directly on a hand-built stress process. It did not run the Stage A gate. Its settings differ from the production gate on every axis that matters for tail calibration:

| Setting | Stress study (item 43) | Production Stage A gate |
| --- | --- | --- |
| Periods | hourly, 720 hours | daily, 90 days |
| Mean block | 24 or 72 hours, one per cell | 7 and 14 days, both must pass |
| Replications | 500 or 2,000 | 5,000 |
| Members | 4 | 2 rules plus 2 prior selectable (m = 4) |
| Confidence | 9750, one-sided (1.25% lower tail) | 9875 two-sided (0.625% lower tail) |
| Floor | lower bound > 0 | lower bound > 25 bps of capital over the sample |
| Lanes | one comparison per candidate | flat and funded hold, both must clear |
| Costs | none | 5 and 10 bps scenarios, with cycle, exposure and drawdown conditions |
| Process | 27-hour moving sum of ±1 signs, 12 h on/off | the null processes above, read by the real rule schedules |

The study's own excess has two causes. First, the block bootstrap underestimates the SD of the mean: an exploratory check during Phase 1 research (not a receipt) found ratios of 0.83–0.84 on the stress process at both 24- and 72-hour blocks. A 17% SD shortfall turns a nominal 1.25% one-sided tail into about 3% per member, or roughly 12% per four-member family. Second, 500 replications leave about 6 draws in a 1.25% tail; going to 2,000 replications removed six null passes at 24 hours (17.5% to 14.5%).

The production measurement confirms that the first mechanism is present under production settings. SD ratios are below 1 in most cells, lower for 14-day than 7-day blocks (about 6 effective blocks in 90 days), and lowest, 0.555–0.653, on the flat lane under the 27-day funding residual. A descriptive check on the receipt rows (not a pre-registered endpoint) shows the effect at the lane level: on dependent-residual, the failed-auction flat lane's lower bound cleared its floor in 10 of 200 families at each block (9 at both), about 5% against a nominal 0.625%. Such a narrow interval, applied to lane means centred about 0.26 SDs below zero, predicts roughly that rate.

That shortfall did not reach the production gate's family rate. None of those 9 families cleared the funded-hold lane (1 of 200 families cleared it at any block, a different one), which nets out most of the funding residual because the benchmark holds the same exposure. The production gate also differs from the stress study in two more ways. All cost-5 lane means sit 0.26–1.03 across-family SDs below zero, because the null has no gross edge and the 5 bps cost is charged on every trade. And 5,000 replications leave about 31 draws in the 0.625% tail, so tail resolution is a much smaller factor than at 500. So the old figure is a property of the worker under the stress settings. It is not the production gate's false-pass rate.

This also bounds what the measurement shows. It covers these two funded rules, these three processes and a 90-day horizon. A rule whose cost-adjusted null mean sits nearer zero, or a process whose dependence reaches both lanes, would expose the measured SD shortfall more directly. The CI job keeps this measurement running against any change to the Stage A or statistics paths.

### Decision and next steps

Under the pre-registered acceptance rule every process is at or below 10 of 200, so the outcome is **no gate change** ([decision file](../research/stage_a_null_calibration_decision.json): `decision` `no-gate-change`, `exceedingDgps` empty, `gateInForce` base gate on the measurement set). This is the outcome the plan registered for that case: the deliverable is this documented measurement plus a CI job, and the gate is not touched. The tightening procedure (k grid, confirmation sets) is not run, and plan 01-10's calibrated gate is not needed.

The summed compute time, 140.1 minutes, exceeds the pre-registered 10-minute threshold. The cadence is therefore `path-filtered-nightly`: the CI job runs the base gate on the measurement set on changes to Stage A or statistics paths, nightly and on manual dispatch, and is not a required check. The single-process smoke rate from plan 01-07 (11.3 s per family, about 113 minutes for 600) leads to the same cadence, so the result does not depend on shard contention.
