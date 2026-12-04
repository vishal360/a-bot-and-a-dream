# BTC paired trial statistics

The research evaluator can use `research/btc_trial_statistics.py` to calculate paired uncertainty over already reconciled equity. It uses `arch` stationary block bootstrap with a declared seed and the same block selections for both benchmarks. The statistics process accepts no paths, market credentials, order tools, trial database or holdout authority. A frozen entry point must admit the trial before invoking it on real data.

Run it with the dependencies in `research/requirements.txt`. Send one UTF-8 JSON object on standard input and read one JSON object on standard output. An invalid request exits 2 and emits no result on standard output. An eligible series produces `estimated`. A series below the declared sample or trade minimum produces `inconclusive` with reason codes and null intervals. Both are calculation outcomes and require the caller's own decision policy.

The request fields are `schema` (`algory-btc-trial-statistics-v1`), `capitalMicros`, `periodMs`, `closedRoundTrips`, `bootstrap` and `points`. Bootstrap fields are `confidenceBps`, `meanBlockPeriods`, `replications`, `seed`, `minimumPeriods` and `minimumTrades`. Freeze these before seeing results. Each point has `timeMs`, `candidateMicros`, `flatMicros` and `fundedHoldMicros`, all integers. Provide a starting point before any fills with identical initial capital across all three series, followed by aligned, chronological points at exactly the declared cadence. Flat remains constant. Use the same accounting and mark policy for candidate and funded benchmark. Refuse missing or stale marks at the caller. The process refuses null values or gaps.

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

Use a dedicated model role and a half-open UTC window of at most 24 hours. The tool reads the independently pinned standalone snapshot in read-only mode, includes each matching attempt, and recomputes estimates from its stored token counts and rate card. An empty window or any unpriced attempt leaves the result unknown. The receipt prices only observed token usage in USD micros. It does not authenticate an invoice. Freeze the stated quote-currency conversion before using a receipt in a shadow comparison.

For integrated readback, include `modelCostPolicy` in the frozen shadow protocol with a dedicated `role` and positive decimal integer strings `quoteNumerator` and `quoteDenominator`. Append `--ledger <snapshot.sqlite> <retained-snapshot-sha256>` to the paired comparison command. The engine assigns requests in half-open intervals from the freeze or previous decision up to the next decision, rederives each receipt from that snapshot, and rounds converted quote cost up to a whole micro. The receipt hash and converted amount must match the pair. This mode reports `sealed-ledger-readback`. The original structural mode reports `declared` and remains available for fixture rehearsals. Costs after the final decision are outside the reported per-decision comparison.
