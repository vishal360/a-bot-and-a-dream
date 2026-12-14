# Roadmap: ALGORY

## Overview

Milestone v1 takes ALGORY from a BTC-only Paper engine with an uncalibrated research gate to a system that is ready for a first live $100 canary. The path runs in dependency order. First the build is stabilized and the Stage A gate is calibrated. Then all Lighter access moves behind a venue interface, the core stops assuming BTC, and every major market is recorded. One deterministic risk manager and kill switch are built for Paper and the venue path, and Stage A is extended to multi-market, pair and funding plans. Agents then come online through a provider-neutral model router, specialist strategy families are screened, and survivors trade in Paper through the full trade chain with reviewers in shadow mode. The command deck, phone app and operator extras follow. The milestone closes with testnet drills and canary readiness. The canary itself is not started in v1.

The v0 roadmap with its numbered items (for example item 76, the drawdown halt) is `docs/BTC_ROADMAP.md`. The target system is described in plain language in `docs/ALGORY_HOW_IT_WORKS.md`. Requirement IDs refer to `.planning/REQUIREMENTS.md`.

**Rules every phase must respect** (from `.planning/PROJECT.md`):

- LLMs only propose and critique. Risk, execution, kill switches, the registry and releases stay deterministic code.
- Every strategy attempt is registered and counted. Holdouts are one-use and sealed. Discontinuous data is never stitched.
- The 18 observer-pinned feed files change only in a deliberate feed release with a fresh acceptance run.
- Releases, resumes and live arming require the operator's Ed25519 signature. Claude never holds that key.
- Only `ResearchTrials` admits scored runs, only `Paper.submit` writes Paper fills, and only `ExecutionCoordinator` allocates nonces. `server.ts` never imports the coordinator.

## Phases

**Phase Numbering:**

- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order.

- [x] **Phase 1: Stabilize and Calibrate** - CI over all suites on Linux and Windows, pinned toolchains, secret scan, session token, and a Stage A gate calibrated to its nominal 5%
- [ ] **Phase 2: Venue Contract and Lighter Adapter** - One `Venue` contract with `LighterVenue` wrapping the existing modules, proven by byte-identical BTC Paper replay
- [ ] **Phase 3: Market-Agnostic Core** - Shared modules stop assuming BTC or market 1, so Paper can trade ETH and SOL
- [ ] **Phase 4: Multi-Market Recording and Dataset Catalog** - 24/7 recording, backfill and a hashed catalog for every market in the frozen set
- [ ] **Phase 5: Unified Multi-Market Risk Manager** - One deterministic risk manager for Paper and the venue path, with cross-market caps, correlation clusters and account rules
- [ ] **Phase 6: Drawdown Halt and Graded Kill Switch** - 30% drawdown halt, per-strategy guards and a four-state kill switch that never auto-resumes
- [ ] **Phase 7: Stage A v2 Multi-Market Evaluation** - Multi-market, pair and funding scoring with joint bootstrap, bias checks and a monotone registry bar
- [ ] **Phase 8: Provider-Neutral Model Router and Spend Cap** - Config-driven LLM routing per agent role, Gemini and OpenAI-compatible adapters, bake-off, fail-closed budget
- [ ] **Phase 9: Live Agent Research Loop and Feedback Ledger** - Agents propose schema-checked hypotheses through the router, Stage A v2 scores them, agents learn from hashed briefs
- [ ] **Phase 10: Regime Analyst and Single-Market Families** - Deterministic regime labels, the family template framework, and trend, mean-reversion, volatility, grid and DCA families screened
- [ ] **Phase 11: Cross-Market, Pairs and Funding Families** - Cross-sectional, pairs/stat-arb, funding carry, funding signal and order-book families screened
- [ ] **Phase 12: Deterministic Paper Trade Chain** - Released strategies trade in Paper through planner, portfolio manager, risk veto and executor, every stage hash-journaled
- [ ] **Phase 13: Shadow Reviewers and Paper Proving Run** - Blind-then-debate reviewers in shadow mode, per-stage attribution, weekly report, and 30+ Paper days for survivors
- [ ] **Phase 14: Command Deck** - Sci-fi 3D deck with a fixed risk strip, live chain graph, heatmaps, charts and kill-switch controls
- [ ] **Phase 15: Phone App and Push Alerts** - Paired PWA with safety-only controls, push notifications and a heartbeat from the watchdog host
- [ ] **Phase 16: Journal Chat and Day Replay** - Cited ask-the-journal chat and tick-by-tick replay of any recorded day
- [ ] **Phase 17: Testnet Execution and Drills** - Testnet execution client passes every failure drill through the shared venue interface and risk manager
- [ ] **Phase 18: Canary Readiness** - Key ceremony, canary mandate, signed arming and readiness checklist verified; canary not started

