---
phase: 01-stabilize-and-calibrate
plan: 15
subsystem: operator-session-bootstrap
tags: [security, operator-session, launcher, bootstrap, powershell, STAB-08]
requires:
  - "01-03: server-side X-Algory-Operator check and OperatorSession"
  - "01-04: browser sessionStorage token and operatorHeaders() on every src/web POST"
  - "01-05: launcher-minted DPAPI token and the recorded A3 line (A3: failed)"
  - "01-14: e2e operator token per Playwright worker"
provides:
  - "OperatorSession.mintBootstrapCode / redeemBootstrapCode: single-use, 60 s, digest-only codes; at most 8 redeemed browser-token digests"
  - "POST /api/operator/bootstrap-code (operator token required) and POST /api/operator/bootstrap (code exchange, after the Origin/JSON 403 check)"
  - "Browser redeemBootstrapCode(): strips ?bootstrap= with replaceState before the exchange, stores the returned browser token"
  - "Get-BootstrapUrl in scripts/operator-token.ps1; Start, warm Start, Open Dashboard and the ABAD button open only ?bootstrap=<code> URLs"
  - "e2e/operator-bootstrap.pw.ts and the Bootstrap fallback section of docs/OPERATOR_SESSION.md"
affects:
  - "01-08 (depended on 01-15; STAB-08 is now closed)"
tech-stack:
  added: []
  patterns:
    - "One-time capability in a URL query, exchanged for a separate browser token; the operator token travels only in the X-Algory-Operator header"
    - "Page strips the capability from the address bar before sending any request"
    - "Playwright specs that handle secrets turn trace, screenshot and video off per file"
key-files:
  created:
    - e2e/operator-bootstrap.pw.ts
  modified:
    - src/operator-session.ts
    - src/server.ts
    - src/web/operator-session.ts
    - src/web/main.tsx
    - scripts/operator-token.ps1
    - scripts/dashboard-control.ps1
    - scripts/start-terminal.ps1
    - tests/operator-session.test.ts
    - tests/operator-session-http.test.ts
    - tests/web-operator-session.test.ts
    - tests/dashboard-launcher.test.ts
    - docs/OPERATOR_SESSION.md
    - docs/WINDOWS_LAUNCHER.md
decisions:
  - "Bootstrap fallback triggered by the recorded A3: failed line in 01-05-SUMMARY.md; launchers never open #operator= URLs"
  - "A bootstrap code never verifies as an operator token; it can only be exchanged once, within 60 s, for a browser token"
  - "If the launcher cannot get a well-formed code it opens the plain URL read-only with a message, never a token URL"
  - "Operator desktop check passed on 2026-12-13 (Brave via ShellExecute, port 3001); STAB-08 closed"
metrics:
  duration: "about 23 min of execution (00:49 to 01:12 IST), plus the operator desktop check"
  completed: "2026-12-13"
  tasks: 3
  files: 14
---

# Phase 01 Plan 15: One-Time Bootstrap Fallback Summary

Triggered (A3: failed). Because Brave launched through Start-Process dropped the `#operator=` fragment, the launchers now mint a single-use, 60-second code with the operator token (sent as a header only) and open `http://127.0.0.1:<port>/?bootstrap=<code>`. The page strips the code from the address bar, exchanges it once for its own browser token, and becomes an authorized operator session with no manual token copying. The operator token never appears in a URL.

## Trigger Decision

`grep -c "^A3: failed" .planning/phases/01-stabilize-and-calibrate/01-05-SUMMARY.md` returned 1, so Tasks 1, 2 and 3 ran.

## Tasks

| Task | Name | Commit | Files |
| ---- | ---- | ------ | ----- |
| 1 (RED) | Failing tests for one-time bootstrap codes | 8b4016d | tests/operator-session.test.ts, tests/operator-session-http.test.ts |
| 1 (GREEN) | Bootstrap codes in the session and server | 9f454f0 | src/operator-session.ts, src/server.ts |
| 2 (RED) | Failing tests for browser redemption and launcher URLs | 6565856 | tests/web-operator-session.test.ts, tests/dashboard-launcher.test.ts, e2e/research.pw.ts |
| 2 (GREEN) | Launchers open ?bootstrap=, page exchanges it, docs | b3f907f | src/web/operator-session.ts, src/web/main.tsx, scripts/operator-token.ps1, scripts/dashboard-control.ps1, scripts/start-terminal.ps1, e2e/operator-bootstrap.pw.ts, e2e/research.pw.ts, docs/OPERATOR_SESSION.md, docs/WINDOWS_LAUNCHER.md |
| 3 | Operator desktop check | none (verification only; checkpoint recorded in 5e761f8) | - |

