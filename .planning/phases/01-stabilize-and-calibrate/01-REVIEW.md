---
phase: 01-stabilize-and-calibrate
reviewed: 2026-12-13T02:09:49Z
depth: deep
files_reviewed: 52
files_reviewed_list:
  - src/operator-session.ts
  - src/server.ts
  - src/web/operator-session.ts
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
  - src/lighter-btc-candle-recorder.ts
  - scripts/operator-token.ps1
  - scripts/dashboard-control.ps1
  - scripts/start-terminal.ps1
  - scripts/enable-shadow.ps1
  - scripts/set-telegram.ps1
  - scripts/stage-a-null-dgp.ts
  - scripts/stage-a-null-calibration.ts
  - scripts/stage-a-null-diagnosis.ts
  - .github/workflows/ci.yml
  - .github/workflows/null-calibration.yml
  - .gitleaks.toml
  - .gitleaksignore
  - .gitattributes
  - Dockerfile
  - research/test_protocol_pins.py
  - research/protocol_pin_ledger.json
  - research/pyproject.toml
  - research/stage_a_null_calibration_plan.json
  - research/stage_a_null_calibration_decision.json
  - research/test_collect_lighter_free_depth.py
  - research/test_combine_lighter_depth_archives.py
  - research/item66_shadow_uncertainty.py
  - research/item66_shadow_priced_uncertainty.py
  - research/item43_campaign_null_plan.json
  - research/item43_selection_null_plan.json
  - tests/operator-session.test.ts
  - tests/operator-session-http.test.ts
  - tests/web-operator-session.test.ts
  - tests/http.test.ts
  - tests/agent-workbench-actions.test.ts
  - tests/dashboard-launcher.test.ts
  - tests/stage-a-null-dgp.test.ts
  - tests/stage-a-null-diagnosis.test.ts
  - e2e/operator.ts
  - e2e/operator-bootstrap.pw.ts
  - e2e/paper.pw.ts
  - e2e/research.pw.ts
  - playwright.config.ts
findings:
  critical: 0
  warning: 6
  info: 10
  total: 16
status: issues_found
---

# Phase 01: Code Review Report

**Reviewed:** 2026-12-13T02:09:49Z
**Depth:** deep
**Files Reviewed:** 52
**Status:** issues_found

## Follow-up review on 2026-12-13

The counts above describe the original review. The following dispositions reflect the cleanup revision `3a9fa4c`.

| Finding | Disposition |
|---|---|
| WR-01 | Plans 17 and 18 removed plaintext startup credentials. Child, Worker and nested-child tests verify isolation. The operator accepted a non-authenticating digest in the frozen Worker. Weak candidate headers fail even with a matching configured hash. |
| WR-02 | Plan 22 rejects incomplete or unregistered measurements for decisions and checks horizon and source identity. |
| WR-03 | Plan 22 audits 36 supplemental sources and both workflow filters. The six original source pins remain intact. |
| WR-04 | Plan 23 tests the three-second deadline and original-error preservation. Synchronous retries can still delay queued frames. |
| WR-05 | Plan 21 scopes the exemption to one archived checksum at one path. A separate planted signing key must trigger the scanner. |
| WR-06 | Plan 19 allows same-origin emergency controls. Desktop and mobile fixtures demonstrate that an unsigned tab can halt and cannot reset. |

Review of the emergency exception identified two gaps. The mixed command route now preserves halted bot status during an unsigned pause. HTTP tests verify state changes and audit entries, including actual disable operations and rejection of unsigned re-enabling. Fleet pause and disable also interrupt strategy-driven exits. The operator guide explains the remaining exposure.

The original informational findings remain historical observations. This phase makes no blanket claim that all ten were fixed.

A separate review of `7083489` confirmed the three Windows test budgets do not change clock or integrity assertions. The read-only goal review at `c1cff77` found implementation and regression coverage for all five current criteria across STAB-01 through STAB-08, with no remaining code blocker. The subsequent Workbench test change (`650255b`) was reviewed separately for port selection, same-origin restart and redacted diagnostics. After run 49105873086 the command-dependent UI assertions were reviewed again. All 28 original checks remain, with one additional enabled-button check. In a separate Edge timing probe, a synthetic picker appeared after six seconds. The five-second assertion failed and the command-scoped assertion passed on the same page. Hosted results are verified separately in `docs/CI.md`.

