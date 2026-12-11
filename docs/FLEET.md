# Fleet — bounded paper automation

Multiple named bots propose and execute paper orders on the shared `paper-mainnet`
account. Every order flows through the same central executor, reservations, risk
limits and halts as manual orders. There is no alternate fill path, no venue
adapter and no live signing. This is the roadmap's "bounded paper promotion"
increment: it does not approve live trading, agents or strategy profitability.

## Single BTC deployment (roadmap #50)

**Bot fleet ? BTC deployment** shows the qualified forward-paper slot before the
general bot controls. The slot is parked: the offline forward-manifest checker
and fixture scheduler do not create a qualified session. The shared Paper BTC
position, fresh marked notional, reservations, local protection rule, halts and
reconciliation errors come from the Paper snapshot. A flat position does not
imply zero reserved notional. Missing or stale marks cannot price an open position.

Expand **Deployment evidence** for a read-only snapshot of the documented
`data/paper-release-records.sqlite` journal, if installed. Fleet verifies its
history on each opening and displays the selected release ID, manifest and
approval hashes, receipt and approval expiry. A missing or invalid journal
supplies no identity. A historical signature is not current enrollment,
independent evidence of origin, or forward-session authorization. Candidate
attribution and forward metrics remain unknown until there is a qualified,
reconciled session. This card provides no deployment actions.

## Execution authority

`FleetManager` (src/fleet.ts) evaluates each running bot once per second. A bot's
strategy returns a **direction proposal** (`open buy/sell`, `close fraction` or
`hold`); it never sizes orders and never sees the executor. The runner sizes the
order from the bot's own caps, journals the decision with its inputs and risk
checks, then submits a market IOC through `Paper.botOrder()` — which enforces every
existing account-level check: allocation %, per-order/per-gross notional caps,
initial margin and fees, baseline/funding/margin/recovery gates, emergency halt,
venue precision and minimums, fresh-metadata requirements and the single-flight
matcher. Rejections are journaled with the executor's error, never retried blind.

## Explicit gates

- **Automation authorization** is an operator action (`ENABLE PAPER AUTOMATION`
  confirmation) that enables order submission **for the current session only**.
  It is cleared on every server restart and audited both ways.
- Bots start **paused**; a restart never resumes a runner automatically.
- The emergency halt, daily-loss halts and all paper gates override automation.
- **Feed-health guard**: exposure-increasing proposals are refused unless the
  validated Lighter feed has been continuously healthy for the recovery dwell
  (default 60s) with a rolling healthy fraction above 99% (1h window). Counter
  regression or a recording failure latches integrity failure until restart.
  Reductions (closes) are never guard-blocked; the executor still requires
  fresh executable depth for them.

## Per-bot risk caps (in addition to account limits)

`maxNotionalPerOrder`, `maxOpenNotional` (the bot's own open fills minus
reductions), `maxOrdersPerHour`, `cooldownMs` between submissions, and
`maxDailyLossUsd` — a realized-loss stop that pauses the bot for the UTC day and
is journaled and audited. Leverage is clamped to the venue's market limit and 20×.

## Strategies

Strategies are deterministic direction proposals registered in an immutable
registry (`src/strategies/`). One file per strategy; `artifactHash` freezes
id/name/description/param-spec/evaluate source as the artifact identity recorded
in the journal. Built-ins: `breakout-v1` (1s-mid channel breakout),
`mean-reversion-v1` (z-score reversion), `funding-carry-v1` (funding-collecting
side; venue funding semantics remain unverified). Strategies see only validated
book/stats/public-trade context plus a 1s mid-price window maintained per bot.

## Research promotion gate

Fleet manifests serve as paper configuration allowlists. The single-capture
SPA/StepM script produces screening evidence. Independent research approval
requires separate evidence. See [the external-review implementation status](IMPLEMENTATION_STATUS.md).

- **unverified** - no `research/promotions.json` installed. Bots run as before,
  and `GET /api/fleet` labels the mode so the unverified state is never silent.
- **strict** - a valid manifest is installed. `create`/`update` refuse any
  (strategy, params) absent from the allowlist. Running bots record a
  `research-promotion` refusal for ineligible entry proposals. An entry is void once
  the strategy's `artifactHash` changes (code edits invalidate promotions) or
  the params differ in any way.
- **refusing** - a manifest exists but is malformed, or was produced by a
  different verifier version. Every config is refused until research re-runs.

