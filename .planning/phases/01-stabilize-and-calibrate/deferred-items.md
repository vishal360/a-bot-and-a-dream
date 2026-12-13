# Deferred Items (Phase 01)

## Current disposition on 2026-12-13

The entries below this list preserve the original observations and reproduction steps.

- **Resolved** in 01-21 (`5ba5d29`, `1b20962`). Test preloads canonicalize scratch directories. The Windows CI TEMP override was removed. Local root and workbench checks passed under the original short TEMP.
- **Resolved** in 01-23 (`75bf000`). The Windows recorder preserves the first rename error and bounds retries. It still blocks frame processing while retrying.
- **Resolved** in 01-23 (`75bf000`). Handoff and cloud acceptance docs point to the current planning files. The pinned review bundle retains its optional historical entry.
- **Resolved** in 01-18 (`f704ce0`, `8ad6344`). The Windows guide documents Bun discovery and the dependency installation step.
- **Resolved** in 01-18 (`f704ce0`). Token or owner record failures roll back the exact child. A later readiness timeout leaves a managed server that can be stopped.
- **Resolved** in 01-17 (`89e44e0`). HTTP tests allow 30 seconds for startup and report early exits.
- **Resolved** by the guide refresh (`f018fd7`). The generated project guide now describes Bun 1.4.4 and the locked uv environment.

- **Resolved** in 01-20 (`673cd12`) and 01-24 (`7083489`, `650255b`, `0cc784c`). The health poll now allows 30s per launch and fails immediately on child exit. Disk tests and Workbench command assertions have separate budgets. [Push 49107710225](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49107710225) passed on attempt 1 with 26/26 Edge cases on both operating systems. Earlier Windows failures are retained in `docs/CI.md`, including the unexplained startup exit in 49103280200.

**Still open** — The Qualia archive can appear modified on autocrlf checkouts. Some research helpers still prefer hard-coded `../.tools` Bun paths.

## Historical observations

## From 01-02: item-43 plan-hash constants do not reproduce on fresh clones

**Status: RESOLVED in commit 9e31736 (operator-approved, 2026-12-12).** `.gitattributes` gained exactly the four suggested lines, and the two `-text` plans were renormalized so their blobs hold the pinned mixed bytes. The `eol=lf` plans already had LF blobs equal to their pins. Working-tree bytes and every `PLAN_*` constant are unchanged. `research.test_protocol_pins` passes 5/5 on fresh clones of 9e31736 with `core.autocrlf=false` and `core.autocrlf=true`.

Found by `research/test_protocol_pins.py::test_plan_sha_constants_match_plan_bytes`. It passes in the current working copy and fails on fresh clones. Verified on 2026-12-12 with two local clones of HEAD 08b108b.

| Module constant | Plan file | `.gitattributes` | Linux clone (LF) | Windows clone (`core.autocrlf=true`) |
|---|---|---|---|---|
| `item43_campaign_null.py` `PLAN_PIN` b328d373... | `research/item43_campaign_null_plan.json` | none | fails (blob f1b7aead...) | fails |
| `item43_selection_null.py` `PLAN_PIN` b70d89f2... | `research/item43_selection_null_plan.json` | none | fails (blob 45bd14b1...) | fails |
| `item43_after_cost_power.py` `PLAN_SHA` bf90b2bc... | `research/item43_after_cost_power_plan.json` | none | passes | fails (CRLF) |
| `item43_prior_adjustment.py` `PLAN` 9521897d... | `research/item43_prior_adjustment_plan.json` | none | passes | fails (CRLF) |

Cause: these modules hash raw plan bytes, but the plan files have no eol attribute. The two `campaign_null` and `selection_null` plans have mixed line endings in this working copy, while git stores them as LF. Their pinned bytes exist only in this working tree (a copy is at `../scratch-0102/mixed-bytes-backup/`, outside the repo). `item43_prior_adjustment.py` also pins `item43_campaign_null_plan.json` through `pathPlanSha256`, with the same problem.

Effect: on any fresh clone these study CLIs refuse their own plans, and the pin audit fails on the CI matrix that 01-06 adds.

Suggested fix (operator decision, it changes `.gitattributes`, which 01-02 was not allowed to touch): add `research/item43_campaign_null_plan.json -text` and `research/item43_selection_null_plan.json -text`, then `git add --renormalize` those two files so the blobs store the exact mixed bytes. Add `text eol=lf` for `research/item43_after_cost_power_plan.json` and `research/item43_prior_adjustment_plan.json`. Working bytes and every `PLAN_*` constant stay unchanged. Then re-run the audit on both fresh-clone settings. This must land before 01-08's CI triage.

## Found during the item-43 gitattributes follow-up: Qualia archive files show as modified on a `core.autocrlf=true` clone

A fresh `core.autocrlf=true` clone of 9e31736 shows 19 files under `data/qualia-audit-20261204-23cce2d5/` as modified right after checkout (for example `.../upstream/package.json`, `i/crlf w/crlf attr/text eol=crlf`). The nested `.gitattributes` inside the archive applies `text eol=crlf` to blobs that are stored with CRLF, so git reports them as needing renormalization. The `core.autocrlf=false` clone was clean. This predates the follow-up (archive added in 4b81ca8) and does not affect `research.test_protocol_pins`. Out of scope; not changed. It may matter for any CI step that checks for a clean tree on Windows.

## Found during 01-03: the root bun suite fails on this machine's 8.3 short-name TEMP