## Original narrative findings

## Summary

Scope: `git diff 8c451e3..HEAD` excluding `.planning/`, `uv.lock` and the receipt JSON contents. The review covered the operator session (server guard, bootstrap code, browser capture, launchers), the candle-recorder rename retry, the null-calibration harness and workflows, the protocol-pin audit, and the new tests.

The core operator-session design holds up. Origin and content-type are checked before the bootstrap exchange and before the token guard. Every comparison is a sha256 digest through `timingSafeEqual`. Bootstrap codes are single-use, expire after 60 s, and fail closed on a backwards clock. A JS single thread rules out double redemption. Every `src/web` POST call site sends `operatorHeaders()`. Workflow actions are pinned by commit SHA, and the gitleaks binary is checked against a literal sha256. Shell interpolation in the workflows goes through quoted env vars.

No finding blocks shipping. The most important one is WR-01: on Bun 1.4.4 for Windows, `delete process.env.ALGORY_OPERATOR_TOKEN` does not stop `Bun.spawn`, `Bun.spawnSync` or `new Worker` from passing the token on. I reproduced this with a probe. No server-reachable child inherits it today, but the documented guarantee is false and the tests only check the JS object. The other warnings cover: a calibration `accepted` flag that ignores family count and horizon, incomplete source pins and path filters for the gate, an event-loop-blocking retry in the candle recorder, a gitleaks allowlist that exempts every 64-hex value, and the UI kill switch being unreachable from a tab without a session.

## Warnings

### WR-01: Deleting ALGORY_OPERATOR_TOKEN from process.env does not stop Bun children or Workers from inheriting it

**File:** `src/operator-session.ts:63-64`, `src/btc-statistics-worker.ts:26-28`, `src/research-jobs.ts:155`, `docs/OPERATOR_SESSION.md:14`
**Issue:** The policy says the token is deleted from the environment "so child processes never inherit it". The docs say the same for "Python workers, Bun workers". On Bun 1.4.4 for Windows, a probe run with `ALGORY_PROBE_X=leak` set gave these results:

```
delete process.env.ALGORY_PROBE_X
'ALGORY_PROBE_X' in process.env       -> false
Bun.spawnSync(..) (no env option)     -> child sees "leak"
Bun.spawn(..)     (no env option)     -> child sees "leak"
new Worker(..)                        -> worker sees "leak"
cmd /c echo %ALGORY_PROBE_X%          -> "leak"
Bun.spawnSync(.., {env:{...process.env}}) -> undefined
node:child_process.execFileSync       -> undefined
```

Setting the value to `''` before `delete` does not help either. Bun's default child environment comes from the OS environment block, not from the JS `process.env` object. Today the server's research Worker (`research-jobs.ts:155`) sees the token. Workbench actions are safe because `childEnv()` uses an allowlist. `btc-statistics-worker.ts` calls `Bun.spawnSync` with no `env`, so any future server path that reaches Stage A would hand the token to Python. The test at `tests/operator-session.test.ts:91-99` checks only the JS object, so it passes while the guarantee is false. `tests/operator-session-http.test.ts` never inspects a child environment.
**Fix:** Pass an explicit environment to every spawn and stop relying on `delete`:
```ts
// src/btc-statistics-worker.ts
const worker = Bun.spawnSync([python, script, ...flags], {
  stdin: input, stdout: 'pipe', stderr: 'pipe', timeout: 30_000, maxBuffer: 256 * 1024,
  env: childEnv(),            // allowlist, as in agent-workbench-actions.ts
});
// research-jobs.ts: new Worker(url, { env: { ...process.env } })  // JS object, already scrubbed
```
Add a test that starts the server with the token, triggers a child or Worker, and asserts the token is absent from the child's environment. Correct the docs until this is done.

### WR-02: The calibration `accepted` flag and the decision CLI ignore family count, horizon and source pins

