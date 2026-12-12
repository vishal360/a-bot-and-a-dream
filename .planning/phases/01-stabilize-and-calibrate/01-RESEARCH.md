# Phase 1: Stabilize and Calibrate - Research

**Researched:** 2026-12-12
**Domain:** CI (GitHub Actions, Linux + Windows), reproducible Python env (uv), block-bootstrap gate calibration, secret scanning, local HTTP control-plane auth
**Confidence:** HIGH for CI, pins, Python env, routes and secret scan (run or read in this session). MEDIUM for the calibration diagnosis (mechanism measured in an exploratory check; production-gate rate under dependent nulls not yet measured).

<user_constraints>
## User Constraints

This research was written before discuss-phase ran. `01-CONTEXT.md` now exists and is the authority for user decisions, including the "Operator decisions after research" and "Operator decisions after plan check" sections. The constraints below come from the orchestrator brief, `CLAUDE.md` and `.planning/PROJECT.md`; where they differ from `01-CONTEXT.md`, the context file wins.

### Locked Decisions (from orchestrator brief)
- The 18 observer-pinned feed files change only in deliberate feed releases. Do not touch them.
- Evidence files, protocol pins and sealed holdouts are preserved. Holdouts stay sealed. A re-pin is an explicit, documented act, never a silent hash update.
- No new live data capture (no new candle capture).
- `src/server.ts` must never import the ExecutionCoordinator, the bridge or the testnet adapter.
- The Stage A gate must never be loosened to pass real strategies. Only the null false-pass rate gets fixed.
- Disabling LangSmith tracing is optional (not a tracked requirement).

### Claude's Discretion
- CI layout, scanner choice and config, uv project layout, operator-token design, calibration harness design and diagnosis procedure.

### Deferred Ideas (OUT OF SCOPE)
- Stage A v2 multi-market joint bootstrap (Phase 7). Kill-switch states (Phase 6). OS-user separation for execution.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| STAB-01 | CI runs root Bun, Workbench, Python unittest and Playwright suites on every push; failure blocks merge | Exact commands in "CI Suite Commands"; e2e spawns its own servers; Edge is preinstalled on runners; merge blocking needs a GitHub branch-protection setting (human action) |
| STAB-02 | Windows CI job alongside Linux | Windows runner TEMP is an 8.3 short path (`RUNNER~1`), which reproduces the STAB-03 alias bug; `.gitattributes` already fixes checkout bytes of pinned files on both OSes |
| STAB-03 | 3 failing Python tests pass; re-pin policy documented | Ran the suite: 2 errors (path alias, confirmed), the stale `src/btc-stage-a.ts` pin is real but only the replication CLI detects it; diff of pinned vs current bytes is additive |
| STAB-04 | Bun 1.4.4 in CI, Dockerfile, README | Mismatches: `Dockerfile:1`, `README.md:101`, `uptill.txt:463`; `oven/bun:1.4.4` tag exists; `package.json` is observer-pinned, so no `packageManager` field |
| STAB-05 | Python 3.12, hashed uv lock, one-command env | Probe lock resolved 53 packages with 344 sha256 hashes; all 159 research tests run on 3.12.16 with 0 skips |
| STAB-06 | CI null calibration, ≤5% over 200 null families; excess diagnosed | The 14.5–17.5% figure comes from a worker-level stress study, not the production gate; bootstrap SD is about 17% too small in both settings; diagnosis plan below |
| STAB-07 | CI secret scan fails on committed key | gitleaks 8.30.1 scanned 55 commits: 3 findings, all false positives; allowlist plan and planted-key self-test below |
| STAB-08 | Every state-changing endpoint needs a per-session operator token | All 50+ non-ingest POST routes pass through one branch at `src/server.ts:148`; design below |
</phase_requirements>

## Project Constraints (from CLAUDE.md)

- Reuse existing modules; do not rewrite. No unrequested refactors of large files.
- No console logging in `src/` modules (the server banner is the existing exception).
- Fail closed; guards return verdicts; validate at boundaries; inputs feeding evidence are pinned by hash and size.
- Do not put logic inline in `src/server.ts` (anti-pattern listed in CLAUDE.md); add a module and call it.
- Request-supplied paths are an anti-pattern.
- Tests: flat `test(...)`, full-sentence names, temp dirs via `realpathSync.native(tmpdir())`, close DB handles before deletion. Python tests `research/test_<module>.py`, `assertRaisesRegex`.
- Style: 2-space TS, single quotes, semicolons; Python 4-space; `node:` prefix imports.
- Never read or commit `data/vault.key`.
- GSD workflow: edits go through `/gsd-execute-phase`.

## Summary

The four suites exist and mostly pass, but CI runs only `bun run check` on Linux. The Python suite on this machine gives 159 run, 2 errors, 3 skips with the existing 3.11 test env. On Python 3.12.16 with a uv-locked env it gives 159 run, 2 errors, 0 skips. The 2 errors are the path-alias refusals. The documented "third failure" (`item43_locked_replication`) does not fail under `unittest`. Its stale pin is real: `protocol()` raises `Changed protocol dependency: src/btc-stage-a.ts`. Only the study's `lock`/`run` CLI calls it. The pinned bytes survive in git-ignored `data/item43-locked-replication/pinned-sources/src/btc-stage-a.ts`. The diff is additive: new rule families and an optional `maximumBlockExposureDriftBps` field. When that field is absent, behavior is unchanged.

The 14.5–17.5% false-pass figure comes from `research/item43_bootstrap_sensitivity.py`. That study calls the paired worker directly on a hand-built stress process: hourly periods, a 27-hour moving-sum residual, 4 members, `confidenceBps` 9750 and no excess floor. It does not run the production Stage A gate. The production gate uses daily periods (at least 90 days), requires both 7- and 14-day blocks to pass, uses 5,000 replications and `confidenceBps = 10000 - floor(500/m)`. That is 9875 for m=4, a tail half as wide. It also adds a 25 bps excess floor, two lanes and cost scenarios. On i.i.d. zero-drift 90-day random walks, the real funded-family gate passed 7/1,024 and 3/1,024 paths. Those runs used two fixed rules and had no serial dependence. An exploratory check in this session found the mechanism. The stationary-bootstrap SD of the mean is 0.83–0.84 of the true SD under the stress process, at both 24h and 72h blocks. At production settings (n=90, block 14) it is 0.83 even for i.i.d. data. So the production gate shares the same anticonservative variance estimate, and its false-pass rate under dependent nulls is unmeasured. The phase must measure the real gate before changing anything. Any fix must be a conjunctive extra condition, which cannot loosen the gate.

The server has a single choke point for POST at `src/server.ts:148`. A per-session operator token checked right after the existing Origin/content-type check covers every state-changing route, including any added later. The token reaches the browser through a URL fragment set by the Windows launcher. A JSON-safe header carries it on each POST.

**Primary recommendation:** Build CI as one Linux+Windows matrix job (four suites) plus a Linux secret-scan job and a Linux null-calibration job. Use `research/pyproject.toml` + `research/uv.lock` (virtual project, `.venv` in `research/`). Fix the two tests, not the guard. Record the item-43 pin in a new committed pin ledger instead of editing the plan. Measure the real Stage A gate on pre-registered null families before designing the calibration fix.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Four-suite CI, OS matrix | CI (GitHub Actions) | — | Workflow-only change; `package.json` is observer-pinned, so commands live in YAML |
| Python env reproduction | Build tooling (`research/pyproject.toml`, `uv.lock`) | CI cache | Research code is flat scripts in `research/`; venv path `research/.venv` already expected by `scripts/research-*.ts` |
| Operator token verification | API / Backend (`src/operator-session.ts`, called from `src/server.ts`) | — | Authority must be server-side; single POST choke point |
| Token delivery and storage | Browser / Client (`src/web/`) | Launcher (`scripts/dashboard-control.ps1`) | Fragment never reaches server logs; `sessionStorage` is origin (port) scoped |
| Null calibration | Research tooling (`scripts/` TS harness calling real `evaluateStageA` + Python worker) | CI job | Must measure the production gate, not a reimplementation |
| Secret scan | CI | Repo config (`.gitleaks.toml`, `.gitleaksignore`) | Scans history and tree on every push |
| Re-pin policy | Docs + research test | — | Policy text plus an executable ledger test |

