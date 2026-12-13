---
phase: 01-stabilize-and-calibrate
plan: 08
subsystem: ci
tags: [ci, github-actions, windows, triage, STAB-01, STAB-02]
requires:
  - "01-01..01-07, 01-09, 01-14, 01-15 (all phase work pushed in this plan)"
  - "01-06 (ci.yml suites matrix, secret-scan, Windows long-path TEMP step)"
provides:
  - "Phase work on origin/main (fast-forward 0f12ba7..f7223b4)"
  - "First fully green 'Verify terminal' run on main: 49044635248 at dbac4d6"
  - "Real check names: suites (ubuntu-latest), suites (windows-latest), secret-scan"
  - "Failure probe run 49045425940: both suites jobs concluded failure; probe branch deleted"
  - "docs/CI.md: First green run section, pwsh 7 PSModulePath fact, triage fix list"
affects:
  - "01-13 (branch protection can now require the three check names above)"
  - "01-12 (null-calibration workflow joins the same CI facts)"
tech-stack:
  added: []
  patterns:
    - "Windows PowerShell 5.1 children spawned from CI-hosted tests drop the pwsh 7 PSModulePath"
    - "Launcher output captured to files, not pipes, when the launched process outlives the launcher"
    - "Atomic heartbeat rename retries only a transient win32 sharing error on a regular-file target, bounded at 3 s"
key-files:
  created:
    - .planning/phases/01-stabilize-and-calibrate/01-08-SUMMARY.md
  modified:
    - research/item66_shadow_uncertainty.py
    - research/item66_shadow_priced_uncertainty.py
    - src/lighter-btc-candle-recorder.ts
    - tests/dashboard-launcher.test.ts
    - docs/CI.md
    - .planning/phases/01-stabilize-and-calibrate/deferred-items.md
decisions:
  - "Phase 01: CI check names for branch protection are suites (ubuntu-latest), suites (windows-latest) and secret-scan (from run 49044635248)"
  - "Phase 01: the candle-recorder Windows flake is fixed in the recorder (bounded EPERM/EACCES/EBUSY retry of the heartbeat rename), not by changing the test"
  - "Phase 01: the launcher test removes PSModulePath for its powershell.exe children, matching how Dashboard.cmd runs"
metrics:
  duration: "about 100 min"
  completed: "2026-12-13"
  tasks: 2
  files: 6
---

# Phase 01 Plan 08: First CI Runs and Triage Summary

The phase work is on origin/main, and "Verify terminal" run 49044635248 at `dbac4d6` passed all three checks: `suites (ubuntu-latest)`, `suites (windows-latest)` and `secret-scan`. Five commits fixed four real faults in the first runs: a hard-coded Bun path in a research module, a pipe-inheritance hang in the launcher test, a Windows rename race in the candle recorder, and a pwsh 7 module path that broke Windows PowerShell 5.1 inside CI. A deliberate failing test on a throwaway branch failed both suites jobs.

## Tasks

| Task | Name | Commits | Files |
|------|------|---------|-------|
| 1 | Local full-suite gate, push, watch the first run | (push only) | none |
| 2 | Triage to green on both OSes; failure probe; docs/CI.md | ea5b8b4, 3dcbc55, 7929321, d1417cc, 178d9ac, dbac4d6, f7223b4 | research/item66_shadow_uncertainty.py, research/item66_shadow_priced_uncertainty.py, tests/dashboard-launcher.test.ts, src/lighter-btc-candle-recorder.ts, docs/CI.md |

## Task 1: local gate and first push

Local results on this Windows machine before the push. TEMP/TMP were set to the long path `C:\Users\awperation\AppData\Local\Temp\algory-0108` for the Bun suites.

