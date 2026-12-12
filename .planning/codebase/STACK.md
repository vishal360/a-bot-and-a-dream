# Technology Stack

**Analysis Date:** 2026-12-12

## Languages

**Primary:**
- TypeScript (`typescript ^5.9.0`, target ES2022, strict) - server, paper engine, research orchestration, CLI scripts, React UI. Sources in `src/`, `scripts/*.ts`, `tests/`, `e2e/`, `research/workbench/src/`.
- TSX (React 19, `jsx: react-jsx`) - browser UI in `src/web/*.tsx` (e.g. `src/web/AgentsConsole.tsx`, `src/web/OperationsConsole.tsx`, `src/web/ResearchLab.tsx`, `src/web/BtcEvidenceReplay.tsx`).

**Secondary:**
- Python 3 - research and statistics workers in `research/*.py` (about 100 scripts: `btc_trial_statistics.py`, `btc_execution_cost_envelope.py`, `collect_lighter_free_depth.py`, `item43_*.py`, `verify_*.py`), plus Azure VM helpers in `scripts/azure/*.py` (stdlib only: `acceptance_dashboard.py`, `watchdog_ssh.py`, `btc_archive_monitor.py`). Tests use `unittest`.
- PowerShell - Windows operations in `scripts/*.ps1` (`start-terminal.ps1`, `stop-terminal.ps1`, `publish.ps1`, `run-24h*.ps1`, `mirror-archive-to-drive.ps1`, `register-acceptance-task.ps1`, `set-telegram.ps1`); launchers `Dashboard.cmd`, `START-CLOUD-ACCEPTANCE.cmd`.

## Runtime

**Environment:**
- Bun 1.4.4 everywhere it is pinned: CI `.github/workflows/ci.yml` (`bun-version: '1.4.4'`), `Dockerfile` (`oven/bun:1.4.4`) and README ("tested with 1.4.4"). Server is run directly by Bun (`bun run src/server.ts`), no Node build step for the backend.
- Node APIs via `node:` imports (`node:crypto`, `node:fs`) under Bun. Bun built-ins: `Bun.serve`, `Bun.spawn`, `Bun.which`, `bun:sqlite` (`new Database(...)` in `src/store.ts`).
- Python interpreter for research: venv at `research/.venv` (git-ignored); `ALGORY_RESEARCH_PYTHON` overrides, otherwise `Bun.which('python')` (`src/btc-statistics-worker.ts`).
- Browser target for e2e: Microsoft Edge (`channel: 'msedge'`).

**Package Manager:**
- Bun (root): lockfile `bun.lock` present; install with `bun install --frozen-lockfile`.
- npm (sub-project `research/workbench/`): `package-lock.json` present; CI runs `npm ci` there. It is also run with Bun (`bun run src/cli.ts`).
- uv: `research/pyproject.toml` + `research/uv.lock` (authoritative; `uv sync --project research --locked --group reporting`). `research/requirements.txt` and `research/requirements-reporting.txt` stay byte-identical because their bytes are hashed into engine identities.

## Frameworks

**Core:**
- React `^19.0.0` / react-dom `^19.0.0` - only runtime dependencies of the root `package.json`.
- Bun HTTP server (`Bun.serve` in `src/server.ts`) - JSON API plus static serving of `dist/`; no web framework.
- `lightweight-charts` (vendored, `src/web/vendor/lightweight-charts.mjs` with `fancy-canvas`; licenses emitted by `vite.config.ts` into `assets/btc-replay-licenses.txt`) - candlestick replay chart, lazy-imported in `src/web/BtcEvidenceReplay.tsx`.
- Agent workbench (`research/workbench/`, package `algory-agent-workbench`): `@langchain/core 1.5.1`, `@langchain/langgraph 1.7.5`, `@langchain/langgraph-checkpoint-sqlite 1.1.1` (exact pins, `trustedDependencies: []`). Isolated from root: `src/agent-workbench-actions.ts` never imports LangGraph and forces `LANGSMITH_TRACING=false`.

**Testing:**
- `bun test` (`bun test ./tests`, about 100+ `tests/*.test.ts`, fixtures in `tests/fixtures/`); workbench has its own `bun test ./test`.
- `@playwright/test ^1.64.0` - e2e in `e2e/*.pw.ts`, config `playwright.config.ts` (projects `desktop-edge` 1440x900, `mobile-edge` 390x844, 1 worker, HTML report).
- Python `unittest` for `research/` and `scripts/azure/test_*.py`.