## Phase Details

### Phase 1: Stabilize and Calibrate

**Goal**: Every push is tested across all four suites on Linux and Windows from a pinned, reproducible environment, the Stage A gate passes no more than 5% of null families, and the operator can stop paper automation from an unsigned local tab while all risk-increasing actions remain protected.
**Depends on**: Nothing (first phase)
**Requirements**: STAB-01, STAB-02, STAB-03, STAB-04, STAB-05, STAB-06, STAB-07, STAB-08
**Success Criteria** (what must be TRUE):

  1. A push runs the root Bun suite, the Workbench suite, the Python unittest suite and the Playwright suite on both a Linux and a Windows CI job, and one failing test blocks merge.
  2. A fresh clone reproduces the research environment with one command from a hashed `uv` lockfile (Python 3.12, `arch==8.0.0`, `duckdb==1.5.6`, `pandas<3`, statsmodels, nautilus_trader), and Bun 1.4.4 is the version in CI, the Dockerfile and the README.
  3. The 3 previously failing Python research tests pass, and the protocol re-pin policy is written down in the repo.
  4. The CI null-calibration job over 200 synthetic null families reports a Stage A false-pass rate at or below 5%, and the cause of the old 14.5–17.5% excess is documented.
  5. A planted test key fails the CI secret scan. With JSON requests, tighten-only kill controls work from any same-origin tab without a session. Reset, enabling, orders and limit changes still require authentication. Cross-origin and non-JSON dashboard requests fail even with a valid session.

**Plans**: 24 plans (16 original plans, 7 cleanup plans implemented, hosted verification pending)
Plans:
**Wave 1**

- [x] 01-01-PLAN.md — Hashed uv research environment (Python 3.12) with arch legitimacy checkpoint
- [x] 01-02-PLAN.md — Fix the two path-alias tests; pin ledger, pin audit test and re-pin policy
- [x] 01-03-PLAN.md — Operator session module and default-deny POST guard in the server
- [x] 01-06-PLAN.md — CI matrix (Linux + Windows, four suites), gitleaks scan, Bun 1.4.4 pins, delete uptill.txt
- [x] 01-07-PLAN.md — Pre-registered null-calibration plan, DGP generators and measurement harness

**Wave 2** *(blocked on Wave 1 completion)*

- [x] 01-04-PLAN.md — Browser token capture and header on every POST, with a static guard
- [x] 01-09-PLAN.md — Measure the real gate on 3 x 200 nulls, diagnose, decide, fix cadence

**Wave 3** *(blocked on Wave 2 completion)*

- [x] 01-05-PLAN.md — Windows launcher and helper scripts carry the token (DPAPI-encrypted, current-user ACL); docs; desktop check records A3
- [x] 01-14-PLAN.md — e2e suite runs the operator-token flow (split from 01-04), smoke spec first

**Wave 4** *(blocked on Wave 3 completion)*

- [x] 01-15-PLAN.md — Conditional: one-time ?bootstrap= exchange if the browser drops the #operator= fragment (A3 failed)

**Wave 5** *(blocked on Wave 4 completion)*

- [x] 01-08-PLAN.md — Push, first CI runs, cross-OS triage to green, failure probe

**Wave 6** *(blocked on Wave 5 completion)*

- [x] 01-10-PLAN.md — Conditional: versioned calibrated gate (stricter conjunctive condition), never-loosen property test, confirmation, escalation halt

**Wave 7** *(blocked on Wave 6 completion)*

- [x] 01-11-PLAN.md — Conditional: frozen-plan inventory and operator approval, then wire the calibrated gate into the Stage A runner and workbench job; record the engine move

**Wave 8** *(blocked on Wave 7 completion)*

- [x] 01-16-PLAN.md — Conditional: sealed Stage A report readers (workbench evidence, brief, review) accept the calibrated verdict

**Wave 9** *(blocked on Wave 8 completion)*

- [x] 01-12-PLAN.md — Null-calibration CI workflow and first successful run

**Wave 10** *(blocked on Wave 9 completion)*

- [x] 01-13-PLAN.md — Branch protection on main via gh, blocked-merge probe PR

**Gap closure after phase review (2026-12-13)**

**Gap Wave 1**

- [x] 01-17-PLAN.md — Digest handoff and real inheritance tests passed. The operator accepted digest isolation for the frozen research Worker.
- [x] 01-20-PLAN.md — Explicit 30 s timeout on all 11 e2e /api/health readiness polls, no retries
- [x] 01-21-PLAN.md — gitleaks hex allowlist scoped to known digest files plus a planted 64-hex self-test; test preloads for 8.3 TEMP; CI long-path TEMP step removed
- [x] 01-22-PLAN.md — Calibration acceptance checks family count and horizon; decision CLI checks horizon and pins; import-closure LF pins and path filter
- [x] 01-23-PLAN.md — Candle-recorder rename retry keeps the original error, with tests; stale uptill.txt doc references

