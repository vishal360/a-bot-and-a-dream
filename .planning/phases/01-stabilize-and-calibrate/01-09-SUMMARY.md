---
phase: 01-stabilize-and-calibrate
plan: 09
subsystem: research-calibration
tags: [stage-a, null-calibration, bootstrap, STAB-06]
requires:
  - "01-01 (research/.venv: Python 3.12.16, arch 8.0.0, numpy 2.5.5)"
  - "01-07 (pre-registered plan ec0316b, null tape generators, sharded measurement CLI)"
provides:
  - "research/stage_a_null_calibration_measurement_receipt.json: 600-row base-gate receipt, LF sha256 fd2557175ce30b3dd1ec119e5dcd2a6be140d0bc40a587c656683316290b7623"
  - "research/stage_a_null_calibration_decision.json: decision no-gate-change, cadence path-filtered-nightly, measuredComputeMs 8406495"
  - "scripts/stage-a-null-diagnosis.ts: diagnose, decide, cadence and a RESULT-line CLI"
  - "docs/BTC_TRIAL_STATISTICS.md section 'Stage A null calibration (Phase 1, 2026-12)'"
affects:
  - "01-10 (calibrated gate): not needed, decision is no-gate-change"
  - "01-11 (confirmation): not needed, decision is no-gate-change"
  - "01-12 (CI job): base gate on the measurement set, path-filtered + nightly + manual, not a required check"
  - "01-13 (reads the decision file)"
tech-stack:
  added: []
  patterns:
    - "Decision derived mechanically by decide() from receipt rows, never from the stored summary"
key-files:
  created:
    - research/stage_a_null_calibration_measurement_receipt.json
    - research/stage_a_null_calibration_decision.json
    - scripts/stage-a-null-diagnosis.ts
    - tests/stage-a-null-diagnosis.test.ts
  modified:
    - docs/BTC_TRIAL_STATISTICS.md
key-decisions:
  - "Stage A null calibration: no gate change; base gate false passes iid 0/200, dependent-residual 0/200, volatility-regimes 1/200 (pre-registered limit 10/200)"
  - "Stage A null-calibration CI cadence is path-filtered-nightly: summed compute 8,406,495 ms exceeds the pre-registered 10-minute rule"
  - "The 14.5-17.5% figure is the item-43 worker stress study, not the production gate; the bootstrap SD shortfall is present under production settings (ratios 0.555-1.017) but the two-lane conjunction and the cost-5 drag keep the family rate low"
requirements-completed: []
duration: 75min
completed: 2026-12-12
---

# Phase 01 Plan 09: Stage A Null-Calibration Measurement and Diagnosis Summary

**The unchanged production Stage A gate passed 0, 0 and 1 of 200 edge-free null families (iid, dependent-residual, volatility-regimes), so the pre-registered outcome is no gate change, with a path-filtered nightly CI cadence.**

## Performance

- **Duration:** about 75 min (measurement wall time 23.5 min)
- **Completed:** 2026-12-12
- **Tasks:** 2/2
- **Files:** 4 created, 1 modified

## Primary endpoint (measurement seed set, families 0-199, base gate)

| Null process | False passes | Rate | Wilson 95% | Accepted (<= 10/200) |
| --- | ---: | ---: | ---: | --- |
| iid | 0/200 | 0.0% | 0.000-1.885% | yes |
| dependent-residual | 0/200 | 0.0% | 0.000-1.885% | yes |
| volatility-regimes | 1/200 | 0.5% | 0.088-2.777% | yes |

- Merge exit code 0. All six shards exited 0 on the first run; nothing was rerun.
- The one false pass: volatility-regimes family 129, survivor `btc-hourly-failed-auction-v1`, exposure 14.5%.
- Receipt LF sha256: `fd2557175ce30b3dd1ec119e5dcd2a6be140d0bc40a587c656683316290b7623` (2.1 MB, 600 rows). `planLfSha256` equals `PLAN_LF_SHA256` (`0aee8d2d...e085e1b`).

## Runtime (cadence input)

- Six shards (`--shard i/6`) in parallel, outputs in a temp directory outside the repo, on a 16-thread Windows 11 Pro machine.
- Wall time 1,412,640 ms (23.5 min). Summed computeMs 8,406,495 ms (140.1 min, about 14 s per family under six-way contention; the 01-07 single-process smoke rate was 11.3 s).
- Runtime: Bun 1.4.4, win32; worker Python 3.12.16, arch 8.0.0, numpy 2.5.5 (`research/.venv`).
- Cadence by the pre-registered rule: 140.1 min > 10 min, so `path-filtered-nightly`. The smoke rate (about 113 min serial) gives the same answer.

## Pre-registered diagnostics

