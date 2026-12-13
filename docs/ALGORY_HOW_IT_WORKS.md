# How ALGORY Works

ALGORY is an automatic trading terminal for perpetual futures on the Lighter DEX. A team of agents invents strategy ideas, tests them on historical data, runs the survivors in Paper trading, and passes every trade through reviewers and a deterministic risk veto before it is executed.

This document describes the target system for milestone v1. Some parts already exist and most are planned. The status section at the end says which is which. The exact acceptance criteria are in [`.planning/REQUIREMENTS.md`](../.planning/REQUIREMENTS.md), and requirement IDs such as `RISK-02` are cited below so a reader can check them.

## The one rule

> No trade, real or simulated, happens unless a strategy has survived honest, attempt-counted evidence and every trade passes an independent veto and deterministic risk limits. If everything else fails, ALGORY must never fool its operator into risking money on noise.

Each design choice below follows from that rule. Language models suggest ideas, give opinions and explain. Code decides what counts as evidence, how big a trade is and whether it is allowed.

## The big picture

```
                 RESEARCH (offline, on historical data)
  Regime analyst ─┐
  10 specialist   ├─► HypothesisSpec ─► Strategy Designer ─► Registry (counts attempt)
  researchers ────┘                                              │
                                                                 ▼
                                   Stage A backtest engine (deterministic scoring)
                                                                 │
                                   Independent Reviewer (blind, can only reject/flag)
                                                                 │
                                   Portfolio Adviser ─► Paper slot (30+ days)
                                                                 │
                                                  operator-signed release
                                                                 ▼
                 TRADING (live market data, Paper first, canary later)
  Released strategy (Planner) ─► TradeIntent
        ─► Context reviewer + Skeptic (blind, then debate): allow / shrink / block
        ─► Portfolio manager (sizing, correlation clusters)
        ─► Risk manager (final veto)
        ─► Executor (TTL, stale-book check, fill confirmation)
        ─► Decision journal (hash-chained record of every stage)

  Closes, flatten and the kill switch skip every LLM stage.
```

## The agent roster

"Brain" says what does the thinking. **Code** means deterministic TypeScript or Python: the same input always gives the same output, and nothing in it can be talked out of its job. **LLM** means a language model call (Gemini by default) whose output must match a strict JSON schema and can never act on its own.

### Research team: invents and tests strategies

| Agent | Brain | Job | Can't do |
|---|---|---|---|
| **Regime analyst** | Code | Labels each market every bar as *trending*, *ranging* or *high-volatility* using frozen, versioned rules and only data available at that moment. Strategies can use the label as a filter, and reviewers see it as context. (`STRAT-14`) | Open, size or block a trade by itself. Change its own rules without a new version. |
| **Specialist researchers** (one per strategy family, 10 in total) | LLM | Each one proposes ideas for its own family (trend, mean reversion, pairs, funding and so on) as a structured `HypothesisSpec`: which template, which parameters, which markets, and why. (`AGENT-01`) | Write or run code. See holdout data. Read web pages or market text, since prompts receive only numbers and reason codes. (`AGENT-06`) |
| **Strategy Designer** | LLM, schema-checked | Turns a hypothesis into an exact test plan: parameter grid, markets, control strategy, opportunity preview. (`STRAT-12`) | Change the scoring rules. Skip the price-only control. |
| **Registry clerk** | Code | Records every idea as an attempt *before* it is scored. Counts effective independent trials and rejects exact duplicates. (`AGENT-02`, `EVAL-05`) | Forget an attempt. Lower the bar as attempts pile up. (`EVAL-06`) |
| **Stage A backtest engine** | Code | Scores each plan on historical data. Charges fees, slippage and funding. Simulates each leg of a pair separately. Runs look-ahead and warm-up bias checks. Uses a joint block bootstrap for uncertainty. (`EVAL-01..07`) | Be influenced by any LLM. Use sealed holdout data. |
| **Independent Reviewer** | LLM, blind | Reads a finished result without knowing who proposed it and looks for reasons it might be fake: overfitting, too few trades, a lucky window. It scored 28/28 on the existing reviewer benchmark. | Approve anything. It can only reject or flag. |
| **Portfolio Adviser** | Code (LLM only explains) | Decides which survivors get a Paper slot, based on diversity and capacity. | Release a strategy to real money. Only an operator signature can do that. |

### Trading team: handles every trade

