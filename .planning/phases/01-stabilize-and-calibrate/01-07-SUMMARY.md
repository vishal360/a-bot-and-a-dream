---
phase: 01-stabilize-and-calibrate
plan: 07
subsystem: research-calibration
tags: [stage-a, null-calibration, pre-registration, bootstrap, STAB-06]
requires:
  - "01-01 (research/.venv with arch 8.0.0 for the statistics worker)"
provides:
  - "research/stage_a_null_calibration_plan.json: pre-registered plan, LF sha256 0aee8d2de9bd4b1357c0603e3cb02a7170a1b3a87ea8866e7180665f6e085e1b, committed alone in ec0316b"
  - "scripts/stage-a-null-dgp.ts: NULL_DGPS, nullTape, signStream, wilson95, NullCalibrationPlan"
  - "scripts/stage-a-null-calibration.ts: run (sharded) and merge CLI around the unchanged evaluateStageA; exports PLAN_LF_SHA256, loadPlan, summarize, stableJson, lfSha256"
affects:
  - "01-09 (runs the 3 x 200 measurement with this harness)"
  - "01-10 (adds --gate calibrated if the measurement requires tightening)"
  - "01-12 (CI job and its cadence, using the measured runtime below)"
tech-stack:
  added: []
  patterns:
    - "Keyed SHA-256 counter stream, MSB-first bits; generation uses only float64 multiply/add/compare"
    - "Shard files plus a byte-stable merged receipt (sorted keys, LF)"
    - "RESULT/REFUSED stdout lines; exit 0 accepted, 1 not accepted, 2 refused"
key-files:
  created:
    - research/stage_a_null_calibration_plan.json
    - scripts/stage-a-null-dgp.ts
    - tests/stage-a-null-dgp.test.ts
    - scripts/stage-a-null-calibration.ts
  modified: []
key-decisions:
  - "Plan JSON fixes bit and uint32 semantics explicitly: uint32 is the next 32 bits of the same stream (not byte-aligned), the regime switch draw happens before every hour after the first, and seed-set familyIndexes are inclusive [from, to] ranges"
  - "A single run (shard) exits 1 when any dgp already exceeds the acceptance limit, since counts only grow on merge; otherwise 0"
  - "Merge also refuses shards that disagree on dgps, family range, shard count, source pins, Bun runtime or worker runtime, so a receipt never records one runtime for mixed evidence"
requirements-completed: []
duration: 25min
completed: 2026-12-12
---

# Phase 01 Plan 07: Stage A Null-Calibration Pre-Registration and Harness Summary

**Hash-pinned null-calibration plan committed alone first, then three deterministic edge-free tape generators and a sharded CLI that measures the unchanged production `evaluateStageA` on them.**

## Performance

- **Duration:** about 25 min
- **Completed:** 2026-12-12
- **Tasks:** 3/3
- **Files created:** 4

## Accomplishments

- Pre-registered every measurement choice (DGPs, PRNG, seed sets, gate settings, source pins, endpoints, k grid, CI cadence rule) in `research/stage_a_null_calibration_plan.json`, committed alone in `ec0316b` before any harness code existed.
- Plan LF sha256: `0aee8d2de9bd4b1357c0603e3cb02a7170a1b3a87ea8866e7180665f6e085e1b`. This is `PLAN_LF_SHA256` in the CLI.
- `nullTape` produces iid, dependent-residual and volatility-regimes tapes that `validateStageATape` accepts, byte-identical for the same arguments. 11 tests cover validity, determinism, OHLC chain, funding shape, martingale sanity, regime scales, bit order, Wilson interval, input refusal and the no-transcendental-Math rule.
- The CLI refuses (exit 2, `REFUSED ...`) on a changed plan byte, a source pin mismatch, unknown arguments, `--out` under `data/verified-evidence` (checked through the real path too), any gate other than `base`, and on merges that overlap, miss families or disagree.

## Smoke run (not an endpoint)

