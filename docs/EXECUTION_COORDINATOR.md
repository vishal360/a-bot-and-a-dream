# Stage 4: isolated durable execution coordinator

`src/execution-coordinator.ts` is a deliberately narrow, standalone SQLite fixture/testnet OMS kernel. It does **not** import Paper, connect server routes, contain an HTTP client, supply a signer, or provide production trading. MAINNET is unconditionally refused, irrespective of flags. Supported environments are exactly `fixture` and `testnet`; testnet requires chain ID `300`. Fixture bindings are synthetic and must never be wired to a real venue.

## Trust boundary and units

The caller injects `VenueSigningAdapter` and verified account/evidence objects. `verified: true` is an explicit **trusted caller attestation**, not signature verification implemented here. Never construct these objects from untrusted HTTP payloads. A future read adapter must independently verify venue/account/chain/generation, authenticated provenance, chronology, and completeness before crossing this boundary. A snapshot paired with terminal evidence must include that event's resulting position, available balance and gross exposure; advancing a sequence number alone does not establish this fact.

Quantities, price bounds, notional, margin, equity, balances, timestamps and nonces use safe integers. `quantity * worstPrice` is a conservative risk-unit notional. These are **abstract consistent fixture units, not USDC**, and no decimal-scale conversion to a venue's size/price decimals is included. The optional testnet bridge provides exact base/price atom conversion and refuses heterogeneous product scales, but does not supply an audited USD/USDC normalization layer. Do not enable real execution without that reviewed layer and trusted snapshot collectors. All configured caps are required and positive. Account snapshot availability must not exceed equity. Worst price must be enforced as an actual adapter limit; unbounded market execution cannot satisfy this contract.

Binding contains environment, account ID, API key ID, chain ID, generation. Authorization and fresh verified reconciliation are process-local and reset at construction. Snapshot sequence/time high-water is durable **per account across API keys and connection generations**, and rollback/conflicting sequence economics are rejected. Account economics at an identical sequence must match; key-specific nextNonce is deliberately excluded from this shared economics fingerprint. New evidence invalidates every other session's older account baseline before it can open. Generation identity is still exact on each injected session/evidence; permanent retirement of old generations is the trusted connection manager's responsibility, not an automatic policy inferred from opaque generation names. Account reservations aggregate across keys, independently of Paper and of any account risk implementation. They add full pending worst-case notional to the verified account gross baseline and full pending margin to available/equity checks. This can double-count existing fills or reducing orders deliberately; conservative false blocks are preferable to understated risk. No leverage assumptions relax these caps.

The first coordinator for an environment, chain and account in a database records the required `maxTotalNotional` and `maxPendingOrders` as a pair. Later workers, including rotated keys and restarted sessions, must supply both values exactly. A mismatch fails construction before startup recovery can change orders or leases. Other accounts can set their own pair. The pending limit applies to openings and reductions; the aggregate notional limit applies to openings only.

For an existing database, stop older workers and start the upgraded coordinator with the intended account limits. Earlier versions did not record this pair, so the first successful upgraded start establishes it without inferring limits from orders or changing the existing opening-rate policy. Older binaries do not enforce the new fence.

Each opening must reserve positive margin: its worst-case notional (quantity times worst price) may be at most **20 times its own margin**. Exactly 20x is allowed. Rejection at preparation creates no reservation and consumes neither a nonce nor an opening attempt. Proven reduce-only orders may still use zero additional margin.

An opening must also satisfy the fixed **20x account gross leverage ceiling** used by `ExecutionRisk`: verified gross notional plus full nonterminal reservations across markets, including the proposed order exactly once, must be at most 20 times verified equity. The comparison uses exact integer arithmetic. The coordinator checks the configured notional ceilings and both leverage limits at preparation, nonce claim, and the signing and transport checks. The [pre-fix regression](../data/configured-gross-pre-fix-20261209.log) shows an opening proceeding when another session reserved a reduction that raised gross notional from 200 to 210 against a cap of 200. A breach before nonce claim consumes no opening attempt. A breach detected after claim retains the full reservation as unknown. Proven reduce-only orders remain eligible above the ceiling; their reservations still count against openings until released. This fixture gate assumes gross notional and equity use comparable units.

