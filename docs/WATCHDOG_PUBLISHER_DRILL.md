# Synthetic publisher outage: two physical Windows PCs

Use this drill only on two authorized PCs. It needs Python 3.11+ on each, clocks synchronized to UTC, and an existing approved private folder that the source can write and the reader can read. No cloud, Azure SAS, trading account, orders, new firewall rule, or market capture is needed. The notification channel under test is the attended reader console; it does not test email, SMS or unattended paging.

1. On each PC, run `python --version`. Obtain the package hash separately and check `Get-FileHash .\watchdog-publisher-drill.zip -Algorithm SHA256` against it before extracting. Extract into a new folder and open PowerShell there. Use the same ZIP on both PCs.
2. On the source PC, choose an existing approved shared parent folder and generate a new run ID. Replace the example parent with your local path to that share. The run directory itself must not already exist.

       $id = [guid]::NewGuid().ToString()
       Write-Output $id
       python -B scripts/azure/watchdog_drill.py source (Join-Path 'D:\ApprovedDrillShare' $id)

   Leave this terminal open at the first prompt. The source starts two processes: a synthetic watchdog producing a tick every two seconds and a publisher copying its current sample into the shared mirror. Give the reader operator the run ID and approved read path. Wait until mirror.json appears before starting the reader.
3. On the second physical PC, use its read path for the same directory and keep the receipt on its local disk. Replace the two placeholders. Remain at the reader terminal to receive the alert.

       $id = '<run UUID from source>'
       $run = Join-Path '\\SOURCE-PC\ApprovedDrillShare' $id
       $receipt = Join-Path $HOME ("watchdog-reader-" + $id + ".jsonl")
       python -B scripts/azure/watchdog_drill.py reader $run $receipt
       Write-Output "reader exit: $LASTEXITCODE"

4. When the reader shows **HEALTHY**, tell the source operator to press Enter once. Only the publisher stops. After more than 45 seconds the reader prints **ALERT: publisher-stale** and a one-time ID. Type that ID into the reader prompt to acknowledge seeing it. Do not use `--rehearsal` on a real drill.
5. After 65 seconds the source restarts the publisher. Wait for **RECOVERED** and exit 0 at the reader. Then press Enter in the source terminal to finish and check `$LASTEXITCODE` there too. A reader that starts too late, cannot reach the share, or cannot establish all three transitions has not passed. Preserve partial files; use a new UUID for any retry.
6. Return all three files: `source.jsonl` and `watchdog.jsonl` from the run folder, and the reader's local JSONL. Include both exit codes, confirm these were authorized, physically different PCs, and say who saw the alert (an operator role is enough). Match the run IDs, the stopped mirror digest to the alert digest, continuing watchdog ticks during the pause, the displayed and acknowledged alert IDs, and a newer recovered heartbeat. Hostnames alone cannot attest physical separation.

The drill uses the existing archive-watch sample validation and liveness classifier. The shared-folder reader checks freshness against its own UTC clock; it does not exercise Azure HTTP transport or replace the Azure reader's HTTP Date check.
