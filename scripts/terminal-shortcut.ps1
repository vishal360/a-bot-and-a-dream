param(
    [Parameter(Mandatory)][ValidateSet('Start', 'Stop')][string]$Action,
    [string]$BunDirectory
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$title = 'A Bot and a Dream'
try {
    if ($Action -eq 'Stop') {
        $answer = [Windows.Forms.MessageBox]::Show(
            'Stop the terminal? Local monitoring, recording, and alerts will pause.',
            $title, 'YesNo', 'Warning')
        if ($answer -ne 'Yes') { return }
    }

    if ($BunDirectory -and !(Get-Command bun.exe -ErrorAction SilentlyContinue)) {
        $env:PATH += ";$BunDirectory"
    }
    $result = & (Join-Path $PSScriptRoot 'dashboard-control.ps1') -Action $Action
    if ($Action -eq 'Stop') {
        [Windows.Forms.MessageBox]::Show(($result -join [Environment]::NewLine), $title) | Out-Null
    }
} catch {
    [Windows.Forms.MessageBox]::Show($_.Exception.Message, $title, 'OK', 'Error') | Out-Null
    exit 1
}