Openings require a verified UTC opening-equity baseline and cumulative net external cash flow for the current day. Deposits are positive, withdrawals negative; fees, funding and unrealized P&L belong in current equity. Reconciliation latches an account-wide stop when `startEquity + netCashFlow - equity` reaches **6% of startEquity**, using the same integer comparison as `ExecutionRisk`. The baseline cannot change for that account/day. The latch is committed with the accepted snapshot and survives recovery in equity, midnight, key rotation, restart and manual halt clearance. No loss-latch reset is exposed. Missing daily evidence blocks openings, including on legacy snapshots; verified reductions retain their normal checks. A breach before nonce claim spends no opening attempt. A claim already made remains counted if later dispatch is fenced. `status().dailyLossHalted` reports the retained breach.

For drawdown measurement a verified snapshot may supply `drawdown.cumulativeNetCashFlow`: net external deposits less withdrawals **since a fixed account reference**, in the same units as marked equity. Opening reference capital is part of the reference equity; only subsequent flows enter this counter. Unlike UTC daily cash flow it spans days, API keys and process restarts. The coordinator retains the largest observed `equity - cumulativeNetCashFlow` in the same SQLite transaction as the accepted account snapshot. The peak is keyed by account ID, chain ID and environment. In the isolated regression, two API keys for the same account see the same peak in one SQLite database: an increase recorded through the second key is visible through the first. A second account reusing the first key ID starts with no peak and retains its own peak through that increase. Equal-sequence retries must agree on the supplied flow. `status().drawdownPeakAdjustedEquity` is an exact decimal integer string, or null before the first supported observation. Missing evidence neither seeds nor updates the peak: this is a peak of observed adjusted equity, not proof of continuous coverage. An isolated regression checks that accepting a newer snapshot without `drawdown.cumulativeNetCashFlow` leaves the last verified peak unchanged. It does not trip or clear an account halt.

Configure `maxOpeningSubmissionsPerHour` to install a positive integer opening-attempt limit for the account. The limit is retained in SQLite and applies across markets, API keys, connection generations and restarts sharing that account database. Omission inherits an installed cap. Conflicting values are refused. The rolling window counts persisted nonce claims from the last hour, including ambiguous attempts and later terminal outcomes. Upgraded databases conservatively count a legacy dispatched order from its last retained update when no original dispatch-claim time exists. A limit rejection leaves the order prepared with no nonce. Proven reduce-only orders remain eligible under their independent limits. `status().openingSubmissionRate` reports the account limit and current counted attempts.

## Submission protocol

1. `reconcileAccount(snapshot)` accepts fresh, verified, matching account evidence.
2. `authorizeSession(binding)` authorizes only this process session. `revokeSession()` closes it again.
3. `prepare(intent)` atomically checks caps, pending order count and pending reductions, then persists an immutable exact canonical fingerprint and full reservation. Identical client ID retries return the existing order; any immutable field change is rejected forever, including terminal IDs.
4. `submit(clientId)` atomically acquires the API key's durable owner/fence/TTL lease, persists a unique `(key, nonce)` ownership record, advances a durable nonce high-water from the verified snapshot, and stores `submitting` **before** invoking the adapter.
5. The injected adapter checks `assertCurrentLease()` immediately before signing and again before handing the request to transport. The check confirms the durable lease, original session authorization and original fresh account sequence. It also checks current conflicting and unknown order state. A session revoked and reauthorized while signing invalidates the old send. Once a request has gone out, an acceptance response is still recorded under the matching lease. A `transactionId` moves the order to `acknowledged`. Verified reconciliation must establish the genuine venue order ID and matching transaction reference.
6. An exception, timeout, malformed response or expired lease yields `unknown`. Unknown holds full reservation, blocks new opens, and is **never resent automatically**, even if the remote acceptance may have succeeded. Calling submit again is a read-only status operation for any non-prepared order.

