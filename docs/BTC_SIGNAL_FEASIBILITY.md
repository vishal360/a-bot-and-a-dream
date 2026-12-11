# Lighter BTC signal feasibility

The December 5 screen counted opportunities for two fixed hourly, long/flat hypotheses on 2,160 verified BTC market 1 hours. The sample spans August 30 00:00 to November 28 00:00 UTC, end exclusive. The plan pinned the two rules, candle evidence and engine before the counts ran. No held-out data or return calculations enter the screen.

## Frozen decision rules

- **Hourly shock reversion.** Signal long at a completed hourly close that is 35–150 bps below the prior close and at least 60% of the way up the current hour's high–low range.
- **Hourly range release.** Compare the mean high–low range of the previous four hours with that of the twelve earlier hours. Require compression to at most 80% of the earlier mean, current expansion to at least 125% of the compressed mean, and a close strictly above the previous four highs.

Each rule starts flat, uses 24 hours of warmup, and schedules its exit four hours after an entry. A scheduled exit consumes that decision. A signal at the exclusive block end has no receipt window. The three disjoint 30-day blocks warm up independently.

The frozen feasibility threshold was 25 completed cycles in **each** block after an illustrative 75% cycle-completion haircut, equivalent to at least 34 signal cycles per block. The report includes 50%, 75% and 100% scenarios. These are planning assumptions. A passing count would leave execution, dependence and statistical power to be qualified separately.

The turnover and friction columns use a reference 1,000 USDC per entry or exit and 2, 5 and 10 bps of one-way total friction. Neither the reference size nor any cost scenario is an execution recommendation.

## Results

| Fixed hypothesis | Aug 30 block | Sep 29 block | Oct 29 block | After the 75% haircut |
| --- | ---: | ---: | ---: | --- |
| Hourly shock reversion | 0 | 0 | 2 | 0 / 0 / 1 |
| Hourly range release | 16 | 17 | 14 | 12 / 12 / 10 |

Both hypotheses failed at 100% completion. Park them for the 30-day confirmation design. A longer horizon would need a fresh preregistration and execution evidence budget. The range-release rule generated 47 complete cycles and 188 hours of implied exposure across the 90-day sample. The actual fill count, P&L, funding and ability to survive adverse costs remain unknown.

## Reproduction and custody

Run the methods with the independently retained pins, the recorded Bun/runtime identity and byte-matching source files. Both TypeScript commands write JSON to stdout. Retain their output separately. A changed plan or a candle input outside the pinned development bundle exits 2.

```powershell
bun scripts/btc-signal-feasibility.ts plan
bun scripts/btc-signal-feasibility.ts run <verified-klines.json> <plan-sha256>
python -B research/verify_btc_signal_feasibility.py <verified-klines.json> <plan.json> <report.json> <plan-sha256> <report-sha256>
```

- Plan body SHA-256 `2b28e4d10f6a25a6b3be3cac2f949c1a6e6a96b4b1fb85e9fa27780857e6a7bb`. Exact saved plan SHA-256 `e66e21ff01517ae7813ede3d900ff13c86ca88d532d6852190716eb6c8d3972b`.
- Result body SHA-256 `3443188123ba9209b82df4a547119912398aaf5103c3310d0025cdc9d51facd4`. Exact saved result SHA-256 `a9c0cb8660ac69e4282dd21ff8c0fe24702578d09fad33f73c24232ef0eddeef`.
- The local `data/btc-signal-feasibility-v1/engine-sources.zip` contains the 36 pinned sources, dependency lock, package manifest and independent verifier. All 39 files matched on readback. Archive SHA-256 `35748a17c9fc409aeae43e9774dbc29b2f3b0168640bf9e5216a0f63daeff276`.

The independent verifier rebuilt hourly OHLC from the pinned five-minute candles and reproduced the six candidate blocks using decimal prices and rational threshold comparisons. It checked every entry and exit timestamp, holding hour, turnover and friction sensitivity, and refused a substituted result pin.

## Cost of collecting a longer window

The weaker range-release block implies about 0.35 completed cycles per day under the 75% assumption. At that rate, 25 cycles would take about 72 days. This is planning arithmetic from a small sample. It supplies no power estimate or prospective schedule.

