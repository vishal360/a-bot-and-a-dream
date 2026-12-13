# ALGORY

## What This Is

ALGORY is an automatic trading terminal that trades Lighter perpetuals. Lighter is a decentralized exchange with zero fees on Standard regular orders. A team of specialized agents with separate jobs finds edges in any form: indicators, pair trading, statistical arbitrage, funding-rate arbitrage, grid and DCA, order-book and liquidity-heatmap signals. One agent plans a trade. Reviewer agents argue whether it holds up. A portfolio manager sizes it, a risk manager can veto it, and an executor places it under tight risk limits with kill switches. Each strategy is checked against historical data, then in Paper, before any money is at risk. The terminal is for its operator: a single trader who wants a disciplined, auditable money-making system, not a black box.

## Core Value

No trade, real or simulated, happens unless a strategy has survived honest, attempt-counted evidence and every trade passes an independent veto and deterministic risk limits. If everything else fails, ALGORY must never fool its operator into risking money on noise.

## Requirements

### Validated

<!-- Inferred from the existing codebase (see .planning/codebase/). Shipped and tested in v0 (roadmap 44/83). -->

- ✓ Paper engine trading Lighter mainnet BTC market 1 against real public order books, with durable SQLite ledger, reservations, funding, restart recovery and halts — existing
- ✓ Public Lighter data recording: order-book depth, candles (native 5m/1h with clock evidence), trades, funding; pinned NDJSON/Parquet receipts and verifiers — existing
- ✓ Research trial registry (`ResearchTrials`) with transactional admission, provenance/overlap checks, campaign attempt census, exact-rerun accounting and one-use sealed holdouts — existing
- ✓ Stage A historical evaluator with frozen plans, 2/5/10 bps cost scenarios, funding, exposure-matched benchmark, bootstrap worker, attempt-adjusted confidence and optional exposure-drift gate — existing
- ✓ Count-only opportunity preview against a 25-cycle-per-block floor with same-tape price-only controls — existing
- ✓ IOC fill model (`matchIOC`) cross-verified in Python and TypeScript; depth replay and latency sensitivity tooling — existing
- ✓ Execution coordinator: per-order and account-wide 20× leverage, 6% cash-flow-adjusted daily-loss latch, notional and pending-order caps, durable nonce fencing, account isolation, cancel-only recovery — existing
- ✓ Lighter testnet adapter (chain 300) with official WASM signer vectors verified offline; mainnet locked out of the coordinator — existing
- ✓ Agent Workbench: durable jobs, Researcher/Reviewer/Designer/Portfolio Adviser role contracts, signed approvals, crash recovery, one-way transfer, blind Reviewer benchmark — existing
- ✓ Shadow-veto comparator with response-consumption, counterfactual P&L, pricing and paired-uncertainty fixtures; agent usage ledger with rate cards — existing
- ✓ Ed25519 operator release approvals, parked release journal, rollback planner — existing
- ✓ Watchdog with separate-host alert delivery, protected off-machine restore drill, backups with integrity and foreign-key checks — existing
- ✓ React/Vite terminal UI: Paper workspace, Fleet, research lab, Workbench evidence, BTC replay chart — existing

- ✓ Phase 1: Windows and Linux CI run the root, Workbench, Python and Edge suites with pinned dependencies and a secret scan. The three Python regressions are fixed. The registered calibration reproduced all 600 measurements. See `docs/CI.md`.

### Active

<!-- This milestone: everything ready for a first live canary, plus strategies proven in Paper. -->

- [ ] Venue interface: market data, metadata, order signing/submission, nonces, funding and fees behind one contract; Lighter becomes its first implementation with no behavior change
- [ ] All major Lighter perpetual markets (BTC, ETH, SOL and other liquid markets) recorded, normalized and usable by Stage A, Paper and the risk manager
- [ ] Live agent research loop: agents propose hypotheses from declared families via Gemini, Stage A scores them deterministically, the registry counts every attempt, with a hard monthly spend cap
- [ ] Specialist strategy agents covering indicators, pair trading/stat-arb, funding-rate arbitrage, grid/DCA, and order-book/liquidity-heatmap signals, each producing frozen, testable hypotheses
- [ ] Feedback loop: each agent's past proposals, outcomes and rejection reasons are recorded and fed back as auditable context, not opaque memory
- [ ] Full trade chain in Paper: planner → reviewer debate → portfolio manager → risk manager veto → executor, with every decision journaled
- [ ] Historical backtesting across markets and windows with honest multiplicity accounting; several strategies loaded into the bot and running in Paper
- [ ] Sci-fi command-deck UI (JARVIS/Ultron/Neuralink style): live agent activity, debate and veto visualization, market and heatmap views, risk and kill-switch status
- [ ] Testnet drills (chain 300) pass end to end through the venue interface: order, cancel, fill, reconcile, flatten, restart
- [ ] Canary readiness: $100 mandate with a $30 hard loss latch, 6% daily stop, operator-signed release and resume, unattended alerting
- [ ] Account-wide drawdown halt adopted (roadmap item 76): openings stop at 30% peak-to-trough cash-flow-adjusted loss; resume requires operator-signed approval

### Out of Scope

