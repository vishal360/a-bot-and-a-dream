---
phase: 01-stabilize-and-calibrate
plan: 11
subsystem: research-calibration
tags: [stage-a, calibrated-gate, engine-identity, conditional, skipped, STAB-06]
requires:
  - "01-09 (research/stage_a_null_calibration_decision.json: gateInForce.gate base)"
  - "01-10 (not triggered, decision no-gate-change)"
provides:
  - "Record that the Stage A runner keeps the base gate and its engine identity is unchanged"
affects:
  - "01-16 (skips: gateInForce.gate is base and this plan was skipped)"
  - "01-12 (CI job measures the base gate)"
tech-stack:
  added: []
  patterns: []
key-files:
  created: []
  modified: []
key-decisions:
  - "Plan 01-11 not triggered (decision: no-gate-change): the Stage A runner is not rewired, its engine identity is unchanged, so no frozen-plan inventory, data manifests, pin-ledger entry or operator approval is needed"
requirements-completed: []
duration: 2min
completed: 2026-12-13
---

# Phase 01 Plan 11: Wire the Calibrated Gate into the Stage A Runner Summary

**Not triggered (decision: no-gate-change). `gateInForce.gate` is `base`, so the pre-registered branch rule edits no file, and the Stage A engine identity stays as it was.**

## Performance

- **Duration:** about 2 min
- **Completed:** 2026-12-13
- **Tasks:** 0/3 run (all are on the calibrated branch)
- **Files:** 0 created, 0 modified

## Branch Rule

The plan objective says: "open research/stage_a_null_calibration_decision.json. If gateInForce.gate is "base" (decision no-gate-change, or an escalation with no accepted k), do not edit any file. Write the SUMMARY stating the plan was skipped by the pre-registered rule and stop."

## Evidence

- File: `research/stage_a_null_calibration_decision.json`, tracked, unmodified against HEAD, last changed in commit `5111002` (docs(01-09)).
- sha256: `084a6ed2ef25901f337ac9f970eb0f0096b2226824d998dea52d43deb3715003` (working tree and HEAD blob match).
- `gateInForce`: `{ gate: base, seedSet: measurement }`; `decision`: `no-gate-change`.
- Measured base-gate false passes: iid 0/200, dependent-residual 0/200, volatility-regimes 1/200 (limit 10/200).
- 01-10-SUMMARY.md (commit `14bbf18`) records 01-10 as not triggered; `src/btc-stage-a-calibrated-gate.ts` does not exist, and `scripts/btc-stage-a.ts` has no `calibrateStageA` reference.

## Engine Identity and Operator Approval

The engine move this plan guards only happens when `scripts/btc-stage-a.ts` imports the calibrated-gate module, which changes the runner's source closure. No source file changed, so:

- `scripts/btc-stage-a.ts` `engine()` and `src/research-trials.ts` `engineIdentity`/`sourceClosure` produce the same identity as before.
- Existing frozen Stage A plans and reports still verify against the current engine.
- No frozen-plan inventory (`01-11-FROZEN-PLANS.md`), no data manifests, no `research/protocol_pin_ledger.json` entry and no operator approval are needed.

## Deviations from Plan

None. The plan ran its base-gate branch as written.

## Next

Plan 01-16 skips by its own rule (`gateInForce.gate` is `base`, and this plan was skipped).

## Self-Check: PASSED

- research/stage_a_null_calibration_decision.json present with the sha256 above.
- Commits 5111002 and 14bbf18 present in history.
