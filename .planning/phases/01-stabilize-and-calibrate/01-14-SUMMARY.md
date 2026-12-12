---
phase: 01-stabilize-and-calibrate
plan: 14
subsystem: e2e-auth
tags: [security, operator-session, e2e, playwright, STAB-08]
requires:
  - "01-03: server-side X-Algory-Operator check and ALGORY_OPERATOR_TOKEN"
  - "01-04: browser captureOperatorToken() and operatorHeaders() on every src/web POST"
provides:
  - "e2e/operator.ts: operatorToken, operatorEnv(env), operatorUrl(base, path), operatorHeader"
  - "All nine server-spawning e2e specs run with a per-run operator token and open the #operator= URL"
  - "Browser-level assertions: fragment stripped from page.url(); same-origin POST /api/halt without the header returns 401"
affects:
  - "01-15 (STAB-08 closes there; not marked complete here)"
tech-stack:
  added: []
  patterns:
    - "Spawn env wrapped as operatorEnv({ ...process.env, PORT: ... }); navigation via page.goto(operatorUrl(base, '/'))"
    - "Direct page.request.post calls spread ...operatorHeader before Origin, because they do not see the page's sessionStorage"
key-files:
  created:
    - e2e/operator.ts
  modified:
    - e2e/research.pw.ts
    - e2e/fleet-btc-deployment.pw.ts
    - e2e/fleet-decisions.pw.ts
    - e2e/paper-orders.pw.ts
    - e2e/paper-recovery.pw.ts
    - e2e/paper.pw.ts
    - e2e/workbench-actions.pw.ts
    - e2e/workbench-btc-evidence.pw.ts
    - e2e/workspace-shell.pw.ts
decisions:
  - "e2e token is randomBytes(32) base64url minted once per Playwright worker; restarted servers in the same spec reuse it, so sessionStorage survives page.reload()"
  - "Foreign-Origin 403 requests also carry operatorHeader, so they keep testing the Origin gate rather than the token gate"
metrics:
  duration: "13 min"
  completed: "2026-12-12"
  tasks: 2
  files: 10
---

# Phase 01 Plan 14: E2E Operator Token Flow Summary

The Playwright suite now drives the real STAB-08 flow: each spawned server gets a runtime-generated `ALGORY_OPERATOR_TOKEN`, the browser opens `/#operator=<token>`, and direct API POSTs send `X-Algory-Operator`. The research spec proves the fragment is stripped and a tokenless same-origin POST to `/api/halt` returns 401.

## Tasks

| Task | Name | Commit | Files |
| ---- | ---- | ------ | ----- |
| 1 | e2e operator helper and research spec, smoke-checked | 2e9e6fc | e2e/operator.ts, e2e/research.pw.ts |
| 2 | Remaining spawning specs use the token flow; full suite green | 33b1a58 | eight e2e/*.pw.ts specs |

## Verification

- Smoke: `bun test ./tests/web-operator-session.test.ts` (6 pass), `bun run build`, research spec on desktop-edge: 1 passed.
- `bun run test:e2e`: 22 passed (11 per project, desktop-edge and mobile-edge), 2.3 min, exit 0.
- `bun run check`: typecheck clean, 1260 pass / 0 fail across 158 files, build ok, exit 0.
- `grep -L operatorEnv` over the nine spawning specs prints nothing. The literal-token grep on e2e/operator.ts is 0. `Same-origin` count in research.pw.ts is 0, the same as at 8c451e3; the foreign-Origin 403 assertions are kept.
- Token leak check after the passing run: the decoded HTML report and test-results contain no `operator=` followed by a 43-character value and no `X-Algory` header; the run log has no `operator=`. The server prints only "launcher-supplied token in use" for a supplied token.
- `e2e/btc-replay-crosshair.pw.ts` serves a static fixture page and does not POST, so it was not changed.

## Deviations from Plan

None. The plan was executed as written.

## Known Limitations

- `playwright.config.ts` keeps `trace: 'retain-on-failure'`. A failing test's trace would record the goto URL and request headers, so it would contain that run's token. The token is random per run and stops working when the spawned server exits. Config was left unchanged because it is outside this plan's files.

## Self-Check: PASSED

- FOUND: e2e/operator.ts and all nine modified specs
- FOUND: commits 2e9e6fc, 33b1a58
