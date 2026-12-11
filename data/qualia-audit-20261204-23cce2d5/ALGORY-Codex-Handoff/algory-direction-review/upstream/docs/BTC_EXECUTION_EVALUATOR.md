# BTC execution evaluator (P1A)

`src/btc-execution-evaluator.ts` is a pure, deterministic research core. It replays the draft hourly breakout (`src/btc-hourly-breakout.ts`, `draft-2`) and two baselines against already-qualified inputs, and returns an auditable trace. It is not wired to any HTTP route, registry, CLI, Fleet or order path, reads no clock, and makes no network call. Its output is not economic evidence.

Tests: `tests/btc-execution-evaluator.test.ts` (inert synthetic fixtures only).

## API

```ts
evaluateBtcExecution(input: EvaluatorInput) => {
  version, purpose, identity, market, window, config, policies, rule,
  inputs: { hoursSha256, observationsSha256, observations, funding },
  strategy: LaneResult, baselines: { flat, fundedLong: LaneResult },
  caveats, resultSha256
}
```

The input is deep-copied before use and never mutated. Any unqualified input throws; nothing is repaired.

## Inputs and refusals

| Input | Requirement |
|---|---|
| `identity` | Exactly `{ venue: 'lighter', symbol: 'BTC', marketId: 1 }` |
| `market` | `sizeDecimals`, `priceDecimals` integers 0..8; positive `minBaseAmount` at size precision |
| `window` | Hour-aligned UTC ms, `fromMs < toMs`, at most 750 hours (the funding validator's bound) |
| `hours` | Complete aligned hourly bars, validated by `evaluateHourlyBreakout`; all inside the window |
| `observations` | At most 200,000 observed book snapshots. `seq` strictly increasing, `receivedMs` non-decreasing and inside the window, `publicationMs` present. 1..200 levels per side; prices and sizes are decimal strings at exact market precision; bids strictly descending, asks strictly ascending; crossed or locked books refused |
| `funding` | Required. Validated by `validateFundingHistory` for BTC market 1 over every hour in `[fromMs, toMs)`; missing, nonfinal, duplicate or mismatched rows are refused |
| `config.capital` | Positive USDC decimal, 6 decimals max |
| `config.orderQuantity` | Exact size precision, at least `minBaseAmount` |
| `config.feeBps` | 0–100 bps with at most two decimal places. Settlement rounds the fee up once per order from exact filled price and size atoms. |
| `config.latencyMs` | 0..60,000 |
| `config.maxQuoteAgeMs` | 1..5,000 |
| `config.adverseCapBps` | 0..50 (`matchIOC` applies its own 50 bps band as well) |
| `config.maxDepthLevels` | 1..100 |
| `config.attemptWindowMs` | Greater than `latencyMs`, at most one hour |
| `config.maxAttemptsPerIntent` | 1..10 |

## Policies (recorded in every result under `policies`)

- **Decisions.** One decision at each closed hour, at `openTime + 1h`. The breakout signal is a target; the desired position is `orderQuantity` when the target is long, otherwise zero. A difference creates one intent. Differences below `minBaseAmount` are not traded and the exposure is kept.
- **Tie and no lookahead.** An IOC may use an observation only if `publicationMs > decisionMs`, `receivedMs >= decisionMs + latencyMs` and `receivedMs > decisionMs`. A book published at the decision instant is not eligible, even with zero latency.
- **Freshness.** Eligible only if `0 <= receivedMs - publicationMs <= maxQuoteAgeMs`.
- **Attempts.** At most one IOC per eligible observation. Ineligible observations are skipped (`not-after-decision`, `stale`, `publication-after-receipt`) and do not count. Retries happen only on later eligible observations, up to `maxAttemptsPerIntent`, and only strictly before `decisionMs + attemptWindowMs` (the deadline is exclusive). If a partial fill leaves a residual below `minBaseAmount`, the intent ends (`below-minimum`) and the exposure is kept. An intent also ends at the next decision or the window end. Each attempt logs `requestedAtoms` as the quantity requested before that fill.
- **Depth.** Levels beyond `adverseCapBps` from the best level, or beyond `maxDepthLevels`, are excluded. Fills use `matchIOC` unchanged: exact atoms, buys rounded up, proceeds rounded down, fees rounded up.
- **Consumption.** Version 2 holds cumulative consumed atoms by side and price within each evaluation lane for the whole window, matching Paper's policy. A new intent or snapshot cannot reset those atoms. The independent funded benchmark uses its own accounting. The older capture replay treats level updates differently. [Paper parity evidence](PAPER_PARITY.md)
- **Cash.** Cash collateral only: a buy whose cost plus fee exceeds cash is refused. No leverage, borrowing or shorting; sells never exceed the position.
- **Funding.** Each hourly row settles with `fundingPayment` on inventory held immediately before it. At equal timestamps the order is funding, then decision, then observations, so fills at a settlement instant never change that settlement. Settlement continues through bar gaps and across partial or missed exits.
- **Marks.** A mark at boundary `B` uses the latest observation with `publicationMs <= receivedMs <= B`, and only if `B - publicationMs <= maxQuoteAgeMs`. A book published after its receipt is never a mark. Open exposure without such a mark has status `unknown` and null value. A flat position has status `flat` and its value is exact cash. Repricing is exact position × best bid, not an executable exit.
- **Terminal.** No synthetic exit. Open positions are reported with the last observed quote; `markFreshness` and `indicativeBidValueMicros` follow the mark rule at `toMs`, so stale or missing marks give `unknown` and null.

## Baselines

Both use the same window, decisions, fill model, funding and costs as the strategy.

- **Flat:** cash equal to capital, no position.
- **Funded long:** a long decision at every UTC hour from `fromMs`, independent of strategy bars and their gaps. It fills at the first eligible observation after `fromMs + latencyMs`, with the same `orderQuantity`, cash, IOC, retry and funding rules, and no terminal sale.

The random long/flat null with matched exposure (see the preregistration discussion) is not implemented here.

## Output

Each lane has `events` (funding, decision, skip, attempt, intent-end), a `terminal` state, a `summary` of counts, fees, funding and traded atoms, and:

- **`equityGrid`:** one point per UTC hour boundary from `fromMs` to `toMs` inclusive. The first point precedes all events and equals initial cash. Each later point follows every funding settlement, decision and receipt at or before its timestamp. Each point gives cash, position, mark status, mark bid and publication time, and `equityMicros` (cash plus best-bid repricing, exact cash when flat, null when the mark is unknown). The final point at `toMs` closes the half-open window; funding at `toMs` belongs to the next window and is excluded.
- **`roundTrips`:** each opens with the first fill from zero position and closes when the position returns fully to zero. It records bought and sold atoms, quote and fee totals, funding settled in between, and `cashChangeMicros` (cash at close minus cash before the opening fill). An unfinished trip is reported once as `openRoundTrip` with null close values.

The flat baseline also has an `equityGrid` at initial cash. No verdict or profit figure is produced. Amounts are integer strings: cash in micro-USDC, positions in size atoms. `resultSha256` is a SHA-256 of the canonical (key-sorted) result body; any change to inputs or config changes it.

## Capture depth and statistics

`extractBtcArchiveDepth` in `src/archive-audit.ts` projects locally integrity-checked BTC market 1 captures into evaluator-shaped depth. It verifies the raw and embedded hashes with the existing archive audit, replays snapshot-rooted fragments with the original local receipts, and binds each observation to its file, frame, nonce and timestamps. It refuses overlapping or interleaved roots and precision or output limits. It excludes legacy and clock-broken chains and does not fill gaps. Its result identifies local integrity and leaves `coverageQualified` false. Continuous qualified execution coverage, off-machine copies and freshness still need separate evidence.

The archive CLI writes one JSON result to stdout. Supply the half-open Unix millisecond window and the exact recorded market precision. The output cap is enforced without downsampling. For a long hourly strategy window, pass `--mark-lookback-ms` and `--attempt-window-ms` together using the exact evaluator freshness and attempt bounds. The projector still validates the full archive and retains every receipt in each UTC boundary’s valuation lookback and IOC attempt window. An empty result means no accepted observations were found for that selection.

```powershell
bun run scripts/extract-btc-depth.ts --archive data/archive --from-ms 1794355200000 --to-ms 1794355260000 --price-decimals 2 --size-decimals 5 --levels 8 --max-observations 2000
```

Run the bundled synthetic fixture from the repository root. With research dependencies installed, `--statistics` runs the base and adverse configurations through the paired worker and verifies its digest against the submitted bytes. A missing valuation returns its timestamp and lane as inconclusive. See [BTC trial statistics](BTC_TRIAL_STATISTICS.md).

```powershell
bun run scripts/btc-evaluator-smoke.ts --statistics
```

## Verification before using real data

- **Real inputs and holdout:** frozen preregistration, registry admission, and either proof the historical holdout was unused or a prospective holdout.
- **Statistics and comparison:** the paired worker runs on synthetic fixtures. A preregistered decision rule and attempt-aware comparison still need their own evidence and enforcement.
- **Fee evidence:** the evaluator accepts the declared Standard, Plus and Premium rates. Live account settings and venue settlement still need verification.
- **Mechanics agreement:** compare actual evaluator and Paper traces from common qualified inputs, including order spacing, quote admission, minimum notional, margin and depth caps. Use the independent engine comparison for a separate check.
- **Funding semantics:** public history only; account settlement and venue corroboration remain unproven.