One active lease serializes sends per API key across SQLite connections. TTL expiration converts abandoned submitting work to unknown; old fence/owner callbacks cannot acknowledge it or clear a newer lease. The lease is intentionally not renewed during arbitrarily long requests: expiry sacrifices availability for safety. This is cooperative fencing: an untrusted adapter can ignore its callback, and a local fence cannot physically undo already dispatched network bytes. Hence uncertain requests always remain unknown and no exactly-once remote-delivery claim is made.

On construction, for the bound account, all surviving `submitting` orders become `unknown`, affected leases are fenced, and all surviving `prepared` orders become **local-cancel-only**. Thus a crash anywhere around dispatch cannot result in a blind replay. `cancelPrepared` releases only when state is still prepared, nonce is null and no nonce ownership exists, proving this coordinator never dispatched. This recovery applies across API keys and generations for the same environment, chain and account ID. Starting an unrelated account in the same database leaves the original sender's lease, in-flight order and prepared order unchanged. Starting a second coordinator for the same account can still interrupt an active sender. Its status lists the orders, reserved margin, pending count and reconciliation alerts for that account. The [account isolation regression](../data/algory-p6-account-isolation-20261209T215017Z.log) reproduces the two pre-fix failures and verifies both the unrelated-account and same-account cases with fake adapters.

### Lighter chain-300 nonce decisions

Lighter's [nonce rules](https://docs.lighter.xyz/developers/getting-started/core-concepts.md#nonce) apply per API key. With `skipNonce=0`, sign the exact value returned by [nextNonce](https://docs.lighter.xyz/api/api-keys/nextnonce.md) for the bound account and key. The absolute maximum is `2^48 - 1`. An API rejection or sequencer rejection before application leaves the nonce unused. An applied no-op or a matching-engine cancellation of an unfilled IOC consumes it. A successful submission response alone does not distinguish those cases.

Previously, after claiming 40 locally, the coordinator could send 41 even when its trusted snapshot still reported 40. The testnet path now takes the snapshot's nonce exactly. If it is at or below the highest local claim for the key, submission stops before claiming another nonce or invoking the adapter. This also applies to reduce-only orders and survives restart. Once claimed, a changed nonce in the coordinator's current snapshot fences dispatch. A newer nonce is not evidence of an individual order's status or fills. The standalone synthetic fixture allocator retains its local progression.

### Restoring reported nonces per API key

The offline chain-300 drill backed up an isolated coordinator SQLite database with `DbBackup` and restored the verified snapshot into two fresh directories with `restoreCheck`. Before either copy was reconciled, each contained the latest reports for both keys (key 4: 41; key 5: 83) and no local nonce claims. Each copy exercised one key to keep its positive control independent of the other key's orders.

At the original account sequence and timestamp, the restored coordinator rejected 40 for key 4 and 82 for key 5 as nonce rollbacks. After a peer advanced the same key, a prepared submission using the old observation was refused before claim: no signature, no POST, and no assigned nonce. After reconciliation, only the new nonce (42 or 84) was signed and posted once to the mock. The snapshot still matched its manifest after both drills. This checks reports committed before the backup; a local snapshot cannot establish the venue's current nonce.

Reproduce with `bun test ./tests/testnet-execution-bridge.test.ts -t "coordinator backup restores"`. [Windows drill receipt](../data/algory-roadmap-p6-restore-nonces-20261209T141831360Z-windows.log); SHA-256: `221a2c3d3ffa8915c00577e43f0079ca28e223a7342e5b6c4ae6568a021ea5d7`.

### Selecting the coordinator backup by receipt

For recovery, use the snapshot SHA-256 (`sha256` field) recorded in the latest backup receipt retained separately from the candidate files. Run `bun scripts/verify-backup.ts <snapshot> --restore-pinned-to <new-directory> <latest-snapshot-sha256>` before opening the restored coordinator. The command verifies the candidate against its own manifest, checks the expected digest before creating the destination, and verifies the copied bytes. The existing `--restore-to` command checks integrity only and can restore an intact older snapshot.

