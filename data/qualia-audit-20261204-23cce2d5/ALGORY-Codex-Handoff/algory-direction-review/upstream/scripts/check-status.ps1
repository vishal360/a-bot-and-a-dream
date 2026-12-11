# Read-only status for the acceptance observer or local archive watchdog.
param(
    [ValidatePattern('^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$')]
    [string]$RunId,
    [switch]$Watch,
    [switch]$ArchiveWatch
)

$ErrorActionPreference = 'Stop'
function Read-ObserverJson([string]$Path) {
    # The observer atomically replaces progress files. Keep Windows delete-sharing enabled.
    $sharing = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $sharing)
    try {
        $reader = [IO.StreamReader]::new($stream)
        try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

if ($ArchiveWatch) {
    $dataRoot = Join-Path $PSScriptRoot '../data'
    $filter = if ($RunId) { 'btc-archive-watch-' + $RunId.Substring(0, 8) } else { 'btc-archive-watch-*' }
    $latest = Get-ChildItem -LiteralPath $dataRoot -Directory -Filter $filter | ForEach-Object {
        $file = Join-Path $_.FullName 'current.json'
        if (Test-Path -LiteralPath $file -PathType Leaf) { Get-Item -LiteralPath $file }
    } | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if (!$latest) { throw 'No local BTC archive watchdog status found for this selection.' }
    if ($Watch) { $Host.UI.RawUI.WindowTitle = 'ALGORY local BTC archive watchdog' }
    do {
        if ($Watch) { Clear-Host }
        try { $snapshot = Read-ObserverJson $latest.FullName }
        catch {
            if (!$Watch) { throw }
            Write-Host 'Watchdog status temporarily unreadable.' -ForegroundColor Yellow
            Start-Sleep -Seconds 5
            continue
        }
        if ($snapshot.schema -ne 'algory-btc-archive-watch-v1') { throw 'Invalid archive watchdog status.' }
        $checked = [DateTimeOffset]$snapshot.checkedAt
        $age = ([DateTimeOffset]::UtcNow - $checked).TotalSeconds
        Write-Host 'ALGORY | Local BTC archive watchdog' -ForegroundColor Cyan
        if ($snapshot.watching -and ($age -gt 30 -or $age -lt -5)) {
            Write-Host ('WATCHDOG TIMESTAMP OUT OF RANGE | Last reported state {0}' -f $snapshot.state) -ForegroundColor Yellow
        } else {
            Write-Host ('{0} | {1}' -f $snapshot.state.ToUpperInvariant(), $snapshot.reason)
        }
        Write-Host ('Last watchdog check {0:yyyy-MM-dd HH:mm:ss zzz}' -f $checked.ToLocalTime())
        if ($null -ne $snapshot.heartbeatAt) {
            $heartbeat = [DateTimeOffset]$snapshot.heartbeatAt
            Write-Host ('Recorder heartbeat {0:yyyy-MM-dd HH:mm:ss zzz}' -f $heartbeat.ToLocalTime())
        }
        if ($null -ne $snapshot.targetStartMs -and $null -ne $snapshot.targetEndMs) {
            $from = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$snapshot.targetStartMs).ToLocalTime()
            $to = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$snapshot.targetEndMs).ToLocalTime()
            Write-Host ('Target {0:yyyy-MM-dd HH:mm:ss zzz} through {1:yyyy-MM-dd HH:mm:ss zzz}' -f $from, $to)
        }
        if ($snapshot.counts) {
            $counts = $snapshot.counts
            Write-Host ('Accepted {0:N0} | Reconnects {1} | Stale feed events {2} | Sequence gaps {3} | Recording failures {4}' -f $counts.accepted, $counts.disconnects, $counts.stale, $counts.gaps, $counts.recordingFailures)
        }
        if (!$snapshot.watching) {
            Write-Host ('Watchdog stopped | {0} | Disk replay verified {1}' -f $snapshot.stopReason, $snapshot.diskReplayVerified)
            break
        }
        if ($Watch) { Start-Sleep -Seconds 5 }
    } while ($Watch)
    return
}

