---
phase: 01-stabilize-and-calibrate
verified: 2026-12-13T14:20:00Z
status: passed
score: 24 of 24 plans; hosted first-attempt pass on 635af00, record push is the second consecutive check
overrides_applied: 0
human_verification: []
---

# Phase 1: Stabilize and Calibrate Verification Report

## Cleanup checkpoint on 2026-12-13

Phase 1 closed on 2026-12-13. Hosted run 49118090128 on `635af00` passed all three jobs on attempt 1 (see `01-24-SUMMARY.md`). The original report below predates the operator's emergency-control decision. Its 5/5 score covers the original criteria only.

- **01-17** — The launcher passes a digest. Real child, Worker and nested child probes found no usable token. The engine-hashed `src/research-jobs.ts:155` Worker can inherit a digest. The operator accepted this exception on 2026-12-13. All 27 focused tests passed, including a real nested-child probe and refusal of the digest as an authentication credential. Review found that a configured hash could authenticate a short token. A regression reproduced this, and `5e34529` restored strength checks on presented headers. All 21 session unit tests passed.
- **01-18 and 01-23** — Four isolated Windows launcher tests and 41 recorder tests passed. The 12 foundation tests also passed. The synchronous recorder retry can delay queued frames. No new live capture or desktop operator run occurred.
- **01-19** — The approved exception shipped in `7064912`. Five exact same-origin JSON stop routes and a bounded literal legacy pause work without a session. Reset, starting bots, enabling automation, risk changes, order entry and cancellation remain protected. Legacy flatten remains disabled. Halt leaves positions open. Pausing or disabling Fleet can suspend exits. All 42 focused tests passed, including persistence of a latched halt after a pause.
- **01-20 and 01-21** — Before the fix, both Edge projects returned 401 on unsigned halt. Two subsequent full runs passed 26/26 each without retries. At `3a9fa4c` the root check under default Windows TEMP passed typecheck and build, with 1,307 tests passed, 20 skipped, zero failed and 47,255 assertions. The workbench passed 92. Synthetic hex, AWS and PEM fixtures were each detected independently.
- **01-22** — 168 research and 38 Azure helper tests passed. The frozen plan, measurement and decision match their original hashes. The compiler-based closure audit covers 36 supplemental pins and both workflow filters. The decision reproduced without a new calibration run.
- **01-24** — The first cleanup push `3a9fa4c` passed calibration run 49099838016. All 600 rows matched the original measurement. Terminal run 49099837993 failed on Windows before Playwright. Three disk-heavy tests ran longer than Bun's default five seconds. `7083489` changes only those test budgets. The original run was left intact. See `docs/CI.md` for evidence. No scheduled calibration event has been observed.

The next push `c1cff77` passed the corrected root checks on both platforms. In run 49103280200, the Windows mobile Workbench child exited before readiness. The original test discarded stderr. `650255b` removes random initial port selection and checks the actual startup banner on each Workbench launch. The exit reason could not be reconstructed from the old logs. The production server and test assertions are unchanged.

On `2547db8`, run 49105873086 passed Linux, secret scanning and Windows startup. The Windows desktop Workbench test timed out on the workspace picker while the list refresh was still in flight. The POST alone took 4.277 seconds. The new 30-second assertion budget is scoped to Workbench command outcomes. No server timeout, expected state or retry policy changed.

At `0cc784c` the final local root check passed typecheck, build and 1,307 tests with 20 skipped and 47,257 assertions. Workbench passed 92, research 168 and Azure helpers 38. Two full Edge runs passed 26/26 each. The Workbench flow also passed six consecutive focused runs. Hosted `main` push 49107710225 passed all three jobs on attempt 1, including 26/26 Edge cases per OS and both planted-key checks. Windows used its default short TEMP. See `docs/CI.md` for the hosted skips.

The documentation-only push `a138f17` broke the streak. Run 49108968533 failed two Windows holdout-registry migration fixture timeouts before Edge. No real holdout was used. The hosted Windows default for root tests is now 30s. Explicit timeouts still take precedence. Details and the isolated negative control are in `docs/CI.md`.