**File:** `scripts/stage-a-null-calibration.ts:136-138,187,236`; `scripts/stage-a-null-diagnosis.ts:98-111`
**Issue:** `summarize()` sets `accepted: falsePasses <= acceptanceMax` without checking `families === plan.endpoints.primary.families` (200). `run` and `merge` exit 0 on that flag. So `run --seed-set measurement --families 0-9` or `--horizon-days 1827` prints `accepted: true` and exits 0, and its receipt looks like a pass. The CI workflow does not pass these flags, so CI itself is not affected. A hand-run receipt can still carry an acceptance it has not earned. `stage-a-null-diagnosis.ts --out-decision` checks the 200 measurement family indexes but does not check `receipt.horizonDays === plan.gate.horizonDays` (90). It also does not compare `receipt.sourceLfPins` with the current files. A decision can therefore be written from a receipt measured at an unregistered horizon or on an older engine.
**Fix:**
```ts
// summarize()
const complete = mine.length === plan.endpoints.primary.families;
summary[dgp] = { ..., accepted: complete && horizonDays === plan.gate.horizonDays && falsePasses <= acceptanceMax };
// diagnosis main(), inside the --out-decision branch
if (receipt.horizonDays !== plan.gate.horizonDays) refuse('decision requires the registered horizon');
if (stableJson(receipt.sourceLfPins) !== stableJson(loadPlan(...).sourceLfPins)) refuse('receipt source pins differ from the files now');
```

### WR-03: The gate's source pins and the null-calibration path filter miss files the gate depends on

**File:** `research/stage_a_null_calibration_plan.json` (`sourceLfPins`); `.github/workflows/null-calibration.yml:12-42`
**Issue:** `sourceLfPins` pins six files. `src/btc-stage-a.ts` also imports `btc-hourly-breakout`, `btc-history-schedule`, `btc-stage-a-hypotheses` and `paper-math`. `btc-history-schedule` imports `btc-history-screen` (`HISTORY_HOUR_MS`). `btc-statistics-worker` parses the Python response with `strictJsonParse` from `paper-release-manifest`. None of these is pinned. Neither is the tape generator `scripts/stage-a-null-dgp.ts` or the harness `scripts/stage-a-null-calibration.ts`. Any of them can change while `loadPlan` still accepts the plan, so a receipt does not prove which gate or which tapes produced it. The workflow path filter also leaves out `src/btc-history-screen.ts` and `src/paper-release-manifest.ts`, which `paper-release-manifest` pulls in along with `promotion`, `operations`, `lighter-fee-schedule` and `btc-execution-evaluator`. A change there skips the PR check and is caught only by the nightly cron.
**Fix:** Have the shard record LF hashes of the generator, the harness and the full transitive import closure of `src/btc-stage-a.ts`, computed at run time, and have merge compare them. Pin these hashes in the next plan revision; the current plan is pre-registered and must not be edited. Add `src/btc-history-screen.ts` and `src/paper-release-manifest.ts` to both path lists, or drop the path filter for `pull_request`.

### WR-04: The candle-recorder rename retry blocks the event loop for up to 3 s, has no test, and can replace the original error

**File:** `src/lighter-btc-candle-recorder.ts:39-55,116`
**Issue:** `replaceFile` calls `Bun.sleepSync` in a loop for up to `RENAME_RETRY_BUDGET_MS = 3_000`. It runs from `pulse()`, which fires every 2 s from the tick (line 262) and from frame handling. While it sleeps, WebSocket frames queue up. Their `receivedMonoMs`/receipt timestamps (line 198) are then taken up to 3 s late, which skews receipt-clock evidence, and `setInterval` ticks are dropped. If `lstatSync(target)` throws anything other than ENOENT (for example EPERM on the same locked file), that exception replaces the rename error being diagnosed. The retry always rethrows, so it does not mask a lasting failure. But no test covers it: a grep of `tests/` finds no `EPERM`/`replaceFile` coverage for the recorder.
**Fix:** Keep the bounded retry, but make it async (`await Bun.sleep(delayMs)`) so the socket keeps receiving, or shrink the budget to stay well under one tick. Wrap the `lstatSync` probe so that any error from it rethrows the original `error`. Add a test with an injected `renameSync` that fails N times with EPERM and then succeeds, plus one where the target is a symlink or directory and the error is rethrown at once.