`bun run check` on 2026-12-12 (TEMP = `C:\Users\AWPERA~1\AppData\Local\Temp`) ran 1255 tests: 1147 pass, 88 fail. The failures are tests that build scratch roots from `tmpdir()` without `realpathSync.native`, so the unchanged path-alias guards in `src/path-safety.ts` and the archive readers refuse them (for example `symlink/reparse or aliased path refused: C:\Users\AWPERA~1\...`). Re-running `bun test ./tests` with `TEMP`/`TMP` set to the resolved long path gives 1234 pass, 1 fail, and that one is the flaky test below. 01-03 fixed only `tests/http.test.ts`, because it is in the plan's file list. The other tests are outside 01-03's scope. Fix either by resolving each scratch root, as 01-02 did for the depth tests, or by setting a long-path TEMP for the local check. CI on Linux is unaffected.

## Found during 01-03: `tests/lighter-btc-candle-recorder.test.ts` is flaky on Windows

Across three runs, different tests failed in this file each time ("permanent disk failure during the success footer...", "retains a failed, count-consistent capture after invalid JSON...", "a missing five-minute close cannot be hidden..."), and one run passed 27/27. The file does not touch the server or the operator session. Not changed.

## Found during 01-06: follow-ups from the CI plan

- **CLAUDE.md still describes the old Bun and pip facts.** Line 31 says `Dockerfile` uses `oven/bun:1.4.2` and README says 1.4.2; line 37 says pip with `research/requirements.txt`. Both are now wrong (Dockerfile and README say 1.4.4; the research env is `research/pyproject.toml` + `research/uv.lock`). The executor did not edit CLAUDE.md because it is the project instruction file; `.planning/codebase/STACK.md` has the corrected text to copy. Needs the operator's OK, or a regeneration from STACK.md.
- **Dangling `uptill.txt` references.** `uptill.txt` was deleted (operator decision 2026-12-12). `docs/HANDOFF.md:54`, `docs/HANDOFF.md:86` and `docs/CLOUD_ACCEPTANCE.md:221` still point readers to it. The file is in git history before commit 74e02c0. `scripts/lighter-review-bundle.ts` still lists it in `explicitReviewFiles`; that is harmless because the bundle walks `git ls-files`.
- **Windows long-path TEMP step in CI.** `.github/workflows/ci.yml` sets `TEMP`/`TMP` to a long path on the Windows leg before the Bun and Playwright suites, because of the 88 root tests above. Remove that step once the tests resolve their scratch roots.

## Found during 01-05: WINDOWS_LAUNCHER.md does not say where the launcher looks for Bun

`Dashboard.cmd` / `scripts/dashboard-control.ps1` start the server only with `%USERPROFILE%\.bun\bin\bun.exe` or a `bun.exe` on PATH. Bun was not installed on the operator's machine, so the first desktop-check attempts failed before the server started. The orchestrator copied the pinned Bun 1.4.4 binary to `%USERPROFILE%\.bun\bin\bun.exe`. Docs follow-up: add a prerequisites line to `docs/WINDOWS_LAUNCHER.md` naming both locations and the pinned version (1.4.4), and that the launcher otherwise stops with "Bun is not installed. Install Bun first; see the Windows launcher guide." (the guide does not yet say this). No code change.

## Found during 01-08: CI triage follow-ups

- **Launcher leaves an unowned server when Start fails after spawning it.** `scripts/dashboard-control.ps1` `Start-Dashboard` starts `bun run src/server.ts`, then calls `Save-OperatorToken` and writes `owner.json`. If anything between the two throws (seen in CI run 49042969293 when Windows PowerShell 5.1 could not load `Microsoft.PowerShell.Security`), the server keeps running with no `owner.json`, so `Stop` cannot find or stop it. Suggested fix: on any failure after `Start-Process`, stop that exact child (`$child.Id` plus start time) before rethrowing. Production launcher change; not made in 01-08.
- **`tests/operator-session-http.test.ts` readiness budget.** The bootstrap-code test waits about 10 s for `/api/health` (200 x 50 ms). It failed once on the Windows leg (run 49041409483 attempt 1, `expect(ready).toBe(true)`) and passed in every other run. The server's stderr is piped but not shown on failure. Watch it; if it repeats, print the server stderr on timeout before changing any budget.
- **Windows long-path TEMP step is still in `ci.yml`.** Plan 01-08 says the workflow must not set TEMP/TMP; the step predates 01-08 (plan 01-06) and is still needed by the root Bun tests that build scratch roots from bare `tmpdir()`. Remove it after those tests resolve their roots (see the 01-03 entry above).
- **Hard-coded `../.tools` Bun paths remain as preferred paths.** `research/item66_shadow_uncertainty.py` now falls back to the Bun on PATH. `research/verify_failed_auction_trace.py` / `verify_failed_auction_schedule.py` still require the `.tools` binary because they check its sha256 against a retained pin; they have no tests, so CI does not exercise them.

## Found during 01-13: Windows mobile-edge e2e server-readiness flake

- **Playwright specs give the spawned server 5 s to answer `/api/health`.** On the docs-only push `45ca2d0`, "Verify terminal" run 49050523057 attempt 1 failed `suites (windows-latest)`. Two mobile-edge specs (`e2e/fleet-btc-deployment.pw.ts:8` and `e2e/workspace-shell.pw.ts:94`) failed in `expect.poll(... fetch(base + '/api/health') ...).toBe(200)` with `Received: 0` after the default 5000 ms poll timeout. The other 22 tests passed, and the same specs passed on desktop-edge in the same job. This is the same class as the `tests/operator-session-http.test.ts` readiness budget above. Possible fix: give the readiness polls an explicit timeout (for example `{ timeout: 30_000 }`) in the specs that spawn the server. The tests were not changed in 01-13 (out of scope).
