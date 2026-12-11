# BTC one-use production research runner

The production runner scores one registered, reviewed Lighter BTC perpetual window with the frozen Standard IOC v6 evaluator. The resulting report carries research scope and no Paper activation, execution, release or promotion authority. The December 5 exercise used an isolated synthetic registry and a temporary test key. A real candidate, independently verified archive custody, and authenticated funding settlement remain prerequisites for a production run.

## Required material

- Freeze the binding for `btc-execution-evaluator/v6` and declare `src/btc-holdout-runner.ts` in `engine.entries` and the `evaluation-runner` evidence. The runner revalidates the frozen rule, engine closure, fee artifact and current-source, independently inspected 24-hour BTC-only feed report. The report must have completed before registration.
- Generate the v2 Stage A qualification from the two sealed audit phases in the same registry that will own Stage B. Retain its exact SHA-256 before freezing the holdout and put it in the protocol's `btcStageAQualificationSha256`. Both completed phases must precede `frozenAt`. Preregistration, unsigned review and signed checks reproduce both phases with the frozen Stage A engine and the original tape, source and custody pins. The reproduced confirmation must select the exact registered Stage B rule source and parameters. The registry rechecks both immutable seals under the write lock at freeze and consumption and reserves one prospective window per qualification. The old v1 summary format is ineligible. [Stage A workflow](BTC_STAGE_A.md)
- Supply the exact settlement manifest referenced by the frozen `funding-semantics` gate. `settlement/manifest.json` uses `algory-lighter-btc-settlement-corroboration-v1` and records `marketId: 1`, `symbol: "BTC"`, `feeTier: "standard"`, `accountSha256`, `accountSettlementVerified: true`, `observedAt`, `boundaryPolicy: "pre-boundary-inventory"`, `rounding: "floor-micros"`, `finalityLagSeconds`, `publicHistorySha256`, `orderingWitnessSha256`, `pageSha256` and `boundarySamples`. Each sample records the UTC second `timestamp`, signed 8-decimal `beforeAtoms`, and signed `atBoundaryDeltaAtoms` as integer strings. Use at least 48 consecutive mature boundaries, including long, short, flat, a zero-value held boundary and a fill for which the before/after timing changes the funding amount. The verifier recalculates exact quote micros and compares the authenticated account's retained `positionFunding` records, position size and side. The independent reviewer checks original account authentication, page completeness, ordering witness, account tier and revision handling. The verifier checks bytes and accounting. Keep private account artifacts off GitHub.
- Keep the original archive index and rolls, raw candle pages, market metadata, public funding bundle, depth and causal venue-mark projection pins. Use the approved operator's independently retained Ed25519 public key SHA-256. The key itself is raw SPKI DER, and the signature is the raw 64-byte Ed25519 signature over the exact `review.json` bytes. Retain the private key separately from the bundle.

### Settlement pages and counts

List the retained response hashes in fetch order in `pageSha256`. Each nonterminal page must contain rows and return a new nonempty `next_cursor` (1–2048 printable, non-space ASCII characters). A missing, empty-string or JSON `null` cursor ends the chain. The verifier rejects repeated continuations, a final page that still advertises a continuation, and pages following a terminal response. It checks each original page's byte pin before interpreting its cursor.

`boundaries` counts reviewed hourly samples. `accountRows` counts retained account rows actually compared at those samples. A surrounding hour returned on a page is still checked for valid row identity and duplicates but does not increase either count. A sampled zero cash flow with no corresponding row contributes only to `boundaries`.

The cursor checks establish internal consistency of the supplied responses. Only the independent signed review of the pinned settlement evidence corroborates that the pages came from the authenticated account, were fetched using the advertised cursors, and constitute the complete response history.

**Synthetic verification (Bun 1.4.4):** Before the paging/count fix, the expanded qualification suite had 14 passes and 8 failures: a valid null terminal was refused, a context row inflated 32 comparisons to 33, and invalid chains either qualified or failed for the wrong reason. After the fix, the qualification, account funding collector and funding evidence suites passed 40/40 (182 assertions).

### Funding rate evidence

For each sampled hour with a retained account row, the verifier multiplies the signed decimal `positionFunding.rate` by 100 and compares it exactly with the pinned public `rate` (a percent magnitude). A long payer requires a positive account rate, a short payer a negative rate, and a zero public percent a zero account rate for either direction. The sign follows the public payer regardless of which side the account holds. A matching cash flow cannot compensate for a rate mismatch.

The [four pinned BTC public-pool captures](../research/compare_lighter_pool_funding_to_paper.ts) reproduced this relation in all 100 observations: 93 distinct hours, comprising 82 nonzero long-payer, 8 nonzero short-payer and 3 zero-rate hours. This supports the rate convention; authenticated Standard-account settlement still requires separate evidence.

### Funding rounding evidence

Include a matched account row for each sign where the exact signed public product lies **strictly more than half a micro above its floor**. For example:

