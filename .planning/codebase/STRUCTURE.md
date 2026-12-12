# Codebase Structure

**Analysis Date:** 2026-12-12

`data/` holds git-ignored evidence and archived `reproduction-checkout` copies; they are not mapped here.

## Directory Layout

```
a-bot-and-a-dream/
├── src/                 # Bun/TypeScript server, engines, pure BTC modules (flat, ~150 files)
│   ├── strategies/      # registry.ts, builtin.ts, research.ts, types.ts
│   └── web/             # React panels (*.tsx), CSS, vendor/ (lightweight-charts)
├── scripts/             # 133 entries: 111 .ts CLIs, 17 .ps1, 2 .mjs, 1 .sh, 1 .yaml, azure/
│   └── azure/           # Python acceptance/watchdog tools + tests (test_*.py)
├── research/            # 141 Python workers/audits, JSON plans/configs, a few .ts/.ipynb
│   └── workbench/       # Standalone Agent Workbench package (own package.json, node_modules)
│       ├── src/         # 29 modules (jobs.ts, job-store.ts, workspace.ts, workflow.ts ...)
│       └── test/        # *.test.ts + helpers/
├── tests/               # 153 *.test.ts (bun test) + fixtures/
├── e2e/                 # Playwright: paper.pw.ts, research.pw.ts
├── docs/                # design docs, roadmap, handoffs
├── .github/workflows/   # ci.yml
├── .planning/codebase/  # codebase maps
├── data/                # git-ignored runtime/evidence; see note above
├── dist/                # Vite output served by server (generated)
├── index.html, vite.config.ts, playwright.config.ts, tsconfig.json
├── package.json, bun.lock
└── Dashboard.cmd        # Windows launcher
```

Ignorable local artifacts: `.tmp/`, `scratch-*`, `playwright-report/`, `cv_debug.log`.

## Directory Purposes

**`src/` (flat, prefix-grouped):**
- `paper*.ts`: Paper engine and accounting (`paper.ts`, `paper-orders.ts`, `paper-ledger.ts`, `paper-funding.ts`, `paper-margin.ts`, `paper-math.ts`, `paper-fee-matching.ts`, `paper-liquidity.ts`, `paper-risk-days.ts`, `paper-btc-execution.ts`, `paper-automation-authorization.ts`, `paper-updates.ts`, `paper-parity*.ts`).
- `paper-release-*.ts`: release manifest, approval, operator keys, records DB, rollback (plus `*-fixture.ts`).
- `execution-*.ts`, `testnet-execution-bridge.ts`, `lighter-testnet-adapter.ts`: standalone fixture/testnet OMS; not imported by `server.ts`.
- `lighter*.ts`: venue feed (`lighter-stream.ts`, `lighter-book.ts`, `lighter-trades.ts`, `lighter-evidence.ts`), candles, funding, fees, acceptance.
- `btc-*.ts`: pure BTC research/evidence logic (Stage A: `btc-stage-a.ts`, `btc-stage-a-candidates.ts`, `btc-stage-a-hypotheses.ts`; shadow veto: `btc-shadow-veto.ts` and two `*-fixture.ts`; statistics: `btc-statistics-*.ts`).
- `research-*.ts`: jobs, worker, lab, trials registry, lanes, holdouts.
- `fleet*.ts`, `agent-*.ts`, `workbench-btc-*.ts`: Fleet, agent runtime, Workbench server views.
- `backup.ts`, `backup-verification.ts`, `rclone-verification.ts`, `data-engine.ts`, `archive-audit.ts`, `health.ts`, `alerts.ts`, `alert-outbox.ts`, `vault.ts`, `operations.ts`: operations and durability.
- `store.ts`, `domain.ts`, `journal.ts`, `ledger.ts`, `path-safety.ts`: shared foundations.

**`src/web/`:**
- `main.tsx` is the only entry: builds `App`, page groups (Desk: Trading/Markets/Command center; Research: Research Lab/Bot fleet/AI agents/Strategy & trade journal; Operations: Portfolio & risk/Connections & API/System & audit).
- Panels: `PaperAccount.tsx`, `MarketBoard.tsx`, `CommandCenter.tsx`, `ResearchLab.tsx`, `FleetConsole.tsx`, `FleetBtcDeployment.tsx`, `AgentsConsole.tsx`, `AgentWorkbenchPanel.tsx`, `OperationsConsole.tsx`, `PortfolioAllocation.tsx`, `LighterConnection.tsx`, `StatsArchive.tsx`, `StrategyJournal.tsx`, `BtcEvidenceReplay.tsx`, `BtcTradeFlowAudit.tsx`.
- Per-area CSS: `style.css`, `terminal.css`, `algory.css`, `workspace.css`, `fleet.css`, `agents.css`, `operations.css`, `manual-controls.css`.

**`scripts/`:**
- Thin CLIs over `src/`. Families: `btc-*.ts` (evaluations, e.g. `btc-stage-a.ts`), `record-*.ts` (isolated public recording, e.g. `record-btc-archive.ts`), `inspect-*.ts` (read-only inspectors), `fetch-*`/`extract-*`/`download-history.ts` (data acquisition), `check-*`/`compare-*`/`corroborate-*`/`audit-archive.ts`/`accept-lighter.ts` (verification), `workbench-*.ts` (Workbench dispatch, review, handoff, benchmark), `*.ps1` (Windows ops such as `check-status.ps1`, `dashboard-control.ps1`).

