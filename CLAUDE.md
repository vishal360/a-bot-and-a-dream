<!-- GSD:project-start source:PROJECT.md -->
## Project

**ALGORY**

ALGORY is an automatic trading terminal that trades Lighter perpetuals. Lighter is a decentralized exchange with zero fees on Standard regular orders. A team of specialized agents with separate jobs finds edges in any form: indicators, pair trading, statistical arbitrage, funding-rate arbitrage, grid and DCA, order-book and liquidity-heatmap signals. One agent plans a trade. Reviewer agents argue whether it holds up. A portfolio manager sizes it, a risk manager can veto it, and an executor places it under tight risk limits with kill switches. Each strategy is checked against historical data, then in Paper, before any money is at risk. The terminal is for its operator: a single trader who wants a disciplined, auditable money-making system, not a black box.

**Core Value:** No trade, real or simulated, happens unless a strategy has survived honest, attempt-counted evidence and every trade passes an independent veto and deterministic risk limits. If everything else fails, ALGORY must never fool its operator into risking money on noise.

### Constraints

- **Safety**: Risk manager, executor, kill switches and registry stay deterministic code; LLMs only propose and critique — an LLM must never override a loss limit
- **Evidence**: Every strategy attempt is registered and counted; holdouts are one-use and sealed; no stitching of discontinuous data, backdating or inferred exits
- **Budget**: Runtime LLM limited to Gemini via ~$10/month Pro credits, under a hard spend cap; free-tier keys never receive real strategy content
- **Capital**: Canary is $100 with a $30 hard loss latch; nothing larger without new evidence and operator approval
- **Authority**: Releases, resumes and live arming require the operator's Ed25519 signature; Claude never holds that key
- **Tech stack**: Bun + TypeScript + React/Vite, Python workers, SQLite; reuse existing modules rather than rewrite
- **Venue**: Lighter perpetuals, Standard regular orders (zero fees on regular orders); testnet is chain 300
- **Observer pins**: 18 acceptance-pinned feed files change only in deliberate feed releases with a fresh acceptance run
<!-- GSD:project-end -->

<!-- GSD:stack-start source:codebase/STACK.md -->
## Technology Stack

