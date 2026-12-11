# P2 BTC paper-versus-research execution parity (offline)

This tool compares what the local **Paper** engine actually recorded against an
independent, declarative **research** expectation, fact by fact, in exact integer
atoms. It is offline evidence only. **No output is a release, promotion,
live-readiness or acceptance pass**: every report carries
`release: { eligible: false, acceptancePass: false }`, including an exact match.

Scope: Lighter BTC perpetual market 1, paper account `paper-mainnet`. ALGORY remains
the sole ledger, risk and release authority. The tool reads no secrets, makes no
network or venue calls, takes no trade actions and never opens the operator
database (`data/terminal.sqlite`).

## Files

| File | Role |
| --- | --- |
| `src/paper-parity.ts` | Pure comparator and strict trace validation. Imports only `node:crypto`. |
| `src/paper-parity-paper.ts` | Read-only adapter: persisted Paper records to a sanitized observed trace. |
| `src/paper-parity-fixture.ts` | BTC fixture: declarative expectations, offline venue stub, real-Paper runner. |
| `scripts/paper-parity.ts` | CLI. |
| `tests/paper-parity.test.ts` | Comparator: exact, explained, unknown, divergent and boundary cases. |
| `tests/paper-parity-fixture.test.ts` | Real Paper runs, repeatability, provenance, DB guard and CLI. |

## Which engine produces the observed side

The observed side comes from the **real existing `Paper` engine**
(`src/paper.ts`, `Paper.order` -> `Paper.submit`), not from the replay engine.
Paper is the persisted ledger authority; `replayStrategy` keeps fees and prices
as floating USD, so a replay adapter could only report those facts as unknown.

The runner:

1. Creates a fresh `mkdtemp` directory under the OS temp root and refuses any other
   path, an existing file (`fixture.sqlite`, `-wal`, `-shm`, `-journal`), symlinks,
   and anything under `data/`. After opening, it checks that only the four `Store`
   tables exist and the audit table is empty.
2. Injects Paper's existing `request` parameter with a stub that serves only the static
   fixture `orderBookDetails`, `orderBookOrders` and `fundings` responses. The report
   records every served path. A test refuses any attempt to use the process network.
3. Builds the store the same way the existing Paper tests do (`Operations`,
   `ExecutionRisk`, `Paper`), sets capital 10,000, `feeBps` 2, `latencyMs` 0 and
   allocation 100%, then activates the paper session.
4. Submits the plan through `Paper.order`, waiting 1.05 s between orders because
   Paper's single-flight matcher requires 1 s. It then repeats the last order ID
   and checks that zero new audit rows appear (an idempotent read, not a new attempt).
5. Settles funding through the real `PaperFunding.refresh`, using the public
   `Paper.settleFunding(now)` parameter with `now` = fill hour + 2 h. **The system
   clock is not modified**, but the funding row's hour and `recordedAt` are 1 to 2 hours
   ahead of wall-clock time. A guard waits for the next hour when fewer than 45 s
   remain, and the run aborts if fills straddle an hour.
6. Reads the trace back with `observedTraceFromPaperStore`, compares, closes the
   database and deletes the directory (`run.fixtureDb.removed`).

## Held-out evidence for forward paper

Before preparing a prospective paper session, inspect the original production
holdout from the registry and its sealed output. Supply the evaluator binding
frozen for that registration and the separately retained protocol and result
digests printed by the holdout workflow.

```powershell
bun scripts/btc-forward-paper-evidence.ts <registry.sqlite> <results-dir> <registration-id> <protocol-sha256> <result-sha256> <binding.json>
```

Exit `0` means the holdout cleared the evidence checks for forward-paper
review. The receipt contains the exact candidate, engine and plan pins, the
Standard IOC policy and all four verified scenario digests. Exit `1` means
the holdout is unconsumed, pending, interrupted or sealed with a nonpassing
verdict. Exit `2` means required inputs or verification failed. Retain the
holdout output and registry beside the receipt.

The check revalidates the frozen plan, current engine identity, Stage A
references, the sustained BTC feed acceptance and funding and fee evidence.
It reconstructs the statistics request from each archived causal equity grid,
replays the local Python worker, and recalculates the decisions against the
frozen cash, funded-hold and drawdown criteria. All four mandatory scenarios
must match their archived results and pass. The command reads the registry
and archive and carries `paperAuthorized: false`, `ordersAuthorized: false`
and `promotionAuthorized: false` for every outcome. Preparing, authorizing
and running the prospective paper session still require the P2 controls.

## Single-candidate forward Paper manifest (ID48)

The read-only fixture validator checks a signed staging manifest against one registered, sealed, passing holdout. Run it with the independently retained protocol, terminal result, manifest and operator enrollment SHA-256 pins:

```powershell
bun scripts/btc-forward-paper-manifest.ts <registry.sqlite> <results-dir> <registration-id> <protocol-sha256> <result-sha256> <bundle-dir> <manifest-sha256> <operator-roster-sha256>
```

Use the original holdout bundle's `binding.json`, `snapshot.json`, `lineage.json` and `market.json`. Place `forward-manifest.json`, its detached raw Ed25519 signature `forward-manifest.sig`, the SPKI DER public key `operator-key.der` and the existing [operator enrollment record](PAPER_RELEASE_MANIFEST.md) `operator-keys.json` in that directory. The CLI checks the current time. The signature covers the exact canonical manifest bytes (sorted JSON keys, UTF-8, no trailing newline). Only an enrolled, unrevoked key is accepted.

