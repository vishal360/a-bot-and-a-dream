# Item 74: separate-host synthetic collector-loss delivery

On December 9, 2026, the Windows observer received the synthetic collector-loss alert from `algory-btc-observer` through Azure Portal Run Command. The existing [archive reader](../scripts/azure/btc_archive_monitor.py) classified the sample as **`recorder-stale`** at browser read time and again at verification, 1.979 seconds later.

| Interval | Measured time |
| --- | ---: |
| Last collector heartbeat to stale watchdog check (VM clock) | 45.071 s |
| Stale publication to Windows browser read | 12.505 s |
| Confirmed collector stop to Windows browser read | 57.504 s |

The cross-host intervals use the VM and Windows UTC clocks. The endpoint is when the Windows browser read the completed result at 21:45:08.542 UTC, not when Azure first made it available. The healthy baseline and stale sample arrived together in the result.

Only the fixture collector was terminated during the outage (Linux exit `-15`). The watchdog tick and publication sequence both advanced from 1 to 46. The reader matched the stale sample to the stopped collector's last heartbeat, accepted count and status digest. The VM then waited for all three fixture workers to exit, removed their temporary directory, and checked its absence before emitting the receipt. No production recorder or ingress setting was changed. This was automated readback through Run Command; no human acknowledgement was recorded and unattended paging was not tested.

**Evidence:** [Windows receipt](../data/watchdog-collector-delivery-61350233-1568-4fc7-815d-2da97750481b/windows-receipt.json) ? [portal result with both VM samples](../data/watchdog-collector-delivery-61350233-1568-4fc7-815d-2da97750481b/portal-result.json) ? [Windows verifier](../data/watchdog-collector-delivery-61350233-1568-4fc7-815d-2da97750481b/windows-reader.py).

**Transport check:** The [Python fixture](../data/watchdog-collector-delivery-61350233-1568-4fc7-815d-2da97750481b/payload.py) compiled locally and passed a [Windows rehearsal](../data/watchdog-collector-delivery-61350233-1568-4fc7-815d-2da97750481b/local-preflight.log) with its own run ID. The [single-line VM command](../data/watchdog-collector-delivery-61350233-1568-4fc7-815d-2da97750481b/run-command.sh) carried the same bytes as compressed base64 and verified their SHA-256 before compiling them. The portal editor line matched the prepared command before submission.

## Earlier failed attempt

**Blocked before fixture startup.** The Windows observer read the completed Azure Portal Run Command output for `algory-btc-observer` at 21:40:21 UTC on December 9, 2026. [Portal result](../data/watchdog-collector-delivery-c15536db-b75b-406a-9799-59d0334b2734/portal-result.json).

Stdout was empty. Python reported a `TabError` at line 11, before it could execute the fixture. The portal editor retained the earlier multiline script: its closing heredoc marker and the encoded retry were joined as `PYprintf` on one line. The retry therefore never ran as a separate shell command. The portal's “Script execution complete” status describes the command invocation; it is not an alert receipt.

No synthetic collector, watchdog, publisher or temporary fixture directory was created by this invocation, so no fixture cleanup command was needed. There was no separate VM inventory or production change. Windows received the execution error only; there was no alert to classify, no delivery lag to measure, and no human acknowledgement or paging test. No further command was submitted.