$acceptance = Join-Path $PSScriptRoot '../data/acceptance'
if (!$RunId) {
    $latest = Get-ChildItem -LiteralPath $acceptance -Directory | ForEach-Object {
        $file = Join-Path $_.FullName 'run.json'
        if (Test-Path -LiteralPath $file -PathType Leaf) { Get-Item -LiteralPath $file }
    } | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if (!$latest) { throw 'No acceptance run found in this checkout.' }
    $RunId = $latest.Directory.Name
}
$run = Join-Path $acceptance $RunId
$heartbeatPath = Join-Path $run 'run.json'
$reportPath = Join-Path $run 'report.json'
if (!(Test-Path -LiteralPath $heartbeatPath -PathType Leaf)) { throw "No heartbeat for acceptance run $RunId." }
if ($Watch) { $Host.UI.RawUI.WindowTitle = 'ALGORY BTC acceptance live' }

do {
    if ($Watch) { Clear-Host }
    try {
        $hb = Read-ObserverJson $heartbeatPath
        $requested = [double]$hb.requestedSeconds
        $elapsed = [double]$hb.observationElapsedMs / 1000
        if ($requested -le 0 -or $elapsed -lt 0 -or !$hb.updatedAt) { throw 'Invalid observer heartbeat.' }
        # PowerShell 7 can deserialize this ISO field to a UTC DateTime.
        # Casting preserves that offset. Parse would stringify it first.
        $updated = [DateTimeOffset]$hb.updatedAt
    } catch {
        if (!$Watch) { throw }
        Write-Host 'Heartbeat temporarily unreadable. Waiting for a fresh update.' -ForegroundColor Yellow
        Start-Sleep -Seconds 5
        continue
    }

    $age = [Math]::Max(0.0, ([DateTimeOffset]::UtcNow - $updated).TotalSeconds)
    $remaining = [Math]::Max(0.0, $requested - $elapsed)
    # A whole-number limit can select the Int32 overload and round progress to 0 or 1.
    $fraction = [Math]::Min(1.0, $elapsed / $requested)
    $steps = [int][Math]::Floor($fraction * 32)
    $bar = ('#' * $steps) + ('-' * (32 - $steps))
    $observer = Get-Process -Id $hb.pid -ErrorAction SilentlyContinue

    Write-Host "ALGORY | Acceptance run $RunId" -ForegroundColor Cyan
    Write-Host ('Observation progress [{0}] {1:P2}' -f $bar, $fraction)
    Write-Host ('Observed {0:c} of {1:c}   |   Remaining {2:c}' -f [TimeSpan]::FromSeconds([Math]::Floor($elapsed)), [TimeSpan]::FromSeconds($requested), [TimeSpan]::FromSeconds([Math]::Ceiling($remaining)))
    Write-Host ('Phase {0}   |   Last feed sample {1}   |   Heartbeat {2:N0}s ago' -f $hb.phase, $hb.state, $age)
    Write-Host ('Disconnects {0}   |   Stale feed events {1}   |   Sequence gaps {2}   |   Recording failures {3}' -f $hb.counts.disconnects, $hb.counts.stale, $hb.counts.gaps, $hb.counts.recordingFailures)
    if ($hb.complete -or $hb.phase -eq 'failed') {
        if (Test-Path -LiteralPath $reportPath -PathType Leaf) {
            $report = Read-ObserverJson $reportPath
            Write-Host ('Published report   Healthy time {0:P2}   |   Sustained feed accepted {1}' -f $report.healthyFraction, $report.sustainedFeedAccepted)
            $report.failures | ForEach-Object { Write-Host $_ -ForegroundColor Yellow }
            Write-Host "Inspect this report with bun run scripts/inspect-lighter-acceptance.ts $RunId"
        } else { Write-Host 'The observer ended without a final report.' -ForegroundColor Red }
        break
    }
    Write-Host 'Final acceptance verdict pending.'
    if ($observer.ProcessName -ne 'bun') { Write-Host 'Observer process unavailable.' -ForegroundColor Yellow }
    if ($age -gt 130) { Write-Host 'Heartbeat is stale. Showing the last recorded sample.' -ForegroundColor Yellow }
    if ($Watch) { Start-Sleep -Seconds 5 }
} while ($Watch)
