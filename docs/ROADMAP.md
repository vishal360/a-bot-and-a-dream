# Project Roadmap — living status board

**December 12, 2026 checkpoint:** [current disposition, evidence and complete change inventory](ALGORY_CHECKPOINT_20261212.md). The canonical [BTC checklist](BTC_ROADMAP.md#backlog) is **44/83 (53.0%), 39 open**.

The active product checklist is the [Lighter BTC roadmap](BTC_ROADMAP.md). The [current handoff](CONTINUE_ALGORY.md) links implementation, verification, and the remaining gates. The status below is the earlier multi-asset snapshot.

Updated: 2026-11-11. **Current external-review implementation status supersedes historical claims below:** see [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). Single-capture SPA is screen-only and cannot install promotions; existing artifacts are paper allowlists, never independent research/live approval. The deferred 24h observation has NOT been completed in this checkout. Funding-rate accrual remains diagnostic, not verified settlement economics.

This is the operator-facing tracker: what is done, what is
in progress, what is parked and why, and what was deliberately removed. The
evidence-gate detail behind "done" claims lives in [AUTOMATION_ROADMAP.md](AUTOMATION_ROADMAP.md);
strategy semantics live in [FLEET.md](FLEET.md). Update this file every increment.

Goal: a local-first automated trading terminal — multiple bots on multiple
assets, a hedge-fund-grade dashboard, an honest research pipeline, an AI agent
layer with a hard risk authority — with live execution as a separate, still-locked
future project.

## Done

| Item | Where | Notes |
|---|---|---|
| Manual paper terminal (signed perpetual accounting, IOC, protections) | src/paper*.ts | Shipped; 24h-tested feed machinery |
| Multi-bot fleet runner (caps, cooldowns, daily-loss stop, one net direction per market) | src/fleet.ts | 253 tests green |
| Strategy registry with frozen artifact hashes | src/strategies/ | breakout-v1, mean-reversion-v1, funding-carry-v1 |
| Feed-health guard (dwell, rolling 99%, integrity latch) | src/feed-health.ts | Fail-closed; closes never blocked |
| Decision journal with per-decision risk checks | src/journal.ts | Bounded 5k rows; API + UI |
| Hedge-fund fleet dashboard | src/web/FleetConsole.tsx | Live-verified screenshot; KPI glow, guard pulse |
| No-look-ahead replay backtester | src/backtest-replay.ts | Next-book top-of-book fills |
| Strict acceptance clock (loosened tolerance removed) | scripts/lighter-acceptance-clock.ts | Matches declared 2s policy |
| Word operations guide (living deliverable) | Documents/A Bot and a Dream - Terminal Guide.docx | Regenerate per increment |
| **Research lane v1: SPA/StepM multiplicity gate** | research/spa_verify.py | arch-backed; self-tested (noise→no edge, edge→p=0.0) |
| **Research screening and paper configuration allowlists** | src/promotion.ts + scripts/research-promote.ts | Single-capture PASS/FAIL archives screens only; never installs manifests. Existing valid allowlists constrain paper configs but do not prove independent research approval |
| **Agent sub-account accounting** | src/paper-ledger.ts + src/paper.ts | agent-* fills, Paper.agentOrder(), analytics.agents attribution, session-only agentEnabled latch + agentAllocationPct envelope (fail-closed at 0%) |
| **Durable data engine (continuous capture archive)** | src/data-engine.ts + rolling captures in lighter-stream.ts | Capacity-limited captures roll mid-connection; terminal captures export to data/archive/ with JSONL index and keepDays/keepBytes retention |
| **Historical backfill + walk-forward screen (research lane v3)** | src/backtest-klines.ts + src/walkforward.ts + scripts/download-history.ts + scripts/research-walkforward.ts | Public 1s klines (no key) screen candidates: SPA on train, untouched holdout decides; can NEVER promote (Lighter-capture-only by design) |
| **Agent proposal contracts + shadow mode** | src/agent-contract.ts + src/agent-ensemble.ts + src/agent-runtime.ts | 2-of-3 personas, expiring contracts, session-only shadow latch, 500/day model cap, journaled outcomes; journal-only, never executes orders |
| **Agents dashboard (votes, reasoning, veto trail)** | src/web/AgentsConsole.tsx + GET /api/agents/activity | Live view: persona votes + confidence bars, full rationale, 2-of-3 quorum + dissent/veto, graded shadow outcomes, complete thought-process timeline |
| **Agent ops: Telegram alerting + persona model fallback + shadow persistence** | src/alerts.ts + agent-runtime.ts | Dark-persona detection (reject streaks), model chains per persona, opt-in shadow persistence across restarts; fail-closed without .env config |
| **Shadow→paper promotion gate** | src/agent-promotion.ts + POST /api/agents/promote | Threshold-locked unlock (100 graded / 55% / 3 days by operator decision), 2% allocation cap, restart re-locks, every order journaled; paper-only by construction |
| **Journal-as-agent-memory + conformal calibration** | agent-runtime.ts + research/conformal_calibration.py | Personas see their own last 10 graded outcomes; split-conformal 90% move intervals per persona surfaced on the dashboard with honest n<100 warnings |
| **Research integrity pack** | src/backfill-quality.ts + src/funding-analysis.ts + maker-conservative fills in backtest-klines.ts | Backfill quality gates (duplicates fatal, holes fatal, zero-volume runs flagged), walk-forward refuses bad days, `--attempts` makes sweep grading multiplicity-honest, `--execution maker-conservative` grades maker strategies without queue fantasies, funding cadence verified from own captures (~1h, authoritative) |
| **Vault-health watchdog + DB backups** | src/health.ts + src/backup.ts + GET /api/health | Disk floor, capture stall, mirror staleness, backup failures -> journaled alerts with cooldown; hourly-compressible sqlite snapshots to local + Drive with keep-7 rotation |
| **Own-capture walk-forward grader** | src/own-captures.ts + scripts/research-own-captures.ts | Replays builtin strategies over OUR OWN Lighter captures (local vault + Drive mirror, quote-derived 1m bars, volume 0 by construction); two-tier SPA + holdout verdict; INSUFFICIENT is an honest report while days accumulate; still never installs the manifest itself |
| **Fleet realized-PnL sparklines** | fleet.ts + FleetConsole.tsx | Per-bot realized trend sampled once a minute (288 points) rendered as inline SVG on the Bots table; survives pause/resume |
| **Operator final-product pass (2026-11-07)** | backup.ts, prune-drive-archive.ps1, sweep-grid.ts, alerts.ts, agent-promotion.ts | Backup first-run at 5 min + 12h no-success alert; 6-month Drive retention pruner (dry-run default); sweep-attempts generator for multiplicity-honest sweeps; cumulative gate memory (the gate can no longer shrink with journal rolloff); gate-milestone Telegram alerts; daily digest; dark-persona badges |

## In progress

| Item | Status | Next action |
|---|---|---|
| 24h sustained feed acceptance | FAILED on desktop host (97.64% < 99%); pipeline clean (0 gaps, 0 recording failures) | Run once on a cloud VM per [CLOUD_ACCEPTANCE.md](CLOUD_ACCEPTANCE.md); do not assume, verify |
| Agent layer | Sub-account + proposal contracts + shadow mode SHIPPED (2-of-3 personas, session-only latch, 500/day cap, journal-only) | Operator reviews the shadow journal (GET /api/agents, /api/fleet/journal); MAPIE confidence widths + promotion-to-execution remain explicit future gates |

## Next up (ordered)

1. Proposal contracts (expiry, confidence, ensemble 2-of-3; MAPIE conformal intervals feed the confidence width) + shadow mode journaling.
2. Alerting: push halt/decision events to Telegram or email (the journal records; nothing pushes yet).
3. Per-bot equity sparklines on the fleet dashboard.
4. Automated off-machine backup of `data/terminal.sqlite`.
5. Playwright end-to-end coverage of fleet flows.

## Parked (with reasons — revisit, do not delete)

| Item | Why parked | Revisit when |
|---|---|---|
| PySR (symbolic regression) | Data-hungry; Julia/Python runtime weight | Months of retained market data exist |
| tick (Hawkes order flow) | Captures are 2k-frame prefixes; orders of magnitude too little data | Durable archive accumulates real depth history |
| NautilusTrader execution service | Live trading is a separate locked project | After live gate opens |

## Removed

- Loosened acceptance-clock tolerance (post-sync dispersion spikes above the 2s policy) — removed 2026-10-27; strict fail-closed restored.
- Cline scratch artifacts (`list-cloud*.mjs`, `_*.txt` console dumps, stray `test-*.ts`) — deleted 2026-10-27; they broke the review-bundle verifier.
- Legacy "Bot fleet" placeholder cards on the dashboard — replaced by the real fleet console on 2026-10-27.

## Deliberately kept (not removed)

The legacy synthetic ATLAS/ORION runner definitions remain in the code, disabled
and test-covered: they are regression fixtures for the research/ledger path and
removing them buys nothing today. Re-evaluate if they ever cost more than they
hold.
