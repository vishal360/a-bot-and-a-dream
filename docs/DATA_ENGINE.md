# Data engine — durable market-data archive

Before 2026-10-28 the live feed recorded bounded captures into a **4-slot evidence
ring** (2,000 frames / 8 MiB each). Two consequences: a capture that hit capacity
ended recording until the next reconnect, and everything older than four captures
was evicted **forever**. The data engine removes both problems.

## What it does

1. **Rolling captures** (src/lighter-stream.ts): when a capture hits capacity the
   stream immediately begins a successor (`<epoch>-r<N>`) inside the same
   connection and keeps appending — recording no longer stops mid-connection.
   The stream epoch remains the connection identity; diagnostics are unchanged.
2. **Continuous export** (src/data-engine.ts): a low-frequency engine (10s poll)
   exports every terminal capture — `closed`, `limited` and `interrupted`
   (restart orphans included) — to durable storage **before** the evidence ring
   can evict it.

## Layout

```
data/archive/<UTC-day>/<startedMs>-<captureId>.json   one self-contained ReplayCapture
data/archive/index.jsonl                              one JSON line per archived capture
```

Each file is the exact `ReplayCapture` JSON that `replayStrategy`,
`scripts/replay-lighter.ts` and `scripts/research-promote.ts` already consume —
no conversion step. The index records captureId, file, sha256, markets, time
range, state, frames, source bytes, archive bytes and archivedAt.

## Integrity

- The engine recomputes the capture checksum before writing and refuses to store
  a capture that fails its own round-trip check; failures are audited
  (`DATA_ARCHIVE_FAILURE`) and visible at `GET /api/archive`.
- The archive vouches for **bytes recorded**, not for edge content: semantic
  validation (frame order, book replay, manifest rules) happens at replay time in
  `replayCapture`, and the research gate re-validates everything again.
- The capture, manifest sidecar and index are flushed before publication by
  atomic rename. If the capture exactly matches the recorder's retained
  export, a restart can finish publishing a capture
  that never reached the index. A previously indexed capture that now fails
  verification is retained alongside its original index entry for diagnosis.
  The file set still needs an integrity check after a power loss.

## Capture continuity check

Use `bun scripts/audit-archive.ts --archive <archive> --require-contiguous-hours 2`
on an isolated capture probe. Choose the threshold before collecting and retain
the JSON report, using `--out` with a new path outside the archive if desired.
The CLI returns 0 when a single locally integrity-qualified BTC market-1 run
covers the required complete UTC book-and-stats hours, 1 for a continuity
failure, and 2 for invalid input. It preserves the report even on a continuity
failure. Hours from disjoint roots are never added to satisfy the threshold.
This is a recording check. Funding settlement, trade continuity and trial-window
admission use separate evidence.

### Isolated live BTC recorder and disk verification

`bun scripts/record-btc-archive.ts --seconds 60 --max-mib 64` records a short public
BTC market-1 smoke test. `bun scripts/record-btc-archive.ts --utc-hours 1 --max-mib 512`
records through the next whole UTC hour, with a start buffer and a five-second
end buffer. The recorder keeps its own `feed.sqlite`, archive, and heartbeat in
a new `data/btc-archive-probes/<uuid>` directory. It uses no terminal server or
account credentials. It starts flushing terminal captures during warmup and
exits at the storage-pressure limit after preserving the tape. Allow room for
the SQLite ring, sidecars, and audit beyond the archive-byte budget. A stopped
or failed run keeps available files for diagnosis.

The recorder closes its feed database and audits the retained captures from
disk. It reconciles every persisted frame against the stream's accepted count.
For `--utc-hours`, a single qualified run must cover the exact requested
interval. An earlier complete hour can never substitute for a missing tail.
The UTC window can fail even when every accepted frame was archived successfully.
The scope is public book and stats integrity. Coverage does not establish public
trade-feed completeness, account funding, scored results, or the separate
24-hour feed acceptance.