| Exact payment (quote micros) | Required account change (micros) | Alternatives excluded by this row |
| --- | ---: | --- |
| +100000.75 | +100000 | Ceiling and nearest |
| -100000.25 | -100001 | Ceiling, truncation toward zero, and nearest |

Truncation and floor always agree on credits; the debit separates them. Half-micro ties cannot establish how nearest would round without a tie policy. A sub-micro credit that floors to zero counts only with a retained zero-change row at that boundary. Whole-micro products can still count toward coverage, but cannot corroborate rounding.

**Synthetic verification:** Before the fix, the original all-exact fixture qualified with 48 boundaries and 32 account rows; the expanded qualification suite had 4 passes and 8 failures because every insufficient witness set was accepted. After the fix, the qualification, preflight binding and Lighter funding evidence suites passed **45/45** (630 assertions, no skips) with `ALGORY_VERIFY_REAL_BTC_WORKER=1` and the research Python interpreter. The runner integration used a temporary fixture registry.

## Bundle and commands

Start with the following files in a private directory. The archive and candle and public-funding subdirectories use the existing collector layouts. Keep source bytes and line endings intact.

```text
request.json
protocol.json  binding.json  fee.json  market.json
archive/index.jsonl  archive/<UTC day>/<captures and detached manifests>
candles/manifest.json  candles/klines.json  candles/pages/page-0001.json ...
funding/manifest.json  funding/history.json  funding/response.json
settlement/manifest.json  settlement/public-history.json  settlement/ordering-witness
settlement/pages/page-0001.json ...
candidate/qualification.json
candidate/stage-a/plan.json
candidate/stage-a/development-source.json  candidate/stage-a/development-tape.json  candidate/stage-a/development-report.json
candidate/stage-a/confirmation-source.json  candidate/stage-a/confirmation-tape.json  candidate/stage-a/confirmation-report.json
candidate/stage-a/confirmation-custody.json
```

The initial `request.json` uses schema `algory-btc-holdout-request-v1` and has `registrationId`, `candleManifestSha256`, `depthRequest`, `depthSha256`, `indexSha256`, `venueMarksSha256`, `venueMarksMaxAgeMs`, `fundingManifestSha256` and `marketMetadataSha256`. `depthRequest` is the exact numerical `request` recorded by the depth projector. `venueMarksMaxAgeMs` must match the frozen `maxQuoteAgeMs`. Retain the request byte pin separately and keep the registry and eventual output directories distinct from the evidence directory.

```powershell
bun scripts/research-holdouts.ts freeze --protocol <protocol.json> --binding <binding.json> --stage-a <qualification.json> --stage-a-dir <stage-a-dir> --db <registry.sqlite> --confirm FREEZE
bun scripts/btc-holdout-runner.ts draft <registry.sqlite> <new-draft-dir> <bundle-dir> <initial-request-pin> <review-key-pin> <utc-expiry-with-milliseconds>
bun scripts/btc-holdout-runner.ts check <registry.sqlite> <results-dir> <bundle-dir> <final-request-pin> <review-key-pin>
bun scripts/btc-holdout-runner.ts score <registry.sqlite> <results-dir> <bundle-dir> <final-request-pin> <review-key-pin> SCORE-ONCE
bun scripts/btc-holdout-runner.ts inspect <registry.sqlite> <results-dir> <registration-id>
```

`draft` verifies materials and generates `snapshot.json`, `lineage.json`, `review.json` and a replacement `request.json` containing the final snapshot and lineage pins. Retain the printed new request SHA-256 and stage these four files in the private evidence bundle after review. Once an authorized operator has confirmed the untouched holdout and exact reviewed evidence, sign `review.json` offline and place `review-key.der` and `review.sig` in the bundle. The signed `candidateReviewSha256` is the exact v2 Stage A qualification digest. `check` rederives all inputs and verifies the signature without scoring Stage B or writing the registry. `score` requires the explicit confirmation and tests the local statistics worker and result directory before it consumes the window. The sealed Stage B result and trial input rows retain both Stage A trial IDs and report digests.

Admission and the trial identity commit together. The immutable inputs retain the snapshot, lineage and signed review envelope digests. The evaluator runs after commit, then publishes the result under an exclusive filename. `inspect` requires both the terminal SQLite seal and the exact report bytes. A caught post-admission error seals a failed trial. A process interruption leaves the consumed registration visible without a scored result, and the same window cannot be retried. Preserve the report and the registry together. [BTC input lineage](BTC_PREFLIGHT_BINDING.md#source-bound-venue-marks-in-v6) · [Trial registry](RESEARCH_TRIALS.md#prospective-holdout-book)

Preserve the independently retained protocol and terminal result digests and the original binding. The forward-paper evidence check uses those pins, rereads the sealed holdout and repeats the four archived paired-statistics decisions before projecting the candidate to paper review. [Forward-paper evidence](PAPER_PARITY.md#held-out-evidence-for-forward-paper)