At the measured Azure exact-hour archive size, 72 days would use about **382 GB** uncompressed. The local diagnostic verified 77 archived capture hashes against their index and sidecars and recovered every raw byte after gzip compression. Level 6 reduced the 220.3 MB of capture payloads to 27.8 MB. Applying that ratio to the Azure rate gives about **48 GB** of compressed capture payloads over 72 days. Indexes, manifests, staging, host reserve and operational variance add to that figure. The observer's 8 GiB test cap is well below either estimate. [Measured Azure capture size](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)

The compression diagnostic body SHA-256 is `780016b5ca242d7af281a6c307507c208387a19523dfafa3ad71fdcf950b8032`. It is retained in `data/btc-archive-compression-fdc80627-20261205.json`. Its source capture failed continuity. The experiment establishes byte recovery and illustrative storage cost. An off-host archive and restore drill, independent capture qualification and adequately powered economics remain open.

## Prospective sample and archive budget

`research/btc_trial_budget.py` takes an independently verified development opportunity report and a separate assumptions file. Pin both exact byte hashes before running it. It checks the receipt body and the candidate's event order and counts across disjoint, equal-duration blocks. The planner uses the lowest observed block count per calendar hour, applies the declared completion fraction, subtracts non-scoring hours, and rounds projected cycles down. It budgets capture for scoring hours plus any depth required during warmup. Keep the full depth warmup in the assumptions until the active-only coverage contract qualifies. The byte model holds raw archives through verification and excludes reserve for metadata, staging and the observer's runtime.

An optional power scenario uses a one-sided normal approximation for a single paired effect. Use the minimum useful **after-cost margin above the decision floor** and paired standard deviation in thousandths of a basis point per cycle. Set the effective sample fraction, family alpha and target power in basis points. It divides alpha by the number of attempted configurations, then inflates the required cycle count for the declared reduction in independent information. This is a stress calculation. Dependence, the additional cash/risk tests and the actual hourly bootstrap still need validation. Leaving the scenario `null` prevents a positive power verdict. The CLI grants no trial, scorer, or order access.

The December 5 run reverified all 2,160 source hours and all six candidate-block rows independently. The budget used the measured 221,158,160 bytes/hour from the exact Azure hour, the 72-hour per-run limit, the deployed 8 GiB archive cap, 25 warmup hours and 75% illustrative completion. Counts use the weakest one of three 30-day development blocks.

| Candidate / case | Projected cycles in 30 days | Required cycles | Minimum calendar and capture hours | Raw archive estimate |
| --- | ---: | ---: | ---: | ---: |
| Range release, count floor | 10 | 25 | 1,740 (72.5 days) | 384.8 GB |
| Range release, illustrative positive margin | 10 | 126 | 8,665 (361 days) | 1.92 TB |
| Shock reversion, count floor | 0 | 25 | No finite estimate at the weakest block rate | Unavailable |

For the second row, a 0.25-standard-deviation margin, 80% target, 2.5% one-sided alpha and fully independent cycles are illustrative inputs. Neither the margin nor independence has been measured for range release. A longer run on the existing collector is a poor next experiment. Under this byte assumption, 8 GiB covers 38 full capture hours before reserve. Candidate feasibility needs a higher qualified opportunity rate or a new evidence design with independently validated capture and economic power.

The three exact input and output pairs are under `data/btc-trial-budget-20261205`. Reproduce the range count case with the retained assumptions pin.

```powershell
python -B research/btc_trial_budget.py `
  data/btc-signal-feasibility-v1/report.json a9c0cb8660ac69e4282dd21ff8c0fe24702578d09fad33f73c24232ef0eddeef `
  data/btc-trial-budget-20261205/range-count-assumptions.json 1601c96780c8f7ea02960441eefb58a9905c5a71b9773a8033a2949444305a0f
python -B -m unittest discover -s research -p 'test_btc_trial_budget.py'
```

The output includes both pins, the exact assumptions and a body digest. Exit `0` means the declared inputs fit the scenario, `1` means out of budget or power unknown, and `2` means malformed or changed inputs. The expected range count exit is `1`, with body SHA-256 `a06abb0c558d9c765c5ec5f134b5156ca4f3f23b60b3b9a898840822bf11bce6`.
