# External Integrations

**Analysis Date:** 2026-12-12

## APIs & External Services

**Exchange market data (primary, read-only):**
- Lighter (zkLighter) mainnet/testnet - BTC perpetual market data, order books, trades, funding, candles, fees.
  - Hosts: `https://mainnet.zklighter.elliot.ai`, `https://testnet.zklighter.elliot.ai` (`src/lighter.ts`, `lighterHosts`); testnet also `https://api.testnet.lighter.xyz`.
  - WebSocket: `wss://mainnet.zklighter.elliot.ai/stream?readonly=true` (`src/lighter-stream.ts`). Read-only; the app is paper-only and has no live order submission.
  - Related code: `src/lighter-book.ts`, `src/lighter-trades.ts`, `src/lighter-candles.ts`, `src/lighter-stats.ts`, `src/lighter-fee-schedule.ts`, `src/lighter-funding-bundle.ts`, `src/lighter-acceptance.ts`; scripts `scripts/fetch-lighter-btc-candles.ts`, `scripts/corroborate-lighter-funding.ts`, `scripts/diagnose-lighter-feed.ts`, `scripts/check-lighter-testnet-btc-metadata.ts`; docs `https://docs.lighter.xyz` referenced in comments.
  - Auth: none for public reads; `ALGORY_LIGHTER_FUNDING_READ_TOKEN` env var used for the funding bundle reader.
- Tardis.dev - historical BTC depth/snapshots/tickers/trades datasets.
  - Endpoints: `https://api.tardis.dev`, `https://datasets.tardis.dev`, storage hosts `https://s3.us-east-1.wasabisys.com` and a Cloudflare R2 storage origin (`src/tardis-public-datasets.ts`).
  - Code: `src/tardis-btc-ioc-pilot.ts`, `scripts/fetch-tardis-btc-depth.ts`, `scripts/fetch-tardis-btc-snapshots.ts`, `scripts/fetch-tardis-btc-tickers.ts`, `scripts/tardis-btc-ioc-pilot.ts`.
  - Auth: public datasets only; no key variable detected.
- Binance - public klines for backtests and, optionally, account import.
  - Hosts: `https://api.binance.com`, `https://data-api.binance.vision`, `https://fapi.binance.com`.
  - Code: `src/backtest-klines.ts`, `scripts/download-history.ts`, `src/operations.ts` (signed account/trade import via HMAC-SHA256, `X-MBX-APIKEY` header).
- Alpaca - account activity import for operations ledger.
  - Hosts: `https://paper-api.alpaca.markets`, `https://api.alpaca.markets` (`src/operations.ts`, providers `alpaca-paper`, `alpaca-live`).
  - Credentials: stored per connection through the encrypted vault (`src/vault.ts`, `data/vault.key`), entered via the operations UI (`src/web/OperationsConsole.tsx`). Import-only.

**AI models:**
- Google Gemini (`generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`) - advisory agents and workbench roles (`src/agent-runtime.ts`, `src/agent-usage.ts` spend ledger, `src/agent-contract.ts`, `src/agent-ensemble.ts`).
  - Auth: `GEMINI_API_KEY`; role-specific `ALGORY_BTC_ROLE_GEMINI_API_KEY`, `ALGORY_REVIEWER_GEMINI_KEY`, `ALGORY_FLEET_ANALYST_GEMINI_KEY`.
  - Spend control: `ALGORY_AGENT_SPEND_POLICY` (see `docs/AGENT_MODEL_ACCOUNTING.md`, `docs/AGENT_SETUP.md`).
  - Policy: agents are advisory; no model may submit orders or change strategy code.

**Notifications:**
- Telegram Bot API `https://api.telegram.org/bot{token}/sendMessage` (`src/alerts.ts`, `src/alert-outbox.ts`). Auth: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (set via `scripts/set-telegram.ps1`).

**Source hosting:**
- GitHub REST `https://api.github.com/user` and repo creation/publishing in `scripts/publish.ts` / `scripts/publish.ps1`. Token obtained in memory from Git Credential Manager (`git credential fill`), never written to files.

**Not used by the app (blocked):**
- LangSmith / LangGraph remote / Upstash variables are stripped from child environments and tracing is forced off (`src/agent-workbench-actions.ts`, `research/workbench/src/`). The workbench is described as deterministic stubs with no network.

