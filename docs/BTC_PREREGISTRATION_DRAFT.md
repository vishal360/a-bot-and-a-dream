# BTC preregistration draft: hourly long/flat breakout

Status: **draft, not frozen.** No scored test may run until every item in the freeze checklist is complete and the frozen document's hash is recorded in the research trials registry. Nothing in this draft is a result or a claim of edge.

## Hypothesis

Persistent flows sometimes carry BTC perpetual prices beyond their recent hourly range for long enough to exceed trading costs. A fixed, transparent breakout rule on completed hours should earn more than a funding-inclusive buy-and-hold benchmark after costs, without unacceptable drawdown. The expected outcome may well be "inconclusive": an hourly rule produces few independent trades in 90 days.

## Rule (implemented, research-only)

Source: `src/btc-hourly-breakout.ts` (`btc-hourly-breakout-draft`, version `draft-2`). It remains outside the strategy registry, Fleet and Research Lab. The explicit Stage A and Stage B research runners both pin its source. It produces a **signal target** (long or flat) per completed hour. Position, fills, costs and P&L are the evaluators' responsibility. Tests are in `tests/btc-hourly-breakout.test.ts`. [Stage A and Stage B evidence](BTC_HOLDOUT_RUNNER.md)

- **Market:** Lighter BTC perpetual, market ID 1. Long or flat only.
- **Bars:** complete UTC hours, each built from exactly 12 consecutive 5-minute candles. Partial hours are dropped, never filled. Sparse inputs, unsafe timestamps and non-finite hourly volume sums are refused.
- **Signal long:** while the target is flat, an hour that closes above the highest high of the previous 24 hours.
- **Signal flat:** while the target is long, an hour that closes below the lowest low of the previous 12 hours.
- **Warmup:** 24 prior contiguous hours. Each signal also reports the actual current contiguous run length.
- **Gaps:** a missing hour resets history. If the target is long, the first completed bar after the gap signals flat (propose flatten at that observation), and warmup restarts.
- **Parameters:** fixed (24/12). No search, no recursive indicators.
- **Cadence:** provisional. Hourly is chosen from the screening data; it stays provisional until qualified execution evidence exists.

**Signal target versus exposure.** A signal changes the target only. Actual exposure, and the funding it pays or receives, persist until a later modeled fill. That includes the gap case: exposure carried through a gap keeps its funding until a fill is modeled. Candle ranges or the next bar's open alone cannot price that fill.

## Data inputs

- **Screening candles:** sealed bundle `[2026-08-30, 2026-11-28)`, 25,920 contiguous 5-minute candles. Bundle digest `f85e19440c20fde31e565b33811b3e7ed3eb9e50350cdbf79655097d726ef2e1`, normalized klines digest `2ec8ff3ba133a22c4f66ed586df6daeff63228839d0e82d4c99ffed762c13b9a`. Venue trade candles: screening only, not depth or fills.
- **Funding:** public hourly history for BTC market 1, 2026-08-30 00:00 to 2026-11-27 23:00 UTC inclusive (2,160 rows). Public history, not account settlement. Comparison status: [LIGHTER_FUNDING_EVIDENCE.md](LIGHTER_FUNDING_EVIDENCE.md).
- **Execution evidence:** **missing for the prospective trial.** The first eligible close occurs 25 hours after the start, and a fill must follow inside the half-open window. At least 26 full hours are needed to allow that first fill and 27 to allow one complete round trip. For this hourly rule, a hypothetical floor of 25 closed cycles needs at least 75 complete hours even with alternating signals and perfect fills: the production capacity check allows only 24 cycles at 74 hours. This is a mathematical minimum, not an estimate of observed trade frequency or a proposed holdout window. See the [data verdict](BTC_DATA_VERDICT.md) for the displayed-book diagnostic and the coverage still required for fills, slippage and capacity.

## Split and holdout

**Current disposition:** The [registry calendar](BTC_RESEARCH_CALENDAR.md) records the entire August 30-November 27 interval as admitted development data. The original 60/30 split below is historical; its final 30 days cannot be an untouched holdout. Any future test needs a fresh prospective window and a surviving candidate. The [production scoring path](BTC_HOLDOUT_RUNNER.md) has since been exercised with synthetic registrations; this draft has no frozen registration or scored result.

