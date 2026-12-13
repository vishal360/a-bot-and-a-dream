---
phase: 01-stabilize-and-calibrate
plan: 12
subsystem: ci
tags: [ci, github-actions, null-calibration, stage-a, STAB-06, STAB-01]
requires:
  - "01-07 (pre-registered plan, sharded measurement CLI scripts/stage-a-null-calibration.ts)"
  - "01-09 (decision file: no-gate-change, path-filtered-nightly, measuredComputeMs 8406495)"
  - "01-06, 01-08 (ci.yml action pins, setup-uv, ALGORY_RESEARCH_PYTHON, check names)"
  - "01-10, 01-11, 01-16 (not triggered; their docs commits pushed here)"
provides:
  - ".github/workflows/null-calibration.yml: 12-shard matrix plus merge job null-calibration"
  - "First successful Null calibration run on main: 49047718086 (push, 6b406ee); dispatch run 49048206321 also green"
  - "CI receipt: iid 0/200, dependent-residual 0/200, volatility-regimes 1/200 (family 129); 600 rows byte-identical to the Windows measurement receipt"
  - "docs/CI.md Null calibration section"
affects:
  - "01-13 (branch protection: null-calibration is NOT a required check; required stay secret-scan, suites (ubuntu-latest), suites (windows-latest))"
tech-stack:
  added: []
  patterns:
    - "Gate in force read from the decision file at run time with jq; fails closed if inflation is set"
    - "Shard artifacts and the merge job run under !cancelled(), so a shard over the limit still yields a receipt"
key-files:
  created:
    - .github/workflows/null-calibration.yml
    - .planning/phases/01-stabilize-and-calibrate/01-12-SUMMARY.md
  modified:
    - docs/CI.md
decisions:
  - "Phase 01: null calibration runs as 12 shards (ceil(8,406,495 ms / 8 min) = 18, capped at 12); first CI wall time 4.2 min, summed computeMs 2,330,249 ms"
  - "Phase 01: Null calibration is not a required check (path-filtered-nightly cadence); a regression fails the matching push/PR run and the nightly run"
  - "Phase 01: Stage A base gate null result reproduces across OS: all 600 Linux CI rows equal the Windows measurement rows"
metrics:
  duration: "about 15 min"
  completed: "2026-12-13"
  tasks: 2
  files: 2
---

# Phase 01 Plan 12: Null-Calibration CI Workflow Summary

A sharded GitHub Actions workflow now runs the Stage A base gate over the 600 measurement null families on every Stage A or statistics change and nightly. Its first run on main passed with 0, 0 and 1 false passes out of 200, the same rows the Windows measurement produced.

## What was built

- `.github/workflows/null-calibration.yml` ("Null calibration"):
  - Triggers: `push` to `main` and `pull_request`, both with the plan's paths filter (the same list twice). Also nightly at `17 3 * * *` and `workflow_dispatch`.
  - `permissions: contents: read`, plus the same LangSmith env as `ci.yml`.
  - `shard`: ubuntu-latest, 40 min timeout, matrix of shards 0-11, `fail-fast: false`. It uses the SHA-pinned checkout, setup-bun 1.4.4 and setup-uv 0.13.15 with cache. Then it runs `uv sync --project research --locked`, points `ALGORY_RESEARCH_PYTHON` at `research/.venv/bin/python` and runs `bun install --frozen-lockfile`. It reads `gateInForce.gate` and `gateInForce.seedSet` with `jq` and refuses if `inflation` is non-null. Finally it runs `run --gate <gate> --seed-set <seed> --shard i/12` and uploads `shard-i.json`.
  - `null-calibration` (the check name): needs `shard`, 10 min timeout. It downloads all shard artifacts, runs `merge`, and always uploads `receipt.json` as `null-calibration-receipt`. Its exit code is the merge exit code: 1 when any process is over 10/200, 2 on refusal.
  - Every `uses:` is pinned to a 40-character SHA. The new pin is `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333` (v8.0.2), checked with `gh api` as a commit in `actions/download-artifact`.
