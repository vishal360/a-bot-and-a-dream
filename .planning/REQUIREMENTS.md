# Requirements: ALGORY

**Defined:** 2026-12-12
**Core Value:** No trade, real or simulated, happens unless its strategy has survived honest, attempt-counted evidence, and every trade passes an independent veto and deterministic risk limits. If everything else fails, ALGORY must never fool its operator into risking money on noise.

**Milestone done:** The system is ready for a first live canary ($100, $30 hard loss latch). At least three strategies have been developed, backtested and run in Paper, or the record shows why fewer survived. Starting the canary is a separate operator decision after this milestone.

## v1 Requirements

### Stabilization (STAB)

- [x] **STAB-01**: CI runs the root Bun suite, the Workbench suite, the Python unittest suite and the Playwright suite on every push. Any failure blocks merge.
- [x] **STAB-02**: CI includes a Windows job alongside Linux, because the operator's machine is Windows and path-safety checks differ there.
- [x] **STAB-03**: The 3 failing Python research tests pass. Two have a path-alias cause in `collect_lighter_free_depth` and `combine_lighter_depth_archives`. One has a stale `src/btc-stage-a.ts` protocol pin in `item43_locked_replication`. The re-pin policy is documented.
- [x] **STAB-04**: Bun is pinned to 1.4.4 everywhere: CI, Dockerfile and README.
- [x] **STAB-05**: Python is 3.12 with a hashed `uv` lockfile. It pins `arch==8.0.0`, `duckdb==1.5.6`, `pandas<3`, statsmodels and nautilus_trader. A fresh clone reproduces the research environment with one command.
- [x] **STAB-06**: A null-calibration job runs in CI. Across 200 synthetic null families, the Stage A gate's false-pass rate is at or below 5%. The current 14.5–17.5% excess is diagnosed and fixed.
- [x] **STAB-07**: CI runs a secret scan and fails on any committed key, token or private key.
- [x] **STAB-08**: The dashboard's tighten-only kill controls allow same-origin JSON requests to halt, pause, disable automation or lock agents without a session. Reset, resume, enabling, orders, cancellations, risk changes and all other dashboard mutations require an operator token. Bootstrap redemption requires its one-use code. Ingestion retains independent bearer authentication. Legacy flatten remains disabled pending RISK-06.

### Venue Interface (VENUE)

- [x] **VENUE-01**: A `Venue` contract defines instrument metadata, market data, funding, fees, a Paper fill model and an optional execution client, each with a declared capability map.
- [x] **VENUE-02**: `LighterVenue` implements the contract by wrapping the existing `lighter-*.ts` modules. None of the 18 observer-pinned files changes.
- [x] **VENUE-03**: A BTC Paper replay through the venue path produces ledger bytes identical to the current path. This proves no behavior change.
- [x] **VENUE-04**: The execution client returns explicit outcome states: accepted, rejected or unknown. An `unknown` outcome forces a transaction lookup before any retry. Only `ExecutionCoordinator` allocates nonces.
- [x] **VENUE-05**: Price and size precision, minimum quote amount and rounding are applied inside the adapter from venue metadata.
- [x] **VENUE-06**: Venue identity is `(restBase, chainId)`, so mainnet (304) and testnet (300) can never be confused.
- [ ] **VENUE-07**: An `AccountRules` slot accepts venue or prop-firm rules (max daily loss, trailing drawdown, position limits) and the risk manager enforces them. This prepares for later Bybit or prop-firm adapters.
- [ ] **VENUE-08**: Each module that hard-codes BTC or market 1 is classified as BTC evidence to keep or shared logic to generalize, and the shared logic is generalized. There are about 46 such modules.
- [x] **VENUE-09**: A conformance test suite checks any `Venue` implementation against the contract using recorded fixtures.

### Market Data (DATA)

- [ ] **DATA-01**: The operator chooses the market set: BTC, ETH, SOL and up to five more major crypto perpetuals, selected by 24h volume and listing history. The set is frozen in config, and RWA markets are excluded.
- [ ] **DATA-02**: A recorder in its own process captures order-book depth, trades, candles (5m, 1h), marks and funding for every market in the set, 24/7 on the Azure VM.
- [ ] **DATA-03**: Market metadata (tick size, lot size, minimums, status) is snapshotted daily, so every backtest uses point-in-time metadata.
- [ ] **DATA-04**: The recorder detects gaps, disconnects and resyncs, and labels them. Discontinuous data is never stitched.
- [ ] **DATA-05**: A dataset catalog lists every recorded and backfilled window per market, with continuity verdicts and SHA-256 pins.
- [ ] **DATA-06**: Historical candles and funding are backfilled for every market in the set as far back as Lighter allows, within the 60 requests/minute REST budget, and the backfill can resume after interruption.
- [ ] **DATA-07**: Recording one market never degrades the Paper engine's event loop. Recorder load is measured and kept under a documented budget.