| Agent | Brain | Job | Can't do |
|---|---|---|---|
| **Planner** | Code (the released strategy) | Watches live data and emits a `TradeIntent`: market, side, size, reason. Only registered, released strategies can do this. (`CHAIN-01`) | Run a strategy that was never released. |
| **Context reviewer** | LLM | Checks whether the trade fits current conditions: regime, funding, recent volatility, open exposure. Forms its view blind first, then debates. (`CHAIN-03`) | Create a trade, enlarge it or change its price. It can only allow, shrink or block. |
| **Skeptic reviewer** | LLM | Argues against the trade on purpose, looking for the reason it will lose. Also judges blind first, then debates. | Same limits as the context reviewer. |
| **Portfolio manager** | Code | Sizes the trade with volatility targeting and counts BTC, ETH and SOL toward a shared correlation-cluster limit. (`STRAT-11`, `RISK-05`) | Exceed the risk budget. |
| **Risk manager** | Code | Final veto on every opening. Enforces drawdown, daily loss, leverage, notional and pending-order caps. Paper and live use the same instance. (`RISK-01..09`) | Be overruled by anyone. Resume trading by itself. |
| **Executor** | Code | Sends the order. Rejects expired intents and stale order books. Confirms fills from the venue, never from the order response. (`CHAIN-06`) | Manage keys outside the execution coordinator. Trade mainnet before the canary is armed. |

**The reviewers start in shadow mode.** At first their allow, shrink and block decisions are recorded but have no effect. The system compares the P&L of "what happened" with "what would have happened if the reviewers had their way". Their veto gets real blocking power only after the operator signs a release backed by that evidence. (`CHAIN-04`) If the LLM budget runs out, new openings stop. Trades are never passed through unreviewed. (`CHAIN-09`)

### Support crew

| Agent | Brain | Job | Can't do |
|---|---|---|---|
| **Sentinel** | Code | Watches data freshness, recorder health, reconciliation drift and the watchdog heartbeat. Raises alarms and can pause openings. | Open or resume trading. |
| **Analyst** (ask-the-journal chat) | LLM, read-only | Answers operator questions such as "why was this trade vetoed?". Every answer must cite decision-journal records, and answers without citations are refused. (`EXTRA-02`) | Change anything. Answer without evidence. |
| **Reporter** | Code | Writes the weekly evidence report: P&L per strategy, vetoes and reasons, near-misses, attempts spent, LLM spend. Uses no LLM calls. (`EXTRA-01`) | Make up or smooth over numbers. |

## The regime analyst in more detail

Many strategies only work in certain conditions. A trend follower bleeds in a sideways market, and mean reversion gets run over in a breakout. The regime analyst gives every market one of three labels on every bar:

| Label | Rough meaning |
|---|---|
| Trending | Directional strength is high (for example ADX and slope above frozen thresholds). |
| Ranging | Little directional strength, price oscillating inside a band. |
| High-volatility | Realized volatility is far above its own recent norm (EWMA-based). |

Rules for it:

- The thresholds are frozen and versioned with a hash, so a label can always be reproduced.
- It only uses data available at decision time, so backtests cannot see the future through it.
- A strategy that filters on regime declares that filter in its template. Choosing that filter counts as part of the attempt, so it cannot be used to cherry-pick results afterwards.
- It is code, not an LLM. It is cheap, instant, testable and identical in backtest, Paper and live trading.

## How the agents learn: the feedback loop

Each researcher keeps its own history of what it proposed and what happened: passed, parked, or rejected with a reason code such as `too_few_trades`, `fails_price_control` or `cost_eats_edge`. On the next round it receives that history as a short, quantized, hashed brief. (`AGENT-07`)

The brief deliberately leaves out the detailed per-window results and anything from holdout data. If agents could see exactly which windows failed, they would tune ideas to past noise without the attempt counter noticing. Coarse reason codes teach the agent what kind of idea fails without leaking the answer key.

The bar never gets lower. Every attempt makes the statistical bar for later ideas a little higher, and a campaign stops after a declared number of consecutive parks. (`EVAL-06`)

## Strategy families