`bun scripts/inspect-btc-archive-probe.ts <run-directory>` reproduces the complete
audit from retained files in a fresh process. Supply `--expect-status-sha256`
with a separately retained SHA-256 to pin the final status bytes. The inspection
compares raw metadata, the exact canonical audit file and the independently
regenerated report. It does not open `feed.sqlite`. Preserve the auditor source
versions recorded in `archive-audit.json` if you need exact replay later.

### Extended BTC continuity

The recorder accepts exact windows from 1 to 72 UTC hours. The configured disk budget and the existing time and integrity checks still apply. For a window above 24 hours, `archive-audit.json` holds the first slice's audit and `archive-continuity.json` holds the whole-window proof. The final heartbeat pins both digests. The independent inspector replays all slices, compares the retained bytes, and checks the accepted frame count. Previous shorter probes use their original audit format.

For a retained archive with a separately pinned index SHA-256, run:

```powershell
bun scripts/verify-btc-archive-continuity.ts <archive> --from-ms <utc-ms> --to-ms <utc-ms> --expect-index-sha256 <hex>
```

The verifier supports aligned windows up to 31 days. It overlaps 24-hour slices by one hour and requires each slice to be fully covered by the same uniquely identifiable qualified segment. It rechecks that the archive index, replay source hashes and observed segment list agree across all slices. Different connections that happen to cover separate slices fail the whole-window check. This reads the archive once per slice. Exit 0 verifies continuous public book and stats, exit 1 reports an unqualified window, and exit 2 reports invalid input or an unreproducible archive. The scope excludes account settlement and execution qualification. A 25-hour synthetic archive passed, and the retained overnight retry independently reproduced its failed continuity verdict.

### Local archive watchdog

```powershell
bun scripts/watch-btc-archive.ts <run-directory>
bun scripts/watch-btc-archive.ts <run-directory> --follow <new-output-directory> <max-minutes>
```

The watchdog is a separate process and reads only the recorder's status and retained archive. Follow mode polls every five seconds. It atomically refreshes `current.json` and flushes state transitions to `events.jsonl`, both outside the recorder directory. A heartbeat older than 45 seconds while recording or 60 seconds during startup becomes stale. The recorder checks clock divergence through the monotonic deadline, then publishes a `verifying` status as it audits closed capture files. The watchdog allows up to 30 minutes from that status before reporting it stale. A recorder's claimed pass becomes verified only after disk replay matches the retained verdict and accepted frame count. One-shot exit 0 means starting, healthy, verifying or verified, exit 1 means recorder failure, and exit 2 covers a stale, degraded, missing, invalid or unverified status. Follow mode exits at a terminal status or its time budget.

The December 3 Windows watchdog for `fdc80627-4162-4bc0-9ff7-2dfd005a9f33` recorded the final failed continuity verdict in `data/btc-archive-watch-fdc80627/current.json` and independently replayed all 142,785 accepted frames. Its one-shot check of the earlier retry reproduced that failed status and 151,179 accepted frames. The watchdog runs on the collecting PC. Its `checkedAt` timestamp shows the last check if the PC or watchdog stops. Off-machine monitoring remains a separate operations milestone.

### Independent archive heartbeat

Use the local watchdog in follow mode on the recorder host. Its `current.json`
binds the sample to the recorder directory's UUID. The Azure mirror publisher
ships only the status, clocks, counters and source digest. The independent
reader can run on another host after the recorder or its publisher stops.
This path is for BTC research archive observations. Use the existing Azure
acceptance dashboard for a 24-hour feed acceptance run.

