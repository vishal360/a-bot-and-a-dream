# Codebase Concerns

**Analysis Date:** 2026-12-12

Inputs: `docs/BTC_ROADMAP.md` (44/83 checked, 39 open), `docs/BTC_OPEN_ENTRY_TRIAGE.md`, `docs/CONTINUE_ALGORY.md`, plus code spot checks. `data/` contents and `reproduction-checkout` copies were not analyzed. Secrets were not read.

## Tech Debt

**Windows path-alias refusals in Python research tests (3 known failures):**
- Issue: Archive-root safety checks compare `path.resolve()` with `path.absolute()` or `root`. On Windows, a `TemporaryDirectory()` can sit under an 8.3 short name or junction. `resolve()` then differs from the path as given, and the check refuses a legitimate directory.
- Files: `research/collect_lighter_free_depth.py` (lines 85, 87, 93, 120, 127), `research/test_collect_lighter_free_depth.py` (uses `TemporaryDirectory()` at line 17), `research/test_combine_lighter_depth_archives.py`
- Impact: `test_collect_lighter_free_depth` and `test_combine_lighter_depth_archives` fail on this host. The guard is correct for production paths, but the tests do not resolve the scratch root first.
- Fix approach: In the tests, build the scratch root as `Path(scratch).resolve()` before passing it in. Keep the production guard strict. Do not weaken `require(root.resolve() == root, ...)`.

**Stale protocol pin for `src/btc-stage-a.ts`:**
- Issue: `test_item43_locked_replication` fails because the pinned hash for `src/btc-stage-a.ts` no longer matches. The file was last changed in commit `5ee8240`, after the pin was written. The plan hash `PLAN_SHA` in `research/item43_locked_replication.py` (line 23) is a separate pin.
- Files: `research/item43_locked_replication.py`, `research/test_item43_locked_replication.py`, `src/btc-stage-a.ts`
- Impact: The locked-replication evidence for roadmap item 43 cannot be verified against the current engine. Re-pinning without a recorded decision would weaken the preregistration discipline described in `docs/BTC_TRIAL_STATISTICS.md`.
- Fix approach: Decide whether the `src/btc-stage-a.ts` change is protocol-relevant. If yes, record a new protocol version and re-pin. If no, restore the pinned bytes or pin the verified snapshot.

**Python research suite is not part of CI:**
- Issue: `.github/workflows/ci.yml` runs only `bun run check` (typecheck, `bun test ./tests`, vite build) and Workbench `npm ci`. The 141 files in `research/*.py` and their tests are never run in CI. The Workbench tests in `research/workbench/test` are also not run: no `npm test` step.
- Files: `.github/workflows/ci.yml`, `package.json`, `research/`
- Impact: The three failures above went unnoticed until a manual run.
- Fix approach: Add a Python test job (use `python -I`, a pinned venv) and a Workbench test step. Add a Windows runner leg, because the alias bug is Windows-specific.

**Local vs CI runtime skew:**
- Issue: CI pins Bun 1.4.4 and the `Dockerfile` uses `oven/bun:1.4.2`. The Dockerfile runs `bun run check` inside the image build, which includes the build step.
- Files: `.github/workflows/ci.yml`, `Dockerfile`
- Impact: Image and CI can pass or fail differently. CI runs on `ubuntu-latest` only, but the author's tests run on Windows. Unix-only (SIGTERM) tests are skipped on Windows, and Windows-only launcher behavior is not covered in CI.
- Fix approach: Pin one Bun version in both places. Add a Windows CI leg.

**Large, dense modules:**
- Files: `src/research-trials.ts` (991 lines), `src/paper.ts` (778), `src/archive-audit.ts` (664), `src/agent-runtime.ts` (613), `src/paper-release-manifest.ts` (582), `src/fleet.ts` (564), `src/execution-coordinator.ts` (488)
- Why it matters: Many statements are packed onto single lines, for example `src/lighter-stream.ts:110` and `src/paper.ts:305`. This makes review and diffing harder in safety-critical code (execution coordinator, Paper ledger).
- Fix approach: Split by responsibility only when touching these files for a feature. Do not refactor without tests around the area.

