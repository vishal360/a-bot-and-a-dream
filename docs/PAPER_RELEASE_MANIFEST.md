# Offline BTC paper release qualification manifest

A release manifest is an **approval candidate** for one Lighter BTC perpetual
(market 1) paper configuration. The verifier checks it offline against exact
supplied bytes and returns read-only review facts or blocked reasons. **It never
approves, activates, writes a database, controls orders or enables live
execution.** Every result carries
`authority: { releaseApproved: false, paperActivation: false, liveExecution: false, orderControl: false, databaseWrites: false }`.

The best possible result is `prequalified-pending-external-prerequisites`. That
means every structural check passed and the external trust steps listed below are
still outstanding. ALGORY remains the sole ledger, risk and release authority.

This builds on existing repository rules rather than replacing them:
`src/promotion.ts` (expiring paper allowlists, canonical params, `configId`,
simulator-version binding), the roadmap's P0-10 binding list and
"limit increases require explicit approval", the paper application caps in
`src/operations.ts` `policyDefaults`, and the all-false safety flags used by the
foundation gate.

## Files

| File | Role |
| --- | --- |
| `src/paper-release-manifest.ts` | Types, canonical bytes, strict shape check, pure `verifyPaperReleaseManifest`. |
| `src/paper-release-manifest-fixture.ts` | Authoring helper `assembleReleaseCandidate` (digests and canonical bytes only) and the synthetic two-release fixture chain. |
| `scripts/paper-release-manifest.ts` | CLI: `verify`, `fixture`, `emit-fixture`. |
| `tests/paper-release-manifest.test.ts` | Shape, determinism, tamper, substitution, missing evidence, fixture-never-eligible, CLI. |

