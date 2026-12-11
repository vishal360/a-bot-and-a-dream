# BTC evaluator protocol binding and input preflight (offline P1)

`src/btc-preflight-binding.ts` maps a prospective BTC protocol and separately hashed binding
to the v3 evaluator. It checks the structure and exact byte identity of candles, observed
books, funding and the fee artifact before the eventual scored runner can use them.
The caller supplies the bytes, current checkout's engine identity and verification time. The module is offline
and records checks without evaluating trading lanes. Every result reports
`authority: { scoring, holdoutAdmission, registryWrite, orders, promotion, economicClaim }` all
`false`. A `structure-checked` result applies to the supplied data shape and hashes. Feed
continuity, venue provenance, the registered freeze and release evidence are separate gates.

## Why a separate binding document

The frozen protocol (`algory-holdout-protocol-v1`) cannot express the v3 configuration. It has no
order quantity, quote freshness, attempt window, attempt limit, market precision, minimum size,
bootstrap seed or minimum periods. The `algory-btc-evaluator-binding-v1` document supplies these
settings and names the protocol by its canonical SHA-256 and the fee artifact by its byte SHA-256.

### Commit the evaluator plan before registration

1. Set the binding's `stressLatencyMs`. It must exceed base latency and finish before `attemptWindowMs`.
2. Compute `btcEvaluatorPlanDigest(binding)` and write it to `protocol.btcEvaluatorPlanSha256`. The digest covers every binding setting except `protocolSha256`, so the two files can reference each other without a hash cycle.
3. Compute the protocol's canonical digest with `validateHoldoutProtocol(protocol).protocolSha256` and write it to `binding.protocolSha256`. Pass the binding file with `--binding` to `scripts/research-holdouts.ts validate` or `freeze`. Both commands run the same mapping, fee, stress and risk-bound checks that preflight will run after the window ends.

The plan pins the Standard baseline, higher latency, Plus-fee sensitivity, and one-level depth sensitivity through the engine's scenario source hash. The engine must also include the snapshot, frozen evaluator, decision and statistics worker sources. Older protocol records without the plan field remain inspectable. They have no committed scenario plan. The protocol's existing material gates still apply at registration.

## Mapping (protocol + binding -> evaluator v3)

Each row is exact. Anything else is rejected with `{ field, value, reason }`.

| Evaluator value | Source | Rule |
| --- | --- | --- |
| `capital` | `protocol.config.capital` | Exact USDC micros via `units(.., 6)`; float drift (for example `10000.0000001`) is rejected. |
| `orderQuantity` | `binding.sizing.orderQuantity` | Must equal `floor(notionalPerOrderUsd / referencePrice)` at size precision, in BigInt atoms; never rounded up; at least `minBaseAmount`. |
| (benchmark) | `protocol.benchmarks.fundingInclusive` | `perp-hold-long` only, and its notional must equal the order notional (v3 runs the funded long with the same quantity). `perp-hold-short` is rejected. |
| (leverage) | `protocol.config.leverage` | Must be `1`: v3 is cash collateral only. |
| `feeBps` | `protocol.costs.takerFeeBps` | Fee artifact bytes must pass the existing `verifyLighterBtcFeeBinding` for the protocol's tier; the binding must name those exact bytes; a satisfied `fee-tier` gate must reference them. Standard is 0 bps. |
| `latencyMs` | `protocol.costs.executionDelayMs` | The binding's tested latency must equal it, and it must be at least the tier's published regular IOC taker delay (`LIGHTER_REGULAR_IOC_TIERS`; Standard: 300 ms). 299 ms is rejected. |
| `adverseCapBps` | `protocol.costs.worstPriceBps` | At most 50 (evaluator cap). The protocol allows up to 1000; those values are rejected, not clipped. |
| `maxDepthLevels` | `protocol.costs.maxDepthLevels` | At most 100 (evaluator cap; protocol allows 5000). |
| `maxQuoteAgeMs`, `attemptWindowMs`, `maxAttemptsPerIntent` | binding | Evaluator bounds; `attemptWindowMs > latencyMs`. |
| `window` | `protocol.window` | Half-open `[start, end)`, at most 750 hours, and longer than the 24-hour in-window warmup. |
| `confidenceBps` | `protocol.uncertainty.alpha` | `10000 - units(alpha, 4)`; the statistics worker accepts 8000..9990. Alphas needing more than 4 decimals are rejected. Interpreted as a two-sided percentile interval at `1 - alpha`. |
| `meanBlockPeriods` | `protocol.uncertainty.meanBlockSeconds` | Whole hours only (`seconds % 3600 == 0`). |
| `replications`, `minimumTrades` | protocol | 100–5,000 bootstrap replications and 1–10,000 minimum closed round trips. The worker's tail rule is `replications x (1 - confidence) / 2 >= 1`. |
| `seed`, `minimumPeriods` | binding | `seed` in 0..2^32-1. `minimumPeriods` must be greater than the block length and at most the number of hourly returns. |
| candidate | `protocol.candidates` | Exactly one: `btc-hourly-breakout-draft`, `params: {}`, and `artifactHash` equal to the SHA-256 of `src/btc-hourly-breakout.ts` inside the locked engine closure. |

