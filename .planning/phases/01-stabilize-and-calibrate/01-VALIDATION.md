---
phase: 1
slug: stabilize-and-calibrate
status: complete
nyquist_compliant: true
wave_0_complete: true
created: 2026-12-12
---

# Phase 1 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `bun:test` (Bun 1.4.4), Python `unittest` (3.12 via uv), Playwright 1.64.0 |
| **Config file** | `playwright.config.ts`; new `research/pyproject.toml` + `research/uv.lock` (Wave 0) |
| **Quick run command** | `bun test ./tests/<file>.test.ts` or `uv run --project research python -B -m unittest discover -s research -p "test_<name>.py"` |
| **Full suite command** | `bun run check`; `cd research/workbench && bun test ./test`; `uv run --project research python -B -m unittest discover -s research -p "test_*.py"`; `bun run test:e2e` |
| **Estimated runtime** | ~10 min for the four suites; the calibration job is measured separately (estimated ~20 min serial) |

---

## Sampling Rate

- **After every task commit:** Run the quick command for the touched files.
- **After every plan wave:** Run `bun run check`, the Workbench suite and Python discover.
- **Before `/gsd:verify-work`:** Full CI green on Linux and Windows, plus the calibration and secret-scan jobs.
- **Max feedback latency:** 120 seconds for quick commands.

---

## Per-Task Verification Map

The planner fills in the task rows. The requirement-level map below comes from 01-RESEARCH.md § Validation Architecture.

| Requirement | Behavior | Test Type | Automated Command | File Exists | Status |
|-------------|----------|-----------|-------------------|-------------|--------|
| STAB-01 | Four suites run on push and a failure fails the job | CI | workflow run plus a one-time deliberately failing check | ✅ | ✅ passed |
| STAB-02 | The Windows leg runs all four suites | CI | `windows-latest` matrix job green | ✅ | ✅ passed on attempt 1 in 49107710225 |
| STAB-03 | Alias tests pass with a short-name TEMP | unit | `... -p "test_collect_lighter_free_depth.py"`, `... -p "test_combine_lighter_depth_archives.py"` | ✅ | ✅ passed |
| STAB-03 | Every plan pin is current or recorded in the ledger | unit | `... -p "test_protocol_pins.py"` | ✅ | ✅ passed |
| STAB-04 | Bun 1.4.4 everywhere | static | grep check for non-1.4.4 Bun versions in Dockerfile and README returns nothing | ✅ | ✅ passed |
| STAB-05 | Lock is current and installs on both OSes | CI | `uv lock --check --project research`; `uv sync --project research --locked` | ✅ | ✅ passed |
| STAB-05 | Imports at pinned versions | smoke | `uv run --project research python -I -c "import arch,duckdb,pandas,statsmodels,nautilus_trader"` | ✅ | ✅ passed |
| STAB-06 | Real-gate null false-pass ≤ 5% (≤ 10/200) per null process | CI job | `.github/workflows/null-calibration.yml` — merge and verify 12 shards | ✅ | ✅ 49099838016: 0, 0, 1 |
| STAB-06 | Conditional tightening property | property | Only required for a changed gate. The registered decision kept the base gate. | N/A | Not triggered |
| STAB-07 | A planted key fails the scan; the repo is clean | CI | planted-key self-test (expect exit 3), then `gitleaks git . --config .gitleaks.toml --gitleaks-ignore-path .gitleaksignore --exit-code 1` | ✅ | ✅ passed |
| STAB-08 | Same-origin JSON stops work without a session. Other mutations require authorization. Ingestion retains bearer auth. | integration | `bun test ./tests/http.test.ts ./tests/operator-session.test.ts ./tests/operator-session-http.test.ts` | ✅ | ✅ passed |
| STAB-08 | Bootstrap redemption, fragment delivery, unsigned halt and protected reset | e2e | `bun run test:e2e` | ✅ | ✅ passed |
| STAB-08 | Launcher sends a digest, stores an encrypted token and reopens via bootstrap | integration | `bun test ./tests/dashboard-launcher.test.ts` | ✅ | ✅ passed |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

### Task rows