## Task 3: Operator Desktop Check

The operator ran the real `Dashboard.cmd` from the main repo folder on port 3001, with Brave opened through Windows ShellExecute. Result: approved ("All passed").

1. Stopped the old dashboard.
2. Started the new one.
3. The address bar showed `http://127.0.0.1:3001/` with no `?bootstrap=` and no `#operator=`.
4. EMERGENCY HALT latched with no token error, and reset worked.
5. Open Dashboard behaved the same way.
6. Reloading a spent `?bootstrap=` history entry loaded the page read-only, and the halt was refused.

## Verification

- `bun run check`: 1273 pass, 1 fail. The failure is the known flake `tests/lighter-btc-candle-recorder.test.ts`, unrelated to this plan.
- Full e2e suite: 24/24 passed, including `e2e/operator-bootstrap.pw.ts` (code minted with the operator header, stripped from the URL, authorizes the halt control, replay refused).
- Operator desktop check: passed (above).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Security] Bootstrap e2e moved to its own spec with artifacts off**
- **Found during:** Task 2
- **Issue:** The plan put the bootstrap e2e in `e2e/research.pw.ts`, where the suite's trace and screenshot settings could write the code and tokens into Playwright artifacts.
- **Fix:** Moved the test to `e2e/operator-bootstrap.pw.ts` with `test.use({ trace: 'off', screenshot: 'off', video: 'off' })`; removed it from `e2e/research.pw.ts`.
- **Files modified:** e2e/operator-bootstrap.pw.ts, e2e/research.pw.ts
- **Commit:** b3f907f

**2. [Rule 2 - Security] Bounded redemption body**
- **Found during:** Task 1
- **Issue:** The unauthenticated exchange route reads a request body before any token exists.
- **Fix:** The route reads the body with `readBoundedJson` and a 4 KiB cap; a malformed or oversized body counts as no code.
- **Files modified:** src/server.ts
- **Commit:** 9f454f0

**3. [Rule 3 - Blocking] POST scanner exempts exactly the redemption call**
- **Found during:** Task 2
- **Issue:** The static guard in `tests/web-operator-session.test.ts` requires every `src/web` POST to send `operatorHeaders()`. The redemption call runs before a token exists, so it cannot.
- **Fix:** The scanner exempts only the single call that posts to `'/api/operator/bootstrap'`; every other POST is still checked.
- **Files modified:** tests/web-operator-session.test.ts
- **Commit:** 6565856

**4. [Rule 2 - Security] Fail-closed launcher fallback**
- **Found during:** Task 2
- **Issue:** The plan did not say what the launcher opens when it cannot get a code.
- **Fix:** `Get-BootstrapUrl` returns `$null` unless the server issues a well-formed 43-character code. The launcher then opens the plain URL read-only with a message telling the operator to restart from the launcher. It never falls back to `#operator=`. An expired code is dropped: the server refuses it, the page has already stripped it, and the session stays read-only.
- **Files modified:** scripts/operator-token.ps1, scripts/dashboard-control.ps1, scripts/start-terminal.ps1
- **Commit:** b3f907f

**5. [Rule 1 - Bug] WINDOWS_LAUNCHER.md described the old fragment URL**
- **Found during:** Task 2
- **Issue:** The Start (cold) entry in `docs/WINDOWS_LAUNCHER.md` still said the launcher opens `#operator=<token>`.
- **Fix:** Updated the entry to describe the one-time `?bootstrap=` URL.
- **Files modified:** docs/WINDOWS_LAUNCHER.md
- **Commit:** b3f907f

## Threat Model Coverage

- T-01-50: codes are single-use, expire after 60 s and are stored as digests; the page strips the code before the exchange; e2e and the desktop check (step 6) prove a replay is refused.
- T-01-51: the exchange route sits after the Origin/JSON 403 check; minting needs the operator token; codes are 256-bit; wrong codes get 401.
- T-01-52: `verify()` never accepts a code digest (unit test).
- T-01-53: at most 8 redeemed browser-token digests; the oldest is dropped.
- T-01-54: launchers open only `?bootstrap=` URLs; no `#operator=` opens remain.

## Known Stubs

None.

## Self-Check: PASSED

- Files found: e2e/operator-bootstrap.pw.ts, src/operator-session.ts, src/web/operator-session.ts, scripts/operator-token.ps1, docs/OPERATOR_SESSION.md, this SUMMARY.
- Commits found: 8b4016d, 9f454f0, 6565856, b3f907f, 5e761f8.
- No `Start-Process` of a `#operator=` URL remains in scripts/*.ps1; docs/OPERATOR_SESSION.md records "A3: failed".