In the offline drill the older backup held nonce 40 and passed the integrity-only restore. With the receipt for the subsequent nonce-41 backup, the pinned command refused the older bytes before creating a database or attempting authorization, signing or transport. The same command accepted the newer bytes; fresh fixture reconciliation and explicit session authorization then produced one signature at 41 and one mock POST. A separate Windows Python/SQLite check reproduced the selection with identical filenames, sizes and timestamps. This selects the generation identified by the supplied receipt: it cannot detect that the receipt itself is obsolete or that the venue state has changed since backup.

Reproduce with `bun test ./tests/testnet-execution-bridge.test.ts -t "latest backup receipt rejects"`. [Windows drill receipt](../data/algory-roadmap-p6-pinned-restore-20261209T142213152Z-windows.log); SHA-256: `91dbb098c6c81c5c9d0482dfdecf2b3a2c3bf2e45f883ee66dd95b0f5f116240`.

The [full Windows regression receipt](../data/algory-roadmap-p6-pinned-restore-full-20261209T142319199Z-windows.log) includes this drill: only nonce 41 was signed, with one mock request. The worker-enabled suite passed 1,076 tests, with 2 skipped and 0 failed.

### Remote coordinator readback fixture

The Windows drill used `withRcloneBackupReadback` with an injected transport that answered `listremotes`, `lsjson` and `copyto`. Both SQLite backups were valid and 106,496 bytes. When the fixture served the nonce-40 backup at the object ID for the latest nonce-41 digest, the downloaded bytes failed with `Remote readback checksum mismatch`. The staging file was removed, no restore destination was created, and the drill recorded zero authorization attempts, signatures or requests on that branch.

The matching bytes passed the same readback path. A read-only SQLite connection found nonce 41 before reconciliation. After explicit fixture authorization the sender signed 41 and posted once to the mock. No real remote or venue connection was used. Reproduce with `bun test ./tests/testnet-execution-bridge.test.ts -t "remote backup readback refuses"`. [Windows drill receipt](../data/algory-roadmap-p6-remote-readback-fixture-20261209T143031788Z-windows.log); SHA-256: `d9840234a9c6feaba12d49f675cc1ae2a65b216239a8a066dc394f9c7e79bc08`.

### Coordinator restore over loopback S3

With rclone 1.76.0 serving S3 on `127.0.0.1`, the fixture uploaded the valid nonce-40 backup at the object key for the latest nonce-41 digest. A child process ran the default rclone readback transport. Both snapshots were 106,496 bytes. The stale download failed the SHA-256 check before a destination, session authorization, signature or mock POST. Overwriting that same fixture object with the matching bytes allowed restore. A read-only query saw 41 before reconciliation; exactly one mock POST followed explicit authorization, signed at 41.

Set `ALGORY_TEST_RCLONE` to the verified local executable and run `bun test ./tests/testnet-execution-bridge.test.ts -t "real rclone loopback S3"`. The [Windows rclone receipt](../data/algory-roadmap-p6-rclone-s3-20261209T143254829Z-windows.log) records the executable checksum, both snapshot digests, 31 focused tests passed, and a successful typecheck. SHA-256: `3758eb67308cfa461a9c1fa3cfd46520aff364c94f175dd5dc491f352a5c7589`. This used one Windows host and a mock venue.

The [full Windows receipt](../data/algory-roadmap-p6-rclone-full-20261209T143405736Z-windows.log) includes the real-rclone coordinator test with BTC worker and Nautilus mechanics enabled. The [per-test results](../data/algory-roadmap-p6-rclone-full-20261209T143405736Z-junit.xml) record a 1.561-second pass for the stale-snapshot drill and a 2.099-second pass for the terminal and release journal round-trip.

### Portable coordinator recovery fixture

The [recovery package](../data/algory-coordinator-recovery-fixture-20261209.zip) contains synthetic coordinator snapshots (current and older control), a standalone Python verifier and instructions. Archive SHA-256: `4f74c80c9a2798e83c2226fb9626646b64a102306c74a0650929eddc70b3f74b`. Use the [pre-existing rclone receipt](../data/algory-roadmap-p6-rclone-s3-20261209T143254829Z-windows.log) as the independent source of the current snapshot digest and size. Transfer trusted pins separately from the package; the verifier never derives its expectation from a sibling manifest.