| Plan / Task | Requirement | Automated Command |
|-------------|-------------|-------------------|
| 01-01 T1 | STAB-05 | human legitimacy check (arch) |
| 01-01 T2 | STAB-05 | `uv lock --check --project research` + import smoke |
| 01-02 T1 | STAB-03 | discover `-p "test_collect_lighter_free_depth.py"` and `-p "test_combine_lighter_depth_archives.py"` |
| 01-02 T2 | STAB-03 | discover `-p "test_protocol_pins.py"` |
| 01-03 T1 | STAB-08 | `bun test ./tests/operator-session.test.ts` |
| 01-03 T2 | STAB-08 | `bun test ./tests/operator-session-http.test.ts ./tests/http.test.ts ./tests/agent-workbench-actions.test.ts` (includes piped-stdout test: no `#operator=` in non-TTY stdout) |
| 01-04 T1 | STAB-08 | `bun test ./tests/web-operator-session.test.ts` + typecheck |
| 01-04 T2 | STAB-08 | `bun test ./tests/web-operator-session.test.ts` (static guard) + typecheck + build |
| 01-14 T1 | STAB-08 | smoke: `bun test ./tests/web-operator-session.test.ts` + `playwright test e2e/research.pw.ts --project desktop-edge` |
| 01-14 T2 | STAB-08 | `bun run test:e2e` |
| 01-05 T1 | STAB-08 | `bun test ./tests/dashboard-launcher.test.ts` (Windows; DPAPI no-plaintext, ACL, decrypt-and-accept, reuse) |
| 01-05 T2 | STAB-08 | grep checks on docs |
| 01-05 T3 | STAB-08 | human desktop check; records `A3: held` or `A3: failed` |
| 01-15 T1 | STAB-08 | trigger rule from 01-05-SUMMARY; if triggered `bun test ./tests/operator-session.test.ts ./tests/operator-session-http.test.ts ./tests/http.test.ts` |
| 01-15 T2 | STAB-08 | triggered only: launcher + web unit tests, smoke spec, `bun run check`, `bun run test:e2e` |
| 01-15 T3 | STAB-08 | triggered only: human desktop check of the bootstrap flow |
| 01-06 T1 | STAB-07 | `gitleaks git . --config .gitleaks.toml --gitleaks-ignore-path .gitleaksignore --exit-code 1` + planted-key exit 3 (same flags) |
| 01-06 T2 | STAB-04 | Dockerfile/README Bun grep |
| 01-06 T3 | STAB-01, STAB-02 | workflow YAML structural parse |
| 01-07 T1 | STAB-06 | plan JSON parse + LF sha |
| 01-07 T2 | STAB-06 | `bun test ./tests/stage-a-null-dgp.test.ts` |
| 01-07 T3 | STAB-06 | harness smoke run |
| 01-08 T1-T2 | STAB-01, STAB-02 | `gh run list` conclusion success on both legs; Windows job log has `(pass) Windows launcher` and no `(skip)` line naming it |
| 01-09 T1 | STAB-06 | receipt has 600 rows |
| 01-09 T2 | STAB-06 | `bun test ./tests/stage-a-null-diagnosis.test.ts` |
| 01-10 T1 | STAB-06 | `bun test ./tests/btc-stage-a-calibrated-gate.test.ts` (tighten branch) |
| 01-10 T2 | STAB-06 | decision file consistency check |
| 01-10 T3 | STAB-06 | escalation branch only: blocking human-action halt |
| 01-11 T1 | STAB-06 | calibrated branch: schema-based frozen-plan inventory (row count = schema search count) + before data manifest (`sha256sum -c --strict`) + blocking operator approval |
| 01-11 T2 | STAB-06 | `bun test ./tests/btc-stage-a.test.ts ./tests/btc-stage-a-calibrated-gate.test.ts` + protocol-pin unittest + engine-identity diff gates |
| 01-11 T3 | STAB-06 | workbench `bun test ./test` + `diff` of before/after data manifests (calibrated branch) |
| 01-16 T1 | STAB-06 | `bun test ./tests/workbench-btc-evidence.test.ts ./tests/workbench-btc-review.test.ts` + typecheck (calibrated branch) |
| 01-16 T2 | STAB-06 | `bun test ./tests/workbench-btc-review.test.ts ./tests/workbench-btc-evidence.test.ts ./tests/workbench-btc-role-dispatch.test.ts` + `bun run check` (calibrated branch) |
| 01-12 T1-T2 | STAB-06 | `gh run list --workflow "Null calibration"` success |
| 01-13 T1-T2 | STAB-01 | protection readback; probe PR BLOCKED |
| 01-17 T1 | STAB-08 | `bun test ./tests/operator-session.test.ts ./tests/operator-session-http.test.ts ./tests/http.test.ts ./tests/agent-workbench-actions.test.ts` + typecheck (digest channel; plaintext env refused) |
| 01-17 T2 | STAB-01 | `bun test ./tests/operator-session-http.test.ts ./tests/http.test.ts ./tests/agent-workbench-actions.test.ts` (30 s waitForServer) |
| 01-17 T3 | STAB-08 | `bun test ./tests/operator-token-inheritance.test.ts ./tests/rclone-verification.test.ts` (real default-env child, Worker and Worker child inside the server) |
| 01-18 T1 | STAB-08 | `bun test ./tests/dashboard-launcher.test.ts` (Windows; digest handoff, injected post-spawn failure leaves no process) + PowerShell parse |
| 01-18 T2 | STAB-08 | grep checks on docs/WINDOWS_LAUNCHER.md |
| 01-19 T1 | STAB-08 | `bun test ./tests/operator-session.test.ts ./tests/operator-session-http.test.ts ./tests/http.test.ts` (five exact stops plus bounded legacy pause, 44 protected request cases including a future route, 403 origin and media checks) |
| 01-19 T2 | STAB-08 | `bunx playwright test e2e/kill-controls.pw.ts` (a tab without a session halts, cannot reset; both projects) |
| 01-20 T1-T2 | STAB-01 | `bun run test:e2e` twice, 0 failed, 0 flaky; 11 `waitForHealth(` call sites; no retries in playwright.config.ts |
| 01-21 T1 | STAB-07 | local `gitleaks git .` exit 0 + planted 64-hex `gitleaks dir` exit 3 |
| 01-21 T2 | STAB-01, STAB-02 | `bun run check` and Workbench `bun test ./test` under the 8.3 TEMP, no override |
| 01-21 T3 | STAB-02 | no TEMP/TMP write in ci.yml; `bun run test:e2e` under the 8.3 TEMP |
| 01-22 T1 | STAB-06 | `bun test ./tests/stage-a-null-calibration.test.ts ./tests/stage-a-null-diagnosis.test.ts` |
| 01-22 T2 | STAB-06 | discover `-p "test_protocol_pins.py"` and `-p "test_null_calibration_sources.py"`; `loadPlan` on the committed plan |
| 01-23 T1 | STAB-01 | `bun test ./tests/lighter-btc-candle-recorder.test.ts` (retry, rethrow identity, ordering) |
| 01-23 T2 | STAB-01 | `bun test ./tests/lighter-foundation-gate.test.ts` + uptill.txt grep |
| 01-24 T1-T2 | STAB-01, STAB-02, STAB-07 | `gh run list --workflow "Verify terminal"`: success on attempt 1 for two consecutive pushes; Null calibration push run success |