Run `bun run scripts/research-promote.ts --capture <exported-capture.json> --market SYMBOL`
to archive a screening verdict under `research/verdicts/` (git-ignored). The
command refuses manifest installation, including on a PASS. Use `--check`
to inspect the current gate mode.

## Decision journal

`decision_journal` is the latest 5,000 rows. Every committed row also goes
into append-only SQLite `decision_history` in the same transaction. Open
**Bot fleet → Decision journal → Why?** to inspect the saved rationale,
strategy identity, observed inputs, order or observation identifiers, and
the checks actually recorded for that event. **Earlier decisions** reads
from durable history beyond the recent rows. The API accepts
`GET /api/fleet/journal?beforeId=<id>&limit=50` with an exclusive cursor and
optional `botId`. Calls without a cursor still return the recent ring.

Open **Evidence brief** in a BTC decision to see point-in-time typed values with journal citations. Values outside the observed time scope show as Unknown. `GET /api/fleet/evidence-brief?id=<id>` reads the same bounded facts. This deterministic view uses the selected journal entry and applies its own field and timestamp checks. Decision and book receipt times must identify a valid instant with an explicit UTC offset or Z and be exact to the millisecond. An invalid decision time makes the brief unavailable; an invalid book receipt makes its bid and ask Unknown.

- A **hold** is an evaluated strategy proposal. It records selected
  decision-time inputs. Order admission checks are only evaluated for
  actionable proposals.
- A **skip** records the gate that prevented progress, with a stage value
  distinguishing a skipped evaluation from a blocked proposal. It stores
  the observed failure reason even when prices or drawdown are changing.
- A **submit** links the decision and its proposed order by ID. Paper
  outcomes show the executor's returned status and observation ID when
  available. A feed epoch and nonce identify the observed book, while a
  full replay requires separate capture evidence.

Holds are sampled at the first observation of a bot's run, then every 15
minutes of a continuous hold. After a non-hold outcome or operator
pause, the next hold is eligible once 60 seconds have elapsed since the last
hold record. This caps repeated hold samples to one per minute per bot
within a server session. Skips are throttled per bot and stable check,
usually once every 30 seconds. Lifecycle, guard and paper submission records
retain their own journal paths. The history stores observations and sampled
reasons, so gaps between rows carry no per-tick decision count.

Existing rows remain readable and display missing fields as unrecorded.
If a hold or skip write fails, its transaction rolls back, sampling can
retry on another tick, and Fleet shows the session's failure count. A paper
submission still requires its own journal write. This is local evidence and
can be changed by a database administrator.

The read-only agent workflow builds on these records. A later analyst should
receive bounded, as-of evidence from an explicit investigation request and
return claims tied to those records. Verify citations and values in code before
showing the answer. A second model needs demonstrated incremental value on
saved investigations. Evaluate any proposed veto against both the frozen rule
and a deterministic veto baseline, including foregone trades and model costs.
The fleet journal remains the source for its own observed decisions.

The [Fleet analyst benchmark](FLEET_ANALYST_BENCHMARK.md) prepares pinned
questions from the same deterministic brief, grades citations and explicit
unknowns, and attributes Gemini token cost on the bounded synthetic corpus.

## P&L attribution (read this before comparing bots)

Closed legs belong to **the bot that closed them**; fees belong to the fill's
bot. Manual, bot, protection and liquidation orders share one average position
per market, so **open P&L and funding are account-level and not attributable**.
Per-bot realized P&L, fees, closed-trade count and volume come from
`paperAnalytics().bots`. A manual close of a bot-opened position credits the
manual actor — disclosed here deliberately rather than faked.

## Replay backtest

`replayStrategy` (src/backtest-replay.ts) replays a recorded capture prefix
through any registered strategy with **no look-ahead**: a proposal evaluated on
one book update executes at the next update's top of book, with modeled fees
only (no depth walk, funding, halts or liquidation). Captures are bounded
prefixes; results are labeled in-sample evidence and save into the experiments
registry via the Backtest lab's existing promote flow. `POST /api/fleet/backtest`.

## Honest limitations

- Paper only: fills are simulated against public depth with a configured delay.
- Strategies are engineering defaults, not validated edges; the research
  engine's no-look-ahead discipline applies to replay, not to live edge.
- Feed-health criteria are engineering defaults, not approved risk policy.
- The December 2 Azure [24-hour feed acceptance passed](CLOUD_ACCEPTANCE.md#azure-student-subscription).
  Live operation has separate economics, settlement, and operational gates.