In a fresh extracted directory, run the following with Python 3.11+ and SQLite deserialization support:

```text
python -I -B verify_coordinator_recovery_fixture.py older-control.sqlite --sha256 e6cded1a5bb01b595d8f38ed4ac843b3030cd363a8bde77d8416195463670b5d --bytes 106496
python -I -B verify_coordinator_recovery_fixture.py coordinator.sqlite --sha256 e6cded1a5bb01b595d8f38ed4ac843b3030cd363a8bde77d8416195463670b5d --bytes 106496
```

The [Windows package readback](../data/algory-coordinator-recovery-fixture-20261209-windows.log) records exit 1 for the valid older snapshot, exit 1 for a wrong size, and exit 0 for the matching snapshot. SQLite inspected the hashed bytes in memory with queries restricted to reads. It found reported nonce 41 for chain 300, account 7, key 4; no signing session was started. All extracted file hashes stayed unchanged. The December 9 [operator transcript](../data/algory-coordinator-recovery-20261209T171211Z-operator-transcript.txt) from `DESKTOP-4IHN9OM` reports the expected digest rejection (exit 1) and the nonce-41 readback (exit 0) without a signing session. Its size and digests match the retained source pins. The transcript is a copy of pasted PowerShell output. The [readback transcript](../data/algory-coordinator-recovery-20261209T171211Z-operator-transcript.txt) and [operator confirmation](../data/algory-coordinator-recovery-20261209T171211Z-operator-confirmation.txt) establish this read-only fixture drill on an authorized, physically separate PC. The operator reports receiving the ZIP via USB and the trusted pins separately via USB. Whether the same physical drive carried both is unspecified. No independent delivery channel, off-host alert, or authenticated venue action is claimed.

**Shared-key observations.** Two chain-300 coordinators using one SQLite database can reconcile identical account economics and sequence while learning different next nonces. Reconciliation now commits the reported nonce per environment, chain, account and API key. An equal report is idempotent; a lower report is refused. A local nonce claim remains a separate record. The sender checks its cached observation against the shared value at claim time and at the adapter's signing and transport checks.

In the offline drill, the peer reported 41 while the sender still held 40. Before claim this left the order prepared, without a signature or POST. Between claim and signing it left an unknown order with its reservation and no signature or POST. When the peer advanced during signing, the final check withheld the already-signed request from transport. After fresh reconciliation the pre-claim case sent 41 once to the mock; advancing a different key did not block 40. These checks cover observations committed before the respective check, not changes at the venue or after transport has started. Reproduce with `bun test ./tests/testnet-execution-bridge.test.ts -t "shared reported nonce"`.

The full [Windows regression receipt](../data/algory-roadmap-shared-key-nonce-20261209T141049181Z-windows.log) on this checkout includes the shared-key test with the real BTC statistics worker and Nautilus mechanics enabled for their respective suites: 1,074 passed, 2 skipped, 0 failed.

Lighter documents retrying a confirmed unconsumed nonce after verifying the transaction outcome. This coordinator keeps immutable nonce ownership and does not implement that recovery: the key can remain blocked after a real non-consuming failure. Resolving that case requires transaction-specific and key-specific venue evidence; never clear a claim merely to let another order through.

The [process-kill regression](../data/algory-p6-account-recovery-20261209T215253Z.log) killed the sender after its fixture adapter recorded dispatch but before it could acknowledge the order. A separate SQLite connection found one nonce claim (40), a submitting order and 20 units of reserved margin. After restart the order was unknown, a duplicate submit made zero adapter calls, and another opening was refused. Only matching terminal cancellation and an advancing snapshot released the reservation; replay was idempotent. This exercised abrupt process loss on Windows, not power loss or venue reconciliation.

The [failed-flatten and notional-cap regressions](../data/p6-flatten-and-notional-20261209T220609Z.xml) exercise a lost flatten response on nonce 40, a closed sender process connection, and recovery against the same SQLite file. Restart preserved the unknown order and blocked an overlapping reduction. Matching rejection evidence released only its reservation: the 10-unit position still blocked halt clearance. A new explicit reduction used nonce 41; the verified fill, flat account and zero working orders allowed clearance, with session authorization still off. This is an offline adapter fixture.