- gitleaks 8.30.1 `git . --config .gitleaks.toml --gitleaks-ignore-path .gitleaksignore --redact --no-banner --exit-code 1`: 135 commits scanned, no leaks, exit 0.
- `bun run check`: 1274 pass, 20 skip, 0 fail (1294 tests, 158 files), build ok, exit 0.
- Workbench `bun test ./test`: 92 pass, 0 fail.
- Python research unittest (uv, locked): 164 tests OK. scripts/azure: 38 tests OK (2 skipped locally because `bun` is not on this machine's PATH; both ran in CI).
- `bun run test:e2e`: 24 passed.
- `git push origin main`: `0f12ba7..15404e3  main -> main`, a fast-forward of 90 commits. No force was used. Later pushes were also fast-forwards, ending at `f7223b4`.
- First run 49037962941 for `15404e3`: secret-scan passed; both suites jobs failed at "Python unittest (research)".

## Task 2: triage runs

| Run | Head | Result | Cause | Fix |
|-----|------|--------|-------|-----|
| 49037962941 | 15404e3 | both suites fail | `test_item66_shadow_priced_uncertainty` setUpClass spawned `../.tools/bun-1.4.4/bun-windows-x64/bun.exe`, which exists only on the operator machine | ea5b8b4 |
| 49038397618 | ea5b8b4 | Windows fails | Launcher test: 63.9 s, then `EBUSY` in cleanup. A cold Start's `Start-Process` gives the long-lived server the launcher's inherited stdout/stderr pipe handles, so `Bun.spawnSync` never saw EOF and waited for its 60 s timeout. Reproduced locally (that one spawn took 60 002 ms) | 3dcbc55 |
| 49040309562 | 7929321 | Windows fails | Launcher test cleanup `EBUSY` (7.1 s) | d1417cc (bounded wait; did not fix it) |
| 49041409483 (2 attempts) | d1417cc | Windows fails | Root stayed busy for the full 15 s, so a process was still alive. Attempt 1 also failed `operator-session-http` readiness once (see Deferred) | 178d9ac (diagnostics) |
| 49042969293 | 178d9ac | Windows fails | The diagnostics showed run outputs and server logs but no `owner.json` or token file, and one `bun.exe` still running. So Start spawned the server, then failed in `Save-OperatorToken` before recording ownership, and the earlier `finally` error had hidden the assertion failure. CI `run:` steps use pwsh 7, and its `PSModulePath` stops Windows PowerShell 5.1 from loading `Microsoft.PowerShell.Security` (`Get-Acl`, `ConvertTo-SecureString`) | dbac4d6 |
| 49044635248 | dbac4d6 | all green | | |

The candle-recorder flake was fixed before CI hit it. `tests/lighter-btc-candle-recorder.test.ts` failed in 10 of 15 local runs. Every failure traced to `EPERM` from `renameSync` onto `capture.ndjson.heartbeat.json`, which explains each observed symptom: the heartbeat failure was appended to `reason`, or the heartbeat stayed at `recording`. A standalone probe showed the `EPERM` only in directories where the first heartbeat was published by `linkSync` followed by unlinking the temp name. It hit 2 to 5 of every 1000 rounds there and none in 4800 rename-only or link-kept rounds, and it cleared within 75 to 1369 ms. Fix 7929321 adds `replaceFile()`. It keeps the atomic rename and retries only `EPERM`/`EACCES`/`EBUSY` on win32 when the target is a regular file, for at most 3 s, then throws as before. After the fix, 20 of 20 runs passed. The existing test that turns the heartbeat into a directory still fails immediately, because a directory is not a regular file.

### Acceptance evidence (run 49044635248, HEAD dbac4d6 at the time)

- Check runs with conclusion success: `secret-scan,suites (ubuntu-latest),suites (windows-latest)`.
- Windows job log: `TEMP=C:\Users\RUNNER~1\AppData\Local\Temp TMP=C:\Users\RUNNER~1\AppData\Local\Temp`. The Python suites (164 OK with 1 skip, and 38 OK) ran under it.
- `grep -c -E "\(pass\) Windows launcher" windows.log` = 1; `grep -c -E "\(skip\).*(Windows launcher|dashboard-launcher)" windows.log` = 0.
- Edge: "Edge present" on both images; no install ran.
- Counts, Windows / Linux: root Bun 1274 pass 20 skip / 1273 pass 21 skip, 0 fail on both; Workbench 85 pass 7 skip on both; Playwright 24 passed on both.
- Failure probe: run 49045425940 on `gsd/phase-01-failure-probe` (commit `ffaabe4`, `tests/zz-failure-probe.test.ts` expecting 1 to be 2). Both `suites (ubuntu-latest)` and `suites (windows-latest)` concluded `failure` at the root suite step with `(fail) deliberate failure probe`; secret-scan passed. Afterwards, `git ls-remote origin gsd/phase-01-failure-probe` and `git branch --list gsd/phase-01-failure-probe` both printed nothing.
- `git diff --name-only 8c451e3 -- package.json bun.lock src/path-safety.ts src/store.ts src/domain.ts src/paper-math.ts src/btc-stage-a.ts research/btc_trial_statistics.py research/requirements.txt .gitattributes` prints `.gitattributes`. The only commit that touches it is `9e31736` (plan 01-02, operator-approved, recorded in deferred-items.md). No 01-08 commit touches any listed file, any observer-pinned feed file, `data/`, or `.github/`.
- `grep -c "suites (windows-latest)" docs/CI.md` = 3.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] item66 priced replay required the operator machine's Bun path**
- **Found during:** Task 2, run 49037962941
- **Issue:** `create_fixture` and the priced replay used `BUN` directly. The unpriced comparator already fell back to the Bun on PATH.
- **Fix:** one `bun_executable()` helper in `item66_shadow_uncertainty.py`, used by both modules. Neither module's bytes are pinned anywhere.
- **Files modified:** research/item66_shadow_uncertainty.py, research/item66_shadow_priced_uncertainty.py
- **Commit:** ea5b8b4