The disk fixtures passed locally (21 passed, one platform skip, 238 assertions). After the Workbench correction, the two targeted restart tests and two full Edge runs passed. The repeated Windows root check passed 1,307 tests with 20 skips, zero failures and 47,256 assertions. The skips cover opt-in real-worker and Nautilus checks, two rclone integrations and POSIX signal handling. The separate real-worker run passed 41 tests with 738 assertions (01-09). Workbench passed 92, research 168, Azure helpers 38 and Edge 26. These are separate runs, not additional unique test counts.

GSD found no schema drift. Codebase drift produced a nonblocking warning. The stack and architecture notes and generated project guide were refreshed. All 33 protected paths, including the 18 observer files, matched `2b6dffd`. No execution imports were added to the server. Phase 2 is paused.

### Evidence boundaries

The production gate uses daily periods, attempt-adjusted confidence, a minimum excess return and cost scenarios. The older 14.5–17.5% result measured a different bootstrap-worker stress test. It is not the production gate's false-pass rate. The measured outcomes did not trigger tightening, an engine move or a reader migration (01-10, 01-11, 01-16). See `01-09-SUMMARY.md` for the diagnosis, uncertainty and limits of inference. No historical pin was silently moved, no sealed holdout was opened and no real trading was enabled.

The historical verification below uses the earlier blanket session requirement. The 2026-12-13 operator decision and the current STAB-08 requirement supersede it.

## Original verification, preserved for comparison

**Phase Goal:** Every push is tested across all four suites on Linux and Windows from a pinned, reproducible environment, the Stage A gate passes no more than 5% of null families, and no state-changing endpoint works without an operator session token.
**Verified:** 2026-12-13T02:12:41Z
**Status:** human_needed
**Re-verification:** No, initial verification

## Goal Achievement

### Observable Truths (ROADMAP success criteria)

