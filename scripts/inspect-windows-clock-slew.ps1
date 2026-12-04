<# Observe Windows wall-clock adjustment and elapsed time without changing time settings. #>
[CmdletBinding()]
param(
    [ValidateRange(2, 60)][int]$Samples = 4,
    [ValidateRange(1, 30)][int]$IntervalSeconds = 5
)

$ErrorActionPreference = 'Stop'
if (!$IsWindows -and $PSVersionTable.PSEdition -ne 'Desktop') { throw 'This diagnostic requires Windows.' }
if (-not ('Algory.WindowsClockReadback' -as [type])) {
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;

namespace Algory {
    public static class WindowsClockReadback {
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool GetSystemTimeAdjustment(out uint adjustment, out uint increment, out bool disabled);

        [DllImport("kernel32.dll")]
        public static extern void GetSystemTimePreciseAsFileTime(out long fileTime);
    }
}
'@
}

$anchorWall = $null
$anchorMono = $null
$frequency = [Diagnostics.Stopwatch]::Frequency
$observations = for ($sample = 0; $sample -lt $Samples; $sample++) {
    [uint32]$adjustment = 0
    [uint32]$increment = 0
    [bool]$disabled = $true
    if (![Algory.WindowsClockReadback]::GetSystemTimeAdjustment([ref]$adjustment, [ref]$increment, [ref]$disabled) -or $increment -eq 0) {
        throw 'Failed to read the Windows time adjustment.'
    }
    [long]$fileTime = 0
    $before = [Diagnostics.Stopwatch]::GetTimestamp()
    [Algory.WindowsClockReadback]::GetSystemTimePreciseAsFileTime([ref]$fileTime)
    $after = [Diagnostics.Stopwatch]::GetTimestamp()
    $midpoint = $before + ($after - $before) / 2.0
    if ($null -eq $anchorWall) { $anchorWall = $fileTime; $anchorMono = $midpoint }
    $wallElapsedMs = ($fileTime - $anchorWall) / 10000.0
    $monotonicElapsedMs = ($midpoint - $anchorMono) * 1000.0 / $frequency
    [ordered]@{
        observedAt = [DateTime]::FromFileTimeUtc($fileTime).ToString('o')
        programmedAdjustmentEnabled = !$disabled
        adjustment100Ns = $adjustment
        normalIncrement100Ns = $increment
        programmedRatePpm = if ($disabled) { $null } else { ($adjustment - [double]$increment) * 1000000.0 / $increment }
        wallElapsedMs = [Math]::Round($wallElapsedMs, 3)
        monotonicElapsedMs = [Math]::Round($monotonicElapsedMs, 3)
        wallMinusMonotonicMs = [Math]::Round($wallElapsedMs - $monotonicElapsedMs, 3)
        sampleBracketMs = [Math]::Round(($after - $before) * 1000.0 / $frequency, 3)
    }
    if ($sample -lt $Samples - 1) { Start-Sleep -Seconds $IntervalSeconds }
}

[ordered]@{
    schema = 'algory-windows-clock-slew-v1'
    scope = 'local-clock-diagnostic'
    externalUtcAccuracyVerified = $false
    observations = @($observations)
} | ConvertTo-Json -Depth 4
