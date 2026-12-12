# Feature Research

**Domain:** Single-operator automated trading terminal for Lighter perpetuals, with LLM agents that propose and critique while deterministic code scores, sizes, vetoes and executes
**Researched:** 2026-12-12
**Confidence:** MEDIUM overall. Execution-safety and backtest-integrity features are HIGH (official Freqtrade and NautilusTrader docs, Lighter docs). Multi-agent role behavior is MEDIUM (TradingAgents paper and forks; both reference LLM repos have since changed shape). Specialist-strategy edge on Lighter is LOW until Stage A says otherwise.

## Framing

The comparable products split into two groups that solve different halves of ALGORY's problem:

- **Execution engines** (Freqtrade, Hummingbot, Jesse, NautilusTrader) have mature kill switches, protections, reconciliation, alerting and backtesting. None of them treats strategy discovery as a multiple-testing problem. Freqtrade hyperopt and Jesse optimize search parameters without counting attempts against the result.
- **LLM agent frameworks** (TradingAgents, ai-hedge-fund, FinRobot) have rich role structures and debate. None of them executes real orders, and their published results rarely survive leakage and multiplicity checks.

Both reference LLM repos have moved away from the trading pipeline that made them famous. TradingAgents 1.0.0 (2026-11-24) is now a research terminal with four specialist agents (Equity, Macro, Quant, Risk) and states that it "does not place trades." ai-hedge-fund now offers paper trading with a hash-chained ledger, an approval step before execution and a kill switch, and still "does not actually make any trades." The planner, bull/bear debate, trader, risk debate and portfolio manager chain survives in the TradingAgents paper (arXiv 2412.20138) and in forks.

ALGORY's table stakes therefore come mostly from the execution engines. Its differentiators come from combining the LLM role structure with evidence discipline that neither group has.

Several requirement-level facts surfaced during research:

1. **The per-trade LLM debate will not fit the budget unless the planner fires rarely.** A TradingAgents-style decision uses roughly 10 to 15 model calls: 4 analysts, N bull/bear rounds, a research manager, the trader, 3 risk debaters and the portfolio manager. On a ~$10/month cap this works only for strategies that signal a few times a day across all markets. This is an estimate from the published role count, not a measured cost.
2. **Funding-rate arbitrage on Lighter alone differs from the textbook cross-exchange trade.** Lighter pays funding hourly. When the premium sits near zero, the rate defaults to InterestRate/8, which is 1 bp per 8 hours with longs paying shorts. It is clamped at 0.5%/hour for most markets (docs.lighter.xyz/trading/funding). Without a second venue, the hedge has to be Lighter spot or a correlated Lighter perp. Lighter spot is new and its market list is unverified.
3. **Lighter silently drops a reduce-only order that would open a position** (NautilusTrader Lighter adapter docs). It also allows only 16 unconfirmed consecutive nonces per API key. Flatten and kill-switch features must verify the resulting position and must not trust order acknowledgement alone.
4. **NautilusTrader (Rust adapter) and Hummingbot (v2.15.0 connector, June 2026) both now support Lighter.** They are useful reference implementations for the venue interface and testnet drills.

## Feature Landscape

"Status" means what ALGORY already has, taken from `.planning/PROJECT.md` (Validated list) and `.planning/codebase/ARCHITECTURE.md`.

### Table Stakes (Users Expect These)

These are features without which a single operator cannot safely leave the bot running. Every mature engine has them.

