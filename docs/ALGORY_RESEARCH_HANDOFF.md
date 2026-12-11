# ALGORY terminal / Research Lab implementation and release gates

See the [original Carbon 4 playbook and full Qualia review archive](QUALIA_REVIEW_ARCHIVE.md) for the detailed P0-P8 execution guidance and companion evidence.

**December 12, 2026 checkpoint:** [current disposition, evidence and complete change inventory](ALGORY_CHECKPOINT_20261212.md). The canonical [BTC checklist](BTC_ROADMAP.md#backlog) is **44/83 (53.0%), 39 open**.

## Priority and scope

The earlier advisory response was a plan, not a claim that its UI changes already existed. This implementation prioritizes usable research first, honest tactical presentation second, and explicit operational/live gates third. It does not enable real-money execution, submit transactions, collect keys, automatically optimize strategies, or assert profitability.

## Current workspaces (2026-11-28)

Trading opens first. Wide screens show the market bar and balances above the chart and paper ticket, with positions under the chart and history below both. On phones use **Go to workspace** and **Jump to order ticket**. The chart shows recorded market snapshots or realized paper equity and identifies its source in the toolbar.

Research Lab shows dataset, strategy, validation mode and job status in the header. Use **Prior experiments** to reopen a saved run. Configure data, strategy and costs in the setup column and use the adjacent validation panel on wider screens. Narrow screens stack the controls. Run progress and retained evidence stay with the validation panel. Synthetic data requires the explicit **Load synthetic demo** action.

The workflow grouping draws on [Vibe-Trading](https://github.com/HKUDS/Vibe-Trading/blob/main/guides/research-lab.md). Panel hierarchy draws on [OpenBB Workspace](https://docs.openbb.co/workspace/analysts/dashboards), and chart placement draws on [Jesse](https://docs.jesse.trade/docs/charts/interactive-charts). ALGORY uses its own frontend and recorded paper data.

## Implementation

| Item | Concrete implementation |
|---|---|
| ALGORY workspace | Graphite surfaces, teal navigation, amber paper status and rose danger controls. The grouped desktop rail and compact phone picker share the same destinations. System font stacks and tabular figures keep the interface local. |
| Command center | Paper equity and realized P&L from the paper ledger, latest experiment equity/drawdown, actual journal feed/paper trade tape, health/outbox status, incubation table and rule-based coach brief. |
| Radar/family map | Counts derive from stored experiments and registered strategies. Radar is decorative; family dots are catalog grouping, not learned similarity or simulated populations. No fabricated generations, returns or FULL badges. |
| Unified Research Lab | Replaces the main legacy Backtest Lab UI with four explicit stages: data, strategy, risk/costs, validation. Registry includes existing baselines and all four research candidates. |
| Explicit data | No default synthetic run. Upload actual Kline JSON or legacy OHLC JSON; demonstration data requires explicit click and remains labeled demo. Row/file bounds, source/symbol/product metadata, chronology/cadence/gap diagnostics and hashes. |
| Costs and sizing | Fixed notional versus risk budget explained; fee/full-spread inputs and approximate round-trip friction. No guarantee of stop loss, leverage or risk-per-trade sizing. |
| Validation | Quick screening, three chronological frozen-parameter test folds with metadata-only train windows, and real doubled-cost sensitivity. No fitting/search, no claim of untouched data or statistically validated edge. |
| Results | Plain-English verdict, sampled actual simulated equity, fees, expectancy, wins/losses, exposure/duration approximations, turnover, monthly MTM changes, provenance identities, fold/scenario details, explicit unknowns and trade inspection. |
| Execution efficiency | One isolated worker at a time, cancel by worker termination, 120s budget, exact-input caching bound to engine/strategy source identities, persistent SQLite experiment history and restart interruption status. Worker does not hold up paper server event loop during replays. |
| Prior workflows | Existing manual-paper order, cancellation/recovery, fleet and agents views retained. Research does not authorize or install fleet configurations. Old API experiment records remain stored; not silently converted into new validated evidence. |

## How to use it

1. Cold-start this updated checkout through the desktop launcher (or stop/start its managed instance). It rebuilds browser assets before launching. The separate original port-3000 checkout is not updated by this source change. Default launcher URL is http://127.0.0.1:3001.
2. Open **Command center** for telemetry, or **Research Lab** to investigate a strategy.
3. For a UI tutorial, explicitly choose **Load synthetic demo**, keep a baseline strategy, then run Quick screen. Results are illustrative only. Hourly demo sampling cannot support completed-minute research candidates; an insufficient result is correct.
4. For actual research, upload a provenance-documented candle dataset, declare its venue/symbol/product, choose a strategy, freeze parameters, set realistic fees/spread and conservative fixed notional.
5. Inspect data cadence/gaps before evaluating. Completed-minute candidates require genuine 1–5 second observations; the service does not expand hourly/minute candles into invented seconds.
6. Compare chronological folds and cost stress; inspect trade records and unknowns. Screens are not deployment approval. Prior experiments can be reopened without rerunning identical inputs.

Accepted Kline input example (array, epoch milliseconds):

```json
[
  {"openTime":1700000000000,"closeTime":1700000000999,"open":100,"high":101,"low":99,"close":100.2,"volume":12},
  {"openTime":1700000001000,"closeTime":1700000001999,"open":100.2,"high":101,"low":100,"close":100.5,"volume":10}
]
```

Two rows demonstrate format, not sufficient research history. Legacy rows use ISO `time` plus OHLC. Their end-time conversion uses the inferred median cadence for every bar and preserves missing intervals as gaps; inferred durations that overlap another observation are refused. Actual durations remain unknown. Missing volume is declared rather than treated as proven zero volume. Do not label resampled or synthetic data as actual high-resolution observations.

## Remaining from the earlier advisory response — and why

| Remaining item | Why not complete / next requirement |
|---|---|
| Proven after-cost edge | Cannot be delivered as a source-code feature. Needs relevant long history, predeclared hypotheses, properly separated evaluation and future observed results. None of the four candidates is declared profitable. |
| Automatic verified historical acquisition | UI accepts bounded uploads; existing CLI collection tools remain. Authenticated/venue-qualified dataset ingestion, licensed vendor selection, independent provenance and incremental data catalog are separate work. User-entered metadata is not authenticity. |
| Full multi-venue strategy economics | Candle lane lacks funding cash flows, spot borrow constraints, margin/liquidation/depth and market impact. Existing explicit capture-funding replay remains a separate fleet replay path; independently corroborated venue semantics remain absent. |
| Extra-delay / missed-fill stress | UI explicitly marks delay scenario unavailable; no delayed engine was invented. Requires reviewed configurable execution model and replay fixtures. Detailed capture replay exists separately, not unified in this upload job API yet. |
| Optimization / parameter stability / benchmark comparison | Folds use fixed parameters and do not train/select. Parameter grids, independent attempt accounting, benchmark controls, nested holdouts and sensitivity surfaces need separate implementation. Avoid presenting metadata train windows as fitting. |
| Monte Carlo fan / confidence intervals / Sharpe / correlation | No dependence-aware resampling/aligned-return estimator implemented. Visual mock data would mislead. Shows N/A or explicit unavailable rather than fake precision. |
| Genetic evolution and thousands of clustered simulations | No GA engine/search population exists. Radar uses real experiment counts; map groups actual registry entries, not learned clusters. Requires bounded search, trial tracking and anti-overfit validation first. |
| Risk-percent sizing | Current historical engine uses fixed notional. True stop-distance/volatility-aware risk sizing with fees, gaps, contract precision and account caps requires a reviewed shared sizing contract. |
| Actual signer and authenticated reconciliation | Isolated testnet coordinator/adapter foundations already exist. Actual pinned WASM/glue, secure credentials, authenticated account/order/fill collectors and real venue sandbox evidence are not established. No mainnet route added. |
| Scale-normalized real account risk | Testnet bridge rejects mixed product scales. Production account-currency normalization across instrument metadata, pending orders and live account economics remains necessary. |
| Venue-native protective orders / independent watchdog | Local monitoring is not downtime-proof. Need confirmed native reduce-only stops, size/update recovery and independently hosted exposure monitoring. |
| Production deployment and remote recovery evidence | Snapshot verification/outbox exist. Actual remote backend provisioning, encryption policy, separate alert channel, clean-machine restore drill and host supervision are operator/environment work, not fabricated by UI. |
| Tiny-live pilot / scaling / meaningful returns | Intentionally not performed. Only after trusted execution, protections and candidate evidence. Requires explicit operator funding/authorization and capital that can be lost. |

## Known limits and honesty

- A positive screen means modeled profit on supplied data, not a reliable edge; even one positive trade may produce that descriptive label. Independent sample size and statistical confidence are not inferred.
- Spot short borrow availability/costs and perpetual funding/liquidation are not modeled in the historical lane; result warnings disclose this. Do not treat those screens as economically complete.
- Fold test windows start fresh with their own warmup, no prior training-feature transfer. They are repeated chronological fixed-rule tests, not a model-selection engine.
- Returned equity is bounded to 2,000 points and trade display to 1,000 records, with explicit truncation; diagnostics use full internal results. Storage/history currently retains experiments rather than silently deleting failures; operators must monitor disk.
- Journal feed is polled and can be stale; UI reports fetch failures, does not certify continuous real-time delivery. Account and research equity are explicitly separate.
- Closing/stopping the application still takes local monitoring offline. No graphic changes that fact.

## Verification

- The 2026-11-28 revision passed typecheck, the production build, all 567 Bun tests and all 12 desktop/mobile Edge tests. The responsive review exercised all ten destinations at five widths from 360 through 1440 px.

### Historical verification of the original Research Lab

- Final full unit/integration regression: **543 passed, 0 failed; 3,604 assertions across 69 files**. TypeScript check passed.
- Production build passed: 46 modules, approximately 349KB JS and 49KB CSS before gzip. Diff whitespace check passed (only existing LF/CRLF normalization warnings).
- Full desktop/mobile Edge E2E: **8 passed**, covering existing manual-paper order/recovery/cancellation workflows plus new research and command-center views.
- After the gap-import review fix, both desktop and mobile research E2E reran: **2 passed**, including legacy missing-interval preservation, synthetic demo, worker results, fold selection, foreign-origin refusal, no live approval and horizontal overflow checks.
- Independent read-only review findings were fixed and targeted source-review/research tests passed. Browser screenshots are generated under ignored test-results for review; automated layout/interaction checks do not substitute for operator visual preference feedback.

The initial full run exposed the existing source-review allowlist rejecting the recently committed root Dashboard.cmd. The exact filename was added to both source allowlists, and the full rerun above is clean. No validation gate was bypassed.

Independent review also fixed legacy OHLC gap stretching, protected canceled/completed jobs from late worker errors, handled synchronous worker startup/dispatch failures, and bound cache identity to transitive strategy helpers and engine sources. The complete engine identity is persisted with each new job. Regression source-review allowlists now explicitly include the existing Dashboard.cmd launcher rather than rejecting the whole tracked tree; no arbitrary extension allowance was added.