**Workspace clutter and one tracked scratch file:**
- Issue: The repo root holds eleven `scratch-*` directories (ignored by `.gitignore` line `scratch-*`), plus `.tmp`, `recovery-audit`, `cv_debug.log` (ignored), `playwright-report`, and `test-results`. `uptill.txt` is tracked and has no apparent purpose.
- Files: `uptill.txt`, `scratch-*`, `recovery-audit/`, `.tmp/`
- Impact: Noise for agents and tools. The `data/` directory has 539 entries, and git warns "Filename too long" for deep paths under `data/workbench-reviewer-benchmark-20261205/`, which breaks `git status --ignored` on Windows.
- Fix approach: Delete or archive scratch directories. Remove `uptill.txt` after confirming it is stale. Shorten nested evidence paths.

**Documentation as run log:**
- Issue: `docs/CONTINUE_ALGORY.md` is a single dense chronology with very long paragraphs that link to ignored `data/` evidence. Many links point at files that are not committed (`data/` is ignored except `data/verified-evidence/` and `data/resumption/`).
- Files: `docs/CONTINUE_ALGORY.md`, `docs/BTC_OPEN_ENTRY_TRIAGE.md` (the item 43 and 41 table cells run to several thousand characters), `.gitignore`
- Impact: A new agent on a fresh clone cannot follow most evidence links. The handoff states ignored evidence must be retrieved "separately from local custody."
- Fix approach: Keep the roadmap as the single status source. Move per-run narrative into dated checkpoint docs such as `docs/ALGORY_CHECKPOINT_20261212.md`. Commit receipts that are needed to verify claims, or index them by hash.

## Known Bugs

**Unverified-claim risk: roadmap counts versus tests:**
- Symptoms: Docs report specific passing counts (1,152 tests across 140 files, 129 Python tests). The current Python suite has at least 3 errors (see above), so the "129 passed" claim no longer holds for the present tree.
- Files: `docs/CONTINUE_ALGORY.md`, `research/`
- Trigger: Run the Python suite on Windows after the `src/btc-stage-a.ts` change.
- Workaround: Treat test counts in docs as dated snapshots. Re-run before relying on them.

**Swallowed errors in feed and Paper observation:**
- Symptoms: `catch {}` hides failures.
- Files: `src/paper.ts:305` (`try { await this.observe(symbol); } catch {}`), `src/lighter-stream.ts:110`, `src/lighter-feed-diagnostic.ts:54`, `src/paper-updates.ts:46`
- Trigger: A failed observation for a symbol in the Paper loop produces no log, no alert and no counter.
- Workaround: None. Add a counter or logged reason at least for `src/paper.ts:305`. The socket-close cases are acceptable.

## Security Considerations

**Unauthenticated local control plane:**
- Risk: `src/server.ts` has no authentication. Its protection is binding to `127.0.0.1` (line 129), a Host allowlist (line 136), and same-origin JSON checks on writes (line 149) and on paper updates (line 238). Any local process or browser extension can call it.
- Files: `src/server.ts`, `Dockerfile` (comment says to run with host networking and not publish the port)
- Current mitigation: Loopback bind, Host and Origin checks, a 12 MiB body limit (`maxRequestBodySize`). The server banner states "PAPER ONLY".
- Recommendations: Do not put it behind a proxy or publish the container port. Add a per-session token before any execution capability is wired to HTTP.

**Third-party credentials read from environment:**
- Risk: The code reads API credentials from environment variables, never from files in the repo. Names only: `GEMINI_API_KEY` (`src/agent-runtime.ts:137`), `TELEGRAM_BOT_TOKEN` (`src/alerts.ts:95`), `ALGORY_LIGHTER_FUNDING_READ_TOKEN` (`scripts/btc-account-funding.ts:35`), `ALGORY_FLEET_ANALYST_GEMINI_KEY`, `ALGORY_REVIEWER_GEMINI_KEY`, `ALGORY_BTC_ROLE_GEMINI_API_KEY` (`scripts/`).
- Files: as listed, `src/vault.ts` for local secret handling
- Current mitigation: `.env` and `*.log` are in `.gitignore`. Ignored `data/` evidence and `*.log` files can still contain request metadata.
- Recommendations: Scan `data/verified-evidence/` (the committed part) for tokens before every push. Add a secret scan step to CI.