**Pre-application rejection recovery drill (offline).** A mocked chain-300 API returned an error envelope on the only POST, signed with nonce 40. The bridge could not prove the order's terminal state, so the coordinator retained the unknown order and its full reservation. After closing the database and reopening it with a fresh bridge, session and newer snapshot still reporting 40, retrying the original ID made no signer or transport call. A separate bounded reduction reached the nonce fence and stayed prepared without a nonce. Independent read-only SQLite queries after shutdown found only the original claim (40) and high-water 40. Reproduce with `bun test ./tests/testnet-execution-bridge.test.ts -t "pre-application rejection"`. This tests local recovery, not venue consumption or safe re-signing.

**Applied but unfilled IOC recovery drill (offline).** In two separate temporary databases the mock accepted an IOC at nonce 40. After restart a newer account snapshot reported 41 with unchanged positions. Resubmitting the original client ID made no signer or transport call and kept all 20 margin and 50 notional units reserved. Cancellation evidence naming a different transaction latched a conflict without release. Matching terminal cancellation evidence with no fills released both reservations; replay was idempotent. Read-only SQLite checks found one nonce claim and zero fills in each case, and a terminal evidence row only in the matching case. Reproduce with `bun test ./tests/testnet-execution-bridge.test.ts -t "applied unfilled IOC"`.

## Reconciliation and lifecycle

Lifecycle: `prepared -> submitting -> acknowledged | unknown`, followed by explicit verified `acknowledged`, `partial`, `filled`, `canceled`, or `rejected` evidence. `partial` retains the **entire** worst-case reservation. `unknown` may resolve only through evidence; never infer rejection from elapsed time or a missing lookup result. Venue evidence observed before the durable nonce claim cannot release the reservation, even if the intent had already been prepared.

`reconcileOrder(evidence, snapshot)` requires matching account binding, durable nonce, genuine venue order ID, explicit venue transaction or order proof reference, fresh evidence, and a fresh matching account snapshot whose sequence and observation time advance beyond the order's prior accounted evidence. That snapshot must reflect the event before terminal reservation release. The cumulative fill set must contain every prior fill, have unique venue fill IDs and never exceed requested quantity. Filled requires exactly requested quantity. Partial requires positive quantity below requested. Acknowledged/rejected require zero fills. Cancellation may include partial fills, including a fill first reported with the cancellation. After a submission timeout, a transaction ID learned from verified partial evidence is saved with the fills. A later cancellation naming a different submission transaction latches a conflict: the partial order keeps its full reservation. Investigate the original transaction and cumulative venue fills before treating the order as settled; do not resubmit it. Exact duplicate evidence is idempotent; global per-key fill IDs cannot be reused with different ownership or quantity.

Conflicting terminal states, regressing fills, reused fill identities, contradictory evidence IDs or quantities latch a persistent conflict and clear session authorization. Existing holds are not released on invalid evidence. A terminal order already released on previously trusted evidence cannot be unfilled by contradictory evidence; its conflict still blocks all further submissions and new reservations for the account pending external operator investigation. No automatic conflict-clear API exists. Re-authorizing a session cannot bypass that durable latch.

Reduce-only orders require the correct side of a verified signed position. Requested quantity plus full pending reductions may not exceed the position. Oversized requests are **rejected**, not silently resized; there is no flip path. Proven reduce-only requests are exempt from the aggregate gross-notional cap to permit exits when the account already exceeds it, but remain subject to per-order quantity/notional, order-count and available-margin guards. A zero-additional-margin reducing adapter should supply `margin: 0`. Venue adapter must also enforce native reduce-only to protect against position movement outside this coordinator. Different snapshot sequences invalidate precomputed prepared decisions instead of quietly reusing stale risk.

## Independent account halt and recovery

An operator with local database access can read or latch the halt without
starting a coordinator, loading a signer, or granting session authority.
Use the existing coordinator database and its exact environment, chain
and account identifiers.

