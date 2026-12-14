---
phase: 02-venue-contract-and-lighter-adapter
plan: 12
subsystem: ci
tags: [gates, gitleaks, publication, hosted-ci]
requires: [02-01, 02-02, 02-03, 02-04, 02-05, 02-06, 02-07, 02-08, 02-09, 02-10, 02-11]
provides: [phase-2-hosted-verification]
affects: []
tech-stack:
  added: []
  patterns: []
key-files:
  created: []
  modified: []
decisions:
  - "Phase 2 head 2cb8062 (including review-fix commits d150345..80252bd) fast-forwarded to main; Verify terminal run 49337253264 passed on attempt 1"
requirements-completed: [VENUE-01, VENUE-02, VENUE-03, VENUE-04, VENUE-05, VENUE-06, VENUE-09]
metrics:
  duration: about 30 min
  completed: 2026-12-14
---

# Phase 2 Plan 12: Final gates and publication Summary

Phase 2 head `2cb8062` passed every local gate, stayed inside its file scope, scanned clean for secrets across full history, and was fast-forwarded to `main`. The exact-SHA Verify terminal push run 49337253264 passed on attempt 1 with all three required jobs green. No fix commit was needed.

## Task 1: Local gates and scope checks

Preconditions: all eleven 02-01..02-11 SUMMARY files exist. `git status --porcelain` listed only `.planning/config.json`, which was not staged.

Scope checks, run at `2cb8062`, which includes the review-fix commits `d150345..80252bd`:

| Check | Result |
|---|---|
| `git diff --exit-code 2b6dffd -- FROZEN33` | empty |
| `git diff --exit-code ae4f453 -- PINNED_EXTRA` | empty |
| Non-`.planning` paths changed since `ae4f453` | 30. All are PHASE_OWNED except `tests/fixtures/lighter-execution.ts`, the execution test harness created in 02-09 and listed in 02-09-SUMMARY key-files. It was later edited by review fixes CR-01, WR-02 and WR-03. |
| Execution modules named in `src/server.ts` | 0 |
| Golden ancestry | G `8811329` (golden added) is an ancestor of P `4bf4613` (first `src/paper.ts` edit), G differs from P, and the golden file is unchanged since G |

Local gates (default TEMP, no override):

| Gate | Result |
|---|---|
| `bun run check` | typecheck clean; 1592 pass, 20 skip, 0 fail (1612 tests, 170 files, 174.7 s); vite build OK; 182 s total |
| Workbench `bun test ./test` | 92 pass, 0 fail (16 files, 44.5 s) |
| uv research suite | Ran 168 tests, OK (includes `test_protocol_pins.py`, `test_null_calibration_sources.py`) |
| uv scripts/azure suite | Ran 38 tests, OK |
| `bun run test:e2e` | 26 passed (1.9 min) |
| 02-VALIDATION quick map (9 venue/fleet test files) | 427 pass, 0 fail (23 files) |

## Task 2: Secret scan, push, hosted verification

1. Remote: `gh repo view` gives `vishal360/a-bot-and-a-dream`, and `origin` is `https://github.com/vishal360/a-bot-and-a-dream.git`.
2. `git fetch origin`; `git merge-base --is-ancestor origin/main HEAD` succeeded (origin/main was `66f0e56`, 70 commits behind).
3. Gitleaks full history: 251 commits scanned, no leaks found, exit 0.
4. Command used: `git push origin HEAD:main` (no force flags). Output `66f0e56..2cb8062  HEAD -> main`, with the expected owner bypass notice "3 of 3 required status checks are expected". After a fetch, origin/main equals `2cb80627e48ad486d14fe4e76947f5d672ee4417`.

Verify terminal run 49337253264: event push, headBranch main, headSha `2cb80627e48ad486d14fe4e76947f5d672ee4417`, attempt 1, conclusion success.

| Job | Result | Duration | Counts |
|---|---|---|---|
| suites (ubuntu-latest) | success | 6 m 38 s | root 1587 pass / 0 fail of 1612; workbench 85 pass / 0 fail of 92; research 168, azure 38; Edge 26 passed |
| suites (windows-latest) | success | 10 m 23 s | root 1591 pass / 0 fail of 1612; workbench 85 pass / 0 fail of 92; research 168, azure 38; Edge 26 passed |
| secret-scan | success | 9 s | |

The skip counts are higher on CI than locally because shallow-checkout tests skip there, such as the 02-10 golden-ancestry history test. That test ran and passed locally.

Null calibration: no run exists for this SHA, as expected, because no calibration path changed (the frozen and pinned diffs are empty). No run was retried and no failed run occurred.

## Deviations from Plan

None. The plan executed as written. The review-fix commits `d150345..80252bd` and the review docs were part of the phase head, so the gates covered them as instructed.

## Notes

- This SUMMARY and the STATE/ROADMAP updates were committed on the phase branch after the push and were not pushed. origin/main stays at the verified SHA `2cb8062` until the orchestrator publishes the phase-completion docs.

## Self-Check: PASSED

- Pushed SHA `2cb8062` exists on origin/main; Verify terminal run 49337253264 success, attempt 1, all three jobs success.
- No repository source file changed in this plan.