**Unsafe typing at trust boundaries:**
- Risk: `src/agent-runtime.ts:500` does `await response.json() as any` on a provider response. The `any` cast skips validation of external data. It is the only `as any` in `src/`; `@ts-ignore` count was not separately confirmed.
- Files: `src/agent-runtime.ts`
- Recommendations: Parse the provider body with a runtime schema before use.

**Ed25519 release authority is research-only:**
- Risk: Release enrollment, rollback and journal signing (`src/paper-release-manifest.ts`) are verified on fixtures. Roadmap items 71-73 are open: no operator-owned current enrollment exists, and the signing key custody is unresolved.
- Files: `src/paper-release-manifest.ts`, `docs/PAPER_RELEASE_MANIFEST.md`
- Recommendations: Do not treat a verified fixture signature as release authority.

## Performance Bottlenecks

**Not measured:** No benchmark or profiling harness for the server or UI was found. Concern areas by inspection only:
- `src/research-trials.ts` (991 lines) and the bootstrap studies in `research/` run long single-process simulations (docs cite 1,024 to 2,048 path runs, 200 families). The Python research scripts in `research/` run one script per audit, with no shared cache.
- `src/web/*.tsx` has eleven large console components bundled by `vite.config.ts`. No code splitting was observed.
- Improvement path: Measure before changing. Time `bun test ./tests` (166 test files) and the Python suite. One backgrounded `research/` command exceeded 120 seconds during this analysis.

## Fragile Areas

**Execution coordinator and Paper ledger:**
- Files: `src/execution-coordinator.ts`, `src/paper.ts`, `src/paper-parity.ts`, `src/paper-release-manifest.ts`
- Why fragile: They enforce reservations, the 20x leverage cap, the 6% UTC loss limit, gross notional ceilings, and nonce claims. Recent fixes (December 9) were found only by drills: a sibling reduction reservation allowed an opening above the ceiling; funding committed after the UTC baseline was missed; failed-flatten recovery. Upgrading a legacy database needs older workers stopped first, because the first upgraded startup sets the account limits (see `docs/CONTINUE_ALGORY.md`).
- Safe modification: Change only with the focused suites in `tests/` that cover coordinator recovery, scheduler clock rollback and UTC rollover. Run a full `bun run check`. Keep the Windows-only and Unix-only (SIGTERM) test splits in mind.
- Test coverage: Process-kill and real rclone tests exist but are optional (one transport test was skipped in one run).

**Hash-pinned evidence and protocol files:**
- Files: `research/item43_locked_replication.py` (`PLAN_SHA`), `src/btc-stage-a.ts`, `src/btc-preflight-binding.ts`, `src/archive-audit.ts`
- Why fragile: Many checks bind source bytes by SHA-256. Any edit to a pinned engine file invalidates earlier receipts, as the Stage A pin failure shows. An earlier integrated run "refused a changed engine during a synthetic registration."
- Safe modification: Before editing a pinned file, search `research/` and `tests/` for its name and hash. Record the change in the checkpoint doc and re-pin deliberately.

**Windows process and path behavior:**
- Files: `src/path-safety.ts`, `src/vault.ts`, `scripts/lighter-acceptance-clock.ts`, `scripts/record-btc-archive.ts`, `scripts/accept-lighter.ts`
- Why fragile: Platform branches (`process.platform`, SIGTERM) and strict resolve-equality path guards. A Windows virtual-environment launcher PID mismatch already broke a watchdog test (`docs/CONTINUE_ALGORY.md`).
- Safe modification: Test on Windows and Linux. Normalize with `resolve()` before comparing.

**Agent Workbench job store:**
- Files: `research/workbench/src/job-store.ts`, `jobs.ts`, `transfer-cli.ts`, `process-identity.ts`, `stage-a-job-checkpoint.ts`
- Why fragile: Concurrency, crash-recovery, owner-takeover and directory-transfer logic with many race fixtures. Cross-host runnable relocation is documented as unverified.
- Safe modification: Keep the existing crash/race fixtures in `research/workbench/test/` passing. Do not change claim or rename ordering without a new fixture.

## Scaling Limits