### WR-05: The gitleaks allowlist exempts every bare 64-character hex value from `generic-api-key`

**File:** `.gitleaks.toml:9-11`
**Issue:** `regexes = ['''^[0-9a-f]{64}$''']` with `targetRules = ["generic-api-key"]` matches against the captured secret. It therefore suppresses every 64-hex secret, not just sha256 digests in manifests. Hex-encoded operator tokens are among them: `acceptable()` explicitly accepts 64+ hex chars. So are 32-byte Ed25519 seeds (the release-signing key) and any 32-byte hex API secret. `generic-api-key` is the only default rule that catches `key = "<hex>"` assignments, so the allowlist turns off detection for that whole class.
**Fix:** Scope the exception by path and by key name rather than by value shape:
```toml
[[allowlists]]
targetRules = ["generic-api-key"]
paths = ['''^data/verified-evidence/.*\.json$''', '''^research/.*\.json$''']
regexTarget = "line"
regexes = ['''(?i)"(sha256|[a-z]*Sha256|pinnedSha256|currentSha256)"\s*:\s*"[0-9a-f]{64}"''']
```
Extend the planted-key self-test with a planted `ed25519_seed = "<64 hex>"` in a non-evidence path.

### WR-06: The UI's EMERGENCY HALT is refused (401) from any tab without an operator session

**File:** `src/server.ts:154`; `src/web/main.tsx:72`; `src/web/operator-session.ts:54-57`
**Issue:** The guard covers every POST, including `/api/halt`. The browser token lives in per-tab `sessionStorage`. A bookmark, a new tab, a restored session, a manual `bun start` with piped stdout (`NOT_SHOWN`), or a warm start where `Read-OperatorToken` returns null all produce a tab that still shows the EMERGENCY HALT button. Pressing it gets "Operator session token required". The only ways back are the launcher's Open/Start or stopping the process. This weakens the operator's fastest kill switch. The server's safety direction (halt) is now gated exactly like the risky direction (enable, resume).
**Fix:** Pick one deliberately and document it. Option (a): exempt the latch-only halt route from the operator-token check (keep the Origin and JSON checks), since halting can only reduce exposure. Option (b): keep the guard, but have the UI disable the halt button and show "Open the dashboard from the launcher to halt" when `operatorHeaders()` is empty, so the operator does not discover the refusal mid-incident.

## Info

### IN-01: Bootstrap code and browser token ignore the injected `random`

**File:** `src/operator-session.ts:94,105`
**Issue:** `createOperatorSession(env, random)` injects `random` for the operator token, but `mintBootstrapCode` and `redeemBootstrapCode` call `randomBytes` directly, so tests cannot control them.
**Fix:** Use `random(32)` in both places.

### IN-02: Token length bounds disagree across layers

**File:** `src/web/operator-session.ts:14`, `scripts/operator-token.ps1:59`, `src/operator-session.ts:9`
**Issue:** The browser and the PowerShell scripts accept up to 512 characters. The server refuses anything over 256 (`MAX_TOKEN_CHARS`). A 257-512 character supplied token is rejected at startup, so this cannot be exploited, but the bounds should match.
**Fix:** Use `{43,256}` in both regexes.

### IN-03: Playwright failure traces record the e2e operator token and are uploaded as a CI artifact

**File:** `playwright.config.ts:9`, `.github/workflows/ci.yml:139-147`, `e2e/operator.ts:16-21`
**Issue:** `trace: 'retain-on-failure'` records navigations to `operatorUrl()` (`#operator=<token>`) and request headers (`X-Algory-Operator`). Only `operator-bootstrap.pw.ts` turns tracing off. On failure, `test-results/` is uploaded for 14 days. The token is per-run and its server is gone by then, so the exposure has no value to an attacker, but it breaks the "never log it" rule in `e2e/operator.ts`.
**Fix:** Mask the header and fragment in traces, or set `trace: 'off'` for specs that use `operatorUrl`.

