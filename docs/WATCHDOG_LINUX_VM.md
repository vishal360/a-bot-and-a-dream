# Running the synthetic watchdog with an existing Linux VM

Use this option if the Windows source PC already has an approved OpenSSH route to the VM. You do not need Azure Blob Storage, a public file share, sudo, a new port, or a trading account. Use the existing VM login, not Azure Cloud Shell. If you have only Bastion/browser access, stop after the preflight and report that; these instructions assume SSH and SCP from Windows.

## 1. Check access before copying anything

In PowerShell on the source PC, set these variables. Substitute the login/host or SSH alias you normally use. If you normally pass a key file, put its **local path** in the optional line (or use your SSH agent/config); do not share the key. Use only the host key you verified through your normal VM access procedure.

    $vm = 'YOUR_EXISTING_SSH_LOGIN'
    $keyArgs = @()
    # Optional: $keyArgs = @('-i', 'C:\path\to\existing-key')
    ssh @keyArgs -o StrictHostKeyChecking=yes -o BatchMode=yes $vm 'hostname; python3 --version; date -u'

If the check fails, do not change VM networking. Check the same login, identity and SSH config you already use. The VM needs Python 3.11+ and synchronized UTC. No credentials belong in receipts.

## 2. Prepare a fresh directory per host

Download `watchdog-ssh-drill-v2.zip` to Downloads and obtain its SHA-256 from the [data engine handoff](DATA_ENGINE.md#independent-archive-heartbeat). Use the v2 ZIP on both hosts. The original ZIP is retained for reproducing earlier runs. Keep this PowerShell window open; the variables are reused below.

    $zip = "$HOME\Downloads\watchdog-ssh-drill-v2.zip"
    $pin = (Read-Host 'Paste the trusted SSH drill ZIP SHA-256').Trim()
    if ((Get-FileHash -Algorithm SHA256 $zip).Hash -ne $pin) { throw 'Unexpected package' }
    $pin = $pin.ToLowerInvariant()
    $id = [guid]::NewGuid().ToString()
    $work = "$HOME\algory-watchdog-$id"
    Expand-Archive -LiteralPath $zip -DestinationPath $work -ErrorAction Stop
    Set-Location $work
    ssh @keyArgs -o StrictHostKeyChecking=yes -o BatchMode=yes $vm "umask 077 && mkdir algory-watchdog-$id"
    if ($LASTEXITCODE) { throw 'Fresh VM directory unavailable' }
    scp @keyArgs -o StrictHostKeyChecking=yes -o BatchMode=yes $zip "${vm}:algory-watchdog-$id/drill.zip"
    if ($LASTEXITCODE) { throw 'Upload failed' }
    ssh @keyArgs -o StrictHostKeyChecking=yes -o BatchMode=yes $vm "cd algory-watchdog-$id && echo '$pin  drill.zip' | sha256sum -c - && python3 -m zipfile -e drill.zip ."
    if ($LASTEXITCODE) { throw 'VM package verification or extraction failed' }

## 3. Run the source and relay on Windows, acknowledge on the VM

In the same PowerShell window, start the source in a second terminal. It will prompt you before the outage and after recovery. Keep it open. The relay uses one existing SSH connection to deliver each exact mirror to a receiver on the VM. It checks digest acknowledgements; it never refreshes the publication timestamp on stale data.

    $run = Join-Path $work $id
    Start-Process powershell -WorkingDirectory $work -ArgumentList '-NoExit', '-Command', "python -B scripts/azure/watchdog_drill.py source $id; Write-Host SourceExit=`$LASTEXITCODE"
    Write-Output "Run ID: $id"
    Write-Output "Working directory: $work"
    $waitUntil = (Get-Date).AddSeconds(30)
    while (-not (Test-Path "$run\mirror.json")) {
        if ((Get-Date) -gt $waitUntil) { throw 'Check the source terminal for startup errors' }
        Start-Sleep -Milliseconds 200
    }
    $relayArgs = @()
    if ($keyArgs.Count) { $relayArgs = @('--identity', $keyArgs[1]) }
    python -B scripts/azure/watchdog_ssh.py send $run $vm @relayArgs
    Write-Output "Relay exit: $LASTEXITCODE"

Once the relay reports **First mirror acknowledged**, open a **third terminal** and log into the VM using your usual interactive SSH command. In the Linux shell, substitute the printed run UUID:

    id='PASTE-RUN-UUID'
    cd "$HOME/algory-watchdog-$id" || exit 1
    python3 -B scripts/azure/watchdog_drill.py reader "$id" reader.jsonl
    rc=$?
    printf 'ReaderExit=%s\n' "$rc" | tee reader-exit.txt

Keep the **VM reader terminal** visible. Confirm you can see HEALTHY there before pressing Enter **once in the Windows source terminal**. Only the publisher stops. About 45 seconds later the VM displays `ALERT: publisher-stale`. Click inside the **same VM reader terminal**, type the new alert ID at its prompt and press Enter. Typing it in chat does not acknowledge the VM alert. Wait for RECOVERED and ReaderExit=0. Do not use rehearsal mode.

The sender allows ten minutes to set up. Once the VM acknowledges the exact mirror named in the source's publisher-stop record, the sender starts a separate eight-minute outage timer. Repeated stale messages do not reset it. The reader allows five minutes from alert display to type the ID and a separate minute after acknowledgement for a fresh heartbeat. Use the commands above rather than an older controller with its own shorter deadline. Keep partial logs on timeout; an alert without the matching acknowledgement and recovered heartbeat is incomplete.

## 4. Return the receipts

After VM recovery, press Enter again in the Windows source terminal. Record SourceExit. In that same terminal, replace the placeholder and run:

    New-Item -ItemType File ".\PASTE-RUN-UUID\relay-finished" -ErrorAction Stop

That ends the relay; confirm Relay exit: 0 in the original PowerShell window. There, collect the VM files:

    scp @keyArgs -o StrictHostKeyChecking=yes -o BatchMode=yes "${vm}:algory-watchdog-$id/reader.jsonl" "$work\reader.jsonl"
    scp @keyArgs -o StrictHostKeyChecking=yes -o BatchMode=yes "${vm}:algory-watchdog-$id/reader-exit.txt" "$work\reader-exit.txt"

Return source.jsonl and watchdog.jsonl from $run, reader.jsonl and reader-exit.txt from $work, the source/relay exit codes, and confirmation that you saw the alert in the Azure VM terminal. The VM reader is independent of the relay; a transfer failure alone is not evidence that only the publisher stopped. Keep partial logs if any role fails. The USB and loopback receipts do not establish alert delivery for this run.