The verifier uses the local BTC execution evaluator version and published Lighter
fee schedule. It recognizes the parity output schemas by name (see "Pinned
schemas").

## Manifest (`algory.btc-paper-release.manifest.v1`)

The manifest bytes must be **exactly** the canonical serialization: sorted keys,
no whitespace, no duplicate keys, at most 256 KiB. One manifest therefore has one
SHA-256, and the reviewer pins that digest. Money is integer micro-USDC strings and
times are canonical `toISOString()` values. Unknown fields are refused, so a manifest
cannot add `approved: true` or similar.

| Block | Binds |
| --- | --- |
| `purpose` | `candidate` or `fixture`. A fixture is always blocked. |
| `releaseId`, `sequence` | Release identity. Sequence 1 has `previous: null`. |
| `scope` | Literal `paper` / `paper-mainnet`, with `liveExecution`, `venueOrders` and `programmaticActivation` all `false`. |
| `market` | Literal Lighter mainnet BTC perp market 1, size/price decimals, digest of the market-metadata evidence. |
| `candidate` | Frozen strategy ID, params, computed `configId`, artifact, build and dependency-lock digests, 40-hex source revision and the current `BTC_EXECUTION_EVALUATOR_VERSION`. |
| `bindings` | Protocol, input set, evaluation, parity, forward and review digests (must equal the evidence entries). |
| `costs` | Standard regular IOC with the published schedule version, 0 bps maker and taker fees, and 300 ms published taker delay. Funding binds the evaluation and forward sources and the forward coverage window. |
| `limits` | Per-order, gross and daily-loss notional (micros), max leverage, max orders per hour. |
| `measured` | Forward-evidence maxima the limits are measured against (must equal the forward facts). |
| `validity` | `issuedAt`, `expiresAt` (at most 14 days). |
| `previous` | `null` or `{ releaseId, sequence, manifestSha256 }`. |
| `evidence[]` | `{ id, kind, schema, file, sha256, bytes, locators, facts }`. |

### Evidence

Kinds and counts: `market-metadata` 1, `protocol` 1, `input` 1..32,
`evaluation` 1, `parity` 1, `forward` 1, `review` 1..8. Each document must be
strict UTF-8 JSON with a top-level `schema` equal to the declared schema. The
parser refuses duplicate keys and nesting deeper than 64. The evidence budget
is 16 MiB per document and 64 MiB across a manifest. The CLI validates exact
manifest bytes and bounds before opening evidence.

Every kind declares a fixed fact set. Common facts are `marketId`, `symbol`,
`synthetic` and `producedAt`. Kind-specific facts include, for example: evaluation
and forward `simulatorVersion` and `configId`; parity `configId`, `status`,
`unexplained` and `unknown`; forward `effectiveObservations`, risk breaches, unknown
orders and observed maxima; review `releaseId`, `limitsSha256` (`limitsDigest` of the
reviewed limits), `reviewer`, `reviewedEvidenceSha256s`, `verdict` and
`openFindings`. A review therefore cannot be reused for a sibling release or a
different risk envelope. For each fact, the manifest gives the declared value
and an RFC 6901 JSON Pointer locator. The verifier resolves the locator in the
**supplied bytes** and requires the value to equal the declaration. This works
for any producer format without inventing one. Checking that a locator selects the
producer's authoritative field is an external prerequisite.

Protocol, evaluation and forward evidence must each agree with the manifest's
fee tier, schedule version and taker fee. The schedule's published delay is
distinct from observed latency in evaluation and forward runs.

### Pinned schemas

For formats it knows, the verifier fixes the locators itself, so a manifest cannot
redirect a fact to a convenient field:

* `algory.release-fixture.evidence.v1`: the synthetic fixture schema. It is always
  synthetic, whatever its bytes say.
* `algory.paper-parity.fixture-run.v1` (the parity fixture CLI output): always
  synthetic. It exposes no candidate digest or production time, so it is blocked.
* `algory.paper-parity.report.v1` (a bare parity report): exposes status and counts
  only. Market, candidate and production time are not exposed, so it is blocked.

Unpinned schemas are refused as `synthetic` if the schema name contains a
fixture/synthetic/demo/test/example/sample segment, or if the document anywhere holds a
truthy `synthetic`/`fixture`/`demo`-style key or a `SYNTHETIC`/`FIXTURE` string. This
catches renamed fixtures. It cannot catch someone who controls the bytes and
fabricates unmarked evidence; only the authenticity prerequisite addresses that.

So today's parity tool output cannot qualify a release. Real parity evidence must
come from the candidate's own Paper records and bind the market, candidate and
production time.

## What blocks (codes)

| Code | Meaning |
| --- | --- |
| `input` | Missing pinned manifest digest, no pinned chain head, or no canonical `now`. |
| `internal` | Any unexpected internal error; the verifier returns blocked rather than throwing. |
| `chain-head` | The previous pointer is not the caller-pinned chain head (fork, forged predecessor, re-genesis). |
| `manifest-hash`, `manifest-bytes`, `shape` | Bytes differ from the pinned digest, are not canonical/UTF-8/bounded, or are malformed. |
| `fixture-never-eligible`, `synthetic` | Fixture manifest or any synthetic evidence. |
| `candidate`, `stale` | Inconsistent `configId`; manifest or evidence simulator version not current; forward evidence older than 7 days at issue or 21 days at verification; market metadata older than 7 days at issue. |
| `evidence-missing`, `evidence-duplicate`, `binding` | Wrong cardinality, bytes not supplied, one document in two roles, binding digest mismatch. |
| `evidence-hash`, `evidence-unreadable`, `evidence-schema` | Supplied bytes don't match length/SHA-256, aren't JSON, or misidentify their schema. |
| `locator`, `fact-not-exposed`, `fact-contradiction` | Pinned locator changed, fact absent, or manifest declaration contradicts the bytes. |
| `identity` | Evidence for another market, precision, candidate, config, protocol or input set. |
| `failed` | Evaluation/forward not `pass`, nonzero failures/breaches/unknown orders, parity not `exact-match` (an explained divergence must be adopted into the expectation and rerun), reviewer objection or open findings. |
| `authority-claim` | Any evidence claims `releaseEligible: true`. Producers cannot grant release. |
| `insufficient` | Forward window under 30 days or fewer than 30 effective observations. |
| `costs`, `measured`, `limits` | Fee/funding scope contradictions or coverage gaps; measured block differs from forward facts; a limit above what forward paper exercised, above the paper application caps (40,000 per-order, 90,000 gross, 1,000 daily-loss USD, 20x), or inconsistent. |
| `review-scope`, `temporal` | Review doesn't cover exactly the non-review evidence, is for another release id or limits digest, or repeats a reviewer; chronology is broken, including funding coverage that extends past issue. The required order is protocol, then inputs, then frozen evaluation, then parity and prospective forward, then reviews, then issue. |
| `validity`, `not-yet-valid`, `expired` | Bad window, or the explicit `now` is outside it. |
| `previous`, `previous-missing`, `previous-hash`, `previous-invalid`, `limit-increase`, `reuse` | Release chain problems: pointer bytes, sequence gap, mixed fixture/candidate chain, other market, release id reuse, any limit increase (needs separate explicit approval), or forward/review evidence (or an overlapping forward window) reused from the previous release. |

The caller supplies `expectedChainHead`: `null` (CLI `--chain-head none`) when no
release exists, or the digest of the current authoritative head. It comes from the
release log, never from the manifest under review. Without it, a manifest could
restart a chain as a new genesis or point at a forged, shape-valid predecessor
with higher limits. The previous manifest is checked for bytes, shape and chain
identity only. Its own evidence is not re-verified.

## External prerequisites (always listed, never satisfied here)

1. Authenticity of each evidence file via access-controlled immutable storage or
   attestation. Matching SHA-256 only proves unchanged bytes.
2. Supplying the authoritative chain head from the release log.
3. Reproducing the candidate from `sourceRevision` and the dependency lock, then
   matching the build and artifact digests.
4. A reviewer confirming the semantics of non-pinned locators.
5. Out-of-band verification of reviewer identity and authority.
6. Re-confirming current Lighter BTC metadata, fee tier and funding semantics.
7. Human capital and risk authorization, then activation only through the existing
   central paper risk/reservation/executor path.

`verify` remains an offline structural review. The [separate signature check](#operator-decision-signature) authenticates a decision against an independently pinned operator key and reports the required external prerequisites.

## CLI

```sh
bun run scripts/paper-release-manifest.ts fixture --format text                 # synthetic genesis, always blocked
bun run scripts/paper-release-manifest.ts fixture --release next                # synthetic r2 with previous pointer
bun run scripts/paper-release-manifest.ts emit-fixture /tmp/release-fixture     # new directory only
bun run scripts/paper-release-manifest.ts verify --manifest m.json --sha256 <pinned> --chain-head none \
  --evidence-dir evidence/ [--previous prev.json] [--now 2026-02-20T00:00:00.000Z] [--format text]
```

`verify` reads evidence only after the manifest bytes match `--sha256`, and only
the files the manifest names, with symlink-refusing path checks and size bounds. Without `--now` it uses the current time and records it as
`validity.verifiedAt`.

Exit codes: `1` blocked, `3` prequalified pending external prerequisites,
`0` only for a successful `emit-fixture`, `64` usage or unreadable input.
**No exit code means approval.**

## Fixture

`syntheticReleaseChain()` builds two linked fixture releases
(`btc-paper-fixture-r1`, then `r2` pointing at r1). They use invented values: a
38- and 33-day forward windows, Standard 0 bps taker fee, limits below the observed maxima,
fresh market metadata per release, and 13-day validity windows.
The fixture exercises every structural check, and the verifier blocks both releases
with `fixture-never-eligible` plus one `synthetic` block per evidence entry. Relabeling
the fixture as a candidate, declaring `synthetic: false`, redirecting the synthetic
locator or rewriting the document bytes all still block. Tests use a test-only
generic-schema control to show each other block is caused by the defect under test.

## Rollback planning and recovery rehearsal

```sh
bun run scripts/paper-release-manifest.ts rollback-plan current.json <current-sha256> previous.json <previous-sha256> <canonical-utc-time>
bun run scripts/paper-release-manifest.ts rehearse-rollback
```

Provide both SHA-256 pins from the release record. The planner checks canonical bytes,
direct predecessor linkage, validity at the specified time, market scope and whether
restoring the predecessor would loosen any existing risk cap. Exit `1` means park,
exit `3` means further review is required, and exit `64` means the inputs could not
be verified. Both decisions leave approval and activation authority false.

The previous release expires no later than 21 days after its forward window ends
(up to seven days before issue, then up to 14 days of validity). A successor's
nonoverlapping forward window takes at least 30 days and must end before issue.
By the time a conforming successor is issued, the previous approval has been
expired for at least nine days. Plan for that gap when supervising the candidate
slot. Park the slot and require a freshly qualified, explicitly authorized
release before reopening it.

The rehearsal uses only a temporary fixture database. It verifies both release
snapshots are synthetic and blocked, injects an interruption between parking the
fixture slot and appending the receipt, and reopens the database. The slot still
points to the same fixture release with zero partial audit rows. A retry parks it
and writes one receipt, pinned to both reviews. Replaying the action returns the
same receipt. The live and paper slots are outside the rehearsal's scope.

## Operator decision signature

The `approval-payload` and `approval-check` subcommands accept the same exact manifest, evidence, chain head and optional predecessor as `verify`. Both require an explicit canonical UTC `--now`, `--operator-id` and an independently established `--operator-key-sha256` for a canonical Ed25519 SPKI DER public key. Run either subcommand with `--help` for the full argument list.

Use `approval-payload --approval-expires <utc> --out <new-file>` to write the exact bytes for an approved operator to inspect and sign. It refuses structurally blocked manifests, synthetic fixtures, existing destinations and expiry beyond the manifest. The payload binds release identity, exact manifest and review hashes, chain head, limits hash, operator identity, decision time and expiry.

Use the operator's approved Ed25519 signing tooling to sign those exact bytes and export a detached 64-byte signature. Keep the private key in the operator's custody. Verify with `approval-check --approval <file> --operator-key <spki.der> --signature <file>`. The check independently reconstructs the signed payload and revalidates the candidate at the supplied decision and check times. Exit `3` confirms the signature and leaves external prerequisites pending. The report carries the verifier's all-false authority flags. Public-key enrollment, revocation and production activation remain separate tasks.