- Starting the live canary in this milestone — operator decides only after several strategies prove out in Paper
- Scaling above the $100 canary — needs repeated prospective live results first (roadmap P8)
- Forex and prop-firm accounts — future milestone; the venue interface makes them cheaper later, and firm rules must be reviewed first
- Bybit or other venue adapters — future milestone after the venue interface lands
- LLM write access to orders, risk limits, the trial registry or releases — risk and execution stay deterministic by design
- Sub-second high-frequency scalping — 700 ms modeled latency and measured adverse selection make it unprofitable without colocated infrastructure
- Agents that change live behavior trade-by-trade — that fits noise; learning goes through recorded, attempt-counted hypotheses

## Context

- Brownfield: Bun 1.4.4 + TypeScript + React/Vite terminal, Python research workers (arch, NumPy, SciPy, DuckDB), SQLite stores. The Phase 1 suite contains 1,327 root Bun cases, 92 Workbench cases, 168 research tests, 38 Azure helper tests and 26 Edge cases. Some cases depend on platform or opt-in integrations. Codebase map is in `.planning/codebase/`.
- Existing canonical roadmap: `docs/BTC_ROADMAP.md` (83 items, 44 checked) with handoffs in `docs/CONTINUE_ALGORY.md` and `docs/ALGORY_AGENT_TRANSFER.md`. The Carbon 4 P0–P8 playbook (`docs/QUALIA_REVIEW_ARCHIVE.md`) supplies gate and stop rules; its two-stage funnel and authority boundaries are kept, its single-BTC-rule scope is widened.
- Research so far: seven frozen BTC plans across five disjoint 90-day windows (six rule families) all parked; 24 prior selectable choices push new two-rule families to 9,981 bps confidence. No 25-hour continuous qualified depth window exists in retained data.
- Execution evidence: 700 ms modeled IOC delay; full-size 0.015 BTC probes had ~3–4 bps p95 adverse cost. Zero fees help medium-horizon strategies; they do not create a scalping edge.
- Infrastructure: Azure Linux VM `algory-btc-observer` used for recording, watchdog drills and protected restore. Operator's Google AI Pro subscription provides ~$10/month Cloud credits for a paid Gemini API key.
- Phase 1: Windows and Linux CI cover the terminal, workbench, Python and Edge. Bun is pinned to 1.4.4 and the Python 3.12 research dependencies are locked with uv. Three Python regressions were fixed without changing historical study evidence. See `docs/CI.md` and `docs/PROTOCOL_PINS.md`.
- Stage A admitted 0/200, 0/200 and 1/200 families under three registered synthetic nulls. The original gate was retained. These results do not establish a trading edge.
- Future direction: possible move to other DEXes, Bybit, crypto prop firms (with API) and later forex prop firms. Core research, risk and agents are venue-neutral; adapters, feeds, signing and Paper calibration are per venue.

## Constraints

- **Safety**: Risk manager, executor, kill switches and registry stay deterministic code; LLMs only propose and critique — an LLM must never override a loss limit
- **Evidence**: Every strategy attempt is registered and counted; holdouts are one-use and sealed; no stitching of discontinuous data, backdating or inferred exits
- **Budget**: Runtime LLM limited to Gemini via ~$10/month Pro credits, under a hard spend cap; free-tier keys never receive real strategy content
- **Capital**: Canary is $100 with a $30 hard loss latch; nothing larger without new evidence and operator approval
- **Authority**: Releases, resumes and live arming require the operator's Ed25519 signature; Claude never holds that key
- **Tech stack**: Bun + TypeScript + React/Vite, Python workers, SQLite; reuse existing modules rather than rewrite
- **Venue**: Lighter perpetuals, Standard regular orders (zero fees on regular orders); testnet is chain 300
- **Observer pins**: 18 acceptance-pinned feed files change only in deliberate feed releases with a fresh acceptance run

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Agents propose; deterministic engine scores; registry counts every attempt | Many agents generating strategies otherwise mine noise into false winners | — Pending |
| Keep Carbon 4 two-stage funnel and authority boundaries; widen beyond one BTC rule | Its gates protect capital; single-rule BTC scope exhausted on five windows | — Pending |
| All major Lighter markets this milestone | Larger sample of independent opportunities; required for pair/stat-arb | — Pending |
| Add a venue interface now, Lighter first | ~1–2 weeks now, roughly halves the cost of later DEX/Bybit/prop moves | — Pending |
| Runtime LLM: Gemini paid key funded by Pro credits; model swappable via usage ledger | Gemini already wired; cheap; Reviewer can move to Claude if quality is weak | — Pending |
| Order: stabilize first, then live agent loop, then wider data and strategies | Everything else plugs into the agent loop; CI gaps would hide regressions | — Pending |
| Drawdown halt at 30% peak-to-trough ($30 of $100); daily 6% stop stays | Operator mandate for canary; settles roadmap item 76 | — Pending |
| Milestone "done" = canary-ready system + several strategies proven in Paper; canary start is a later operator decision | Operator wants Paper simulation, new strategies and backtests before risking money | — Pending |
| Sci-fi command-deck UI | Operator dislikes current UI; wants JARVIS/Ultron/Neuralink-style visualization | — Pending |
| No sub-second HFT scalping | Latency and adverse selection dominate; zero fees don't overcome them | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd:complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-13 during Phase 1 verification*