### Risk and Kill Switch (RISK)

- [ ] **RISK-01**: One deterministic risk manager serves both Paper and the venue execution path. Paper evidence therefore applies to the canary.
- [ ] **RISK-02**: Openings halt when the cash-flow-adjusted equity falls 30% from its peak, which is $30 on the $100 canary. Resuming requires an operator-signed approval. This closes roadmap item 76.
- [ ] **RISK-03**: The existing 6% UTC daily-loss latch, 20× per-order and account-wide leverage caps, notional caps and pending-order caps apply across all markets.
- [ ] **RISK-04**: A per-strategy loss guard and cooldown stop a single strategy after a defined loss or losing streak without halting the rest.
- [ ] **RISK-05**: Correlated exposure is capped across markets. BTC, ETH and SOL positions count toward a shared correlation-cluster limit.
- [ ] **RISK-06**: A graded kill switch has four states: pause openings, reduce-only, halt, and flatten. It persists across restarts. Flatten verifies the resulting position from the venue, not from the order response.
- [ ] **RISK-07**: The kill switch keeps a reserved rate-limit budget, so a full flatten succeeds even while other traffic saturates the limit.
- [ ] **RISK-08**: Loss latches are computed from the venue-reported account value, including funding, not from local estimates.
- [ ] **RISK-09**: Nothing automatically resumes trading after any halt. Resuming requires an explicit operator action.

### Evaluation and Backtesting (EVAL)

- [ ] **EVAL-01**: Stage A v2 evaluates strategies across multiple markets. Plans declare their market set up front, and every market tried counts as an attempt.
- [ ] **EVAL-02**: Uncertainty uses a joint block bootstrap across markets, with draws shared between candidate and benchmark.
- [ ] **EVAL-03**: Pair and basket strategies simulate each leg's fill separately, including one-leg-filled failures.
- [ ] **EVAL-04**: Funding strategies are scored on total P&L, price plus funding. The funding sign and the 8× factor are tested against Lighter's documented worked example.
- [ ] **EVAL-05**: The registry reports the effective number of independent trials alongside the nominal count, and rejects exact-duplicate proposals.
- [ ] **EVAL-06**: The acceptance bar never loosens as attempts accumulate, and a campaign halts after a declared number of consecutive parks.
- [ ] **EVAL-07**: Every backtest runs warm-up, look-ahead and data-slice bias checks before scoring.
- [ ] **EVAL-08**: Sealed holdouts remain one-use and are the only confirmatory evidence.

### Agent Research Loop (AGENT)

- [ ] **AGENT-01**: Researcher agents propose hypotheses as Zod-validated `HypothesisSpec` records from declared strategy families. Free-form strategy code from an LLM is never executed.
- [ ] **AGENT-02**: Every proposal is registered as an attempt before scoring and is scored deterministically by Stage A v2.
- [ ] **AGENT-03**: Gemini calls go through the existing fetch path with structured JSON output, explicit `thinkingLevel` and logged `modelVersion`. Deprecated `gemini-2.5-*` model IDs are removed.
- [ ] **AGENT-04**: A reservation-based spend cap reserves the worst-case cost before each call. It sits below the provider cap and fails closed on HTTP 402/429 or an exhausted budget. The monthly budget defaults to the ~$10 Pro credit.
- [ ] **AGENT-05**: Every proposal records its model ID and the model's knowledge cutoff. Windows before the cutoff are never used as confirmatory evidence for that model's proposals.
- [ ] **AGENT-06**: Agents receive only typed numeric inputs and reason codes. Market text and web content never enter prompts. Prompt-injection fixtures prove that embedded instructions are ignored.
- [ ] **AGENT-07**: A feedback ledger gives each agent its own history of proposals, outcomes and rejection reason codes as quantized, hashed briefs. It never includes per-window metrics or holdout data.
- [ ] **AGENT-08**: The Researcher, Reviewer, Designer and Portfolio Adviser Workbench roles run against the live model with usage recorded in the agent usage ledger.
- [ ] **AGENT-09**: A provider-neutral model router assigns a provider and model to each agent role in config, so the operator can switch any role without code changes. It ships with adapters for Gemini and for OpenAI-compatible APIs (DeepSeek, Qwen), validates every response locally against the Zod schema whatever the provider, and keeps a per-model rate card in the usage ledger. A newly assigned reviewer model must pass the reviewer benchmark before it takes the role.
- [ ] **AGENT-10**: Switching a role's LLM is a documented, tested operation. A provider's API key lives only in its own environment variable and is never stored in config or logs. Stored proposals and reviews record provider, model ID, model version and knowledge cutoff in a provider-neutral format, so history stays readable after a switch. A `model bake-off` command runs the reviewer benchmark and a fixed research sample against any configured model and reports score, schema-failure rate, latency and cost. A runbook covers adding a key, running the bake-off, switching a role and rolling back. A contract test proves that every role works through a stub provider, so no agent code depends on one vendor.