| ID | Family | Idea |
|---|---|---|
| STRAT-01 | Trend and momentum | Moving-average and Donchian breakouts with ADX and trend filters. |
| STRAT-02 | Mean reversion | RSI, Bollinger Band and z-score reversion with a volatility gate. |
| STRAT-03 | Volatility | Range squeeze and breakout, with an EWMA-volatility veto. |
| STRAT-04 | Cross-sectional | Rank the major coins by momentum or reversal and trade the extremes. |
| STRAT-05 | Pairs and stat-arb | Cointegrated pairs such as ETH/BTC and SOL/ETH, with half-life and breakdown stops. |
| STRAT-06 | Funding carry | Collect funding while hedged with a correlated perpetual, scored on total P&L. |
| STRAT-07 | Funding signal | Extreme funding or open interest as a contrarian or continuation signal. |
| STRAT-08 | Bounded grid | Fixed-range grid with a hard range stop and no martingale. |
| STRAT-09 | Bounded DCA | Scheduled accumulation with total-size caps and a hard stop. |
| STRAT-10 | Order book and liquidity heatmap | Depth imbalance and liquidity walls, tested on recorded depth against the 300 ms taker delay. |
| STRAT-11 | Volatility-targeting overlay | Sizes all strategies together to one risk budget. |
| STRAT-14 | Regime analyst | The shared regime label described above, usable as a filter by any family. |

Every family has a frozen template, a declared parameter grid, a price-only control on the same data, and an opportunity count checked against the 25-cycle minimum. (`STRAT-12`) The v1 target is at least three survivors with 30+ Paper days each. If fewer survive, the milestone records why and the gates stay where they are. (`STRAT-13`)

**Markets:** BTC, ETH, SOL and a few other major coins on Lighter. No RWAs.

## Risk limits and the kill switch

| Limit | Value |
|---|---|
| Drawdown halt | Openings stop when equity falls 30% from its peak, which is $30 on the $100 canary. Resuming needs an operator signature. (`RISK-02`) |
| Daily loss latch | 6% of equity per UTC day. (`RISK-03`) |
| Leverage | 20× cap per order and account-wide. |
| Per-strategy guard | A strategy is stopped after a defined loss or losing streak, while the others keep running. (`RISK-04`) |
| Correlation cluster | BTC, ETH and SOL positions share one exposure limit. (`RISK-05`) |
| Loss source | Losses are computed from the venue-reported account value including funding, not from local estimates. (`RISK-08`) |

The kill switch has four levels, and each persists across restarts (`RISK-06`):

1. **Pause openings**: no new positions, existing ones are managed normally.
2. **Reduce-only**: positions can only shrink.
3. **Halt**: stop all order activity.
4. **Flatten**: close everything and verify at the venue that the position is really zero.

Flatten has its own reserved rate-limit budget, so it works even when other traffic is using up the limit. (`RISK-07`) Nothing resumes trading automatically after any halt. (`RISK-09`)

## Who is allowed to do what

These boundaries are enforced in code, not just written down:

- Only `ResearchTrials` admits scored research runs.
- Only `Paper.submit` writes Paper fills.
- Only the `ExecutionCoordinator` manages nonces and order reservations. The web server never imports it.
- Releases and the canary are armed with the operator's Ed25519 signature. No AI, including the coding assistant that builds ALGORY, holds that key.
- The recorder, deck, phone app and agents get read-only access. Trading, flatten and read-only work use separate API keys. (`EXEC-05`)
- Every stage of every trade writes a hash-chained record to the decision journal, so any fill can be traced back to its intent. (`CHAIN-07`)

## Which language model, and does a stronger one help?

Two different models are involved, and they should not be confused:

- **The development team** is Claude Opus 5.5 running in the coding agent. It writes ALGORY's code and is not part of the running bot.
- **The runtime agents** are the researchers, reviewers, designer and analyst inside the running bot. They use Gemini by default, paid through a Gemini API key funded by the ~$10/month Google Cloud credit that comes with Google AI Pro.

**Does any LLM work?** A model can propose an idea, but deterministic code scores it and the registry counts every attempt. A poor idea uses up research budget and raises the statistical bar for later ideas. Even a correctly applied statistical test can pass a strategy by chance. Model quality matters for the hypotheses researchers propose and the mistakes reviewers catch. The planned benchmark and shadow reviews measure those effects.

Where model strength matters, from most to least:

1. **Trade reviewers.** They sit in the path of real trades. A weak reviewer either blocks good trades or waves bad ones through. Shadow mode measures exactly this before they get any power.
2. **Independent research Reviewer.** It is the last LLM check before Paper. It must keep passing the existing blind benchmark.
3. **Specialist researchers and Designer.** Better ideas mean fewer wasted attempts.
4. **Analyst chat.** Every answer must cite the journal, so a cheap model is fine.