**Data available for BTC research:**
- Current capacity: Roadmap item 18 shows 229/264 scheduled hours and 169/264 full-event hours. There is no eligible 25-hour continuous start among 240 hourly or 2,869 five-minute starts. Retrospective ceiling is eight nonoverlapping full-size cycles on one snapshot root, below the 25-cycle planning floor.
- Limit: Research cannot produce a qualified candidate until continuous depth is collected. The full Tardis historical route is quoted at USD 3,000 (`docs/BTC_RESEARCH_CALENDAR.md`), and no acquisition is made.
- Scaling path: Run the prospective depth collector (`research/collect_lighter_free_depth.py`) continuously on the Azure observer.

**Multiple-testing budget:**
- Current capacity: Eight Lighter development trials and 24 choices are registered; the next two-rule family would test at 9,981 bps (`docs/BTC_OPEN_ENTRY_TRIAGE.md`, item 43).
- Limit: Each extra attempt raises the correction. Seven plans across five windows have parked. Bootstrap calibration studies give 29-35 false passes per 200 null families, above nominal 5%.
- Scaling path: Spend the remaining attempts only on predeclared, count-budgeted hypotheses.

## Dependencies at Risk

**Bun runtime pinned to a recent patch:**
- Risk: Bun 1.4.4 (CI) versus 1.4.2 (Docker) versus whatever is local. `package.json` has `@types/bun ^1.3.0`.
- Impact: Behavior differences in `Bun.serve`, `bun:sqlite` and test runner.
- Migration plan: Single pinned version in `.github/workflows/ci.yml`, `Dockerfile` and docs.

**Two package managers:**
- Risk: Root uses Bun (`bun.lock`), Workbench uses npm (`research/workbench/package-lock.json`). The Workbench pulls `@langchain/core`, `@langchain/langgraph-sdk` and `langsmith`.
- Impact: Two lockfiles to maintain. LangChain/LangSmith packages carry network telemetry options; confirm tracing is off.
- Migration plan: Keep as is, but audit `research/workbench/package.json` and disable LangSmith tracing explicitly.

**Unpinned Python environment:** `research/.venv/` is ignored and no committed requirements file was confirmed. The suite mentions QuantStats and OpenSSL as optional dependencies.

## Missing Critical Features

**No qualified trading candidate:**
- Problem: Every funded development rule parked after scoring or before scoring (items 41-43). No champion exists.
- Blocks: Items 39, 44, 45, 47-51, 67, 69, 71-73, 80-83 (holdout, forward acceptance, release, canary, pilot, scaling).

**No real-provider or authenticated-venue evidence:**
- Problem: Funding settlement (items 27, 28), testnet identity (75), size-aware IOC costs (30), real-provider Researcher/Reviewer/analyst dispatch (60, 64, 65), and the consumed-response counterfactual (66) are all fixture-only.
- Blocks: Any live control or release.

**Operations gaps:**
- Problem: Unattended paging, independent supervision, protected recurring backups and deployment isolation (items 77-79) are open. The collector-loss alert had no human acknowledgement. Operator drawdown threshold and reset policy (item 76) are unset: a recorded equity peak is not a limit.
- Blocks: Unattended running of any execution path.

## Test Coverage Gaps

**Python research scripts:**
- What's not tested: Most of the 141 `research/*.py` files have tests, but no CI runs them. Audit scripts such as `research/audit_lighter_*.py` run against ignored `data/`, so they cannot run on a fresh clone.
- Files: `research/`
- Risk: Silent breakage, as the three failures show.
- Priority: High

**Windows-only and Unix-only skips:**
- What's not tested: SIGTERM test is skipped on Windows; Windows launcher behavior is not exercised on Linux CI.
- Files: `tests/` (process-kill and watchdog tests), `scripts/lighter-acceptance-clock.ts`
- Priority: Medium

**Browser end-to-end tests outside CI:**
- What's not tested: `e2e/` (11 files, Playwright, desktop and mobile Edge per docs) is run via `bun run test:e2e`, which CI does not call.
- Files: `e2e/`, `playwright.config.ts`
- Priority: Medium

**Workbench tests outside CI:**
- What's not tested: `research/workbench/test/` (16 files plus helpers) is not run by `.github/workflows/ci.yml`.
- Priority: Medium

---

*Concerns audit: 2026-12-12*