**2. [Rule 1 - Bug] Launcher test hung on inherited pipes**
- **Found during:** Task 2, run 49038397618
- **Fix:** `run()` writes each launcher action's stdout/stderr to files in the fixture root. Locally the test dropped from 67 s to 9 s, and the full local root suite from 292 s to 178 s.
- **Files modified:** tests/dashboard-launcher.test.ts
- **Commit:** 3dcbc55

**3. [Rule 1 - Bug] Candle recorder heartbeat rename race on Windows (the known flake)**
- **Found during:** Task 1 and Task 2 (reproduced locally; deferred since 01-03)
- **Fix:** bounded, platform-limited retry of the atomic heartbeat rename. Not an observer-pinned file and not a guard: on timeout or any other error the recorder fails closed exactly as before.
- **Files modified:** src/lighter-btc-candle-recorder.ts
- **Commit:** 7929321

**4. [Rule 1 - Bug] Launcher test under pwsh 7's PSModulePath, and cleanup hiding the first failure**
- **Found during:** Task 2, runs 49040309562 to 49042969293
- **Fix:** d1417cc added a bounded EBUSY wait. Its 15 s budget was wrong, because the cause was a live orphaned server. 178d9ac changed the wait to 5 s and added holder diagnostics. dbac4d6 removed `PSModulePath` for the test's `powershell.exe` children and made cleanup append to the first error instead of replacing it. No assertion was changed or skipped.
- **Files modified:** tests/dashboard-launcher.test.ts
- **Commits:** d1417cc, 178d9ac, dbac4d6

### Plan constraint note

The plan says "Never set TEMP/TMP in the workflow". `ci.yml` still has the long-path TEMP step for the Bun and Playwright suites on Windows. Plan 01-06 added it, and it was not changed here. The Python suites still run under the runner's `RUNNER~1` TEMP, which is what this plan's must-have checks. Removing the step needs the bare-`tmpdir()` root tests fixed first (deferred-items.md).

The triage used five pushes, the plan's limit, and converged on the fifth (dbac4d6).

## Deferred Issues

Logged in `deferred-items.md` under "Found during 01-08":
- `scripts/dashboard-control.ps1` leaves an unowned server running if Start fails after `Start-Process` (production launcher fix suggested, not made).
- `tests/operator-session-http.test.ts` readiness wait (about 10 s) failed once on Windows (run 49041409483 attempt 1) and passed in every other run.
- The Windows long-path TEMP step remains in `ci.yml`.
- `research/verify_failed_auction_*.py` still require the pinned `../.tools` Bun by design and have no tests.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: .planning/phases/01-stabilize-and-calibrate/01-08-SUMMARY.md, docs/CI.md, research/item66_shadow_uncertainty.py, research/item66_shadow_priced_uncertainty.py, src/lighter-btc-candle-recorder.ts, tests/dashboard-launcher.test.ts
- FOUND commits: ea5b8b4, 3dcbc55, 7929321, d1417cc, 178d9ac, dbac4d6, f7223b4