| # | Truth | Status | Evidence |
| --- | --- | --- | --- |
| 1 | A push runs the root Bun suite, the Workbench suite, the Python unittest suite and the Playwright suite on a Linux and a Windows CI job, and one failing test blocks merge | VERIFIED (with flake warning) | `.github/workflows/ci.yml` matrix `[ubuntu-latest, windows-latest]`, `fail-fast: false`, no `continue-on-error`; steps run Python research + scripts/azure unittest, `bun run check`, Workbench `bun test ./test`, `bun run test:e2e`. Run 49052480015 (HEAD d8f3023) attempt 2 log: both OS legs ran Python 164 + 38 tests OK, root 1274/1273 pass 0 fail, Workbench 85 pass 0 fail, Playwright 24 passed. Branch protection on main requires `secret-scan`, `suites (ubuntu-latest)`, `suites (windows-latest)`. PR #1 had failing suites and `mergeStateStatus: BLOCKED`. Caveat: attempt 1 of the same run failed on Windows (see Gaps Summary) |
| 2 | A fresh clone reproduces the research environment with one command from a hashed uv lockfile (Python 3.12, arch 8.0.0, duckdb 1.5.6, pandas<3, statsmodels, nautilus_trader), and Bun 1.4.4 is in CI, Dockerfile and README | VERIFIED | `research/pyproject.toml`: `requires-python ==3.12.*`, arch 8.0.0, duckdb 1.5.6, pandas 2.3.3, statsmodels 0.15.0, nautilus_trader 1.231.0. `research/uv.lock`: 344 distribution URLs, 0 without `sha256`. `research/.python-version` = 3.12. CI runs `uv lock --check`, `uv sync --project research --locked --group reporting` on fresh checkouts of both OSes, plus an import smoke that asserts versions. README line 127 gives the command. `Dockerfile` has one `FROM oven/bun:1.4.4`; README says "tested with 1.4.4"; both workflows pin `bun-version: '1.4.4'` and CI fails if Dockerfile or README drift. `research/requirements*.txt` unchanged since phase start |
| 3 | The 3 previously failing Python research tests pass, and the protocol re-pin policy is written down | VERIFIED | Ran locally under the 8.3 TEMP `C:\Users\AWPERA~1\...`: `test_collect_lighter_free_depth` 2 OK, `test_combine_lighter_depth_archives` 1 OK, `test_protocol_pins` 5 OK. Research found that the third "failure" (stale `src/btc-stage-a.ts` pin in `item43_locked_replication`) was seen only by the CLI, so it is now enforced by `research/test_protocol_pins.py` plus the dated ledger entry `item43-locked-replication-btc-stage-a-engine-moved` in `research/protocol_pin_ledger.json`. The closed study's plan, module and receipts are unchanged. `docs/PROTOCOL_PINS.md` (54 lines) holds the policy. CI Windows leg ran the Python suites before the long-TEMP step, under `TEMP=C:\Users\RUNNER~1\...` |
| 4 | The CI null-calibration job over 200 null families per process reports a Stage A false-pass rate at or below 5%, and the cause of the old 14.5–17.5% excess is documented | VERIFIED | Null calibration run 49047718086 (push, 6b406ee): 12 shards + `null-calibration` merge all success; RESULT line: iid 0/200, dependent-residual 0/200, volatility-regimes 1/200, all `accepted: true`; receipt artifact uploaded (not expired). I recounted the committed receipt: 600 rows, 200 unique families per process, 1 survivor (volatility-regimes #129). Its 6 source LF pins match current files, and its LF sha256 `fd25…7623` matches the decision file. CI on Linux reproduced the Windows-measured counts. `docs/BTC_TRIAL_STATISTICS.md` §"Where the 14.5–17.5% figure came from" attributes it to the item-43 worker stress study, not the production gate |
| 5 | A planted test key fails the CI secret scan, and an HTTP call that tries to arm, halt, flatten or change limits without a valid session token is rejected | VERIFIED (allowlist warning) | `secret-scan` job: sha256-verified gitleaks 8.30.1, planted AWS key + RSA PEM self-test must exit 3, full-history scan with explicit `--config`/`--gitleaks-ignore-path`; success on latest run. `src/server.ts:152-154`: every non-ingest POST passes the Origin/content-type check, then `operatorSession.verify(...)` (401) before routing; non-GET otherwise 405. `tests/operator-session-http.test.ts` sends 4 bad-header variants to 48 listed routes plus `future/unlisted-route`, all 401. I ran it locally: 3 pass, 0 fail |

**Score:** 5/5 truths verified

### Operator decisions in 01-CONTEXT.md

| Decision | Status | Evidence |
| --- | --- | --- |
| DPAPI-only launcher token storage, current-user ACL | Honored | `scripts/operator-token.ps1` `Save-OperatorToken`: creates the empty file, strips inherited ACEs, grants only the current user SID, then writes `ConvertFrom-SecureString` (no key, so DPAPI CurrentUser). No launcher script writes the token elsewhere (grep of Out-File/Set-Content/Write-* in the four launcher/helper scripts) |
| Server never persists or logs the token; env var removed | Honored | `src/operator-session.ts:63-64` deletes `ALGORY_OPERATOR_TOKEN` from env on read. A supplied token prints only "launcher-supplied token in use". A generated token prints only when `process.stdout.isTTY === true` (`src/server.ts:329`). Digest-only verify with `timingSafeEqual`; `toJSON` exposes only `source`. The HTTP test checks stdout, stderr, all files and every SQLite column, including `audit`, for the token |
| Gate only gets stricter; pinned files untouched | Honored | Decision `no-gate-change`, so no gate code was added. `src/btc-stage-a.ts`, `research/btc_trial_statistics.py`, `scripts/btc-stage-a.ts`, `src/research-trials.ts` and the workbench readers are unchanged since 1a242a3. None of the 18 observer-pinned files (`acceptanceSourceFiles` in `scripts/lighter-acceptance-evidence.ts`) changed |
| Branch protection with `enforce_admins` false | Honored | `gh api .../branches/main/protection`: `enforce_admins.enabled=false`, `allow_force_pushes=false`, `allow_deletions=false`, 3 required checks (app 15368), `strict=false` |
| `uptill.txt` deleted | Honored | Not in tree or `git ls-files`; deleted in 74e02c0 |
| Scoped `.gitattributes` exception | Honored | `git diff 1a242a3 HEAD -- .gitattributes` adds exactly the 4 approved lines (2 × `text eol=lf`, 2 × `-text`) and no others. Pin audit passes on CI fresh checkouts of both OSes |
| Pre-registered measurement | Honored | Plan committed alone in ec0316b at 23:14; receipt e1b82d9 at 23:52; harness refuses a plan whose LF hash differs from `PLAN_LF_SHA256` |

### Conditional plans 01-10, 01-11, 01-16

The decision file `research/stage_a_null_calibration_decision.json` says `decision: no-gate-change`, `exceedingDgps: []`, `gateInForce: {gate: base, seedSet: measurement}`, `inflation: null`. The pre-registered rule (plan `endpoints.primary.acceptanceMaxFalsePasses: 10`) gives no-gate-change for 0, 0 and 1 of 200, and my recount of the receipt agrees. Cadence `path-filtered-nightly` follows from `measuredComputeMs` 8,406,495 (140 min), above the pre-registered 10-minute limit. None of the files these plans would create or edit exists or changed: `src/btc-stage-a-calibrated-gate.ts`, the confirmation receipt and `01-11-FROZEN-PLANS.md` are absent, and `scripts/btc-stage-a.ts` and the workbench readers are unchanged. The "Not triggered" record is correct.

### Required Artifacts

| Artifact | Status | Details |
| --- | --- | --- |
| `.github/workflows/ci.yml` | VERIFIED | Matrix, uv lock check, 4 suites, secret-scan; pinned action SHAs |
| `.github/workflows/null-calibration.yml` | VERIFIED | Reads gate/seed from the decision file, refuses non-null inflation, 12 shards, merge job named `null-calibration`, receipt artifact; push/PR path filter covering every receipt source pin, cron `17 3 * * *`, dispatch |
| `.gitleaks.toml`, `.gitleaksignore` | VERIFIED | Default rules + one hex-64 allowlist; 2 exact fingerprints |
| `research/pyproject.toml`, `uv.lock`, `.python-version` | VERIFIED | See truth 2 |
| `research/test_protocol_pins.py`, `protocol_pin_ledger.json`, `docs/PROTOCOL_PINS.md` | VERIFIED | 5 tests pass; ledger schema v1 with the item-43 entry |
| `research/stage_a_null_calibration_plan.json`, `_measurement_receipt.json`, `_decision.json` | VERIFIED | Hashes cross-check (plan `0aee…5e1b`, receipt `fd25…7623`) |
| `scripts/stage-a-null-calibration.ts`, `stage-a-null-dgp.ts`, `stage-a-null-diagnosis.ts` | VERIFIED | Imports `evaluateStageA` from `src/btc-stage-a`; merge refuses overlap, missing families and a foreign plan hash |
| `src/operator-session.ts`, `src/web/operator-session.ts` | VERIFIED | Wired: `src/server.ts:40,42,153,154,161,329`; `src/web/main.tsx:13,122`; all 13 panel POST sites spread `operatorHeaders()` |
| `scripts/operator-token.ps1`, `dashboard-control.ps1`, `start-terminal.ps1` | VERIFIED | DPAPI store; launchers open `?bootstrap=` (A3 failed, 01-15 triggered) |
| `e2e/operator.ts`, `e2e/operator-bootstrap.pw.ts` | VERIFIED | 24 Playwright tests pass on both OSes |
| `docs/CI.md`, `docs/OPERATOR_SESSION.md`, `docs/BTC_TRIAL_STATISTICS.md` section | VERIFIED | Substantive; CI.md records run IDs, branch protection and probe PR |

### Key Link Verification

| From | To | Via | Status |
| --- | --- | --- | --- |
| `src/server.ts` | `src/operator-session.ts` | `operatorSession.verify(req.headers.get(OPERATOR_HEADER))` after the 403 check | WIRED |
| `src/web/main.tsx` | `src/web/operator-session.ts` | `captureOperatorToken()`, `redeemBootstrapCode()` before render | WIRED |
| `scripts/dashboard-control.ps1` | server | `$env:ALGORY_OPERATOR_TOKEN` around `Start-Process`, restored in `finally` | WIRED |
| `scripts/stage-a-null-calibration.ts` | `src/btc-stage-a.ts` | `evaluateStageA(tape, family, policy, undefined, priorSelectableCount)` | WIRED |
| `null-calibration.yml` | decision file | `jq .gateInForce.gate/.seedSet` → `--gate`/`--seed-set` | WIRED |
| `ci.yml` | `research/uv.lock` | `uv sync --project research --locked` | WIRED |
| GitHub branch protection | CI check names | required contexts match job names exactly | WIRED |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
| --- | --- | --- | --- |
| Operator session unit + web + DGP + diagnosis tests | `bun test tests/operator-session.test.ts tests/web-operator-session.test.ts tests/stage-a-null-dgp.test.ts tests/stage-a-null-diagnosis.test.ts` (Bun 1.4.4) | 49 pass, 0 fail | PASS |
| Route guard over a real server | `bun test tests/operator-session-http.test.ts` | 3 pass, 0 fail | PASS |
| Pin audit | `research/.venv/Scripts/python.exe -B -m unittest research.test_protocol_pins` | 5 OK | PASS |
| Formerly failing alias tests under 8.3 TEMP | `unittest discover -s research -p <file>` | 2 OK, 1 OK | PASS |
| Receipt recount | Python recount of 600 rows | 0/0/1, matches decision and CI | PASS |

### Probe Execution

Step 7c: no `scripts/*/tests/probe-*.sh` files are declared or present. The phase's "probe" was a throwaway PR. PR #1 (`gsd/phase-01-merge-probe`, head 76e1565): state CLOSED, `merged: false`, `mergeCommit: null`, `mergeStateStatus: BLOCKED`, both suites FAILURE, secret-scan SUCCESS. Branch list on the remote has only `main`, so both `gsd/phase-01-merge-probe` and `gsd/phase-01-failure-probe` are deleted.

### Requirements Coverage

| Requirement | Source Plans | Status | Evidence |
| --- | --- | --- | --- |
| STAB-01 | 01-06, 01-08, 01-12, 01-13 | SATISFIED | Truth 1 |
| STAB-02 | 01-06, 01-08 | SATISFIED | Windows leg runs all four suites and the launcher test (`tests\dashboard-launcher.test.ts` pass in run 49052480015) |
| STAB-03 | 01-02 | SATISFIED | Truth 3 |
| STAB-04 | 01-06 | SATISFIED | Truth 2 |
| STAB-05 | 01-01 | SATISFIED | Truth 2 |
| STAB-06 | 01-07, 01-09, 01-10, 01-11, 01-12, 01-16 | SATISFIED | Truth 4; "fixed" was not needed because the production gate already met the limit |
| STAB-07 | 01-06 | SATISFIED (warning) | Truth 5; see the hex allowlist item |
| STAB-08 | 01-03, 01-04, 01-05, 01-14, 01-15 | SATISFIED | Truth 5; operator desktop check of the bootstrap flow recorded as approved in 01-15 |

All 8 IDs appear in plan frontmatter, and REQUIREMENTS.md maps no other ID to Phase 1. No orphaned requirements.

### Anti-Patterns Found

No TBD/FIXME/XXX/TODO/HACK/placeholder markers in any file added or modified in the phase.

| File | Line | Pattern | Severity | Impact |
| --- | --- | --- | --- | --- |
| `.gitleaks.toml` | 9-11 | Allowlist `^[0-9a-f]{64}$` on `generic-api-key` | Warning | Bare hex 32-byte private keys are not reported by the generic rule |
| `.github/workflows/ci.yml` | 99-109 | Windows long-path TEMP override before Bun/Playwright | Warning | CI hides that about 88 root tests fail under an 8.3 TEMP, which the operator's own machine has |
| `e2e/*.pw.ts` (11 polls) | — | `expect.poll(/api/health)` with the default 5 s timeout; `playwright.config.ts` sets no retries | Warning | Source of the recurring Windows mobile-edge flake |
| `scripts/dashboard-control.ps1` | 69-74 | No cleanup between `Start-Process` and writing `owner.json` | Warning | A failure there leaves a running server that `Stop` cannot find |
| `CLAUDE.md` | 31, 37 | Still says Dockerfile/README use Bun 1.4.2 and pip requirements | Info | Docs only; the success criterion names CI, Dockerfile and README, which are correct |

### Human Verification Required

#### 1. Windows mobile-edge readiness flake

**Test:** Decide whether to fix now. The suggested fix: pass an explicit `{ timeout: 30_000 }` to the readiness `expect.poll` in the server-spawning specs, and print server stderr on timeout.
**Expected:** A decision. If you fix it, the first attempt of the Windows leg passes consistently.
**Why human:** This is a priority call. It does not affect correctness (it only produces false failures), but it blocks PRs until someone reruns.

#### 2. gitleaks hex-64 allowlist

**Test:** Decide whether a bare 64-char lowercase hex secret must be caught. If yes, narrow the allowlist by path or context and add a planted hex key to the self-test.
**Expected:** A decision recorded in docs/CI.md.
**Why human:** This is a security trade-off. It was not run locally because gitleaks is not installed.

#### 3. First nightly Null calibration run

**Test:** After 03:17 UTC, run `gh run list --workflow "Null calibration" --event schedule`.
**Expected:** One successful scheduled run on main.
**Why human:** The cron has not fired yet.

### Deferred-items.md: which are real open issues

| Item | State |
| --- | --- |
| item-43 plan hashes on fresh clones | Resolved (9e31736; pin audit passes on CI fresh checkouts of both OSes) |
| Qualia archive files show modified on an autocrlf=true clone | Open, low impact; no CI step checks for a clean tree |
| About 88 root Bun tests fail under an 8.3 TEMP; CI masks it with a long-path TEMP step | Open. The operator's local `bun run check` fails unless TEMP is overridden |
| `tests/lighter-btc-candle-recorder.test.ts` Windows flake | Probably fixed: 7929321 added a bounded rename retry in `src/lighter-btc-candle-recorder.ts` (not an observer-pinned file). No recurrence in recent runs; keep watching |
| CLAUDE.md stale Bun/pip facts | Open (line 31 still says 1.4.2) |
| Dangling `uptill.txt` references | Open: `docs/HANDOFF.md:54,86`, `docs/CLOUD_ACCEPTANCE.md:221`, `scripts/lighter-review-bundle.ts:31` (harmless) |
| WINDOWS_LAUNCHER.md Bun location | Partly done: line 11 names both locations, but not the pinned version or the "Bun is not installed" message |
| Launcher leaves an unowned server if Start fails after spawn | Open, confirmed in `scripts/dashboard-control.ps1:69-74` |
| `tests/operator-session-http.test.ts` 10 s readiness budget | Open; seen once |
| Hard-coded `../.tools` Bun paths in two verify scripts | Open, untested in CI |
| Windows mobile-edge e2e readiness flake | Open and recurring: first attempts of runs 49050523057 (45ca2d0) and 49052480015 (d8f3023) failed, the latter in `[mobile-edge] e2e\fleet-btc-deployment.pw.ts:8` with `Received: 0`, `Timeout 5000ms exceeded`; both passed on rerun |

### Gaps Summary

No success criterion failed. The phase goal holds in code and on GitHub. Both OS legs run all four suites from the locked environment. Branch protection blocks a failing PR. The production Stage A gate measured 0, 0 and 1 of 200, reproduced in CI. Every non-ingest POST is default-denied without the operator token.

The main weakness is reliability of the Windows gate. Since CI first went green (dbac4d6), 2 of 6 pushes to main failed their first Windows attempt on the same mobile-edge `/api/health` readiness poll. With `suites (windows-latest)` required, that blocks PRs until a rerun. The other warnings are the hex-64 gitleaks allowlist, the long-path TEMP workaround that hides 88 local Windows failures, and the launcher cleanup bug. None of them falsifies a success criterion. Each needs an operator decision on priority, so the status is human_needed rather than passed.

---

_Verified: 2026-12-13T02:12:41Z_
_Verifier: Claude (gsd-verifier)_

Before publishing `d28a5a3`, the local Windows root check found that the piped-stdout banner test had guessed port 56216, inside a Windows excluded range. The server exited after 137 ms. `635af00` starts both operator tests with `PORT=0` and reads the announced listener; all leak assertions are kept. Focused tests passed 27/27 over three repetitions, and the Windows root command passed 1,307 tests with 20 skips and zero failures, then built. Hosted run 49118090128 passed on attempt 1: Windows 10m33s, Linux 6m31s, secret scan 8s, 26/26 Edge per OS.
