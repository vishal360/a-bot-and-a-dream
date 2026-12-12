---
phase: 01-stabilize-and-calibrate
plan: 05
subsystem: windows-launcher-auth
tags: [security, operator-session, launcher, dpapi, powershell, STAB-08]
requires:
  - "01-03: server-side X-Algory-Operator check and ALGORY_OPERATOR_TOKEN"
  - "01-04: browser captureOperatorToken() from the #operator= fragment and operatorHeaders() on every src/web POST"
provides:
  - "scripts/operator-token.ps1: New-OperatorToken, Save-OperatorToken, Read-OperatorToken, Remove-OperatorToken"
  - "Dashboard.cmd / dashboard-control.ps1 and the ABAD button (start-terminal.ps1) hand the server a launcher-minted token and open $Url/#operator=$token"
  - "enable-shadow.ps1 and set-telegram.ps1 send X-Algory-Operator or fail with a clear message"
  - "docs/OPERATOR_SESSION.md and the token section of docs/WINDOWS_LAUNCHER.md"
  - "The A3 record that plan 01-15 reads (A3 failed on the operator's desktop)"
affects:
  - "01-15 (triggered: implements the ?bootstrap= fallback and repeats the desktop check)"
  - "01-08 (depends on 01-15)"
tech-stack:
  added: []
  patterns:
    - "Launcher sets $env:ALGORY_OPERATOR_TOKEN around Start-Process and restores it in finally, the same way as PORT"
    - "Token at rest: DPAPI CurrentUser via ConvertFrom-SecureString (no -Key), file ACL locked to the current user before content is written"
    - "Token reuse is bound to processId + process start ticks + a listener on the port owned by that PID"
key-files:
  created:
    - scripts/operator-token.ps1
    - docs/OPERATOR_SESSION.md
  modified:
    - scripts/dashboard-control.ps1
    - scripts/start-terminal.ps1
    - scripts/enable-shadow.ps1
    - scripts/set-telegram.ps1
    - tests/dashboard-launcher.test.ts
    - docs/WINDOWS_LAUNCHER.md
decisions:
  - "Desktop check: Brave opened through Start-Process (ShellExecute) dropped the #operator= fragment, so the launcher session was unauthorized (A3 failed); plan 01-15 is triggered"
  - "Read-OperatorToken returns a token only when the listener on the port is owned by the recorded PID, not merely when some process listens there"
  - "set-telegram.ps1 reads the launcher token file before falling back to the ALGORY_OPERATOR_TOKEN env var"
  - "STAB-08 stays open until plan 01-15's fallback passes a repeat desktop check"
metrics:
  duration: "about 40 min of execution, plus the operator desktop check"
  completed: "2026-12-13"
  tasks: 3
  files: 8
---

# Phase 01 Plan 05: Launcher Operator Token Handoff Summary

The Windows launchers now mint a 32-byte CSPRNG token, pass it to the server through `ALGORY_OPERATOR_TOKEN`, keep it on disk only as a DPAPI CurrentUser blob in a current-user-only file bound to the server process, and open `$Url/#operator=$token`. On the operator's real desktop the server accepted the launcher token, but the default browser (Brave) dropped the fragment, so the page loaded unauthorized. Plan 01-15 adds the `?bootstrap=` fallback for that case.

A3: failed

## Tasks

| Task | Name | Commit | Files |
| ---- | ---- | ------ | ----- |
| 1 | DPAPI token helper, launcher and helper-script handoff, launcher test | 7d8349d | scripts/operator-token.ps1, scripts/dashboard-control.ps1, scripts/start-terminal.ps1, scripts/enable-shadow.ps1, scripts/set-telegram.ps1, tests/dashboard-launcher.test.ts |
| 2 | Operator session and launcher docs | d03e75c | docs/OPERATOR_SESSION.md, docs/WINDOWS_LAUNCHER.md |
| 3 | Operator desktop check (checkpoint:human-verify) | none (verification only) | none |

## Task 3: Operator Desktop Check

The operator ran the real `Dashboard.cmd` from the main repo folder on 2026-12-13 and chose Start Dashboard.

