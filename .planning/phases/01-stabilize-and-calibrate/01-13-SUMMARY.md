---
phase: 01-stabilize-and-calibrate
plan: 13
subsystem: ci
tags: [ci, github, branch-protection, STAB-01]
requires:
  - "01-08 (Verify terminal workflow and its check names: secret-scan, suites (ubuntu-latest), suites (windows-latest))"
  - "01-12 (Null calibration workflow, path-filtered-nightly cadence, not a required check)"
provides:
  - "Branch protection on main of vishal360/a-bot-and-a-dream: required checks secret-scan, suites (ubuntu-latest), suites (windows-latest) (GitHub Actions app 15368), strict false, enforce_admins false, force pushes and deletion blocked"
  - "Probe PR #1 with a failing test reported mergeStateStatus BLOCKED; closed unmerged, branch deleted on origin and locally"
  - "docs/CI.md Branch protection section with the effective settings and the probe evidence"
affects:
  - "All future PRs into main must pass the three required checks; the operator can still push directly as admin"
tech-stack:
  added: []
  patterns:
    - "Protection body written to a mktemp file outside the repo and applied with gh api -X PUT --input"
    - "Required check names read from the check runs of a green run, not typed from memory"
key-files:
  created:
    - .planning/phases/01-stabilize-and-calibrate/01-13-SUMMARY.md
  modified:
    - docs/CI.md
decisions:
  - "Phase 01: main requires secret-scan, suites (ubuntu-latest) and suites (windows-latest) (app 15368); strict false so a solo operator is never forced to rebase"
  - "Phase 01: enforce_admins false per the operator; admins can push directly and override a blocked merge; force pushes and deletion of main are blocked"
  - "Phase 01: null-calibration is not a required check because its path filter would leave it pending forever on unrelated PRs"
metrics:
  duration: "about 25 min"
  completed: "2026-12-13"
  tasks: 2
  files: 1
---

# Phase 01 Plan 13: Branch Protection on main Summary

`main` now requires `secret-scan`, `suites (ubuntu-latest)` and `suites (windows-latest)` to pass before a PR can merge. A probe PR with one failing test was reported BLOCKED, then closed unmerged and its branch deleted. Admin direct pushes stay allowed, and force pushes and deletion of `main` are blocked.

## What was built

- **Protection on `main`**, applied with `gh api -X PUT repos/vishal360/a-bot-and-a-dream/branches/main/protection`. The target was confirmed first with `gh repo view` (`vishal360/a-bot-and-a-dream`, public, viewer ADMIN), and the branch was unprotected before (404 "Branch not protected").
- **Check names** came from the check runs of the green "Verify terminal" run 49048850380 on `b7084ae`. All three concluded success with `app.id` 15368 (`github-actions`).
- **docs/CI.md "Branch protection"** records the effective readback settings, what `enforce_admins: false` means, why `null-calibration` is not required (cadence `path-filtered-nightly` in `research/stage_a_null_calibration_decision.json`), and the probe evidence.

## Effective settings (readback)

| Setting | Value |
|---|---|
| Required checks | `secret-scan@15368`, `suites (ubuntu-latest)@15368`, `suites (windows-latest)@15368` |
| strict | false |
| enforce_admins | false |
| allow_force_pushes | false |
| allow_deletions | false |
| required_linear_history | false |
| Required PR reviews | none |
| Restrictions | none |

## Probe PR

- PR #1, https://github.com/vishal360/a-bot-and-a-dream/pull/1, from `gsd/phase-01-merge-probe` (head `76e1565`, based on `origin/main` at `b7084ae`), adding `tests/zz-merge-probe.test.ts` (`expect(1).toBe(2)`).
- Runs: push 49049907865 and pull_request 49049912112. In both runs, both `suites` checks concluded FAILURE and `secret-scan` concluded SUCCESS. The job logs show the probe as the only failing test: ubuntu had 1273 pass and 1 fail, Windows had 1274 pass and 1 fail.
- `mergeStateStatus` was `BLOCKED` and `mergeable` was `MERGEABLE`, so the failing required checks were the only blocker.
- Cleanup: `gh pr close 1 --delete-branch` closed the PR (`CLOSED unmerged`) and deleted the remote and local branch. `git ls-remote origin gsd/phase-01-merge-probe` and `git branch --list gsd/phase-01-merge-probe` both print nothing, and `git ls-files tests/zz-merge-probe.test.ts` on main prints nothing.

## Verification

- Task 1 verify: sorted required contexts equal `secret-scan,suites (ubuntu-latest),suites (windows-latest)`. `enforce_admins.enabled` false, `allow_force_pushes.enabled` false. `grep -c enforce_admins docs/CI.md` = 1.
- Task 2 verify: branch absent on origin and locally; `grep -c BLOCKED docs/CI.md` = 1.
- gitleaks 8.30.1 `git . --config .gitleaks.toml --gitleaks-ignore-path .gitleaksignore --redact --no-banner --exit-code 1` before the probe-branch push and before the main push: 151 commits scanned, no leaks, exit 0.
- The docs commits were fast-forward pushed to `main` (`b7084ae..45ca2d0`) as admin under `enforce_admins: false`.
- "Verify terminal" run 49050523057 on `45ca2d0`: attempt 1 failed on `suites (windows-latest)`, with two mobile-edge Playwright specs timing out on server readiness (see Deferred Issues). After `gh run rerun --failed`, attempt 2 concluded success, with all three checks green.

## Commits

| Task | Commit | Description |
|---|---|---|
| 1 | c57836b | docs(01-13): record branch protection on main with the real CI check names |
| 2 | 45ca2d0 | docs(01-13): record blocked probe PR #1 and its cleanup |

The probe commit `76e1565` lived only on the deleted branch and is not on `main`.

## Deviations from Plan

None. The plan executed as written. Notes:
- The probe branch was created from `origin/main`, not from local `main`, so the PR diff held only the probe file and not the unpushed Task 1 docs commit.
- `gh pr close --delete-branch` also deleted the local branch, so the plan's separate `git branch -D` found nothing to delete. The plan's verify command confirms the branch is absent in both places.
- Each push to the PR branch triggered two "Verify terminal" runs (push and pull_request events). Both failed identically.

## Deferred Issues

- **Windows mobile-edge e2e readiness flake (out of scope, logged in deferred-items.md).** On the docs-only push `45ca2d0`, `e2e/fleet-btc-deployment.pw.ts:8` and `e2e/workspace-shell.pw.ts:94` (mobile-edge) failed `expect.poll(... /api/health ...).toBe(200)` with `Received: 0` after the default 5 s poll timeout. The same specs passed on desktop-edge in the same job, and the rerun passed. The change touched only `docs/CI.md`, so it did not cause the failure. With protection now active, a recurrence on a PR would block the merge until a rerun passes.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: docs/CI.md (Branch protection section, `enforce_admins` 1, `BLOCKED` 1)
- FOUND: .planning/phases/01-stabilize-and-calibrate/01-13-SUMMARY.md
- FOUND: c57836b, 45ca2d0
- Probe commit 76e1565 is not an ancestor of main; `tests/zz-merge-probe.test.ts` is not tracked on main
- Protection readback matches: three required checks at app 15368, enforce_admins false, force pushes and deletion false
- PR #1: `CLOSED unmerged`; branch absent on origin and locally