Original split proposal:

- **Proposed historical screen:** development `[2026-08-30, 2026-10-29)` (60 days) and historical holdout `[2026-10-29, 2026-11-28)` (30 days). This is a screen, not the final gate.
- **Using the historical holdout requires proof it was never used:** registry records showing no prior evaluation of any rule on that period, and no other evidence of inspection for this hypothesis. Without that proof, the historical holdout is treated as development data and a **fresh prospective holdout** that starts after the freeze is used instead.
- Warmup bars at the start of each period come only from that period, so no holdout bar informs a development decision or the reverse. Any holdout is opened exactly once and becomes development data immediately afterwards.
- **Final gate:** positive prospective evidence collected after the freeze, priced on qualified execution evidence. A historical screen alone cannot pass it.

## Benchmarks

- **Flat:** no position; zero return before any fixed costs.
- **Funding-inclusive buy-and-hold:** targets the same base quantity as the candidate from the opening boundary. Recorded IOC fills determine when exposure starts. It pays or receives funding on the exposure held before each boundary. Terminal equity uses a fresh bid mark for both lanes. There is no assumed exit fill or exit fee. The report must show any position still open at the end.

## Execution and cost model (to be fixed before freeze)

- **Fill pricing, two lanes:**
  - **Screening scenario:** may use an explicitly labeled **provisional open proxy** (the next hour's open after the signal) plus declared costs. Its results are screening only.
  - **Execution-evidence holdout:** fills are priced from qualified quotes observed after the decision time plus the latency allowance, with depth at the chosen size.
- **Fee scenarios.** The operator selected Standard for regular BTC IOC orders on 2026-11-29. The baseline uses 0 bps maker and taker fees. The adverse Standard case increases spread and delay with the same fee profile. Plus and Premium are comparison scenarios. [Lighter trading fees](https://docs.lighter.xyz/trading/trading-fees)

  | Tier | Regular taker fee | Stated taker latency |
  |---|---|---|
  | Standard | 0 bps | 300 ms |
  | Plus | 0.5 bps | 300 ms |
  | Premium, zero staked LIT | 2.8 bps | 140 ms |

- **Fee tier and order path.** Use the [Standard fee binding](../research/lighter-btc-standard-fee.json) for the regular IOC research protocol. The freeze CLI checks its exact bytes against the recorded digest and matches the maker and taker rates to the protocol. Advanced/TWAP and RFQ are outside this order path. Verify the actual account configuration separately before venue execution.
- **Latency allowance:** **missing.** Stated venue latency is not measured end-to-end latency.
- **Spread and slippage:** a [displayed-book diagnostic](BTC_DATA_VERDICT.md#displayed-spread-and-depth-at-size) measured three candidate sizes. Binding the actual sensitivity cases still requires representative qualified depths and latency evidence.
- **Size:** **missing.** A feasible fixed notional must be chosen from measured depth.
- **Funding:** causal. Exposure held immediately before an hourly settlement pays or receives that hour's public funding value, until a modeled fill changes the exposure. Account-level settlement is unverified and is reported as such.
- **Sensitivity range:** declared before freeze: a base case and at least one adverse case for fees, spread/slippage and latency. Results must be reported for every declared case.

## Uncertainty and rejection criteria (to be fixed before freeze)

- **Uncertainty:** a dependence-aware interval for excess return over each benchmark, for example a block bootstrap of hourly returns. **Missing:** block length, number of resamples and confidence level.
- **Reject or mark inconclusive if any of these holds in the holdout, under the adverse cost case:**
  - excess return over funding-inclusive buy-and-hold is not positive;
  - the lower bound of the declared interval for excess return over flat is not above zero;
  - maximum drawdown exceeds the declared risk bound (**missing:** value);
  - fewer completed trades than a declared minimum (**missing:** value).
- **Multiplicity:** one rule, one parameter set, one holdout opening. Every attempt, including failed or abandoned ones, is recorded in the registry.
- A rejected or inconclusive result means stay flat. Any redesign is a new hypothesis and needs data the rule has not seen.

## Freeze checklist

- [x] Rule implemented with fixed parameters and fixture tests.
- [x] Screening and funding inputs identified by digest or exact range.
- [x] Proposed historical screen periods defined.
- [ ] Proof that the historical holdout was never used, or a fresh prospective holdout defined.
- [x] Standard regular IOC research profile selected and bound to the public schedule. The remaining freeze gates stay open.
- [ ] Latency allowance, size, and spread/slippage values set from qualified execution evidence or explicitly bounded assumptions.
- [ ] Sensitivity cases declared.
- [ ] Uncertainty method parameters and every rejection threshold filled in.
- [ ] Scored evaluation path implemented, writing registry rows, with tests, keeping the open-proxy screen and the execution-evidence lane separately labeled.
- [x] Plan-only critic review of this document, with no market data or results. Repeat the review with the final values when drafting the prospective protocol.
- [ ] Final document hash recorded in the research trials registry before the first scored run.

## Plan-only review

The December 4 review used the draft, rule, evaluator, and protocol contracts. Three findings constrain the next draft.

1. **Window and trade count.** After 24 warmup bars, the first eligible decision comes at the close of hour 25. A decision at the end of the half-open window cannot fill. Even with perfect fills, at most `floor(max(0, windowHours − 25) / 2)` complete trips fit. For example, a proposed 30-trip floor requires at least 85 complete hours even under that ideal case. The current recorder command is capped at 72 hours per run, so that example would also require longer capture support and a larger evidence budget. Choose a window and trade floor with prospective power justified separately from development-only activity. The current Azure 25-hour run checks continuous capture through warmup.
2. **Comparable terminal economics.** The benchmark and candidate share size, fees, mark freshness, and funding order. A terminal bid mark is an indicative valuation. State this explicitly and keep the proportion of open terminal positions visible when judging results.
3. **Freeze blockers.** Keep execution-size evidence, measured latency and stressed latency distinct, and pin the bootstrap settings, drawdown and evidence gates before observing the holdout. Count the four stress scenarios as paired uses of the same sample. A veto or insufficient sample keeps the candidate flat.

```powershell
bun scripts/critique-btc-plan.ts <prospective-protocol.json>
```

The JSON report pins the exact plan bytes and returns the decision-hour and closed-trade ceilings. Exit 0 means the listed checks found no changes, exit 1 flags changes, and exit 2 means invalid input. The checker reads only the supplied JSON. Protocol declarations do not establish custody, prove statistical power, or authorize freeze, scoring, or orders. The BTC evaluator binding separately enforces the hard trade-capacity bound at freeze and preflight.

For a plan that would use Lighter's sealed REST candles in Paper, include its
pinned Standard evaluator binding:

```powershell
bun scripts/critique-btc-plan.ts <prospective-protocol.json> --rest-candle-binding <evaluator-binding.json>
```

The critic checks the binding's protocol and evaluator plan digests. It flags a
deadline that closes before the collector's minimum finality delay plus IOC
latency. It also flags the difference between the historical close and actual
candle availability even if the IOC window is longer. [Observed candle clock](PAPER_PARITY.md#closed-candle-availability)

### Same-venue signal opportunity check

The December 5 development diagnostic used only the verified Lighter BTC market 1 candles from `2026-08-30T00:00:00Z` to `2026-11-28T00:00:00Z` (exclusive). It paired the fixed rule's long and flat signal switches before the exclusive end across 2,160 complete hours. It also restarted the rule in cash with a fresh warmup in each of the 60 overlapping 31-day windows beginning at UTC midnight. The full span had 23 complete signal cycles. Per 31-day window, the minimum was 4, the median 8, and the maximum 10. An independent Decimal calculation matched every signal-pair timestamp and all 60 counts.

These are development signal counts. Prices were used only to derive the published signal. The windows overlap, and the diagnostic evaluated neither fills nor returns. This sample offers no support for expecting 25–30 completed round trips in one month for this draft. Continue the feasibility check on a fresh hypothesis before freezing any confirmation horizon.

The local receipt is `data/btc-hourly-signal-opportunity-20260830-20261128.json`. Its canonical body SHA-256 is `4ce6a825ca7519d141633ff55746e5fa9ffe9fce74c47b84531cbe026b489c20`. The receipt binds the normalized candle hash and the rule source hash. [Sealed Lighter candle bundle](LIGHTER_CANDLES.md)
