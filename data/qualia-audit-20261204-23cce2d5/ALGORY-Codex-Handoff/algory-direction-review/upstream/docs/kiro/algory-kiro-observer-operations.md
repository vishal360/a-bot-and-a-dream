# ALGORY 24-hour feed observer: read-only triage card

Prepared by Kiro for the operator and Codex. Sources read at published `main`
`735b957387d4ca1d0fb3464ec83d8facda0cba6c`: `scripts/accept-lighter.ts`,
`scripts/inspect-lighter-acceptance.ts`, `scripts/lighter-acceptance-{clock,progress,observation,evidence}.ts`,
`src/lighter-acceptance.ts`, `src/lighter-stream.ts` (journal), `src/research-holdouts.ts`,
`scripts/scan-24h.ts`, `scripts/check-status.ps1`, `scripts/run-24h*.ps1`,
`scripts/register-acceptance-task.ps1`, `docs/CONTINUE_ALGORY.md`, `docs/CLOUD_ACCEPTANCE.md`.

Kiro ran nothing on the collecting PC, read no local logs and did not see the local patch.
Every command below is for the operator to run, and each one reads only.

## 1. Facts as reported by the operator (not verified by Kiro)

| Item | Reported state |
| --- | --- |
| Previous run `aac7d65b-b929-4501-84d7-35139b122acd` | Ended on a Windows host-clock recheck: uncertainty 2.059 s against the 2.000 s limit. |
| Same run, other measures | Worst sample gap 23.02 s (limit 2.5 s). Longest unhealthy stretch 31.26 s (limit 30 s). Recording failures 0. Sequence gaps 0. |
| Same run, missing data | The logs did not timestamp the worst sample gap, so its position relative to the clock checks and unhealthy stretch is unknown. |
| Local patch (unpublished) | Samples concurrently with one clock/status operation and timestamps future worst gaps. It passed a 120-second fixture and live short probe. No clock-host settings were changed. |
| Active retry `54242432-6d69-4565-9728-937249cca97b` | Recording at 03:54 IST. No verdict. |

How the published code produces those aac7 numbers:

- **2.059 s is host-clock uncertainty**, the Windows Time figure `|phase offset| + root delay / 2 + root dispersion`.
  It is checked at start, about every 15 minutes and at the end (`clockPolicy.recheckMs`). A failed recheck throws
  `Host clock preflight failed: Reported clock uncertainty exceeds policy or is unavailable` and ends the run.
  It is a different measure from `maximumClockDriftMs`, which compares wall time with monotonic time inside the process.
- **The 23.02 s gap is a sampler measure.** In published `scripts/lighter-acceptance-observation.ts` the sampler
  `await`s `progress()` every 60 s. In `accept-lighter.ts`, `progress()` awaits the w32tm clock query (spawn timeout 10 s)
  when it is due, and then the heartbeat write. No sample is taken while those run. That is a mechanism the local patch
  targets. It does not by itself explain 23 s, which exceeds one 10 s timeout plus the 1 s sleep. Host suspend,
  process stalls and disk stalls remain possible. Kiro has no diagnosis.