**Gap Wave 2** *(blocked on Gap Wave 1 completion)*

- [x] 01-18-PLAN.md — Launchers hand over only the digest; stop the exact server when Start fails after spawn; launcher guide Bun note
- [x] 01-19-PLAN.md — Tighten-only kill controls (halt, Fleet disable/pause, agent disable/lock) work without a session; e2e: a tab without a session can halt but cannot reset

**Gap Wave 3** *(blocked on Gap Wave 2 completion)*

- [x] 01-24-PLAN.md — gitleaks scan, fast-forward push, Verify terminal green on attempt 1 twice, Null calibration push run green

**Research**: The calibration excess has a confirmed size but an unknown cause. Diagnose it before changing the gate. Research also suggests disabling LangSmith tracing here (not a tracked requirement).
**Handoff notes**: Known issues are listed in `.planning/codebase/CONCERNS.md`. The failing tests are in `collect_lighter_free_depth`, `combine_lighter_depth_archives` (path alias) and `item43_locked_replication` (stale `src/btc-stage-a.ts` pin). CI today runs only `bun run check`.

### Phase 2: Venue Contract and Lighter Adapter

**Goal**: All Lighter access goes through one `Venue` contract, `LighterVenue` is its first implementation, and BTC Paper behaves exactly as before.
**Depends on**: Phase 1
**Requirements**: VENUE-01, VENUE-02, VENUE-03, VENUE-04, VENUE-05, VENUE-06, VENUE-09
**Success Criteria** (what must be TRUE):

  1. A BTC Paper replay through the venue path produces ledger bytes identical to the current path.
  2. The venue conformance suite passes against `LighterVenue` using recorded fixtures, and none of the 18 observer-pinned files differs from its pinned hash.
  3. An execution-client call that returns `unknown` triggers a transaction lookup before any retry, and a test proves that no code outside `ExecutionCoordinator` allocates nonces.
  4. Orders are rounded to each market's price and size precision and minimum quote amount from venue metadata, and a testnet (chain 300) identity cannot be used with a mainnet (chain 304) REST base, or the reverse.

**Plans**: 12 plans in 6 waves