- Per-rule marginal passes: 0/0 (iid), 0/0 (dependent-residual), trend breadth 0 and failed auction 1 (volatility-regimes).
- Statistical-criterion passes (both cost-5 verdicts `passed-criteria`): 0, 0, 1.
- Trend breadth had no interval (under 25 closed cycles) in 6, 8 and 5 families; those rows are excluded from SD ratios and counted separately.
- Bootstrap SD ratio (median interval SD / across-family SD of the mean), range over rules, lanes and blocks: iid 0.816-1.017, dependent-residual 0.555-0.831, volatility-regimes 0.772-0.988. 14-day blocks are lower than 7-day blocks in every cell.
- Horizon factor not run (applies only to a process over the limit).

## Diagnosis (written in docs/BTC_TRIAL_STATISTICS.md)

- The old 14.5-17.5% figure is the item-43 worker stress study (hourly, 27-hour residual, 4 members, 9750 one-sided, no floor, 500/2,000 replications), not the production gate.
- The SD-underestimation mechanism is confirmed under production settings, strongest under the 27-day funding residual. Descriptively, the dependent-residual failed-auction flat lane cleared its floor in 10/200 families at each block (9 at both), about 5% against a nominal 0.625%. None of those 9 families cleared the funded-hold lane, which nets out the funding residual. All cost-5 lane means sit 0.26-1.03 across-family SDs below zero. Those two facts keep the family rate low.
- Stated limits: two funded rules, three processes, 90-day horizon.

## Real-worker tests (information only, not enabled in CI)

- Command: `ALGORY_VERIFY_REAL_BTC_WORKER=1 bun test ./tests/btc-stage-a.test.ts ./tests/btc-stage-a-campaign.test.ts ./tests/btc-stage-a-provenance-entry.test.ts ./tests/btc-preflight-binding.test.ts`, with `ALGORY_RESEARCH_PYTHON` set to `research/.venv/Scripts/python.exe` and TEMP/TMP set to a long path. Run once, after the measurement finished.
- Result: **41 pass, 0 fail**, 738 expect() calls, 334.1 s, exit 0. No failure message to record.
- docs/CI.md still keeps these tests out of Phase 1 CI. That decision was not changed here.

## Task Commits

1. **Task 1: 3 x 200 measurement receipt** - `e1b82d9` (feat)
2. **Task 2: diagnostics, decision, written diagnosis** - `ef633cc` (test, RED), `b0e5b8b` (feat, GREEN), `5111002` (docs: decision file and docs section)

## Decisions Made

- Ran six shards as the plan specified (the orchestrator's note suggested four as an example).
- Ran the real-worker tests after the measurement finished, so they did not inflate the measured computeMs.
- The decision file also carries a `measurement` block (families, falsePasses, wilson95 per dgp) beside the fields the plan lists, so consumers need not open the 2.1 MB receipt.
- `decide()` counts survivors from rows, not from the receipt's stored summary. The CLI refuses to write a decision unless the receipt is the base gate on the measurement set with exactly 200 distinct in-range families per dgp.

## Deviations from Plan

None - plan executed exactly as written. The extra lane-level check in the docs (floor clears per lane on dependent-residual, lane-mean centring) is labelled there as descriptive and not pre-registered.

## TDD Gate Compliance

RED `ef633cc` (module missing, 1 fail) precedes GREEN `b0e5b8b` (8 pass). No refactor commit.

## Verification

- Task 1 verify printed `{'dependent-residual': 0, 'iid': 0, 'volatility-regimes': 1}`.
- `bun test ./tests/stage-a-null-diagnosis.test.ts`: 8 pass. The diagnosis CLI prints a RESULT line, exit 0.
- Decision check printed `no-gate-change path-filtered-nightly`, matching merge exit 0.
- `grep -c "Stage A null calibration (Phase 1" docs/BTC_TRIAL_STATISTICS.md` is 1; `git diff 8c451e3 -- docs/BTC_TRIAL_STATISTICS.md | grep -c "^-[^-]"` is 0.
- `git diff --exit-code -- src/btc-stage-a.ts research/btc_trial_statistics.py research/stage_a_null_calibration_plan.json` exits 0.
- `tsc --noEmit -p .` reported no errors. `bun run check` was not run, because plan 01-04 was editing `src/web` concurrently.

## Known Stubs

None. `inflation` and `confirmation` are `null` in the decision file by design: they are filled only when the decision is tighten.

## Next Phase Readiness

- Plans 01-10 and 01-11 are not needed: the decision is no-gate-change.
- 01-12 adds the CI job: base gate, measurement set, path-filtered + nightly + manual dispatch, not required. STAB-06 stays open until 01-12 lands.

## Self-Check: PASSED

- FOUND: research/stage_a_null_calibration_measurement_receipt.json, research/stage_a_null_calibration_decision.json, scripts/stage-a-null-diagnosis.ts, tests/stage-a-null-diagnosis.test.ts, docs/BTC_TRIAL_STATISTICS.md
- FOUND commits: e1b82d9, ef633cc, b0e5b8b, 5111002