`verifyEvaluatorReportBinding(preflight, report)` lets a future runner check that a report used
exactly the preflight's version, identity, rule, window, market, configuration and input digests.

## Inputs bound by exact bytes, and why

| Input | Bound as | Why it must be exact bytes |
| --- | --- | --- |
| Protocol | SHA-256 of the supplied bytes, plus the canonical protocol digest | The frozen registration identifies the protocol by its canonical digest; the bytes record what was actually read. |
| Binding | SHA-256 of bytes and canonical plan commitment | The plan commits settings at registration. The exact byte digest records the consumed artifact. |
| Fee artifact | SHA-256 of bytes, named by the binding and the fee gate | The fee rate is an economic input; the published schedule is verified field by field. |
| 5-minute candles | SHA-256 of bytes; hours are derived with the existing `aggregateCompleteHours` | Signals come only from these bars. Holdout admission does not record candles today, so this is the only place they are bound. Hour bars are a deterministic derivation, so the raw 5-minute bytes are the input, not hour bars someone built elsewhere. |
| Observations | SHA-256 of bytes, plus the evaluator's own canonical digest | Fills, marks and freshness depend on every level and timestamp. Pretty-printed bytes are a different exact input with the same evaluator digest; both are recorded. |
| Funding history | SHA-256 of bytes, plus its validated `sourceDigest` | Funding changes cash. The evaluator's `validateFundingHistory` already rejects missing hours, nonfinal hours and digest mismatches. |

Every input is parsed with the existing strict JSON parser, which refuses duplicate keys and
bounds nesting. `JSON.parse` keeps the last duplicate, so one file could read differently to
different tools.

## Funding interval and the exclusive end boundary

The evaluator and holdout admission require coverage from `start` through the last included
hour `end - 3600`. The exact history contains every hour in its supplied envelope, including
explicit zero amounts. Every supplied row must satisfy `timestamp + 3600 <= observedAt`.
Funding at `end` belongs to the next evaluation window.

| Envelope `to` | `observedAt` needed | Result |
| --- | --- | --- |
| `end - 3601` or earlier | Any | Refused for missing coverage |
| `end - 3600` or `end - 1` | `>= end` | Last scored row is `end - 3600` |
| `end` | `>= end + 3600` | The supplied end row must be final. It is excluded from the score. |

The preflight reports `facts.funding`: the envelope, `observedAt`, the scored rows, whether the
envelope covers the last scored hour, and whether every hour in the supplied envelope is final.

## Time checks against the explicit `now`

* `protocol.frozenAt <= now`, and the window must have ended (`end <= now`).
* Funding `observedAt <= now`, so future-dated evidence is refused.
* The caller's declared `candlesObservedAtMs` must be at most `now` and at least `end + 60 s`.
  The check records this timestamp. The candle artifact still needs independent provenance.
* Observations already lie inside the window, which has ended.

## Warmup

This slice supports only `warmup.mode: "in-window"`: every 5-minute candle must lie inside the
window, so the first 24 hours are warmup and the first possible decision is reported as
`facts.warmup.firstPossibleDecisionMs`. A pre-window mode is rejected. It would need a separately
hashed warmup contract guaranteeing that no trades, exposure, marks, bootstrap points or funding
before the cutoff enter the score. That contract and its evaluator support are not built.

## Engine and runtime lock

The protocol, binding and caller's current `engineIdentity(...)` must have the same hash. The
preflight recomputes the engine hash from its fields. It reports runtime, platform and architecture
changes explicitly. The required closure includes the evaluator, rule, fee schedule, preflight,
statistics adapter and Python worker. The eventual runner must obtain the current identity from
the checkout and pin its interpreter and dependency versions.

## Observation admission and mark coverage

The preflight calls the evaluator's structural validation for both configuration and books.
It requires a nonempty book series and all expected five-minute candles, including in warmup.
It counts hour boundaries without a fresh mark under `maxQuoteAgeMs` in
`facts.unmarkableBoundaries`. Missing marks during exposure can make statistics inconclusive.
Sparse observations around the hour can still pass the structural check. The captured sequence
and feed witnesses must establish continuous coverage before a scored run.

## Reconstruct the retained inputs

`verifyBtcCandleBundle` requires the exact manifest SHA-256 from a trusted separate record. It reconstructs the fixed page requests from offline responses and compares the rebuilt manifest and normalized candle bytes. The full file hash covers the collection timestamp that the collector's content digest omits. The verifier reproduced the retained 52 pages and all 25,920 five-minute candles. The complete manifest file hash on this checkout is `c3b43f029b9bd683675db69165354330253761bc3a72830594dac0f2136e9f24`.

