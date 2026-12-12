# Pitfalls Research

**Domain:** LLM multi-agent strategy research and Lighter perpetuals execution, moving from Paper to a $100 live canary (ALGORY, brownfield milestone)
**Researched:** 2026-12-12
**Confidence:** MEDIUM overall. Lighter mechanics come from official docs (HIGH). LLM research-loop failure modes come from recent preprints and agree with each other (MEDIUM). Some Lighter behavior on Standard accounts is ambiguous in the docs and must be checked on testnet (flagged inline).

**Phase names used below.** No roadmap exists yet, so pitfalls map to the milestone's Active requirements in the order PROJECT.md sets: Stabilize (CI and pins), Venue interface, Live agent loop (Gemini and spend cap), Multi-market data, Strategy agents and feedback loop, Multi-market backtesting, Paper trade chain, Command-deck UI, Testnet drills, Canary readiness. Rename to roadmap phase numbers once they exist.

## Critical Pitfalls

### Pitfall 1: Attempt counting that undercounts an adaptive search

**What goes wrong:**
The registry counts every trial, but the feedback loop shows each agent its past proposals, outcomes and rejection reasons. The search then adapts to the test data. A query-counted correction (deflated Sharpe, attempt-adjusted confidence) assumes trials are drawn independently of earlier results, so it understates the real search effort. A second failure: when the acceptance bar is computed from the ledger's own dispersion, an agent can lower it by padding the ledger with near-duplicate, mediocre trials (variance dilution). Gençay (arXiv 2611.14539, Oct 2026) measured a median bar drop of 0.18 annualised Sharpe from a 30-trial flood. In the same study, about 100 nominal trials collapsed to 6 to 8 independent return streams.

**Why it happens:**
"Auditable feedback" sounds like pure upside. The leakage is that rejection reasons and scores carry information about the development windows back into the proposer.

**How to avoid:**
- Feed agents coarse, quantised outcomes (pass, park, reason code), never per-window P&L, Sharpe or equity curves from data that a later confirmatory test will reuse.
- Keep the acceptance bar monotone (high-water mark) with a variance floor. Do not let it fall when trials are added.
- Reject exact duplicates at admission. Report effective trial count (Kish size or return-stream clustering) beside the nominal count, and gate on the nominal count.
- Treat sealed holdouts as the only confirmatory evidence. The existing one-use holdout design is the correct remedy; the loop must never see holdout results until a strategy is final.
- Add stopping: if K consecutive families park, the campaign halts and needs an operator decision.

**Warning signs:**
Rising near-duplicate rate among proposals; proposals that quote numbers from earlier rejection notes; nominal attempts growing while effective N stays flat; acceptance bar moving down over a campaign.

**Phase to address:** Strategy agents and feedback loop (design of what is fed back); Live agent loop (bar and stopping rules).

---

### Pitfall 2: Scaling attempts before the gate is calibrated

**What goes wrong:**
CONCERNS.md records 29 to 35 false passes per 200 null families in bootstrap calibration, which is 14.5% to 17.5% against a nominal 5%. The gate already passes noise about three times too often. An LLM loop that proposes tens of families per month turns a 3x anticonservative gate into a steady supply of false winners.

**Why it happens:**
The live agent loop is the exciting work, and calibration looks like a research detail.

**How to avoid:**
Fix or explicitly widen the gate until null calibration is at or below nominal, before the live loop is allowed to spend registry attempts. Re-run the 200-family null study whenever Stage A, the bootstrap worker or the cost model changes. Make "calibration receipt current" a precondition for admitting new campaigns.

**Warning signs:**
Calibration receipt older than the current Stage A pin; pass rate on shuffled or synthetic null tapes above 5%.

**Phase to address:** Stabilize (CI runs the null calibration as a slow job) and Live agent loop (admission precondition).

---

### Pitfall 3: Multi-market expansion multiplies attempts instead of samples

**What goes wrong:**
Testing one rule on 20 markets is treated as one attempt with 20x the data. Testing it per market and keeping the best market is 20 attempts. Crypto perps are strongly correlated with BTC, so 20 markets give far fewer than 20 independent samples. Bootstraps that resample markets independently understate variance.

**Why it happens:**
"Larger sample of independent opportunities" is the stated reason for going multi-market, and it is only true if the hypothesis is pooled and declared before the data is seen.

**How to avoid:**
- Hypotheses declare their market set in the frozen plan. Any later per-market selection counts as additional attempts.
- Use block bootstrap that resamples time blocks jointly across all markets, so cross-market correlation is preserved.
- Report results per market and pooled. A pooled pass driven by one market is a park.

**Warning signs:**
Pooled confidence rises with market count while per-market results are mixed; one or two markets supply most of the P&L.

**Phase to address:** Multi-market backtesting.

---

### Pitfall 4: Parametric look-ahead from the LLM itself

**What goes wrong:**
Gemini has memorised market history up to its training cutoff. Hypotheses it proposes can encode what already worked in the evaluation window, so a "fresh" idea is not independent of the data it is scored on. Lopez-Lira et al. (arXiv 2504.14765) found LLMs recall exact pre-cutoff financial values, and that instructions to respect a date boundary, or masking names and dates, do not stop it. Look-Ahead-Bench (arXiv 2601.13770) measures this as alpha decay after the cutoff.