---

## Wave 0 Requirements

- [x] `research/pyproject.toml`, `research/uv.lock`, `research/.python-version`
- [x] `research/test_protocol_pins.py`, `research/protocol_pin_ledger.json`, `docs/PROTOCOL_PINS.md`
- [x] `research/stage_a_null_calibration_plan.json` (pinned before any run), `scripts/stage-a-null-calibration.ts`, runtime measurement
- [x] `tests/operator-session.test.ts`, `tests/stage-a-null-calibration.test.ts`, `tests/stage-a-null-diagnosis.test.ts`. The conditional calibrated-gate test was unnecessary because the base gate stayed in force.
- [x] `.gitleaks.toml`, `.gitleaksignore`

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| A failing check blocks merge into `main` | STAB-01 | Needs branch protection plus a real PR | Open a throwaway PR with a failing test and confirm GitHub blocks the merge. Then close it. |
| The launcher opens the browser already authorized | STAB-08 | Real Windows desktop session | Start ALGORY via the Windows launcher. The terminal loads and kill controls work with no manual token entry (plan 01-05; plan 01-15 repeats it for the bootstrap flow if A3 failed). |
| Operator approves the Stage A engine move | STAB-06 | Operator decision after plan check | Plan 01-11 Task 1 presents the frozen-plan inventory; wiring waits for "approve engine move". |

---

## Validation Sign-Off

- [x] Automated checks and manual-only checks are mapped above.
- [x] The task map provides continuous automated sampling and identifies conditional checks.
- [x] Wave 0 dependencies are present for all triggered work.
- [x] Test commands terminate without watch mode.
- [x] Quick checks fit the 120-second target (42 session and HTTP tests in 2.77s, 22 archive and registry cases in 8.44s including one platform skip). The full suites and calibration take longer.
- [x] `nyquist_compliant: true` set in frontmatter.

The negative merge probe was blocked and closed unmerged (PR #1). The operator confirmed the Windows Brave bootstrap flow after the fragment failure. The new unsigned halt and denied reset were verified in both automated Edge projects. No gate change was indicated, so engine-move approval was not triggered.

**Evidence:** See `01-VERIFICATION.md` and `docs/CI.md` for the actual push records.
