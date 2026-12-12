---
phase: 01-stabilize-and-calibrate
plan: 06
subsystem: ci
tags: [ci, github-actions, windows, gitleaks, bun, uv, STAB-01, STAB-02, STAB-04, STAB-07]
requires:
  - "01-01 (research/pyproject.toml, research/uv.lock, import smoke)"
  - "01-02 (alias-safe scratch roots in the two depth tests)"
provides:
  - ".github/workflows/ci.yml: suites matrix (ubuntu-latest, windows-latest) and secret-scan job"
  - ".gitleaks.toml (default rules + one anchored sha256 allowlist) and .gitleaksignore (2 exact fingerprints)"
  - "docs/CI.md: what each job and step proves, Windows facts, real-worker decision"
  - "Bun 1.4.4 in Dockerfile and README; README Research environment section"
affects:
  - "01-08 (first push and triage of the first CI runs)"
  - "01-12 (fills the Null calibration section of docs/CI.md)"
  - "01-13 (makes suites (ubuntu-latest), suites (windows-latest) and secret-scan required checks; fills Branch protection)"
  - "01-14 (Playwright step fails on both OSes until the e2e specs send X-Algory-Operator)"
tech-stack:
  added: ["gitleaks 8.30.1 (CI binary, checksum-pinned)", "astral-sh/setup-uv v10.4.2", "actions/upload-artifact v7.0.2", "actions/checkout v7.0.1"]
  patterns:
    - "Every action pinned to a 40-char commit SHA with a version comment"
    - "Every gitleaks call passes --config and --gitleaks-ignore-path explicitly"
    - "Planted keys assembled at runtime from fragments; the workflow holds no detectable key"
key-files:
  created:
    - .gitleaks.toml
    - .gitleaksignore
    - docs/CI.md
  modified:
    - .github/workflows/ci.yml
    - Dockerfile
    - README.md
    - .planning/codebase/STACK.md
    - .planning/phases/01-stabilize-and-calibrate/deferred-items.md
  deleted:
    - uptill.txt
decisions:
  - "Windows CI leg sets TEMP/TMP to a resolved long path through GITHUB_ENV before the Bun and Playwright suites; the Python suites run first under the runner's 8.3 TEMP so they still prove the 01-02 alias fix"
  - "ALGORY_VERIFY_REAL_BTC_WORKER stays unset in Phase 1 CI (runtime, numpy/scipy lock drift, covered by null calibration)"
  - "CLAUDE.md not edited by the executor; the corrected Bun/uv text is in STACK.md and logged in deferred-items.md for the operator"
metrics:
  duration: "about 10 min"
  completed: 2026-12-12
  tasks: 3
  files: 10
---

# Phase 01 Plan 06: CI for Four Suites on Linux and Windows, Secret Scan, Bun 1.4.4 Summary

CI now defines a `suites` matrix on ubuntu-latest and windows-latest that runs the root Bun suite, the Workbench suite, both Python unittest suites in the locked uv environment and Playwright on Edge. A `secret-scan` job runs a checksum-verified gitleaks 8.30.1, proves detection with a runtime-planted key, then scans the full history. Bun 1.4.4 is the only Bun version in CI, the Dockerfile and the README, and `uptill.txt` is gone. Nothing is pushed yet; plan 01-08 owns the first push.

## Tasks

| Task | Name | Commit | Files |
|---|---|---|---|
| 1 | gitleaks config with zero history findings and a working planted-key check | c027fa9 | .gitleaks.toml, .gitleaksignore |
| 2 | Bun 1.4.4 pins, research environment docs, removal of uptill.txt | 74e02c0 | Dockerfile, README.md, .planning/codebase/STACK.md, uptill.txt (deleted) |
| 3 | CI workflow with Linux + Windows suites matrix and secret-scan job; docs/CI.md | c8eccd9 | .github/workflows/ci.yml, docs/CI.md |

## Verification