### Strategy Families (STRAT)

- [ ] **STRAT-01**: Trend and momentum family: moving-average and Donchian breakouts with ADX and trend-strength filters.
- [ ] **STRAT-02**: Mean-reversion family: RSI, Bollinger Band and z-score reversion with volatility gating.
- [ ] **STRAT-03**: Volatility family: range squeeze and breakout, plus regime filters such as an EWMA-volatility veto.
- [ ] **STRAT-04**: Cross-sectional family: momentum and reversal ranking across the major-market basket.
- [ ] **STRAT-05**: Pairs and stat-arb family: cointegrated pairs and baskets (for example ETH/BTC, SOL/ETH) using Johansen/Engle-Granger tests with half-life and breakdown stops.
- [ ] **STRAT-06**: Funding carry family: collect funding while hedged with a correlated perpetual on Lighter, scored on total P&L.
- [ ] **STRAT-07**: Funding-signal family: extreme funding or open interest used as a contrarian or continuation signal.
- [ ] **STRAT-08**: Bounded grid family: a fixed-range grid with a hard range stop and no martingale.
- [ ] **STRAT-09**: Bounded DCA family: scheduled accumulation with total-size caps and a hard stop.
- [ ] **STRAT-10**: Order-book and liquidity-heatmap family: depth imbalance and liquidity-wall signals built and tested on recorded depth. It is scored only on qualified continuous depth windows, with signal decay measured against the 300 ms Standard-account taker delay.
- [ ] **STRAT-11**: A portfolio volatility-targeting overlay sizes positions across strategies to a declared risk budget.
- [ ] **STRAT-12**: Every family has a frozen template, a declared parameter grid, a same-tape price-only control and a count-only opportunity preview against the 25-cycle floor.
- [ ] **STRAT-13**: Every family completes development screening. Each survivor runs at least 30 days in Paper through the full trade chain. The target is at least three survivors. If fewer survive, the milestone records why, and the gates are never lowered.
- [ ] **STRAT-14**: A deterministic regime analyst labels each market every bar as trending, ranging or high-volatility. The rules are frozen, versioned and hashed, and use only data available at decision time. Strategies may declare a regime filter in their template, and the filter counts as part of the attempt. The label is passed to the reviewers as context and shown on the deck. The regime analyst never opens, sizes or blocks a trade by itself.

### Trade Chain (CHAIN)

- [ ] **CHAIN-01**: Only registered, released deterministic strategies originate trade intents. LLMs never create, enlarge or re-price a trade.
- [ ] **CHAIN-02**: The planner, reviewer debate, portfolio manager, risk veto and executor pipeline runs in Paper as a plain TypeScript state machine.
- [ ] **CHAIN-03**: The reviewer forms its first-round judgment blind to the other reviewers, then debates. Its veto starts in shadow mode and is scored by the shadow-veto comparator.
- [ ] **CHAIN-04**: The reviewer veto gains real blocking power only after an operator-signed release backed by shadow evidence of improved paired P&L.
- [ ] **CHAIN-05**: Closing, flatten and kill-switch actions bypass every LLM stage.
- [ ] **CHAIN-06**: The executor rejects stale books and expired intents (TTL) before submission.
- [ ] **CHAIN-07**: Every stage writes a durable, hash-chained record to the decision journal, so any trade can be traced from intent to fill.
- [ ] **CHAIN-08**: P&L, fees, funding and slippage are attributed per strategy and per stage.
- [ ] **CHAIN-09**: If the LLM budget runs out, new openings are blocked rather than passed through unreviewed.

