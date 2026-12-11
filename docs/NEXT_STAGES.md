# Next implementation stages — 2026-11-11

**December 12, 2026 checkpoint:** [current disposition, evidence and complete change inventory](ALGORY_CHECKPOINT_20261212.md). The canonical [BTC checklist](BTC_ROADMAP.md#backlog) is **44/83 (53.0%), 39 open**.

The [BTC roadmap](BTC_ROADMAP.md) and [continuation handoff](CONTINUE_ALGORY.md) track the current release path and observer. The sections below retain the November 11 foundation work.

Requested order: funding settlement, multiple strategy candidates, durability/recovery/alerts, execution foundations. The operator owns the 24-hour run. This work does not initiate that run, trade, fund an account, deploy, or overwrite the original checkout.

## 1. Funding settlement model

The previous stats-rate continuous approximation has been replaced by discrete hourly history events. The evidence format preserves market identity, epoch-second boundaries, observation time, full hourly coverage and a canonical SHA-256. Public `value` is interpreted as quote per base unit and `direction` as payer under the existing disclosed simulator policy; exact integer funding math is shared with the paper ledger. Settlement applies to holdings immediately before a boundary, before same-timestamp fills. These semantics are assumptions until independently corroborated against account/transaction evidence; a source hash or collection time is not verification of venue finality, eligibility or rounding.

Public history export (read-only, fixed mainnet public endpoint, no keys):

```
bun run scripts/fetch-replay-funding.ts --market-id 1 --symbol BTC --from <epoch-seconds> --to <epoch-seconds> --out data/funding-history.json
bun run scripts/research-promote.ts --capture <capture.json> --market BTC --funding data/funding-history.json
```

All five exporter arguments are required; existing output is refused; span <=30 days; current/nonfinal/missing hours fail validation. Lighter mainnet BTC perp is market 1. `--from`/`--to` are inclusive, but the public `fundings` endpoint treats `start_timestamp`/`end_timestamp` as exclusive (a 00:00→05:00 query returns 01..04), so the exporter queries one hour beyond the first and last required boundary (start clamped at 0) in a single public GET, records that actual padded URL as `source`, and drops rows outside `--from..--to` before the digest and the unchanged strict coverage/finality validation. Use historical windows whose last boundary was observed at least one hour later. Export is not trading authority, and the screen command still cannot promote. Capture history may need a wider data window than a short 2,000-frame prefix to evaluate slow candidates.

Independent venue verification still needs the evidence listed in LIGHTER_FUNDING_EVIDENCE.md. No funding strategy is declared profitable or live-approved merely because event arithmetic passes fixtures.

## Stage status

Funding stage implemented; focused funding/replay tests pass. Current stats rates no longer affect cash. Complete historical coverage is distinct from independent venue verification, which remains false.

## 3. Multiple research strategies

Four completed-minute strategies are implemented: channel trend, trend-filtered z-score reversion, moving-average pullback, and squeeze expansion. See RESEARCH_STRATEGIES.md for parameters and exact mechanics. Protective stops/targets precede warmup/spread filters. Inputs require chronological contiguous elapsed coverage, bounded quotes and completed minutes; no fabricated volume is used. All four are registered for replay and explicitly rejected by fleet creation/update and automated entry admission. Their helper source bytes are bound into artifact hashes. Research tests prove behavior, not profit.

Historical lane: provide a --configs JSON array with the research strategy IDs to research-walkforward.ts; own-capture lane adds them only with --include-research. These minute strategies intentionally refuse one-mid-per-minute synthetic context because it does not prove >=50 seconds of observed minute coverage. Use genuine 1-second history or sufficiently long raw-capture windows, not invented samples. Default 2,000-frame capture prefixes may be too short for warmup; an honest no-trades result is not a qualified strategy.

## 6. Durability, recovery and critical alerts

Implemented atomic SQLite snapshots, independent integrity checks, SHA256/byte manifests, mounted-copy readback verification and exclusive new-directory restore drills. Mount copy success is explicitly not remote proof. Default sole-copy pruning is refused; retention/disk pressure is reported. Existing archive files without new manifests are preserved and require offline reconciliation, never silently deleted. Mirror script now requires explicit source/destination arguments and copies/checks without /MOVE or local deletion. Encryption is explicitly not implemented: protect snapshots as sensitive and use provider/device encryption under operator control.

```
bun run scripts/verify-backup.ts <snapshot.sqlite>
bun run scripts/verify-backup.ts <snapshot.sqlite> --restore-to <NEW-directory>
bun run scripts/verify-remote-backup.ts <snapshot.sqlite> <configured-cloud-remote:path>
```

The opt-in remote drill uses an operator-configured rclone direct cloud backend. It uploads a content-addressed object with immutable-copy semantics, checks the remote object type and length, and downloads it to a fresh temporary directory for exact SHA-256 and byte-count verification. Backup hashing uses a buffer of at most 1 MiB and checks the ordinary file's identity, length and modification timestamps before and after the read. Production defaults retain snapshots locally and require a separately verified copy before pruning. [Rclone copy and readback](https://rclone.org/commands/rclone_copyto/) · [Remote object metadata](https://rclone.org/commands/rclone_lsjson/)

### Sealed terminal ledger restore

Inventory an existing `DbBackup` SQLite snapshot with its sidecar manifest and a SHA-256 pinned at the source. Record the returned ledger digest separately. On the recovery host, verify the snapshot and both digests in an unused destination directory. The verifier refuses live SQLite journal sidecars, checks SQLite integrity, and compares an ordered inventory of state, audit, fills, paper orders, funding, and daily risk baselines. The report contains digests, row counts, and the emergency halt state. It leaves the original backup in place and never starts the terminal.

```powershell
bun scripts/verify-terminal-restore.ts inventory <snapshot.sqlite> <snapshot-sha256>
bun scripts/verify-terminal-restore.ts restore <snapshot.sqlite> <snapshot-sha256> <ledger-sha256> <new-directory>
```

The December 2 local drill independently opened the restored copy of the 22,323,200-byte December 1 terminal snapshot. It matched snapshot digest `d6cae4322459bf7d39dd15b01e4e64be593c149e2ad9ba54da217124bbd75096` and ledger digest `5bf14f71a5b42e5ee9b88f32067944e244fcf1d1c6f4e7ab8cd70a511893ad56`, including 4,523 audit rows and five daily risk baselines. The backup contained zero paper orders, fills, or funding rows. A separate Windows fixture verified restoration with a persisted halt and a fill row. Keep the actual receipt under `data/terminal-restore-drill-20261202-235520/receipt.json`.

On December 5 a separate Python SQLite implementation in Ubuntu WSL matched
both digests and the six ledger table counts without opening the terminal.
The readback is `data/terminal-restore-drill-20261202-235520/linux-independent-ledger-readback.json`,
SHA-256 `4d7c0292123873542e3cbcfd8826634f25278b859fcd4f795e52a189fa2761a2`.
Run `python3 -B research/verify_terminal_restore_inventory.py <restored.sqlite> <snapshot-sha256> <ledger-sha256>`
with the two pins recorded in advance. This drill used the same physical PC.
The separate paper [release journal restore](PAPER_RELEASE_MANIFEST.md#release-journal-backup-and-restore)
also checks signed historical approvals and verifies that parking survives recovery.

### Restore on a recovery host

Run `inventory` on the source machine and retain its `snapshotSha256`, `snapshotBytes` and `ledgerSha256` separately from the backup object. Upload the verified source snapshot through the existing opt-in `verify-remote-backup.ts` command to a private remote authorized to hold terminal data. On the recovery host, configure its read-only rclone access to the same prefix and run the following command with the source-issued values.

```powershell
bun scripts/verify-terminal-restore.ts restore-remote <remote:path> <snapshot-sha256> <snapshot-bytes> <ledger-sha256> <new-directory>
```

The recovery command reads the single object named by the snapshot hash. It checks the remote type and byte count, independently hashes the temporary file, validates SQLite integrity, and compares the source-issued ledger digest. Only then does it create the recovery directory and independently verify the restored copy. The receipt includes the emergency halt state and the remote readback digest. The recovery path performs no upload or terminal activation. Record the recovery host and verify separately stored evidence before closing the off-machine milestone. Transport readback alone does not establish separate-host custody.

The December 6 streaming drill reproduced the pinned 22,323,200-byte terminal snapshot locally. The restored ledger digest matched in Bun and an independent Python SQLite readback, including all 4,523 audit rows and the source halt state. The copies and receipts are under `data/terminal-restore-streaming-20261206`. A 134,217,745-byte synthetic file matched Python SHA-256 and increased process RSS by 3,018,752 bytes in one measured Windows run. This measures the hashing path. That run was local. The subsequent protected VM restore is documented below.

### Protected terminal restore on algory-btc-observer

The operator designated this Azure VM for the real December 1 terminal snapshot. Before transfer, the [Azure disk record](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/azure-disk-and-ingress.json) and [guest mount record](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/guest-preflight.json) bound the recovery directory to the VM's managed OS disk (server-side encryption with a platform-managed key). The Windows host kept the [December 2 receipt](../data/terminal-restore-drill-20261202-235520/receipt.json) and verified its previously recorded SHA-256 before transport. The snapshot traveled over host-key-verified SSH to a new private directory. The sealed backup and restored database are separate files, each mode `0600`, in directories mode `0700`.

The [restore verification](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/verification.json) matched snapshot `d6cae4322459bf7d39dd15b01e4e64be593c149e2ad9ba54da217124bbd75096` (22,323,200 bytes) and ledger `5bf14f71a5b42e5ee9b88f32067944e244fcf1d1c6f4e7ab8cd70a511893ad56`. Wrong snapshot and ledger pins were each rejected before a restore directory was created. An independent read-only process reopened the restored database, checked SQLite integrity and foreign keys, counted all six ledger tables, and found the recorded halt state (`false`). No terminal, account session or execution was started. The retained paths are recorded in the [backup readback](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/backup-readback.json) and [restore receipt](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/restore.json). This is a one-time recovery point, not a recurring backup or a release-journal attestation. After the restore, the VM [rejected the removed temporary key](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/ssh-cleanup.json); the [Azure rule readback and Windows TCP check](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/azure-ingress-cleanup.json) confirmed temporary SSH ingress was closed.

The source manifest dates this recovery point to `2026-12-01T06:09:13.792Z`. Both files on the VM belonged to UID 1000. Guest preflight to independent database readback took 14.899 seconds on the VM clock, excluding access setup, cleanup and service restart. This drill sets neither an ongoing backup interval nor a service recovery-time target.

To inspect the retained copy from an authorized session on the same VM, run the following read-only command. Use the pins from the separately retained December 2 receipt above. No new copy or writable SQLite session is needed.

```sh
cd "$HOME/algory-terminal-restore-b11cc818-e066-4342-8b7a-715d479064a1" &&
python3 -B tools/verify_terminal_restore_inventory.py restored/restored.sqlite \
  d6cae4322459bf7d39dd15b01e4e64be593c149e2ad9ba54da217124bbd75096 \
  5bf14f71a5b42e5ee9b88f32067944e244fcf1d1c6f4e7ab8cd70a511893ad56
```

Expected: exit 0, the same two hashes, 22,323,200 bytes, and `terminalStarted: false`. The [staging script used for the drill](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/stage_terminal_restore.py) and [verifier hashes](../data/terminal-restore-azure-b11cc818-e066-4342-8b7a-715d479064a1/verifier-pins.json) are retained alongside the receipt.

The real rclone 1.76.0 CLI passed a loopback-only S3 fixture with a synthetic halted database. The drill verified immutable upload, bounded download, exact bytes, ledger equality and persisted halt. Point `ALGORY_TEST_RCLONE` to the locally verified rclone executable and run `bun test ./tests/verify-terminal-restore.test.ts` to repeat it. A separate-host verdict still requires execution on a separate host. [Rclone downloads](https://rclone.org/downloads/) · [S3 fixture transport](https://rclone.org/commands/rclone_serve_s3/)

Critical health-alert/bot-halt/guard-pause notifications use a SQLite outbox populated transactionally from durable decision history, including while Telegram is unconfigured. Retries/backoff and delivery acknowledgements survive restart and ring eviction. Critical attempts take priority over informational floods. Telegram ok:false and transport timeouts fail delivery; failures are secret-sanitized. Delivery is at least once (possible duplicate after send-before-ack crash), not an operator incident acknowledgement. Status appears in /api/alerts under outbox. Configure an independent process/host monitor and second alert channel separately; a stopped host cannot deliver its own queued alerts.

## 4. Locked execution foundations

The isolated execution coordinator persists intents and conservative reservations before submission, fingerprints idempotent client IDs, allocates durable nonces under fenced per-key leases, retains unknown outcomes without blind retries, and reconciles only explicit injected venue evidence. Fresh account/chain/key/generation binding and session authorization are required; restarts revoke authorization. Account economics freshness is shared across keys and generations so stale sibling baselines cannot reopen after terminal release. Trusted session/evidence injection remains the authority boundary; this is not permanent generation retirement or cryptographic evidence authentication. Partial/terminal fills have cumulative unique identities; contradictory evidence latches a blocker. Mainnet is unconditionally refused. See EXECUTION_COORDINATOR.md.

The isolated Lighter adapter accepts only chain-300 testnet and fixed testnet endpoints, an explicitly injected official Go/WASM signer and a session opt-in. It signs exact decimal integer values, sends bounded IOC limit/market or cancellation requests without retries, and reports transaction acceptance separately from fills. Fence callbacks run immediately before signing and HTTP dispatch. See LIGHTER_TESTNET_ADAPTER.md and official https://docs.lighter.xyz/developers/getting-started/quickstart-typescript.md.

An optional testnet-execution-bridge joins the contracts with exact base/price atom conversion, limit IOC only and account/key/chain binding. It rejects mixed market product decimal scales. Its OMS notional/risk values must all use the same base-atoms × price-atoms product units, NOT dollars or USDC micros. A reviewed multi-market scale-normalization layer is still required before production risk sizing.

**Deliberately not enabled or claimed:** no execution server routes, fleet wiring, bundled/loaded signer binary or Go glue, real keys, testnet submissions, real account snapshot authority, authenticated order/fill reconciliation, liquidation/native-stop management, session UI or mainnet authorization. These are tested foundations rather than a finished live trading system. Never manufacture verified:true from an unvalidated API response. Complete account/venue reconciliation, actual WASM/testnet acceptance, exchange-native protections and operator approval are mandatory further gates; mainnet remains locked.

## Verification and handoff

Commands (PowerShell, from this checkout):

```
$env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"
bun run typecheck
bun test ./tests --timeout 20000
bun run build
bun run test:e2e
```

Use the normal Windows test environment for real loopback sockets and junction
fixtures. If the shell supplies an 8.3 alias in `TEMP` or `TMP`, set both for
that shell to the directory returned by
`bun -e "console.log(require('node:fs').realpathSync.native(require('node:os').tmpdir()))"`
before running the tests. Archive tests deliberately refuse input paths with
aliased ancestors.

## Completed verification

- Integrated execution-stage run: **525 tests passed, 0 failed; 3,477 assertions across 65 files**. Typecheck, production build and diff whitespace check passed.
- Desktop/mobile Edge browser fixtures: **6 passed**.
- Subsequent execution safety review identified stale cross-generation economics and mixed market product scales. Account economics freshness is now account-wide; the bridge refuses mixed product scales. The coordinator's final focused run passed **13 tests / 80 assertions**, and the bounded-stream adapter's final focused run passed **14 tests / 103 assertions**, with full typecheck passing.
- The final stable-source aggregate command (typecheck → full suite → production build → diff check), job pwsh-8968dae7592e44f1, was reported completed with **exit code 0** before session resumption. Its detailed output is no longer available through the resumed job registry, so no final revised test count is asserted. Finished tests were not rerun solely to recover that count.
- On resumption, the working changes were confirmed present and git diff --check passed (only the existing PowerShell LF/CRLF normalization warning).

Tests use in-memory/temp databases, fake transports/signers and isolated browser fixture servers; they do not establish venue or profitability validation.

No 24-hour run was launched. No commit/push/deploy was performed, and the original Cline checkout was not overwritten. Before moving changes there, review the diff, preserve operator data/configuration, run offline restore checks and configure independent remote backup/alerts; then carry out the operator-owned 24-hour acceptance procedure with real-money authority still disabled.
