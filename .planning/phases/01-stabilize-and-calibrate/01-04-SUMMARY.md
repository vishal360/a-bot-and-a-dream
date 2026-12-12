---
phase: 01-stabilize-and-calibrate
plan: 04
subsystem: web-auth
tags: [security, operator-session, browser, STAB-08]
requires:
  - "01-03: server-side X-Algory-Operator check and #operator= launcher URL"
provides:
  - "src/web/operator-session.ts: captureOperatorToken(win?) and operatorHeaders(storage?)"
  - "X-Algory-Operator header on all 13 browser POST call sites"
  - "Static guard test over src/web that fails when a POST (fetch( or api<...>( wrapper) lacks operatorHeaders()"
affects:
  - "01-14 (e2e specs must open /#operator=<token> and can assert page.url() has no #operator=)"
  - "01-15 (STAB-08 closes there; not marked complete here)"
tech-stack:
  added: []
  patterns:
    - "Token kept in sessionStorage key 'algory.operator' only; fragment stripped with history.replaceState"
    - "Header spread into the existing headers object: { 'Content-Type': 'application/json', ...operatorHeaders() }"
key-files:
  created:
    - src/web/operator-session.ts
    - tests/web-operator-session.test.ts
  modified:
    - src/web/main.tsx
    - src/web/AgentWorkbenchPanel.tsx
    - src/web/AgentsConsole.tsx
    - src/web/FleetConsole.tsx
    - src/web/LighterConnection.tsx
    - src/web/OperationsConsole.tsx
    - src/web/PaperAccount.tsx
    - src/web/PortfolioAllocation.tsx
    - src/web/ResearchLab.tsx
    - src/web/StatsArchive.tsx
decisions:
  - "Browser stores the operator token only if it matches base64url /^[A-Za-z0-9_-]{43,512}$/; any #operator= fragment is stripped even when the value is rejected"
  - "Static POST guard resolves the innermost enclosing call of each method: 'POST' and accepts only fetch or api callees, so a new wrapper fails the test until reviewed"
metrics:
  duration: "8 min"
  completed: "2026-12-12"
  tasks: 2
  files: 12
---

# Phase 01 Plan 04: Browser Operator Session Summary

The dashboard reads `#operator=<token>` into sessionStorage before first render, strips the fragment from the address bar, and sends `X-Algory-Operator` on every POST, with a static test that fails if any future POST omits it.

## What was built

- `src/web/operator-session.ts`. `captureOperatorToken()` parses `location.hash` with `URLSearchParams`, calls `history.replaceState(null, '', pathname + search)` whenever an `operator` key is present, and stores the value under sessionStorage `algory.operator` when it is base64url of 43 to 512 characters. `operatorHeaders()` returns `{ 'X-Algory-Operator': token }` or `{}`. The fragment, storage and header literals are duplicated from `src/operator-session.ts` so server code stays out of the browser bundle. The module does not use localStorage or cookies.
- `src/web/main.tsx` calls `captureOperatorToken()` at module top level before `createRoot(...).render`, and its command POST sends the header.
- The 12 other POST call sites now spread `...operatorHeaders()` next to `'Content-Type'`. This includes the OperationsConsole `api(path, body?)` helper and the three ResearchLab `api<Job>(` wrapper calls. Every panel already shows the server's `error` text on a non-OK response, so the 401 message "Operator session token required..." reaches the operator without UI changes.
- `tests/web-operator-session.test.ts` (6 tests). Unit tests use fake window and storage objects with tokens from `randomBytes`. They cover capture and strip, no fragment, malformed fragments (CRLF injection, too short, encoded space), and the header with and without a stored token. The static guard scans `src/web/**/*.ts(x)` (excluding `vendor`), finds every `method: 'POST'`, resolves its innermost enclosing call, and asserts the callee is `fetch` or `api` and the call contains `operatorHeaders()`. It also checks that at least 13 sites and at least 3 ResearchLab `api` calls are seen, so a broken scanner cannot pass trivially. RED was confirmed: the guard listed all 12 unedited sites before the edit.

## Verification

- `bun test ./tests/web-operator-session.test.ts ./tests/btc-hourly-breakout.test.ts`: 13 pass, 0 fail.
- `bun run typecheck`: exit 0. `bun run build`: exit 0.
- `bun test ./tests` (TEMP/TMP set to a long path): 1260 pass, 0 fail, exit 0.
- `grep -c "captureOperatorToken()" src/web/main.tsx` = 1. `grep -o "operatorHeaders()" src/web/*.tsx | wc -l` = 13. No localStorage or document.cookie in `src/web/operator-session.ts`.
- e2e was not run or edited (plan 01-14 owns it).

## Commits

| Task | Gate | Commit | Message |
|------|------|--------|---------|
| 1 | RED | befaba6 | test(01-04): add failing tests for browser operator session capture |
| 1 | GREEN | 545bd02 | feat(01-04): capture operator token from URL fragment into sessionStorage |
| 2 | RED | 3dfd1bc | test(01-04): add failing static guard for operator header on src/web POSTs |
| 2 | GREEN | 038488b | feat(01-04): send X-Algory-Operator header on every browser POST |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing validation] Token format check before storing**
- **Found during:** Task 1
- **Issue:** The plan stored any fragment value. A value with CR/LF or other non-header characters would make `fetch` throw a TypeError on every POST, which hides the server's explanatory 401 message.
- **Fix:** The value is stored only if it matches `/^[A-Za-z0-9_-]{43,512}$/` (the server mints base64url tokens of 43+ characters). The fragment is still stripped when the value is rejected, so a bad token never stays in the address bar. A unit test covers this.
- **Files modified:** src/web/operator-session.ts, tests/web-operator-session.test.ts
- **Commit:** 545bd02

**2. [Rule 2 - Guard strength] Unknown POST wrappers fail the guard**
- **Found during:** Task 2
- **Issue:** A guard that only matched `fetch(` and `api<...>(` would silently skip a POST sent through a new wrapper.
- **Fix:** The guard resolves the enclosing call of every `method: 'POST'` and fails if the callee is anything other than `fetch` or `api`.
- **Files modified:** tests/web-operator-session.test.ts
- **Commit:** 3dfd1bc

## TDD Gate Compliance

Both tasks have a `test(...)` commit followed by a `feat(...)` commit. No refactor commits were needed.

## Known Stubs

None.

## Notes

- A POST that sets its method through a variable (for example `method: m`) would not be seen by the static guard. No such call exists in `src/web` today, and the server's default-deny 401 still refuses it.
- STAB-08 stays open until plan 01-15.

## Self-Check: PASSED

All created files and the four task commits exist.
