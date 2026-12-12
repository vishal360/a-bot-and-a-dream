# Project Research Summary

**Project:** ALGORY
**Domain:** Single-operator automated trading terminal for Lighter perpetuals. LLM agents propose and critique; deterministic code scores, sizes, vetoes and executes. Brownfield.
**Researched:** 2026-12-12
**Confidence:** MEDIUM-HIGH

## Executive Summary

ALGORY is an execution engine with an evidence-discipline layer and LLM agents on top. Execution engines (Freqtrade, Hummingbot, NautilusTrader) have mature kill switches, reconciliation and alerting, but none counts strategy attempts. LLM trading frameworks (TradingAgents, ai-hedge-fund) have role structure and debate, but none places real orders, and their results rarely survive leakage and multiplicity checks. The research supports the existing design:

- Agents emit frozen, declarative hypotheses.
- The registry counts every attempt.
- Stage A scores deterministically.
- A deterministic risk manager has the final veto.
- LLMs may only block or shrink a trade, never create, enlarge or re-price one.

Recommended approach: build in dependency order and treat calendar time as a constraint.

1. Stabilize CI and fix the Stage A gate. It currently passes 14.5% to 17.5% of null families against a nominal 5%.
2. Add our own TypeScript `Venue` interface that wraps the hash-pinned Lighter modules without editing them.
3. Start the multi-market recorder immediately. Depth evidence only accumulates in real time, and no 25-hour continuous qualified depth window exists today.
4. Build one unified deterministic risk manager shared by Paper and the venue path.
5. Then build the Gemini research loop, the specialist families, the Paper trade chain (reviewer in shadow first), the command deck, and finally testnet drills and canary readiness.

Stack additions are small: Zod 4, statsmodels, three.js/R3F, React Flow, uPlot, zustand, plus pinned Python 3.12 dependencies.

Main risks:

- **Adaptive search.** The feedback loop makes the search adaptive, so attempt counting understates effort. Feed back only quantized outcomes and keep the acceptance bar monotone.
- **Multi-market multiplicity.** Testing more markets multiplies attempts, not samples. Plans must declare market sets and use a joint block bootstrap.
- **LLM look-ahead.** Gemini has memorized pre-cutoff history. Tag every proposal with model ID and cutoff.
- **Kill switch and keys.** The kill switch can fail on the rate-limit budget it needs. Signer and API keys are the largest loss path: a $15.5M drain on 2026-11-16 came from a custom signer.
- **Command deck.** The deck can hide risk state, so a fixed non-animated risk strip is required.

## Key Findings

### Recommended Stack (STACK.md)

- Our own `Venue` interface. No CCXT and no community Lighter SDK, because they own nonces and retries that the coordinator must own.
- `lighter-go` WASM signer v1.0.16, pinned by SHA-256, with offline vectors re-run on every bump.
- Keep the hand-written Gemini `fetch` path and add `responseJsonSchema` generated from `zod` 4.6.7. Do not add `@google/genai` to the root runtime.
- Default model `gemini-3.5-flash-lite`. About 1,800 calls per month fit in $10. `gemini-3.8-flash` doubles in price on 2027-01-01. Retire the deprecated `gemini-2.5-*` references, which silently reroute.
- `statsmodels` 0.15.0. Keep `arch==8.0.0`, because version 9 changes the `SPA` and `StepM` defaults.
- Python 3.12, `duckdb==1.5.6`, `pandas<3`, locked with `uv` and hashes. DuckDB 2.0 and pandas 3 are silent-break upgrades, and the unpinned install pulls them today.
- Deck: three 0.187, R3F 9.8.2, postprocessing, `@xyflow/react` 13.1, uPlot, vendored lightweight-charts, zustand 5, motion. Pin React to 19.3.x for the R3F peer range.
- Push: Bun `Bun.serve` WebSocket and SSE.
- Lighter API facts: one `orderBookDetails` call returns all 256 perps, and one `market_stats/all` subscription covers funding and marks. REST is limited to 60 requests per minute.

### Expected Features (FEATURES.md)

**Must have (table stakes):**

- CI and dependency pinning.
- Venue interface.
- Multi-market recording with metadata.
- Unified risk manager, including the 30% drawdown halt, a per-strategy loss guard and cooldown.
- Graded, restart-persistent kill switch: pause, reduce-only, halt, and flatten with position verification. Lighter silently drops invalid reduce-only orders.
- Live reconciliation, heartbeat alerting, and a fail-closed LLM spend cap.
- Backtests with costs, funding and bias checks.

**Differentiators:**

- An attempt-counted funnel across agents and markets.
- Declared rule families, so leakage cannot be expressed.
- Model-cutoff tagging.
- Monotone authority: LLMs can only subtract.
- A shadow veto with counterfactual P&L.
- Structured, hashed feedback instead of vector memory.
- Debate and veto visualization.
- Specialist families. Indicators and bounded grid/DCA are cheapest, then pairs/stat-arb, then funding carry (perp-perp first).

**Defer:**

