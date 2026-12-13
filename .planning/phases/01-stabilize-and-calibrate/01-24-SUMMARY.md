---
phase: 01-stabilize-and-calibrate
plan: "24"
subsystem: ci
requires: [01-17, 01-18, 01-19, 01-20, 01-21, 01-22, 01-23]
provides: [hosted-gap-closure-evidence]
affects: []
requirements-completed: [STAB-01, STAB-02, STAB-07]
completed: 2026-12-13
---

# Phase 1 Plan 24 — Publication and hosted verification

Every push was a fast-forward `git push origin HEAD:main` after a clean full-history Gitleaks scan. Nothing was force-pushed, branch protection was not changed, and no failed run was rerun. Each run below is the `push` event on `main` for that exact SHA, attempt 1.

| Head | Verify terminal | Result | Cause / fix |
|---|---|---|---|
| `3a9fa4c` | 49099837993 | failed (Windows root) | Three disk-heavy fixtures exceeded Bun's 5s default. `7083489` gives those tests explicit budgets. |
| `c1cff77` | 49103280200 | failed (Windows Edge 25/26) | Workbench child exited before readiness, and stderr was discarded. `650255b` uses an OS-assigned port and checks the announced listener. |
| `2547db8` | 49105873086 | failed (Windows Edge 25/26) | Workbench command POST plus refresh outran a 5s UI assertion (trace in artifact 16673655649). `0cc784c` gives command outcomes 30s. |
| `0cc784c` | 49107710225 | **passed** | — |
| `a138f17` (docs only) | 49108968533 | failed (Windows root) | Two SQLite migration fixtures took 13.3s and 16.7s on unchanged code. `d28a5a3` sets a 30s Bun default for the Windows root step only. |
| `635af00` | 49118090128 | **passed** | The Windows check before publication found a guessed test port inside a Windows excluded range. `635af00` starts both operator tests with `PORT=0`. |
| record commit (this summary) | the Verify terminal push run for this commit | second consecutive check | See the Phase 1 check-in for its ID and outcome. |

Null calibration push run 49099838016 on `3a9fa4c` succeeded on attempt 1. Its merged RESULT line reported base gate, measurement seeds, 90 days: iid 0/200, dependent-residual 0/200, volatility-regimes 1/200, all accepted. All 600 rows and the source pins matched the frozen receipt. No later push changed a calibration path, so the filter did not trigger again. No scheduled run had been observed when checked.

In run 49118090128, Windows used its short runner TEMP with no override. The secret scan detected both planted-key self-tests, then found no leaks in full history. Both platforms passed 26/26 Edge cases. Per-job counts are in `docs/CI.md` under "Gap closure (2026-12-13)".

## Deviations

- The plan expected one fix-and-push cycle. It took six terminal pushes because four independent Windows timing and port faults surfaced one at a time. Each was diagnosed from logs or traces and fixed in a separate commit.
- `d28a5a3` changes `.github/workflows/ci.yml` (Windows root step only), which the plan did not list. Explicit per-test deadlines still apply, and Linux and local `bun run check` are unchanged.
- To avoid a third push, the record commit cannot name its own run ID. The ID is reported in the Phase 1 check-in and can be found with `gh run list --branch main --event push --commit <record sha>`.
