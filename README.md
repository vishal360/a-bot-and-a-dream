# ALGORY · A Bot and a Dream

**New here?** Read [How ALGORY works](docs/ALGORY_HOW_IT_WORKS.md): the agent team, what each agent can and can't do, the trade chain, risk limits, the kill switch, the phone app and the path to a live canary.

[Carbon 4 P0-P8 playbook and original Qualia review archive](docs/QUALIA_REVIEW_ARCHIVE.md).

**December 12, 2026:** [ALGORY checkpoint and handoff](docs/ALGORY_CHECKPOINT_20261212.md) | [BTC roadmap](docs/BTC_ROADMAP.md#backlog).

**Picking up this project from another account?** Start with the [current handoff](docs/CONTINUE_ALGORY.md), [Lighter BTC roadmap](docs/BTC_ROADMAP.md), and [upstream reuse decisions](docs/UPSTREAM_REUSE.md). The first market is Lighter BTC perpetual, market 1, with the Standard regular IOC fee profile. For the local terminal, see the [Windows launcher](docs/WINDOWS_LAUNCHER.md) and [Agent Workbench jobs](docs/AGENT_WORKBENCH_JOBS.md).

## Implementation review from 2026-11-28

See [implementation status and remaining release gates](docs/IMPLEMENTATION_STATUS.md) for the code-audited continuation of the profitability roadmap. **Paper only; no profitable strategy or live readiness established.** Single-capture SPA is screening and cannot install promotions. Replay v4 corrects delayed orders, shorts, partial-close accounting and liquidity assumptions, and uses explicit hourly funding-history events (model coverage is not venue corroboration). Four research-only candidates, fail-closed backup retention/restore verification, durable critical alerts and isolated locked testnet execution foundations are implemented; see [next-stage handoff](docs/NEXT_STAGES.md). No execution routes are enabled and no actual testnet signing/submission has been validated. Durable decision history and reduction-safe fleet loss brakes are implemented. Historical descriptions below may predate this review.

## ALGORY command center and guided Research Lab

**Research Lab** replaces the legacy main Backtest Lab with explicit data upload/demo separation, strategy selection, realistic cost assumptions, chronological folds, cost sensitivity, cancellable background jobs and trade diagnostics. No invented returns, GA populations or live-qualified tiers. See [implementation, usage and remaining roadmap gates](docs/ALGORY_RESEARCH_HANDOFF.md). Cold-start the updated checkout with the launcher to rebuild and load it; already running processes and the separate original checkout are not automatically replaced.

### Workspaces

The grouped navigation shows **Desk** (Trading, Markets, Command center), **Research** (Research Lab, Bot fleet, AI agents, Strategy & trade journal) and **Operations** (Portfolio & risk, Connections & API, System & audit). On phones, use **Go to workspace**. Trading shows market quotes and account balances above the chart and paper order ticket. On wide screens positions sit under the chart. On phones, **Jump to order ticket** moves focus to the ticket. Research Lab shows prior experiments and the current run state in its header. The status strip shows **PAPER ENVIRONMENT**, **LIVE EXECUTION LOCKED**, the last successful sync after connection and **HALT LATCHED** when the emergency halt is active.

Open **Bot fleet → Decision journal → Why?** for saved decision evidence and **Earlier decisions** for older records. See the [Fleet guide](docs/FLEET.md) and the [maintainer handoff](docs/HANDOFF.md).

## Windows: click to start/stop

Double-click [Dashboard.cmd](Dashboard.cmd) for **Start Dashboard**, **Open Dashboard**, and **Stop Dashboard** buttons. Use [install-dashboard-shortcut.ps1](scripts/install-dashboard-shortcut.ps1) for the desktop control panel or [terminal-shortcut.ps1](scripts/terminal-shortcut.ps1) for separate Start and Stop shortcuts. The default URL is **http://127.0.0.1:3001**, separate from an existing terminal on port 3000. Starting keeps the execution gates in effect. Stopping takes local monitoring offline. See the [Windows launcher guide](docs/WINDOWS_LAUNCHER.md).

# Current paper simulation status

Multi-market mainnet-depth simulation is available in the Trading workspace.
It uses a separate $10,000 simulated account, signed long/short inventory with bounded 1–20× paper leverage, explicit activation
and aggregate allocation above 0%. It does not place venue orders or run agents.
Validated, durably recorded Lighter WebSocket depth and market stats are authoritative;
there is no REST execution/valuation fallback. This is not complete perpetual execution.
The ticket includes market and limit IOC, quick reductions, position-level P&L,
and locally monitored stop-loss/take-profit. Limit IOC is not a resting limit;
protection checks run on stream updates and a one-second watchdog while enabled and cannot
guarantee a stop price or operate through server downtime. Restart pauses them.
See [data/venue recommendation and manual-control semantics](docs/DATA_AND_EXECUTION.md).
See [assessment, limits and required inputs](docs/ASSESSMENT.md).
The backend runs a [sequenced read-only Lighter public feed](docs/LIGHTER_STREAMING.md)
with snapshot recovery, bounded durable recording and health/latency telemetry at
`/api/feeds/lighter`. Browser account updates use bounded SSE at `/api/paper/events`,
not periodic account polling. Leverage is capped by venue initial-margin metadata and
20×; history-derived hourly funding is reconciled after a one-hour delay. Margin
thresholds and approximate depth-IOC liquidation are modeled, not venue LLP/ADL.
Funding timestamp/eligibility semantics remain unverified; see
[perpetual accounting policies and evidence](docs/PAPER_PERPETUAL_ACCOUNTING.md).
Manual and protection orders now share durable pending reservations, atomic terminal
settlement/release, local pre-settlement cancellation and fail-closed restart reconciliation.
See [paper order lifecycle and recovery](docs/PAPER_ORDER_LIFECYCLE.md). This does not
enable agents or connect the live execution-risk adapter.
The read-only socket also records validated public trades and bounded snapshot-rooted
replay prefixes. See [trade/replay evidence and inspection routes](docs/LIGHTER_EVIDENCE.md).
Coverage remains unproven; replay cannot submit orders or certify a strategy.
Baseline provenance and a read-only mainnet acceptance runner are now available.
See the [current automation roadmap and remaining gates](docs/AUTOMATION_ROADMAP.md).
Autonomous orders and real-money execution remain disabled.

The [read-only automation preflight and delivery status](docs/AUTOMATION_PREFLIGHT.md)
explains the older observer PID, host-clock repair, source/report integrity checks
and remaining strategy/live gates. New acceptance runs fail closed before network
access without recent supported Windows Time synchronization. Inspect a completed
run with `bun run scripts/inspect-lighter-acceptance.ts <run-uuid>`; a heartbeat alone
never proves acceptance or enables trading.

The [next read-only foundation gate](docs/LIGHTER_FOUNDATION_GATE.md) independently
checks review-bundle hashes/stages and combines separate inspected short/sustained
observations on current sources. `bun run scripts/lighter-foundation-gate.ts`
reports missing evidence and clock blockers without starting observers or granting
trading authority. Strategy/shadow/paper/live promotion remain separate gates.

An isolated [feed recovery drill suite](docs/LIGHTER_FEED_DRILLS.md) is available:
`bun run scripts/drill-lighter-feed.ts`. It exercises disconnect/resnapshot, clock
and sequence faults, write refusal, restart/restore and the patched observer using
fixtures and local WebSocket transport. Passing drills never grants mainnet
acceptance or order authority; existing observers and operator state stay untouched.

If manual activation reports **Paper baseline reconciliation required**, use the
workspace's confirmed **Reconcile paper baseline** action, then enable manual paper
separately. It verifies a delayed-funding flat opening ledger without rewriting the
locked baseline or lowering the loss threshold; integrity/overnight conflicts stay
blocked. Transient feed faults now retain last validated quotes as **stale / display
only**, with a reported cause. Cached values never authorize fills or valuation.
See the [funding evidence gate](docs/LIGHTER_FUNDING_EVIDENCE.md).
The bounded `bun run scripts/corroborate-lighter-funding.ts` collector captures
public protocol-pool funding, history, a current snapshot and recent trades with
source-response hashes. Its arithmetic comparisons are candidate corroboration,
not a venue units/rounding contract or boundary/finality approval. No credentials
or operator-account writes are used.

# A Bot and a Dream

A sci-fi-inspired, local-first trading terminal with public Lighter market/account reads, a historical ledger, account-scoped analytics, encrypted credentials, read-only broker synchronization and authenticated external-bot ingestion. **Not an order execution system. Synthetic production execution is disabled.**

See [Operations guide](docs/OPERATIONS.md) for connection setup, accounting semantics, bot ingestion contracts and important limitations.

## Run

Install [Bun](https://bun.sh) (tested with 1.4.4), then from this project directory:

```sh
bun install --frozen-lockfile
bun run check
bun start
```

Open **http://127.0.0.1:3000**. `bun run check` runs TypeScript checking, unit/integration tests and the production frontend build. After frontend changes, rebuild with `bun run build`; restart the server for backend changes. `bun run dev` starts the same local server and serves the last production build; it is not an HMR server. Override `PORT` if needed.

For the full check plus isolated production HTTP/static-asset smoke test, run `bun run scripts/verify.ts`. This writes an ignored `validation.log` with command results.

Run `bun run test:e2e` for Playwright acceptance tests using installed Microsoft Edge.
The suite covers desktop and mobile-sized Chromium viewports with deterministic depth,
real backend routes, isolated temporary SQLite state, and no actual venue requests.
It verifies activation, allocation rejection, partial fills, accounting, refresh,
restart-paused recovery and halted position closure. Mobile viewport testing is not
verification on a physical phone or Safari. Screenshots and failure traces are saved
under `test-results/`; the HTML report is under `playwright-report/`.

### Research environment

The Python research workers and their tests use a locked environment. Install
[uv](https://docs.astral.sh/uv/) 0.13.15, then from the repository root run:

```sh
uv sync --project research --locked --group reporting
```

This creates `research/.venv` with Python 3.12 and the exact packages in
`research/uv.lock`. The lock file is authoritative. `research/requirements.txt` is
kept unchanged because its bytes are hashed into recorded engine identities; do not
install from it. Run the Python tests with:

```sh
uv run --project research --locked python -B -m unittest discover -s research -p "test_*.py"
```

CI runs the same commands on Linux and Windows; see [CI](docs/CI.md).

## Included

- **Bot fleet** (paper automation): multiple named strategy bots proposing through the shared paper executor with per-bot notional/frequency/daily-loss caps, a feed-health guard, session-only automation authorization, a full decision journal and a hedge-fund style fleet dashboard. See [fleet semantics and attribution](docs/FLEET.md).
- Responsive React interface with ten workspaces, equity/price/drawdown graphs, daily P&L, best/worst trades and runner rankings.
- Legacy synthetic strategy and risk engine retained for regression tests only; production order/flatten/start routes reject requests.
- Persistent portfolio allocation preview using current public venue equity; internal shared risk/reservation foundation (not venue-connected).
- AES-256-GCM credential vault; Alpaca paper/live and Binance spot read-only synchronization.
- Authenticated external-bot fill/mark/heartbeat ingestion, token rotation, deduplication, JSON import/export and alerts.
- ATLAS futures profile (MES) and ORION crypto profile (BTC-USD spot research).
- Persistent runner state, pause, emergency halt and confirmed reset; production starts remain disabled.
- Deterministic long-only channel-breakout research engine; next-open entries, fees, slippage, stop gaps, integer futures sizing and conservative unlevered notional limits.
- User-uploaded OHLC JSON or prominently labeled synthetic data.
- Research equity, drawdown, net trade journal, experiment comparison by selection and JSON export.
- Immutable saved run evidence and SHA-256 strategy registration, idempotently paper-only.
- SQLite WAL persistence, local audit trail, restart-to-paused behavior.
- Same-origin JSON mutations, host validation, loopback-only listening, CSP and no third-party frontend requests.
- Tests covering accounting, no-look-ahead prefix behavior, invalid data, stop gaps, persistence, halt, registry and HTTP workflows. GitHub Actions CI included.

**Production runner starts and synthetic orders/flattening are disabled.** Legacy synthetic history is retained, not advanced as venue data. Research registration does not deploy a strategy. Public Lighter reads do not prove signer authentication. See [Lighter status](docs/LIGHTER.md) and [acceptance gates](docs/PREREQUISITES.md).

## Data format

Upload a JSON array of 30–100,000 positive, valid OHLC bars in strictly increasing timestamp order (10 MB frontend upload limit):

```json
[
  {"time":"2025-01-01T00:00:00Z","open":100,"high":102,"low":99,"close":101}
]
```

The example illustrates the schema, not a sufficient dataset. Data is labeled **user-uploaded / unverified**: the application cannot certify its provenance. Input has no volume, spread, session, funding or roll metadata. Do not interpret results as execution-realistic MES or perpetual-futures backtests.

## Research assumptions

Completed bar close breaks the previous N highs → next bar open entry. Exit on fixed stop, completed-bar lower-channel break at next open, or final close. A stop gap fills at the worse of stop and open, then applies adverse slippage. The futures research multiplier is 5; prices are not tick-rounded. Fees are generic basis points, **not a calibrated broker fee schedule**. Entry risk includes estimated costs, but gaps can exceed that risk. Notional is capped at capital; exchange margin/leverage is deliberately absent.

Equity marks open positions to close, after charged entry fees but without hypothetical exit costs until exit. Drawdown is peak-to-trough research equity. Trade P&L includes both fees. Profit factor is gross winning net trade P&L divided by absolute losing net trade P&L; undefined with no losses. These are in-sample experiments: **no automatic statistical validation, walk-forward certification or profitability assurance** is provided.

## Safety and operation

Keep this service local. There is no multi-user authentication. Do not reverse-proxy it publicly, change bind behavior, or expose it through a tunnel. Same-origin controls are not a substitute for authentication. Local administrator/software access can modify the database and audit trail.

- Emergency halt is transactionally persisted and blocks starts.
- Reset requires `RESET`, clears the latch and leaves both runners paused.
- Restart never resumes a runner automatically.
- Read-only broker connections and external bots are not controlled by halt; it does **not** cancel or flatten real orders. Legacy positions remain recorded; disabled flatten routes cannot close them.
- Data is in `data/terminal.sqlite` and WAL sidecars. Stop the server before copying the entire `data` directory for backup. Restore while stopped; reopen and verify audit, registry and halt state.
- Do not commit data, credentials, uploaded datasets or `.env`; these are ignored.

## Architecture and next integration boundary

See [architecture](docs/ARCHITECTURE.md) and [live-readiness requirements](docs/LIVE_READINESS.md). This repository is the runnable first vertical slice, not an implementation of all previously discussed broker, research or AI capabilities. TypeScript/Bun was selected because Bun is installed on the initial machine; Python/NautilusTrader belongs in a separate execution service. No AI model is authorized to submit orders or modify live strategy code.

## GitHub publishing

Recommended repository slug: `a-bot-and-a-dream`, description/display name: **A Bot and a Dream**. Default to private until reviewed. With authenticated GitHub CLI:

```sh
gh repo create a-bot-and-a-dream --private --source=. --remote=origin --push
```

No project license has been chosen. Do not assume permission to redistribute third-party code; none of the supplied trading repositories is vendored here.