| Feature | Why Expected | Complexity | Status / Notes |
|---------|--------------|------------|----------------|
| **Graded kill switch: pause entries, reduce-only, halt (cancel-only), flatten** | Freqtrade has `/stopentry` (no new trades, exits still managed), `/stop` and `/forceexit all`. NautilusTrader has the ACTIVE, REDUCING and HALTED trading states. A single on/off switch forces the operator to choose between "keep risking" and "dump everything at market." | MEDIUM | Partial. Halts, latches and cancel-only recovery exist. Missing: an explicit REDUCING state and a flatten that checks the resulting position (Lighter drops invalid reduce-only orders silently). Halt state must survive restart. Freqtrade's pause is lost on restart, which ALGORY should not copy. |
| **Account-level protections: daily loss stop, peak-to-trough drawdown halt** | Freqtrade MaxDrawdown has an "equity" mode, recommended for new setups, that measures peak-to-trough equity drawdown. Every engine has a daily stop. | LOW | Daily 6% latch exists. The 30% drawdown halt (roadmap 76) is in Active. Measure it on cash-flow-adjusted equity, consistent with the daily latch. |
| **Per-strategy and per-market protections: consecutive-loss guard, cooldown after exit, low-profit lock** | Freqtrade ships StoplossGuard (N losing stops in a window locks trading, optionally per pair or side), CooldownPeriod (no re-entry for a set time after an exit) and LowProfitPairs (locks a pair whose recent profit is below a threshold). Without them, a broken strategy keeps firing until the account-level stop trips. | LOW–MEDIUM | Missing as named features. The Fleet equity brake and feed-health guard are related. Must run in Stage A and Paper too. Freqtrade runs protections in backtests only with `--enable-protections`, and a mismatch there makes backtest and live behave differently. |
| **Startup and continuous reconciliation of orders, fills, positions and balances** | NautilusTrader reconciles before any strategy starts and aborts startup if reconciliation fails. It deduplicates fills by `trade_id` across the stream and polling, and never resends a send with an unknown outcome. | HIGH | Partial. Durable nonce fencing and cancel-only recovery exist in the coordinator, and Paper has restart recovery. Live reconciliation against Lighter account state through the venue interface is new and is a testnet-drill prerequisite. |
| **Out-of-band alerting with a dead-man heartbeat** | Freqtrade and Hummingbot use Telegram for fills, halts and errors. An unattended canary needs alerts that still arrive when the main host is down. | LOW | Mostly exists: watchdog with separate-host delivery and a Telegram outbox. Add a heartbeat whose absence raises an alert, plus alert coverage for every halt reason and every reconciliation mismatch. |
| **Paper mode on the same code path as live** | Freqtrade dry-run and Jesse paper trade let strategies prove themselves without money. A different code path makes Paper results meaningless. | MEDIUM | Paper exists, but the execution coordinator is standalone and not connected to `server.ts`. The trade chain needs one risk manager shared by Paper and the venue path (see Dependencies). |
| **Backtesting with fees, slippage, funding and cost stress** | Every engine has it. LLM-trading papers often skip costs: an audit of 91 papers (arXiv 2611.18934) found 51% deduct no trading costs. | MEDIUM | Exists for BTC: Stage A with 2/5/10 bps scenarios and funding. Extending it to many markets and windows is in Active. |
| **Bias detection: lookahead and indicator warm-up** | Freqtrade ships `lookahead-analysis` (compares sliced backtests with a full run) and `recursive-analysis` (indicator values shift with startup-candle count, e.g. EMA and RSI). Specialist agents will emit indicator rules, so this check is needed. | MEDIUM | Partly covered because Stage A evaluates frozen plans on hashed tapes. Add an automatic warm-up and slice-consistency check per candidate rule family. It is cheap insurance against agent-generated rules that read future bars. |
| **Multi-market universe with venue metadata** | Hummingbot, Freqtrade pairlists and Nautilus instruments all key behavior on tick size, lot size, min notional, margin tiers and funding parameters. Pair trading is impossible without a second market. | MEDIUM | Active. Lighter exposes `base_interest_rate`, `funding_clamp_small` and `funding_clamp_big` per market in `orderBookDetails`. Freqtrade-style filters (SpreadFilter, RangeStabilityFilter) are a cheap way to keep illiquid markets out of the universe. |
| **Per-strategy P&L attribution and decision journal** | Freqtrade `/profit`, Hummingbot executor-level P&L and fees in one format, and the Jesse dashboard all report per strategy. The operator must see which strategy earns or loses. | LOW–MEDIUM | Decision journal exists. Add attribution of every fill, fee and funding payment to the strategy, plan hash and trial ID that caused it. |
| **Operator dashboard: positions, P&L, halt status, per-strategy enable/disable, one-click pause and flatten** | FreqUI, Hummingbot Dashboard and the Jesse dashboard all have one. The operator dislikes the current UI. | MEDIUM | Exists in basic form. The command deck rebuild is in Active. Safety state must stay legible (see Anti-Features). |
| **LLM spend cap with a fail-closed fallback** | Any agent system on a paid API needs a hard cap. When the cap or the API fails, the safe outcome is "no new LLM-dependent openings." Deterministic exits and risk keep running. | LOW | Usage ledger and rate cards exist. Wire the cap into the planner and debate path, and test the "Gemini down" path. |
| **Secrets and key separation** | Every engine keeps exchange keys out of strategy code. Hummingbot warns that an exposed API (port 8000) becomes a high-value target once agents or MCP have access. | LOW | Vault and Ed25519 release keys exist. Lighter API key index must be in [4, 254]. Use a dedicated key per environment. |