**Build/Dev:**
- Vite `^7.0.0` - frontend build only (`vite build` to `dist/`); `bun run dev` is NOT HMR, it serves the last build. Config `vite.config.ts` (no React plugin; JSX compiled via tsconfig `react-jsx`).
- `tsc --noEmit` for typechecking (`tsconfig.json`: ESNext modules, Bundler resolution, `types: ["bun"]`, includes `src tests scripts/*.ts e2e playwright.config.ts vite.config.ts`).
- Aggregate: `bun run check` = `typecheck` + `test` + `build`.

## Key Dependencies

**Critical (root `package.json`):**
- `react`, `react-dom` `^19.0.0` - UI.
- `@types/bun ^1.3.0` - Bun typings.
- `vite ^7.0.0`, `typescript ^5.9.0`, `@playwright/test ^1.64.0` - dev tooling.

**Python research (`research/requirements.txt`):**
- `arch>=7,<9` - volatility/statistics models.
- `numpy>=1.26`, `scipy>=1.11` - numerics.
- `quantstats==0.0.86` (`research/requirements-reporting.txt`, includes `-r requirements.txt`) - reporting.
- Imported but not pinned in the requirements files: `duckdb` (about 24 scripts, Parquet/depth analysis), `pandas`, `nautilus_trader` (IOC/execution mechanics scripts and `scripts/btc-nautilus-ioc-mechanics.ts`). Install and pin before relying on them.

**Infrastructure:**
- SQLite via `bun:sqlite`: `data/terminal.sqlite` (`src/store.ts`), `data/paper-release-records.sqlite`, plus per-job/evidence SQLite files; LangGraph SQLite checkpointer in `research/workbench/src/checkpointer.ts`.
- External CLI `rclone` for archive mirroring (`src/rclone-verification.ts`).
- `git` (Git Credential Manager) used by `scripts/publish.ts`.

## Configuration

**Environment:**
- No `.env` file is required or detected; settings come from process environment and local files. Secrets are encrypted at rest with a local key file (`data/vault.key`, `src/vault.ts`); never read or commit it.
- Server: `PORT` (default 3000), bound to `127.0.0.1` only (`src/server.ts`).
- Variables read in code: `PORT`, `GEMINI_API_KEY`, `ALGORY_AGENT_SPEND_POLICY`, `ALGORY_BTC_ROLE_GEMINI_API_KEY`, `ALGORY_REVIEWER_GEMINI_KEY`, `ALGORY_FLEET_ANALYST_GEMINI_KEY`, `ALGORY_LIGHTER_FUNDING_READ_TOKEN`, `ALGORY_RESEARCH_PYTHON`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `NODE_ENV`, `READY_FILE`, `WORKBENCH_NETWORK_MARKER`. Many `ALGORY_*_FIXTURE_PARENT`, `ALGORY_*_GATE`, `ALGORY_*_RACE_*` variables exist only as test hooks.
- LangSmith/LangGraph remote variables (`LANGSMITH_API_KEY`, `LANGGRAPH_REMOTE_GRAPH_*`, `UPSTASH_REDIS_REST_*`, `MY_TRACER_ENABLED`) appear only as denylisted names that are stripped from child process environments in workbench code and tests.
- Calibration/fee data files: `research/calibration.json`, `research/funding-semantics.json`, `research/lighter-btc-standard-fee.json`.

**Build:**
- `package.json`, `bun.lock`, `tsconfig.json`, `vite.config.ts`, `playwright.config.ts`, `Dockerfile`, `.dockerignore`, `.gitattributes`, `.gitignore` (ignores `data/*` except curated `data/verified-evidence/` and `data/resumption/` files).

## Platform Requirements

**Development:**
- Windows 11 primary (PowerShell scripts, Edge for Playwright, Task Scheduler registration); Bun 1.4.x; Python venv in `research/.venv` for research lanes; optional `rclone`, `ssh`, `git`.
- Run: `bun install --frozen-lockfile`, `bun run check`, `bun start`; open `http://127.0.0.1:3000`.

**Production:**
- No hosted production. The terminal is a local, unauthenticated, loopback-only, paper-only control plane (`Dockerfile` comment: do not publish to a network). Optional Azure Linux VM runs the BTC archive observer and watchdog (`scripts/azure/`).
- CI: GitHub Actions `.github/workflows/ci.yml` (`ubuntu-latest`, Bun 1.4.4, `bun install --frozen-lockfile`, `npm ci` in `research/workbench`, `bun run check`).

## Out of Scope Data

- `data/` holds large mostly git-ignored evidence (receipts, Parquet, SQLite, archived `reproduction-checkout` copies). Not mapped here. Root-level `scratch-*`, `.tmp`, `recovery-audit`, `test-results`, `playwright-report`, `dist` are working or generated directories.

---

*Stack analysis: 2026-12-12*