| Signed fields | Required contents |
| --- | --- |
| Header | `schema: algory-btc-forward-paper-manifest-v1`, `intent: review-single-candidate-forward-paper-fixture`, `operatorId`, `publicKeySha256`, `issuedAt`, `expiresAt`. Use UTC with milliseconds. Issue at or after the terminal seal; expiration is exclusive and bounded by the key, roster and release validity limits. |
| `bindings`: registration and result | `registrationId`, `protocolSha256`, `trialId`, `resultSha256`, `evaluationHash`, `engineSha256`, `evaluatorPlanSha256`. The verifier rereads the registry and runs the [four-scenario holdout evidence check](#held-out-evidence-for-forward-paper); a saved summary cannot substitute for it. |
| `bindings`: candidate and execution | `candidate`, `venue` and `policy` from that handoff; `evaluator` from the frozen binding; `fee` equal to the existing Standard regular IOC `PAPER_RELEASE_FEE` record. The policy must fit the scoped Paper execution contract. |
| `bindings`: feed and market | `snapshotSha256`, `lineageSha256`, `bindingSha256`, the full lineage `marketMetadata` record, and `feedAcceptance: {ref, sha256, metadataSha256}`. The registered acceptance report under `data/acceptance/<uuid>` pins its own raw metadata. Both captures must identify active BTC perpetual market 1 and agree on precision and minimums. |
| `limits` | Positive integer micro-USDC strings for `maxOrderNotionalMicros`, `maxGrossNotionalMicros`, `maxDailyLossMicros`; integer `maxLeverage: 1` and `maxOrdersPerHour`. The order cap cannot exceed the registered sizing notional. Gross cannot exceed capital, order and daily loss cannot exceed gross, and existing Paper application ceilings apply. The hourly rate cannot exceed the frozen attempts per hourly intent. |

Exit `0` means `fixture-manifest-verified`; exit `1` reports a blocked holdout; exit `2` indicates missing, mismatched or invalid inputs. The validator opens no Paper session, places no order and changes no registry record. Authentication and risk checks are exercised with temporary keys and isolated inputs. There is no end-to-end passing manifest in the checkout: the operational registry had **zero holdout registrations** on December 9. A real forward session still needs the first passing production holdout, a matching operator decision, current venue and risk checks, and session controls. Measured forward results belong to the later [release manifest](PAPER_RELEASE_MANIFEST.md).

## Frozen BTC orders in Paper

The internal `Paper.botOrder` entry accepts an optional `btcExecution`
policy for Lighter BTC perpetual market 1. It pins the maximum BTC position,
market precision and minimums, latency, quote age, adverse
price collar, usable depth levels and the exclusive deadline. Scoped orders
use the Standard regular IOC fee profile and 1x leverage. An opening buy
cannot take the aggregate BTC position above the frozen quantity. A sell
must reduce held long inventory.

The reservation requires a sequenced book received by submission. The stream
hands each durably accepted update to Paper in arrival order. Paper keeps the
first eligible post-latency book with a newer publication, an increasing
nonce and the same feed epoch. A later update cannot replace the selected
book while funding or risk checks run. Feed loss, cancellation, an expired
deadline, or a funding boundary crossed after the selected receipt blocks
settlement. Paper anchors the collar at the best price on that book, subtracts
earlier consumption and takes the allowed number of usable levels. A liquidity
release proved by a later book cannot change the selected book's available
depth. Paper and the historical evaluator reserve the full opening request at
the shared 50 bps reservation ceiling.

Paper keeps and hashes the exact reservation and execution snapshots for
settled scoped orders. Startup recovery and the read-only parity adapter
verify the two receipts, their chronology and the execution bounds. Repeating
an order ID is a read of its existing record. Changing its frozen policy
under that ID is a conflict. An opening order cannot survive an intervening
Paper or automation pause followed by reauthorization, or an emergency halt
followed by reset. Existing protective reductions retain their separate risk
path.

The candidate scheduler still needs to pin the forward window, drive the
hourly rule, reconcile retries and expose its session controls in Fleet.
The Windows fixture exercises first-arrival selection, funding delays,
disconnects and cancellations through the existing WebSocket update hook.
Production parity still requires a qualified forward session.

## Closed-candle availability

The historical evaluator decides at the UTC hour close. The existing Lighter
REST collector waits at least 60 seconds after close before requesting a
completed candle. With the fixture's 300 ms IOC latency, the theoretical first
settlement is more than 60 seconds after close. The fixture's five-second
deadline therefore cannot fit the collector. A longer attempt window can
accommodate the receipt but still leaves the decision clocks different.

The holdout-to-Paper review exposes these facts as `restCandleTiming`. Check
the same assumption before registration by providing the exact Standard
evaluator binding to the [plan critic](BTC_PREREGISTRATION_DRAFT.md#plan-only-review).

Replay availability and the breakout target from individual sealed bundles:

```powershell
bun scripts/btc-paper-candle-clock.ts <schedule.json> <trusted-schedule-sha256> <hourly-bundles-dir>
```

The schedule has five fields. `window` contains UTC-hour-aligned `fromMs` and
`toMs`. `checkedAtMs` is the replay's observation cutoff in epoch milliseconds.
`latencyMs` and `attemptWindowMs` come from the proposed Standard timing policy.
`receipts` is a chronological list of `{ "closeMs": ..., "manifestSha256": "..." }`
entries. Each receipt points to `<hourly-bundles-dir>/<closeMs>/`, a one-hour
bundle produced by `fetch-lighter-btc-candles.ts` with the hour ending at
`closeMs`. Retain the exact schedule digest in separate evidence before review.

The replay verifies the raw page, manifest and normalized candles for each
hour. It runs the existing 24/12 breakout on the known prefix. A missing hour
or an hour learned at or after the next boundary resets continuity for later
decisions. The report includes the recorded availability time, the earliest
possible settlement and the exclusive deadline. It emits no order, performance
score or parity verdict. A normal run returns the report even when a deadline
was missed. Exit `2` indicates invalid or altered evidence.

The December 6 public diagnostic verified all 12 candles for 10:00–11:00 UTC
from one raw response. The bundle was observed at 11:13:37.507 UTC and could
not fit the five-second fixture window. This was a historical readback with
one observed hour and 24 missing warmup receipts. Retain `schedule.json` and
`report.json` under `data/btc-paper-candle-clock-public-20261206-network`.
The schedule file is pinned by
`65f385ffac31e5f43b9fd250e9739cca78c73bf9b78d5784aded30f6afe49f12`.
The next protocol needs a candle source with demonstrated availability and
the same decision clock in the evaluator and Paper before a holdout is used.

### Public WebSocket rollover

Lighter documents a two-row candle update in which the older row has just
closed. The `candle/1/5m` probe observed that pair at the December 6 11:20 UTC
boundary. It arrived 681 ms after close on the recording PC's wall clock.
The closing row matched the separately verified REST payload exactly across
OHLC, base volume, quote volume and last trade ID. The same smoke probe
received live updates on `candle/1/1h`. [Lighter candlestick frames](https://docs.lighter.xyz/api/websocket#candlesticks)

```powershell
bun scripts/inspect-lighter-btc-candle-rollover.ts data/algory-btc-candle-5m-rollover.log f8ee140fbde19622337db1b4107703835e5db2441e008ec42f741ecf34512bd0
bun scripts/verify-btc-candle-bundle.ts data/btc-paper-candle-clock-public-20261206-network/rollover-rest 31a108baec93acbf14c5ceb70ed85b463c834be198691ade77afc2d2d73d6e70
```

The inspector accepts the older candle only from the explicit pair. A
single forming update, a snapshot, a reordered pair, or a revision cannot
establish the close. The sample identifies a candidate source. Contiguous
rollovers through warmup, qualified clocks and an evaluator driven by the
same availability policy are still needed for a scored or forward run.
The December 6 12:00–13:00 UTC capture stopped writing at 12:10:36.615 UTC and
has no terminal footer. Its two recorded five-minute rollovers arrived 478 ms
and 1,109 ms after their boundaries on the local clock. Preserve the partial
capture and replay its `capture-incomplete` verdict:

```powershell
bun scripts/inspect-lighter-btc-candle-hour.ts data/algory-btc-native-candle-hour-20261206.log fb7d18fe9213192f4331d14a3a76f07542e24e2e68fb536a3ef59dd917501e89
```

For a complete capture, the hour inspector checks both subscriptions on one
connection, requires twelve explicit five-minute closes and the native hourly
close, and reconstructs OHLC, both volumes and the last trade ID. The report
keeps each first receipt and records discrepancies. Exit `0` means the hour
matched, exit `1` means incomplete or different, and exit `2` means the input
or pin failed validation. Ten focused tests passed on Windows, including
missing coverage, mismatched economics, reconnects, altered receipts and the
CLI result codes.

### Detached native candle hour

Launch a single public BTC market 1 capture from the repository root. Supply the next exact UTC hour, a fresh directory under an existing parent, and an absolute Bun path. The launcher exits after starting the watchdog. Keep the machine awake and connected through the following hour and the one-minute REST finality margin.

```powershell
$bun = (Resolve-Path ../.tools/bun-1.4.4/bun-windows-x64/bun.exe).Path
$hour = [DateTime]::UtcNow.Date.AddHours([DateTime]::UtcNow.Hour + 1)
$directory = "data/native-candle-hour-" + $hour.ToString("yyyyMMdd-HH")
python research/watch_native_candle_hour.py $directory --bun $bun --hour-start $hour.ToString("yyyy-MM-ddTHH:00:00Z")
Get-Content "$directory/watch.json"
```

The watchdog opens one connection about a minute before the hour. The recorder subscribes to both resolutions, syncs each observation to disk, checks wall and monotonic elapsed time, and refuses reconnects. Its limits are 20,000 frames, 16 MiB, 90 seconds without an inbound frame, and a 30-second grace period for the final closes. Exiting the launcher does not stop collection. A killed collector leaves its partial evidence in place. Inspect the watchdog's `checkedAtMs` as well as its status: a stale file is not proof that the watchdog is still running. On Windows the new watchdog reads the live heartbeat file's modification time without opening the file, so it cannot prevent atomic replacement by the recorder. Only after the collector exits does the watchdog read the terminal JSON and check its identity and digest against disk replay.

`inspection.json` is the fresh-process native reconstruction. After a native match, the watchdog fetches the twelve finalized five-minute REST rows once and writes `comparison.json`, including mismatches, first-receipt latencies and outliers. `watch.json` distinguishes the native and REST outcomes. For independent readback retain the capture and REST manifest SHA-256 values separately, then run:

```powershell
& $bun scripts/inspect-lighter-btc-candle-hour.ts "$directory/capture.ndjson" $capturePin
& $bun scripts/compare-lighter-btc-candle-hour.ts "$directory/capture.ndjson" $capturePin "$directory/rest-bundle" $manifestPin
```

The offline clock policy `btc-native-receipt-availability/v1` distinguishes the nominal close, local confirmation, observed decision check and submission latency. A twelve-bar aggregate can be known before the hourly confirmation. A later REST comparison corroborates values but cannot backdate that confirmation. Production evaluator admission and forward Paper still require representative qualified observations.

Use `scripts/btc-native-receipt-policy.ts --help` to replay a durable capture against a separately pinned plan and a specified as-of time. The check log records the local timestamp and how many capture observations were already delivered. The inspector's `availableAtMs` dates the five-minute reconstruction; `nativeMatchConfirmedAtMs` dates the first matching confirmation from both streams (null for a mismatch). Neither field records a scheduler check. This distinguishes a check immediately before the confirming frame from one immediately after it in the same millisecond. If no scheduler check was recorded, supply an empty list; a confirmed hour by itself is not a decision. A later restatement or feed break preserves the original decision for audit and prevents new attempts from that point.

### December 9 pending-rollover readback

The 06:00 UTC capture failed. Fresh-process inspection of `data/native-candle-hour-20261209-06/capture.ndjson`, SHA-256 `04522a4d7f1e4336f2a4d42ca9d468e3309360d71587dc1ef625752f756d7200`, found 135 frames, 3.928 ms peak wall/monotonic divergence, and zero complete target hours. The hourly channel published one last 05:00 bucket at 06:00:00.239 UTC, received at 06:00:00.312. The failed footer and skipped REST comparison are preserved.

New captures declare `bounded-pre-rollover/v2` in the header. A single publication may describe the last known bucket for strictly less than 30 seconds past its boundary, until the channel advances. It remains an observation only. Wrong clocks, regressing buckets, and an out-of-window snapshot still fail. Finality still requires the explicit pair; removing that pair in the regression yields incomplete coverage. Captures without the policy marker retain their previous interpretation. In an offline injected-socket replay, the revised recorder consumed all 135 real frames before the driver explicitly stopped it. This does not reconstruct the missing hour. The 07:00 UTC retry stopped at 07:30:21 UTC with `Invalid BTC forming candle bucket or publication clock`. Direct hashing of the retained NDJSON matched terminal SHA-256 `ae09582f6a610e4650ac476fb8371ef2e6235bebca32dd742194a4cf4ea94828`. Fresh-process inspection verified receipt clocks for 5,897 observations and returned `capture-incomplete` (exit 1); REST was not run.

### December 9 failed-hour prefix comparison

A fresh inspection of the pinned 07:00 UTC run located the first venue timestamp ahead of local receipt at observation 5,897, the final single-row hourly update. Its publication was 07:30:21.717 UTC and its receipt was 07:30:21.716 UTC. The bucket was in range. Local wall/monotonic samples passed (149.074 ms maximum divergence); that check does not establish synchronization with the venue. The inspector now reports the recorder's failure reason and the first such clock lead on durable failed runs. No clock tolerance or decision policy changed.

Separately from the watchdog, a finalized public REST bundle for [07:00, 07:30) UTC verified all six explicit five-minute closes. All 48 comparisons matched (start time, OHLC, base and quote volume, last trade ID). First-close receipt delays in chronological order were 875, 916, 397, 360, 293 and 221 ms. This covers six of twelve scheduled buckets, without a native 08:00 hourly close. The whole-hour REST stage remains `not-run`.

Artifacts: `data/native-candle-prefix-20261209-07-rest/manifest.json`, SHA-256 `7e27cbe132f62aa8625df46762e30f7da6830ab4ae6f3557d113bb6f0cf1f9f4`; same directory's `prefix-comparison.json`, SHA-256 `4286289906902870a2b4683cdebb610e1dc17fc1c4c6478baef5412e848e9919`.

**08:05 UTC offline readback.** The raw hash matched both the terminal watchdog and collector heartbeat. The v2 capture retained two single five-minute publications dated 216 and 260 ms past their bucket boundaries. Neither counted as a close. The earlier unversioned 06:00 recorder had stopped on the analogous prior-hour publication at +239 ms. The 07:00 stop instead came from the independent publication-versus-receipt check. The native inspector exited 1. Running the whole-hour comparator on the failed file and the separately pinned six-row REST bundle also exited 1 (`comparison-incomplete`, zero whole-hour rows compared). An independent read of the retained page reproduced the six prefix results and delays above. The original watchdog REST stage remains `not-run`.

### December 9 09:00 UTC capture

One detached watchdog was started for December 9 09:00-10:00 UTC under `data/native-candle-hour-20261209-09/`. The collector retains local wall and monotonic receipts and enforces the existing venue publication clock rule. The launch-time Windows time status and source hashes are in `clock-preflight.json`, SHA-256 `8edcdf143aa554999a5fea4669bcf413ccb830018cf031044d5a1f7eb6452d90`. Windows reported stratum 2 and a phase offset of -0.1452721 seconds at preflight; this is not a venue clock correction. The readback scheduled for 15:35 IST was recorded at 10:06:17 UTC (15:36:17 IST). **Native result: capture-incomplete; 3/12 distinct target five-minute closes, no target native hourly close.** No reconstructed hour or native agreement time is available.

The 988,850 raw bytes hashed to `8c32b47d352af43e79270c28c54933f97a7b9e8d00d7ac6f2d5040d78e9427aa`, matching both terminal receipts. Watchdog PID 20740 matches the claim; collector PID 28936 and run ID `39c2e5ef-4af9-483b-b6b1-95c8e7ede552` match the header and heartbeat. All five preflight source pins matched. Running the pinned native inspector (`e458a1ed2eaa55d05608f10a3ea9bc2c11329c905c6d84c2d56ffa82cf305309`) against that raw pin independently returned exit 1, reason `failed`, empty stderr and byte-identical `inspection.json` (SHA-256 `ca8b3aed46b9b6530c717cafc1d633be5b933585d3c33327bb34440f1b8226a4`). The failed footer is present; the inspector stops at that footer before hourly aggregation.

A separate inventory of explicit two-row updates found the following first receipts. The boundary updates at 09:00 closed the preceding buckets. At 09:10 and 09:15 prior-bucket single rows arrived at +403 and +249 ms; neither finalized a candle.

| Target close UTC | Venue publication UTC | Local receipt UTC | Receipt after close |
| --- | --- | --- | ---: |
| 09:05 | 09:05:00.633 | 09:05:00.984 | 984 ms |
| 09:10 | 09:10:00.633 | 09:10:00.904 | 904 ms |
| 09:15 | 09:15:00.633 | 09:15:00.747 | 747 ms |

All nine five-minute boundaries from 09:20 through 10:00 UTC were missing. Local wall/monotonic receipts passed across 3,552 observations (maximum divergence from anchor 361.777 ms; limit 1,000 ms). Observation 3,552 was a single forming 09:00 hourly row: publication 09:18:10.133 UTC, receipt 09:18:10.132 UTC. That 1 ms lead was the first and only impossible ordering; the bucket itself was valid. The preflight cannot identify which clock was inaccurate. Footer and heartbeat recorded failure at 09:18:10.133 UTC: `Invalid BTC forming candle bucket or publication clock`. Collector exit 1; watchdog checked at 09:18:11.391 UTC, reason `native hour inspection did not verify`.

Watchdog `restStatus: not-run`. REST finality, fetch, bundle verification and comparison of all eight fields were skipped: `rest-fetch.json`, `rest-bundle/` (including `manifest.json` and `klines.json`) and `comparison.json` are absent. The three prefix rows have no REST verdict. The [separate readback](../data/native-candle-hour-20261209-09-readback/readback.json) (SHA-256 `cf8c23164fe53074f85450b38360ee78d04bbf534c701f7d9e7153827ab6ece5`) retains the timing, raw terminal observation, inventory and source pins alongside independent inspector stdout and stderr. All eight original file hashes were unchanged.

#### Publication and local receipt before the two December 9 clock refusals

For each failed capture, compare the first 60 seconds of the target hour with the final 60 seconds ending at the last receipt. Each median uses all updates on the named channel in that window. These are differences between two clocks, not network latency.

| Target UTC | 5m updates, first / final | Median receipt minus publication, first / final | 1h updates, first / final | Median receipt minus publication, first / final |
| --- | ---: | ---: | ---: | ---: |
| 07:00 | 85 / 83 | 116 / 5 ms | 85 / 83 | 116 / 5 ms |
| 09:00 | 105 / 99 | 348 / 20 ms | 105 / 100 | 348 / 19.5 ms |

At the last hourly update, elapsed local wall time minus elapsed monotonic time since startup was -149.026 ms and -361.777 ms, respectively. Both channels showed shrinking median differences before the final hourly frame. These observations cannot distinguish venue timing, delivery variation and local synchronization, and do not justify correcting a timestamp or waiving the guard. Run `python -B research/compare_native_candle_receipt_clocks.py`; it checks both raw pins and both pairs of terminal receipts. A separate SQLite window calculation matched all eight count, minimum, median, maximum and signed drift rows.

### Single-candidate scheduler fixture

`bun test ./tests/btc-candidate-scheduler.test.ts` drives the actual Paper order path with synthetic ticks, local WebSocket frames and temporary SQLite stores. A slot has one decision identity; its opening attempt is recorded before dispatch. Each new Paper order ID commits to the sealed decision context, including the original Paper generation, feed epoch, exact IOC intent and a fresh claim nonce. A lost acknowledgement leaves the attempt unknown and fences later slots. Missing receipts, lateness and no-trade decisions are distinguishable in the stored results.

The fixture derives the age of the shared BTC position from its opening fill. A partial reduction keeps that age, returning to flat clears it, and re-entry starts a new episode. Replaying a sealed slot and polling before a close both check the stored wall-clock watermark. If time moves backward, a replay still returns its sealed decision and a future slot stays unconsumed, but the next due slot is blocked before it can claim an attempt. After a feed break or database reopen, position age remains readable if Paper order recovery reconciled. If recovery finds a filled order without its fill or execution book, the fixture refuses to report a position, even when ledger replay alone returns flat or long. Replaying the original slot still returns its sealed decision without submitting another order.

To reconcile a lost acknowledgement, reopen SQLite/Paper and call `reconcile(closeMs)` after Paper successfully replays its ledger. It can seal a full or partial fill only when the claimed order, settlement audit, Paper fill and both hashed book receipts uniquely agree with the original claim. Reconciliation updates only the decision result. Repeated reads preserve the result, and slots already blocked stay sealed. A missing order does not prove no dispatch. Legacy claims without the context-bound order ID, no-fill outcomes, ambiguous or mismatched evidence, and blocked Paper recovery all leave the attempt unknown. No path resends it.

#### Exact reduction grant in the isolated Paper fixture

A flat target or Fleet opening token alone still seals a blocked decision without submitting a sell. A test can separately call `grantReduction(closeMs, expiresMs)` for the next due slot and pass its returned ID to `tick(closeMs, flatSignal, grantId)`. Issuance requires a bounded long whose current episode contains only the fixture bot's fills. A foreign or mixed episode is ineligible. The grant names one slot, position episode, actor, requested quantity, owner generation, and exclusive expiry. It pins the BTC ledger rows as observed at issuance. Admission binds it to the sealed decision and exact frozen IOC before dispatch; a failed or ambiguous attempt cannot claim it again.

A fixture-installed SQLite trigger checks the grant inside Paper's actual fill transaction, against the reserved order, the incoming fill, the current ledger and the session/authorization state. A halt followed by a reset still invalidates it. An eligible full or partial sell spends the entire grant. A partial sell cancels the remainder. If settlement subsequently fails, the fill, grant consumption and depth use roll back together. After a lost acknowledgement, a reduction additionally needs the matching consumption receipt for reconciliation. Reopening does not renew an unused grant.

The [scheduler regression](../data/item49-exact-reduction-20261209T230100Z.xml) covers a full reduction across restart, partial reduction with a lost acknowledgement, expiry equality, halt/reset, changed actor, smaller requested quantity, an intervening buy that leaves the sell otherwise reducing, and an injected downstream failure after the grant and fill are written. The [guard](../tests/fixtures/btc-scheduler-reduction.ts) exists only in the test fixture's SQLite database. Item 49 still lacks a qualified candidate and an authorized forward chronology.

## Restart and funding rehearsal

```powershell
bun scripts/paper-parity.ts fixture --profile persistent-liquidity --restart
```

The restart variant closes and reopens the temporary SQLite database twice. It first restarts with an open position and consumed ask depth, before the next add attempt. Recovery rotates the worker generation, pauses the session and preserves the exact parity trace. The fixture explicitly reactivates Paper for the remaining attempts. It restarts again after funding is persisted and requests the same finalized funding boundary. The retry must add zero funding rows and zero funding audit rows. `run.restartChecks` records both trace comparisons and the replay counts. The December 3 Windows run matched the independent persistent-liquidity expectation exactly. This rehearsal uses fixture data to verify recovery before any prospective candidate runs.

The retained Windows report `data/btc-paper-restart-parity-20261203-002202.json` matched 89 of 89 facts. SHA-256 `55da2a509feee0cb7192e369172b4c3d87091644fc0be626c4962211eb41516c`.

## Persisted record provenance

Every observed fact comes from a persisted record, and `provenance` in the run
output names each one:

| Trace fact | Source record |
| --- | --- |
| attempt order facts, outcome, effect, leverage, canceled remainder, execution legs | `paper_orders` payload (rowid + SHA-256) |
| filled size, quote, fee (+ liquidation fee) | `fills.payload.settlement` (rowid + SHA-256) |
| market id / precision check | `paper_observations.market` |
| consumed-liquidity policy evidence | prior `paper_orders.executions`, cross-checked against `paper_liquidity` |
| lifecycle ordering | `audit` ids for `PAPER_ORDER_CLAIM`, `PAPER_ORDER_RESERVED`, `MAINNET_PAPER_FILL`, `PAPER_ORDER_TERMINAL`, `PAPER_FUNDING_SETTLED` |
| funding events | `paper_funding` via existing `readPaperEvents` (rowid + event SHA-256) |
| totals | existing `paperBalance` replay of fills and funding |

`paper_orders` uses `INSERT OR REPLACE`, so its rowid reflects the last write
(terminal order), not claim order. Lifecycle ordering therefore uses audit ids.

## Trace format (`algory.paper-parity.trace.v1`)

Both sides use the same schema. Validation is strict: unknown fields, URLs,
non-canonical integers (`01`, `-0`, `1.5`, JSON numbers), duplicate intent/attempt
keys or client IDs, and oversized arrays are rejected with exit code 64.

Units:

* size atoms: `10^-sizeDecimals` BTC (declared venue precision, fixture 5)
* price atoms: `10^-priceDecimals` USDC (fixture 2)
* micros: `10^-6` USDC for quote, fee and funding
* funding value atoms: `10^-8` USDC per BTC (Lighter hourly `value`)
* `requestedQuantity`: canonical decimal string, because a request can itself break
  venue precision (the `trim-long#1` rejection)

Each fact is either a value or `{ "unknown": "reason" }`. The adapter writes unknown
whenever a record does not expose a fact. It never infers economic values. A
rejected or canceled order reports zero quote and fee only when its terminal status
and the absence of a fill row agree (Paper's own recovery invariant).

**Alignment.** Attempts are matched by stable client intent plus attempt identity
(`intentId`, `attempt`). The Paper order ID encodes both as `pp-<intentId>-<attempt>`.
A retry is a new attempt with a new ID. A repeat of the same ID is an idempotent
read and creates no attempt.

## Comparison

The comparison runs in a fixed order, and the first divergence is the first entry:

1. Venue identity and precision. A mismatch stops the comparison because atoms at
   different precision cannot be compared.
2. Opening position, then attempts in expected order. Missing or extra attempts and
   a rebound client order ID are `alignment` divergences.
3. Lifecycle sequence (first mismatching index).
4. Funding events by ordinal: position, value, direction, payment.
5. Totals: fees (including liquidation fees), funding, final position.
6. Integrity checks reported by either trace.
7. Arithmetic identities in each trace: legs sum to filled size, filled plus canceled
   equals requested, fees and funding sum to totals, opening plus signed fills equals
   final position. These run on the expected trace, on the expected trace with each
   declared policy applied, and on the observed trace. They catch fixture typos and
   adapter drift.

Fact applicability depends on the outcome. Rejected attempts compare
`rejectCategory`, zero fills, zero quote and fee, and no legs. They do not compare
effect, leverage or remainder, because Paper may reject before it computes them.
Other outcomes compare effect, leverage, filled, canceled, quote, fee and legs.

Outcomes: `filled`, `partial` (Paper `partial-canceled`), `no-fill` (IOC found no
eligible depth), `canceled` (local cancel), `rejected`. Reject categories come from
an exact table of Paper message prefixes (`PAPER_REJECT_CATEGORIES`). An unmapped
message is unknown.

### Traced policy differences

The expected side may declare a named `policyDifferences` entry with evidence and
override values. The only policy kind so far is `persistent-consumed-liquidity`.
Paper keeps simulated consumption fenced per market, side and price across
snapshots and restarts (`paper_liquidity`). The research replay engine clears
consumption on a new snapshot.

A difference is **explained** only when all of these hold:

* the observed trace carries consumed-liquidity evidence for that attempt that
  equals the declared evidence exactly (status `verified`), and
* the observed value equals the declared override for that exact fact.

Otherwise the difference is unexplained. Evidence that is not exposed gives
`unknown`, not explained. A verified policy whose predicted effect is absent is an
unexplained contradiction. Every explained difference stays listed as a divergence;
nothing is dropped or reclassified as equal.

### Status and exit codes

| Status | Rule | Exit |
| --- | --- | --- |
| `exact-match` | every compared fact equal (`parityPass: true`) | 0 |
| `explained-divergence` | only verified policy differences | 3 |
| `inconclusive` | at least one unknown, no unexplained | 2 |
| `fail` | any unexplained divergence (dominates) | 1 |
| input/usage error | malformed trace or arguments | 64 |

## BTC fixture scenario

Fixture market metadata (the repository's existing BTC test shape, **not** captured
venue metadata): market 1, size 5 and price 2 decimals, minimum base 0.00020 and
minimum quote 10, initial/maintenance/closeout margin fractions 500/300/200.

One static depth snapshot is served for every observation:
asks 0.03 @ 100000.00, 0.04 @ 100005.55, 1.0 @ 100600.00;
bids 0.025 @ 99990.10, 0.05 @ 99980.05, 1.0 @ 99400.00.
The third level on each side is outside the 50 bps IOC collar.
Funding: one hour, value 1.23456789, longs pay.

Hand-derived research expectation (`buy` quote rounds up, `sell` quote rounds down,
fee = ceil(notional x 2 / 10000), funding floored against the account). Leg products
are size atoms x price atoms, in units of 10^-7 USDC:

| Attempt | Request | Legs (price atoms x size atoms) | Outcome | Quote micros | Fee micros |
| --- | --- | --- | --- | --- | --- |
| open-long#1 | buy 0.05001 market, 5x | 10000000x3000 + 10000555x2001 = 50011110555 | filled | ceil(5001111055.5) = 5001111056 | ceil(1000222.2111) = 1000223 |
| add-long-limit#1 | buy 0.02 limit 99995.00 | none eligible | no-fill, 2000 canceled | 0 | 0 |
| add-long#1 (research) | buy 0.05 market, 5x | 10000000x3000 + 10000555x2000 = 50001110000 | filled | 5000111000 | ceil(1000022.2) = 1000023 |
| add-long#1 (Paper policy) | same | 10000555x1999 = 19991109445 | partial, 3001 canceled | ceil(1999110944.5) = 1999110945 | ceil(399822.1889) = 399823 |
| trim-long#1 | sell 0.000001 market | none | rejected `venue-precision` | 0 | 0 |
| trim-long#2 | sell 0.04001 market | 9999010x2500 + 9998005x1501 = 40004530505 | filled, reduce | floor(4000453050.5) = 4000453050 | ceil(800090.6101) = 800091 |

Funding: research holds 6000 size atoms, so the payment is
floor(-6000000 x 123456789 / 10^10) = -74075. Paper holds 2999, so the payment is
floor(-370246910211000 / 10^10) = -37025. Totals: research fees 2800337, Paper
fees 2200137.

Results on the real Paper engine:

* `--profile research`: `explained-divergence`. The first divergence is
  `outcome/explained:add-long-persistent-consumed-liquidity` at `add-long#1`. There are
  11 explained differences (that attempt, the funding event and the totals), 0
  unexplained and 0 unknown, and the policy is verified against the persisted legs.
* `--profile persistent-liquidity`: `exact-match` on all 89 compared facts.
* `--paper-fee-bps 3` against either profile: `fail`. The first divergence is the
  `open-long#1` fee, 1000223 expected and 1500334 observed.

## CLI

```sh
bun run scripts/paper-parity.ts                                   # research profile, JSON run report
bun run scripts/paper-parity.ts --profile persistent-liquidity --format text
bun run scripts/paper-parity.ts --paper-fee-bps 3 --format text   # deliberate divergence
bun run scripts/paper-parity.ts expected --profile research > expected.json
bun run scripts/paper-parity.ts compare expected.json observed.json --format text
```

`compare` accepts any two sanitized traces up to 8 MiB each. It refuses symlinked
paths and never writes files. The fixture run prints its report, the observed trace,
both trace SHA-256 digests, provenance and run diagnostics to stdout. Traces and
reports are byte-identical across runs. Provenance hashes and audit details include
wall-clock times and UUIDs, so they differ between runs by design.

Use `persistent-liquidity` to reproduce the case where the paper engine never receives a witnessed clearance. The `research` fixture assumes replenishment and exercises the explained-divergence result against that same tape.

## Sequenced liquidity release

Evaluator v4 and Paper recognize an old ask as cleared when a fresh best bid reaches or exceeds its price. A fresh best ask at or below an old bid is the symmetric case. The crossing must have been published after receipt of the latest consuming fill observation. A later execution quote must also be newer than the crossing. An omitted level, a fresh snapshot with an unchanged price, or an unsequenced REST response grants no release.

Paper retains cumulative execution legs. Its release watermark separately pins the observed quote bytes and the earlier fill sequence. The matcher records the watermark used by each fill, and the read-only parity adapter reconstructs consumption from the fills and receipts. Startup replay checks that releases were supported by the original quote and that dependent executions could use the displayed quantity. A missing or altered witness blocks new exposure. The disk-reopen fixture covers omission, a confirmed crossing, a new fill at the old quote, and corruption of the saved evidence.

Release detection in Paper uses sampled WebSocket observations. Archive replay sees the observations supplied in its projection. Candidate parity on venue data requires the two paths to reconcile those observations and their release decisions. [BTC evaluator](BTC_EXECUTION_EVALUATOR.md)

## Paired venue-mark valuation

`scripts/compare-btc-root-marks.ts` replays one exact-byte-pinned, snapshot-rooted Lighter BTC market 1 capture through the actual `LighterStream` and `Paper.currentMarks()` in memory. The other side reconstructs the book at the same cutoffs and uses the evaluator's causal best-bid rule. A third calculation values the same inventory with a fresh Paper venue mark whose publication and receipt both precede or equal the cutoff. Cash and position are held constant. `btcCommonVenueEquity` returns exact cash for flat inventory and unknown equity for open inventory when the common mark is unavailable. Both valuation paths use Paper's quote-micro flooring rule.

December 5 results use a fixed 0.015 BTC position and one-second UTC sampling. The second row includes every connection root in the failed Windows exact-hour package. Each root was verified independently, with no continuity inferred between roots or physical rolls.

| Retained source | Roots / grid points | Paper and bid both available | Different values | Causal common marks | Common mark differences |
| --- | ---: | ---: | ---: | ---: | ---: |
| Verified Windows smoke `2723710f` | 1 / 60 | 60 | 60 | 60 | 0 |
| Failed Windows exact-hour `fdc80627` | 12 / 674 | 428 | 424 | 399 | 0 |

At 0.015 BTC the smoke's Paper-minus-bid value ranged from −0.130500 to +1.057500 USDC. The failed run's range was −0.657000 to +0.520500 USDC. The absolute median differences were 0.630 and 0.642 bps of position value. Paper had a venue mark at 666 of 674 failed-archive points. In 267 cases the recorded publication timestamp led receipt by 5–138 ms. In 257 of those cases the publication timestamp had already passed by the sample cutoff. Strict research still refused all 267 because their original receipt order was inadmissible. The offline sampler computes the clock delta before adding it to fractional monotonic time so an exact-receipt cutoff remains inclusive.

The v6 evaluator binds one verified causal venue mark grid and preserves bid valuation as a diagnostic. `reconcileBtcPaperValuationAt` reads Paper fill and funding records for a scoped flat-start, 1x BTC replay using the same venue mark. It compares exact cash, inventory atoms, aggregate fees, funding and equity. The 36-hour sealed v6 fixture matched all 37 strategy checkpoints using synthetic Paper ledger records. A one-micro fee change returned differences in cash, fees and equity. A real candidate still needs a qualified feed, its actual Paper order and ledger trace, and account settlement evidence. [Source-bound venue marks](BTC_PREFLIGHT_BINDING.md#source-bound-venue-marks-in-v6)

Reproduce the single-root check with the retained smoke bytes and pins.

```powershell
$capture = 'data/btc-archive-transport-2723710f-20261205/restored-probe/archive/2026-12-02/1796220579685-c1f58bb4-89ae-4d2f-9113-709de6c10842.json'
$pin = 'bb1daa8b0d2173d3a3dc8adec2f05fe641d6a93a25edd691110fcc78d59d860b'
bun scripts/compare-btc-root-marks.ts $capture $pin 1796220581000 1796220641000 1000 0.015
python -B research/verify_btc_root_marks.py $capture $pin data/btc-mark-parity-20261205/smoke-report.json c8fca161291c2603d7ea56ae1c3991d8c4f1844ace1ed9338dcfcee2944634a0
bun test ./tests/btc-mark-parity.test.ts
```

Keep the exact prefix and report under `data/btc-mark-parity-20261205`. The twelve-root plan and batch report file SHA-256 values are `3acc1ea8b4d3f4fe7167d119dc0a39bc916ad88f5969f7e4edf5ced645640259` and `07a0d8a0e646bac2897438c2466851521093b472d8135667d43c34bfe968f323`. `reproduction.zip` has 72 byte-verified files, including 40 pinned engine sources and all 13 raw roots and reports. Its SHA-256 is `36316f1ba613db5985d9146667a1113e081d6af652921604630204a0ad1f72ff`. The extracted independent verifier reproduced every selected row for all 13 roots.

## Limits

* The original CLI comparison fixture exercises Paper REST-depth mode with `latencyMs` 0. Stream mode, latency
  re-observation, protection and liquidation orders, bot and agent sources, and
  restart mid-order are not covered by this fixture.
* Funding is settled with a future `now` argument (see step 5). Venue funding
  timing, ordering and finality are not verified.
* Lifecycle comes from audit detail strings. If their format changes, the lifecycle
  becomes unknown (inconclusive). A missing fact is never guessed.
* Paper charges its configured simulated `feeBps`. Manual paper exposes the published regular IOC profiles under **Simulation assumptions & limitations**. Changing the fee profile requires a paused, flat paper session and writes a local audit entry. Existing fills preserve their original fees. The CLI comparison uses its explicit fixture fee. Cash, margin and realized P&L are outside the comparator. [Lighter trading fees](https://docs.lighter.xyz/trading/trading-fees)
* Per-market totals are unknown when the account holds other markets.
* The research expectation is declarative. It is not produced by `replayStrategy`,
  and no replay-engine adapter is included.
* Fixture precision (5/2) follows the repository tests. Confirm real BTC market
  precision against captured metadata before treating any value as venue-faithful.
* The testnet adapter, testnet bridge and execution coordinator are not imported.
  No signer is involved.