- The order-book/heatmap signal specialist. Build the heatmap view now, not the signals.
- An active (non-shadow) LLM veto, gated on evidence.
- A Claude reviewer.
- Cross-venue funding arbitrage.
- News and sentiment agents.
- Scaling above $100.
- Prop-firm and forex accounts.

**Refuse:**

- LLM-placed orders.
- Opaque memory.
- Unbounded optimizers.
- Persona agents.
- Martingale grids without a range stop.
- Remote open or resume commands.
- Auto-resume.
- Visuals that hide safety state.

### Architecture Approach (ARCHITECTURE.md)

- `venue-*` files compose the existing pinned `lighter-*.ts` modules. A BTC parity test and journal replay prove there is no behavior change.
- Every opening order is a `TradeIntent` that reaches exactly one writer: `Paper.submit` in Paper, or `ExecutionCoordinator` for testnet. Only the coordinator allocates nonces, and `server.ts` never imports it.
- The trade chain is a plain TypeScript state machine, not LangGraph. Each stage writes a durable row to an extended, hash-chained `decision_journal`.
- Registered deterministic strategies originate intents. The LLM reviewer can only object.
- One SSE stream with a durable outbox feeds the deck.
- Components:
  - Venue contract and LighterVenue, with a conformance suite.
  - MarketRecorder and DatasetCatalog.
  - Stage A v2 and ResearchTrials.
  - Research loop and FeedbackLedger.
  - Trade chain.
  - EventHub, SSE and deck.
  - ExecutionClient for testnet.

### Critical Pitfalls (PITFALLS.md, 18 total)

1. **P1 and P2: adaptive undercounting and an uncalibrated gate.**
   - Fix null calibration to at or below 5% first.
   - Feed back only pass, park and reason codes.
   - Keep the acceptance bar monotone and reject duplicates.
   - Halt a campaign after K consecutive parks.
2. **P3 and P8: multi-market multiplicity and survivorship.**
   - Plans declare their market sets.
   - Use a joint block bootstrap.
   - Take daily point-in-time metadata snapshots and use the AWS Open Data bucket for listing dates.
3. **P4, P5 and P7: LLM look-ahead, LLM text treated as evidence, prompt injection.**
   - Store model ID and cutoff with every proposal.
   - Schema-reject numeric claims in LLM output.
   - Give agents only typed inputs and reason codes.
4. **P12: venue interface.**
   - Expose an explicit `unknown` outcome that forces a transaction lookup before any retry.
   - Never edit pinned files.
   - Verify behavior with journal replay.
5. **P13, P14 and P15: kill switch, reconciliation drift, keys.**
   - Use separate keys for each workload.
   - Keep a scheduled cancel-all armed.
   - Reserve rate-limit budget for flatten.
   - Compute loss latches from venue account value.
   - Use a restricted, dedicated $100 sub-account and only the official signer.
   - Add a session token to `server.ts`.
6. **P9 and P10: pair legs and funding errors.**
   - Simulate each leg separately, including one-leg fills.
   - Score funding strategies on price plus funding.
   - Test the 8x factor and the sign against the worked example in the Lighter docs.
7. **P17 and P18: a deck that hides risk state, and RWA markets.**
   - Add a fixed risk strip that shows data age, tested in Playwright.
   - Restrict this milestone to crypto perps.

## Implications for Roadmap

Suggested 9 phases:

1. **Stabilize and Calibrate.**
   - CI over Bun, Workbench, Python and Playwright, with a Windows leg.
   - Fix the 3 failing Python tests.
   - Pin Bun 1.4.4 and Python 3.12 with a `uv` lockfile.
   - Run null calibration in CI.
   - Add a secret scan and a `server.ts` session token.
   - Disable LangSmith tracing.
   - Avoids P2.
2. **Venue Interface (Lighter first).**
   - `venue.ts`, a `venue-lighter.ts` wrapper and a conformance suite.
   - A BTC parity test.
   - An audit of the roughly 46 files that assume BTC or a fixed market ID.
   - An `AccountRules` slot.
   - Avoids P12.
3. **Multi-Market Data.**
   - A recorder in its own process.
   - Daily metadata snapshots and a DatasetCatalog.
   - A crypto-perp filter, plus gap and resync handling.
   - The EventHub and SSE skeleton, built in parallel.
   - Start early, because calendar time is the long pole.
   - Avoids P8 and P18.
4. **Multi-Market Risk, Paper and Stage A v2.**
   - One risk manager for the Paper and venue paths, with the 30% drawdown halt.
   - A graded, persisted kill switch and per-strategy protections.
   - Per-instrument books.
   - A joint block bootstrap.
   - Leg-level fill simulation and a funding unit convention.
   - Avoids P3, P9, P10 and P14.
5. **Live Agent Loop and Feedback.**
   - A Zod-validated `HypothesisSpec`.
   - A reservation-based spend cap set below the provider cap, failing closed on 402 and 429.
   - Model ID and cutoff tagging.
   - A campaign attempt census and a monotone acceptance bar.
   - FeedbackLedger briefs.
   - Prompt-injection fixtures.
   - Avoids P1, P4, P5, P7 and P16.