- **An interval longer than 2.5 s counts as unhealthy** regardless of feed state (`src/lighter-acceptance.ts`: "A delayed
  observer cannot claim the unobserved interval was healthy"). If the 23.02 s gap sat inside the 31.26 s stretch, the
  rest of that stretch was about 8.2 s. The old logs cannot confirm whether the two were adjacent.
- **Classification of aac7:** infrastructure failure before admission (time, plus observer sampling). It is not a venue
  feed verdict, and it does not count as a pass or a rejection of anything downstream.

## 2. Ground rules while 54242432 is running

Do not do any of these in the observer's checkout:

- **Do not run the launchers.** `run-24h-local.ps1` calls `Start-Service` and `Set-Service w32time`.
  `register-acceptance-task.ps1` registers a boot/logon task that runs `w32tm /resync /force` and starts a **new**
  86,400 s run. `run-24h-visible-wait.ps1` suggests admin clock fixes. None of these is read-only.
- **Do not change pinned files.** That means no `bun install`, `git checkout`, `git reset`, `git stash`, pull with
  line-ending changes, or editor saves to any of the 18 `acceptanceSourceFiles`. The run rehashes them at the end
  and fails with `Observer source/dependency files changed during the run`.
- Do not open `data/acceptance/<uuid>/evidence.sqlite`. The observer writes it in immediate transactions.
- Do not close the observer window, press Ctrl+C or stop the process. A hard stop writes no report.
- Do not run the archive audit, the feed diagnostic or a second observer **on the same PC** during the run.
  The sampler is sensitive to host stalls and extra load. Run them on another machine or after the verdict.
- Do not use `scripts/check-status.ps1` for decisions. It hard-codes an old root path, treats any `bun` process as
  alive and picks the newest directory by write time.
- `scripts/scan-24h.ts <uuid>` is read-only, but it spawns its own w32tm query. Its `P(success)` and
  "disconnect budget" figures come from a forecast model. Acceptance has no disconnect-count criterion.
  Use it occasionally with the run id passed explicitly.

**Windows rename hazard.** The heartbeat write is `Bun.write(run.json.tmp)` followed by `renameSync` over `run.json`,
with no retry. On Windows, replacing a file fails if another process holds it open without delete-sharing. A
failed rename ends the run. The chance is small for a quick read once a minute, but it is not zero. Kiro does not know
which share mode `Get-Content` uses on this PowerShell build. The reader below opens with `ReadWrite, Delete` sharing.
Use it, poll no more than once a minute, and keep editors, previewers and sync clients off `data/acceptance`.

## 3. Read-only commands (PowerShell, from the observer's checkout root)

```powershell
$run = '54242432-6d69-4565-9728-937249cca97b'
$dir = Join-Path 'data/acceptance' $run
function Read-Shared([string]$path) {   # read without blocking the observer's rename
  $fs = [System.IO.File]::Open((Resolve-Path -LiteralPath $path), 'Open', 'Read', 'ReadWrite, Delete')
  try { (New-Object System.IO.StreamReader($fs)).ReadToEnd() } finally { $fs.Dispose() }
}
```

**A. Heartbeat and liveness**

```powershell
$hb = Read-Shared (Join-Path $dir 'run.json') | ConvertFrom-Json
$hb | Select-Object phase, state, healthy, complete, pid, startedAt, updatedAt, observationElapsedMs, warmupMs, note, error
$hb.counts
'heartbeat age s: ' + [int]((Get-Date).ToUniversalTime() - ([datetime]$hb.updatedAt).ToUniversalTime()).TotalSeconds
Get-CimInstance Win32_Process -Filter "ProcessId=$($hb.pid)" | Select-Object ProcessId, Name, CreationDate, CommandLine
```

Treat the process as the observer only if `Name` is `bun.exe`, `CommandLine` contains `accept-lighter.ts` and
`--seconds 86400`, and `CreationDate` is a few seconds before `startedAt`. A matching PID number alone is not enough,
because Windows reuses PIDs.

The expected end is roughly `startedAt + warmupMs + 86,400 s`, plus a few minutes for source rehash, the final clock
check and capture writes:

```powershell
([datetime]$hb.startedAt).ToLocalTime().AddMilliseconds($hb.warmupMs).AddSeconds(86400)
```

**B. Host clock snapshot (read-only query, no resync)**

```powershell
w32tm /query /status /verbose
```

**C. Verdict, only after `report.json` exists**

```powershell
bun run scripts/inspect-lighter-acceptance.ts $run ; "exit=$LASTEXITCODE"
```

Exit 0 means `samplePassed`. Sustained acceptance additionally requires `status: verified-completed` and
`sustainedFeedAccepted: true`. Run the inspector from a checkout whose `acceptanceSourceFiles` list, `acceptanceCriteria`
and clock-record verifier match the run's. The inspector does not compare against today's source bytes on purpose,
but it does require the report's source list to match its own pinned list.

**D. Report hash binding**

```powershell
$fileHash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $dir 'report.json')).Hash.ToLower()
$hb = Read-Shared (Join-Path $dir 'run.json') | ConvertFrom-Json
[pscustomobject]@{ file = $fileHash; heartbeat = $hb.reportSha256; match = ($fileHash -eq $hb.reportSha256) }
```

**E. Source provenance (what code produced the evidence)**

```powershell
$r = Read-Shared (Join-Path $dir 'report.json') | ConvertFrom-Json
$r.sourcesStable
$r.sources | ForEach-Object {
  $h = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.file).Hash.ToLower()
  [pscustomobject]@{ file = $_.file; bytes = $_.bytes; recorded = $_.sha256; workingTree = $h; match = ($h -eq $_.sha256) } }
git rev-parse HEAD ; git status --porcelain ; git config --get core.autocrlf
```

To compare with a committed revision without PowerShell re-encoding the bytes, use Git Bash:
`git cat-file blob <rev>:<file> | sha256sum`. The blob holds repository bytes. On a CRLF working tree, `.ts` hashes
can differ even when the source revision is the same (see `docs/CONTINUE_ALGORY.md`).

**F. Report fields to read after the run**

```powershell
$r | Select-Object samplePassed, sustainedFeedAccepted, elapsedMs, samples, healthyFraction, longestUnhealthyMs, maximumSampleGapMs, maximumClockDriftMs, recordingFailures, acceptedFrames, tradeFrames, finalState, finalError
$r.failures
$r.clocks | Select-Object phase, observedAt, passed, uncertaintyMs, rootDispersionSeconds, syncAgeSeconds, stratum, source, failures
$r.finalCounts
$r.captureWitness ; $r.captures
$r.diagnostics | Select-Object -First 20
```

**G. Host events in a window around a timestamp (Windows event logs, read-only)**

```powershell
$t = [datetime]'YYYY-MM-DDTHH:MM:SS'      # EDIT: local time of the gap, clock record or last heartbeat
$from = $t.AddMinutes(-10); $to = $t.AddMinutes(10)
Get-WinEvent -FilterHashtable @{ LogName='System'; StartTime=$from; EndTime=$to;
  ProviderName='Microsoft-Windows-Kernel-Power','Microsoft-Windows-Power-Troubleshooter','Microsoft-Windows-Kernel-General','Microsoft-Windows-Time-Service' } -ErrorAction SilentlyContinue |
  Select-Object TimeCreated, ProviderName, Id, LevelDisplayName, Message | Format-List
Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-Time-Service/Operational'; StartTime=$from; EndTime=$to } -ErrorAction SilentlyContinue |
  Select-Object TimeCreated, Id, Message | Format-List
Get-WinEvent -FilterHashtable @{ LogName='Application'; StartTime=$from; EndTime=$to; ProviderName='Application Error','Windows Error Reporting' } -ErrorAction SilentlyContinue |
  Where-Object Message -match 'bun' | Select-Object TimeCreated, Id, Message | Format-List
Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-NetworkProfile/Operational'; StartTime=$from; EndTime=$to } -ErrorAction SilentlyContinue |
  Select-Object TimeCreated, Id, Message | Format-List
powercfg /lastwake
```

Well-known IDs: Kernel-Power 41 (restart without clean shutdown), 42 (entering sleep), 107 (resume), and 506/507
(Modern Standby, where supported). Power-Troubleshooter 1 means returned from a low-power state. Kernel-General 1 means
the system time changed. Read the Time-Service and network messages themselves, because IDs vary by build.
`powercfg /requests` (elevated, read-only) shows whether a sleep-prevention request is active. Only the
`run-24h.ps1` launcher sets one.

**H. Optional per-minute counter log.** `run.json` is overwritten every minute and keeps no history. The journal keeps
only the last 5,000 rows, mostly frames, and the report's `diagnostics` holds the last 20 non-frame rows. So a
24-hour stale-event timeline exists nowhere unless someone records it. This loop writes only outside the run directory:

```powershell
$out = Join-Path $HOME "algory-watch\$run.csv"; New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
while ($true) {
  try { $h = Read-Shared (Join-Path $dir 'run.json') | ConvertFrom-Json
        [pscustomobject]@{ readAt=(Get-Date).ToString('o'); updatedAt=$h.updatedAt; phase=$h.phase; healthy=$h.healthy; state=$h.state;
          stale=$h.counts.stale; disconnects=$h.counts.disconnects; gaps=$h.counts.gaps; invalid=$h.counts.invalid; recordingFailures=$h.counts.recordingFailures } |
          Export-Csv -LiteralPath $out -Append -NoTypeInformation
        if ($h.complete -or $h.phase -eq 'failed') { break } } catch { }
  Start-Sleep -Seconds 60 }
```

## 4. Reading the signals

**Group every failure into one channel before deciding anything.** Failure strings come from
`src/lighter-acceptance.ts`, `scripts/accept-lighter.ts` and the inspector. The first entry in `failures` is the
terminating error, if there was one. `Requested observation duration not completed` usually follows from that
error and is not a separate cause.

| Channel | Strings and fields | Means |
| --- | --- | --- |
| Time (host) | `Host clock preflight failed: …`, `Required start/end host-clock evidence is incomplete or failed`. `clocks[]`: `uncertaintyMs`, `rootDispersionSeconds`, `syncAgeSeconds`, `stratum`, `source`. | Windows Time or chrony reported state outside the unchanged policy. Check which term dominated. |
| Time (process) | `Clock/counter integrity failed`, `maximumClockDriftMs` | Wall and monotonic time diverged by more than 2 s, or a counter went backwards. |
| Observer sampling | `Observer sampling gap exceeded policy`, `maximumSampleGapMs` (and the patch's timestamp) | The observer did not sample for over 2.5 s. This is a host or process measure, not a venue measure. |
| Feed | `Insufficient observed healthy time`, `Unhealthy interval exceeded policy`, `Book/stats/trade coverage not observed for every market`. `finalCounts.stale`, `disconnects`, `gaps`, `invalid`, `diagnostics`. | Book or stats went stale, sequence broke, or coverage was missing. Unhealthy time also includes any interval over 2.5 s, so check sampling first. |
| Recording | `Durable recording failure observed`, `Recording failed; acceptance stopped` | Storage failure. |
| Witness | `Snapshot-rooted replay evidence incomplete`, capture `error`, `captureWitness.error`, `witnessInRing`, artifact `Capture replay mismatch` | ALGORY evidence pipeline failure. This is a software issue, not a host or venue issue. |
| Provenance | `Observer source/dependency files changed during the run`, `Exact observer source provenance is missing or invalid`, `Completed heartbeat/report binding is missing or mismatched`, artifact checksum failures | The evidence cannot be tied to fixed code, or was altered after it was written. |

**Not every stale event is a failure.** Stale book or stats data triggers a reconnect (`Stale market stats: snapshot
required`, 5 s stale threshold). That costs the time from disconnect until a healthy resnapshot. The run still passes
if total unhealthy time stays at or under 1% of 86,400 s (864 s), each unhealthy stretch stays at or under 30 s, and
the other checks hold. A single heartbeat with `healthy: false` decides nothing. Heartbeat counters alone cannot
produce the verdict, as `docs/CONTINUE_ALGORY.md` already states. With `BTC,ETH`, stale stats on either market
reconnect the whole stream.

**Co-occurrence is not cause.** Use this wording in reports:

- A host event within about a minute of a gap timestamp is "co-occurring". Use the sampling interval plus the
  heartbeat interval as the window.
- No host event does not rule out a host stall. Antivirus scans, disk stalls and CPU starvation leave few events.
- Stale events with clean sampling, a calm clock and no host or network event are "feed-side candidates". Only a
  separate per-channel probe (`scripts/diagnose-lighter-feed.ts`, see `docs/LIGHTER_FEED_DIAGNOSTIC.md`) run later
  or elsewhere can characterize them. Even then it shows publication or arrival gaps, not their cause.

**Which logs correlate what:**

| Question | Evidence | Resolution |
| --- | --- | --- |
| Did the host clock degrade, and when? | `report.clocks[]` (`observedAt`, per-term fields); Time-Service System and Operational events; `w32tm /query /status /verbose` snapshots | About 15 minutes between clock records; events to the second |
| Did the PC sleep, resume, reboot or lose power? | Kernel-Power 41/42/107/506/507; Power-Troubleshooter 1; `powercfg /lastwake`; a sample-gap jump without matching wall/monotonic drift | Seconds |
| Did the system time step? | Kernel-General 1; `maximumClockDriftMs` | Seconds; drift is reported as one maximum |
| Did the network drop? | NetworkProfile/Operational (and WLAN-AutoConfig on Wi-Fi); `diagnostics` disconnect reasons | Seconds; `diagnostics` covers only the last 20 events |
| When did feed staleness happen? | Section H CSV (`stale` and `disconnects` deltas per minute); `finalCounts`; `diagnostics` | One minute with H; without H, only the totals and the last 20 events |
| Where was the worst sample gap? | The local patch's timestamp (once published); otherwise nothing | Patch-dependent |
| Did bun crash? | Application Error 1000 and Windows Error Reporting 1001 mentioning `bun.exe`; the `_live-*.log` tail if launched by `run-24h.ps1` | Seconds |

## 5. Decision matrix

Preserve the run directory unchanged in every row, and never merge runs or resume a run.

| Scenario | How you recognize it | Classification | Decision | Do not |
| --- | --- | --- | --- | --- |
| **1. Sustained pass, insufficient depth** | Inspector: `verified-completed`, `sustainedFeedAccepted: true`, exit 0, hash match. Separately, the archive audit or depth extraction shows too few qualified books or complete buckets for the frozen protocol. | Feed gate passed; economics data still underpowered | Record `acceptance:<uuid>` with the report SHA-256 as `sustained-feed` evidence (`src/research-holdouts.ts`), after the provenance check in row 5. Leave the depth gate open. More depth comes from the collector and archive over time, not from another 24-hour observer. | Treat the feed pass as trade continuity (`tradeContinuity: 'unproven'`), depth coverage or strategy evidence. Shrink the protocol to fit the data. |
| **2a. Failed report: time** | First failure is `Host clock preflight failed…` or the inspector's clock-evidence string; or `Clock/counter integrity failed` | Infrastructure failure before admission (host clock) | Read `clocks[]` to see whether `rootDispersionSeconds`, `|offset|` or `syncAgeSeconds` drove it. Correlate with Time-Service and Kernel-General events (G). Relaunch only on a host whose clock is calm at launch and stays calm; consider the fallback in section 6. | Change `clockPolicy` or the 2 s limit, or resync the clock during a run. Call it a feed failure. |
| **2b. Failed report: sampling** | `Observer sampling gap exceeded policy`, often with `Unhealthy interval exceeded policy` | Infrastructure failure before admission (observer or host) | Place the gap using the patch timestamp. Check power and suspend events in G. Compare the gap with the 15-minute clock-check times in `clocks[].observedAt`; a match there points at the clock/heartbeat await path. | Raise the 2.5 s limit. Count the unhealthy stretch as a feed fault before ruling out the gap. |
| **2c. Failed report: feed** | Clean sampling and clock; `Insufficient observed healthy time` or `Unhealthy interval exceeded policy`; high `finalCounts.stale` or `disconnects` | Infrastructure failure before admission (feed). This is not a strategy result. | Use H for the time pattern and `diagnostics` for reasons. Then run a separate per-channel probe (diagnostic CLI) on another host or after the run. If both hosts show it, record it as venue-side behaviour and take it to Codex. | Shorten the stale threshold, drop the stats channel or switch symbols mid-plan without a reviewed decision. |
| **2d. Failed report: witness or recording** | `Snapshot-rooted replay evidence incomplete`, capture errors, `Capture replay mismatch`, recording strings | Software or storage failure | Fix the code on a branch in an isolated checkout, then add tests, a 60 s short run and a new 24-hour run. | Hand-edit captures or the report. |
| **3. Stale progress, live PID** | `updatedAt` older than about 3 minutes (operator threshold, not policy), and the PID identity check in A passes | Unknown until a report or exit | Wait. Under published code the heartbeat and sampler share one await chain, so a stalled heartbeat means stalled sampling, and the report will show the gap and fail. Under the local patch this may not hold; check from the patch which operations still share the chain. Record G events for the stall window. If the process is still alive well past the expected end with no report, Codex and the operator decide whether to stop that exact PID. Stopping it produces no report, so the run becomes row 4. | Kill by name or port, or restart the clock service to "unstick" it. |
| **4. Crashed observer, no report** | Inspector: `pending-or-interrupted`, "No final report…". PID gone, or reused by an unrelated process. `phase` is `observing`/`finalizing`, or `failed` with `error`. | Infrastructure failure before admission. The run is void. | Note the last `updatedAt`, `counts` and `phase`. Check G for Kernel-Power 41, sleep/resume, user restart and bun crash events between the last heartbeat and now. Check `Get-ScheduledTask -TaskName LighterAcceptance24h -ErrorAction SilentlyContinue`, because a registered task may have started a new run directory after a reboot. Start a fresh run with a new UUID only after the cause class is known. | Use retained frames or process history as acceptance (the inspector refuses this). Delete the directory. |
| **5a. Report hash mismatch** | `Completed heartbeat/report binding is missing or mismatched`; D shows `match: False` | Evidence unverifiable | Find out what touched the file (editor, copy, sync client, line-ending tool). If an untouched original exists elsewhere, inspect that copy. Otherwise this run cannot be `acceptance:` evidence. | Re-hash, rewrite `run.json` or "repair" the report. |
| **5b. Source mismatch** | E shows working-tree hashes that differ from `report.sources`, or no committed revision matches them; inspector reports provenance invalid | Provenance pending or invalid | If 54242432 ran on the **unpublished local patch**, a pass is real but tied to uncommitted bytes. Recommended: before admitting it, publish the patch so that `git cat-file blob <rev>:<file>` (after the CRLF check) matches each recorded hash, and cite that revision next to the report hash. If bytes changed during the run, the observer itself fails `sourcesStable`. | Re-run the observer's source hashing, or rewrite `sources` to match. |

## 6. Fallback host selection

Declare the selection rule before any result is known. Every run's verdict gets reported, and a later pass never
erases an earlier failure. The gate needs one verified-completed run. A run on a second host may run at the same time
as the Windows retry, because the hosts are independent.

1. **Linux host with chrony, separate checkout** (`docs/CLOUD_ACCEPTANCE.md`). Oracle Always-Free A1 or the local
   Ubuntu environment the runbook mentions, with outbound access only and the provider NTP source. The read-only
   backend runs exactly `/usr/bin/chronyc -n -c tracking` with the same 2,000 ms formula and limit. That runbook
   records a 159 ms preflight there, and a cold start that failed closed. On that host, Linux records are
   `version: 2`, `backend: chronyc-tracking-csv`, and a report must not mix platforms. Run it inside `tmux`/`nohup`.
   Known risk: a Linux BTC short sample failed at 84.97% healthy from three stale market-stats reconnects. A better
   clock does not remove venue-side stats gaps.
2. **This Windows PC again**, only after the sampling fix is published and pinned, and only through a launcher that
   neither changes Windows Time nor registers auto-start. `run-24h.ps1` waits for a calm clock (dispersion under 1 s,
   sync age under 2,400 s) and holds a sleep request while its window is open. A calm start does not guarantee the
   15-minute rechecks: aac7 failed mid-run.

Host acceptance checks, all read-only:

- the clock preflight `bun run scripts/lighter-acceptance-clock.ts` passes, with margin under the limit;
- no sleep or hibernate is scheduled, power and network are stable, and Wi-Fi is avoided where possible;
- the checkout is at the published revision with byte-identical pinned files, set up with `bun install --frozen-lockfile` and `bun run check`;
- a 60 s short run passes before the 86,400 s run (the foundation gate requires both);
- the thresholds are unchanged.

Symbol set: the holdout venue is BTC market 1. `CLOUD_ACCEPTANCE.md` runs `--symbols BTC`, while the Windows
launchers run `BTC,ETH`, and ETH adds stale exposure. Codex should confirm that a BTC-only sustained run satisfies
`sustained-feed` before anyone switches. Kiro believes it does, because the gate text names no symbol set.

## 7. What the archive audit does and does not do

`bun run scripts/audit-archive.ts --archive data/archive --market BTC --out <new file outside the archive>`

It runs offline and read-only over `data/archive`. It refuses an existing `--out` path, and also refuses a path inside
the archive or a missing parent directory. It classifies each capture as `qualified`, `legacy-internal-hash-only` or
`refused`. It joins rolled successor captures only where evidence links them. It reports observed coverage, gaps, and
complete 1m/5m/1h buckets for BTC. `scripts/extract-btc-depth.ts` then derives depth from qualified data.

It does **not** read `data/acceptance`, so it cannot confirm or replace the 24-hour acceptance. It also does not check
host-clock discipline, prove trade continuity, or say anything about economics or edge. Its result answers row 1's
depth question. Run it on another machine, or after the observer's verdict, so it adds no load to the sampling host.

## 8. Open items for Codex and the operator

1. Publish the concurrent-sampling and gap-timestamp patch for review. Confirm it changes neither `acceptanceCriteria`,
   `clockPolicy` nor the pinned-file list, keeps at most one clock or status operation in flight, and keeps `clocks[]`
   ordered with `finalizing` last and at most 110 records. Confirm the published inspector accepts its report format.
2. Decide the provenance rule for a pass produced on uncommitted bytes (row 5b). Kiro recommends committing
   byte-identical files before admission.
3. Decide whether to start the Linux fallback alongside 54242432 now, under a pre-declared rule.
4. Decide whether to run section H, given the small Windows rename risk described in section 2.
5. Check whether `LighterAcceptance24h` is registered (`Get-ScheduledTask`, read-only). If it is, a reboot starts a new
   run and forces a clock resync.