**Estimated monthly cost** at ~1,400 calls per month. The estimate assumes about 6,000 input and 1,500 output tokens per call. Thinking tokens bill as output and can raise these numbers. Prices are per million tokens, input/output.

| Model | Price (in / out) | ≈ per call | ≈ per month |
|---|---|---|---|
| Gemini 3.5 Flash-Lite (default) | $0.30 / $2.50 | $0.006 | ~$8, covered by the Pro credit |
| Claude Haiku 5.5 | $0.10 / $0.50 (prompts up to 100K) | $0.001 | ~$2 |
| Claude Sonnet 5.5 | $2 / $10 | $0.027 | ~$38 |
| Claude Opus 5.5 | $4 / $20 | $0.054 | ~$76 |
| Gemini 3.8 Flash | $0.75 / $3.75 until 2026-12-31, then $1.50 / $7.50 | $0.010 → $0.020 | ~$14 → ~$28 |
| Gemini 4 Hydrogen | $1.50 / $7.50 | $0.020 | ~$28 |
| Gemini 4 Neon | $3 / $15 | $0.041 | ~$57 |
| Gemini 4 Carbon / Argon | $4 / $20 | $0.054 | ~$76 |
| DeepSeek V4.1 Flash | $0.15 / $0.60 off-peak, double at peak | $0.002–0.004 | ~$3–5 |
| DeepSeek V4 Pro | $0.66 / $1.98 off-peak, double at peak | $0.007–0.014 | ~$10–19 |
| Qwen3.8-Max (International) | $2 / $6 | $0.021 | ~$29 |

Claude prices are Anthropic's first-party API rates, checked 2026-12-12. Gemini 4, DeepSeek and Qwen prices come from third-party pricing guides in December 2026 and should be confirmed on each provider's own page before choosing. The Google Pro credit pays only for Gemini. Claude, DeepSeek and Qwen each need their own API key and are billed separately.

**Switching models.** Every agent role names its provider and model in config, so any role can be switched without code changes. The router has adapters for Gemini and for OpenAI-compatible APIs such as DeepSeek and Qwen. Every response is checked locally against the same schema whichever provider answered. A new reviewer model must pass the reviewer benchmark before it takes the role. (`AGENT-09`) Running the two trade reviewers on different model families also lowers the chance that both make the same mistake.

**Recommendation: tier the models and let measurement decide.**

- Start every role on Gemini Flash-Lite within the $10 credit.
- Measure the research pass rate and the reviewers' shadow-mode results.
- If a reviewer underperforms, upgrade that role first, to a stronger Gemini tier or to Claude Sonnet 5.5 or Opus 5.5.
- Opus 5.5 for every role would improve reasoning but costs roughly 10× the budget at this volume. It makes sense only for the trade reviewers, and only once shadow evidence shows the cheaper model is the bottleneck.

Models are swappable per role through the usage ledger's rate cards. A reservation-based spend cap blocks a call before it can go over budget. (`AGENT-04`) Every proposal records its model ID and the model's knowledge cutoff, because a model may "remember" price history before its cutoff. Those windows never count as confirming evidence for that model's ideas. (`AGENT-05`)

## The command deck

The desktop interface is a sci-fi command deck in a JARVIS / Ultron / Neuralink style (`DECK-01..08`):

- A 3D scene with bloom effects (three.js + React Three Fiber).
- A live graph of the agent chain (React Flow), with each decision and veto animating through it.
- A real-time order-book and liquidity heatmap per market (WebGL), with recorder gaps marked.
- Streaming charts of prices, equity, per-strategy P&L and funding.
- **A fixed risk strip** that is never animated and can never be covered by an effect. It always shows kill-switch state, drawdown, daily loss, open exposure and data age.
- Kill-switch buttons with confirmation. No button opens or resumes trading without a signed approval.

## The phone app

ALGORY installs on Android and iPhone as a PWA (`APP-01..06`):

