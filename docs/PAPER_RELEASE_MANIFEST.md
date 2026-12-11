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

At decision time, the planner checks the predecessor's declared forward-window
end against its single forward entry (evidence ID, digest and end time).
Inconsistent declarations yield `predecessor-forward-window-unbound`. An end
time more than 21 days old yields `predecessor-forward-evidence-stale`, even
if the manifest has not expired. Exactly 21 days is within the age limit.
The plan uses pinned manifests only; verifying the evidence files still
requires the release verifier.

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

Use the operator's approved Ed25519 signing tooling to sign those exact bytes and export a detached 64-byte signature. Keep the private key in the operator's custody. Verify with `approval-check --approval <file> --operator-key <spki.der> --signature <file>`. The check independently reconstructs the signed payload and revalidates the candidate at the supplied decision and check times. Exit `3` confirms the signature and leaves external prerequisites pending. The report carries the verifier's all-false authority flags.

### Current operator key enrollment

Add `--operator-keys <current-enrollment.json> --operator-keys-sha256 <trusted-pin>`
to `approval-payload` and `approval-check` to verify the key against the current
enrollment record. Establish the pin independently of the release and signature.
Use the current operator-controlled record at the time of every check, including
after a rotation or revocation. A copy stored alongside an old signed approval
cannot establish current enrollment.

The exact canonical JSON fields are `schema`, `scope`, `issuedAt`, `expiresAt`,
and `keys`. Set `schema` to `algory-btc-paper-operator-keys-v1` and `scope` to
`lighter-btc-paper-candidate`. Use canonical UTC timestamps with milliseconds.
The record is valid for at most seven days. Each key row has `operatorId`,
`publicKeySha256`, `enrolledAt`, `expiresAt` and `revokedAt`. The key digest is the
SHA-256 of its Ed25519 SPKI DER public key. Use `null` for `revokedAt` on a key
that remains enrolled. To revoke a key, publish a new record with its revocation
time and pin the new bytes before consumers check again. A revoked key blocks
even an otherwise valid signature created before revocation. The key must span
the whole signed approval window. Multiple key entries under one operator ID
support rotation. A public key digest can occur only once in a record.

Use the repository's `canonicalBytes` serializer to create the exact bytes.
A signature-only check remains available for historical readback. A check with
current enrollment adds the enrollment SHA-256, issue and expiry times and the
key's enrollment and expiry times to its receipt. Both paths return offline
review only. Provisioning the authoritative operator-owned record and wiring
current enrollment into the production slot remain open.

### Durable staging and parking journal

Use a new dedicated SQLite file under the ignored runtime data directory.
The journal validates its exact database layout and refuses another database,
including the terminal ledger. Only one staged selection is visible. Each
successful stage or park appends a receipt in a single transaction. The
receipt links to its predecessor and binds the action ID, timestamp, selected
manifest, release chain head, risk limits, signed approval and enrollment pin.
The journal retains the exact manifest, public key, approval and signature.
Keep the evidence files beside the release package under their existing
custody policy. Every review rechecks those files, the release and signature,
and the separately supplied current enrollment.

Journal history and snapshots reverify every retained Ed25519 signature
against the canonical signed decision. The checks bind the recorded
operator, original release validity, manifest hash, predecessor, sequence and
risk limits. A row with altered proof bytes fails even if its local receipt
and request hashes were rebuilt. Parking rows must carry no signed release
material. These checks validate historical attribution from the retained key
bytes. Use the independently retained receipt and current enrollment for
current authority, as required by the review command.

```powershell
bun scripts/paper-release-manifest.ts init-records data/paper-release-records.sqlite
bun scripts/paper-release-manifest.ts stage-record --help
bun scripts/paper-release-manifest.ts snapshot-records data/paper-release-records.sqlite
bun scripts/paper-release-manifest.ts review-record --help
bun scripts/paper-release-manifest.ts park-records data/paper-release-records.sqlite <action-id> <current-receipt-sha256>
bun scripts/paper-release-manifest.ts history-records data/paper-release-records.sqlite
```

For the first stage supply `--expected-receipt none`. For subsequent actions
and every review, use the latest receipt digest from an independent custody
record. Retain each printed digest outside the journal so restoring an older
copy cannot revive an approval. Use one action ID throughout an exact retry.
The same request returns its prior receipt, with a fresh review required to
establish whether the selection is current. Conflicting use of an action ID,
stale heads, invalid evidence, revocation, expiry and clock regression are
refused. `park-records` clears the selection and retains the release chain
head. A fresh, reviewed successor must extend that head. The current release
policy leaves the slot parked when the valid predecessor window has expired.

Successful staging and current review exit `3` and carry all-false execution
authority. Journal initialization, snapshot, history and parking exit `0`
when the requested operation succeeds. The journal has no active champion
route to Paper, risk controls, signers or order submission. A prospective
candidate still needs authentic forward evidence and every release prerequisite.