- `docs/CI.md` "Null calibration" section: triggers and why, shard count, gate and seed set, the first run's id and URL, per-process counts, how to run it manually, and that it is not a required check.

## Runs

| Run | Event | Commit | Conclusion |
|---|---|---|---|
| 49047718086 Null calibration | push | 6b406ee | success (12 shards + merge) |
| 49048206321 Null calibration | workflow_dispatch | 6b406ee | success (13/13 jobs) |
| 49047718108 Verify terminal | push | 6b406ee | success: secret-scan, suites (ubuntu-latest), suites (windows-latest) |

Receipt of run 49047718086:
- 600 rows, 200 per process. Gate `base`, seed set `measurement`, horizon 90 days.
- Runtime: linux, Bun 1.4.4, Python 3.12.16, arch 8.0.0, numpy 2.5.5.
- Wall time 251,651 ms. Summed computeMs 2,330,249 ms.

| Process | False passes | Wilson 95% |
|---|---|---|
| iid | 0/200 | 0 to 0.0188 |
| dependent-residual | 0/200 | 0 to 0.0188 |
| volatility-regimes | 1/200 (family 129, failed-auction rule) | 0.0009 to 0.0278 |

All 600 rows are byte-identical to `research/stage_a_null_calibration_measurement_receipt.json`, which was measured on win32.

## Verification

- The plan's verify command (Bun.YAML parse with both jobs present) printed `ok`.
- The unpinned `uses:` count is 0. The file contains 1 `schedule:` and 2 `paths:`.
- A local smoke run with the workflow's exact flags (`--dgp iid --families 0-1 --shard 0/12`) exited 0.
- Gitleaks history scan before the push: 147 commits, no leaks.
- The push to `origin/main` was a fast-forward (`66666ed..6b406ee`).
- `gh run list --workflow "Null calibration" --branch main` shows at least 1 success.
- `grep -A3 "Null calibration" docs/CI.md | grep -c -E "run|https://github.com"` returns 5.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing critical functionality] Fail closed on a calibrated gate**
- **Found during:** Task 1
- **Issue:** The harness only implements the base gate. If a later decision sets `inflation`, passing only `gate`/`seedSet` would silently run the uninflated gate.
- **Fix:** The decision-reading step exits 1 when `inflation` is non-null.
- **Files modified:** .github/workflows/null-calibration.yml
- **Commit:** 6b406ee

**2. [Rule 2 - Missing critical functionality] Receipt survives an over-limit shard**
- **Found during:** Task 1
- **Issue:** A shard exits 1 when its own rows already exceed the limit. A plain `needs: shard` would then skip the merge, and no receipt would be uploaded, contrary to "always upload receipt.json".
- **Fix:** The shard upload and the merge job run under `!cancelled()`. Shard upload uses `if-no-files-found: error`. The merge still refuses (exit 2) on missing shards, so nothing gets weaker.
- **Files modified:** .github/workflows/null-calibration.yml
- **Commit:** 6b406ee

**3. [Rule 3 - Blocking] New action pin for download-artifact**
- **Found during:** Task 1
- **Issue:** `ci.yml` has no `actions/download-artifact` pin to reuse.
- **Fix:** Pinned v8.0.2 by commit SHA, the release paired with the upload-artifact v7 already in use.
- **Commit:** 6b406ee

### Other notes
- The push itself started the first run, because the workflow file matches its own paths filter. I then ran `gh workflow run` after that run finished, to prove the manual path without two 12-job matrices competing for runners.
- Task 1 used commit type `ci` instead of `feat`/`chore`.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: .github/workflows/null-calibration.yml
- FOUND: docs/CI.md (Null calibration section)
- FOUND: commit 6b406ee
- FOUND: commit 97efe60