## Languages
- TypeScript (`typescript ^5.9.0`, target ES2022, strict) - server, paper engine, research orchestration, CLI scripts, React UI. Sources in `src/`, `scripts/*.ts`, `tests/`, `e2e/`, `research/workbench/src/`.
- TSX (React 19, `jsx: react-jsx`) - browser UI in `src/web/*.tsx` (e.g. `src/web/AgentsConsole.tsx`, `src/web/OperationsConsole.tsx`, `src/web/ResearchLab.tsx`, `src/web/BtcEvidenceReplay.tsx`).
- Python 3 - research and statistics workers in `research/*.py` (about 100 scripts: `btc_trial_statistics.py`, `btc_execution_cost_envelope.py`, `collect_lighter_free_depth.py`, `item43_*.py`, `verify_*.py`), plus Azure VM helpers in `scripts/azure/*.py` (stdlib only: `acceptance_dashboard.py`, `watchdog_ssh.py`, `btc_archive_monitor.py`). Tests use `unittest`.
- PowerShell - Windows operations in `scripts/*.ps1` (`start-terminal.ps1`, `stop-terminal.ps1`, `publish.ps1`, `run-24h*.ps1`, `mirror-archive-to-drive.ps1`, `register-acceptance-task.ps1`, `set-telegram.ps1`); launchers `Dashboard.cmd`, `START-CLOUD-ACCEPTANCE.cmd`.
## Runtime
- Bun 1.4.4 everywhere it is pinned: CI `.github/workflows/ci.yml` (`bun-version: '1.4.4'`), `Dockerfile` (`oven/bun:1.4.4`) and README ("tested with 1.4.4"). Server is run directly by Bun (`bun run src/server.ts`), no Node build step for the backend.
- Node APIs via `node:` imports (`node:crypto`, `node:fs`) under Bun. Bun built-ins: `Bun.serve`, `Bun.spawn`, `Bun.which`, `bun:sqlite` (`new Database(...)` in `src/store.ts`).
- Python interpreter for research: venv at `research/.venv` (git-ignored); `ALGORY_RESEARCH_PYTHON` overrides, otherwise `Bun.which('python')` (`src/btc-statistics-worker.ts`).
- Browser target for e2e: Microsoft Edge (`channel: 'msedge'`).
- Bun (root): lockfile `bun.lock` present; install with `bun install --frozen-lockfile`.
- npm (sub-project `research/workbench/`): `package-lock.json` present; CI runs `npm ci` there. It is also run with Bun (`bun run src/cli.ts`).
- uv: `research/pyproject.toml` + `research/uv.lock` (authoritative; `uv sync --project research --locked --group reporting`). `research/requirements.txt` and `research/requirements-reporting.txt` stay byte-identical because their bytes are hashed into engine identities.
## Frameworks
- React `^19.0.0` / react-dom `^19.0.0` - only runtime dependencies of the root `package.json`.
- Bun HTTP server (`Bun.serve` in `src/server.ts`) - JSON API plus static serving of `dist/`; no web framework.
- `lightweight-charts` (vendored, `src/web/vendor/lightweight-charts.mjs` with `fancy-canvas`; licenses emitted by `vite.config.ts` into `assets/btc-replay-licenses.txt`) - candlestick replay chart, lazy-imported in `src/web/BtcEvidenceReplay.tsx`.
- Agent workbench (`research/workbench/`, package `algory-agent-workbench`): `@langchain/core 1.5.1`, `@langchain/langgraph 1.7.5`, `@langchain/langgraph-checkpoint-sqlite 1.1.1` (exact pins, `trustedDependencies: []`). Isolated from root: `src/agent-workbench-actions.ts` never imports LangGraph and forces `LANGSMITH_TRACING=false`.
- `bun test` (`bun test ./tests`, about 100+ `tests/*.test.ts`, fixtures in `tests/fixtures/`); workbench has its own `bun test ./test`.
- `@playwright/test ^1.64.0` - e2e in `e2e/*.pw.ts`, config `playwright.config.ts` (projects `desktop-edge` 1440x900, `mobile-edge` 390x844, 1 worker, HTML report).
- Python `unittest` for `research/` and `scripts/azure/test_*.py`.
- Vite `^7.0.0` - frontend build only (`vite build` to `dist/`); `bun run dev` is NOT HMR, it serves the last build. Config `vite.config.ts` (no React plugin; JSX compiled via tsconfig `react-jsx`).
- `tsc --noEmit` for typechecking (`tsconfig.json`: ESNext modules, Bundler resolution, `types: ["bun"]`, includes `src tests scripts/*.ts e2e playwright.config.ts vite.config.ts`).
- Aggregate: `bun run check` = `typecheck` + `test` + `build`.
## Key Dependencies
- `react`, `react-dom` `^19.0.0` - UI.
- `@types/bun ^1.3.0` - Bun typings.
- `vite ^7.0.0`, `typescript ^5.9.0`, `@playwright/test ^1.64.0` - dev tooling.
- Python 3.12 with `arch`, NumPy, SciPy, DuckDB, pandas, statsmodels and `nautilus_trader` locked by uv.
- The optional reporting group includes `quantstats==0.0.86`.
- SQLite via `bun:sqlite`: `data/terminal.sqlite` (`src/store.ts`), `data/paper-release-records.sqlite`, plus per-job/evidence SQLite files; LangGraph SQLite checkpointer in `research/workbench/src/checkpointer.ts`.
- External CLI `rclone` for archive mirroring (`src/rclone-verification.ts`).
- `git` (Git Credential Manager) used by `scripts/publish.ts`.
## Configuration
- No `.env` file is required or detected; settings come from process environment and local files. Secrets are encrypted at rest with a local key file (`data/vault.key`, `src/vault.ts`); never read or commit it.
- Server: `PORT` (default 3000), bound to `127.0.0.1` only (`src/server.ts`).
- Variables read in code: `PORT`, `GEMINI_API_KEY`, `ALGORY_AGENT_SPEND_POLICY`, `ALGORY_BTC_ROLE_GEMINI_API_KEY`, `ALGORY_REVIEWER_GEMINI_KEY`, `ALGORY_FLEET_ANALYST_GEMINI_KEY`, `ALGORY_LIGHTER_FUNDING_READ_TOKEN`, `ALGORY_RESEARCH_PYTHON`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `NODE_ENV`, `READY_FILE`, `WORKBENCH_NETWORK_MARKER`. Many `ALGORY_*_FIXTURE_PARENT`, `ALGORY_*_GATE`, `ALGORY_*_RACE_*` variables exist only as test hooks.
- LangSmith/LangGraph remote variables (`LANGSMITH_API_KEY`, `LANGGRAPH_REMOTE_GRAPH_*`, `UPSTASH_REDIS_REST_*`, `MY_TRACER_ENABLED`) appear only as denylisted names that are stripped from child process environments in workbench code and tests.
- Calibration/fee data files: `research/calibration.json`, `research/funding-semantics.json`, `research/lighter-btc-standard-fee.json`.
- `package.json`, `bun.lock`, `tsconfig.json`, `vite.config.ts`, `playwright.config.ts`, `Dockerfile`, `.dockerignore`, `.gitattributes`, `.gitignore` (ignores `data/*` except curated `data/verified-evidence/` and `data/resumption/` files).
## Platform Requirements
- Windows 11 primary (PowerShell scripts, Edge for Playwright, Task Scheduler registration); Bun 1.4.x; Python venv in `research/.venv` for research lanes; optional `rclone`, `ssh`, `git`.
- Run: `bun install --frozen-lockfile`, `bun run check`, `bun start`; open `http://127.0.0.1:3000`.
- No hosted production. The terminal is a local, loopback-only paper control plane with operator sessions (`Dockerfile` comment: do not publish to a network). Optional Azure Linux VM runs the BTC archive observer and watchdog (`scripts/azure/`).
- GitHub Actions runs `.github/workflows/ci.yml` on `ubuntu-latest` and `windows-latest` with Bun 1.4.4, locked uv, root and workbench tests, Python suites and Edge. Gitleaks runs separately.
## Out of Scope Data
- `data/` holds large mostly git-ignored evidence (receipts, Parquet, SQLite, archived `reproduction-checkout` copies). Not mapped here. Root-level `scratch-*`, `.tmp`, `recovery-audit`, `test-results`, `playwright-report`, `dist` are working or generated directories.
<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->
## Conventions

