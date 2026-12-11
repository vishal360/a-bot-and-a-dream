# A Bot and a Dream — implementation roadmap to a controlled live trading business

**December 12, 2026 checkpoint:** [current disposition, evidence and complete change inventory](ALGORY_CHECKPOINT_20261212.md). The canonical [BTC checklist](BTC_ROADMAP.md#backlog) is **44/83 (53.0%), 39 open**.

Prepared 10 November 2026. Document-only assessment of the supplied 658-line inventory (system version 59b1aa3, inventory dated 7 November 2026). No repository, tests, account, credentials, or current trading performance were independently inspected. Features below are documented claims, not an implementation certification. This is an engineering/research plan, not a return forecast or a guarantee of profit.

## 1. Executive decision

Keep the data archive, integer settlement accounting, deterministic strategy/execution separation, idempotency concepts, fail-closed admission controls, and multiplicity-aware research intent. Stop expanding the dashboard and persona roster. Build evidence of net economic edge and a production execution/recovery system.

Current evidence is negative, not merely incomplete: all three builtins failed the documented own-venue train screen; the AI ensemble has 35 correct outcomes out of 80. Do not lower gates to make either trade. A valid roadmap outcome is that no strategy qualifies and the system remains flat.

The release progression should be: instrumented research platform → economically faithful simulation → independently validated candidate → forward paper candidate → testnet execution → tiny live operational pilot → capital-constrained production → cautiously scaled portfolio. Advancement is evidence-gated, not deadline-gated.

## 2. P0 defects or unresolved contracts to investigate

These findings concern the description. Verify source and tests before treating an apparent omission as a confirmed code defect.

### P0-01 — unify promotion and forbid live unverified fallback

The inventory describes an unverified mode that admits paper bots, a capture-SPA promotion installer, and a separate own-capture walk-forward grader that cannot promote. A statistically significant in-sample capture is not equivalent to untouched out-of-sample validation. Separate permissions for research, paper, testnet and live. Production authorization must require a fresh, complete artifact referencing the exact frozen candidate, independent holdout, prospective paper results, simulator version, risk policy and execution configuration. Corrupt, absent, expired or superseded artifacts deny new live exposure. Never deny independently verified risk-reducing protection solely because alpha authorization expired.

Acceptance: missing manifest, changed helper, changed fee tier, changed prompt/model, tampered report and stale verdict all refuse new live orders. The permitted reduction/recovery paths still work.

### P0-02 — model funding in every funding-dependent verdict

Paper funding is described as inferred from mark/index, while replay explicitly omits funding cash flows. Hourly timestamps establish cadence, not the actual paid rate, units, premium formula or index valuation. Use settlement history and current market specifications; retain estimated rates separately from final realized rates. Represent payments with a unique venue/event identity and exact rounding. Reconcile simulated cash flows with actual account payments before carry promotion.

Acceptance: positive/negative funding, a rate-unit mistake, a missed settlement boundary, a position change near settlement, reconnect and duplicate data all produce correct, nonduplicated cash flows. A funding strategy with missing funding data is ineligible rather than evaluated with zero funding.

### P0-03 — replace next-event fills with time-causal execution

A next frame can arrive sooner than an order could reach the venue and can concern a different channel. Replay each candidate on decision clock, data availability time, measured decision/signing/network delay, account-tier execution delay and appropriate matching events. Quote views cannot precede receipt. No fill before simulated arrival. Walk available depth with IOC price protection, partial fills and rejects. Avoid unlimited reuse of unchanged displayed size by sequential simulated orders; use explicit depletion/refresh assumptions and stress them.

Acceptance: delaying an order changes fill eligibility; irrelevant stats events cannot fill it; insufficient depth produces partials/rejects; identical seeds and artifacts reproduce results. Report uncertainty because public depth does not reveal the counterfactual book after your own orders.

### P0-04 — distinguish entry inhibition from exposure protection

Specify OPEN_ENABLED, ENTRY_BLOCKED, REDUCE_ONLY, RECOVERY_REQUIRED and HALTED behavior. Existing positions need venue-resident reduce-only protection where supported; local stops alone disappear with the process. Halt-new-orders, cancel-entry-orders and emergency-flatten must be separate explicit actions. Cancel-all must not silently remove protective orders. Stale public data is not permission to submit uncontrolled market exits: use authenticated state, bounded prices and a rehearsed escalation policy.

Acceptance: kill the process during an open position, reboot with unknown orders and expire a promotion. No new exposure appears; venue protection remains; the UI reports unresolved exposure truthfully. Stops limit intent, not guaranteed execution price.

### P0-05 — use total-equity loss limits

A closing-leg daily loss metric can hide a large open loser. Compute account equity including marked open P&L, fees and funding. Exclude deposits/withdrawals when computing investment performance. Persist drawdown high watermarks and day-opening references. Implement rolling 24-hour, UTC-day and lifetime pilot-loss limits. If midnight evidence is missing, deny fresh exposure under a conservative recovery policy; never reset losses optimistically or block protection.

Acceptance: a losing unclosed position trips the loss brake; reboot does not erase it; cash deposits do not appear as alpha; a midnight outage cannot reset loss capacity.

### P0-06 — persist the full economic audit trail

A 5,000-row UI ring is useful but not durable decision provenance. Raw market archives and periodic database backups do not necessarily preserve every evicted decision. Persist append-only order lifecycle, execution, funding, risk, model-version and candidate-selection events with stable IDs and archival watermarks. Keep the bounded ring as a view/cache. Backups require tested restores; a local Drive filesystem copy is not proof of completed remote upload. Verify remote checksums/availability before deleting the last durable local copy.

Acceptance: restore on a clean machine and reproduce account equity plus attribution; inspect evidence older than the ring without gaps; a cloud sync failure cannot cause the last good copy to be pruned. Set recovery objectives explicitly (for example, no acknowledged fill lost locally, remote recovery lag measured rather than assumed).

### P0-07 — audit data continuity and real-time units

Verify documented book sequencing using book-specific continuity fields, not trade nonce assumptions. Track fresh book, stats, mark, trades and account streams independently. Heartbeats do not make a book fresh. Flag crossed books, invalid depth and sequence gaps. Missing intervals break feature warmup and position simulation continuity unless explicitly accounted for. Bars-count splits do not make a discontinuous series continuous. One hundred or fifty bars are computational minima, not evidence sufficiency.

Acceptance: sequence loss forces a resnapshot; a gap resets affected features; no strategy treats observations separated by hours as adjacent seconds; purge boundaries prevent overlapping labels from leaking across train/validation.

### P0-08 — rebuild the AI economic evaluation

55 correct outcomes out of 100 does not demonstrate a net profitable strategy. Even for independent fair-coin outcomes, a one-sided binomial tail is approximately 0.184. Overlapping horizons, repeated gate checks and market drift weaken that evidence further. Grade executable ask-to-bid/bid-to-ask outcomes with actual sizing and exits, not mark-to-mark direction alone. Fix the ensemble horizon and closing rules before evaluating it. At a missed expiry record target time, actual label time and lag; censor or label outage outcomes by a frozen rule instead of silently extending horizons.

Record every persona, actual fallback model, prompt, context policy, features and generation settings. New materially different versions start a new evaluation cohort. Models from the same family with different personas are not independent votes. A ten-outcome prompt memory is adaptive context, not evidence of learning.

### P0-09 — correct calibration claims

An interval based on absolute observed moves around zero describes a return distribution; it does not calibrate an analyst's claimed 70% probability of being correct. Evaluate probability claims with reliability bins, Brier score and log loss against simple baselines. If using conformal prediction, define the forecast target and residual score, keep calibration separate from evaluation, stratify horizons and versions, and monitor prospective coverage under drift. Exchangeability is an assumption, not a property established by reaching 100 samples. Remove UI claims that n=100 automatically establishes reliability.

### P0-09b — distinguish cumulative evidence from rolling evidence

The inventory describes 90-day per-day outcome retention while claiming the cumulative record can only grow. Unless a separate lifetime accumulator exists, aging-out rows can shrink counts and alter gate eligibility. Seeding from a bounded journal cannot recover outcomes already lost. Define lifetime and rolling-window statistics separately, retain immutable deduplicated per-outcome evidence and disclose incomplete history. The 3,308 one-minute bars represent about 55.1 hours of sampled minutes spread over five days, not millions of independent observations. Report coverage and effective sample size rather than raw quote count.

### P0-10 — bind the whole deployable artifact

Hashing only an evaluate function and parameter schema may omit imported helpers, data transforms, risk sizing, costs and dependencies. Bind source revision/build digest, dependency lock, strategy and helper versions, features, simulator, clock policy, parameters, universe, fee tier, labels, dataset manifests, risk policy and promotion expiry. Hashes demonstrate unchanged bytes, not that the evidence was true; use access-controlled immutable storage and appropriate attestation.

## 3. Strategy research program

Start with liquid BTC and ETH perpetuals only if accessible and supported by actual depth and account limits. No expanding universe until data and capacity controls work. Candidate descriptions are hypotheses; none is endorsed as profitable.

### A. Slower volatility-scaled trend — first research priority

Economic hypothesis: persistent flows sometimes produce continuation over horizons longer than infrastructure latency. Test a small preregistered family on 5–60-minute decision bars and hourly context rather than assuming a 1-second breakout can survive trading costs. Define a trend/channel condition using completed bars, a volatility estimator, liquidity requirements and a minimum expected edge-to-cost threshold. Exit on trend invalidation, volatility-scaled protective distance or a fixed time limit. Size from potential stop loss and portfolio headroom, not the maximum allowed notional. Compare to cash, long-only holding and a simple trend baseline. Test long and short behavior separately and contribution across regimes. Reject a family whose profit requires one narrow parameter point or one exceptional day.

### B. Conditional mean reversion — second priority

Economic hypothesis: temporary liquidity shocks sometimes move executable prices away from short-horizon equilibrium. Use robust rolling median/volatility or justified trade-based VWAP, with lagged trend/regime and spread filters. Do not call book-derived zero volume actual volume. Test entry after an extreme and observable stabilization, not unlimited fading of a strong move. Fixed invalidation and timeout; never average down or martingale. Measure adverse excursions, stressed spread and adverse selection. Reject if it is simply short crash insurance with many tiny wins and occasional ruin.

### C. Hedged funding/basis carry — later, more operationally complex

A directional short collecting positive funding is not neutral carry. Test supported spot-long/perp-short or appropriately hedged venue positions only after both legs, balances and financing are modeled. Forecast uncertain funding; do not annualize a single hour as guaranteed yield. Include fees on both entry and exit legs, spread, borrow/financing, hedge slippage, basis movement, collateral utilization, margin calls, venue concentration and withdrawal risk. Define residual delta limits and an explicit maximum duration for an unhedged leg with a failure response. Separate each leg's liquidation risk from combined economic P&L. A hedge does not make an exchange failure harmless.

### D. Relative-value pairs — later

Investigate rolling, training-only hedge ratios between economically related liquid instruments. Similar-looking charts are insufficient. Test spread stability, hedge-ratio drift, funding differences and structural-break exits. No full-dataset regression. Count every pair-selection attempt in the research ledger. Add two-leg sizing and execution coordination before approval.

### E. Order-flow/maker research — last

Use public trades and appropriately sequenced books for trade imbalance, depth imbalance, microprice and liquidity measures. First test these as entry filters for slower strategies. Standalone market making needs a persistent order state machine, queue uncertainty, post-only, cancel/replace races, inventory control and empirical post-fill markouts. Candle trade-through is a screening heuristic, not fill validation. More indicators, more agents and faster trading are not substitutes for a measurable economic hypothesis.

## 4. Research approval protocol

1. Register a hypothesis, benchmark, market universe, cost model, expected mechanism, number of candidate configurations and rejection rules before inspecting its final test period.
2. Keep a durable attempts ledger including discarded manual ideas, feature/universe changes, model/prompt variants and parameter runs. Count research decisions beyond one grid file.
3. Use older historical data for broad screening only; current target-venue data for execution and funding validation. Retain compact long-history bars/features and verdicts beyond six months if feasible; raw high-frequency retention can be shorter.
4. Use several rolling or anchored chronological train/validation/test windows. Purge overlapping trade/label horizons and choose an embargo/gap where needed. Fit all transforms only on training data.
5. Validate SPA/StepM inputs independently: aligned time returns or loss differentials versus an explicit benchmark, dependent/block bootstrap, appropriate studentization, joint resampling across candidates and sensitivity to block length. Do not assume cumulative equity levels are valid test inputs merely because they came from a replay.
6. Freeze the finalist, then open a locked final holdout once. If research changes after seeing it, that period is now development data; wait for new evidence rather than rename it untouched.
7. Run prospective paper at fixed configuration and measured costs. Include no-trade periods, outages and open positions. Reconcile strategy, portfolio and venue-account P&L views.
8. Report net return, confidence interval for mean net return, effective sample count, downside/tail exposure, maximum and duration of drawdown, turnover, long/short contribution, funding and fee decomposition, concentration by day/regime, parameter stability and capacity.
9. Stress fee schedules, measured delay tails, spread expansion, adverse fill assumptions, missing events and funding reversals. Track a preregistered 1.5–2x controllable-cost scenario as one diagnostic, not a universal statistical law or substitute for real tail events.
10. Approve only a documented risk/capital envelope. No strategy is permanently promoted. Monitor economic decay with a predeclared review rule rather than reoptimizing after every losing day.

Durations are planning guides: 30–60 days of uninterrupted target-venue recording is useful for operational validation, and 60–90 days of forward evidence is a useful initial target. Neither proves edge. Low-frequency strategies can require many additional months; highly overlapping trades do not create thousands of independent samples.

## 5. Production architecture and prioritized features

### Live order management — must have

- Narrow common order-intent contract, with separate paper, testnet and live adapters.
- Durable intent/outbox before network send; stable client IDs; signed request/transaction identity recorded safely.
- Per-key nonce serialization and ownership; no multiple active writers.
- Explicit states: created, risk-reserved, submitted, unknown, acknowledged/open, partial, filled, canceled, rejected, expired. Unknown is not a failed order eligible for blind resend.
- Reconcile ambiguous submissions through venue transaction/order/fill/account data before any retry. Exchange execution, not HTTP success, establishes a fill.
- Dedupe fill events, recover account streams and periodically reconcile balances, positions, fees, funding and open orders against venue truth.
- Instrument metadata/minimum size/precision checks; reduce-only; worst acceptable price; protected partial fills; native protective orders where supported.
- Separate live UI/environment banner, isolated account, explicit capital authorization and no automatic scaling or funds movement.

### Independent safety/control — must have

- Entry authorization separate from continuous protection.
- Singleton execution lease with fencing: recorder redundancy must not create duplicate trading writers.
- Default active/passive manual failover, not complex multi-region active-active trading.
- Equity loss, portfolio drawdown, gross/net notional, correlated cluster, funding liability, liquidity and open-order exposure limits.
- Reserve exposure before submission; reductions cannot flip a position.
- Venue/account divergence interlock; escalation for unresolved unknown orders and missing protection.
- Risk-policy changes audited and bound to release; limit increases require explicit approval.

### Data/operations — must have

- Always-on supervised service, time sync, pinned dependencies, startup reconciliation and no new orders after restart until reauthorized.
- External heartbeat monitoring independent of the trading process; two alert channels for critical exposure/protection faults.
- Critical alert delivery queue with retries and acknowledgement; informational digests may be dropped, unresolved exposure alerts may not.
- Data freshness and latency histograms by stream, account reconciliation age and end-to-end execution latency.
- Atomic checksummed archives, confirmed offsite retention, restore drills, bounded resource usage and disk/full/corruption drills.
- Secure key storage using platform keychain/KMS where appropriate; least privilege only where venue actually supports it; segregated small funded account if trading keys have broad capabilities. POSIX 0600 claims must be checked against Windows ACL behavior.
- Audit backup sensitivity: absence of API keys does not make trading history, identifiers or strategy intellectual property non-sensitive. Encrypt offsite evidence and manage access/restore keys.
- SQLite remains reasonable for a single writer if transaction semantics, performance, migrations and restore behavior are proven. No Kafka/Kubernetes requirement just to appear production-ready.

### Operator views — after safety foundations

- Readiness matrix separating data, research, execution, risk, legal and operations gates.
- Total-equity/funding/fee/realized/unrealized P&L, net of cash flows, versus meaningful baselines.
- Execution quality: arrival-price shortfall, spread paid, fill/reject rate, partials and post-fill markouts by order size and regime.
- Strategy evidence cards, immutable candidate registry and an experiment ledger.
- Risk cockpit: unknown orders, uncovered positions, venue divergence, liquidation buffer and correlated exposures.
- Distinct controls for pause entries, cancel entries, flatten and lock; incident runbooks accessible during outages.
- Daily exchange/account reconciliation and exportable cost-basis/funding/fee records for a local tax adviser.

## 6. Illustrative pilot risk envelope

Not personalized sizing; actual capital, financial circumstances and exchange minimums are unknown. Use only a ring-fenced amount whose complete loss is affordable, no borrowed funds, and no dependence on pilot returns for living costs.

For a simple unhedged directional pilot, consider conservative starting constraints such as 0.10–0.25% of pilot equity at planned stop per trade, aggregate open planned risk at or below 0.5%, 0.5–1% daily total-equity loss brake, a 3–5% hard pilot drawdown review, and gross notional no greater than pilot equity. These are design examples, not optimal limits and not guaranteed loss caps; gaps, correlated trades and stops failing can exceed them. A hedged strategy needs separate leg, margin and residual-delta constraints instead of copying this directional envelope.

Sizing sketch: notional <= dollar risk / (stop fraction + stressed execution-cost fraction), then cap by gross exposure, venue minimums, depth, margin and correlation. Example: $1,000 pilot equity, 0.2% planned risk = $2; a 1% stop plus 0.1% stressed execution cost permits about $181.82 notional before the other caps. If the exchange minimum makes the safe order impossible, do not round up into unsafe exposure; stay paper or do not trade that instrument.

## 7. Release schedule and stage exits

Calendar ranges are estimates for a focused developer, with parallel data collection. Research failure can extend or terminate the project.

| Stage | Planning range | Main outputs | Exit evidence |
|---|---|---|---|
| 0: specification/audit | 1–2 weeks | P0 issue tracker, capital/loss mandate, jurisdiction/access review, live permission locked | Each major documented claim mapped to source/tests or marked unresolved |
| 1: data/operations | 2–4 weeks | supervised recorder, sequence recovery, offsite verification, restore tests, endurance run | 24-hour run completed plus multiweek recording; measured coverage; drills passed |
| 2: economic simulation | 2–4 weeks | time-causal depth fills, fee-tier delays, funding settlements, total-equity risk | Golden scenarios and account reconciliation fixtures; no known optimistic systematic fill bias |
| 3: candidate research | 4–8+ weeks | preregistered small trend/reversion families, attempts registry, independent test | Candidate meets frozen net-economics/statistical/risk criteria; otherwise no promotion |
| 4: forward paper | 30–90+ days | fixed release, realistic orders, shadow economic execution and cost attribution | Enough effective observations and periods; no material unexplained reconciliation or risk failure |
| 5: testnet OMS | 2–4 weeks, parallel with stage 4 | signer, nonce ownership, orders, unknown-status recovery, native protection | Restart during submission/open position, delayed ack, duplicate event and disconnect drills pass |
| 6: tiny live pilot | 30–90+ days | affordable ring-fenced operational experiment | Actual fills, fees/funding and reconciliation agree; controls pass; no risk breach; no scaling solely on lucky profit |
| 7: controlled production | ongoing | renewable authorizations, cost/capacity checks, incident reviews | Repeated prospective evidence supports continued operation within mandate |

The 24-hour acceptance specification contains both >=99% healthy and <=30 seconds unhealthy. In a full 86,400-second day, the latter implies about 99.9653% healthy, and is therefore the binding requirement if both use the same clock. Clarify denominators and exclude no inconvenient downtime. Passing this data test says nothing by itself about order handling or alpha.

Never operate stages 4–6 as a promise to recover prior development or trading losses. A deliberately small live probe may be justified to measure fills only after safety and research gates pass; label its purpose and bound its total loss in advance.

## 8. Profitability and scaling economics

Strategy net P&L = trading P&L + net funding - commissions - spread/impact/slippage - borrow/financing - applicable venue/transfer costs. Measure spread and slippage consistently so they are not deducted twice. Business pre-tax profit further subtracts hosting, data, AI and operational costs; after-tax owner income needs jurisdiction-specific analysis. Include capital utilization and opportunity cost when comparing strategies.

Illustration: $1,000 average notional, 100 round trips, 8 bps expected gross edge per round trip, 7 bps total execution drag leaves only $10 before fixed costs and tax. A tiny cost-estimation error removes the profit. High win rate does not fix this: 60% winners at +0.3% and 40% losers at -0.6% produces -0.06% expectation before costs.

Illustrative net monthly return scenarios, not forecasts: at 1%, $1,000 produces $10, $10,000 produces $100 and $50,000 produces $500 before personal tax; at 2% those numbers double. Even 1–2% consistent monthly performance is difficult, non-guaranteed and can involve losing months. Do not reverse-engineer leverage from a desired salary. No assumed positive return should underwrite household obligations.

Scale only after predefined review windows, no unresolved incidents, acceptable actual cost distributions, fresh out-of-sample evidence and demonstrated liquidity capacity. Small 25% capital increases are an example of controlled experimentation, not a mandatory schedule. Revalidate every increase. Fixed overhead can improve with size while market impact worsens. Promotions must specify maximum notional and participation/capacity, not only a strategy ID.

## 9. Commercial-product branch

Profitable proprietary trading and a sellable terminal are different products. If personal alpha remains absent, an evidence/research/operations product could still have value, but customer demand must be independently validated. Before public deployment add authenticated accounts, tenant isolation, authorization, key custody design, privacy/retention policies, billing/support and incident response. Obtain jurisdiction-specific advice before providing discretionary execution, advice, copy trading, performance marketing or holding assets. Browser timezone does not establish residence or tax jurisdiction. Do not market paper returns as audited live returns or promise income.

## 10. Final release definition

A mature release has no missing safety-critical control; exact reproducible strategy/build identity; current venue rules; reliable recording and recoverability; reconciliation against real orders and cash flows; at least one candidate with sufficiently broad prospective net evidence; a documented maximum capital/capacity envelope; always-on protection independent of new-entry authority; incident procedures; exportable records; and an economical operating-cost model. It can stay flat, demote itself and preserve capital when no strategy qualifies.

There is no final feature milestone that makes profit inevitable. Successful operation is a continuing measured process, not a permanently solved strategy.

## Official references checked

- Funding: https://docs.lighter.xyz/trading/funding.md — hourly settlement, impact-price premium, per-market parameters, index-based payment expression.
- Account types: https://docs.lighter.xyz/developers/reference/account-types.md — account-dependent fee and latency schedules. At retrieval, Standard lists 0% maker/taker fees and 300 ms taker/cancel latency; fees and account rules must be rechecked before deployment.
- Order types/matching: https://docs.lighter.xyz/trading/order-types-and-matching.md — IOC versus resting limits, reduce-only, native triggers and price-time matching.
- Production checklist: https://docs.lighter.xyz/developers/going-to-production/production-checklist.md — testnet, metadata, safe retry, nonces, confirmation, sequencing and key handling.

Official pages describe venue policy, not independent assurance of security, solvency, uninterrupted service or future profitability.