- **History scan:** `gitleaks.exe git . --config .gitleaks.toml --gitleaks-ignore-path .gitleaksignore --redact --no-banner --exit-code 1` exits 0. It covered 103 commits after Task 1 and 106 commits after Task 3. Before the ignore file, the only findings were the two expected fixtures (rule `generic-api-key`, both in commit 5ee8240). The sha256 digest in `data/qualia-audit-*` is covered by the regex allowlist.
- **Planted-key check (Task 1, local):** an AWS-style id (`AKIA` prefix + 16 random A-Z2-7 characters) and a PEM RSA private-key block with random base64 body, written at runtime to `../scratch-0106/planted` (outside the repo). The scan used `gitleaks.exe dir <dir> --config <repo>/.gitleaks.toml --gitleaks-ignore-path <repo>/.gitleaksignore --redact --no-banner --exit-code 3`. It reported 2 leaks and exit code 3. The directory was deleted afterwards.
- **CI self-test step, run locally:** the exact `run:` body of the workflow's planted-key step was extracted and run under `bash -eo pipefail` (the Actions default) with the Windows gitleaks binary. It found 2 leaks and the step exited 0.
- **Windows long-path TEMP step, run locally** with Windows PowerShell 5.1 (pwsh 7 is not installed here): it wrote `TEMP=`/`TMP=` lines with the resolved long path. With an 8.3 `GITHUB_WORKSPACE`, `Get-Item ... .FullName` expanded the short name and the `~` guard did not trip.
- **Task 1 criteria:** `useDefault = true` count 1; `paths` count 0; 2 non-comment lines in `.gitleaksignore`; `git diff --name-only 8c451e3 -- data/` empty.
- **Task 2 criteria:** verify command passes; `git ls-files uptill.txt` empty; `1.4.2` count 0 in Dockerfile and README; `oven/bun:1.4.2` count 0 in STACK.md. It is still 1 in CLAUDE.md (see Deviations).
- **Task 3 criteria:** `Bun.YAML.parse` structural check prints `ok` under Bun 1.4.4. Unpinned `uses:` 0; `TEMP:|TMP:` 0; `sha256sum -c` 1; `fetch-depth: 0` 1. No gitleaks scan line lacks `--config` or `--gitleaks-ignore-path`; 1 `gitleaks ... dir` line. Detectable-key pattern count 0. `ALGORY_VERIFY_REAL_BTC_WORKER` appears 2 times in docs/CI.md.
- **Pinned files:** `git diff --exit-code -- package.json bun.lock .gitattributes research/requirements.txt` exits 0. No `packageManager` field or script was added.
- **Action SHAs:** I took the latest releases from `gh api repos/<r>/releases/latest` and dereferenced them with `git/ref/tags`. All four are lightweight tags pointing at commits: checkout v7.0.1 `3d3c42e5…`, setup-bun v2.2.0 `0c5077e5…`, setup-uv v10.4.2 `36300bab…`, upload-artifact v7.0.2 `cf430e03…`. Their `action.yml` inputs were checked at those SHAs.
- **Not run locally:** the full suites. CI has not run; plan 01-08 pushes and triages.

## Deviations from Plan

### Operator/orchestrator-directed changes

**1. Windows leg overrides TEMP/TMP (reverses the plan's "do not override TEMP" and threat T-01-25)**
- **Found during:** Task 3
- **Issue:** The plan assumed root Bun tests already resolve `tmpdir()`. Plan 01-03 found that 88 root tests fail under an 8.3 short TEMP (deferred-items.md). The Windows leg would fail for an environment reason that is unrelated to the guards it exercises.
- **Fix:** Per the orchestrator's instruction, a Windows-only step resolves `<workspace>\..\ci-tmp` with `(Get-Item).FullName`, rejects any path that still contains `~`, and writes `TEMP`/`TMP` to `GITHUB_ENV`. The Python suites run before this step, so they still run under the runner's short TEMP and keep the plan's intent of proving the 01-02 alias fix. No guard module was edited. The acceptance grep `TEMP:|TMP:` returns 0 only because the override goes through `GITHUB_ENV`. The override is intentional, and it is documented in ci.yml comments, docs/CI.md and deferred-items.md (remove it once the tests resolve scratch roots).
- **Commit:** c8eccd9

**2. CLAUDE.md not edited**
- **Found during:** Task 2
- **Issue:** The plan asks to update CLAUDE.md lines 31 and 37. CLAUDE.md is the project instruction file, and the executor's rules do not allow agent-directed changes to it.
- **Fix:** Updated `.planning/codebase/STACK.md` with the corrected text. The CLAUDE.md change is logged in deferred-items.md for the operator. As a result, `grep -c "oven/bun:1.4.2" CLAUDE.md` is still 1.

### Auto-fixed / added

**3. [Rule 2 - Security] `persist-credentials: false` on both checkouts.** Neither job needs the token after checkout.

**4. [Rule 2 - Correctness] Planted-key randomness uses `head -c | base32` / `base64 -w 64`** instead of `tr -dc </dev/urandom | head`. Under the Actions default `bash -eo pipefail`, the `tr` pipeline exits 141 (SIGPIPE) and would fail the step. Ten random bytes in base32 give exactly 16 characters from A-Z2-7.

**5. Step order:** the Python suites run before `bun run check` and the Workbench suite (see deviation 1). The plan listed them after.

## Known Stubs

- `docs/CI.md` sections "Null calibration" and "Branch protection" say "To be filled in by plan 01-12" and "by plan 01-13". These placeholders are intentional, as the plan specified.

## Issues and expected failures

- The Playwright step is expected to fail on both OSes until plan 01-14 updates the e2e specs for the `X-Algory-Operator` header. It is not `continue-on-error`.
- `tests/lighter-btc-candle-recorder.test.ts` is flaky on Windows (01-03, deferred-items.md) and may fail the Windows leg intermittently.
- The workflow has no clean-working-tree check, because a `core.autocrlf=true` checkout shows 19 modified files under `data/qualia-audit-20261204-23cce2d5/`. This is documented in docs/CI.md.
- `docs/HANDOFF.md` and `docs/CLOUD_ACCEPTANCE.md` still reference the deleted `uptill.txt`. Logged in deferred-items.md.

## Requirements

- STAB-04: complete (verified locally: Dockerfile, README, CI all 1.4.4; Linux CI static guard added).
- STAB-07: complete (the scan config, the planted-key self-test and the clean history scan were all verified locally with the same binary version and flags CI uses).
- STAB-01, STAB-02: left Pending. They are done only when plan 01-08 sees green runs on both OSes.

## Self-Check: PASSED

- FOUND: .gitleaks.toml, .gitleaksignore, .github/workflows/ci.yml, docs/CI.md; uptill.txt absent from tree and index
- FOUND commits: c027fa9, 74e02c0, c8eccd9