```powershell
bun scripts/verify-btc-candle-bundle.ts data/btc-roadmap/btc-5m-20260830-20261128-sealed-034918 c3b43f029b9bd683675db69165354330253761bc3a72830594dac0f2136e9f24
```

`preflightBtcInputsWithProvenance` re-extracts depth from a retained archive and compares the result with a trusted projection digest. It checks input bounds, decimal precision and projection windows against the configuration, then supplies the rederived candle and depth bytes to the same offline preflight. Coverage qualification, minimum trade size provenance and admissibility of venue candles remain separate. Comparing a hash computed from the same candidate files is a local consistency check. Trust in how and when the files were collected requires an independent custody record.

## Prerequisites before a qualified run (always listed in results)

1. A scoring runner that calls admission before evaluation, then the evaluator, statistics and seal.
2. A registered protocol with a committed evaluator plan and a prospective window.
3. A candidate path for the unregistered BTC rule (freeze resolves candidates through the strategy registry).
4. Run the committed stress cases and [economic decision policy](BTC_TRIAL_STATISTICS.md) after one-use admission. The synthetic rehearsal exercises this sequence.
5. Verified snapshot-rooted depth and capture coverage against `minimumCoverageFraction`.
6. Price and executable sizing evidence plus explicitly scoped base and adverse lanes. The mapping
   converts quoted notional to a fixed base quantity at a declared reference price. A fill at a
   different market price can have a different notional. The current mapping grants no risk limit.
7. Python interpreter and package versions in the engine identity.
8. Market precision confirmed against independently pinned venue metadata for the relevant window. The lineage verifier provides the local byte and precision checks below.

## Tests

`tests/btc-preflight-binding.test.ts`, synthetic only: qualification and determinism; same-input
digests equal the evaluator's own report, and a changed observation or configuration is detected;
adverse mapping mismatches; engine and runtime lock; unmappable values; funding freshness at the
exclusive end boundary; future-dated evidence; evaluator parity for observation admission; and a
purity check of the module source.

## Registered input snapshot

`src/btc-input-snapshot.ts` creates a canonical manifest of the exact protocol,
binding, fee artifact, normalized candles, projected observations and funding
history bytes. It also records the registration ID, canonical protocol digest,
window, engine digest, candle observation time and mapped configuration digest.
`verifyBtcInputSnapshot` requires a separately supplied expected manifest hash
and a real registration record from the caller. It copies bounded inputs before
checking, then builds each evaluator input from those private verified bytes.

The temporary registry exercise passes the verified manifest digest to
`admitHoldoutTrial`. The registry includes it in the trial's input identity and
consumes the holdout atomically. The same exercise recovers the pinned digest
after reopening SQLite and verifies the retained manifest again. The registry
field is an identity reference. It does not validate the manifest independently
and callers of the older registry interface can still omit it. Production
admission has to enforce verified raw lineage and the other evidence gates.

For registered fixtures with a plan commitment, `evaluateFrozenBtcTrial` evaluates the four cases from the verifier's private snapshot. It applies committed bootstrap settings and risk thresholds to the real Python worker results. It distinguishes invalid input or output, unavailable evaluation, and statistically inconclusive results. The fixture test seals the result against the one-use trial and verifies it after reopening SQLite.

## Retained source lineage

Add `src/btc-input-lineage.ts` to the frozen engine entries when using the
lineage verifier. It reconstructs the same normalized candle bytes from the
retained raw pages and reconstructs the book projection from a retained archive.
The canonical lineage receipt binds the candle page manifest, normalized candle
digest, depth projection digest, archive audit digest, raw market metadata digest,
exact snapshot digest, and registration ID. Supply the pinned lineage and snapshot
digests at recheck. The metadata must identify a single active Lighter BTC perpetual
market 1. The size and price precision and minimum base quantity must match the
preflight. The registered receipt also records the minimum quote amount and its
precision. The verified December 2 capture reported five size decimals, one price
decimal, six quote decimals, a 0.00007 BTC minimum and a 10 USDC minimum. These are
observations from the retained response. Reconfirm current metadata, the applicable
account tier and feasible notional when freezing a real trial.

A committed plan also requires the independently pinned public funding bundle. Recheck the raw response and the exact normalized funding bytes from the snapshot. The lineage receipt binds the bundle manifest, response, normalized history and canonical funding source digests. The registry exercise verifies all four source inputs from fixtures. Account settlement remains separate. [Public funding bundle](LIGHTER_FUNDING_EVIDENCE.md#sealed-public-history-for-btc-input-lineage)
The isolated registry fixture records both digests in the one-use transaction.
The lineage entry requires an input manifest. These hashes change on relevant
byte edits and independently carry local reproducibility evidence. Venue funding
settlement, prior access, independently confirmed coverage, and scoring authority
remain separate checks.