### Command Deck (DECK)

- [ ] **DECK-01**: The operator sees a sci-fi command deck in the style of JARVIS, Ultron or Neuralink: a 3D scene with bloom, built with three.js and React Three Fiber.
- [ ] **DECK-02**: A fixed, non-animated, high-contrast risk strip always shows kill-switch state, drawdown, daily loss, open exposure and data age. No effect can cover it.
- [ ] **DECK-03**: The operator sees the live agent chain as a graph (React Flow): planner, reviewers, portfolio, risk and executor, with each decision and veto animating through it.
- [ ] **DECK-04**: The operator sees a real-time order-book and liquidity heatmap per market (WebGL), with recorder gaps marked.
- [ ] **DECK-05**: The operator sees streaming charts of prices, equity, per-strategy P&L and funding (uPlot and lightweight-charts).
- [ ] **DECK-06**: The deck receives events over one multiplexed SSE stream with resume. Decision, risk and halt events are durable, and market events are coalesced.
- [ ] **DECK-07**: Playwright tests prove that stale data is flagged, the risk strip stays visible, and the deck sustains 20 Hz updates without frame drops beyond a documented budget.
- [ ] **DECK-08**: Kill-switch controls (pause, reduce-only, halt, flatten) are on the deck with confirmation. No control opens or resumes trading without a signed approval.

### Phone App and Notifications (APP)

- [ ] **APP-01**: The operator can install ALGORY on Android and iPhone as a PWA from the deck, using the same codebase.
- [ ] **APP-02**: The phone is paired to the server with a device token that can be revoked. Without pairing, the app shows nothing.
- [ ] **APP-03**: The operator gets push notifications for:
  - halts and kill-switch changes
  - drawdown approaching and daily-loss latch
  - stale data and recorder or watchdog loss
  - strategy releases and survivors
  - LLM budget exhaustion
  - canary readiness
- [ ] **APP-04**: A heartbeat notification fires when the server goes silent. It is delivered from the separate watchdog host, not the trading host.
- [ ] **APP-05**: The operator can pause, set reduce-only, halt or flatten from the phone. The phone can never open positions, resume trading or loosen limits.
- [ ] **APP-06**: The phone shows a read-only view of positions, P&L, the risk strip, agent activity and recent decisions.

### Operator Extras (EXTRA)

- [ ] **EXTRA-01**: A deterministic weekly evidence report covers per-strategy P&L, vetoes and their reasons, near-misses, attempts spent and LLM spend. It is generated without LLM calls.
- [ ] **EXTRA-02**: The operator can ask questions in the deck or the app (for example "why was this trade vetoed?"). Every answer cites decision-journal records. Answers without citations are refused. The chat uses the Gemini budget under the spend cap.
- [ ] **EXTRA-03**: The operator can replay any recorded day tick by tick: order books, strategy intents, agent decisions and the veto chain.
- [ ] **EXTRA-04**: The operator can pause a Paper strategy or tighten its size and loss limits from the phone. Loosening a limit or unpausing requires a signed approval on the desktop.

### Testnet Execution (EXEC)

- [ ] **EXEC-01**: A Lighter testnet (chain 300) execution client implements the venue interface using the official pinned WASM signer.
- [ ] **EXEC-02**: Testnet drills pass:
  - order, cancel, fill, reconcile and flatten
  - restart mid-order
  - the 16 unconfirmed-nonce window
  - silent reduce-only drop
  - ambiguous sends
  - one-leg pair failure
  - saturated rate limit
  - queued slow taker
