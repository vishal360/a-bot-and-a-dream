# ABAD operator button: starts the paper terminal (localhost:3000) if it is not already running.
# It hands the server a fresh operator token, stores it only DPAPI-encrypted (see docs/OPERATOR_SESSION.md)
# and opens the dashboard already authorized through a one-time ?bootstrap= code (never the token in a URL).
# Popups show only the plain URL, never the token or the code.
$ErrorActionPreference = 'Stop'
$proj = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
. (Join-Path $PSScriptRoot 'operator-token.ps1')
$Runtime = Join-Path $proj 'data\dashboard-launcher'
$sh = New-Object -ComObject WScript.Shell
$say = { param($text) $sh.Popup($text, 8, 'A Bot and a Dream', 64) | Out-Null }
$conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
  $token = Read-OperatorToken -Runtime $Runtime -Port 3000
  $target = if ($token) { Get-BootstrapUrl -Url 'http://127.0.0.1:3000' -Token $token } else { $null }
  if ($target) { Start-Process $target; & $say "The terminal is already running. Opened the dashboard."; exit 0 }
  & $say "The terminal on port 3000 is running, but this button did not start it, so it cannot open an operator session. Stop it with ABAD Stop (or the launcher's Stop) and press this button again."
  exit 1
}
$token = New-OperatorToken
$previousToken = $env:ALGORY_OPERATOR_TOKEN
try {
  $env:ALGORY_OPERATOR_TOKEN = $token
  $child = Start-Process -FilePath 'bun' -ArgumentList 'run','src/server.ts' -WorkingDirectory $proj -WindowStyle Hidden -PassThru
} catch { & $say "Could not start bun: $($_.Exception.Message)"; exit 1 }
finally { $env:ALGORY_OPERATOR_TOKEN = $previousToken }
Save-OperatorToken -Runtime $Runtime -Port 3000 -Token $token -ProcessId $child.Id -StartTicks $child.StartTime.ToUniversalTime().Ticks.ToString()
Start-Sleep -Seconds 7
$ok = $false
try { Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/readiness' -ErrorAction Stop | Out-Null; $ok = $true } catch {}
if ($ok) {
  $target = Get-BootstrapUrl -Url 'http://127.0.0.1:3000' -Token $token
  if (!$target) { Start-Process 'http://127.0.0.1:3000'; & $say "The terminal is running, but it did not issue a one-time sign-in code, so the dashboard opened read-only. Press ABAD Stop and then this button again."; exit 1 }
  Start-Process $target
  & $say "The terminal is running.`nOpened the dashboard: http://127.0.0.1:3000`nRecording is on. Stop it anytime with the ABAD Stop shortcut."
}
else { & $say "The terminal was started but has not answered yet.`nWait a few seconds and press this button again to open the dashboard.`n(If it never comes up, press ABAD Stop and try again.)" }
