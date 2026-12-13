---
phase: 01-stabilize-and-calibrate
plan: 10
subsystem: research-calibration
tags: [stage-a, null-calibration, conditional, skipped, STAB-06]
requires:
  - "01-09 (research/stage_a_null_calibration_decision.json: decision no-gate-change)"
provides:
  - "Record that the calibrated-gate plan was not triggered; the base Stage A gate stays in force"
affects:
  - "01-11 (skips: gateInForce.gate is base)"
  - "01-16 (skips: gateInForce.gate is base)"
tech-stack:
  added: []
  patterns: []
key-files:
  created: []
  modified: []
key-decisions:
  - "Plan 01-10 not triggered (decision: no-gate-change): no calibrated gate module, property test or confirmation run is built; base gate false passes were 0/200, 0/200 and 1/200 against the pre-registered limit of 10/200"
requirements-completed: []
duration: 2min
completed: 2026-12-13
---

# Phase 01 Plan 10: Calibrated Stage A Gate Summary

**Not triggered (decision: no-gate-change). The 01-09 measurement kept every null process within 10/200, so the pre-registered branch rule creates no file in this plan.**

## Performance

- **Duration:** about 2 min
- **Completed:** 2026-12-13
- **Tasks:** 0/3 run (all three are on the tighten or escalation branch)
- **Files:** 0 created, 0 modified

## Branch Rule

The plan objective says: "open research/stage_a_null_calibration_decision.json. If decision is "no-gate-change", do not create any file in this plan. Write the SUMMARY stating the plan was skipped by the pre-registered rule, quoting the per-dgp counts, and stop."

## Evidence

- File: `research/stage_a_null_calibration_decision.json`, tracked, unmodified against HEAD, last changed in commit `5111002` (docs(01-09)).
- sha256 of the working-tree file and of `git show HEAD:research/stage_a_null_calibration_decision.json`: `084a6ed2ef25901f337ac9f970eb0f0096b2226824d998dea52d43deb3715003`.
- `decision`: `no-gate-change`; `gateInForce`: `{ gate: base, seedSet: measurement }`; `inflation`: null; `confirmation`: null; `exceedingDgps`: [].
- `measurementReceiptLfSha256`: `fd2557175ce30b3dd1ec119e5dcd2a6be140d0bc40a587c656683316290b7623`.

Per-dgp base-gate false passes on the measurement set (limit 10/200):

| Null process | False passes | Families | Wilson 95% |
|--------------|--------------|----------|------------|
| iid | 0 | 200 | 0 to 0.0188 |
| dependent-residual | 0 | 200 | 0 to 0.0188 |
| volatility-regimes | 1 | 200 | 0.0009 to 0.0278 |

## No-Gate-Change Acceptance Check

- `git ls-files src/btc-stage-a-calibrated-gate.ts` prints nothing, and the file does not exist on disk.
- `scripts/btc-stage-a.ts` contains no `calibrateStageA` reference.

## Deviations from Plan

None. The plan ran its no-gate-change branch as written.

## Next

Plan 01-11 reads `gateInForce.gate`, which is `base`, so it also skips.

## Self-Check: PASSED

- research/stage_a_null_calibration_decision.json present with the sha256 above.
- Commit 5111002 present in history.
