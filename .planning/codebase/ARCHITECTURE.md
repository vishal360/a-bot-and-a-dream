<!-- refreshed: 2026-12-12 -->
# Architecture

**Analysis Date:** 2026-12-12

`data/` holds git-ignored runtime evidence (SQLite files, archives, lab workspaces, vault key) and archived `reproduction-checkout` copies; none of it is mapped here.

## System Overview

```text
┌─────────────────────────────────────────────────────────────┐
│  Browser terminal  `src/web/main.tsx` (React 19, Vite)       │
│  groups: Desk | Research | Operations; polls `/api/state`    │
│  every 3 s, paper updates over SSE `/api/paper/events`       │
└────────────────────────────┬────────────────────────────────┘
                             │ same-origin JSON
                             ▼
┌─────────────────────────────────────────────────────────────┐
│  `src/server.ts`  Bun.serve 127.0.0.1:$PORT (default 3000)   │
│  composition root + all routes + timers + static `dist/`     │
└─┬───────┬────────┬─────────┬─────────┬─────────┬────────────┘
  ▼       ▼        ▼         ▼         ▼         ▼
Paper   Fleet    Agents   Research  Operations  Workbench
engine  Manager  Runtime  jobs +    (vault,     actions/view
        (paper   (shadow  trials    health,     (spawns
        bots)    only)    registry  backup,     research/
                                    alerts)     workbench)
  │       │        │         │
  └───────┴────┬───┴─────────┘
               ▼
 Lighter feed `src/lighter-stream.ts` (public mainnet WS/REST)
               ▼
 SQLite stores (see Persistence) + `data/archive` files

 NOT connected to server.ts (standalone):
 `src/execution-coordinator.ts` -> `src/testnet-execution-bridge.ts`
 -> `src/lighter-testnet-adapter.ts` (fixture/testnet chain 300 only)

 Offline: `scripts/*.ts` CLIs and `research/*.py` workers reuse
 pure `src/btc-*.ts` modules and write hashed evidence artifacts.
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

**Overall:** Single-process modular monolith with a hand-wired composition root, plus offline evidence CLIs and a separate fixture-only Workbench package. Evidence-first and fail closed.

**Key Characteristics:**
- Constructor injection of `Store`, `fetch`, feed and clocks (`new Paper(store, fetch, feed)`), so tests substitute them.
- Pure modules (`src/btc-*.ts`, `src/paper-math.ts`) are schema-versioned and sha256-pinned; schemas look like `algory-btc-stage-a-tape-v1`, `algory-research-trials-v2`.
- Money is integer: BigInt atoms/micros (`src/btc-stage-a.ts`, `src/paper-ledger.ts`).
- Durable before effect: reservations and halt latches are written before side effects.
- Restart never resumes runners: `src/server.ts` sets every bot to `paused` or `halted` at boot.
- Python is called only as a subprocess with hashed request bytes; the response must echo `inputSha256` (`src/btc-statistics-worker.ts`).

## Layers

**Presentation:**
- Location: `src/web/`; entry `src/web/main.tsx` renders `App` with page groups Desk, Research, Operations; panels are default-exported components (`FleetConsole`, `AgentsConsole`, `CommandCenter`, `ResearchLab`, `OperationsConsole`).
- Depends on: `/api/*` only. Backend stays authoritative.

**Control plane:**
- Location: `src/server.ts`. Checks Host header, checks `Origin` and JSON content type for dashboard POSTs, verifies operator sessions for protected actions, uses a separate bearer token for `/api/ingest/*`, 12 MiB body cap, CSP headers, path-contained static serving from `dist/`.

**Services:** `src/*.ts` classes listed above. Depend on `Store` and feed.

**Pure evidence / validation:** `src/btc-*.ts`, `src/paper-*.ts` helpers, `src/path-safety.ts`, `src/domain.ts`.

**Offline CLIs:** `scripts/` (133 files). Pattern: parse args, `assertSafePath`, call `src/` modules, write via `writeFlushedFile`/atomic write, register trials through `ResearchTrials`.

**Persistence:** see below.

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

1. Feed update triggers `paper.onFeedUpdate()`, `paper.monitor()`, then `updates.request()` (`src/server.ts:46`).
2. POST `/api/paper/mainnet-order` -> `paper.order()` -> `submit(body, 'manual')` (`src/paper.ts`).
3. Authorization captured, intent deduped and reserved (`src/paper-orders.ts`), IOC matched on observed book with fee (`src/paper-fee-matching.ts`), settled atomically into ledger, audit `MAINNET_PAPER_FILL`.
4. UI receives status via `/api/paper/session` or SSE `/api/paper/events` (same-origin only).

### Fleet tick

1. `FleetManager.start()` ticks every 1000 ms (`src/fleet.ts`).
2. Reads feed, checks feed health, equity brake, strategy proposal, risk checks; writes a journal entry.
3. Submits via `FleetPaper.botOrder`.

### Research trial (Stage A example)

1. CLI `scripts/btc-stage-a.ts` validates window, tape, policy, family (`validateStageA*`).
2. `ResearchTrials.admitBtcStageA()` registers the group before scoring; `evaluateStageA` runs; Python statistics via `runBtcStatisticsWorker`.
3. `finish()` records a terminal status; holdouts use `registerHoldout`. Dead owners reconciled at startup via `reconcileDeadOwners`.

### Research Lab job

1. POST `/api/research/jobs` -> `researchLab.submit` (`src/research-lab-trials.ts`).
2. `ResearchJobs` runs in a Worker (`src/research-worker.ts`); `sync()` every 2 s mirrors state into the trials registry.

### Workbench job

1. `/api/agents/workbench/actions` (4 KiB bounded body) -> `WorkbenchActions.execute` runs a fixed subprocess against `data/lab/<validated name>`.
2. Worker in `research/workbench/src/jobs.ts` claims a job (`jobs.sqlite`), runs `workflow.ts` LangGraph (researcher, backtest, reviewer), checkpoints, admits into workspace trials. Cancellation is cooperative at defined boundaries.
3. `research/workbench/src/transfer-cli.ts` moves a stopped workspace offline.

## Key Abstractions

**`VenueSigningAdapter`:** `src/execution-coordinator.ts`; implemented by `src/testnet-execution-bridge.ts`.
**`FleetPaper` / `FleetFeed`:** narrow interfaces in `src/fleet.ts` that `Paper` and `LighterStream` satisfy.
**`StrategyRegistry`:** `src/strategies/registry.ts`; populated with `builtinStrategies` and `researchStrategies`.
**Trial lanes:** `TRIAL_LANES` in `src/research-trials.ts` (`research-lab`, `fleet-capture-replay`, `legacy-domain-backtest`, `capture-spa-screen`, `history-walkforward`, `own-captures-walkforward`, `prospective-holdout`); wrappers in `src/research-trial-lanes.ts`.
**Integrity manifest:** `src/backup-verification.ts` (`createManifest`, `verifyBackup`, `restoreCheck`).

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
**What happens:** computing a research result outside `ResearchTrials`.
**Why it's wrong:** loses trial-count accounting for selection bias.
**Do this instead:** `admit`/`admitBtcStageA` first, `finish` after (`src/research-trials.ts`).

### Wiring the coordinator into the server
**What happens:** importing `src/execution-coordinator.ts` or the testnet bridge from `src/server.ts`.
**Why it's wrong:** breaks the standalone, no-authority boundary; the bridge doc says "never imported by server".
**Do this instead:** keep it behind a separate reviewed entry point.

### Request-supplied paths
**Do this instead:** validated names only, `src/path-safety.ts`, fixed roots `data/lab`, `data/btc-workbench-evidence`.

### Inline logic in `src/server.ts`
**What happens:** some route handlers do work inline (backtest, fills import, workbench review).
**Do this instead:** put logic in a service module and keep routes thin.

## Error Handling

**Strategy:** throw on invalid input; the server's top-level catch returns `{ error }` with 400. `ActionError` carries status for Workbench actions. Timer callbacks swallow and retry next tick. Errors persisted in trials pass through `boundedError()`.

## Cross-Cutting Concerns

**Logging:** `console.error` / `console.log`; `store.audit(action, detail)`; `DecisionJournal`.
**Validation:** strict key-set and regex checks, sha256 regex `^[a-f0-9]{64}$`, `strictJsonParse`.
**Authentication:** loopback + Host/Origin checks, digest-verified operator sessions, single-use launcher bootstrap, ingestion bearer token (`operations.authorized`); Telegram alerts via `src/alerts.ts`.

---

*Architecture analysis: 2026-12-12*