- [ ] **EXEC-03**: Continuous reconciliation compares local orders, fills and positions with the venue and halts openings on unexplained drift.
- [ ] **EXEC-04**: A venue-side scheduled cancel-all (dead man's switch) stays armed while trading and is verified at the venue.
- [ ] **EXEC-05**: Separate API keys are used for trading, flatten and read-only workloads. The recorder, deck, app and agents hold read-only access.
- [ ] **EXEC-06**: Every drill runs end to end through the same venue interface and risk manager that Paper uses.

### Canary Readiness (CANARY)

- [ ] **CANARY-01**: A documented key ceremony covers a dedicated $100 sub-account, the official signer only, and L1-signed key restrictions (market whitelist, IP allowlist, expiry). It is rehearsed on testnet.
- [ ] **CANARY-02**: The canary mandate is configured as $100 capital, a $30 hard loss latch, a 6% daily stop, BTC/ETH/SOL-only markets and released strategies only. It is enforced by the risk manager.
- [ ] **CANARY-03**: Arming the canary requires an operator Ed25519-signed release. Claude never holds the key.
- [ ] **CANARY-04**: A readiness checklist verifies before arming:
  - all drills pass
  - reconciliation is clean
  - the watchdog alert reaches the phone
  - restore is verified
  - at least one strategy has 30+ Paper days through the chain
- [ ] **CANARY-05**: The canary runs alongside a Paper twin that receives the same intents, so live and simulated outcomes are compared daily.

## v2 Requirements

Deferred to a future milestone.

### Venues and Accounts

- **V2-VENUE-01**: Bybit adapter through the venue interface.
- **V2-VENUE-02**: Another DEX adapter (e.g. Hyperliquid).
- **V2-VENUE-03**: Crypto prop-firm account adapter with firm rules mapped into `AccountRules`, after a terms review for bot, HFT and arbitrage restrictions.
- **V2-VENUE-04**: Forex prop-firm platform adapter (MT5, cTrader, DXtrade or Match-Trader), with sessions, swaps and spreads.

### Strategies and Agents

- **V2-STRAT-01**: Cross-venue funding arbitrage (delta-neutral across two venues).
- **V2-STRAT-02**: Lighter spot versus perp funding hedge, once spot markets and collateral rules are verified.
- **V2-STRAT-03**: Liquidation-cascade and open-interest shock strategies.
- **V2-AGENT-01**: Claude reviewer as a second model alongside Gemini.
- **V2-AGENT-02**: News and sentiment agents.

### Live Operation

- **V2-LIVE-01**: Run the $100 canary for 30 days with a daily live-vs-Paper comparison.
- **V2-LIVE-02**: Staged scaling rungs above $100 with ≥30 days of dwell each.
- **V2-MARKET-01**: RWA markets (tokenized stocks, gold) with off-hours and delisting handling.

## Out of Scope

| Feature | Reason |
|---------|--------|
| Starting the live canary this milestone | Operator decides only after several strategies prove out in Paper |
| LLM-placed orders or LLM write access to risk, registry or releases | LLMs fit noise and can be prompt-injected; authority stays deterministic |
| Opaque self-updating agent memory or vector memory | Learning must be auditable and attempt-counted |
| Unbounded parameter optimizers (hyperopt-style) | Mines noise; every configuration must be declared and counted |
| Investor-persona agents | Adds cost and noise without testable value |
| Martingale or unbounded grids | Unbounded loss under trend |
| Sub-second HFT and market making | 300 ms Standard taker delay and adverse selection make it unprofitable without colocation |
| Remote commands that open or resume trading | A stolen phone or token must not be able to create risk |
| Auto-resume after any halt | Halts exist to force human review |
| Animations that hide or delay safety state | The risk strip must always be readable |
| Free-tier Gemini keys for real strategy content | Free-tier data may be used for training |
| RWA markets | Off-hours pricing and corporate-action delistings; deferred to v2 |
| Native iOS/Android app | PWA covers install and push with one codebase |

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| STAB-01 | Phase 1 | Complete |
| STAB-02 | Phase 1 | Complete |
| STAB-03 | Phase 1 | Complete |
| STAB-04 | Phase 1 | Complete |
| STAB-05 | Phase 1 | Complete |
| STAB-06 | Phase 1 | Complete |
| STAB-07 | Phase 1 | Complete |
| STAB-08 | Phase 1 | Complete |
| VENUE-01 | Phase 2 | Complete |
| VENUE-02 | Phase 2 | Complete |
| VENUE-03 | Phase 2 | Complete |
| VENUE-04 | Phase 2 | Complete |
| VENUE-05 | Phase 2 | Complete |
| VENUE-06 | Phase 2 | Complete |
| VENUE-07 | Phase 5 | Pending |
| VENUE-08 | Phase 3 | Pending |
| VENUE-09 | Phase 2 | Complete |
| DATA-01 | Phase 4 | Pending |
| DATA-02 | Phase 4 | Pending |
| DATA-03 | Phase 4 | Pending |
| DATA-04 | Phase 4 | Pending |
| DATA-05 | Phase 4 | Pending |
| DATA-06 | Phase 4 | Pending |
| DATA-07 | Phase 4 | Pending |
| RISK-01 | Phase 5 | Pending |
| RISK-02 | Phase 6 | Pending |
| RISK-03 | Phase 5 | Pending |
| RISK-04 | Phase 6 | Pending |
| RISK-05 | Phase 5 | Pending |
| RISK-06 | Phase 6 | Pending |
| RISK-07 | Phase 6 | Pending |
| RISK-08 | Phase 5 | Pending |
| RISK-09 | Phase 6 | Pending |
| EVAL-01 | Phase 7 | Pending |
| EVAL-02 | Phase 7 | Pending |
| EVAL-03 | Phase 7 | Pending |
| EVAL-04 | Phase 7 | Pending |
| EVAL-05 | Phase 7 | Pending |
| EVAL-06 | Phase 7 | Pending |
| EVAL-07 | Phase 7 | Pending |
| EVAL-08 | Phase 7 | Pending |
| AGENT-01 | Phase 9 | Pending |
| AGENT-02 | Phase 9 | Pending |
| AGENT-03 | Phase 8 | Pending |
| AGENT-04 | Phase 8 | Pending |
| AGENT-05 | Phase 9 | Pending |
| AGENT-06 | Phase 9 | Pending |
| AGENT-07 | Phase 9 | Pending |
| AGENT-08 | Phase 9 | Pending |
| AGENT-09 | Phase 8 | Pending |
| AGENT-10 | Phase 8 | Pending |
| STRAT-01 | Phase 10 | Pending |
| STRAT-02 | Phase 10 | Pending |
| STRAT-03 | Phase 10 | Pending |
| STRAT-04 | Phase 11 | Pending |
| STRAT-05 | Phase 11 | Pending |
| STRAT-06 | Phase 11 | Pending |
| STRAT-07 | Phase 11 | Pending |
| STRAT-08 | Phase 10 | Pending |
| STRAT-09 | Phase 10 | Pending |
| STRAT-10 | Phase 11 | Pending |
| STRAT-11 | Phase 12 | Pending |
| STRAT-12 | Phase 10 | Pending |
| STRAT-13 | Phase 13 | Pending |
| STRAT-14 | Phase 10 | Pending |
| CHAIN-01 | Phase 12 | Pending |
| CHAIN-02 | Phase 12 | Pending |
| CHAIN-03 | Phase 13 | Pending |
| CHAIN-04 | Phase 13 | Pending |
| CHAIN-05 | Phase 12 | Pending |
| CHAIN-06 | Phase 12 | Pending |
| CHAIN-07 | Phase 12 | Pending |
| CHAIN-08 | Phase 13 | Pending |
| CHAIN-09 | Phase 13 | Pending |
| DECK-01 | Phase 14 | Pending |
| DECK-02 | Phase 14 | Pending |
| DECK-03 | Phase 14 | Pending |
| DECK-04 | Phase 14 | Pending |
| DECK-05 | Phase 14 | Pending |
| DECK-06 | Phase 14 | Pending |
| DECK-07 | Phase 14 | Pending |
| DECK-08 | Phase 14 | Pending |
| APP-01 | Phase 15 | Pending |
| APP-02 | Phase 15 | Pending |
| APP-03 | Phase 15 | Pending |
| APP-04 | Phase 15 | Pending |
| APP-05 | Phase 15 | Pending |
| APP-06 | Phase 15 | Pending |
| EXTRA-01 | Phase 13 | Pending |
| EXTRA-02 | Phase 16 | Pending |
| EXTRA-03 | Phase 16 | Pending |
| EXTRA-04 | Phase 15 | Pending |
| EXEC-01 | Phase 17 | Pending |
| EXEC-02 | Phase 17 | Pending |
| EXEC-03 | Phase 17 | Pending |
| EXEC-04 | Phase 17 | Pending |
| EXEC-05 | Phase 17 | Pending |
| EXEC-06 | Phase 17 | Pending |
| CANARY-01 | Phase 18 | Pending |
| CANARY-02 | Phase 18 | Pending |
| CANARY-03 | Phase 18 | Pending |
| CANARY-04 | Phase 18 | Pending |
| CANARY-05 | Phase 18 | Pending |

**Coverage:**
- v1 requirements: 103 total
- Mapped to phases: 103
- Unmapped: 0 ✓

---
*Requirements defined: 2026-12-12*
*Last updated: 2026-12-12 after roadmap creation (traceability mapped)*