## Data Storage

**Databases:**
- SQLite (local files, `bun:sqlite`)
  - Main store: `data/terminal.sqlite` (`src/store.ts`; ledger/journal/paper state in `src/ledger.ts`, `src/journal.ts`, `src/paper-ledger.ts`).
  - Release records: `data/paper-release-records.sqlite` (`src/paper-release-manifest-fixture.ts`, `scripts/paper-release-manifest.ts`).
  - Workbench: job/evidence stores and LangGraph SQLite checkpointer (`research/workbench/src/job-store.ts`, `evidence-store.ts`, `checkpointer.ts`).
  - Connection: fixed relative paths under `data/`; no env var.
- DuckDB (Python, in-process) - analysis over Parquet depth archives in `research/*.py` (e.g. `collect_lighter_free_depth.py`, `verify_lighter_depth_range.py`).

**File Storage:**
- Local filesystem under `data/`: `data/archive` (continuous capture export, capped at 8 GiB by `DataEngine` in `src/data-engine.ts`), `data/lab` (workbench workspaces), `data/btc-workbench-evidence`, `data/verified-evidence/` (curated, tracked), `data/vault.key` (secret, ignored).
- Optional offsite mirror via `rclone` to an explicit `remote:path` (`src/rclone-verification.ts`, `scripts/mirror-archive-to-drive.ps1`, `scripts/prune-drive-archive.ps1`, `scripts/verify-backup.ts`, `src/backup.ts`).

**Caching:**
- None (no Redis; Upstash variables are denylisted only).

## Authentication & Identity

**Auth Provider:**
- None for the UI/API. Server binds `127.0.0.1` only, and mutating routes require same-origin JSON requests (Origin and `Sec-Fetch-Site` checks in `src/server.ts`).
- Operator actions use HMAC-based tokens and keys (`src/operations.ts` uses `node:crypto` `createHmac`, `timingSafeEqual`); paper release signing keys in `src/paper-release-operator-keys.ts`.
- Third-party credentials are encrypted at rest by `src/vault.ts` with `data/vault.key`.

## Monitoring & Observability

**Error Tracking:**
- None (no Sentry or similar).

**Logs:**
- `console.log` from the server; health and feed monitoring in `src/health.ts`, `src/feed-health.ts`, `src/lighter-feed-diagnostic.ts`; audit journal in `src/journal.ts`; Telegram alerts as above. PowerShell status helpers: `scripts/check-status.ps1`. `scripts/verify.ts` (documented in README) writes an ignored `validation.log`.

## CI/CD & Deployment

**Hosting:**
- Local Windows machine (Task Scheduler via `scripts/register-acceptance-task.ps1`, `scripts/start-terminal.ps1`). Optional Azure Linux VM for the BTC archive observer reached over `ssh` (`scripts/azure/watchdog_ssh.py` uses `StrictHostKeyChecking=yes`, `BatchMode=yes`) with a local dashboard `scripts/azure/acceptance_dashboard.py` (stdlib `http.server`). Docker image defined in `Dockerfile` (runs `bun run check`, then starts loopback server; host networking required).

**CI Pipeline:**
- GitHub Actions `.github/workflows/ci.yml` ("Verify terminal"), on push and pull request, read-only `contents` permission.

## Environment Configuration

**Required env vars:**
- None are required to start the server (`PORT` optional). Feature-specific: `GEMINI_API_KEY` (agents), `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (alerts), `ALGORY_RESEARCH_PYTHON` (Python statistics worker), `ALGORY_LIGHTER_FUNDING_READ_TOKEN` (funding bundle read).

**Secrets location:**
- Process environment or the encrypted vault (`data/vault.key`, git-ignored). No `.env` file detected. GitHub token comes from Git Credential Manager.

## Webhooks & Callbacks

**Incoming:**
- None. Only local same-origin HTTP API routes in `src/server.ts` (including SSE/paper update routes; see `src/paper-updates.ts`) and the Azure helper dashboard.

**Outgoing:**
- Telegram `sendMessage` calls from the alert outbox (`src/alert-outbox.ts`). No other webhooks.

---

*Integration audit: 2026-12-12*