- Seed set `smoke`, all three dgps, families 0-1, two shards in parallel, merged: 6 rows, 0 survivors, each row has two rules with two cost-5 intervals (blocks 7 and 14).
- Worker runtime recorded in the receipt: Python 3.12.16, arch 8.0.0, numpy 2.5.5 (research/.venv); Bun 1.4.4, win32.
- Timing: summed compute 67.8 s for 6 families, so about **11.3 s per family serial** (a cold first single-family run took 17.7 s). Two shards gave 33.9 s wall for 6 families.
- **Runtime estimate for 01-09:** the full 600-family run is about 113 min serial, or about 28 min with 4 shards. That exceeds the plan's 10-minute threshold, so under the pre-registered cadence rule the CI job runs on Stage A/statistics path changes, nightly and on manual dispatch, and is not a required check. 01-09 should confirm with the measured full-run figure.
- Receipt was written to a temp directory outside the repo and not committed.

## Task Commits

1. **Task 1: Pre-register the measurement plan** - `ec0316b` (docs), plan file only
2. **Task 2: Null tape generators and Wilson interval** - `cb97092` (test, RED), `503cc82` (feat, GREEN)
3. **Task 3: Measurement CLI, sharding, merge, smoke** - `7c09efd` (feat)

## Files Created

- `research/stage_a_null_calibration_plan.json` - the pre-registration
- `scripts/stage-a-null-dgp.ts` - generators, `signStream`, `wilson95`
- `tests/stage-a-null-dgp.test.ts` - 11 tests
- `scripts/stage-a-null-calibration.ts` - `run` and `merge` CLI

## Decisions Made

- Bit-level PRNG semantics, the timing of the regime switch draw, and inclusive family ranges are written out in the plan JSON, so 01-09 has nothing left to interpret.
- A shard exits 1 if a dgp is already over the acceptance limit (counts only grow on merge). The receipt exit code (0 or 1) is the endpoint.
- Merge refuses runtime disagreements between shards (Bun version, platform, worker python/arch/numpy). This is stricter than the plan text and keeps the receipt's single runtime field true.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Key-order-sensitive comparison in merge**
- **Found during:** Task 3 smoke merge
- **Issue:** Merge compared shard source pins (sorted keys after `stableJson`) with freshly computed pins (plan order) using `JSON.stringify` and refused a valid merge.
- **Fix:** All merge agreement checks compare `stableJson` forms.
- **Files modified:** scripts/stage-a-null-calibration.ts (before its first commit)
- **Commit:** 7c09efd

Otherwise the plan was executed as written.

## Verification

- `bun test ./tests/stage-a-null-dgp.test.ts`: 11 pass.
- `bun run typecheck`: exit 0. `bun run build`: exit 0.
- `bun run check`: exit 1 on this machine. 1244 of 1266 tests pass. The 2 failures are in `tests/lighter-btc-candle-recorder.test.ts`, the known Windows flake recorded in deferred-items.md from 01-03; a rerun of that file gave 26/1 and then 27/0. The build step was rerun on its own and passed. No failure involves a file from this plan.
- `git diff --exit-code -- src/btc-stage-a.ts research/btc_trial_statistics.py src/btc-statistics-worker.ts`: exit 0.
- Plan acceptance greps: no `Math.(log|exp|sin|cos)` in the generator, one `Math.sqrt` (in `wilson95`), and `evaluateStageA(` appears in the CLI.

## Known Stubs

- `--gate` accepts only `base`. The calibrated gate is plan 01-10's job and only exists if 01-09's measurement requires it.

## Next Phase Readiness

- 01-09 can run `run --seed-set measurement` with `ALGORY_RESEARCH_PYTHON=research/.venv/Scripts/python.exe`, sharded, then `merge`. STAB-06 stays open until the measurement and any calibration land.

## Self-Check: PASSED

- FOUND: research/stage_a_null_calibration_plan.json, scripts/stage-a-null-dgp.ts, tests/stage-a-null-dgp.test.ts, scripts/stage-a-null-calibration.ts
- FOUND commits: ec0316b, cb97092, 503cc82, 7c09efd
- ec0316b lists only the plan file and precedes every commit touching scripts/stage-a-null-calibration.ts