## Standard Stack

### Core
| Tool | Version | Purpose | Why Standard |
|------|---------|---------|--------------|
| Bun | 1.4.4 | Root and Workbench suites, server | Already pinned in CI; local binary `../.tools/bun-1.4.4` [VERIFIED: `.github/workflows/ci.yml`, filesystem] |
| `oven/bun` image | `1.4.4` | Dockerfile base | Tag exists, updated 2026-10-22 [VERIFIED: Docker Hub API] |
| `oven-sh/setup-bun` | v2 (latest v2.2.0) | Bun in CI | Already used [VERIFIED: GitHub releases API] |
| uv | 0.13.15 | Lock + sync Python env | Lock resolves universally with hashes [VERIFIED: ran `uv lock` in a probe project] |
| `astral-sh/setup-uv` | v10 (v10.4.2) | uv in CI, also installs Python 3.12 | [VERIFIED: GitHub releases API] |
| Python | 3.12.x (probe used 3.12.16) | Research interpreter | numpy 2.5.5 / scipy 1.18.1 require ≥3.12; nautilus_trader 1.231.0 requires `>=3.12,<3.15` [VERIFIED: PyPI JSON] |
| `@playwright/test` | 1.64.0 (locked) | e2e | Locked in `bun.lock` [VERIFIED: bun.lock] |
| gitleaks | 8.30.1 (binary) | Secret scan | Release checksum verified; ran on repo [VERIFIED: GitHub release + sha256] |

### Python lock contents (probe resolution, 2026-12-12)
| Package | Locked | Note |
|---------|--------|------|
| `arch` | 8.0.0 | Keep below 9 (SPA/StepM defaults change in 9 per `.planning/research/STACK.md`) |
| `numpy` | 2.5.5 | Test env today has 2.4.6 |
| `scipy` | 1.18.1 | |
| `duckdb` | 1.5.6 | 22 scripts import it; 2 tests currently skip without it |
| `pandas` | 2.3.3 | `<3` required; current test env has pandas 3.1.2 |
| `statsmodels` | 0.15.0 | Not imported anywhere yet; pinned for later phases |
| `nautilus_trader` | 1.231.0 | One script (`nautilus_btc_ioc_mechanics.py`); pulls `uvloop` only when `sys_platform != 'win32'` (handled by lock markers) |
| `pyarrow` | 26.0.1 | Transitive (nautilus) |
| `quantstats` | 0.0.86 | `reporting` dependency group only; pulls `yfinance`, `matplotlib`, `seaborn` |

All have cp312 wheels for `win_amd64` and `manylinux x86_64` (quantstats is pure Python) [VERIFIED: PyPI JSON]. All 159 research tests ran on this env on Windows: 2 errors (alias), 0 skips [VERIFIED: local run].

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `uv sync` + `uv.lock` | `uv pip compile --generate-hashes` → `requirements.lock` (suggested in `.planning/research/STACK.md`) | Requirements-style lock is per-platform unless compiled with `--universal`; `uv.lock` is universal and supports groups. Prefer `uv.lock` |
| gitleaks binary | `gitleaks/gitleaks-action@v3` | Action needs a `GITLEAKS_LICENSE` for org-owned repos and is a third-party action; the binary with checksum check avoids both |
| Header token + fragment | HttpOnly cookie | Cookies are not port-isolated on `127.0.0.1`; any other local server port receives them. Header + `sessionStorage` is origin (port) scoped |

**Installation (CI and fresh clone):**
```bash
uv sync --project research --locked --group reporting   # creates research/.venv with Python 3.12
```

## Package Legitimacy Audit

| Package | Registry | Age | Source Repo | slopcheck | Disposition |
|---------|----------|-----|-------------|-----------|-------------|
| arch | PyPI | 8.0.0 released 2025-10-21 | github.com/bashtage/arch [ASSUMED] | [SUS] TYPOSQUAT_RISK ("close to 'torch'") | Keep. Already a project dependency in `research/requirements.txt` and imported by 4 scripts; the flag is name similarity only. Planner: one human-verify checkpoint |
| duckdb | PyPI | 1.5.6 released 2026-09-28 | — | [OK] | Approved |
| pandas | PyPI | 2.3.3 released 2025-09-29 | — | [OK] | Approved |
| statsmodels | PyPI | 0.15.0 released 2026-08-27 | — | [OK] | Approved |
| nautilus_trader | PyPI | 1.231.0 released 2026-08-02 | — | [OK] | Approved |
| numpy, scipy | PyPI | — | — | [OK] | Approved |
| quantstats | PyPI | 0.0.86 released 2026-09-27 | — | [OK] | Approved (reporting group) |
| uv | PyPI / astral | 0.13.15 released 2026-12-12 | github.com/astral-sh/uv | not scanned | Install via `astral-sh/setup-uv`; pin `version: '0.13.15'` |
| gitleaks | GitHub release | 8.30.1 (2026-03-21) | github.com/gitleaks/gitleaks | n/a (binary) | Verify sha256 from `gitleaks_8.30.1_checksums.txt` in CI |

**Packages removed due to [SLOP]:** none. **Flagged [SUS]:** `arch` (false-positive name similarity; existing dependency). No npm packages are added in this phase.

## CI Suite Commands (STAB-01, STAB-02)

Current `.github/workflows/ci.yml`: one job, `ubuntu-latest`, Bun 1.4.4, `bun install --frozen-lockfile`, `npm ci` in `research/workbench`, `bun run check` [VERIFIED: read file]. `bun run check` = `tsc --noEmit` + `bun test ./tests` + `vite build`.

| Suite | Command | Needs |
|-------|---------|-------|
| Root Bun | `bun run check` | `bun install --frozen-lockfile` |
| Workbench | `bun test ./test` with `working-directory: research/workbench` | `npm ci` there first (CI already does it; tests not run today) |
| Python | `uv run --project research --locked python -B -m unittest discover -s research -p "test_*.py"` and the same with `-s scripts/azure` | `uv sync`; stdlib-only azure tests: 4 files, OK (2 skipped) locally |
| Playwright | `bun run test:e2e` (build, then `bun node_modules/@playwright/test/cli.js test`) | Microsoft Edge (`channel: 'msedge'`). Specs spawn `bun --preload e2e/market-preload.ts src/server.ts` themselves on random ports with fixture fetch/WebSocket, so no `webServer` and no network. `bun` must be on PATH |