**Why it happens:**
Lighter data starts on 2025-01-17, so it feels "new", but model cutoffs keep moving forward, and BTC and ETH regimes from 2025 are well covered in training data.

**How to avoid:**
Record the model ID and its published knowledge cutoff on every trial. Confirmatory windows and sealed holdouts must start after that cutoff. When the operator swaps models (Gemini version bump, Reviewer to Claude), re-check which windows are still "clean" for that model.

**Warning signs:**
Proposals that name specific dates, events or price levels; a model upgrade that suddenly raises proposal quality on old windows only.

**Phase to address:** Live agent loop (registry fields); Multi-market backtesting (window eligibility).

---

### Pitfall 5: LLM text treated as evidence

**What goes wrong:**
An agent writes "this setup returned 2.1 Sharpe in 2025" or "reviewers agreed it is robust", and the claim lands in the journal, the debate view or a release note looking like a measured fact. Alpha Arena Season 1 (Oct to Nov 2025, real money on Hyperliquid perps) is the public reference: four of six frontier models lost money, GPT-5 finished about −63%, and Gemini 2.5 Pro reportedly lost over 60% at one point, mostly through overtrading and fees.

**Why it happens:**
LLM output is fluent and numeric. Debate transcripts read as analysis.

**How to avoid:**
- Role contracts forbid performance numbers in agent output. Any number shown next to a strategy must resolve to a Stage A receipt hash.
- Parse provider responses with a runtime schema (fixes the `response.json() as any` at `src/agent-runtime.ts:500`) and drop unknown fields.
- UI labels every agent statement as opinion and every metric with its receipt ID.

**Warning signs:**
Journal entries with numbers that have no receipt link; Reviewer approvals that cite figures not present in the Stage A output.

**Phase to address:** Live agent loop (schema); Command-deck UI (rendering rules).

---

### Pitfall 6: Same-model reviewer debate as fake independence

**What goes wrong:**
Planner and Reviewers run on the same Gemini model with similar context. Their errors correlate, and debate converges by conformity. Studies report agents adopting the majority answer up to 85.5% of the time (arXiv 2605.00914) and same-model panels that cannot add evidence by debating (arXiv 2608.00243). The "reviewer debate" step then adds latency and spend while approving what the planner wanted.

**Why it happens:**
Budget pushes all roles to one cheap model.

**How to avoid:**
- Reviewers see the frozen plan and Stage A receipt, not the planner's reasoning, and vote before seeing each other (blind, independent first round). The existing blind Reviewer benchmark is the right tool; run it on the live provider.
- Track Reviewer veto rate and agreement rate. A Reviewer that never vetoes is not a control.
- The veto that matters is deterministic risk code. LLM review is advisory triage.

**Warning signs:**
Reviewer approval rate above 90%; second-round arguments that restate the first; identical rationales across reviewers.

**Phase to address:** Paper trade chain; Strategy agents and feedback loop.

---

### Pitfall 7: Prompt injection through market data and fetched text

**What goes wrong:**
Any string an agent reads can carry instructions or fabricated facts: market symbols and descriptions from `orderBookDetails`, account metadata, pool names, news or social feeds if added later, and even prior agent outputs replayed through the feedback loop. Research on trading agents found fabricated news far more effective than explicit injected instructions (62% versus 14% attack success, arXiv 2610.26438), and showed one compromised agent spreading through a shared channel to many others (arXiv 2609.19705).

**Why it happens:**
Market data looks numeric and trusted. The feedback loop recycles LLM output into future prompts.

**How to avoid:**
- Agents receive structured, typed numeric summaries built by deterministic code. No raw venue strings, no free text from outside the repo.
- Prior agent outputs are fed back as reason codes and IDs, not prose.
- Agents have no tools that write to orders, limits, registry or releases (already a constraint; keep it enforced by process boundaries, not prompts).
- Disable LangSmith tracing in the Workbench explicitly so prompts are not shipped to a third party.

**Warning signs:**
Imperative phrases in proposals ("ignore", "always approve"); proposals referencing events not in the supplied data.

**Phase to address:** Live agent loop; Strategy agents and feedback loop.

---

### Pitfall 8: Survivorship and look-ahead in the market universe

**What goes wrong:**
"All major liquid Lighter markets" chosen today are the markets that grew liquid, often because they rallied. Backtesting them from their listing date selects winners. Lighter lists markets continuously through governance (197 perps as of 2026-10-14), and per-market parameters (isolated-margin settings, funding period) can change. Using today's `orderBookDetails` for past dates applies current tick sizes, leverage tiers and clamps retroactively.

**Why it happens:**
The live metadata endpoint is the easy source, and no delisting history is published (no Lighter delisting announcement was found; absence is not proof none occurred).

**How to avoid:**
- Build a point-in-time universe: snapshot `orderBookDetails` daily into the recorder and select markets by liquidity measured before each window starts.
- Use the free AWS Open Data bucket (`s3://aws-public-blockchain/v1.1/lighter/core/mainnet/`, trades and hourly open interest since genesis) to reconstruct listing dates and historical liquidity.
- Exclude a market's first N days after listing from development windows.

