# Operator session token helpers for the local launchers and helper scripts (dot-source only).
# The token is stored only DPAPI-encrypted (CurrentUser scope) in a file whose ACL grants the
# current user alone, bound to one server process. No function here prints or logs the token.
# Works on Windows PowerShell 5.1 (.NET Framework) and PowerShell 7.

function New-OperatorToken {
    # 32 bytes from the OS CSPRNG, base64url without padding (43 chars).
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
}

function Get-OperatorTokenDigest {
    param([Parameter(Mandatory)][string]$Token)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Token))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

# Keep the original process handle. A later PID lookup alone could select a replacement.
function Stop-UnownedDashboardChild {
    param([Diagnostics.Process]$Child, [string]$StartTicks, [string]$Runtime, [int]$Port)
    if (!$Child.HasExited) {
        $current = Get-Process -Id $Child.Id -ErrorAction SilentlyContinue
        if ($current -and $current.StartTime.ToUniversalTime().Ticks.ToString() -eq $StartTicks -and !$Child.HasExited) {
            $Child.Kill()
            if (!$Child.WaitForExit(10000)) { throw 'Dashboard child did not exit after startup failure.' }
        }
    }
    $path = Get-OperatorTokenPath -Runtime $Runtime -Port $Port
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        $raw = Get-Content -LiteralPath $path -Raw
        $record = if ($raw) { $raw | ConvertFrom-Json }
        if (!$raw -or ($record.processId -eq $Child.Id -and $record.startTicks -eq $StartTicks)) {
            Remove-OperatorToken -Runtime $Runtime -Port $Port
        }
    }
}

function Get-OperatorTokenPath {
    param([Parameter(Mandatory)][string]$Runtime, [Parameter(Mandatory)][int]$Port)
    return Join-Path $Runtime "operator-token-$Port.json"
}

function Save-OperatorToken {
    param(
        [Parameter(Mandatory)][string]$Runtime,
        [Parameter(Mandatory)][int]$Port,
        [Parameter(Mandatory)][string]$Token,
        [Parameter(Mandatory)][int]$ProcessId,
        [Parameter(Mandatory)][string]$StartTicks
    )
    New-Item -ItemType Directory -Path $Runtime -Force | Out-Null
    $path = Get-OperatorTokenPath -Runtime $Runtime -Port $Port
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    # Create the file empty and lock its ACL down before any content is written.
    [System.IO.File]::WriteAllText($path, '')
    $acl = Get-Acl -LiteralPath $path
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) { [void]$acl.RemoveAccessRuleAll($rule) }
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($me, 'FullControl', 'Allow')))
    Set-Acl -LiteralPath $path -AclObject $acl
    # ConvertFrom-SecureString without a key uses DPAPI in CurrentUser scope.
    $protected = ConvertTo-SecureString -String $Token -AsPlainText -Force | ConvertFrom-SecureString
    $record = [ordered]@{ processId = $ProcessId; startTicks = $StartTicks; port = $Port; protectedToken = $protected }
    [System.IO.File]::WriteAllText($path, ($record | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
}

function Read-OperatorToken {
    # Returns the plaintext token only for the recorded live server process listening on the port; otherwise $null.
    param([Parameter(Mandatory)][string]$Runtime, [Parameter(Mandatory)][int]$Port)
    $path = Get-OperatorTokenPath -Runtime $Runtime -Port $Port
    if (!(Test-Path -LiteralPath $path)) { return $null }
    try {
        $record = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
        if ([int]$record.port -ne $Port -or !$record.protectedToken) { return $null }
        $process = Get-Process -Id ([int]$record.processId) -ErrorAction SilentlyContinue
        if (!$process) { return $null }
        if ($process.StartTime.ToUniversalTime().Ticks.ToString() -ne [string]$record.startTicks) { return $null }
        $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
        if (!($listeners | Where-Object { [int]$_.OwningProcess -eq [int]$record.processId })) { return $null }
        $secure = ConvertTo-SecureString -String $record.protectedToken
        $token = [System.Net.NetworkCredential]::new('', $secure).Password
        if ($token -notmatch '^[A-Za-z0-9_-]{43,512}$') { return $null }
        return $token
    } catch { return $null }
}

function Get-BootstrapUrl {
    # Bootstrap fallback (A3 failed: the browser dropped #operator=). Mints a one-time, 60-second code with the
    # operator token, sent only as a header, and returns "$Url/?bootstrap=<code>". The operator token never goes
    # into a URL. Returns $null when the server does not issue a well-formed code. Nothing is printed or logged.
    param([Parameter(Mandatory)][string]$Url, [Parameter(Mandatory)][string]$Token)
    try {
        $response = Invoke-RestMethod -Method Post -Uri "$Url/api/operator/bootstrap-code" -Headers @{ 'X-Algory-Operator' = $Token; 'Origin' = $Url } -ContentType 'application/json' -Body '{}' -TimeoutSec 5
    } catch { return $null }
    $code = [string]$response.code
    if ($code -cnotmatch '^[A-Za-z0-9_-]{43}$') { return $null }
    return "$Url/?bootstrap=$code"
}

function Remove-OperatorToken {
    param([Parameter(Mandatory)][string]$Runtime, [Parameter(Mandatory)][int]$Port)
    $path = Get-OperatorTokenPath -Runtime $Runtime -Port $Port
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
}