- Step 1 passed. The server started; `data/dashboard-launcher/stdout.log` shows "Operator session: launcher-supplied token in use", and `data/dashboard-launcher/operator-token-3001.json` was written.
- Step 2 failed. The default browser is Brave (HKCU http UserChoice ProgId `BraveHTML`), opened by `Start-Process "$Url/#operator=$token"`. The page loaded without a session. Pressing a control showed "Operator session token required. Open the dashboard from the launcher to get an operator session." The `#operator=` fragment did not reach the page when Brave was launched through Windows ShellExecute.
- Format rejection is ruled out. The orchestrator confirmed that the launcher's base64url output matches the browser validator `^[A-Za-z0-9_-]{43,512}$` in `src/web/operator-session.ts`.
- Step 3 could not pass, because the session was unauthorized. Steps 4 to 6 (Open Dashboard, the Notepad check of stdout.log and the token file, Stop) were not run. The A3 failure blocks the phase, so the operator moved to plan 01-15, which adds the `?bootstrap=` fallback and then repeats this desktop check.

Earlier attempts failed for two reasons that were not code defects. Bun was not installed at `%USERPROFILE%\.bun\bin\bun.exe`, and the wrong copy of `Dashboard.cmd` was launched. The orchestrator then copied the pinned Bun 1.4.4 binary to that path.

## Verification

- `bun test ./tests/dashboard-launcher.test.ts` (Bun 1.4.4, Windows): 1 pass, 0 fail, 37 expect() calls, 67 s. It covers no plaintext token in the file, the current-user-only ACL, the decrypted token accepted by the fixture server, warm-start reuse and removal on Stop. Re-run on 2026-12-13 by this continuation agent.
- Desktop check: the server-side handoff works; browser delivery through the fragment fails with Brave (see Task 3).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Stale hardcoded project path in start-terminal.ps1**
- **Found during:** Task 1
- **Issue:** `scripts/start-terminal.ps1` (the ABAD button) used a hardcoded project path that no longer matched the repo location, so it would start the server from the wrong folder.
- **Fix:** The repo root is derived from `$PSScriptRoot`.
- **Files modified:** scripts/start-terminal.ps1
- **Commit:** 7d8349d

**2. [Rule 2 - Missing functionality] set-telegram.ps1 reads the token file before the env var**
- **Found during:** Task 1
- **Issue:** The helper needs the token of the running launcher-owned server. The env var is normally absent in an operator shell, because the launcher restores it in finally.
- **Fix:** `set-telegram.ps1` calls `Read-OperatorToken` first and falls back to `$env:ALGORY_OPERATOR_TOKEN`, then fails with a clear message.
- **Files modified:** scripts/set-telegram.ps1
- **Commit:** 7d8349d

**3. [Rule 2 - Security] Stronger listener-PID check in Read-OperatorToken**
- **Found during:** Task 1 (threat T-01-49)
- **Issue:** Checking only that something listens on the port would let the launcher hand the token to a different server that took the port.
- **Fix:** `Read-OperatorToken` returns the token only when the recorded PID is alive, its start ticks match, and a listener on the port is owned by that PID.
- **Files modified:** scripts/operator-token.ps1
- **Commit:** 7d8349d

## Notes

- The helper scripts and the ABAD button use port 3000. `Dashboard.cmd` uses port 3001, so its token file is `operator-token-3001.json`. The plan's step 5 and 6 text names `operator-token-3000.json`.
- `stop-terminal.ps1` does not delete `operator-token-3000.json`. This is harmless: `Read-OperatorToken` refuses a stale file because the PID and start ticks no longer match, and the next start overwrites it.
- The token is briefly visible on the browser process command line, because `Start-Process` passes the fragment URL as an argument. A same-user process can read it during that window. The same-user limit is documented in `docs/OPERATOR_SESSION.md`.
- The launcher needs `%USERPROFILE%\.bun\bin\bun.exe` or `bun.exe` on PATH. `docs/WINDOWS_LAUNCHER.md` does not state this yet; it is logged in deferred-items.md.

## Known Stubs

- `docs/OPERATOR_SESSION.md` has a "Bootstrap fallback" placeholder section. Plan 01-15 fills it.

## Self-Check: PASSED

- FOUND: scripts/operator-token.ps1, docs/OPERATOR_SESSION.md, scripts/dashboard-control.ps1, scripts/start-terminal.ps1, scripts/enable-shadow.ps1, scripts/set-telegram.ps1, tests/dashboard-launcher.test.ts, docs/WINDOWS_LAUNCHER.md
- FOUND: commits 7d8349d, d03e75c
