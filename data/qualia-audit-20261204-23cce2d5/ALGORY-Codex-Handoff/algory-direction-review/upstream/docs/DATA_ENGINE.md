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