**`research/`:**
- `*.py`: statistics, calibration, audits (`spa_verify.py`, `conformal_calibration.py`, `btc_trial_statistics.py`, `audit_*.py`).
- `*.json`: frozen plans and configs (`calibration.json`, `funding-semantics.json`, `item43_*_plan.json`, `lighter-btc-standard-fee.json`).
- `requirements.txt`; `qualia_lighter_starter.ipynb`.

**`research/workbench/src/`:**
- `cli.ts`, `jobs-cli.ts`, `transfer-cli.ts`: CLIs.
- `workspace.ts`: three-SQLite-file workspace with sentinel `workbench.json`.
- `job-store.ts`, `jobs.ts`: durable job events and cooperative cancel.
- `workflow.ts`, `role-workflow.ts`, `btc-role-workflow.ts`, `stage-a-development-job.ts`: LangGraph and role evidence.
- `agents.ts`, `hypothesis.ts`: deterministic stubs and hypothesis validation.
- `ids.ts`, `process-identity.ts`, `job-approval.ts`, `evidence-reader.ts`: support.

**`tests/`:** one `<module>.test.ts` per `src/` module; `tests/fixtures/` for data.

**`docs/`:** canonical roadmap `docs/BTC_ROADMAP.md`; handoffs `docs/HANDOFF.md`, `docs/ALGORY_RESEARCH_HANDOFF.md`, `docs/ALGORY_CHECKPOINT_20261212.md`; architecture `docs/ARCHITECTURE.md`; subsystem docs `docs/EXECUTION_COORDINATOR.md`, `docs/RESEARCH_TRIALS.md`, `docs/FLEET.md`, `docs/BTC_STAGE_A.md`, `docs/AGENT_WORKBENCH.md`, `docs/AGENT_WORKBENCH_JOBS.md`, `docs/PAPER_ORDER_LIFECYCLE.md`, `docs/LIGHTER_TESTNET_ADAPTER.md`, `docs/DATA_ENGINE.md`.

## Key File Locations

**Entry Points:** `src/server.ts`, `src/web/main.tsx`, `src/research-worker.ts`, `scripts/*.ts`, `research/workbench/src/cli.ts`.

**Configuration:** `package.json` (scripts `dev`, `start`, `build`, `test`, `typecheck`, `check`, `test:e2e`), `tsconfig.json`, `vite.config.ts`, `playwright.config.ts` (`testDir ./e2e`, `*.pw.ts`), `.github/workflows/ci.yml` (`bun install --frozen-lockfile`, `npm ci`, `bun run check`), `research/workbench/package.json`.

**Core Logic:** `src/paper.ts`, `src/execution-coordinator.ts`, `src/btc-stage-a.ts`, `src/research-trials.ts`, `src/fleet.ts`, `src/agent-runtime.ts`, `src/backup.ts`.

**Testing:** `tests/*.test.ts`, `research/workbench/test/*.test.ts`, `e2e/*.pw.ts`, `scripts/azure/test_*.py`.

## Naming Conventions

**Files:**
- `src/`, `scripts/`: kebab-case `.ts`, domain prefix first (`paper-`, `btc-`, `lighter-`, `research-`, `agent-`, `fleet-`).
- Offline synthetic harnesses: `*-fixture.ts`.
- React: PascalCase `.tsx`; CSS kebab-case.
- Tests: `tests/<module>.test.ts`; e2e `<area>.pw.ts`; Python `snake_case.py`.
- Docs: `UPPER_SNAKE_CASE.md`.
- Script named after its module: `scripts/btc-stage-a.ts` <-> `src/btc-stage-a.ts`.

**Identifiers:**
- Classes PascalCase, functions camelCase, constants UPPER_SNAKE.
- Schema strings: `algory-<area>-<name>-v<N>` (e.g. `algory-research-trials-v2`).
- SQLite tables snake_case with area prefix (`paper_*`, `oms_*`, `trial_*`).

## Where to Add New Code

**New API route:** add the service in `src/<area>.ts`, construct in `src/server.ts`, add the route in the POST (same-origin JSON) or GET section, test in `tests/<area>.test.ts`.

**New BTC evidence module:** pure logic `src/btc-<name>.ts`, CLI `scripts/btc-<name>.ts` (use `assertSafePath`, `writeFlushedFile`, register via `ResearchTrials`), doc `docs/BTC_<NAME>.md`, test `tests/btc-<name>.test.ts`.

**New strategy:** `src/strategies/builtin.ts` or `research.ts`.

**New UI panel:** `src/web/<Name>.tsx` + CSS, add to `groups` in `src/web/main.tsx`; e2e spec in `e2e/` if user-visible.

**New Workbench behavior:** `research/workbench/src/`, test in `research/workbench/test/`; keep it synthetic and authority-free.

**New Python worker:** `research/<name>.py`, invoked through a hashed-input subprocess wrapper like `src/btc-statistics-worker.ts`.

**Anything touching venue execution:** only in the standalone chain (`src/execution-coordinator.ts`, `src/testnet-execution-bridge.ts`); do not import it from `src/server.ts`.

## Special Directories

- `data/`: runtime SQLite, archive, lab workspaces, vault key, evidence. Generated, not committed; never read secrets.
- `dist/`: Vite build. Generated, not committed.
- `node_modules/`, `research/workbench/node_modules/`: generated.
- `src/web/vendor/`: vendored lightweight-charts. Committed.

---

*Structure analysis: 2026-12-12*