```powershell
bun scripts/execution-account-halt.ts status <existing-coordinator.sqlite> <fixture|testnet> <chain-id> <account-id>
bun scripts/execution-account-halt.ts halt <existing-coordinator.sqlite> <fixture|testnet> <chain-id> <account-id>
```

The halt writes a durable, append-only account revision shared by every
key and generation in that database. A repeated halt returns the active
revision. Existing authorizations and prepared intents remain bound to
their original revisions. The final signing and transport checks observe
the halt. Any request already dispatched remains subject to verified venue
reconciliation, with its reservation retained until terminal evidence
qualifies.

The trusted coordinator can call `authorizeHaltRecovery(binding, expectedRevision)`
after receiving a newer account snapshot observed after the halt.
That grants a reduce-only session under the account's existing quantity,
position and order controls. Explicitly prepare and reconcile each reduction.
Resolve previously dispatched orders through their original evidence path.
Locally cancel a prepared order only when the coordinator can prove it was
never dispatched.

`clearHalt(expectedRevision)` requires the current halt revision, a fresh
post-halt snapshot, zero signed positions, zero gross notional, a complete
venue working-order count of zero, and no unresolved or conflicting local
orders. The trusted adapter supplies the complete order count as
`openOrderCount`. It is part of the account snapshot's immutable sequence
fingerprint. The clear appends a new revision. Every worker needs
`authorizeSession(binding)` again before preparing an opening intent.

The Windows fixture halts via a separate process while an order is between
signing and dispatch. It retains the unknown reservation through restart.
A second fixture verifies a bounded reduction, the flat and working-order
checks, and the explicit authorization required afterward. Authenticated
venue order collection and a testnet flatten drill remain separate gates.

## Explicit gaps / not production readiness

`status()` always reports `NATIVE_PROTECTION_GAP`. There is no verified native stop placement, bracket/stop pairing, replacement, trigger monitoring or protection recovery; no claim of protected positions is made. The [implementation roadmap](ABAD-LIVE-PROFITABILITY-IMPLEMENTATION-ROADMAP.md) requires a durable cash-flow-adjusted equity high watermark. Its 3-5% pilot drawdown review range is explicitly illustrative. No account-wide drawdown trip percentage or drawdown-specific rearm rule is specified; the separate 6% UTC daily-loss latch does not supply either. P6 #76 remains open: drawdown enforcement and venue collateral still need coordinator coverage, and UTC opening-equity and cash-flow evidence still need authenticated provenance. Native reduce-only, replacement and flatten behavior still require authorized testnet evidence, including failed flatten, residual positions and late external orders. Other missing production components include authenticated evidence collectors, automatic transaction/order lookup, decimal normalization, key custody, external order detection, leverage/margin models, fees/funding/liquidation/slippage model, operator conflict resolution, schema migration tooling, and operational recovery orchestration. The kernel assumes trusted local SQLite storage; validation detects malformed rows and broken invariants but is not tamper authentication. Database errors and corruption fail closed rather than reconstructing state from guesses.

Tests use **only an injected fake adapter**, never HTTP or live credentials. Run with Bun explicitly on PATH (Windows PowerShell):

```powershell
$env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"
& "$env:USERPROFILE\.bun\bin\bun.exe" test ./tests/execution-coordinator.test.ts
& "$env:USERPROFILE\.bun\bin\bun.exe" node_modules/typescript/bin/tsc --noEmit
```

The dispatch and opening-rate cases also exercise the actual testnet bridge
with an injected signer and HTTP transport. The signer completes one fixture
signature while revocation occurs, and the last gate prevents the request
from reaching the injected transport. Additional tests cover a sibling
reconciliation during signing, revoke and reauthorize, acceptance of an
already-sent request, stale post-order evidence, legacy attempt recovery,
key rotation, rolling expiry, and reduce-only orders at the opening cap.

```powershell
bun test ./tests/execution-coordinator.test.ts ./tests/execution-risk.test.ts ./tests/testnet-execution-bridge.test.ts ./tests/lighter-testnet-adapter.test.ts
```