The offline journal test races a signed successor against a park request from
separate Bun processes using the same parent receipt. It also exercises both
commit orders explicitly. The stale writer gets `journal head changed`; after
retrying the winner and reopening, history contains only the parent and winning
receipt. A stage winner selects the successor. A park winner clears the selection
and retains the predecessor chain head.

#### Recovering a lost parking receipt

If the parking process exits before it returns a receipt, retry `park-records`
with the **original action ID and expected receipt SHA-256**. A committed action
returns its original receipt. That receipt identifies the parking decision; a
successor may have been staged since. Check the current head separately before
updating the custody record.

Run the isolated post-commit rehearsal with:

```sh
bun test ./tests/paper-release-records.test.ts -t "lost parking acknowledgement"
```

The writer parks a signed fixture selection in a temporary release journal,
then exits before printing anything. On reopen, the parking receipt already
exists. The exact retry returns it once more without appending a row. After a
signed fixture successor is staged, a delayed retry still returns the original
receipt and leaves the successor selected. All execution authority remains false.

### Release journal backup and restore

Seal the dedicated journal at its current receipt. Use `none` only for an
empty journal. Retain the printed snapshot SHA-256 and latest receipt SHA-256
in a protected custody record outside the snapshot. When restoring, obtain the
current receipt from that custody record. The restore command requires a new
destination and a standalone SQLite file without sidecars.

```powershell
bun scripts/verify-paper-release-restore.ts seal <source.sqlite> <current-receipt-sha256-or-none> <new-directory>
bun scripts/verify-paper-release-restore.ts inventory <snapshot.sqlite> <snapshot-sha256> <latest-receipt-sha256>
bun scripts/verify-paper-release-restore.ts restore <snapshot.sqlite> <snapshot-sha256> <latest-receipt-sha256> <new-directory>
python3 -B research/verify_paper_release_snapshot.py <restored.sqlite> <snapshot-sha256> <latest-receipt-sha256>
```

On December 5, Windows restored a synthetic four-action journal with its last
selection parked. Ubuntu WSL on the same PC independently verified the four
linked receipts, two historical Ed25519 signatures and the parked state. Both
implementations rejected a byte-valid older staged snapshot against the later
receipt. Retain `data/paper-release-restore-linux-rehearsal-20261205/` with
the Windows seal and restore proof and Linux readback. Historical verification
carries no activation authority. Current operator enrollment, protected remote
custody and a separate-host restore remain release prerequisites.

### Remote release journal recovery

Keep the sealed journal's `snapshotSha256`, `snapshotBytes`, and current
`latestReceiptSha256` in the independently controlled custody record.
Upload the journal through the existing `verify-remote-backup.ts` command
to the explicitly authorized private prefix. On the recovery host, use
read-only rclone access to that prefix.

```powershell
bun scripts/verify-paper-release-restore.ts restore-remote <remote:path> <snapshot-sha256> <snapshot-bytes> <latest-receipt-sha256|none> <new-directory>
```

The command downloads the pinned object, verifies its exact hash and size,
and reads its signed journal before creating the recovery directory. A
byte-valid older snapshot fails against the newer receipt pin. The recovery
report includes the parked or staged state and the number of historical
signatures verified. A staged historical selection still requires a separate
current review and execution authorization. The transfer receipt documents
the readback. Establish separate-host custody independently.

The December 6 Windows readback of the pinned December 5 parked snapshot
matched the separate Linux verifier on snapshot hash, latest receipt, chain
head, parked state, four actions and two Ed25519 signatures. An older
snapshot with its correct byte pin failed the newer journal head. The latest
local recovery receipt is `data/paper-release-signature-restore-20261206/readback.json`,
SHA-256 `baa79e25aa21401b79741086b60167411edcde24a362c840b800117385189966`.
The real rclone CLI also recovered a parked synthetic release journal from a
loopback S3 fixture. The Windows full test run passed 939 tests with one
POSIX-only skip. The focused release and backup run passed all 48 tests.

### Separate-host signed journal fixture verification

On December 9, 2026 at 21:34 UTC, Azure Portal Run Command on
`algory-btc-observer` read both sealed synthetic SQLite generations in a
temporary directory. The verifier used the December 5 Windows proof for the
older generation and the December 6 Windows readback for the latest snapshot
and receipt pins. Both fixture manifest hashes also matched the local synthetic
generator. No private signing key was needed or transferred.

OpenSSL verified both historical Ed25519 signatures in the four-action journal.
The verifier found the final selection parked (`selectedManifestSha256: null`).
The older, one-action staged journal passed with its own pins, then failed with
exit 2 against the latest receipt. A second read of the parked journal produced
the identical result. This establishes separate-host readback for the fixture;
production custody, current enrollment and activation were outside the drill.

Receipts: `data/paper-release-observer-readback-20261209/run-command.txt`
(Portal output) and `data/paper-release-observer-readback-20261209/readback.json`
(structured VM result, SHA-256
`ddabf1eeca0229b182cfc3bc9493cf601ba0e327ac671d98d7df090ca7c3a60c`).