- [x] 02-01-PLAN.md — (wave 1) Record the VENUE-03 parity golden from the current, unmodified Paper code: a sha256 over the canonical serialization of the Paper SQLite tables after 
- [x] 02-02-PLAN.md — (wave 1) Add the Wave 0 guards for pins and server isolation: a committed observer-pin manifest with its test (VENUE-02), and a transitive import-closure test 
- [x] 02-03-PLAN.md — (wave 1) Write the VENUE-04 nonce-ownership guard: an AST test over `src/` (minus `src/web`) and `scripts/` proving that only `ExecutionCoordinator` allocates 
- [x] 02-04-PLAN.md — (wave 1) Build `src/venue-precision.ts`, the exact-integer rounding and metadata-validity module for VENUE-05, test-first. It is pure: no store, no fetch, no c
- [x] 02-05-PLAN.md — (wave 1) Add the two additive hooks that make VENUE-04's unknown-outcome handling possible, per CONTEXT "Resolved after research": the coordinator records the 
- [x] 02-06-PLAN.md — (wave 2) Define the `Venue` contract (VENUE-01) as a types-only module and the venue identity table with fetch guards (VENUE-06).
- [x] 02-07-PLAN.md — (wave 2) Replace Fleet's float sizing (`floorTo`, `Number(min_base_amount)`, `quantity * bestPrice < Number(min_quote_amount)`) with the exact functions in `sr
- [x] 02-08-PLAN.md — (wave 3) Implement `LighterVenue` (VENUE-01, VENUE-02) as a composition of the existing modules, and the reusable conformance suite (VENUE-09) run against main
- [x] 02-09-PLAN.md — (wave 4) Build the optional testnet execution client for VENUE-04 in `src/venue-lighter-execution.ts`, outside the server closure, and add the execution sectio
- [x] 02-10-PLAN.md — (wave 4) Switch Paper to the `Venue` contract (VENUE-01) and prove byte-identical behavior against the golden pinned in plan 02-01 (VENUE-03, ROADMAP success c
- [x] 02-11-PLAN.md — (wave 5) Wire the server to the venue (CONTEXT: "src/server.ts constructs LighterVenue and passes it in"), and guard the two pinned Lighter consumers through c
- [ ] 02-12-PLAN.md — (wave 6) Run the full local gates for Phase 2, scan for secrets, fast-forward `main`, and prove the pushed SHA green on GitHub on the first attempt.
**Research**: Yes. Pin and protocol-version handling, and the parity method for proving no behavior change.
**Handoff notes**: Build our own TypeScript interface. Do not adopt CCXT or a community Lighter SDK, because they own nonces and retries that the coordinator must own. `venue-*` files compose the existing `lighter-*.ts` modules without editing pinned files.

### Phase 3: Market-Agnostic Core

**Goal**: Shared logic no longer assumes BTC or market 1, so Paper, Stage A and risk code can run any market in the set, while BTC evidence modules stay untouched.
**Depends on**: Phase 2
**Requirements**: VENUE-08
**Success Criteria** (what must be TRUE):

  1. A checked-in classification lists each of the roughly 46 modules that hard-code BTC or market 1 as either "BTC evidence, keep" or "shared, generalized".
  2. Paper trades ETH and SOL against live Lighter order books through the venue path, with a separate book and ledger per instrument.
  3. BTC Paper replay is still byte-identical after generalization, and the existing BTC evidence verifiers still pass.
  4. A test fails if a generalized module reintroduces a hard-coded BTC symbol or market ID.

**Plans**: TBD
**Research**: Yes. The BTC-reference audit needs a careful method to separate evidence modules from shared logic.
**Handoff notes**: The recorder in Phase 4 depends on the generalized recording modules, so do those first. Calendar time is the long pole for depth evidence.

### Phase 4: Multi-Market Recording and Dataset Catalog

**Goal**: Every market in the operator's frozen set is recorded 24/7 with labeled gaps, backfilled as far as Lighter allows, and listed in a catalog with continuity verdicts and hashes, without slowing Paper.
**Depends on**: Phase 3
**Requirements**: DATA-01, DATA-02, DATA-03, DATA-04, DATA-05, DATA-06, DATA-07
**Success Criteria** (what must be TRUE):

  1. The market set (BTC, ETH, SOL and up to five more crypto perpetuals chosen by 24h volume and listing history) is frozen in config, and adding an RWA market is refused.
  2. A recorder in its own process on the Azure VM captures depth, trades, 5m and 1h candles, marks and funding for every market in the set, and a forced disconnect appears as a labeled gap that is never stitched.
  3. The dataset catalog lists every recorded and backfilled window per market with a continuity verdict and SHA-256 pin, and a metadata snapshot (tick size, lot size, minimums, status) exists for each recorded day.
  4. An interrupted backfill of candles and funding resumes where it stopped and stays within the 60 requests/minute REST budget.
  5. With the recorder running on all markets, Paper event-loop latency stays inside the documented recorder budget.

**Plans**: TBD
**Handoff notes**: Start this phase as early as possible and leave the recorder running for the rest of the milestone. No 25-hour continuous qualified depth window exists in retained data today. One `orderBookDetails` call returns all perps and one `market_stats/all` subscription covers funding and marks.

### Phase 5: Unified Multi-Market Risk Manager

**Goal**: One deterministic risk manager gates every opening in Paper and on the venue execution path, across all markets, using venue-reported account value, so Paper evidence applies to the canary.
**Depends on**: Phase 3 (Phase 4 for live multi-market books)
**Requirements**: RISK-01, RISK-03, RISK-05, RISK-08, VENUE-07
**Success Criteria** (what must be TRUE):

  1. `Paper.submit` and the venue execution path call the same risk manager, and a test proves an opening rejected on one path is rejected on the other.
  2. The 6% UTC daily-loss latch, 20× per-order and account-wide leverage caps, notional caps and pending-order caps hold across a multi-market Paper book. For example, ETH and SOL orders that together exceed account-wide leverage are refused.
  3. Combined BTC, ETH and SOL exposure above the correlation-cluster limit is refused even when each market is under its own cap.
  4. Loss latches trip from the venue-reported account value including funding. In a fixture where the local estimate and the venue value differ, the venue value decides.
  5. An `AccountRules` set (max daily loss, trailing drawdown, position limits) loaded for an account is enforced by the risk manager.

**Plans**: TBD
**Research**: Yes. The summed-leg margin model for multi-market and pair positions.
**Handoff notes**: Extend the existing `ExecutionCoordinator` limits rather than writing a second risk engine. `VENUE-07` is placed here because the risk manager is what enforces account rules.

### Phase 6: Drawdown Halt and Graded Kill Switch

**Goal**: Losses stop trading at the declared levels, a single strategy can be stopped on its own, and the operator has a four-state kill switch that survives restarts and never resumes by itself.
**Depends on**: Phase 5
**Requirements**: RISK-02, RISK-04, RISK-06, RISK-07, RISK-09
**Success Criteria** (what must be TRUE):

  1. When cash-flow-adjusted equity falls 30% from its peak, openings halt, and only an operator-signed approval resumes them. This closes v0 roadmap item 76.
  2. A strategy that hits its loss or losing-streak guard is paused and cools down while other strategies keep trading.
  3. Each kill-switch state (pause openings, reduce-only, halt, flatten) persists across a process restart, and flatten reports done only after the venue shows the position at zero.
  4. A flatten completes while a load test saturates the regular rate-limit budget, using its reserved share.
  5. After any halt, no timer, restart or code path resumes trading without an explicit operator action.

**Plans**: TBD
**Handoff notes**: Lighter silently drops invalid reduce-only orders, so flatten must verify position from the venue, not from the order response. Write the kill-switch drill design here for reuse in Phase 17.

### Phase 7: Stage A v2 Multi-Market Evaluation

**Goal**: Stage A scores multi-market, pair and funding plans honestly: every market tried counts, uncertainty is joint across markets, legs fill separately, bias checks run first, and the registry's bar never loosens.
**Depends on**: Phase 1 (calibrated gate), Phase 4 (catalog and backfilled data)
**Requirements**: EVAL-01, EVAL-02, EVAL-03, EVAL-04, EVAL-05, EVAL-06, EVAL-07, EVAL-08
**Success Criteria** (what must be TRUE):

  1. A plan declares its market set up front, and the registry counts each market tried as an attempt.
  2. Uncertainty comes from a joint block bootstrap across markets with draws shared between candidate and benchmark, and null calibration on multi-market plans stays at or below 5%.
  3. A pair backtest records one-leg-filled failures, and a funding backtest reports price-plus-funding P&L that matches Lighter's documented worked example for sign and the 8× factor.
  4. Every backtest runs warm-up, look-ahead and data-slice checks before scoring, and a planted look-ahead fixture is rejected.
  5. The registry reports effective and nominal trial counts, rejects an exact-duplicate proposal, never lowers the bar as attempts accumulate, halts a campaign after its declared number of consecutive parks, and refuses a second use of a sealed holdout.

**Plans**: TBD
**Research**: Yes. Joint block bootstrap design across markets.
**Handoff notes**: Can run in parallel with Phases 5 and 6. Builds on the existing Stage A evaluator, bootstrap worker and `ResearchTrials`.

### Phase 8: Provider-Neutral Model Router and Spend Cap

**Goal**: Every agent role reaches an LLM only through a config-driven router with Gemini and OpenAI-compatible adapters, local schema validation and a fail-closed spend cap, so the operator can switch any role's provider at any time without code changes.
**Depends on**: Phase 1
**Requirements**: AGENT-03, AGENT-04, AGENT-09, AGENT-10
**Success Criteria** (what must be TRUE):

  1. Changing a role's provider and model in config (for example the reviewer from Gemini to DeepSeek) takes effect without a code change, and a stub-provider contract test runs every role with no vendor-specific code path.
  2. Every response is validated locally against its Zod schema whichever provider answered, and invalid responses are rejected and counted.
  3. `model bake-off` runs the reviewer benchmark and a fixed research sample against any configured model and reports score, schema-failure rate, latency and cost, and a reviewer model that fails the benchmark cannot take the role.
  4. The spend cap reserves worst-case cost before each call and blocks calls when the monthly budget (default about $10) is exhausted or the provider returns HTTP 402 or 429.
  5. API keys are read only from per-provider environment variables and never appear in config or logs, Gemini calls use structured JSON with explicit `thinkingLevel` and logged `modelVersion`, no `gemini-2.5-*` IDs remain, and the switching runbook (add key, bake off, switch, roll back) is in the docs.

**Plans**: TBD
**Research**: Light. Confirm current provider prices and published model knowledge cutoffs before building rate cards.
**Handoff notes**: No agent role may call a live model before this phase is complete, so no role is ever built against one vendor's API. Keep the hand-written Gemini `fetch` path as the Gemini adapter and do not add `@google/genai` to the root runtime. Only depends on Phase 1, so it can run in parallel with Phases 2–7.

### Phase 9: Live Agent Research Loop and Feedback Ledger

**Goal**: Researcher agents propose structured hypotheses through the model router, every proposal is registered before Stage A v2 scores it, and each agent learns only from quantized, hashed feedback.
**Depends on**: Phase 7, Phase 8
**Requirements**: AGENT-01, AGENT-02, AGENT-05, AGENT-06, AGENT-07, AGENT-08
**Success Criteria** (what must be TRUE):

  1. A research campaign runs end to end on a live model: a Researcher emits a Zod-valid `HypothesisSpec` from a declared family, the registry records the attempt, and Stage A v2 scores it. The existing v0 BTC rule families serve as the pilot.
  2. LLM output that contains strategy code or fails the schema is rejected and never executed.
  3. Every proposal stores provider, model ID, model version and knowledge cutoff, and windows before that cutoff are refused as confirmatory evidence for that proposal.
  4. Prompts contain only typed numeric inputs and reason codes, and prompt-injection fixtures embedded in inputs are ignored.
  5. Each agent's next brief contains its own past proposals, outcomes and rejection reason codes as a quantized, hashed brief with no per-window metrics or holdout data, and Researcher, Reviewer, Designer and Portfolio Adviser runs appear in the agent usage ledger.

**Plans**: TBD
**Handoff notes**: Reuses the existing Agent Workbench roles, durable jobs and usage ledger. Agents never get write access to orders, risk limits, the registry or releases.

### Phase 10: Regime Analyst and Single-Market Families

**Goal**: Every market has a deterministic regime label on every bar, and the single-market families (trend, mean reversion, volatility, bounded grid, bounded DCA) are declared as frozen templates and screened through the research loop.
**Depends on**: Phase 9
**Requirements**: STRAT-14, STRAT-12, STRAT-01, STRAT-02, STRAT-03, STRAT-08, STRAT-09
**Success Criteria** (what must be TRUE):

  1. The regime analyst labels every market each bar as trending, ranging or high-volatility from a versioned, hashed rule set, re-running it on the same data gives identical labels, and a test proves it uses only data available at decision time.
  2. A template that declares a regime filter has that filter counted as part of its attempt, and the regime analyst has no code path that opens, sizes or blocks a trade.
  3. The trend, mean-reversion, volatility, bounded grid and bounded DCA families each have a frozen template, a declared parameter grid, a same-tape price-only control and a count-only opportunity preview against the 25-cycle floor.
  4. Grid and DCA templates refuse any configuration without a hard range or size stop, or with martingale sizing.
  5. Each of the five families has completed at least one registered screening campaign, with its pass and park outcomes in the registry.

**Plans**: TBD
**Handoff notes**: Build the regime analyst first. Families filter on it, and the Phase 13 reviewers receive it as context. `STRAT-12` (template, grid, control, preview) is the framework every later family reuses.

### Phase 11: Cross-Market, Pairs and Funding Families

**Goal**: Families that need several markets, hedged legs, funding or order-book depth are declared and screened with the same frozen-template discipline as the single-market families.
**Depends on**: Phase 10
**Requirements**: STRAT-04, STRAT-05, STRAT-06, STRAT-07, STRAT-10
**Success Criteria** (what must be TRUE):

  1. A cross-sectional momentum and reversal ranking over the major-market basket is declared and screened.
  2. Pairs and stat-arb templates test cointegration with Johansen or Engle-Granger, enforce half-life and breakdown stops, and their backtests include one-leg failures.
  3. Funding carry (hedged with a correlated Lighter perpetual) and funding-signal templates are scored on price plus funding.
  4. The order-book and liquidity-heatmap family is scored only on qualified continuous depth windows, with signal decay measured against the 300 ms taker delay. If no qualified window exists yet, the registry records the family as not yet testable instead of scoring partial data.
  5. Each of the five families has completed at least one screening campaign, or its record states why it could not.

**Plans**: TBD
**Research**: Yes. Perp-perp hedges carry basis risk, Lighter spot availability and collateral rules are unverified, and continuous depth may not exist in time for the order-book family.

### Phase 12: Deterministic Paper Trade Chain

**Goal**: Released strategies trade in Paper through planner, portfolio manager, risk veto and executor as a plain TypeScript state machine, with every stage written to a hash-chained decision journal.
**Depends on**: Phase 6, Phase 10
**Requirements**: CHAIN-01, CHAIN-02, CHAIN-05, CHAIN-06, CHAIN-07, STRAT-11
**Success Criteria** (what must be TRUE):

  1. Only a registered, released strategy can emit a `TradeIntent`, and an intent from an unreleased strategy or from any LLM path is rejected.
  2. Any Paper fill can be traced back to its intent through hash-chained journal records for every stage, and altering one record makes chain verification fail.
  3. The portfolio manager's volatility-targeting overlay sizes concurrent strategies to the declared risk budget.
  4. The executor rejects stale order books and expired intents before submission.
  5. Closes, flatten and kill-switch actions complete with no LLM stage in their path.

**Plans**: TBD
**Handoff notes**: Not LangGraph. The reviewer stage is a pass-through slot here and is filled in Phase 13. Each opening reaches exactly one writer: `Paper.submit` in Paper.

### Phase 13: Shadow Reviewers and Paper Proving Run

**Goal**: Context and skeptic reviewers judge every opening blind, then debate, in shadow mode, while released survivors build at least 30 days of Paper evidence that is reported weekly without LLM calls.
**Depends on**: Phase 8, Phase 11, Phase 12
**Requirements**: CHAIN-03, CHAIN-04, CHAIN-08, CHAIN-09, STRAT-13, EXTRA-01
**Success Criteria** (what must be TRUE):

  1. Each reviewer's first-round judgment is recorded before it sees the other reviewers, then the debate is recorded. Reviewers receive the regime label as context, and their shadow allow, shrink and block decisions are scored by the shadow-veto comparator with counterfactual P&L.
  2. Reviewer decisions block trades only after an operator-signed release backed by shadow evidence of improved paired P&L. Without that release they stay shadow-only.
  3. When the LLM budget is exhausted, new openings are blocked rather than passed through unreviewed.
  4. P&L, fees, funding and slippage are attributed per strategy and per stage, and a weekly evidence report (per-strategy P&L, vetoes and reasons, near-misses, attempts spent, LLM spend) is generated with no LLM calls.
  5. Every family has finished screening, and each survivor has run at least 30 days in Paper through the full chain. The target is three survivors. If fewer survive, the record states why and no gate was lowered.

**Plans**: TBD
**Handoff notes**: Most of this phase is elapsed Paper time. Phases 14–17 can proceed while the 30-day run continues. Survivors enter Paper only by operator-signed release.

### Phase 14: Command Deck

**Goal**: The operator watches and controls ALGORY from a sci-fi command deck in which the risk state is always readable.
**Depends on**: Phase 6, Phase 12
**Requirements**: DECK-01, DECK-02, DECK-03, DECK-04, DECK-05, DECK-06, DECK-07, DECK-08
**Success Criteria** (what must be TRUE):

  1. The deck opens to a three.js / React Three Fiber scene with bloom, and a fixed, non-animated, high-contrast risk strip (kill-switch state, drawdown, daily loss, open exposure, data age) stays visible above every effect.
  2. A React Flow graph shows each decision and veto moving through planner, reviewers, portfolio manager, risk manager and executor as it happens.
  3. A per-market WebGL order-book and liquidity heatmap and streaming charts of prices, equity, per-strategy P&L and funding update live, with recorder gaps marked.
  4. After a dropped connection, the deck resumes its single multiplexed SSE stream without losing any decision, risk or halt event.
  5. Playwright tests prove that stale data is flagged, the risk strip stays visible and 20 Hz updates stay within the documented frame budget, and the kill-switch controls require confirmation while nothing on the deck opens or resumes trading without a signed approval.

**Plans**: TBD
**UI hint**: yes
**Handoff notes**: The SSE stream and risk strip can be started as soon as Phase 6 lands, so the deck shell shows real events early. Pin React to 19.3.x for the R3F peer range.

### Phase 15: Phone App and Push Alerts

**Goal**: The operator can monitor and stop ALGORY from a paired phone, and is alerted to every safety event even when the trading host is down.
**Depends on**: Phase 14
**Requirements**: APP-01, APP-02, APP-03, APP-04, APP-05, APP-06, EXTRA-04
**Success Criteria** (what must be TRUE):

  1. The operator installs ALGORY as a PWA on Android and iPhone from the deck, an unpaired device shows nothing, and revoking its device token cuts access.
  2. Push notifications arrive for halts and kill-switch changes, approaching drawdown and the daily-loss latch, stale data and recorder or watchdog loss, strategy releases and survivors, LLM budget exhaustion, and canary readiness.
  3. With the trading server stopped, a heartbeat alert reaches the phone from the separate watchdog host.
  4. From the phone the operator can pause, set reduce-only, halt or flatten, and can pause a Paper strategy or tighten its limits. Opening positions, resuming, unpausing or loosening limits from the phone is refused and needs a signed desktop approval.
  5. The phone shows a read-only view of positions, P&L, the risk strip, agent activity and recent decisions.

**Plans**: TBD
**UI hint**: yes

### Phase 16: Journal Chat and Day Replay

**Goal**: The operator can ask why something happened and get answers cited from the decision journal, and can replay any recorded day tick by tick.
**Depends on**: Phase 14, Phase 15
**Requirements**: EXTRA-02, EXTRA-03
**Success Criteria** (what must be TRUE):

  1. Asking "why was this trade vetoed?" in the deck or the app returns an answer that cites decision-journal records, and an answer without citations is refused.
  2. Chat calls go through the model router and spend cap, and when the budget is exhausted the chat declines instead of overspending.
  3. The operator picks any recorded day and replays order books, strategy intents, agent decisions and the veto chain tick by tick, with recorder gaps marked rather than filled in.

**Plans**: TBD
**UI hint**: yes

### Phase 17: Testnet Execution and Drills

**Goal**: The Lighter testnet execution client passes every failure drill end to end through the same venue interface and risk manager that Paper uses.
**Depends on**: Phase 6, Phase 12
**Requirements**: EXEC-01, EXEC-02, EXEC-03, EXEC-04, EXEC-05, EXEC-06
**Success Criteria** (what must be TRUE):

  1. A testnet (chain 300) execution client using the pinned official WASM signer places, cancels, fills, reconciles and flattens orders through the venue interface and the shared risk manager.
  2. Drills pass for restart mid-order, the 16 unconfirmed-nonce window, a silent reduce-only drop, ambiguous sends, a one-leg pair failure, a saturated rate limit and a queued slow taker.
  3. Continuous reconciliation halts openings when a seeded, unexplained difference appears between local and venue orders, fills or positions.
  4. A venue-side scheduled cancel-all stays armed while trading, confirmed by querying the venue.
  5. Trading, flatten and read-only workloads use separate API keys, and a write attempted with the recorder, deck, app or agent key is refused.

**Plans**: TBD
**Research**: Yes. Standard-account cancel rate limits, error codes 71002 and 71003, and Schnorr versus ECDSA key status need measuring on testnet.
**Handoff notes**: Mainnet stays locked out of the coordinator. The `lighter-go` WASM signer is pinned by SHA-256 and its offline vectors re-run on every bump.

### Phase 18: Canary Readiness

**Goal**: Everything needed to arm a $100 canary is configured, rehearsed and verified, and arming stays an operator-only signed act. The canary is not started in v1.
**Depends on**: Phase 13, Phase 15, Phase 17
**Requirements**: CANARY-01, CANARY-02, CANARY-03, CANARY-04, CANARY-05
**Success Criteria** (what must be TRUE):

  1. The key ceremony (dedicated $100 sub-account, official signer only, L1-signed key restrictions for market whitelist, IP allowlist and expiry) is documented and has been rehearsed on testnet.
  2. The canary mandate ($100 capital, $30 hard loss latch, 6% daily stop, BTC/ETH/SOL only, released strategies only) is loaded and enforced by the risk manager, and a dry-run intent outside the mandate is refused.
  3. Arming requires the operator's Ed25519-signed release, and an unsigned arm attempt is refused.
  4. The readiness checklist reports pass or fail for: all drills passing, clean reconciliation, the watchdog alert reaching the phone, a verified restore, and at least one strategy with 30+ Paper days through the chain.
  5. A Paper twin receives the same intents as the execution path, and a daily live-versus-Paper comparison is produced from a testnet dry run.

**Plans**: TBD
**Handoff notes**: Starting the canary is a separate operator decision after this milestone (v2 requirement V2-LIVE-01).

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → ... → 18. Decimal insertions run between their surrounding integers.

Parallel opportunities (dependencies allow them): Phase 7 alongside Phases 5–6; Phase 8 any time after Phase 1; Phases 14–17 during the Phase 13 30-day Paper run.

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Stabilize and Calibrate | 24/24 | Complete | 2026-12-13 |
| 2. Venue Contract and Lighter Adapter | 11/12 | In Progress|  |
| 3. Market-Agnostic Core | 0/TBD | Not started | - |
| 4. Multi-Market Recording and Dataset Catalog | 0/TBD | Not started | - |
| 5. Unified Multi-Market Risk Manager | 0/TBD | Not started | - |
| 6. Drawdown Halt and Graded Kill Switch | 0/TBD | Not started | - |
| 7. Stage A v2 Multi-Market Evaluation | 0/TBD | Not started | - |
| 8. Provider-Neutral Model Router and Spend Cap | 0/TBD | Not started | - |
| 9. Live Agent Research Loop and Feedback Ledger | 0/TBD | Not started | - |
| 10. Regime Analyst and Single-Market Families | 0/TBD | Not started | - |
| 11. Cross-Market, Pairs and Funding Families | 0/TBD | Not started | - |
| 12. Deterministic Paper Trade Chain | 0/TBD | Not started | - |
| 13. Shadow Reviewers and Paper Proving Run | 0/TBD | Not started | - |
| 14. Command Deck | 0/TBD | Not started | - |
| 15. Phone App and Push Alerts | 0/TBD | Not started | - |
| 16. Journal Chat and Day Replay | 0/TBD | Not started | - |
| 17. Testnet Execution and Drills | 0/TBD | Not started | - |
| 18. Canary Readiness | 0/TBD | Not started | - |
