# BTC execution evaluator (P1A)

`src/btc-execution-evaluator.ts` is a pure, deterministic research core. It replays the draft hourly breakout (`src/btc-hourly-breakout.ts`, `draft-2`) and two baselines against supplied inputs and returns an auditable trace. The offline smoke and isolated trial rehearsal call it. It reads no clock, makes no network call and has no order authority. Economic interpretation requires independent input qualification and trial admission.

Synthetic checks are in `tests/btc-execution-evaluator.test.ts` and `tests/paper-orders.test.ts`. The latter compares the actual Paper order path to recorded-book replay.

## API

```ts
evaluateBtcExecution(input: EvaluatorInput) => {
  version, purpose, identity, market, window, scoringStartMs, config, policies, rule,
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
| `market` | `sizeDecimals`, `priceDecimals` integers 0..8; positive `minBaseAmount` at size precision; `minQuoteAmount` in exact USDC micros (nonnegative here and positive for bound trials) |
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
- **Submission and execution.** Version 5 submits against a fresh reservation quote already observable at submission. If the decision has no fresh quote, it waits for one inside the intent window. A fill requires `publicationMs > submittedMs` and `receivedMs >= submittedMs + latencyMs`. The reservation quote cannot fill its own IOC.
- **Freshness.** Eligible only if `0 <= receivedMs - publicationMs <= maxQuoteAgeMs`.
- **Attempts.** Each IOC has its own reservation and latency. A retry waits at least one second after the last completed attempt and submits on a new eligible observation. The deadline `decisionMs + attemptWindowMs` is exclusive. Admission rejections and settlement outcomes count toward `maxAttemptsPerIntent`. If a partial fill leaves a residual below `minBaseAmount`, the intent ends (`below-minimum`) and keeps the exposure. The next decision or the window end also ends the intent.
- **Depth.** Levels beyond `adverseCapBps` from the best level, or beyond `maxDepthLevels`, are excluded. Fills use `matchIOC` unchanged: exact atoms, buys rounded up, proceeds rounded down, fees rounded up.
- **Consumption.** Version 4 fences consumed atoms by side and price until a fresh opposite best quote equals or passes that tick. A quote must have been published after the most recent fill receipt at the tick. A same-time or older revisit, a different snapshot ID, or omission from the visible depth cannot release those atoms. Both lanes record each release and retain independent consumption. [Paper parity evidence](PAPER_PARITY.md)
- **Cash and venue minimum.** An opening IOC reserves the full request and fee using Paper's 50 bps opening collar and exact quote rounding. It can spend only the reserved and currently available cash. Check the requested quote notional at the best price before submission and again at settlement. A legal request can partially fill for less than the quote minimum. The evaluator is fully cash-collateralized and reductions use available inventory without reserving opening cash.
- **Funding.** Each hourly row settles with `fundingPayment` on inventory held immediately before it. At equal timestamps the order is funding, then decision, then observations, so fills at a settlement instant never change that settlement. Settlement continues through bar gaps and across partial or missed exits.
- **Marks.** A mark at boundary `B` uses the latest observation with `publicationMs <= receivedMs <= B`, and only if `B - publicationMs <= maxQuoteAgeMs`. A book published after its receipt is never a mark. Open exposure without such a mark has status `unknown` and null value. A flat position has status `flat` and its value is exact cash. Repricing is exact position × best bid, not an executable exit.
- **Terminal.** No synthetic exit. Open positions are reported with the last observed quote; `markFreshness` and `indicativeBidValueMicros` follow the mark rule at `toMs`, so stale or missing marks give `unknown` and null.

## Baselines

Both use the same window, decisions, fill model, funding and costs as the strategy.

- **Flat:** cash equal to capital, no position.
- **Funded long:** stays in cash through the initial warmup. Its first long decision comes at `scoringStartMs`, the first candidate-eligible close inside the replay window, regardless of that bar's strategy target. It targets long at subsequent hourly closes with the same quantity, execution, cash and funding rules. Open inventory carries through the end of the window.

The random long/flat null with matched exposure (see the preregistration discussion) is not implemented here.

The v6 venue grid revalues both exposed lanes on the same cutoff after the cash, IOC, and funding timeline has been computed. A flat point is exact cash. An exposed point without a causal mark is unknown. The report pins the grid digest and retains indicative best-bid valuations alongside the venue-mark equity. Existing v5 inputs retain their best-bid semantics. [Source-bound venue marks](BTC_PREFLIGHT_BINDING.md#source-bound-venue-marks-in-v6)

## Output

Each lane has `events` (funding, decision, reservation, skip, attempt, liquidity release, intent end), a `terminal` state, a `summary` of counts, fees, funding and traded atoms, and:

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
- **Mechanics agreement:** the synthetic comparison exercises the full reserve, adverse repricing, the quote minimum, fractional fees, and a legal partial. The offline paired valuation audit matched 459 causal revaluations on retained snapshots. The source-bound v6 fixture reconciled 37 Paper ledger checkpoints with exact quote arithmetic. Qualified venue tapes for an eligible candidate, venue order timing and actual account funding remain open. [Paired valuation audit](PAPER_PARITY.md#paired-venue-mark-valuation)
- **Funding semantics:** public history only; account settlement and venue corroboration remain unproven.
