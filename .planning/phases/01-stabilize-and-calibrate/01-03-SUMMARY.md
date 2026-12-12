---
phase: 01-stabilize-and-calibrate
plan: 03
subsystem: server-auth
tags: [security, operator-session, csrf, http, STAB-08]
requires: []
provides:
  - "src/operator-session.ts: createOperatorSession, OPERATOR_HEADER ('x-algory-operator'), OPERATOR_FRAGMENT_KEY ('operator')"
  - "Default-deny 401 on every non-ingest POST without a valid X-Algory-Operator header"
  - "Startup banner line via bannerLine(port, isTTY)"
affects:
  - "01-04 (browser must read #operator= and send X-Algory-Operator on every POST; until then the dashboard UI cannot POST)"
  - "01-05 (launcher supplies ALGORY_OPERATOR_TOKEN; server prints 'launcher-supplied token in use')"
  - "01-14 (e2e specs spawn the server and POST without the header; they fail until updated)"
tech-stack:
  added: []
  patterns:
    - "Per-process secret read from env, deleted from env immediately, kept only as a sha256 digest"
    - "Single guard line before routing so routes added later are denied by default"
key-files:
  created:
    - src/operator-session.ts
    - tests/operator-session.test.ts
    - tests/operator-session-http.test.ts
  modified:
    - src/server.ts
    - tests/http.test.ts
    - tests/agent-workbench-actions.test.ts
    - .planning/phases/01-stabilize-and-calibrate/deferred-items.md
decisions:
  - "Supplied tokens longer than 256 chars are refused at startup, because verify() refuses headers over 256 chars and such a token could never authenticate"
  - "A second interactive bannerLine() call returns a tokenless 'already shown' line instead of 'Operator session: null'"
  - "Route-coverage test uses an all-zero UUID for the research job :id routes so the request would match the real route if the guard were missing"
metrics:
  duration: "about 45 min"
  completed: 2026-12-12
  tasks: 2
  files: 7
---

# Phase 01 Plan 03: Operator Session Token, Server Side Summary

Every same-origin POST outside `/api/ingest/*` now needs an `X-Algory-Operator` header that matches a per-process token. The token is either generated with `randomBytes(32)` or supplied in `ALGORY_OPERATOR_TOKEN`. The server deletes the variable from `process.env` before it starts any service and verifies headers by comparing sha256 digests with `timingSafeEqual`.

## What was built

- `src/operator-session.ts` (imports only `node:crypto`, no console output):
  - `createOperatorSession(env = process.env, random = randomBytes)` reads `ALGORY_OPERATOR_TOKEN` and deletes it from `env`, including when validation fails.
  - A supplied token must be 43+ base64url chars, or 64+ chars if it is all hex, contain at least 10 distinct characters, and be at most 256 chars. A weak token makes startup throw an error that names the variable but not its value.
  - `verify()` refuses non-strings, empty strings and strings over 256 chars, then compares digests.
  - A generated token's plaintext exists only until `takeBootstrapUrl()` or `bannerLine()` uses or discards it.
  - `toJSON()` and `toString()` expose only `source`.
- `src/server.ts` changed in four places: one import; `const operatorSession = createOperatorSession()` as the first statement after the imports (before `mkdirSync`, `Store` or any Worker or subprocess); one guard line directly after the `'Same-origin JSON requests required'` 403; and one banner line, `console.log(operatorSession.bannerLine(Number(server.port), process.stdout.isTTY === true))`. The ingest bearer branch is unchanged. The server still does not import the execution coordinator, the bridge or the testnet adapter.
- `tests/operator-session-http.test.ts` spawns a server in a temp cwd and covers:
  - All 47 listed state-changing routes plus one unlisted route return 401 with no header, a wrong token, an empty header, or a truncated token.
  - A bad Origin or a `text/plain` body still gets 403 first, with or without the token.
  - GET `health`, `state` and `operations` work without the header.
  - The correct token reaches `/api/ingestion-token`, and ingest heartbeat works with its own bearer token.
  - After shutdown, the token is absent from every response body, from stdout and stderr, from every file under the temp cwd, and from every value in every table of `data/terminal.sqlite`, including `audit`.
  - A second test starts a server with no supplied token and piped stdout. It checks that stdout says `stdout is not a terminal` and never contains `#operator=`.

## Commits

| Task | Gate | Commit | Description |
|------|------|--------|-------------|
| 1 | RED | 522bddf | Failing unit tests for the session module |
| 1 | GREEN | 29a3b64 | `src/operator-session.ts` |
| 2 | RED | 389dc03 | Failing route-coverage and banner tests; spawn tests pass the token and header |
| 2 | GREEN | 9dc4699 | Server guard, first-statement singleton, banner; http test scratch-root fix |

## Verification

- `bun test` on the plan's four test files: 22 pass, 0 fail.
- `bun run typecheck`: exit 0. `bun run build`: exit 0.
- `bun run check`: exit 2 on this machine. The test step ran 1255 tests: 1147 pass, 88 fail. The failures come from the machine's 8.3 short-name TEMP (`C:\Users\AWPERA~1\...`) tripping the existing path-alias guards in tests that do not resolve their scratch roots. This plan did not cause them. With `TEMP`/`TMP` set to the long path, `bun test ./tests` gives 1234 pass and 1 fail, and that failure is the flaky `tests/lighter-btc-candle-recorder.test.ts`, which passed 27/27 when re-run. Both issues are logged in `deferred-items.md`.
- Acceptance greps: `operatorSession.verify` appears once, on the line after the 403. `process.stdout.isTTY` appears once. `takeBootstrapUrl` appears 0 times in `src/server.ts`. The coordinator, bridge and adapter imports count 0. `git diff --name-only 8c451e3` over the observer-pinned files is empty.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `tests/http.test.ts` could not start the server on this machine**
- **Found during:** Task 2
- **Issue:** The test built its cwd from `tmpdir()`, which is an 8.3 short name here. `DataEngine`'s path guard refused `C:\Users\AWPERA~1\...\data` and the server exited before it became ready. This happened with or without the token.
- **Fix:** Resolve the scratch root with `realpathSync.native(tmpdir())`, as 01-02 did for the depth tests. No expectations changed.
- **Commit:** 9dc4699

**2. [Rule 1 - Bug] `server.port` is `number | undefined` in the Bun types**
- **Found during:** Task 2 (`tsc`)
- **Fix:** Pass `Number(server.port)` to `bannerLine`.
- **Commit:** 9dc4699

**3. [Rule 2 - Correctness] Supplied tokens over 256 chars are rejected at startup**
- **Found during:** Task 1
- **Issue:** `verify()` refuses headers over 256 chars as the plan requires, so a longer supplied token would start the server but could never authenticate.
- **Fix:** Validation rejects such tokens, and the unit test covers it.
- **Commit:** 29a3b64

## Known Stubs

None.

## Known Impact on Later Plans

- Until plan 01-04 ships the browser side, POST requests from the dashboard UI return 401.
- The e2e specs (`e2e/*.pw.ts`) spawn the server without a token or header. They are not part of `bun run check` and are scheduled for plan 01-14.
- `scripts/verify.ts` spawns the server but makes no POSTs, so it is unaffected.

## Threat Flags

None. The plan adds no network surface. It narrows the existing POST surface.

## TDD Gate Compliance

Each task has a `test(...)` RED commit followed by a `feat(...)` GREEN commit. No refactor commits were needed.

## Self-Check: PASSED

- FOUND: src/operator-session.ts, tests/operator-session.test.ts, tests/operator-session-http.test.ts
- FOUND commits: 522bddf, 29a3b64, 389dc03, 9dc4699