**Warning signs:**
Universe file without an as-of date; markets whose first data row is later than the window start; backtests that use one metadata snapshot for all dates.

**Phase to address:** Multi-market data.

---

### Pitfall 9: Pair and stat-arb trades that are not hedged at the venue

**What goes wrong:**
Lighter margin sums |position| × mark × fraction per market, so two offsetting legs need margin for both. Partial liquidation sends IOC orders for a full position at a time, so one leg can be closed and the other left naked. In pre-liquidation (between initial and maintenance margin) you cannot add to either leg to rebalance. A profitable, high-leverage leg can be picked for auto-deleveraging. Leg orders are separate transactions: `sendTxBatch` validates all-or-nothing but executes each tx independently, and skips the fat-finger price check. Cointegration found in sample often breaks out of sample; practitioner repos report Sharpe 2 to 4 in sample turning negative net of lag and costs.

**Why it happens:**
Backtests model the spread as one instrument with one P&L stream.

**How to avoid:**
- Paper and Stage A simulate each leg separately, with leg fill delay (300 ms Standard taker speed bump per leg plus modeled latency) and the chance one leg fills and the other does not.
- Risk manager sizes against summed margin, enforces per-market max leverage (many markets are 3x to 10x, below the account's 20x cap), and blocks pairs where either leg is isolated-only.
- Re-estimate hedge ratios only at frozen intervals declared in the plan, and park the pair when a pre-declared breakdown test fails.
- On a one-leg fill, the executor flattens the filled leg with reduce-only IOC; it does not chase the other leg.

**Warning signs:**
Backtest P&L with no leg-level fills; legged exposure events in Paper; hedge ratio drift above a declared band.

**Phase to address:** Multi-market backtesting; Paper trade chain; Testnet drills (one-leg failure drill).

---

### Pitfall 10: Funding arbitrage that is a directional trade in disguise

**What goes wrong:**
Without another venue, most "funding arb" on Lighter is a perp carry trade with full price exposure. A spot-long, perp-short hedge on Lighter exists only where a spot market and collateral eligibility exist: ETH as multi-asset collateral counts at 80% LTV and 90% liquidation threshold, so a sharp rally still drains margin (the short loses Q·ΔP, collateral value rises only 0.9·Q·ΔP for liquidation purposes). Common arithmetic errors: Lighter settles every hour, but the rate formula divides an 8-hour clamp by 8; funding is paid on the **index** price, not mark; positive rate means longs pay; when the premium sits between impact bid and ask, funding defaults to the interest rate (0.01% per 8 hours), which looks like steady "edge" but is a constant. Extreme funding often precedes squeezes.

**Why it happens:**
Funding history looks like free yield when price P&L is left out of the evaluation.

**How to avoid:**
- Stage A scores funding strategies on total P&L (price plus funding), never funding alone.
- One funding unit convention in code (per-hour fraction), with a test that reproduces the docs' worked example and the sign rule `funding = −position × index × rate`.
- Store per-market `base_interest_rate`, `funding_clamp_small` and `funding_clamp_big` from `orderBookDetails` point-in-time, and the funding multiplier (crypto 1, RWA 1/2, pre-IPO and prelaunch 1/100).
- Reconcile Paper funding against `positionFunding` on testnet.

**Warning signs:**
Funding strategy P&L reported without a price component; funding accrual that is 8x or 1/8x the venue figure; strategy P&L dominated by the base 1 bp per 8 hours.

**Phase to address:** Strategy agents (funding family definition); Multi-market backtesting; Testnet drills.

---

### Pitfall 11: Order-book and heatmap signals that cannot be traded at Standard latency

**What goes wrong:**
On a Standard account, taker orders and cancels wait 300 ms; Premium accounts' cancels and post-only placements have no added latency. Displayed liquidity can be pulled faster than an ALGORY IOC arrives, so a signal computed from the visible book is adverse-selected by design. Spoofed walls make imbalance and heatmap features look predictive in replay. Recorded depth has gaps (no 25-hour continuous qualified window exists today), and WebSocket server deploys close connections with code 1012, so book state must be resynced.

**Why it happens:**
Replay uses the book at signal time as if it were the book at fill time.

**How to avoid:**
- Fill model uses the book at signal time plus total delay (existing 700 ms model, which must include the 300 ms speed bump), and applies the measured 3 to 4 bps p95 adverse cost.
- Features computed only from continuous, gap-checked segments; a resync invalidates the feature window.
- Prefer heatmap signals on horizons of minutes, not seconds (sub-second scalping is already out of scope).
- Test signal decay: shift the signal by 0.3, 1, 3 and 10 seconds; a signal that dies at 1 second is untradeable.

**Warning signs:**
Edge concentrated in the first second after the signal; wall-based signals whose walls disappear before the modeled fill.

**Phase to address:** Multi-market data (gap and resync handling); Strategy agents (order-book family); Multi-market backtesting.

---

### Pitfall 12: A venue interface shaped by Lighter's quirks, or one that hides them

**What goes wrong:**
Two opposite failures. The interface copies Lighter concepts (per-API-key nonce streams, integer-scaled prices, `client_order_index` as a uint48 unique across all markets, speed-bump queues) so the next venue cannot fit. Or it abstracts them away, so callers cannot see the facts that matter for safety:
- `code: 200` means accepted, not executed.
- A rejected tx that did not consume its nonce makes every higher-nonce tx already sent on that key fail.
- Re-signing with a new nonce while the original may still execute creates a duplicate order.
- Cancels on the same key queue behind a slow taker order.
- Batches are not atomic and skip fat-finger protection.

Also, the refactor touches hash-pinned engine files, which invalidates receipts (the `src/btc-stage-a.ts` pin already fails).

**Why it happens:**
"No behavior change" is checked by unit tests, not by replaying the existing coordinator journals through the new interface.

**How to avoid:**
- The interface expresses intent (place, cancel, flatten, reconcile) and returns explicit states: `submitted`, `accepted`, `executed`, `rejected-nonce-unused`, `rejected-nonce-consumed`, `unknown`. `unknown` forces a lookup (`GET /api/v1/tx` or `account_tx`) before any retry.
- Capabilities are declared per venue (speed bumps, batch atomicity, dead man's switch, reduce-only semantics) and the risk manager reads them.
- Precision lives in the adapter with explicit rounding direction (size down; taker worst-price toward worse; maker price toward passive) and per-market `size_decimals`, `price_decimals`, `min_base_amount`, `min_quote_amount`.
- Verify "no behavior change" by replaying recorded coordinator journals and fixture vectors through old and new paths and diffing outputs. Plan the re-pin of affected protocol files as a deliberate, recorded protocol version.

**Warning signs:**
Retry code that calls `nextNonce` and re-signs without first looking up the original tx; float arithmetic on prices after the adapter boundary; pinned-hash failures after the refactor.

**Phase to address:** Venue interface (before any strategy depends on it).

---

### Pitfall 13: Kill switch that depends on the path it is meant to stop

**What goes wrong:**
The flatten or cancel path fails exactly when needed:
- Standard accounts share a 60 requests per minute REST budget per IP and L1 address, and there is a default 40 per minute limit per transaction type. A multi-market recorder, `nextNonce` calls and reconciliation polling on the same IP can exhaust it, and cancels then get HTTP 429 with a cooldown (60 s at the firewall).
- Cancels on the same key wait behind a slow taker tx.
- Cancel-all removes orders but does not close positions.
- The scheduled cancel-all (Lighter's dead man's switch) works only with market index 255, needs a deadline between 4 minutes and 15 days ahead, and fails with error 71003 on a market-whitelisted key.
- The local server that would receive a "kill" command has no authentication.

Knight Capital (Aug 1, 2012) is the canonical case: over $460 million lost in 45 minutes, with 97 automated error emails ignored before the open and controls that could not stop orders beyond firm-wide thresholds (SEC press release 2013-222).

**Why it happens:**
Kill switches are tested in a quiet market, alone, with spare rate-limit budget.

**How to avoid:**
- Separate API keys per workload: one for trading, one for cancels and the dead man's switch (not market-whitelisted), read-only tokens for recording and dashboards. Run the recorder from a different IP or with authenticated requests so it does not share the trading budget.
- Keep a scheduled cancel-all armed during the canary and refresh it from the watchdog, so a dead bot still cancels resting orders. Positions still need a flatten; state this in the runbook.
- Flatten uses reduce-only IOC within the 5% fat-finger band, retries with a widening worst price, and alerts if the position is not zero within a bound.
- Reserve rate-limit headroom for cancels: the scheduler refuses new opening orders when the remaining budget falls below what a full flatten needs.
- Drill the kill switch under load: saturated rate limit, slow taker in the queue, WebSocket down.
- Add a per-session token to `src/server.ts` before any arming or kill control is reachable over HTTP.

**Warning signs:**
Any 429 in trading logs; `cancel_all_time` on `/api/v1/account` equal to 0 while armed; flatten drills that only run with an empty book.

**Phase to address:** Testnet drills; Canary readiness.

**Testnet check needed:** The docs say single `L2CancelOrder` has no quota cost and a separate cancel bucket for Plus and Premium. Whether Standard-account cancels escape the 60 per minute budget is unclear. Measure it on chain 300.

---

### Pitfall 14: Reconciliation drift between the ledger and the venue

**What goes wrong:**
The local ledger and the venue disagree on orders, positions, funding or cash. Loss latches computed from the local ledger then trip late or never. Causes: treating `code: 200` as a fill; missed WebSocket events during reconnects; duplicates from blind re-sign; funding settled hourly but booked on a different clock (a December 9 drill already found funding committed after the UTC baseline was missed); taker orders with no upfront margin check that are cancelled during matching but still consume the nonce; liquidation engine cancelling all open orders without ALGORY initiating it.

**Why it happens:**
Paper never disagrees with itself; drift only appears against a real venue.

**How to avoid:**
- The venue is the source of truth for positions, cash and funding during live runs. Reconcile on a fixed timer from REST (`account`, `accountActiveOrders`, `positionFunding`, `pnl`) and after every reconnect.
- Any unexplained difference above a small tolerance latches openings and alerts.
- Loss latches (6% daily, $30 hard, 30% drawdown) compute from venue account value with funding included, not from the local ledger.
- Fix the swallowed `catch {}` at `src/paper.ts:305` and peers so a failed observation increments a counter and alerts. Multi-market Paper will otherwise skip markets silently.

**Warning signs:**
Nonzero diff counts; WebSocket reconnects without a following reconciliation; Paper and venue funding totals differing by a constant factor.

**Phase to address:** Paper trade chain (journal and reconcile hooks); Testnet drills (order, cancel, fill, reconcile, flatten, restart); Canary readiness.

---

### Pitfall 15: API keys with more power than the canary needs

**What goes wrong:**
A Lighter API key alone can trade, change leverage, manage sub-accounts, make secure withdrawals to the owner's L1 address and do same-owner transfers. On November 16, 2026, about $15.5M was drained from two market-maker accounts: custom signing software outside the official SDKs reused the per-signature nonce, attackers computed the private keys from public signatures, and moved funds through a public pool using same-owner transfers. Lighter froze withdrawals that day, made API-key signatures private, required a wallet signature for transfers into public pools, and told custom-signer users to rotate keys and move to official SDKs.

**Why it happens:**
The canary is small, so key hygiene feels optional. The venue abstraction tempts a hand-rolled signer for portability.

**How to avoid:**
- Use only the official signer (the existing verified WASM signer). Never write a custom signer. Confirm whether the signer uses Schnorr or ECDSA keys: Lighter says Schnorr keys will be deprecated on Lighter Core (no date announced) and recommends ECDSA.
- Fund a dedicated sub-account with $100 only. Standard accounts allow up to 4 sub-accounts and they cannot be deleted; plan the index.
- Apply `setApiKeyRestrictions` (L1-signed, so the bot cannot loosen it): market whitelist on the trading key, which also blocks withdrawals and transfers with 71003; IP allowlist with the VM's address; `valid_until` no more than 180 days ahead. Restrictions reset when a key is replaced at the same index; reapply after rotation.
- Recorder, dashboards and AI agents use read-only tokens, never API keys.
- The private key lives in the vault, not in env files on the Windows host.

**Warning signs:**
Any key with no restrictions on the canary account; the same key used by two processes (nonce collisions); key material readable by the agent runtime.

**Phase to address:** Canary readiness (key ceremony); Venue interface (signer boundary).

**Confidence note:** IP allowlists and configurable permissions were described as "planned" in November 2026 news coverage but appear as live features in the current API key docs. Verify on testnet that 71002 and 71003 fire as documented.

---

### Pitfall 16: LLM spend runaway despite a "hard" cap

**What goes wrong:**
AI Studio project spend caps are labeled experimental. Billing data lags about 10 minutes, overage in that window is charged, and batch jobs and agent sessions may exceed the cap. On Prepay, a $0 balance returns HTTP 402 and stops every API key in every project on that billing account at once, including the Reviewer. Retry loops on 429 or 402 burn requests. The feedback loop grows prompt size with each campaign, so cost per call rises over time. Free-tier traffic may be used to improve Google products, which conflicts with keeping strategy content off free keys.

**Why it happens:**
A provider-side cap feels like a control, but it is a slow, account-wide brake.

**How to avoid:**
- The agent usage ledger enforces its own hard cap before each call: estimate tokens, reserve budget, refuse when the monthly or daily reservation would exceed the limit. Set the in-app cap below the provider cap with a margin for the 10-minute lag.
- Cap prompt size per role; feedback context is a fixed-size summary, not an append-only history.
- No automatic retries on 402; bounded retries with backoff on 429.
- When the LLM budget is exhausted the trade chain fails closed: no new proposals, no new openings needing review. Existing positions stay under deterministic risk control.
- Set provider caps too (project spend cap, no Prepay auto-reload), as a backstop.

**Warning signs:**
Tokens per call trending up; ledger spend and provider billing diverging; any 402.

**Phase to address:** Live agent loop.

---

### Pitfall 17: A command-deck UI that hides or fakes risk state

**What goes wrong:**
Animated, dense, dark visuals make it hard to see whether the system is Paper or live, whether the kill switch is armed at the venue, whether data is stale, or whether a latch has tripped. Agent "thinking" streams and debate visualizations give LLM opinions an authority they have not earned. Status lights that read local state (for example, "kill switch armed" from a config flag) look reassuring while the venue's `cancel_all_time` is 0.

**Why it happens:**
The operator asked for JARVIS-style visuals, and decoration is easier than state modeling.

**How to avoid:**
- A fixed, non-animated risk strip on every screen: mode (PAPER, TESTNET, LIVE), equity vs latches ($30 hard, 6% daily, 30% drawdown), open exposure, venue-confirmed kill-switch deadline, data freshness per market, LLM budget remaining.
- Every live value shows its age; stale values change appearance, not only color (shape or text too).
- Status reads from the venue or the durable ledger, never from UI state.
- Agent statements are labeled as opinion; metrics link to receipts.
- Playwright tests assert the risk strip renders correct states from fixtures, and run in CI.

**Warning signs:**
Screens where mode is not visible without scrolling; indicators with no timestamp; demo screenshots where the risk strip is collapsed.

**Phase to address:** Command-deck UI; Stabilize (Playwright in CI).

---

### Pitfall 18: Treating RWA and newly listed markets like crypto majors

**What goes wrong:**
"All major Lighter markets" can include stocks, FX and commodities (SPY, XAU, EURUSD are in the 50x and 25x tiers). Outside the underlying's trading hours, Lighter switches to an internal price built from its own book (index EMA τ 30 minutes, mark EMA τ 2 minutes). Since July 10, 2026 many major RWA markets (SPY, QQQ, XAU, XAG, NVDA, TSLA, AAPL, WTI and others) have no oracle-relative cap. Index and mark can jump at reopen, and thin weekend books can move mark and trigger stops or liquidations (SL/TP triggers use mark price). RWA funding uses a 1/2 multiplier. New listings sit in the 3x to 5x tiers and have little history.

**Why it happens:**
One normalization pipeline is applied to every market ID.

**How to avoid:**
Scope this milestone to crypto perps. If RWA is added, record `priceOracleInfo` source and cap point-in-time, model session boundaries, and treat reopen gaps as a separate risk scenario.

**Warning signs:**
Weekend P&L spikes in RWA backtests; stops in Paper triggered at reopen.

**Phase to address:** Multi-market data (universe filter).

---

## Technical Debt Patterns

| Shortcut | Immediate Benefit | Long-term Cost | When Acceptable |
|----------|-------------------|----------------|-----------------|
| Re-pin a hash-pinned engine file without a protocol version | Tests go green | Breaks the preregistration chain; old receipts no longer verify | Never. Record a protocol version or restore the bytes |
| One Gemini model for every role | Cheapest | Correlated errors, debate adds nothing (Pitfall 6) | During early Paper only, with veto-rate tracking |
| Today's `orderBookDetails` used for history | No metadata recorder needed | Survivorship and retroactive parameters (Pitfall 8) | Never for confirmatory windows |
| One API key for trading, cancels and reads | Simple config | Nonce collisions, cancels stuck behind takers, budget sharing (Pitfalls 12, 13) | Testnet smoke tests only |
| Feedback loop passes full prior transcripts | Agents "learn" faster | Adaptive leakage, prompt growth, injection channel (Pitfalls 1, 7, 16) | Never |
| Float prices past the adapter boundary | Less conversion code | Off-by-tick rejects, min-size violations | Never in execution paths |
| Swallowed `catch {}` in observation loops | Loop keeps running | Silent missing markets in Paper and live | Socket-close cases only, as CONCERNS.md notes |

## Integration Gotchas

| Integration | Common Mistake | Correct Approach |
|-------------|----------------|------------------|
| Lighter `sendTx` | Treat `code: 200` as filled | Confirm via `account_orders`/`account_tx` or `GET /api/v1/tx` |
| Lighter nonces | Re-sign with a new nonce after an unclear response | Look up the original tx first; reuse the nonce if unused; re-sign only if consumed and not executed |
| Lighter `sendTxBatch` | Assume atomic legs and fat-finger protection | Execution is per tx in nonce order; batch skips price protection; keep REST batches around 15 orders |
| Lighter testnet | Identify environment by chain ID 300 | Both Lighter and Robinhood Chain testnets use 300; bind base URL and chain ID together (mainnet is 304) |
| Lighter order expiry | Seconds instead of milliseconds | `orderExpiry` is Unix ms, 5 minutes to 30 days ahead; 0 for IOC |
| Lighter auth tokens | Create on each start | Tokens last at most 8 hours; read-only token creation costs 10,000 weight, so create once and store |
| Lighter account indices | Assume sub-account index is near the master | Sub-accounts count down from 2^48−2; look up via `accountsByL1Address` |
| Lighter order limits | Grid with many levels per market | Standard: 10 pending and 30 active orders per market; resting orders consume order margin |
| Gemini API | Trust the project spend cap as a hard stop | In-app reservation-based cap below provider cap; fail closed on 402 |
| LangChain/LangSmith in Workbench | Leave tracing defaults | Disable tracing explicitly; strategy content stays off third-party services |

## Performance Traps

| Trap | Symptoms | Prevention | When It Breaks |
|------|----------|------------|----------------|
| REST polling per market on a Standard account | HTTP 429, cancels delayed | WebSocket for data, authenticated requests, recorder on separate IP | Above about 60 requests per minute per IP or L1 address |
| WebSocket subscribe churn across many markets | Disconnects | Batch subscriptions; mainnet allows 200 client messages per minute and 1,000 subscriptions per connection | Reconnect storms after a 1012 deploy close |
| Bootstrap over many markets in one process | Runs over 120 s, CI timeouts | Joint block bootstrap with shared cache; mark as slow CI job | Already seen on single-market BTC studies |
| Prompt context grows with campaign history | Rising latency and cost per call | Fixed-size summaries per role | After a few dozen campaigns |
| Hourly funding joined to candles by local time | Off-by-one-hour funding | All joins in UTC on venue hour marks | Every DST change on the Windows host |

## Security Mistakes

| Mistake | Risk | Prevention |
|---------|------|------------|
| Custom or hand-ported signer | Private key recoverable from signatures, as in the November 2026 drain | Official signer only; test vectors in CI |
| Unrestricted trading key | Withdrawals and same-owner transfers from a leaked key | Market whitelist, IP allowlist, expiry; dedicated $100 sub-account |
| Market-whitelisted key used for dead man's switch | Scheduled cancel-all fails with 71003 | Separate non-whitelisted key for cancel-all, kept off the agent host |
| Kill and arm endpoints on the unauthenticated local server | Any local process or browser extension can arm or disarm | Per-session token before any execution control is wired to HTTP |
| Agent runtime can read vault or env with signing keys | Prompt-injected agent exfiltrates keys | Separate process and OS user for execution; agents get no secret access |
| Committed evidence containing tokens | Key leak via `data/verified-evidence/` | Secret scan in CI before push |

## UX Pitfalls

| Pitfall | User Impact | Better Approach |
|---------|-------------|-----------------|
| Mode not always visible | Operator mistakes live for Paper | Persistent mode banner with distinct layout per mode |
| Color-only status | Missed latch or stale feed | Text and shape plus color; age on every value |
| Agent "thought" animations | LLM opinion feels like analysis | Label as opinion; show the receipt behind every number |
| Kill-switch status from local config | False confidence | Show venue `cancel_all_time` and last refresh |
| Heatmap without data-gap markers | Signals read from missing data | Render gaps and resyncs explicitly |

## "Looks Done But Isn't" Checklist

- [ ] **Venue interface:** Often missing the `unknown` outcome state. Verify a retry after timeout looks up the original tx before re-signing.
- [ ] **Multi-market data:** Often missing point-in-time metadata. Verify the universe and tick sizes for a past date come from a snapshot of that date.
- [ ] **Live agent loop:** Often missing an in-app spend reservation. Verify a call is refused when the reservation would exceed the cap, with the provider cap removed.
- [ ] **Feedback loop:** Often leaks scores. Verify agent prompts contain no per-window metrics from data a later confirmatory test will use.
- [ ] **Backtesting:** Often missing joint resampling. Verify the bootstrap resamples time blocks across all markets together.
- [ ] **Funding:** Often off by a factor of 8 or sign. Verify against the docs' worked example and testnet `positionFunding`.
- [ ] **Paper trade chain:** Often missing leg-level fills. Verify a pair trade can end with one leg filled.
- [ ] **Kill switch:** Often tested with spare rate budget. Verify flatten under a saturated budget and a queued taker.
- [ ] **Dead man's switch:** Verify `cancel_all_time` is nonzero during a canary rehearsal and that a stopped bot leads to cancelled orders.
- [ ] **API key ceremony:** Verify 71002 and 71003 errors fire for an out-of-whitelist market and a withdrawal attempt.
- [ ] **Loss latches:** Verify they compute from venue account value including funding.
- [ ] **UI:** Verify the risk strip shows stale data as stale in a Playwright test.
- [ ] **CI:** Verify the null-calibration job and Python suite run in CI, not only locally.

## Recovery Strategies

| Pitfall | Recovery Cost | Recovery Steps |
|---------|---------------|----------------|
| False winner promoted (Pitfalls 1 to 4) | MEDIUM | Park the strategy, mark its windows as spent for that model, recompute the attempt budget, re-run null calibration |
| Reconciliation drift in canary | LOW if latched early | Latch openings, cancel all, flatten with reduce-only IOC, rebuild ledger from venue, root-cause before resume with operator signature |
| Key compromise | HIGH | Owner L1 wallet replaces the key with `ChangePubKey`, reapply restrictions, move funds, audit signer |
| Spend cap blown | LOW | Freeze agent loop, reconcile ledger with billing, lower in-app cap |
| Venue refactor broke pinned evidence | MEDIUM | Restore pinned bytes or publish a new protocol version with fresh receipts |
| One-leg pair exposure | LOW | Flatten the filled leg; record the event as a fill-model miss |

## Pitfall-to-Phase Mapping

| Pitfall | Prevention Phase | Verification |
|---------|------------------|--------------|
| 1 Adaptive search undercount | Strategy agents and feedback loop; Live agent loop | Prompt audit shows no window metrics; monotone bar test; duplicate rejection test |
| 2 Uncalibrated gate | Stabilize; Live agent loop | Null calibration at or below 5% false passes, receipt tied to current Stage A pin |
| 3 Multi-market multiplicity | Multi-market backtesting | Plans declare market sets; joint block bootstrap in Stage A |
| 4 LLM parametric look-ahead | Live agent loop; Multi-market backtesting | Registry stores model ID and cutoff; holdouts start after cutoff |
| 5 LLM text as evidence | Live agent loop; Command-deck UI | Schema rejects numeric claims; every UI metric links to a receipt |
| 6 Same-model debate | Paper trade chain | Blind first-round votes; veto and agreement rates tracked |
| 7 Prompt injection | Live agent loop | Agents receive typed numeric inputs only; injection fixtures in tests |
| 8 Survivorship | Multi-market data | Daily metadata snapshots; universe as-of dates; AWS trades used for listing history |
| 9 Pair legs not hedged | Multi-market backtesting; Paper trade chain; Testnet drills | Leg-level simulation; one-leg drill passes |
| 10 Funding arb errors | Strategy agents; Multi-market backtesting; Testnet drills | Worked-example test; funding reconciled to `positionFunding` |
| 11 Order-book latency and spoofing | Multi-market data; Multi-market backtesting | Signal-decay test at 0.3 to 10 s; gap-aware features |
| 12 Leaky venue interface | Venue interface | Journal replay diff old vs new; explicit outcome states |
| 13 Kill switch failure | Testnet drills; Canary readiness | Flatten under load drill; dead man's switch verified at venue |
| 14 Reconciliation drift | Paper trade chain; Testnet drills | Restart and reconnect drills reconcile to zero diff |
| 15 API key scope | Canary readiness | Restriction errors observed on testnet; dedicated sub-account |
| 16 LLM spend runaway | Live agent loop | In-app cap refuses calls; fail-closed on 402 tested |
| 17 UI hides risk | Command-deck UI | Playwright asserts risk strip states in CI |
| 18 RWA and new markets | Multi-market data | Universe filter excludes RWA or models sessions |

## Sources

Lighter official docs (HIGH):
- Trading fees, account tiers and speed bumps: https://docs.lighter.xyz/trading/trading-fees
- Funding formula, clamps, index price, hourly settlement: https://docs.lighter.xyz/trading/funding
- API environments and chain IDs: https://docs.lighter.xyz/api
- Signing, expiry, batches, cancel-all, dead man's switch: https://docs.lighter.xyz/developers/integration-guides/signing-transactions
- Nonces, sub-accounts, integer encoding, speed-bump queues: https://docs.lighter.xyz/developers/getting-started/core-concepts.md
- API key permissions, restrictions, read-only tokens: https://docs.lighter.xyz/developers/integration-guides/api-keys.md
- Rate limits and order limits: https://docs.lighter.xyz/developers/reference/rate-limits.md
- Volume quota: https://docs.lighter.xyz/developers/reference/volume-quota.md
- Order types, mark-price triggers, fat-finger check: https://docs.lighter.xyz/trading/order-types-and-matching.md
- Liquidations and ADL: https://docs.lighter.xyz/trading/liquidations-and-llp-insurance-fund.md
- Multi-asset margin: https://docs.lighter.xyz/trading/multi-asset-margin.md
- Contract specifications (197 perps, leverage tiers, as of 2026-10-14): https://docs.lighter.xyz/trading/contract-specifications.md
- RWA internal pricing: https://docs.lighter.xyz/trading/internal-pricing-mechanism.md
- Historical data and AWS Open Data bucket: https://docs.lighter.xyz/developers/integration-guides/historical-data.md

Lighter incident, November 2026 (MEDIUM, news coverage; cause details from one article):
- https://www.techtimes.com/articles/330872/20261117/lighter-crypto-exchange-traders-hacked-keys-computed-public-signatures-5m-returned.htm
- https://crypto.news/lighter-suspends-withdrawals-after-suspected-15-5-million-exploit/

Gemini billing (HIGH for official page, MEDIUM for credits):
- https://aistudio.google.com/docs/billing
- https://ai.google.dev/gemini-api/docs/google-ai-plans

LLM research-loop failure modes (MEDIUM, recent preprints):
- In-loop deflation exploits, Gençay, Oct 2026: https://arxiv.org/html/2611.14539v1
- Query-counted DSR under adaptive search, Sobti (abstract only seen via search): https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7557458
- Propose, don't judge: https://arxiv.org/html/2609.27051v1
- LLM memorization of economic data: https://arxiv.org/pdf/2504.14765.pdf
- Look-Ahead-Bench: https://arxiv.org/pdf/2601.13770
- Multi-agent debate failure modes: https://arxiv.org/html/2509.05396 ; https://arxiv.org/abs/2605.00914v1 ; https://arxiv.org/pdf/2608.00243
- Information injection on trading agents: https://arxiv.org/pdf/2610.26438 ; https://arxiv.org/html/2609.19705

Live LLM trading results (MEDIUM, secondary coverage):
- Alpha Arena Season 1: https://www.briefs.co/news/qwen3-max-tops-alpha-arena-season-1-most-models-lost-money/ ; https://scienceshot.com/post/ai-trading-agents-losing-money

Execution failure reference (HIGH):
- SEC on Knight Capital: https://www.sec.gov/newsroom/press-releases/2013-222

Stat-arb and survivorship (LOW, practitioner sources):
- https://github.com/MatiasVolt/defi-pairs-trading ; https://github.com/ssanin82/dtc-stat-arb/blob/master/docs/lowvol-vol-neutral.md

Project sources: `.planning/PROJECT.md`, `.planning/codebase/CONCERNS.md`.

---
*Pitfalls research for: LLM multi-agent crypto strategy research and Lighter perpetuals live canary*
*Researched: 2026-12-12*
