# Cloud acceptance dashboard

Open **ALGORY BTC Acceptance** from the Windows Desktop, or double-click
`START-CLOUD-ACCEPTANCE.cmd` in the checkout. Python starts a local server at
`http://127.0.0.1:38745/` and opens the dashboard. Reopening the shortcut reuses
the existing server. After a PC restart, the shortcut starts it again.

## What it shows

- Observed duration, completion percentage, remaining time, start and expected
  finish, and the pinned acceptance run UUID.
- Observer heartbeat age, feed health, disconnects, stale events, sequence gaps,
  and recording failures.
- A stopped or stalled observer warning. Three minutes without a fresh observer
  heartbeat or cloud publication raises a stalled warning. Cloud connectivity
  errors show a warning and retain the last fetched snapshot.
- The final report's healthy fraction, sampling gap and clock drift. Acceptance
  passes only after the existing independent inspector verifies sustained
  acceptance. A completed timer or an exited service cannot establish a pass.
- Optional sound alerts for failure, stopped, stale or unavailable status, and
  successful completion. Click **Enable sound alerts** when opening the page.
  Browsers require a user interaction before playing audio. Alerts work while
  the dashboard is open. Reopening it retrieves the latest published status.

The screen polls every 15 seconds. Azure's publisher reads the run heartbeat
and publishes a snapshot every minute. Elapsed observation time comes from the
observer, so it advances in recorded increments. Heartbeat age uses the Azure
response clock and a monotonic local timer, avoiding dependence on the PC's UTC
clock. The observed healthy fraction becomes available with the final report.

## Current deployment

The December 1 run is `3a681b9a-ef3b-4c9f-b1cd-3525d9f0cb54` on
`algory-btc-observer`, resource group `algory-btc-observer_group`, in India South
Central. Its read-only status publisher has its own systemd oneshot service and
timer, `algory-status-publisher.service` and `algory-status-publisher.timer`.
Its source and configuration live under `/opt/algory-monitor`. The publisher
reads the evidence and runs the existing inspector after completion. The
acceptance observer's hashed source files and run directory remain separate.
After successfully uploading a final passed or failed state, the publisher
disables its timer and leaves the final cloud snapshot available.

Snapshots live in the private `acceptance` container of storage account
`algorybtcstatus360`. Public anonymous blob access is disabled. The VM gets
create/write access to the single `status.json` blob for two days. The desktop
gets read access to that blob for 30 days. These capabilities cannot list or
delete evidence. Both use HTTPS. The publisher's write capability is stored
with mode 0600 on the VM. It is not included in dashboard responses.

The local read capability is stored in the ignored file
`data/cloud-acceptance/dashboard.json`. The browser receives snapshots through
the local server and does not receive this capability. Keep the connection
file private and supply it separately for an account handoff on another PC.
Repository publishing excludes it. Renew the read capability after expiration
and pin a new run UUID when starting another observation.

The Azure Cloud Shell deployment artifacts for this installation include
`algory-status-publisher.py`, `algory-status-install.sh`, and
`algory-dashboard-config.json`. The installer contains the write capability and
the connection file contains the read capability. Keep both private.
The storage account and blob remain after VM deallocation so the dashboard can
display a final snapshot. Retain and independently inspect the complete run
directory before deallocating the VM. The status blob is a monitoring view of
the evidence and contains no market captures.

## Checks and recovery

Run the focused tests from the checkout using:

```powershell
python -B scripts/azure/test_acceptance_dashboard.py
```

Tests cover stale and future heartbeats, stopped observers, independent final
verification, upload retries, capability redaction, URL restrictions, run
identity and the actual localhost HTTP interface. Browser fixture checks cover
the failed and passed final displays and stale-heartbeat warning. The real screen
was checked against live Azure data, including an advancing heartbeat. Twelve
focused regression tests passed on Windows, including Windows port exclusivity.
The normal entry point was reopened and verified to reuse exactly one local
dashboard server.

Local server output is retained in `data/cloud-acceptance/server.log` and
`server-error.log` for the initial deployment. The launcher uses the installed
`python` command. Port 38745 is bound only to loopback. If another application
occupies it, the launcher refuses to identify that process as this dashboard.

From an authenticated Azure Cloud Shell, inspect the publisher with:

```bash
az vm run-command invoke -g algory-btc-observer_group -n algory-btc-observer \
  --command-id RunShellScript \
  --scripts 'systemctl show algory-status-publisher.timer --property=ActiveState; journalctl -u algory-status-publisher.service -n 8 --no-pager' \
  --query 'value[].message' -o tsv
```

Diagnose upload failure or token expiration from the publisher's generic error
without printing its signed URL. Stopping the local dashboard has no effect on
either cloud service.