Use a private Azure blob named `btc-archive-watch/<run-id>.json`. Issue two
separate HTTPS-only blob SAS URLs for that object with short expirations. The
publisher needs `w` or `cw`. The reader needs `r`. The tool checks `sr=b`,
`spr=https`, the exact run UUID in the object path and the allowed permissions
before contacting Azure. Keep each private configuration on its own host and
outside Git. [Azure read capability](https://learn.microsoft.com/en-us/rest/api/storageservices/get-blob) · [Azure write capability](https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob)

```json
{"runId":"<run-id>","watchDirectory":"<watchdog-output-directory>","writeUrl":"<single-blob-write-SAS-URL>"}
```

```json
{"runId":"<run-id>","readUrl":"<single-blob-read-SAS-URL>"}
```

```powershell
python -B scripts/azure/btc_archive_monitor.py publish <publisher-config.json>
python -B scripts/azure/btc_archive_monitor.py inspect <reader-config.json> --text
```

Schedule each command independently at 15-second intervals on its host and
allow only one publisher invocation at a time. Omit `--text` when scheduling
the reader to retain its one-line JSON receipt in the independent host's log.
Exit `0` covers fresh startup, healthy
recording, verification in progress, or a finalized archive replay attested
by the source watchdog. Exit `1` identifies a recorder failure. Exit `2`
covers degraded, stale, unavailable, malformed or unverified observations.
The reader uses the Azure response clock for age checks, rejects future
timestamps and checks three liveness layers separately.

| Reader state | Meaning |
| --- | --- |
| `clock-invalid` | The HTTP response date differs from reader UTC at read completion by more than five seconds in either direction, or the mirror clocks violate their ordering tolerance. Check reader clock synchronization and response freshness before attributing an outage. The [Windows watchdog regression](../data/algory-watchdog-reader-clock-20261209T172057014Z-windows.log) covers a frozen response body and date. |
| `publisher-stale` | Azure served the run blob, but its publication time is over 45 seconds old. The collecting host or publisher may have stopped. |
| `watchdog-stale` | The publisher recently ran, but the watchdog has gone over 45 seconds without a check. |
| `recorder-stale` | The watcher has checked recently, but the recorder heartbeat has exceeded its applicable deadline. |
| `watchdog-stopped` | The source watchdog completed its watch budget before the recorder finalized. |
| `mirror-unreachable` | The reader could not get the blob. Inspect connectivity, storage availability and the read capability before attributing it to the collector. |
| `failed` or `unverified-final` | Preserve the final source status and investigate the retained archive. |

The [two-host publisher drill](WATCHDOG_PUBLISHER_DRILL.md) can be run with an existing private share instead of provisioning a cloud service. The [portable ZIP](../data/watchdog-publisher-drill.zip) (SHA-256 `98f6c23fc620624089e9ab617ef80a7968439aefe70719e0e620c2b327f97294`) includes the reader, synthetic source and instructions. An attended reader logs an acknowledgement only after the operator types the alert ID. This tests a console notification, not an external paging service.

The [Windows rehearsal](../data/watchdog-publisher-drill-local-receipt.json) recorded healthy, publisher-stale at publication age 45.218 seconds, and recovered. The watchdog kept the same process and advanced 32 ticks during the pause. Both roles exited 0. Automated mode explicitly recorded no operator acknowledgement and no second physical host. The initial ZIP failed to publish its first mirror on Windows; the verified ZIP uses workers with detached standard input.

For a Linux VM with an existing SSH route, the [SSH handoff](WATCHDOG_LINUX_VM.md) copies only the synthetic heartbeat, preserving its publication time and bytes while the publisher is stopped. The [SSH drill ZIP](../data/watchdog-ssh-drill.zip) includes both roles. Its [local rehearsal](../data/watchdog-ssh-drill-local-receipt.json) matched the stopped digest to the alert and saw 32 advancing watchdog ticks; it did not contact a VM. The subsequent [VM drill receipt](../data/watchdog-ssh-drill-ce5bd1d1-62b7-40a9-915b-563d92071720/verification.json) matched the VM alert digest to the frozen Windows publisher and counted 32 watchdog ticks during the pause. An independent VM readback saw the resumed mirror at tick 53. The attended reader recorded only healthy and alert-displayed before timeout. In the [attended retry](../data/watchdog-ssh-drill-2b4b1529-dc13-4001-8563-872ff296aba6/verification.json), the VM reader displayed the stale alert at age 45.161 seconds with the stopped publisher digest at tick 90. Watchdog ticks 92-123 were consecutive during the pause and the source resumed at tick 123. The relay deadline expired while the controller waited for the reader. The independently hash-matched VM log contains no acknowledgement or recovery; no VM reader exit receipt was collected.

[SSH drill v2](../data/watchdog-ssh-drill-v2.zip) (SHA-256 `ec202655d7d57514fa419adb6889278557d67136c355bd97ec312b420de34729`) separates relay setup from the publisher outage. The VM acknowledgement of the source's frozen digest starts the eight-minute outage window once. The reader starts a five-minute ID-entry window when the alert appears, and a one-minute recovery window on acknowledgement. All 35 [Windows tests](../data/watchdog-v2-windows-tests.log) passed; 34 [WSL tests](../data/watchdog-v2-wsl-tests.log) passed with one Bun-dependent test skipped. The [Linux terminal check](../data/watchdog-v2-wsl-pty-check.json) exercised complete and partial lines against the packaged reader. The earlier VM attempts remain incomplete. The [attended v2 receipt](../data/watchdog-ssh-drill-4b31af65-6b82-4f6d-9ed6-531c1e3871ff/verification.json) verifies the Windows publisher-only outage on the Azure VM. The VM displayed the alert at publication age 45.272 seconds, recorded the matching operator acknowledgement, and recovered at tick 133 (frozen tick 70). The source watchdog advanced for 32 ticks during the pause. Reader, receiver, source and supervisor exited 0. This proves the attended reader-console channel, not unattended paging.

For the deployment drill, first retain a healthy receipt on the independent
host. Then stop only the publisher during a synthetic run and retain the
`publisher-stale` receipt after the 45-second cutoff. Restart publishing,
stop only the watchdog, and retain `watchdog-stale`. Restore the components
and verify a current sample. After finalization, retain the source status,
source digest and independent readback, then stop publishing. The terminal
verdict remains visible as long as the read capability and blob are valid.
The receipt carries `ordersAuthorized: false` and `executionQualified: false`
for every outcome. Use the archive inspector for research evidence.

## Lossless BTC archive transport

Use the standard-library ZIP64 tool on a stable archive directory. It accepts the archive index SHA-256 retained separately from the source. It reads each capture from its canonical date and filename, verifies the raw hash against the index and detached manifest, and retains the original index bytes. The export decompresses its own package for readback before publishing `manifest.json`.

```powershell
python -B research/btc_archive_bundle.py export <source-archive> <pinned-index-sha256> <new-package-directory>
python -B research/btc_archive_bundle.py restore <received-package-directory> <pinned-manifest-sha256> <new-archive-directory>
bun scripts/audit-archive.ts --archive <new-archive-directory> --market BTC
```

Retain the printed `manifestSha256` separately from the package. The destination directories must be new and outside their source trees. Copy both `archive.zip` and `manifest.json` to the restore host. The ZIP inventory consists of the original index, indexed capture files and their detached manifests. The restore checks the ZIP file hash, exact member list and content digest. It verifies the bytes read back from each restored file, then publishes `index.jsonl` last. It rejects altered or missing files, linked files, ZIP paths outside the canonical inventory, overlapping source and destination directories, and conflicting index rows. Identical duplicate index rows survive byte for byte.

For a finalized BTC recorder run, keep its `status.json`, `metadata.json`, `archive-audit.json` and, when present, `archive-continuity.json` alongside the package. Restore under `<new-probe-directory>/archive`, place those receipts in the new probe directory, and run `bun scripts/inspect-btc-archive-probe.ts <new-probe-directory> --expect-status-sha256 <retained-watchdog-pin>`. The inspector checks replay against the same original status and captured coverage interval.

The restored archive is for evidence inspection. The original index records its collecting host's file paths, which the offline auditor resolves using the canonical layout. A writable recorder startup has its own index and storage location. Keep SQLite backups on the terminal restore path. This tool supplies byte integrity and local replay evidence. Independent storage, encryption at rest and separate-host restoration require their own checks.

Run the transport tests with `python -B -m unittest discover -s research -p test_btc_archive_bundle.py`. A simulated disk-write failure exercises cleanup before publishing an index. If the OS terminates the process during a write, the archive directory becomes usable only after its index has been published and audited. The compressed package is consumable once its independently pinned manifest has been published.

### Local replay drills

| Original run | Indexed content | ZIP bytes | Result after restore |
| --- | ---: | ---: | --- |
| Windows exact-hour retry `fdc80627` | 77 captures, 220,336,187 bytes | 27,897,296 | All 142,785 frames matched. The original audit digest `6828f4a6…5e31ff` and failed continuity verdict reproduced. Inspector exit 1 is the recorded failure. |
| Published Windows smoke `2723710f` | One capture, 4,776,832 bytes | 578,440 | All 1,693 frames matched. The audit digest `f88c3aae…4e194` and verified status reproduced. Inspector exit 0. |

The exact-hour package is under `data/btc-archive-transport-fdc80627-20261205/package`. Its manifest SHA-256 is `729a0cf2e98876f94fa50dc0a0cf5f10828d12745595eae8d00802e5ff6e39f0`. Its ZIP SHA-256 is `f2276c35d923fdc24ade1cd08ba702b560eda22d1684868a1c85bf23ec24af19`. The smoke package is under `data/btc-archive-transport-2723710f-20261205/package`. Its manifest SHA-256 is `eb915a3512160e1f3cd59b089ad43906377e7753cb41a0a43ba3060882bfde69`. Both parents contain the export, restore and replay receipts.

The exact-hour drill directory also contains `audit-verifier-sources.zip` and `audit-verifier-engine.json`. All 28 pinned verifier sources matched, including the exact audit engine bytes in the retained report. The ZIP includes the transport script and dependency files with 31 members total. SHA-256 `0fb0c48185e4cb5dc9db29f02744dfb63bebba85efcb56b8e6980901430a4bda`. Running the inspector from the extracted copy reproduced both audits. Use those exact source bytes for historical replay, including their original line endings.

In PowerShell 7 from the checkout, use `./scripts/check-status.ps1 -ArchiveWatch -Watch` for the live terminal view. Omit `-Watch` for one sample, or supply the recording's `-RunId` to select its status directory. The view displays local target times, counters, and final disk replay. It flags an out-of-date watchdog timestamp separately from the last recorded recorder state.

On Windows, use `./scripts/inspect-windows-clock-slew.ps1` to log a short
read-only comparison of the programmed Windows wall-clock rate and elapsed
time. The JSON includes each sample's timing bracket. Sampling the local
clock alone does not verify UTC uncertainty. Preserve the diagnostics with the
run and compare the recorder's wall and monotonic samples separately. A failed
exact-window check remains a failure. [Measured diagnosis](BTC_DATA_VERDICT.md#clock-diagnosis)

## Retention

- `keepDays` (default 30) — captures older than this are deleted, oldest first.
- `keepBytes` (default 2 GiB) — when the archive exceeds this, oldest captures
  are pruned until it fits. Files and index lines are removed together.
- A capture is deleted only after full local verification plus a receipt from
  an operator-injected `independentCopyVerifier` that read back an independent
  copy. **No verifier is configured by default, including in `src/server.ts`,
  so the archive is never pruned and keeps growing past `keepBytes`.** In that
  state retention decides from the index alone (no file reads), `/api/archive`
  reports `retentionBlocked: true` and, over the cap, `diskPressure: true`, and
  one `DATA_ARCHIVE_FAILURE` "retention blocked" audit row is written when the
  blocked state starts and again only after the local total moves by 1 GiB. The
  operator must either configure offsite verification or move old archives
  (file, `.manifest.json` sidecar and index line) off the machine manually.
- Startup: the server passes `deferIndexVerification: true`. The constructor
  parses `index.jsonl` and checks paths but hashes nothing; after `start()` the
  engine verifies pending records in bounded batches (25 records or 64 MiB per
  timer turn) so HTTP stays responsive. Pending records are never re-exported
  and never deleted, retention does not run until none are pending, and a
  record that fails verification is refused exactly like the synchronous path
  ("index line unreadable and skipped"). Progress is in `/api/archive` as
  `indexVerification: { pending, verified, refused }`.
- `data/archive/` is covered by the existing `data/*` gitignore rule — archives
  are runtime data, never committed.

## Operating it

- Status: `GET /api/archive` (ring contents, archive count, bytes on disk,
  retention limits, last failures).
- Research: `bun run scripts/research-promote.ts --capture data/archive/<day>/<file>.json --market BTC`
  replays candidates over any archived capture; walk-forward corpora are just
  lists of these files.
- Configuration lives in `src/server.ts` where the engine is constructed
  (`keepDays`, `keepBytes`, `root`). No keys, no credentials, no signing: the
  engine only writes public market data this machine already received.

## Health watchdog and database backups (2026-11-02)

- `src/health.ts` (HealthMonitor) checks every 60s: disk free floor under the
  archive, capture stall while the feed streams, Drive mirror staleness (last
  `mirror cycle done` in mirror.log), and DB backup failures. Alerts journal as
  `health-alert` (the Telegram alerter pushes them) with a 6h per-check
  cooldown; a check that cannot run reports `unavailable` and never false-alarms.
- `src/backup.ts` (DbBackup) snapshots `terminal.sqlite` every 6h via
  `VACUUM INTO` from a read-only connection into `data/backups/db` plus a
  REQUIRED copy to the Drive `db-backups` folder (an unmountable Drive is a loud
  health-alert, never silent local-only), keeping the newest 7 in both places.
  Quiet success (audit line), loud failure (journal + alert).
- Both are visible on `GET /api/health` under `vault` and `backup`.
- `scripts/verify-funding-semantics.ts` reads the archived market_stats frames
  (funding_rate + funding_timestamp) and reports the venue's ACTUAL funding
  cadence per market to `research/funding-semantics.json` - timestamp-derived
  cadences are authoritative; rate-change-derived ones are marked as inference.
  First run on real captures: BTC funding cadence ~1h (authoritative).

## Own-capture walk-forward grading (2026-11-02)

- `scripts/research-own-captures.ts` grades the builtin strategy set over OUR OWN
  recordings - the local vault AND the Drive mirror (completed days are moved
  hourly, so a whole-day corpus lives on Drive; days present in both are read
  from local only). Quote-derived bars: the venue's own market_stats mid_price,
  falling back to the top-of-book midpoint; volume is 0 BY CONSTRUCTION (book
  snapshots say nothing about traded volume - volume-aware strategies are
  meaningless here and the report says so).
- Two-tier honesty as everywhere: SPA screen on the train window, untouched
  holdout after; INSUFFICIENT is a first-class report (small corpora are a
  "keep recording" verdict, never a shrug); a PASS here is real venue evidence
  but still never installs research/promotions.json - promotion stays with
  scripts/research-promote.ts alone.
- First real run: 6 day folders (5 from the Drive mirror), ~385 one-minute bars,
  ~378k mid samples -> honestly INSUFFICIENT until a few full days accumulate.
- 2026-11-07 cross-root fixes found by real data: capture files are now read from
  the root their day folder was found in (Drive days were silently ENOENTd by the
  local-only read path), cloud-filter listings are enumerated until stable, and
  the grader gained `--from/--to` day windows plus `--train-bars` (bars-mode
  split via `splitByBars` for gappy corpora where day-counts assume contiguous
  coverage). First REAL verdict on the full corpus: 3614 Drive captures ->
  3308 one-minute bars, 2.75M mid samples, 5 contiguous days -> SPA screen FAIL,
  all three builtins train-eliminated. Verdict archived in research/verdicts.

## Backup scheduling and Drive retention (2026-11-07)

- The first DB snapshot now runs ~5 minutes after boot (was: a full 6h interval
  later - a crash in the first hours lost the day's evidence), and a watchdog
  raises one health-alert if the process has been up 12h with zero successful
  backups. `GET /api/health` -> backup status exposes the new fields.
- `scripts/prune-drive-archive.ps1` enforces the operator's 6-month Drive
  retention policy: DRY-RUN BY DEFAULT, `-Apply` deletes day folders older than
  the cutoff (pure YYYY-MM-DD folders only), one summary line per deletion into
  prune.log (the watchdog's mirror parser is unaffected).