### IN-04: Page render waits on an unbounded bootstrap fetch

**File:** `src/web/main.tsx:122`, `src/web/operator-session.ts:44`
**Issue:** `createRoot(...).render` runs only after `redeemBootstrapCode()` settles. That fetch has no timeout, so a stalled server leaves a blank page instead of the read-only UI.
**Fix:** Pass `signal: AbortSignal.timeout(5000)` to the bootstrap fetch.

### IN-05: A single pending code, and browser tokens that can mint, cause avoidable lockouts

**File:** `src/operator-session.ts:93-108`, `src/server.ts:161`
**Issue:** Each mint replaces the outstanding code. Two quick Opens, or `start-terminal.ps1` racing `set-telegram.ps1`'s restart, leave the first browser with a refused code. Redeemed browser tokens also pass `verify()`, so any tab can mint and redeem repeatedly. Past 8 redemptions the oldest token is dropped (`MAX_BROWSER_TOKENS`), and that tab silently loses its session.
**Fix:** Allow only the operator token (not browser tokens) to call `/api/operator/bootstrap-code`. Alternatively, surface eviction in the UI.

### IN-06: Launcher state files can go stale

**File:** `scripts/dashboard-control.ps1:104-114`, `scripts/start-terminal.ps1:11-26`
**Issue:** If the server has already exited, `Stop-Dashboard` returns early and leaves `owner.json` and `operator-token-<port>.json` behind. `start-terminal.ps1` has no mutex, so two quick clicks can start two servers. The loser's `Save-OperatorToken` then overwrites the winner's record with a dead PID, and later Opens become read-only. Both cases fail closed.
**Fix:** Remove the token file when the owner is gone. Reuse the `Local\ABAD-<hash>` mutex in `start-terminal.ps1`.

### IN-07: Calibration CLIs can overwrite committed plan, receipt or decision files

**File:** `scripts/stage-a-null-calibration.ts:62-68`, `scripts/stage-a-null-diagnosis.ts:102-117`
**Issue:** `outputPath` blocks only `data/verified-evidence`. `--out research/stage_a_null_calibration_plan.json` would overwrite the pre-registered plan. `--out-decision` has no guard at all, so a rerun silently replaces the committed decision.
**Fix:** Refuse any existing file (`openSync(out, 'wx')`) and any path under `research/`. Apply the same guard to `--out-decision`.

### IN-08: item66 silently falls back to an unpinned Bun from PATH

**File:** `research/item66_shadow_uncertainty.py:19-21`
**Issue:** `bun_executable()` returns `which("bun") or "bun"` when the pinned `.tools/bun-1.4.4` binary is missing, without checking the version. The fixture output then depends on whatever Bun is installed.
**Fix:** Check that `bun --version` reports `1.4.4` before using the fallback.

### IN-09: CI supply chain and environment notes

**File:** `.github/workflows/ci.yml:57,99-109,125`, `Dockerfile:1`
**Issue:** `npm ci` in `research/workbench` runs dependency lifecycle scripts. The Linux Edge install runs `node_modules/@playwright/test/cli.js` as root via `sudo` and installs whatever Edge version is current. The Dockerfile pins `oven/bun:1.4.4` by tag, not by digest. The Windows long-TEMP step hides the fact that `bun run check` fails under an 8.3 short TEMP. The operator's own machine has one (`C:\Users\AWPERA~1\...`). This is documented as deferred, but CI is green where the operator's local run is not.
**Fix:** Use `npm ci --ignore-scripts`. Pin the Docker image by `@sha256:` digest. Track the tmpdir resolution fix in the tests.

### IN-10: The HTTP operator test picks a random port without retrying

**File:** `tests/operator-session-http.test.ts:24`
**Issue:** `40000 + Math.floor(Math.random() * 10000)` can collide with a port in use, and the readiness loop then fails the test.
**Fix:** Start with `PORT: '0'` and parse the banner port, as `e2e/operator-bootstrap.pw.ts` does.

---

_Reviewed: 2026-12-13T02:09:49Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