6. **Specialist Families.**
   - Indicators and bounded grid/DCA first, then pairs/stat-arb and perp-perp funding carry.
   - Warm-up and slice checks.
   - The order-book family stays recording-only.
   - Several strategies released to Paper by signed release.
   - Avoids P9, P10 and P11.
7. **Paper Trade Chain.**
   - Planner.
   - Reviewer in shadow mode, with a blind first round.
   - Deterministic portfolio manager and risk veto.
   - Executor with TTL and stale-book checks.
   - A per-stage, hash-chained journal and per-strategy attribution.
   - Avoids P5 and P6.
8. **Command Deck.**
   - A fixed, non-animated risk strip.
   - An R3F scene, a React Flow decision chain, and a heatmap view with gap markers.
   - uPlot panels.
   - Playwright tests for stale data and 20 Hz performance.
   - A thin shell can start as soon as the EventHub exists.
   - Avoids P17.
9. **Testnet Drills and Canary Readiness.**
   - An ExecutionClient through the venue interface.
   - Drills:
     - Order, cancel, fill, reconcile, flatten and restart.
     - The 16-nonce window and the silent reduce-only drop.
     - Ambiguous sends and one-leg failure.
     - A saturated rate limit and a queued slow taker.
   - Continuous reconciliation, the key ceremony and an armed scheduled cancel-all.
   - Heartbeat alerting, plus signed release and resume.
   - Avoids P13, P14 and P15.

**Ordering rationale:**

- Phases 1–4 are foundations.
- The recorder starts in Phase 3 and keeps running.
- The risk manager is unified in Phase 4 so Paper evidence transfers to the canary.
- The research loop follows gate calibration and Stage A v2.
- The deck comes late so it shows real chain events.
- Write the kill-switch and one-leg drill designs during Phases 4 and 7.

**Phases that need `--research-phase`:**

- Phase 2: BTC-reference audit, pin and protocol-version handling, and the parity method.
- Phase 4: joint bootstrap design and the summed-leg margin model.
- Phase 6: pairs and funding. Lighter spot and collateral rules are unverified, and perp-perp hedges carry basis risk.
- Phase 9: Standard-account cancel rate limits, error codes 71002 and 71003, and Schnorr versus ECDSA key status all need testnet measurement.

**Phases that follow standard patterns and can skip research:**

- Phase 1: CI, pinning and `uv`.
- Phase 3: Lighter's limits are documented. The risk there is operational.
- Phase 5: Gemini structured output, pricing and caps are documented.
- Phase 8: a bundle-size and WebGL performance spike is enough.

## Confidence Assessment

| Area | Confidence | Notes |
|------|------------|-------|
| Stack | MEDIUM-HIGH | Versions checked live on 2026-12-12; Lighter metadata from the live endpoint; `@google/genai` retry detail MEDIUM |
| Features | MEDIUM | Safety and backtest-integrity HIGH; multi-agent role behavior MEDIUM; specialist edge on Lighter LOW |
| Architecture | MEDIUM-HIGH | Venue patterns verified against Nautilus, Hummingbot, CCXT and Lighter docs; chain placement is design judgment; Bybit and prop-firm detail LOW |
| Pitfalls | MEDIUM | Lighter mechanics HIGH; LLM failure modes from agreeing preprints MEDIUM; some Standard-account behavior ambiguous |

**Overall confidence:** MEDIUM-HIGH

### Gaps to Address

- **Specialist edge.** No evidence yet that any family has an edge, so "several strategies proven in Paper" may not be achievable. Do not lower gates to hit the count.
- **Gate calibration.** The 14.5% to 17.5% false-pass rate is confirmed, but its cause is not. Diagnose it in Phase 1.
- **Testnet measurements.** Cancel rate limits and the key-restriction error codes need measuring on testnet.
- **Lighter spot.** Availability and collateral rules for funding carry are unverified.
- **Continuous depth.** The order-book family likely falls outside this milestone.
- **Gemini budget.** About $10 a month buys roughly 490 `gemini-3.8-flash` calls after 2027-01-01. Gate reviewer calls to released strategies only. Confirm how Pro credits work: they apply to the primary account only and are drawn only while the paid balance is above $0.
- **Model cutoffs.** Look up the published cutoff dates when Phase 5 starts.
- **Future venues.** Bybit and prop-firm details are LOW confidence. Only the `AccountRules` slot and the capability map are in scope.

## Sources

### Primary (HIGH confidence)
- Lighter docs and live mainnet `orderBookDetails`; NautilusTrader, Hummingbot, CCXT and Freqtrade docs; npm and PyPI registry checks; Google Gemini pricing and structured-output docs.

### Secondary (MEDIUM confidence)
- arXiv 2608.27734, 2412.20138, 2611.14539, 2504.14765, 2601.13770, 2610.26438, 2609.19705, 2605.00914, 2608.00243; TradingAgents and ai-hedge-fund repos; Alpha Arena coverage.

### Tertiary (LOW confidence)
- Bybit and prop-firm notes (training data); Jesse and FinRobot snippets; November 2026 news on Lighter API-key IP allowlists (verify on testnet).

---
*Research completed: 2026-12-12*
*Ready for roadmap: yes*