Playwright facts [VERIFIED: read `playwright.config.ts`, `e2e/*.pw.ts`]: 1 worker, 45 s timeout, 2 projects (desktop-edge, mobile-edge), HTML report to `playwright-report/`. Edge is preinstalled on the Ubuntu 24.04 runner image (Edge 158.0.4370.45, image 20261129) [CITED: github.com/actions/runner-images Ubuntu2404-Readme]. Windows images ship Edge [ASSUMED]. Fallback when missing: `bun node_modules/@playwright/test/cli.js install msedge` (on Linux it needs sudo, which hosted runners have) [CITED: Microsoft Edge Playwright docs, microsoft/playwright#11061].

**Windows-specific facts for the matrix:**
- GitHub Windows runners set `TEMP`/`TMP` to `C:\Users\RUNNER~1\AppData\Local\Temp`. That 8.3 short name triggers exactly the `resolve() != root` refusal in STAB-03 [CITED: actions/runner#424, microsoft/apm#886, pingdotgg/t3code#9570]. This machine has the same condition: `TEMP=C:\Users\AWPERA~1\...` [VERIFIED].
- Do not paper over it by overriding `TEMP` in the workflow. Fix the tests so the Windows leg proves the fix. Root Bun tests already use `realpathSync.native(tmpdir())`. `tests/http.test.ts` uses bare `tmpdir()`, but only as the server cwd, so it is probably fine [ASSUMED]. Plan one triage task for whatever the first Windows run surfaces.
- Line endings: `.gitattributes` pins eol for every protocol-pinned file (`eol=lf`, `eol=crlf`, or `-text` for two mixed-ending files). The working copy matches all pins except the known stale one on Windows with `core.autocrlf=true` [VERIFIED: `git ls-files --eol`, hash audit]. Linux checkouts honor the same attributes. Never edit `.gitattributes` in this phase.
- Platform splits already exist: `tests/dashboard-launcher.test.ts` is `skipIf(platform !== 'win32')`, and the SIGTERM test is skipped on Windows. The Windows leg is the first place the launcher test runs in CI.
- Longest tracked path is 144 chars; with the runner prefix it stays under 260 [VERIFIED].

**Merge blocking:** a failing job does not block merge by itself. Making the matrix jobs required status checks is a repository setting. Planner: add a `checkpoint:human-action` (or a `gh api` call the user approves) to set branch protection on `main`.

## Version Pins (STAB-04)

Bun mentions outside `data/` and `.planning/` [VERIFIED: git grep]:
| Location | Value | Action |
|----------|-------|--------|
| `.github/workflows/ci.yml:12` | `1.4.4` | Keep; repeat in every job |
| `Dockerfile:1` | `oven/bun:1.4.2` | Change to `oven/bun:1.4.4` |
| `README.md:101` | "tested with 1.4.2" | Change to 1.4.4 |
| `uptill.txt:463` | 1.4.2 | Stray tracked file (CONCERNS). Leave it, or delete with user OK; not a pin |
| `CLAUDE.md:31`, `.planning/codebase/STACK.md:18` | describe the mismatch | Update text after the fix |
| `docs/*.md` (13 files) | 1.4.4 | Already correct |
| `research/item66_shadow_uncertainty.py:15`, `research/verify_failed_auction_trace.py:18` | hardcoded `../.tools/bun-1.4.4/bun-windows-x64/bun.exe` | Already 1.4.4; Windows-only path (note for Linux CI if their tests ever need Bun) |

Do NOT add `"packageManager": "bun@1.4.4"` or new scripts to `package.json`, and do not regenerate `bun.lock`. Both are in `acceptanceSourceFiles` (the 18 observer-pinned files: `package.json`, `bun.lock`, `scripts/accept-lighter.ts`, `scripts/lighter-acceptance-{clock,evidence,observation,progress}.ts`, `src/path-safety.ts`, `src/lighter.ts`, `src/lighter-{stream,book,stats,trades,evidence,acceptance}.ts`, `src/paper-math.ts`, `src/store.ts`, `src/domain.ts`) [VERIFIED: `scripts/lighter-acceptance-evidence.ts:6-11`]. `@types/bun` resolves to 1.4.2 in the lock; leave it.

## Python Environment Layout (STAB-05)

Recommended files (all new, in `research/`):
```
research/
├── pyproject.toml      # virtual project, requires-python ==3.12.*, exact pins, [dependency-groups] reporting
├── uv.lock             # universal lock, sha256 per wheel/sdist (344 hashes in the probe)
├── .python-version     # 3.12
├── requirements.txt    # UNCHANGED (its sha256 is recorded as requirementsSha256 in engine identities)
└── requirements-reporting.txt  # UNCHANGED
```

`research/pyproject.toml` (verified to lock and sync in the probe):
```toml
[project]
name = "algory-research"
version = "0"
requires-python = "==3.12.*"
dependencies = [
  "arch==8.0.0",
  "numpy==2.5.5",
  "scipy==1.18.1",
  "duckdb==1.5.6",
  "pandas==2.3.3",
  "statsmodels==0.15.0",
  "nautilus_trader==1.231.0",
]

[dependency-groups]
reporting = ["quantstats==0.0.86"]

[tool.uv]
package = false   # flat scripts; do not build/install the project
```
The probe used unpinned `numpy`/`scipy` and `pandas>=2.3.3,<3`. It resolved to the values above. Exact pins are recommended so the lock and the declared intent agree.

Why `research/` and not repo root: `scripts/research-own-captures.ts:204`, `research-promote.ts:169` and `research-walkforward.ts:170` already resolve `research/.venv/{Scripts/python.exe|bin/python}`. `.gitignore:25` already ignores `research/.venv/`. `uv sync` in a project dir creates `.venv` next to `pyproject.toml` [CITED: docs.astral.sh/uv/concepts/projects/layout]. `package = false` forces uv not to build/install the project [CITED: docs.astral.sh/uv/concepts/projects/config]. `uv.lock` is universal across OS/arch/Python markers [CITED: layout page]. `--locked` errors if the lock is stale [CITED: docs.astral.sh/uv/concepts/projects/sync].

Keep `research/requirements.txt` byte-identical. `scripts/research-promote.ts:132`, `research-own-captures.ts:192` and `research-walkforward.ts:150` hash it into engine identities as `requirementsSha256`. Its ranges (`arch>=7,<9`, `numpy>=1.26`, `scipy>=1.11`) are compatible with the lock. `research/btc_trial_statistics.py:180` (pinned file) tells users to install from `requirements.txt`; that text cannot change. Document in README that the lock is authoritative.

Optional: point `ALGORY_RESEARCH_PYTHON` at `research/.venv` in CI and set `ALGORY_VERIFY_REAL_BTC_WORKER=1`. That would also exercise the real-worker tests in `tests/btc-stage-a*.test.ts`, which are skipped today. The user should decide this; it adds runtime and may surface new failures.

## Failing Python Tests and Re-pin Policy (STAB-03)

**Observed** (`python -B -m unittest discover -s research -p 'test_*.py'`):
- Existing test env (`data/btc-statistics-test-env`, Python 3.11.9, arch 8.0.0, numpy 2.4.6, pandas 3.1.2, scipy 1.17.1, statsmodels 0.15.0, no duckdb/quantstats): 159 run, 2 errors, 3 skipped, 13.3 s.
- Probe env (3.12.16, locked deps): 159 run, 2 errors, 0 skipped, 13.8 s.

**Path alias: CONFIRMED.** Both errors raise `ValueError: Archive root resolves through an alias` at `research/collect_lighter_free_depth.py:127` (`require(root.resolve() == root, ...)`). `tempfile.gettempdir()` returns `C:\Users\AWPERA~1\...`, and `resolve()` returns the long name. With `TEMP` set to the long path, both tests pass. Fix:
- `research/test_collect_lighter_free_depth.py:17-18`: `root = Path(scratch).resolve() / "evidence"`.
- `research/test_combine_lighter_depth_archives.py:12-13`: `root = Path(tmp).resolve()`.
- Keep the production guard unchanged.

**Stale pin: CONFIRMED, but not a unittest failure.** `test_item43_locked_replication.py` passes (5 tests) because it never calls `protocol()`. `protocol()` itself raises `Changed protocol dependency: src/btc-stage-a.ts`. Current sha256 ≠ `c910493d…d799` in `research/item43_locked_replication_plan.json:44`. All other 11 sourcePins match. A full audit of every `research/*_plan.json` pin found this to be the only stale one. The pinned bytes exist only in git-ignored `data/item43-locked-replication/pinned-sources/src/btc-stage-a.ts`. Git history cannot restore them: `5ee8240` is the only commit touching either file, and it already has the new bytes. Diff (pinned → current) [VERIFIED: diff]:
- imports and adds six rule families to `STAGE_A_RULES` (`DIP`, `RELIEF`, `BREAKOUT6`, `BREAKOUT3`, `SQUEEZE`, `STRONG_CLOSE`), all requiring `tape.market === 'lighter-btc-1'`;
- adds optional `StageAPolicy.maximumBlockExposureDriftBps` and `exposureBlocks()`. When the field is absent, `passed` is unchanged (`exposureDrift?.withinLimit !== false` is true) and the output object is unchanged;
- `simulate()` gains an optional `hourlyExposure` accumulator with no effect on results.

**What "re-pin" means for `item43_locked_replication`:** editing `sourcePins` changes the plan bytes. That forces a new `PLAN_SHA` in `research/item43_locked_replication.py:23`, which changes that file's bytes. Both are bound by the existing receipt (`planSha256`, `implementationSha256`) and are LF-pinned in `.gitattributes`. A re-pin in place would therefore invalidate the closed study's evidence chain. Do not do it. Recommended instead:
1. Add `docs/PROTOCOL_PINS.md` with the policy:
   - A pin changes only by a new, dated, committed record that names the old hash, the new hash, the diff classification (protocol-relevant or not) and the evidence for it.
   - Closed studies are never re-pinned. Their CLIs keep refusing changed engines.
   - Protocol-relevant engine changes get a new schema/version, not a new hash on the old one.
   - Pins under the 18 observer files and `data/verified-evidence/` follow the feed-release process only.
2. Add a committed ledger, e.g. `research/protocol_pin_ledger.json`, with one entry for the item-43 study. Fields: plan path, dependency `src/btc-stage-a.ts`, pinned `c910493d…`, current hash, status `closed-study-engine-moved` and the additive-diff rationale.
3. Add `research/test_protocol_pins.py`. For every `research/*_plan.json` with `pins`/`sourcePins`/`workerSourceLfSha256`, it asserts each pin is either current or covered by a ledger entry with a matching current hash. Any future silent drift then fails CI, and the item-43 state becomes an explicit, reviewed record.
4. Optional, user decision: an equivalence receipt that re-scores the locked item-43 rows with the current engine and confirms identical outputs for the item-43 rules. This needs `data/` inputs that are not on a fresh clone, so it cannot run in CI.

**Deliberate evidence pins that must never be silently updated:**
- `PLAN_SHA`/`PLAN_PIN` constants in `research/item43_*.py`.
- `sourcePins`/`pins`/`workerSourceLfSha256` in `research/item43_*_plan.json`.
- Receipt SHA-256s quoted in `docs/BTC_TRIAL_STATISTICS.md`.
- The 18 `acceptanceSourceFiles`.
- `data/verified-evidence/**` (`-text`).
- `research/lighter-btc-standard-fee.json` (holdout freeze).
- `data/qualia-audit-20261204-23cce2d5/**` (`-text`).
- Pinned operator keys in `src/paper-release-operator-keys.ts`.
- `src/btc-stage-a.ts` and `research/btc_trial_statistics.py` hashes used by tests and plans.
- `.gitattributes` eol rules.

## Stage A Null Calibration (STAB-06)

### How the gate decides [VERIFIED: read source]
- `evaluateStageA` (`src/btc-stage-a.ts:204-256`): for each rule it simulates the candidate at costs 2/5/10 bps and a matched constant-exposure benchmark. At cost 5 it calls the Python worker twice, with `meanBlockPeriods` 7 and 14 (`PAIRED_BLOCKS`). Each call uses `periodMs = DAY`, `replications: 5000`, `seed: policy.seed` (the same seed for every rule and path), `minimumPeriods: 90` and `minimumTrades: 25`.
- `stageAConfidenceBps(m, prior) = 10000 - floor(500/(m+prior))`: a two-sided interval at 1 - 5%/m, so the lower tail is 2.5%/m.
- `decideBtcTrial` (`src/btc-trial-decision.ts:50-85`): `passed-criteria` only if both lanes' lower bounds exceed `floor = minimumExcess / capital / periods`; drawdown and sample floors also apply.
- A rule passes when, at costs 5 and 10: exposure is in 1..9500 bps, cycles ≥ 25, both point excesses > minimum, drawdown is within the limit, both block lengths pass, and the optional drift limit holds. The family survivor is the best passing rule.
- Worker (`research/btc_trial_statistics.py:139-158`): `arch.bootstrap.StationaryBootstrap(block, pairs, seed).conf_int(mean, reps, method="percentile", size=confidence)` on the two-column per-period paired change (vs flat, vs benchmark).

### Where 14.5–17.5% comes from [VERIFIED: `docs/BTC_TRIAL_STATISTICS.md:147-162`, `research/item43_bootstrap_sensitivity_plan.json`, `research/item43_dependence_family.py:50-63`]
| Setting | Stress study | Production Stage A |
|---------|--------------|--------------------|
| Period / horizon | hourly, 720 h | daily, ≥ 90 days |
| Mean block | 24 h or 72 h (one per cell) | 7 and 14 days, both must pass |
| Replications | 500 / 2,000 | 5,000 |
| Members m | 4 | family size + prior selectable |
| confidenceBps | 9750 (one-sided 5% / 4 = 1.25% lower tail) | 9875 for m=4 (0.625% lower tail) |
| Floor | lower > 0 | lower > 25 bps-of-capital floor per period |
| DGP | 27-tap moving sum of ±1 signs (8,000 scale), 12 h on / 12 h off, market shared, benchmark-matched | real rule schedules on bar tapes, costs, funding |
| Counts | 35, 29, 31, 31 of 200 | not measured under dependence |

Production-engine null evidence: the shared-candle campaign null (90-day, i.i.d. ±5-minute moves, zero drift, zero funding, 1,024 seeds per volatility) gave 7/1,024 (0.68%) and 3/1,024 (0.39%) funded-family passes [VERIFIED: `docs/BTC_TRIAL_STATISTICS.md:168-176`]. That run used `research/item43_campaign_funded.py`, a numpy reimplementation of the funded gate with precomputed bootstrap indices, checked against the TS engine on sample paths. Its inputs are under git-ignored `data/funding-evidence/...`, so it cannot run in CI as-is.

### Exploratory mechanism check (this session, not a receipt)
| Process | n | Block | Bootstrap SD / true SD of mean |
|---------|---|-------|--------------------------------|
| 27-tap, 12 h on/off (stress-like), 400 paths, 2,000 reps | 720 | 24 | 0.834 (1.25% tail ratio 0.829) |
| same | 720 | 72 | 0.843 (0.833) |
| i.i.d. daily | 90 | 7 | 0.910 |
| i.i.d. daily | 90 | 14 | 0.832 |
| MA(5) daily | 90 | 7 / 14 | 0.831 / 0.809 |

A 17% SD shortfall turns a nominal 1.25% one-sided tail (z = 2.24) into an effective z ≈ 1.86, about 3.1% per member. For 4 near-independent members that is about 12% per family, plus tail-resolution noise at 500 reps. That is the same order as the 14.5–17.5% observed. Longer blocks do not help: they cut dependence bias but leave fewer effective blocks (720/72 ≈ 10; 90/14 ≈ 6), and the small-sample bias takes over.

### Candidate causes with evidence
| Cause | Evidence for | Evidence against | Status |
|-------|--------------|------------------|--------|
| Bootstrap variance underestimation (block too short for dependence, or too few effective blocks) | SD ratio 0.83–0.84 at both block lengths; FP did not fall from 24 h to 72 h | — | Primary suspect; quantify per production setting |
| Percentile tail resolution (few draws in tail) | 500→2,000 reps removed 6 passes at 24 h (17.5→14.5%) | 72 h cell unchanged at 2,000 | Contributes ~3 pp in stress; production uses 5,000 |
| Multiple-testing correction | 2→4 members raised FP (8.5→13.5% at 27 taps) | Bonferroni is conservative under positive dependence; the per-member marginal rate (~3–4%) is already above nominal | Not the cause; marginal miscalibration is |
| One-sided vs two-sided accounting | Stress study used one-sided 5% family (9750 for m=4) | Production uses two-sided 5% (9875 for m=4), which is stricter | Explains why the stress number overstates production; not a production defect |
| Effective-trials count (`priorSelectableCount`) | Campaign correction is Bonferroni-style and ignores dependence between windows (`docs/BTC_TRIAL_STATISTICS.md:374`) | — | Affects campaign-level rate; measure separately |
| Same data reused for selection and scoring | Selection-null study: reuse +0.39 pp, interval includes 0 (`:187-196`) | Small effect at this precision | Minor; keep in harness as a factor |
| Common bootstrap seed across members and paths | `policy.seed` constant; members share index draws | Same indices for candidate and benchmark is intended pairing | Check: correlated member verdicts lower family FP, so it is not a cause of excess |
| Percentile vs studentized interval | Percentile intervals under-cover for small effective n | — | Test as a factor |

### Diagnosis procedure (before any fix)
1. **Pre-register.** Commit `research/stage_a_null_calibration_plan.json` before running anything. It fixes:
   - the DGPs: (a) i.i.d. zero-drift random walk with zero funding; (b) a dependent null with serially correlated returns and volatility clustering, zero expected drift and zero timing edge; (c) the stress residual process translated to daily marks;
   - 200 families per DGP, seeds, rule families (the registered funded family `FUNDED_DEVELOPMENT_RULES`, plus a 4-rule family);
   - the endpoint (any rule passes), the acceptance rule and Wilson intervals.
   Pin it by sha256 like the item-43 plans.
2. **Measure the real gate.** Run a TS harness, e.g. `scripts/stage-a-null-calibration.ts`. It builds synthetic `StageATape`s (`algory-btc-stage-a-tape-v1`, market `lighter-btc-1` so all rules are eligible), calls `evaluateStageA` unchanged and records per-rule and family verdicts plus both lower bounds. Use `ALGORY_RESEARCH_PYTHON=research/.venv/...`. No new capture: synthetic tapes only.
3. **Decompose** on the DGP(s) that exceed 5%. Run each with one factor changed:
   - per-member marginal rate vs 2.5%/m;
   - oracle check: lower bound computed with the true SD of the mean, known from the DGP;
   - replications 5,000 vs 20,000;
   - horizon 90 vs 180 vs 360 days;
   - percentile vs `studentized`/`bca` (`arch` `conf_int` supports `basic, percentile, studentized, norm, bc, bca` and `tail='lower'` [VERIFIED: arch 8.0.0 signature]);
   - block choice via `arch.bootstrap.optimal_block_length` [VERIFIED: present in arch 8.0.0].
4. **Write the diagnosis** into `docs/BTC_TRIAL_STATISTICS.md` (new item-43 section) and the receipt, before code changes.
5. **Fix only by conjunction.** Add a condition on top of the existing pass, never replacing it. Candidates:
   - a variance-inflated or t-quantile lower bound based on effective blocks n/b;
   - a minimum effective-block count;
   - a simulation-calibrated critical value from the pre-registered null.
   A conjunctive rule satisfies `new_pass ⇒ old_pass` by construction. Add a property test asserting it on every evaluated path.
6. **Version the change.** `btc_trial_statistics.py` (sha `9adda96b…`) and `src/btc-stage-a.ts` are pinned by item-43 plans and tests. Put the new condition in a new module/schema version (e.g. `algory-btc-trial-statistics-v2` worker file, or a new `src/btc-stage-a-calibration.ts` consumed by the decision step). Planning note: the plans name it `src/btc-stage-a-calibrated-gate.ts` with schema `algory-btc-stage-a-null-calibration-v1` ("calibrated gate") to avoid colliding with roadmap Phase 7 "Stage A v2". Record the change in the pin ledger. Re-run the 200-family job on the fixed gate and commit the receipt.

### Runtime and CI shape
- One in-process worker call takes about 0.05 s. A cold Python start with `numpy` + `arch` takes about 1.5 s [VERIFIED: timed]. `evaluateStageA` spawns Python per call (`Bun.spawnSync`, 30 s timeout), giving 2 calls per rule. For 200 families × 2 rules that is 800 spawns, about 20 min serial. Shard across processes or a 4-way job matrix. Measure in Wave 0.
- Do not add an injection seam to `evaluateStageA` or a batch mode to the v1 worker. Both files are pinned.
- Trigger on `pull_request` and `push` to `main`, plus nightly `schedule` and `workflow_dispatch`. Make it a required check, with a path filter if the user prefers, on `src/btc-*.ts`, `research/btc_trial_statistics.py`, `research/pyproject.toml`, `research/uv.lock` and the plan file. Upload the receipt as an artifact.

## Secret Scan (STAB-07)

**Run in this session** (gitleaks 8.30.1, checksum `d29144de…afc4e` verified, `gitleaks git . --redact`): 55 commits, ~19.8 MB, 3 findings, all rule `generic-api-key`, all false positives [VERIFIED]:
| File:line | What it is |
|-----------|------------|
| `tests/fixtures/btc-candidate-scheduler.ts:40` | `invalidationKey` fixture identifier (35 chars) |
| `tests/workbench-reviewer-benchmark.test.ts:156` | `apiKey: 'fixtur…'` fixture string (23 chars) |
| `data/qualia-audit-20261204-23cce2d5/.../checks-manifest.json:129` | a 64-char lowercase hex sha256 file digest (`binance/raw/funding_api_probe.json`) |

Config (`.gitleaks.toml` at repo root, auto-detected [CITED: github.com/gitleaks/gitleaks README]):
```toml
[extend]
useDefault = true

[[allowlists]]
description = "Committed sha256 digests in evidence manifests are not secrets"
targetRules = ["generic-api-key"]
regexes = ['''^[0-9a-f]{64}$''']

[[allowlists]]
description = "Synthetic fixture values"
targetRules = ["generic-api-key"]
paths = ['''^tests/fixtures/''', '''^tests/[^/]+\.test\.ts$''', '''^research/workbench/test/''']
stopwords = ['''fixture''']
```
The path allowlist is broad. Prefer exact fingerprints in `.gitleaksignore` (`<commit>:<file>:<rule>:<line>`) for the two test findings, and keep only the sha256 regex rule global. Do not add `#gitleaks:allow` comments to files under `data/qualia-audit-*` or other `-text` evidence: that changes pinned bytes.

CI job (Linux only is enough; scanning is OS-independent):
1. `actions/checkout` with `fetch-depth: 0`.
2. Download `gitleaks_8.30.1_linux_x64.tar.gz` and the checksums file; verify with `sha256sum -c`.
3. **Planted-key self-test:** write a synthetic key into `$RUNNER_TEMP/planted/` at runtime and run `gitleaks dir "$RUNNER_TEMP/planted" --no-banner`. Build the key from concatenated parts (e.g. a PEM `BEGIN` header + random base64 body, or an `AKIA` + random 16 chars AWS id), so no detectable key is ever committed. Assert exit code 1.
4. `gitleaks git . --redact --no-banner --exit-code 1 --report-format sarif --report-path gitleaks.sarif`; upload SARIF on failure.

`gitleaks dir .` over the working tree is impractical locally (it walks `node_modules` and ignored `data/`); in CI the tree is the clean checkout, so `git` mode plus the committed tree is enough.

## Operator Session Token (STAB-08)

### Current boundary [VERIFIED: `src/server.ts:128-321`]
- `Bun.serve` on `127.0.0.1`, Host allowlist (`:136`), 12 MiB body cap, CSP `default-src 'self'` (no inline script).
- `/api/ingest/{fill,heartbeat,mark}` POST: bearer ingestion token (`operations.authorized`: sha256 + `timingSafeEqual`, `src/operations.ts:78-79`).
- Every other POST goes through one branch (`:148`). It requires `Origin` ∈ {`http://127.0.0.1:port`, `http://localhost:port`} and `Content-Type: application/json`, otherwise 403. Then it routes.
- GET routes are read-only. `/api/paper/events` (SSE) checks Origin and `Sec-Fetch-Site`. No authentication anywhere else.

### State-changing routes (all in the POST branch)
- **Workbench and research jobs:** `/api/agents/workbench/actions`, `/api/research/jobs`, `/api/research/jobs/:id/cancel`, `/api/research/jobs/:id/rerun`.
- **Paper:** `/api/paper/session` (enable), `/api/paper/fee-profile`, `/api/paper/baseline-reconcile`, `/api/paper/market`, `/api/paper/protection`, `/api/paper/leverage`, `/api/paper/mainnet-order`, `/api/paper/cancel`, legacy `/api/paper/order` and `/api/paper/flatten` (rejected).
- **Limits and halt:** `/api/risk/allocation`, `/api/risk/save`, `/api/halt`, `/api/reset`, `/api/stats/reset`, `/api/fleet/brake`.
- **Connections and credentials:** `/api/connections/{save,delete,sync}`, `/api/lighter/{save,delete,sync}`, `/api/ingestion-token` (rotates and returns the ingestion token), `/api/fills/import`.
- **Bots and commands:** `/api/bots/add`, `/api/command`, `/api/backtest`, `/api/promote`.
- **Agents:** `/api/agents/{enable,disable,tick,promote,lock}`, `/api/alerts/{acknowledge,test}`.
- **Fleet:** `/api/fleet/{enable,disable,create,update,delete,start,pause,backtest}`.

There is no "arm" endpoint yet. "Arm" maps today to `paper/session`, `fleet/enable`, `agents/enable` and `agents/promote`. "Flatten" is the rejected legacy route. "Limits" are `risk/save`, `risk/allocation`, `fleet/brake` and `paper/leverage`.

`src/paper-automation-authorization.ts` "session token" is something else: a store-held authorization snapshot re-checked at order settlement, not HTTP auth. Leave it alone.

### Design
1. **New module `src/operator-session.ts`** (keeps logic out of `server.ts`, does not touch observer-pinned `src/store.ts` or `src/domain.ts`):
   - Takes the token from `ALGORY_OPERATOR_TOKEN` if set. Validate it: base64url or hex, ≥ 32 bytes of entropy; reject weak values and fail startup.
   - Otherwise generates `randomBytes(32).toString('base64url')`.
   - Keeps only the sha256 digest in memory. `verify(header)` compares digests with `timingSafeEqual` (same pattern as `operations.authorized`).
   - The token is regenerated per process, never persisted by the server, and never written to the store, audit or journal.
2. **`src/server.ts`:** inside the POST branch, immediately after the existing Origin/content-type 403 check and before the workbench-actions branch, add: `if (!operatorSession.verify(req.headers.get('x-algory-operator'))) return json({ error: 'Operator session token required' }, 401);`.
   - Keeping the Origin check first preserves the existing 403 assertions in `tests/http.test.ts` and `e2e/research.pw.ts`.
   - Being before routing makes it default-deny for future routes.
   - Ingest routes keep their own token.
   - Do not import any execution module.
3. **Banner:** when the token was generated (not supplied), print `http://127.0.0.1:<port>/#operator=<token>` in the existing startup `console.log`. When supplied by the launcher, print only that a launcher token is in use. The launcher redirects stdout to `data/dashboard-launcher/stdout.log`, and that log should not hold a token.
4. **Browser:** add `src/web/operator-session.ts`.
   - On load, read `location.hash` `#operator=…`, store it in `sessionStorage` (origin- and port-scoped) and strip the fragment with `history.replaceState`.
   - Export `postJson(path, body)` that adds `X-Algory-Operator`.
   - Replace the 13 direct POST call sites: `AgentsConsole.tsx:79`, `AgentWorkbenchPanel.tsx:39`, `FleetConsole.tsx:186`, `LighterConnection.tsx:6`, `main.tsx:70`, `OperationsConsole.tsx:13`, `PaperAccount.tsx:39`, `PortfolioAllocation.tsx:19,26`, `ResearchLab.tsx:202,230,238`, `StatsArchive.tsx:10`.
   - On 401, show "Open the dashboard from the launcher to get an operator session."
   - The custom header also forces a CORS preflight for any cross-origin attempt.
5. **Windows launcher** (`scripts/dashboard-control.ps1`):
   - Generate the token with `[System.Security.Cryptography.RandomNumberGenerator]` (32 bytes → base64url).
   - Set `$env:ALGORY_OPERATOR_TOKEN` around `Start-Process`, the same way `PORT` is set and restored at lines 58-62.
   - Add the token to `owner.json` (`data/dashboard-launcher/`, same-user trust as `data/vault.key`) so the `Open` action (line 101) can reopen `"$Url/#operator=$token"`.
   - `Start-Process "$Url/#operator=$token"` at line 74.
   - `scripts/start-terminal.ps1` (port 3000) needs the same change or a note that it opens tokenless (read-only) sessions.
   - Update `tests/dashboard-launcher.test.ts` (Windows-only).
6. **Tests:**
   - `tests/http.test.ts` and `tests/agent-workbench-actions.test.ts` spawn the server: pass `ALGORY_OPERATOR_TOKEN` in env and add the header to `post()`.
   - New `tests/operator-session.test.ts` (unit).
   - New HTTP test: for each state-changing route, no header → 401, wrong token → 401, right token → old behavior. Also: GET routes and `/api/ingest/*` with the ingestion token still work, and the token never appears in `/api/state`, `/api/operations` or the audit table.
   - e2e: every `page.request.post` adds the header (6 specs), and every `page.goto(base)` becomes `page.goto(base + '/#operator=' + token)`.

**Threat-model honesty:** a process running as the same Windows user can read `owner.json` or the server's environment. The token stops tokenless local scripts, other OS users, browser extensions without the URL, and cross-origin pages. Full isolation from same-user malware needs a separate OS user, which the roadmap plans later. State this in `docs/`.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Python lock with hashes | pip-freeze scripts | `uv lock` / `uv sync --locked` | Universal markers (uvloop Linux-only), hashes, groups |
| Secret detection | grep regexes | gitleaks default rules + allowlist | 100+ maintained rules, history scan, fingerprints |
| Constant-time compare | `===` on tokens | `node:crypto` `timingSafeEqual` on digests | Already the repo pattern |
| Token generation | `Math.random` | `randomBytes(32)` / .NET `RandomNumberGenerator` | CSPRNG |
| Block length choice | ad-hoc constant | `arch.bootstrap.optimal_block_length` (diagnostic factor) | Politis–White estimator in arch |
| Interval methods | custom quantile code | `arch` `conf_int(method=..., tail='lower')` | Same library as the pinned worker |
| Binomial CIs | normal approx | Wilson interval (already `rate` in `research/item43_synthetic_power.py`) | Reuse |

## Common Pitfalls

### Pitfall 1: Silent re-pin
**What goes wrong:** someone updates `sourcePins` or `PLAN_SHA` to make a check pass. **Why:** the check looks like a stale test. **Avoid:** ledger + `test_protocol_pins.py`; reviewers reject hash-only diffs to `research/*_plan.json` or `PLAN_*` constants. **Warning sign:** a diff touching a 64-hex string with no ledger entry.

### Pitfall 2: Editing an observer-pinned file
**What goes wrong:** adding scripts to `package.json`, regenerating `bun.lock`, or touching `src/store.ts`/`src/domain.ts`/`src/path-safety.ts` for the token or path fixes breaks the 18-file acceptance pin. **Avoid:** keep CI commands in YAML; put the token in a new module. **Check:** `git diff --name-only` against the `acceptanceSourceFiles` list in each plan's verification.

### Pitfall 3: Masking the Windows alias bug
**What goes wrong:** setting `TEMP` to a long path in CI makes the Windows leg green without proving the fix. **Avoid:** leave the runner TEMP as is; fix the tests with `.resolve()`.

### Pitfall 4: Loosening the gate while "calibrating"
**What goes wrong:** swapping percentile for another method or changing block length can widen some intervals and narrow others. **Avoid:** conjunctive tightening only, plus a property test `new_pass ⇒ old_pass`.

### Pitfall 5: Calibrating the wrong object
**What goes wrong:** re-running the worker-level stress study and calling it the gate rate. **Avoid:** the CI job calls `evaluateStageA`; report stress-study numbers separately.

### Pitfall 6: 200 families cannot certify 5%
**What goes wrong:** 10/200 = 5% has a Wilson 95% interval of about 2.7–9.0%. **Avoid:** write the acceptance rule into the plan (point estimate ≤ 5%, i.e. ≤ 10/200, as the requirement says) and report the Wilson upper bound; the docs already note this limit.

### Pitfall 7: numpy upgrade changes reproduced receipts
**What goes wrong:** the lock moves numpy 2.4.6 → 2.5.5 and scipy 1.17.1 → 1.18.1. Reproduced item-43 receipts may not be byte-identical. **Avoid:** do not re-run closed studies as CI checks; the calibration job produces new receipts with recorded runtime versions.

### Pitfall 8: Token leaks into logs
**What goes wrong:** printing the token when stdout is redirected to `data/dashboard-launcher/stdout.log`, or echoing it in error JSON or audit rows. **Avoid:** print only when generated by the server; test that no response or audit row contains it.

### Pitfall 9: gitleaks allow comments in evidence
**What goes wrong:** inline `gitleaks:allow` changes pinned bytes under `-text` paths. **Avoid:** `.gitleaksignore` fingerprints or config allowlists.

## Code Examples

### CI skeleton (`.github/workflows/ci.yml`)
```yaml
name: Verify terminal
on:
  push:
  pull_request:
  schedule: [{ cron: '17 3 * * *' }]
  workflow_dispatch:
permissions: { contents: read }
env: { LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false' }   # optional belt-and-braces
jobs:
  suites:
    strategy: { fail-fast: false, matrix: { os: [ubuntu-latest, windows-latest] } }
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v7
      - uses: oven-sh/setup-bun@v2
        with: { bun-version: '1.4.4' }
      - uses: astral-sh/setup-uv@v10
        with: { version: '0.13.15', enable-cache: true, cache-dependency-glob: research/uv.lock }
      - run: bun install --frozen-lockfile
      - run: npm ci
        working-directory: research/workbench
      - run: uv sync --project research --locked --group reporting
      - run: bun run check
      - run: bun test ./test
        working-directory: research/workbench
      - run: uv run --project research --locked --no-sync python -B -m unittest discover -s research -p "test_*.py"
      - run: uv run --project research --locked --no-sync python -B -m unittest discover -s scripts/azure -p "test_*.py"
      - run: bun run test:e2e
      - if: failure()
        uses: actions/upload-artifact@v4
        with: { name: playwright-${{ matrix.os }}, path: playwright-report }
  secret-scan:   # ubuntu-latest, fetch-depth 0, gitleaks 8.30.1 + checksum, planted-key self-test, gitleaks git
  null-calibration:  # ubuntu-latest, uv sync, ALGORY_RESEARCH_PYTHON=research/.venv/bin/python, bun scripts/stage-a-null-calibration.ts
```
The `@v7`/`@v10` majors were confirmed from GitHub releases on 2026-12-12. `actions/upload-artifact@v4` is [ASSUMED] current. Pinning actions to commit SHAs is recommended hardening. Skip `schedule` for the `suites` job with `if: github.event_name != 'schedule'` if nightly should run only calibration.

### Test fix (pattern)
```python
with TemporaryDirectory() as scratch:
    root = Path(scratch).resolve() / "evidence"   # canonical scratch root; production guard unchanged
```

### Server guard placement
```ts
if (req.method === 'POST') {
  if (![origin, `http://localhost:${port}`].includes(req.headers.get('origin') || '') || !req.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Same-origin JSON requests required' }, 403);
  if (!operatorSession.verify(req.headers.get('x-algory-operator'))) return json({ error: 'Operator session token required' }, 401);
  // existing routing continues unchanged
```

## State of the Art

| Old Approach | Current Approach | Impact |
|--------------|------------------|--------|
| gitleaks `[allowlist]` | `[[allowlists]]` with `targetRules` (v8.25.0+) | Use the new table form |
| `gitleaks detect/protect` | `gitleaks git` / `gitleaks dir` (old commands deprecated v8.19.0) | Use new subcommands |
| requirements.txt ranges | `uv.lock` universal lock with hashes | Reproducible on both OSes |

LangSmith: tracing is already disabled in code. `research/workbench/src/checkpointer.ts:13-16` sets four tracing variables to `false` and deletes the API key and endpoint variables. `src/agent-workbench-actions.ts:102` forces `LANGSMITH_TRACING=false` for children. The `langsmith` package is in the workbench lock. Setting the two env vars at workflow level is optional extra safety; nothing else is needed.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Windows runner images ship Microsoft Edge | CI Suite Commands | e2e leg fails; add `install msedge` step |
| A2 | `tests/http.test.ts` bare `tmpdir()` is safe on `RUNNER~1` | CI Suite Commands | Extra Windows failures; triage task covers it |
| A3 | `Start-Process` keeps the `#operator=` fragment when opening the default browser | Operator token | Launcher opens a tokenless session; fall back to a one-time `?bootstrap=` exchange |
| A4 | The sha256-regex allowlist plus fingerprints keeps gitleaks at zero findings on Linux checkout (scan ran on Windows working repo history) | Secret Scan | First CI run fails; add fingerprints |
| A5 | Real-gate null rate under dependent DGPs may exceed 5%; under i.i.d. it is far below | Calibration | If all DGPs are already ≤5%, the "fix" is a documented diagnosis plus the CI job, with no gate change |
| A6 | 200-family real-engine run fits a CI budget once sharded | Calibration | Move to nightly + path-filtered PR runs |
| A7 | `arch` source repo is github.com/bashtage/arch | Legitimacy | Low; long-standing dependency |
| A8 | `actions/upload-artifact@v4` is current | Code Examples | Use the latest major |

## Open Questions (RESOLVED)

1. **Which null DGP defines "≤5% across 200 null families"?**
   - Known: i.i.d. nulls give <1% on the real funded gate; the stress worker study gives 14.5–17.5%.
   - Unclear: whether the requirement targets the real gate under a dependent null, and with what dependence.
   - Recommendation: the user confirms the DGP list and acceptance rule in the pre-registered plan (point estimate ≤10/200 on every DGP; report the Wilson upper bound).
   - **RESOLVED:** the real production `evaluateStageA` gate is measured on 200 families for each of three nulls (i.i.d. random walk, dependent residual, volatility regimes); acceptance is ≤10/200 per process with the Wilson 95% interval reported. Source: `01-CONTEXT.md` "Operator decisions after research" (Calibration); pre-registered in plan 01-07.
2. **Should the item-43 study get an equivalence receipt?** It needs ignored `data/` inputs and cannot run in CI. Recommendation: the ledger entry is enough for Phase 1; equivalence is optional and run locally.
   - **RESOLVED:** the protocol pin ledger entry is enough for Phase 1; an equivalence receipt is optional, local only and out of CI. Source: plan 01-02 Task 2 (Claude's discretion per `01-CONTEXT.md`).
3. **Calibration trigger: every push or path-filtered plus nightly?** Depends on the measured runtime. Recommendation: measure in Wave 0, then decide.
   - **RESOLVED:** plan 01-07 pre-registers the rule: if the full 600-family run takes 10 minutes or less it runs on every push as a required check; otherwise it runs on Stage A and statistics path changes, nightly and on manual dispatch, and is not required. Plan 01-12 applies the measured result. Source: plans 01-07 and 01-12 (Claude's discretion on CI layout per `01-CONTEXT.md`).
4. **Enable real-worker tests (`ALGORY_VERIFY_REAL_BTC_WORKER=1`) in CI?** This adds coverage and time. The user decides.
   - **RESOLVED:** not enabled in Phase 1 CI; the calibration job already runs the real Python worker through the unmodified `evaluateStageA`. Source: plan 01-06 context block, recorded in `docs/CI.md` (Claude's discretion on CI layout per `01-CONTEXT.md`).
5. **Delete `uptill.txt`?** It is tracked and stale (mentions 1.4.2). Ask before deleting.
   - **RESOLVED:** delete it in this phase; it stays recoverable from git history. Source: `01-CONTEXT.md` "Operator decisions after research" (`uptill.txt`); plan 01-06.
6. **Branch protection:** needs repository admin action by the user.
   - **RESOLVED:** Claude sets up branch protection on `main` with the gh CLI, requiring the CI checks; admin direct pushes stay allowed. Source: `01-CONTEXT.md` "Operator decisions after research" (Merge blocking); plan 01-13.

## Environment Availability

| Dependency | Required By | Available locally | Version | Fallback |
|------------|------------|-------------------|---------|----------|
| Bun | all TS suites | not on PATH; `../.tools/bun-1.4.4/bun-windows-x64/bun.exe` exists | 1.4.4 | Use the explicit path locally; CI uses setup-bun |
| Python 3.12 | STAB-05 | no (system 3.11.9; test env 3.11.9) | — | `uv` downloads 3.12 (probe got 3.12.16; needed `UV_PYTHON_INSTALL_DIR` on this machine because the default install link step failed) |
| uv | STAB-05 | not installed (probe copy in `~/.cache/gsd-uv-probe`) | 0.13.15 | `pip install uv` or the standalone installer |
| Node/npm | workbench `npm ci` | yes | node 26.13.1, npm 11.20.0 | — |
| gitleaks | STAB-07 | probe copy in `~/.cache/gitleaks-8.30.1` | 8.30.1 | — |
| Microsoft Edge | Playwright | Windows machine (assumed) | — | `install msedge` |
| Docker | Dockerfile check | no | — | Verify the Dockerfile change in CI or by inspection only |

**Missing, no fallback:** none. **Missing with fallback:** Bun on PATH, Python 3.12, uv, Docker.

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | `bun:test` (Bun 1.4.4), Python `unittest` (3.12), Playwright 1.64.0 |
| Config | none for bun; `playwright.config.ts`; new `research/pyproject.toml` |
| Quick run | `bun test ./tests/<file>.test.ts`; `uv run --project research python -B -m unittest discover -s research -p "test_<name>.py"` |
| Full suite | the four CI commands above |

### Phase Requirements → Test Map
| Req ID | Behavior | Type | Automated Command | File Exists? |
|--------|----------|------|-------------------|-------------|
| STAB-01 | Four suites run on push and a failure fails the job | CI | workflow run; deliberately failing PR check (manual once) | ❌ workflow edit |
| STAB-02 | Windows leg runs all four suites | CI | `matrix.os = windows-latest` job green | ❌ |
| STAB-03 | Alias tests pass on short-name TEMP | unit | `... -p "test_collect_lighter_free_depth.py"`, `... -p "test_combine_lighter_depth_archives.py"` | ✅ (edit) |
| STAB-03 | Every plan pin is current or ledgered | unit | `... -p "test_protocol_pins.py"` | ❌ Wave 0 |
| STAB-04 | Bun 1.4.4 everywhere | static | `git grep -n -E "oven/bun:1\.4\.[0-35-9]\|tested with 1\.4\.[0-35-9]" -- Dockerfile README.md` returns nothing (a small test or CI grep step) | ❌ |
| STAB-05 | Lock is current and installs | CI | `uv lock --check --project research`; `uv sync --project research --locked` on both OSes | ❌ |
| STAB-05 | Imports at pinned versions | smoke | `uv run --project research python -I -c "import arch,duckdb,pandas,statsmodels,nautilus_trader; assert pandas.__version__.startswith('2.')"` | ❌ |
| STAB-06 | Null false-pass ≤ 5% on 200 families, real gate | CI job | `bun scripts/stage-a-null-calibration.ts --plan research/stage_a_null_calibration_plan.json` exits non-zero if > 10/200 | ❌ Wave 0 |
| STAB-06 | Fix never loosens | property | `bun test ./tests/btc-stage-a-calibration.test.ts` (asserts new_pass ⇒ old_pass) | ❌ |
| STAB-07 | Planted key fails scan; repo is clean | CI | planted-key self-test step (expect exit 1), then `gitleaks git --exit-code 1` | ❌ |
| STAB-08 | Tokenless POST to arm/halt/flatten/limits → 401; valid token → old behavior; ingest unaffected | integration | `bun test ./tests/http.test.ts ./tests/operator-session.test.ts` | partial (`http.test.ts` exists) |
| STAB-08 | UI works with token from fragment | e2e | `bun run test:e2e` | ✅ (edit) |
| STAB-08 | Launcher passes and reopens with token | integration (Windows) | `bun test ./tests/dashboard-launcher.test.ts` | ✅ (edit) |

### Sampling Rate
- **Per task commit:** the quick command for touched files.
- **Per wave merge:** `bun run check`, workbench `bun test ./test`, Python discover.
- **Phase gate:** full CI green on both OSes, plus the calibration and secret-scan jobs, before `/gsd:verify-work`.

### Wave 0 Gaps
- [ ] `research/pyproject.toml`, `research/uv.lock`, `research/.python-version`
- [ ] `research/test_protocol_pins.py` + `research/protocol_pin_ledger.json` + `docs/PROTOCOL_PINS.md`
- [ ] `research/stage_a_null_calibration_plan.json` (pinned before any run) + `scripts/stage-a-null-calibration.ts` + runtime measurement
- [ ] `tests/operator-session.test.ts`
- [ ] `.gitleaks.toml`, `.gitleaksignore`

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | Per-process 256-bit random operator token; digest compared with `timingSafeEqual` |
| V3 Session Management | yes | Token lifetime = server process; `sessionStorage`, not cookies; fragment stripped after read |
| V4 Access Control | yes | Default-deny at the single POST branch; ingest keeps its own token |
| V5 Input Validation | yes (existing) | Origin + JSON content-type checks remain; bounded bodies |
| V6 Cryptography | yes | `node:crypto` `randomBytes`; .NET `RandomNumberGenerator` in the launcher |
| V7 Logging | yes | Token never in logs, audit rows or responses |
| V14 Configuration | yes | Secret scan in CI; actions with read-only `contents` permission |

### Known Threat Patterns
| Pattern | STRIDE | Mitigation |
|---------|--------|-----------|
| Cross-site POST (CSRF) to localhost | Spoofing / Tampering | Existing Origin check + custom header (preflight) + token |
| Local tokenless script calls `/api/halt` or `/api/risk/save` | Elevation | Token required |
| Token leakage via logs or `/api/state` | Information disclosure | Never persisted or printed when launcher-supplied; regression test |
| Cookie sharing across `127.0.0.1` ports | Information disclosure | Do not use cookies for the token |
| Committed API key in evidence | Information disclosure | gitleaks on history each push |
| Supply chain in CI (unpinned tools) | Tampering | Pinned versions, checksum-verified gitleaks, hashed uv lock |

## Sources

### Primary (HIGH confidence)
- Repository source read and executed this session: `src/server.ts`, `src/btc-stage-a.ts`, `src/btc-trial-decision.ts`, `research/btc_trial_statistics.py`, `research/item43_*.py` and plans, `.gitattributes`, `scripts/lighter-acceptance-evidence.ts`, `scripts/dashboard-control.ps1`, `playwright.config.ts`, `e2e/*.pw.ts`, `docs/BTC_TRIAL_STATISTICS.md`.
- Local runs: Python suite (two interpreters), uv lock/sync probe, gitleaks history scan, bootstrap SD checks, worker timing.
- PyPI JSON API (versions, wheels, `requires_dist`); GitHub releases API (uv, setup-uv, setup-bun, setup-python, checkout, gitleaks, gitleaks-action); Docker Hub tag API (`oven/bun:1.4.4`).
- https://docs.astral.sh/uv/concepts/projects/sync/, https://docs.astral.sh/uv/concepts/projects/layout/, https://docs.astral.sh/uv/concepts/projects/config/
- https://github.com/gitleaks/gitleaks (README), https://github.com/gitleaks/gitleaks-action (README)
- https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md

### Secondary (MEDIUM confidence)
- [actions/runner#424](https://github.com/actions/runner/issues/424), [microsoft/apm#886](https://github.com/microsoft/apm/issues/886), [pingdotgg/t3code#9570](https://github.com/pingdotgg/t3code/pull/9570), [microsoft/vscode 30cd6ad](https://github.com/microsoft/vscode/commit/30cd6adcce6436d4ef63f57c79d3ff5aad541cde): Windows runner `RUNNER~1` TEMP.
- [Microsoft Edge Playwright docs](https://github.com/MicrosoftDocs/edge-developer/blob/main/microsoft-edge/playwright/index.md), [microsoft/playwright#11061](https://github.com/microsoft/playwright/issues/11061), [#32152](https://github.com/microsoft/playwright/issues/32152): msedge install behavior.

### Tertiary (LOW confidence)
- Exploratory bootstrap SD simulation (this session, not pre-registered, not a receipt).

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH. Versions from registries; lock and test run executed.
- CI and Windows behavior: HIGH for commands and the alias cause; MEDIUM for first-run Windows surprises.
- Calibration: MEDIUM. The origin of the 14.5–17.5% figure and the gate mechanics are verified from source; the mechanism is supported by an exploratory check; the real-gate rate under dependence is unmeasured.
- Operator token: HIGH for route coverage; MEDIUM for launcher fragment handling (A3).
- Secret scan: HIGH. The scan ran on full history.

**Research date:** 2026-12-12
**Valid until:** 2027-01-11 (uv and Actions move fast; re-check versions at planning time)