## Naming Patterns
- TypeScript source in `src/` and `scripts/` uses kebab-case, with a domain prefix: `src/feed-health.ts`, `src/btc-stage-a.ts`, `src/agent-workbench-actions.ts`, `src/alert-outbox.ts`.
- Tests mirror the module: `src/feed-health.ts` -> `tests/feed-health.test.ts`. Test helpers live in `tests/fixtures/*.ts` (kebab-case, named after the area, e.g. `tests/fixtures/btc-stage-a.ts`).
- Playwright specs use the `.pw.ts` suffix (not `.spec.ts`): `e2e/paper.pw.ts`.
- Python scripts in `research/` use snake_case with a verb or domain prefix (`audit_lighter_*`, `verify_*`, `btc_*`, `item43_*`, `collect_*`, `compare_*`). Python tests are `research/test_<module>.py`.
- The standalone workbench (`research/workbench/`) has its own `src/`, `test/` and `test/helpers/` (singular `test`, not `tests`).
- camelCase in TypeScript (`freezeStageA`, `stageAConfidenceBps`, `executeJobCommand`). snake_case in Python (`plan_cases`, `load_native`).
- Factory/helper names in tests are short nouns or verbs: `status(...)`, `scratch()`, `priorStageA(...)`, `submit(...)`.
- camelCase locals; UPPER_SNAKE for module constants (`BASE_WALL`, `DAY`, `HOUR`, `CHILD_JOB`, `WORKBENCH`, Python `FILE_BYTES`, `NEAR_NS`).
- Units go in the name: `healthyResumeMs`, `staleMs`, `NEAR_NS`, `FLOW_LOOKBACK_US`, `minimumHealthyFraction`, `costBps`.
- PascalCase `type` aliases are preferred over `interface` (`FeedPolicy`, `FeedEpisode`, `TrialAdmission`). Classes are PascalCase (`FeedHealthGuard`, `ResearchTrials`, `Workspace`, `JobStore`).
- Unions of string literals for states: `'healthy' | 'degraded' | 'unhealthy'`.
- Python test classes: `<Subject>Tests(unittest.TestCase)` (`ExitTradeActivityTests`).
## Code Style
- No Prettier, ESLint, Biome or `.editorconfig` is configured. Match the surrounding file.
- 2-space indent in TS, 4-space in Python. Single quotes in TS, double quotes for Python docstrings and some constants.
- Semicolons always in TS. Dense style: multiple short statements per line and object literals packed on one line are normal (see `tests/feed-health.test.ts`, `research/workbench/test/helpers/fixtures.ts`). Lines frequently run 120-200 chars.
- Underscore numeric separators for large literals: `86_400_000`, `3_600_000`.
- None. Type checking is the only static gate: `bun run typecheck` (`tsc --noEmit`) with `strict: true`, `moduleResolution: Bundler`, `types: ["bun"]` in `tsconfig.json`. It includes `src`, `tests`, `scripts/*.ts`, `e2e`, `playwright.config.ts`, `vite.config.ts` (not `research/workbench`, which has its own `research/workbench/tsconfig.json`).
- `any` is accepted in tests (`overrides: any = {}`, `as any`) and in thin helpers; avoid it in `src/`.
## Import Organization
- Use the `node:` prefix for built-ins. Use `import type` / inline `type` for type-only imports (`import type { Store } from './store'`, `type JobState`).
- Relative imports have no file extension (`'../src/feed-health'`).
- Python: stdlib first (alphabetical, `from x import` and `import x` intermixed), then sibling research modules imported flat by module name (`from verify_btc_funding_coverage import pinned_json, require`). Optional deps use `try: import duckdb / except ImportError: duckdb = None`.
- None. ESM only (`"type": "module"`).
## Error Handling
- Fail closed. Guards return a verdict with a reason rather than throwing (`FeedHealthGuard.verdict()` returns `{ allowed, state, reason }`); unknown or missing input counts as unhealthy (`src/feed-health.ts`).
- Validate at boundaries and throw `Error` with a specific message; Python uses a shared `require(condition, message)` that raises `ValueError` (`research/verify_btc_funding_coverage.py`). Tests assert the message with `assertRaisesRegex`.
- Inputs that feed evidence are pinned by hash and size (`pinned_json(path, pin, max_bytes)`); reject on mismatch.
- Commands accepted from outside are typed, bounded, and unknown/oversized fields are refused (`research/workbench/src/jobs.ts`, `parseJobCommand`).
- Latching failures: an integrity failure stays set until restart (`integrityFailed`).
- Child-process protocols print `RESULT <json>`, `REPORT <json>` or `REFUSED <reason>` lines on stdout; callers parse by prefix.
## Logging
- Do not add console logging to `src/` modules. Record durable facts via the store or return them in status objects.
- `cv_debug.log` at the repo root is a stray artifact, not a logging convention.
## Comments
- Comment the invariant or intent, not the mechanics. TSDoc `/** ... */` on exported types, fields and classes explains policy (`/** Fail-closed feed verdict for automated exposure. ... */`).
- Test files open with an isolation note when relevant (`// Isolation: temporary workspaces only; ...` in `research/workbench/test/jobs.test.ts`).
- Python modules start with a one-line docstring describing purpose; functions are mostly uncommented.
- Used on types and helpers where behavior is non-obvious; no `@param`/`@returns` tags.
## Function Design
## Module Design
## Project Skills
<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->
## Architecture