- It is paired to the server with a revocable device token. Without pairing it shows nothing.
- It sends push notifications for halts, an approaching drawdown, the daily-loss latch, stale data, watchdog loss, strategy releases, LLM budget exhaustion and canary readiness.
- A heartbeat alert comes from a separate watchdog host, so you hear about it even if the trading server dies.
- It shows positions, P&L, the risk strip and recent agent decisions.
- It can pause, set reduce-only, halt or flatten. **It can never open positions, resume trading or loosen limits.**
- It can pause a Paper strategy or tighten its limits. Loosening or unpausing needs a signed approval on the desktop. (`EXTRA-04`)

## Operator extras

| Feature | What it does |
|---|---|
| Weekly evidence report | Deterministic summary of the week. No LLM involved. (`EXTRA-01`) |
| Ask-the-journal chat | Questions answered with citations to journal records. (`EXTRA-02`) |
| Replay mode | Replays any recorded day tick by tick: order books, intents, agent decisions and the veto chain. (`EXTRA-03`) |
| Phone strategy controls | Pause or tighten from the phone. Loosening requires the desktop. (`EXTRA-04`) |

## The path to real money

| Stage | What happens | Money at risk |
|---|---|---|
| 1. Research | Ideas are proposed, counted and backtested on historical Lighter data. | None |
| 2. Paper | Survivors trade for 30+ days on real Lighter order books through the full trade chain, with simulated fills. | None |
| 3. Testnet | The execution client is drilled on Lighter testnet (chain 300): order, cancel, flatten, restart mid-order, nonce window, silent reduce-only drops, saturated rate limits. (`EXEC-01..06`) | None (test funds) |
| 4. Canary readiness | Key ceremony rehearsed, readiness checklist passed. (`CANARY-01..05`) | None yet |
| 5. Canary (after v1) | $100 sub-account, $30 hard loss latch, 6% daily stop, BTC/ETH/SOL only, released strategies only. Runs next to a Paper twin for daily comparison. Armed only by the operator's signature. | $100 |

The v1 milestone ends at stage 4. The canary starts only after the operator decides the Paper evidence is good enough.

## Venues and future plans

All exchange-specific code sits behind one venue interface (`VENUE-*`), so strategies, risk and agents do not depend on Lighter directly. Rough effort to add another venue later:

| Venue | Estimate | Notes |
|---|---|---|
| Another crypto DEX | ~3–8 weeks | Market data, signer, fee and funding model. |
| Bybit | ~3–8 weeks | Centralized exchange API with different order semantics. |
| Crypto prop firm with API | ~3–8 weeks | Their rules (drawdown, news bans) must be reviewed first. |
| Forex prop firm | ~8–14 weeks | New asset class: sessions, swaps, different data. |

Cross-venue funding arbitrage, RWAs, a Claude-based reviewer, news agents and running the canary itself are listed as v2 in the requirements.

## Status

| Area | State today |
|---|---|
| Paper engine on real Lighter books, BTC | Exists |
| Research trials registry, Stage A scoring (single market) | Measured on three sets of 200 synthetic null families over 90 days. False passes were 0, 0 and 1. This result applies to the tested rules and conditions only. See [the diagnosis](BTC_TRIAL_STATISTICS.md). |
| Decision journal, fleet dashboard, agent usage ledger | Exist |
| Reviewer benchmark (28/28) | Exists |
| Execution coordinator, testnet adapter | Exist but are not wired to the server, and mainnet is locked out. |
| Multi-market data, venue interface, regime analyst, strategy families | Planned for v1 |
| Live agent loop and feedback ledger | Planned for v1 |
| Trade chain with reviewers, command deck, phone app, extras | Planned for v1 |
| Testnet drills, canary readiness | Planned for v1 |

The phase-by-phase plan is in `.planning/ROADMAP.md` once it is created. The current handoff for another coding agent is [CONTINUE_ALGORY.md](CONTINUE_ALGORY.md).

## Glossary

| Term | Meaning |
|---|---|
| Attempt | Any strategy idea that was scored. All attempts are counted, including failures. |
| Holdout | Data sealed away and used once, only to confirm a finished strategy. |
| HypothesisSpec | The structured, schema-checked form in which an agent proposes an idea. |
| Paper | Simulated trading against real live order books. |
| Park | A result that did not pass but is not proven useless. It is set aside. |
| Price-only control | A simple strategy on the same data that a candidate must beat. |
| Shadow mode | A component's decisions are recorded but not acted on, so their value can be measured first. |
| TradeIntent | A released strategy's request to trade, before review, sizing and risk checks. |
| Canary | The first small live-money run. |