### Differentiators (Competitive Advantage)

These match ALGORY's Core Value: never fool the operator into risking money on noise. Competitors lack them or do them poorly.

| Feature | Value Proposition | Complexity | Notes |
|---------|-------------------|------------|-------|
| **Attempt-counted hypothesis funnel for agent-generated strategies** | The 2026 study "What survives honest evaluation?" (arXiv 2608.27734) ran LLM strategy discovery with gpt-4.1 and claude-sonnet-5 behind a trial ledger, deflated Sharpe, PBO and bootstrap CIs. Zero LLM-discovered strategies were certified. No competitor counts attempts. Freqtrade hyperopt and Jesse optimize make the problem worse. | Exists (extend) | `ResearchTrials` and Stage A already do this for BTC. The new work is campaign-level counting across specialist agents and markets. Every agent proposal is an attempt, including the ones the agent self-rejects before Stage A. |
| **Leakage made impossible by the action space** | The same paper's main recommendation: agents select from registry-validated, declarative rule families, so lookahead "is inexpressible" and not just discouraged. A planted oracle passed every statistical test, so deflation alone does not catch leakage. | MEDIUM | Matches "agents propose hypotheses from declared families." Keep agents from writing code or free-form features. Specialist agents emit parameters for frozen family templates. |
| **LLM knowledge-cutoff control** | LLM backtests inflate when the test window overlaps model training ("Profit Mirage", arXiv 2510.07920; 98% of the audited papers with such windows don't test after the cutoff). An agent can "remember" that BTC rallied in a given quarter and propose a rule that fits it. | LOW–MEDIUM | Record the model ID and its published training cutoff with every proposal. Holdouts and the Paper phase must fall after the cutoff. Paper results are prospective and therefore clean. Flag any Stage A window that predates the cutoff as "possibly memorized." |
| **Deterministic risk authority with an LLM veto that can only reduce risk** | TradingAgents' risk "team" is three LLM debaters and an LLM portfolio manager, so the final authority is a model. ALGORY's veto can only skip or shrink a trade, never enlarge one. The 20× leverage cap, daily latch and drawdown halt are code. | MEDIUM | Coordinator limits exist. Enforce in the type contract that agent outputs can only lower size or set it to zero. |
| **Shadow veto with counterfactual P&L before any LLM gate goes live** | No competitor measures whether its debate or veto adds value. ALGORY can run the reviewer debate in shadow, record what it would have blocked, and compare paired P&L. | Exists (extend) | The shadow-veto comparator exists for BTC. Extend it to the full trade chain. Promote an LLM gate from shadow only when paired uncertainty shows it helps. Otherwise keep it advisory. |
| **Auditable feedback loop: structured records, not vector memory** | TradingAgents' original design stored LLM-written "reflections" in an embedding store and retrieved them by similarity. FinMem uses layered memory. Both are opaque and drift, and neither can be audited after the fact. ALGORY feeds back structured rows instead: proposal hash, family, parameters, Stage A statistics, reviewer verdict and rejection reason codes. | MEDIUM | Active requirement. Retrieval must be deterministic (e.g. "last N outcomes for this family and market"), and the exact context block given to each call must be hashed and journaled. |
| **Debate and veto visualization in the command deck** | Agent UIs show chat logs. Engine UIs show P&L. None shows "this trade was planned, attacked by the reviewers, sized, vetoed or approved, and why," linked to the evidence. | MEDIUM | Builds on the decision journal and Workbench evidence views. This is where the sci-fi aesthetic is useful: animate the decision pipeline, not the prices. |
| **Operator-signed releases and resumes** | Freqtrade and Hummingbot resume from a chat command. ALGORY requires an Ed25519 signature for release, resume and live arming. | Exists | Keep. Remote commands (Telegram) may only make the system safer (pause, halt, flatten). They may never resume or open. |
| **Cross-sectional strategies over many zero-fee markets** | Zero fees on Standard regular orders make low-turnover pair, stat-arb and basket strategies cheaper on Lighter than on most CEXs. Medium-horizon multi-leg trades are where the fee edge applies. Measured adverse selection of ~3–4 bps p95 still applies to each leg. | HIGH | Needs aligned multi-market recording first. Each leg's cost model must use its own market's depth. Thinner books than BTC will show higher adverse cost. |
| **Funding-carry harvesting on one venue** | Lighter's default positive interest component means shorts are paid about 1 bp per 8 hours when the premium is flat, and extreme premium episodes pay much more (up to the 0.5%/hour clamp). A hedged carry book (short perp, long Lighter spot or a correlated perp) is a plausible medium-horizon edge that does not depend on speed. | MEDIUM–HIGH | LOW confidence on hedge availability: Lighter spot launched recently and its markets are unverified. A perp-perp hedge carries basis risk and needs the pair machinery. Funding history is already recorded. |
| **Prospective live-readiness evidence on testnet** | Nautilus and Hummingbot users run testnet ad hoc. ALGORY can make testnet drills (order, cancel, fill, reconcile, flatten, restart) a signed, repeatable gate before canary. | MEDIUM | Active. Use the Nautilus Lighter adapter's documented edge cases as drill cases: 16-nonce window, rollback of only the latest nonce, ambiguous batches kept for reconciliation and never resent, silent reduce-only drop. |

### Anti-Features (Commonly Requested, Often Problematic)

| Feature | Why Requested | Why Problematic | Alternative |
|---------|---------------|-----------------|-------------|
| **LLM decides and places each trade (Alpha Arena style)** | It looks like the most "agentic" design. Nof1 Alpha Arena Season 1 (Oct–Nov 2025) gave six LLMs $10k each on Hyperliquid perps. | Four of six models lost money. GPT-5 and Gemini 2.5 Pro lost over 60% each. Commentators blamed over-trading and fees, and the run was too short to separate skill from luck. It also breaks the "LLMs never write orders" constraint. | LLMs propose frozen rule plans. Code executes them. The debate gates admission and can only reduce trades. |
| **Opaque self-updating memory (vector store of reflections, prompts rewritten after each trade)** | TradingAgents and FinMem advertise it as "learning from experience." | It updates on single trade outcomes, which fits noise and violates "agents that change live behavior trade-by-trade." It cannot be replayed or audited, and it hides how many effective attempts were made. | Structured feedback rows with deterministic retrieval. Learning happens only through new, attempt-counted hypotheses. |
| **Unbounded parameter optimizer (hyperopt / optimize mode)** | Freqtrade and Jesse ship one. Operators like seeing a better backtest. | Each evaluation is a hidden trial. The 2608.27734 study shows the deflation bar rising with search size: at 10⁴ trials it is about 1.5× the 100-trial bar. Jesse's own docs say optimization won't turn a losing strategy into a winner. | Small, pre-declared parameter grids registered as one campaign, so every grid point counts. |
| **Investor-persona agents (Buffett, Munger, Burry, etc.)** | They are the most visible feature of ai-hedge-fund. | They are equity-fundamentals personas with nothing to say about crypto perp microstructure or funding. They burn budget and add correlated noise to the debate. | Specialist agents defined by strategy family (indicator, pairs, funding, grid/DCA, order book), each with a fixed template and declared parameter space. |
| **News, social and sentiment agents** | They are standard in TradingAgents' analyst team. | Scraping costs and API keys don't fit a $10 budget. Sentiment signals are the most leakage-prone type (arXiv 2309.17322). They are hard to backtest without point-in-time archives, which ALGORY does not record. | Defer. If added later, record point-in-time snapshots first so they can be scored honestly. |
| **Martingale DCA or grids without a range stop** | Grid and DCA bots are popular and look profitable in ranging markets. | Martingale sizing turns a trend into a liquidation. With 20× allowed leverage, a $100 account has little room. | Grid and DCA families with a fixed maximum number of levels, a fixed total notional and a stop beyond the range. Hummingbot's Adaptive Grid Trader stops out beyond its range and runs one grid at a time. The risk manager counts the whole ladder as committed exposure before the first level fills. |
| **Liquidity heatmap as a live discretionary signal** | Heatmap visuals are compelling, and the operator asked for heatmap views. | Resting liquidity is cancellable and spoofable. A heatmap signal can't be tested without long continuous depth recording, and no 25-hour continuous qualified depth window exists yet. | Build the heatmap view for the operator now. Build heatmap-derived signals only as features computed from recorded depth, scored in Stage A like any other family. |
| **Passive market making or sub-second scalping** | Zero maker fees make quoting look free. | Out of scope by decision. 700 ms modeled latency and measured adverse selection dominate, and Lighter's 16-nonce window limits quote churn. | Medium-horizon strategies only. Revisit only with colocated infrastructure and separate evidence. |
| **Remote chat commands that open or resume trading** | Freqtrade `/start` and `/forceenter` are convenient. | A compromised Telegram account or bot token becomes an order-entry channel. It also bypasses Ed25519 authority. | Remote channel limited to read, pause, halt and flatten. Resume requires a signed approval. |
| **Auto-resume after a halt or latch** | It reduces babysitting. | It defeats the purpose of the latch, because the condition that tripped it is usually still present. | Halts persist across restart. Resume needs the operator signature plus a passing reconciliation. |
| **Visual effects that hide safety state** | The JARVIS/Ultron look is a stated requirement. | Animations, low contrast and 3D scenes can bury a halt banner or a stale-feed warning. A dashboard that looks alive while the feed is dead is dangerous. | Keep the aesthetic for agent activity and the debate graph. Halt, latch, drawdown, feed staleness and reconciliation status get a fixed, high-contrast area that is never animated away. Show data age on every live panel. |
| **Multi-user, SaaS, strategy marketplace, copy trading** | Common in commercial bots. | Single operator by design. These add authentication, tenancy and legal surface with no benefit. | None. |
| **Many agent personas debating every signal** | More debaters feel more rigorous. | Cost grows linearly. Same-model debaters are correlated, so more of them add little independent information. Debates can also converge on the most fluent argument. | One planner, 2–3 reviewers with distinct mandates (e.g. "attack costs and liquidity", "attack statistical evidence"), a fixed round limit and structured verdicts. The blind Reviewer benchmark in the Workbench can measure whether reviewers add value. |

## Feature Dependencies

```
CI coverage + dependency pinning
    └──required before──> everything below (regressions would be invisible)

Venue interface (Lighter first)
    ├──requires──> testnet adapter (exists) + Paper feed (exists)
    └──enables──> Multi-market recording & metadata
                       ├──enables──> Multi-market Stage A backtesting
                       │                 └──requires──> campaign-level attempt counting (extend registry)
                       ├──enables──> Pair trading / stat-arb specialist (needs >=2 time-aligned markets)
                       ├──enables──> Funding-carry specialist (needs funding history + hedge market)
                       └──enables──> Risk manager across markets (correlated exposure, per-market caps)

Continuous depth recording (25h+ qualified windows)
    └──required by──> Order-book / heatmap signal specialist
    └──enhances──> Heatmap view in command deck (view can ship earlier on live data)

Live agent research loop (Gemini, spend cap)
    ├──requires──> declared family templates (one per specialist)
    ├──requires──> Stage A deterministic scoring + registry (exist)
    └──enables──> Feedback loop (structured outcomes per agent/family)

Unified deterministic risk manager (one implementation for Paper + venue path)
    └──required by──> Full trade chain in Paper (planner → reviewers → PM → risk veto → executor)
                          ├──requires──> decision journal (exists) extended with per-stage records
                          ├──requires──> shadow-veto comparator extended to the chain
                          └──enables──> Debate/veto visualization in command deck

Graded kill switch (pause / reduce-only / halt / flatten-with-verify)
    ├──requires──> venue interface (flatten must go through it)
    └──required by──> Testnet drills
                          └──requires──> live reconciliation through venue interface
                          └──required by──> Canary readiness ($100 mandate, $30 latch, signed release, unattended alerting)

Drawdown halt (30%) ──required by──> Canary readiness

Unbounded optimizer ──conflicts──> attempt-counted funnel
Opaque agent memory ──conflicts──> auditable feedback loop / registry integrity
LLM order authority ──conflicts──> deterministic risk authority
```

### Dependency Notes

- **The trade chain requires a unified risk manager.** Paper has its own risk path (`paper-risk-days`, opening authorization, BTC policy). The execution coordinator has another (`execution-risk`, account halt), and it is not connected to `server.ts`. If the chain runs on Paper's path, the Paper evidence used to justify the canary would come from different risk code than the canary itself. Merge or adapt them behind one contract before the chain is built.
- **Specialist agents require family templates before agents.** Each specialist is mostly a frozen rule template with a declared parameter space and cost model, plus a prompt. Build the templates and their Stage A scoring first. The LLM part is thin.
- **Pair trading requires time-aligned multi-market tapes.** Candles must share clock evidence across markets. A gap in one leg invalidates the pair window, consistent with the no-stitching rule.
- **Funding carry requires a hedge leg decision.** Perp-vs-spot needs Lighter spot markets and a spot cost model, which are unverified. Perp-vs-perp needs the pair machinery. Both depend on multi-market recording.
- **The order-book signal specialist requires continuous depth.** Retained data has no qualified 25-hour continuous depth window. This specialist should come last, or run as a recording-only lane until enough depth exists.
- **The feedback loop requires registry outcomes.** It only has content once the research loop has produced scored and rejected attempts. Build it after the loop, not before.
- **The command deck enhances everything but blocks nothing.** It can be built in parallel once journal and state APIs are stable. The debate visualization specifically needs the trade-chain journal schema to be settled first.
- **The kill switch must be verified end to end on testnet.** Flatten requires reading the position back after the reduce-only order, because Lighter may drop an invalid reduce-only order silently.

## MVP Definition

For this milestone, "MVP" means canary-ready plus several strategies proven in Paper.

### Launch With (this milestone)

- [ ] CI over all suites with pinned dependencies. Every later feature depends on regressions being visible.
- [ ] Venue interface with Lighter as the first implementation and no behavior change. Multi-market data, flatten and testnet drills all go through it.
- [ ] Major Lighter markets recorded and normalized with per-market metadata (tick, lot, min notional, funding clamps). Required by every cross-sectional specialist and by multi-market risk.
- [ ] Unified deterministic risk manager for Paper and venue paths, including the 30% drawdown halt and per-strategy consecutive-loss and cooldown protections. Without this, Paper evidence doesn't transfer to the canary.
- [ ] Graded kill switch (pause, reduce-only, halt, flatten-with-verify), persistent across restart. This is the minimum an unattended canary needs.
- [ ] Live agent research loop with hard spend cap, fail-closed fallback, model-cutoff tagging and campaign-level attempt counting. This is the engine that produces strategies.
- [ ] Specialist family templates for indicators, pairs/stat-arb, funding carry and bounded grid/DCA. Each must produce frozen, Stage A-scorable plans. Indicators and bounded grid are the cheapest. Pairs and funding need multi-market data.
- [ ] Structured feedback loop. It is cheap once the registry has outcomes, and it is the auditable alternative to agent memory.
- [ ] Full trade chain in Paper with per-stage journal and the reviewer veto in shadow mode first. This is the core product requirement. Shadow mode keeps the LLM gate honest.
- [ ] Command deck with a fixed safety area, per-strategy attribution, the debate and veto pipeline view, and a heatmap view on live data. Requested by the operator, and it makes the chain auditable.
- [ ] Testnet drills (order, cancel, fill, reconcile, flatten, restart) including Lighter nonce and reduce-only edge cases. Gate for canary.
- [ ] Canary readiness: $100 mandate, $30 latch, 6% daily stop, signed release and resume, heartbeat alerting.

### Add After Validation (next milestone)

- [ ] Order-book and liquidity-heatmap signal specialist. Trigger: enough continuous qualified depth windows recorded to give Stage A an honest sample.
- [ ] Promote the LLM reviewer veto from shadow to active. Trigger: shadow paired-P&L shows an improvement with uncertainty excluding zero.
- [ ] Bias-check automation beyond Stage A (Freqtrade-style slice consistency and warm-up sensitivity per family). Trigger: first agent-proposed indicator family that uses long-lookback recursive indicators.
- [ ] Reviewer on a second model provider (Claude). Trigger: blind Reviewer benchmark shows weak Gemini reviews.

### Future Consideration (v2+)

- [ ] Cross-venue funding arbitrage (Lighter vs Hyperliquid or Bybit). Requires a second venue adapter, which is out of scope.
- [ ] News and sentiment agents. Requires point-in-time archiving and more budget.
- [ ] Scaling above $100. Requires repeated prospective live results.
- [ ] Prop-firm and forex venues. Firm rules need review first.

## Feature Prioritization Matrix

| Feature | User Value | Implementation Cost | Priority |
|---------|------------|---------------------|----------|
| CI coverage + pinning | HIGH | LOW | P1 |
| Venue interface | HIGH | MEDIUM | P1 |
| Multi-market recording + metadata | HIGH | MEDIUM | P1 |
| Unified deterministic risk manager | HIGH | HIGH | P1 |
| Graded kill switch with flatten-verify | HIGH | MEDIUM | P1 |
| Drawdown halt + per-strategy protections | HIGH | LOW | P1 |
| Live agent research loop with spend cap | HIGH | MEDIUM | P1 |
| Campaign-level attempt counting across agents/markets | HIGH | MEDIUM | P1 |
| Model-cutoff tagging of proposals | MEDIUM | LOW | P1 |
| Indicator + bounded grid/DCA specialist templates | MEDIUM | MEDIUM | P1 |
| Pairs/stat-arb specialist | MEDIUM | HIGH | P1 |
| Funding-carry specialist | MEDIUM | MEDIUM–HIGH | P1 (perp-perp), P2 (perp-spot pending spot verification) |
| Structured feedback loop | MEDIUM | MEDIUM | P1 |
| Full trade chain in Paper, veto in shadow | HIGH | HIGH | P1 |
| Live reconciliation + testnet drills | HIGH | HIGH | P1 |
| Heartbeat alerting | HIGH | LOW | P1 |
| Command deck: safety area + attribution | HIGH | MEDIUM | P1 |
| Command deck: debate/veto visualization | MEDIUM | MEDIUM | P1 |
| Command deck: heatmap view | MEDIUM | MEDIUM | P2 |
| Order-book/heatmap signal specialist | LOW (now) | HIGH | P3 |
| Active (non-shadow) LLM veto | Unknown | LOW | P3, evidence-gated |

## Competitor Feature Analysis

| Feature | Freqtrade | Hummingbot | Jesse | NautilusTrader | TradingAgents | ai-hedge-fund | ALGORY approach |
|---------|-----------|------------|-------|----------------|---------------|---------------|-----------------|
| Agent roles | None (FreqAI is ML, not agents) | Condor harness: LLM agents act through MCP tools on Hummingbot API, including real trades | MCP access for assistants to run backtests | None | Paper design: analysts, bull/bear debate, trader, 3-way risk debate, PM. v1.0 (Nov 2026): lead agent + Equity/Macro/Quant/Risk specialists, research only | Investor personas + analysis agents; risk manager sets limits, PM decides; approval step before execution | Planner, 2–3 reviewers, deterministic PM sizing, deterministic risk veto, executor. LLM roles can only propose or reduce |
| Who has final authority | Strategy code | Executor/controller code, or the LLM agent in Condor | Strategy code | Strategy code + RiskEngine | LLM portfolio manager | LLM PM, then human approval | Deterministic risk manager + operator signature |
| Memory/learning | None | Agent files | None | None | Paper version: LLM reflections stored and retrieved by similarity (MEDIUM: from forks and training data). v1.0: session resume only | Hash-chained paper ledger as track record | Structured outcome rows, deterministic retrieval, every attempt counted |
| Strategy families | User-written; hyperopt | Executors: Position (triple barrier), Grid, DCA, Arbitrage, TWAP, XEMM; funding-rate-arb script | 300+ indicators, multi-symbol/timeframe routes | Any (event-driven), L2/L3 book data | Equity research | Equity | Declared family templates per specialist, frozen plans |
| Backtest integrity | lookahead-analysis, recursive-analysis; protections only with a flag | Backtesting via dashboard (less emphasis) | Monte Carlo trades, no lookahead in multi-timeframe | High-fidelity event-driven, book replay | Paper shows backtests; leakage not controlled | Backtester vs benchmark | Stage A: frozen plans, cost scenarios, attempt-adjusted confidence, sealed holdouts, model-cutoff tagging |
| Multiple-testing control | None (hyperopt adds trials silently) | None | None (optimize mode) | None | None | None | Core feature |
| Kill switch | `/stopentry`, `/stop`, `/forceexit all`; pause lost on restart | `kill_switch_rate` (LOW confidence: training data), per-executor stop | Not verified | ACTIVE / REDUCING / HALTED trading states | N/A | `h`/`r` kill switch keys | Pause, reduce-only, halt, flatten-with-verify; persistent; signed resume |
| Protections | StoplossGuard, MaxDrawdown (equity mode), LowProfitPairs, CooldownPeriod | Per-executor stops, triple barrier | Risk helpers | Pre-trade checks: precision, notional, reduce-only, rate limits | LLM risk debate | Position limits | Daily 6%, drawdown 30%, leverage 20×, notional/pending caps, per-strategy loss guard + cooldown |
| Reconciliation | `/reload_trade` per trade | Connector-level | Not verified | Startup (aborts on failure) + continuous; dedupe by trade_id; never resend ambiguous | N/A | N/A | Startup + continuous through venue interface; testnet drill gate |
| Lighter support | No (not verified) | Yes, connector in v2.15.0 (June 2026) | Not verified | Yes, official Rust adapter: spot + perps, brackets, 16-nonce window | N/A | N/A | Native; reference the Nautilus adapter's edge cases |
| UI | FreqUI web + Telegram | Dashboard + Condor (Telegram) | Web dashboard | Programmatic | Terminal | Terminal app | Command deck web UI with fixed safety area; Telegram read/pause/halt only |

## Sources

Official docs and repos (HIGH unless noted):
- [TradingAgents repo](https://github.com/TauricResearch/TradingAgents) and [CHANGELOG](https://github.com/TauricResearch/TradingAgents/blob/main/CHANGELOG.md): v1.0.0 on 2026-11-24 is a research terminal that does not place trades
- [TradingAgents paper, arXiv 2412.20138](https://arxiv.org/abs/2412.20138): analyst, bull/bear, trader and risk-team roles. Debate and PM details come from forks such as [TradingAgents-opencode](https://github.com/ijit32/TradingAgents-opencode) and [TradingAgents-astock](https://github.com/simonlin1212/TradingAgents-astock) (MEDIUM)
- [ai-hedge-fund repo](https://github.com/virattt/ai-hedge-fund): paper trading, hash-chained ledger, approval step, kill switch, no real trades
- [Freqtrade plugins (protections, pairlists)](https://www.freqtrade.io/en/stable/plugins/), [Telegram usage](https://www.freqtrade.io/en/stable/telegram-usage/), [lookahead analysis](https://www.freqtrade.io/en/stable/lookahead-analysis/), [recursive analysis](https://www.freqtrade.io/en/2023.9/recursive-analysis/)
- [NautilusTrader execution concepts](https://nautilustrader.io/docs/latest/concepts/execution/), [live/reconciliation concepts](https://nautilustrader.io/docs/latest/concepts/live/), [Lighter integration](https://nautilustrader.io/docs/latest/integrations/lighter/)
- [Hummingbot V2 architecture](https://hummingbot.org/strategies/v2-strategies), [Position Executor](https://hummingbot.org/strategies/v2-strategies/executors/positionexecutor/), [Grid Executor](https://hummingbot.org/strategies/v2-strategies/executors/gridexecutor/), [Condor](https://condor.hummingbot.org/condor-agent/overview), [Adaptive Grid Trader](https://condor.hummingbot.org/examples/adaptive-grid-trader), [June 2026 newsletter (Lighter connector)](https://hummingbot.substack.com/p/hummingbot-newsletter-june-2026) (MEDIUM)
- [Jesse docs](https://docs.jesse.trade/), [optimize mode](https://docs.jesse.trade/docs/optimize/executing-the-optimize-mode) (MEDIUM: site returned 403, so details come from search snippets)
- [Lighter funding docs](https://docs.lighter.xyz/trading/funding): hourly funding, clamps, per-market parameters
- [FinRobot paper, arXiv 2405.14767](https://arxiv.org/abs/2405.14767) (MEDIUM: snippets only)

Research on evaluation and leakage:
- [What survives honest evaluation? arXiv 2608.27734](https://arxiv.org/html/2608.27734): zero LLM-discovered strategies certified, plus trial ledger, DSR, PBO and action-space leakage safety (read in full)
- [Pre-Registered Evidence Audit of 91 LLM Trading Papers, arXiv 2611.18934](https://arxiv.org/html/2611.18934) (MEDIUM: snippet)
- [Profit Mirage, arXiv 2510.07920](https://arxiv.org/pdf/2510.07920v1) (MEDIUM: snippet)
- [FinMem, arXiv 2311.13743](https://arxiv.org/abs/2311.13743) (MEDIUM)
- [Assessing look-ahead bias in GPT sentiment, arXiv 2309.17322](https://arxiv.org/html/2309.17322) (MEDIUM)

Live LLM trading evidence (LOW: secondary sources only, nof1's own site not checked):
- [Alpha Arena Season 1 results (iWeaver)](https://www.iweaver.ai/blog/alpha-arena-ai-trading-season-1-results/), [Yellow.com](https://yellow.com/learn/ai-models-real-money-trading-test), [MPost](https://mpost.io/how-to-backtest-your-trading-strategy-with-ai/)

Lighter spot markets (LOW: auto-generated news):
- [AInvest on Lighter spot launch](https://www.ainvest.com/news/lighter-launches-spot-eth-trading-ethereum-zk-rollup-2609/)

---
*Feature research for: LLM multi-agent crypto perpetuals trading terminal (single operator)*
*Researched: 2026-12-12*