## System Overview
```text
```
## Component Responsibilities
| Component | Responsibility | File |
|-----------|----------------|------|
| Server / composition root | Constructs every service, mounts all `/api/*` routes, timers, static serving | `src/server.ts` |
| Store | `bun:sqlite` `data/terminal.sqlite`: `state` key/value, `audit`, `runs`, `strategies`; halt latch; `snapshot()` | `src/store.ts` |
| Paper engine | Class `Paper`, account `paper-mainnet`: simulated perpetual IOC orders against real public Lighter mainnet books; never submits venue transactions | `src/paper.ts` |
| Paper order durability | Intent dedupe, budget/quantity reservations, `paper_orders`, `paper_reservations` | `src/paper-orders.ts`, `src/paper-ioc-budget.ts` |
| Paper accounting | Integer-unit ledger replay, funding events, cross-margin thresholds, fee matching | `src/paper-ledger.ts`, `src/paper-funding.ts`, `src/paper-margin.ts`, `src/paper-math.ts`, `src/paper-fee-matching.ts`, `src/paper-liquidity.ts` |
| Paper opening authorization | Token captured before an order and re-checked at settlement (scope enable, session token, halt, `EMERGENCY_HALT` audit rows) | `src/paper-automation-authorization.ts` |
| Paper risk days | Immutable baseline provenance; conflicting evidence latches exposure off | `src/paper-risk-days.ts` |
| BTC paper policy | Standard-fee, inventory, collar, book-digest asserts for BTC paper execution | `src/paper-btc-execution.ts` |
| Paper release governance | Release manifest, ed25519 operator approval against pinned keys, rollback, records DB | `src/paper-release-manifest.ts`, `src/paper-release-approval.ts`, `src/paper-release-operator-keys.ts`, `src/paper-release-records.ts`, `src/paper-release-rollback.ts` |
| Execution coordinator | Standalone fixture/testnet OMS: durable orders, leases, nonces, caps, halts; no Paper, signer, HTTP | `src/execution-coordinator.ts`, `src/execution-account-halt.ts` |
| Testnet bridge + adapter | `VenueSigningAdapter` for Lighter testnet chain 300; signer WASM injected by owner, never loaded by repo | `src/testnet-execution-bridge.ts`, `src/lighter-testnet-adapter.ts` |
| Execution risk | Reconciled equity/daily-loss checks and reservations (`risk_reservations`, `risk_terminal`) | `src/execution-risk.ts` |
| Lighter feed | WebSocket books/stats/trades, bounded capture evidence, replay | `src/lighter-stream.ts`, `src/lighter-book.ts`, `src/lighter-trades.ts`, `src/lighter-evidence.ts` |
| Data engine | Exports captures to `data/archive` before the ring evicts them | `src/data-engine.ts`, `src/archive-audit.ts` |
| Fleet | `FleetManager` ticks (1 s) paper bots from strategy registry; equity brake, feed-health guard, promotion gate, journal | `src/fleet.ts`, `src/fleet-btc-deployment.ts`, `src/fleet-evidence-brief.ts`, `src/promotion.ts`, `src/feed-health.ts` |
| Agent runtime | Gemini persona proposals, 2-of-3 ensemble, shadow-only grading; spend ledger | `src/agent-runtime.ts`, `src/agent-ensemble.ts`, `src/agent-contract.ts`, `src/agent-usage.ts`, `src/agent-promotion.ts` |
| Decision journal | Journal and history of bot/agent decisions (`decision_journal`) | `src/journal.ts` |
| Research jobs / lab | Queue + Bun Worker; `ResearchLabTrials.sync()` registers lab jobs in trials | `src/research-jobs.ts`, `src/research-worker.ts`, `src/research-lab.ts`, `src/research-lab-trials.ts` |
| Trials registry | Hash-checked trial groups, candidates, inputs, holdouts; schema v1/v2, `migrateToV2` | `src/research-trials.ts`, `src/research-trial-lanes.ts`, `src/research-holdouts.ts` |
| Stage A evaluator | Pure BTC evaluation of a frozen rule family on a hashed tape; statistics via Python subprocess | `src/btc-stage-a.ts`, `src/btc-stage-a-candidates.ts`, `src/btc-statistics-worker.ts`, `src/btc-trial-decision.ts` |
| Shadow veto | Descriptive paired-PnL comparison of a frozen BTC shadow experiment; offline fixtures, no orders | `src/btc-shadow-veto.ts`, `src/btc-shadow-counterfactual-fixture.ts`, `src/btc-shadow-veto-consumption-fixture.ts` |
| Backups | Hourly-style snapshots of terminal DB with sha256 manifest, restore check, optional independent-copy verifier | `src/backup.ts`, `src/backup-verification.ts`, `src/rclone-verification.ts` |
| Ops | Vault, health watchdog, Telegram alerts + outbox, ingestion token, allocation | `src/vault.ts`, `src/operations.ts`, `src/health.ts`, `src/alerts.ts`, `src/alert-outbox.ts` |
| Workbench (server side) | Typed fixture actions with fixed subprocess, read-only views, BTC development evidence readers | `src/agent-workbench-actions.ts`, `src/agent-workbench-view.ts`, `src/workbench-btc-evidence.ts`, `src/workbench-btc-review.ts`, `src/workbench-btc-brief.ts` |
| Workbench (standalone package) | LangGraph Researcher -> Backtest Worker -> Reviewer, durable jobs, transfer CLI | `research/workbench/src/` |
| Python workers | Statistics, calibration, SPA verification, audits | `research/*.py` (141 files, e.g. `research/spa_verify.py`, `research/btc_trial_statistics.py`) |
## Pattern Overview
- Constructor injection of `Store`, `fetch`, feed and clocks (`new Paper(store, fetch, feed)`), so tests substitute them.
- Pure modules (`src/btc-*.ts`, `src/paper-math.ts`) are schema-versioned and sha256-pinned; schemas look like `algory-btc-stage-a-tape-v1`, `algory-research-trials-v2`.
- Money is integer: BigInt atoms/micros (`src/btc-stage-a.ts`, `src/paper-ledger.ts`).
- Durable before effect: reservations and halt latches are written before side effects.
- Restart never resumes runners: `src/server.ts` sets every bot to `paused` or `halted` at boot.
- Python is called only as a subprocess with hashed request bytes; the response must echo `inputSha256` (`src/btc-statistics-worker.ts`).
## Layers
- Location: `src/web/`; entry `src/web/main.tsx` renders `App` with page groups Desk, Research, Operations; panels are default-exported components (`FleetConsole`, `AgentsConsole`, `CommandCenter`, `ResearchLab`, `OperationsConsole`).
- Depends on: `/api/*` only. Backend stays authoritative.
- Location: `src/server.ts`. Checks Host header, checks `Origin` and JSON content type for dashboard POSTs, verifies operator sessions for protected actions, uses a separate bearer token for `/api/ingest/*`, 12 MiB body cap, CSP headers, path-contained static serving from `dist/`.
## Persistence and SQLite Stores
| Store | Owner | Tables / content |
|-------|-------|------------------|
| `data/terminal.sqlite` | `src/store.ts` plus services sharing `store.db` | `state`, `audit`, `runs`, `strategies`; `fills`, `connections`, `ledger_archives` (`src/operations.ts`); `decision_journal`, `decision_history` (`src/journal.ts`); `paper_orders`, `paper_reservations`, `paper_observations`, `paper_funding`, `paper_liquidity`, `paper_liquidity_releases`, `paper_risk_days`, `paper_risk_reconciliations`; `lighter_captures`, `lighter_capture_frames`, `lighter_public_trades`, `lighter_feed_journal`; `feed_health_summary`; `research_jobs`, `research_attempts`, `research_evidence`, `research_result_seals`; `agent_model_attempts`; `alert_outbox`, `alert_outbox_cursor`; `risk_reservations`, `risk_terminal` |
| Research trials DB | `ResearchTrials`, path from `trialsPath()` (env `ALGORY_RESEARCH_TRIALS_DB`) | `trials_meta`, `trial_groups`, `trial_candidates`, `trial_inputs`, `holdout_registrations`, `holdout_uses` |
| `data/paper-release-records.sqlite` | `src/paper-release-records.ts` | release records, read by `/api/fleet/release-record` |
| Execution OMS DB (path given by caller) | `ExecutionCoordinator` | `oms_orders`, `oms_leases`, `oms_nonces`, `oms_fills`, `oms_snapshots`, `oms_account_caps`, `oms_drawdown_peaks`, `oms_daily_loss`, `oms_account_halt_events`. WAL, `synchronous=FULL` |
| Workbench workspace `data/lab/<name>/` | `research/workbench/src/workspace.ts` | `workbench.sqlite`, `checkpoints.sqlite`, `trials.sqlite`, `jobs.sqlite`, sentinel `workbench.json` |
| Files | various | `data/archive` (DataEngine), `data/btc-workbench-evidence`, `data/btc-workbench-role-dispatch`, `data/vault.key`, DB backups with `.manifest.json` |
## Authority Boundaries
- **Paper (active, simulated):** `Paper` trades account `paper-mainnet` against real mainnet public data. Entry paths: manual `/api/paper/mainnet-order`, `paper.botOrder` (Fleet), `paper.agentOrder`. All pass `capturePaperOpeningAuthorization`/`assertPaperOpeningCurrent`. `/api/health` reports `liveTrading: false, brokerConnected: false`. Legacy synthetic `/api/paper/order`, `/api/paper/flatten` and bot `start` are rejected.
- **Agents:** shadow only; proposals are graded against marks, never executed (`src/agent-runtime.ts`). Fleet automation needs an explicit `enable` (`src/paper-automation-authorization.ts`).
- **Testnet (inert in the server):** `ExecutionCoordinator` accepts only `environment` `fixture` or `testnet`; testnet requires `chainId` `'300'`; anything else throws `MAINNET/unsupported environment denied`. `src/server.ts` never imports the coordinator, bridge, or adapter. The adapter needs an injected signer, `sessionOptIn: true`, and refuses testnet market 1; a submission can be `accepted`, `rejected` or `unknown`, and `unknown` blocks further action until reconciled.
- **Mainnet lock:** no mainnet signing or order path exists in the repo. Mainnet use is limited to public read feeds (`lighterHosts.mainnet` in `src/lighter.ts`). Release approval for paper is an ed25519 operator signature verified against externally pinned keys (`src/paper-release-approval.ts`).
- **Workbench:** synthetic fixture only; grants no trading, risk or release authority (`research/workbench/package.json`, `research/workbench/src/jobs.ts`).
## Data Flow
### Paper order path
### Fleet tick
### Research trial (Stage A example)
### Research Lab job
### Workbench job
## Key Abstractions
## Entry Points
- `src/server.ts` (`bun run dev|start`, `Dashboard.cmd`).
- `src/web/main.tsx` via `index.html`.
- `src/research-worker.ts` (Worker).
- `scripts/btc-stage-a.ts`, `scripts/record-btc-archive.ts` (isolated public BTC recording and disk-only replay check), `scripts/inspect-btc-*.ts`, `scripts/accept-lighter.ts`, `scripts/audit-archive.ts`, `scripts/workbench-btc-*.ts`, `scripts/*.ps1`.
- `research/workbench/src/cli.ts` (`catalog`, `doctor`, `init`, `run`, `resume`, `inspect`), `jobs-cli.ts`, `transfer-cli.ts`.
## Architectural Constraints
- **Threading:** one event loop; research jobs in a Bun Worker; Python statistics via `Bun.spawnSync` with 30 s timeout and 256 KiB output cap.
- **Global state:** module-level singletons in `src/server.ts`; timers: 2 s lab sync, 1 s `paper.refreshWatched`, 10 s market refresh.
- **Dependency direction exception:** `src/server.ts` imports `scripts/workbench-btc-role-dispatch` and `research/workbench/src/workspace`; `research/workbench/src/workflow.ts` imports `src/research-trials`.
- **Workbench deps:** `research/workbench` has its own `package.json` (LangGraph) and needs `npm ci`; the terminal reads its stores without loading LangGraph (`job-store.ts`).
- **Registry unavailable:** server continues but scored research is refused.
## Anti-Patterns
### Scoring without a registered trial
### Wiring the coordinator into the server
### Request-supplied paths
### Inline logic in `src/server.ts`
## Error Handling
## Cross-Cutting Concerns
<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->
## Project Skills

No project skills found. Add skills to any of: `.claude/skills/`, `.agents/skills/`, `.cursor/skills/`, `.github/skills/`, or `.codex/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->
## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->



<!-- GSD:profile-start -->
## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
