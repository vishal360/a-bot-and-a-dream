# Architecture Research

**Domain:** Agent-assisted perpetuals trading terminal (brownfield ALGORY: venue abstraction, multi-market data, agent trade chain, feedback loop, real-time command deck)
**Researched:** 2026-12-12
**Confidence:** MEDIUM-HIGH overall. Venue and adapter patterns are verified against NautilusTrader, Hummingbot, CCXT and Lighter docs (HIGH). Agent-chain placement is a design judgment grounded in the existing invariants and the TradingAgents paper (MEDIUM). Future-venue specifics (Bybit, prop firms) are from training knowledge only (LOW).

## Standard Architecture

### How reference systems split the problem

| System | Venue boundary | What it teaches ALGORY |
|--------|----------------|------------------------|
| NautilusTrader adapters | `InstrumentProvider` (loads instrument definitions), `DataClient` (subscriptions, normalized data), `ExecutionClient` (submit/amend/cancel, fills, reconciliation), `HttpClient`/`WebSocketClient` (transport), config + factory | Split metadata, data and execution into separate clients. "`OrderSubmitted` means the adapter started submission, not that the venue accepted it." Unknown outcomes resolve through stream, query or reconciliation, never as rejection. Subscriptions and orders do not load instruments implicitly. |
| Hummingbot connectors | Exchange/Derivative class holding `OrderBookTracker` + `OrderBookTrackerDataSource`, `UserStreamTracker`, `ClientOrderTracker` of `InFlightOrder`s, optional `Auth`, `TradeFeeSchema`; perpetuals add `PerpetualTrading` and funding info in the data source | Book maintenance (snapshot + diffs gated on a sequence id, periodic snapshot fallback) belongs in the data client. Fee schema is per venue data, not code. Perpetual concerns (funding, position mode, leverage) are an extension of the spot contract. |
| CCXT unified API | One `Exchange` object per venue; unified `market` structure (`id`, `symbol`, `base`, `quote`, `settle`, `type`, `contract`, `linear`, `contractSize`, `precision`, `limits`, `maker`, `taker`); `has` capability map (`true`, `false`, `'emulated'`, `undefined`); `loadMarkets()` cached per instance, `reload=true` refreshes | Use a unified instrument record plus an explicit capability map so callers check support instead of catching errors. Keep the venue-native `id` (Lighter market index) beside the unified symbol. |
| TradingAgents (arXiv 2412.20138) | Not a venue system. Pipeline: analyst team (parallel) -> bull/bear researcher debate (n rounds, facilitator picks prevailing view) -> trader -> risk team debate (risk-seeking/neutral/conservative) -> fund manager approves | Agents exchange **structured reports through a shared state**; natural language is confined to debates, and each finished debate is written back as a structured record. ALGORY should copy that communication pattern but **not** its authority model: in TradingAgents the LLM fund manager executes, which ALGORY forbids. Note: the current TauricResearch/TradingAgents GitHub README now describes a TypeScript research-only agent that "does not place trades"; the debate graph lives in the paper and older releases. |

### Target system overview

```
┌────────────────────────────── Presentation ──────────────────────────────────┐
│ Command deck (React/Vite, src/web/deck/*)  ← one SSE stream /api/stream       │
│ commands stay POST (same-origin, JSON, existing Host/Origin checks)          │
└───────────────────────────────▲──────────────────────────────────────────────┘
                                │ typed events (seq, topic, payload)
┌───────────────────────────────┴──── Control plane: src/server.ts ────────────┐
│ EventHub (in-process bus + durable outbox for decision/risk topics)          │
└──▲─────────────▲───────────────▲───────────────▲───────────────▲─────────────┘
   │             │               │               │               │
┌──┴─────────┐ ┌─┴────────────┐ ┌┴─────────────┐ ┌┴────────────┐ ┌┴────────────┐
│ Research   │ │ Trade chain  │ │ Paper engine │ │ Risk manager│ │ Ops/health  │
│ loop       │ │ (Paper)      │ │ Paper.submit │ │ (determin.) │ │ watchdog    │
│ Gemini →   │ │ signal→plan→ │ │ = only fill  │ │ veto, halts │ │ alerts      │
│ spec →     │ │ review→PM→   │ │ writer       │ │ drawdown    │ │             │
│ Trials →   │ │ risk→exec    │ └──────▲───────┘ └──────▲──────┘ └─────────────┘
│ Stage A    │ └──────┬───────┘        │                │
└──┬─────────┘        │ TradeIntent    │                │
   │                  └────────────────┴────────────────┘
   │ admit/finish only
┌──┴───────────────┐   ┌─────────────────────────── Venue layer ───────────────┐
│ ResearchTrials   │   │ VenueRegistry → Venue { instruments, marketData,      │
│ (sole admitter)  │   │   funding, fees, paperModel, execution?, nonces? }    │
└──────────────────┘   │ LighterVenue wraps existing lighter-*.ts (unchanged)  │
                       └──────────┬─────────────────────────────┬──────────────┘
                                  │ public data                  │ signed tx (testnet only,
┌─────────────────────────────────▼──────────┐   ┌───────────────▼──────────────┐
│ MarketRecorder (per venue, many markets)   │   │ ExecutionCoordinator         │
│ → SQLite ring + partitioned archive files  │   │ (sole nonce/reservation      │
│ → DatasetCatalog (sha256 per partition)    │   │ owner; separate entry point) │
└────────────────────────────────────────────┘   └──────────────────────────────┘
```

### Component responsibilities

| Component | Owns | Must not | Typical implementation |
|-----------|------|----------|------------------------|
| `Venue` contract | Venue identity, capability map, instrument metadata, normalized market data, funding and fee schedules, Paper fill-model calibration, optional execution client | Allocate nonces, enforce risk, decide trades | TypeScript interfaces in `src/venue.ts`; one implementation file set per venue |
| `VenueDescriptor` | `{ venue, environment, restBase, wsBase, chainId }` as one immutable tuple | Be split into separate settings | Lighter docs say both Lighter and Lighter RH testnets use chain ID 300 and advise to "keep the base URL and chain ID together"; mainnet is 304, RH mainnet 466324 |
| `InstrumentProvider` | Loading and caching `Instrument` records (venue-native market index, unified symbol, tick size, lot size, min size, max leverage, funding interval, fee tier) with a content hash | Be loaded implicitly by a subscription or order (Nautilus rule) | `load()` once, `reload()` explicit, snapshot hash written to evidence |
| `MarketDataClient` | Subscriptions per instrument, book maintenance (snapshot + sequenced diffs), trades, stats, candles; emits normalized events with receive-clock evidence | Write to Paper or the registry | Lighter: one WS carries many `order_book/{MARKET_INDEX}`, `trade/{MARKET_INDEX}`, `market_stats/{MARKET_INDEX}` subscriptions; keepalive at least one frame per 2 min |
| `FundingSource` / `FeeModel` | Funding history and next-rate, fee schedule per order type and account tier | Hard-code Lighter's zero fees anywhere outside the Lighter fee model | Data records versioned by hash, like Hummingbot's `TradeFeeSchema` |
| `PaperFillModel` (per venue) | Latency (700 ms for Lighter), adverse-cost calibration, `matchIOC` parameters | Be shared across venues without fresh calibration | Wrap existing `matchIOC` and `src/paper-fee-matching.ts` |
| `ExecutionClient` (optional capability) | Building and signing venue transactions, send, status query, fill/position reconciliation reports | Choose nonces, retry ambiguous sends, run on mainnet | Generalizes today's `VenueSigningAdapter.send()`; Lighter testnet bridge is the first implementation |
| `NonceSource` (capability, not allocator) | Declaring nonce semantics (`sequence-per-api-key`, `timestamp-window`, `none`) and reading the venue's current nonce for reconciliation | Hand out nonces | Coordinator calls it only on recovery |
| `ExecutionCoordinator` (unchanged authority) | Nonce allocation and fencing, reservations, leases, caps, halts, cancel-only recovery | Be imported by `src/server.ts` | Existing `src/execution-coordinator.ts`; gains a venue-neutral `ExecutionClient` input |
| `MarketRecorder` | Recording all configured instruments of a venue, gap and continuity evidence per instrument, export before ring eviction | Change the 18 observer-pinned feed files | New process or script next to `scripts/record-btc-archive.ts`, built on `MarketDataClient` |
| `DatasetCatalog` | Partition index `venue/env/instrument/kind/date`, sha256 per partition, continuity windows per instrument | Stitch discontinuous windows | Extends `src/btc-dataset-catalog.ts` ideas into a venue-neutral catalog |
| Stage A v2 evaluator | Deterministic scoring of a frozen `HypothesisSpec` on catalogued tapes for one or more instruments | Run without `ResearchTrials.admit*` first | New module; leaves pinned `src/btc-stage-a.ts` intact for replication |
| `ResearchTrials` | Sole admission of scored runs, attempt census, holdouts | Accept LLM writes directly | Existing; gains a lane and admit method for v2 specs |
| Research loop | Calling Gemini specialists per declared family, schema-validating output into `HypothesisSpec`, budget gate, submitting to Stage A via the registry | Score, register or promote anything itself | Server-side service with durable job rows (pattern of `ResearchJobs`) |
| `FeedbackLedger` | Append-only links: proposal -> spec hash -> trial id -> Stage A verdict / rejection reason / Paper outcome; builds hashed feedback briefs | Expose sealed holdout results or Paper P&L of unfrozen periods | SQLite tables + pure brief builder |
| Trade chain | Moving a `TradeIntent` through signal, plan, review, portfolio, risk, execute stages with a journal record per stage | Create, enlarge or re-price an order from LLM output | Deterministic state machine with durable stage rows |
| Portfolio manager | Deterministic sizing across strategies and markets (allocation, correlation clusters, per-market caps) | Call an LLM for sizing | Pure function over account snapshot + intent |
| Risk manager | Final deterministic veto: leverage, daily 6% stop, 30% drawdown halt, notional and pending caps, venue/prop account rules | Be bypassable by any upstream stage | Existing `ExecutionRisk`, Paper risk days, coordinator caps, plus multi-market aggregation |
| `EventHub` + stream | Typed in-process events, durable outbox for decision/risk/halt topics, one multiplexed SSE endpoint with resume | Accept commands | Generalizes `src/paper-updates.ts` (already SSE via `ReadableStream`) |

## Recommended Project Structure

The repo uses a flat `src/` with filename prefixes. Keep that convention; add prefixes instead of new folders, except for UI.

```
src/
├── venue.ts                    # Venue, VenueDescriptor, Instrument, capability map, event types
├── venue-registry.ts           # builds venues from config; environment allowlist
├── venue-lighter.ts            # LighterVenue: composes existing lighter-*.ts modules
├── venue-lighter-instruments.ts# market list/metadata loader + hash
├── venue-lighter-execution.ts  # ExecutionClient over lighter-testnet-adapter.ts
├── venue-conformance.ts        # shared conformance checks every venue must pass
├── market-recorder.ts          # multi-instrument recording over MarketDataClient
├── market-catalog.ts           # partition index, continuity windows per instrument
├── stage-a-v2.ts               # multi-instrument Stage A (btc-stage-a.ts untouched)
├── hypothesis-spec.ts          # frozen spec schema per strategy family
├── research-loop.ts            # Gemini specialists → spec → Trials → Stage A
├── feedback-ledger.ts          # proposal/outcome links + hashed briefs
├── chain.ts                    # TradeIntent, stage records, state machine
├── chain-review.ts             # LLM reviewer debate (advisory, veto-only)
├── chain-portfolio.ts          # deterministic sizing
├── chain-risk.ts               # deterministic multi-market veto (wraps existing risk)
├── events.ts                   # EventHub, topics, durable outbox
├── events-stream.ts            # GET /api/stream SSE with Last-Event-ID resume
└── web/deck/                   # command-deck panels and a single stream store
tests/venue-conformance/        # one suite run against fixture and Lighter venues
```

### Structure rationale

- **`venue-*` files wrap, not edit, the Lighter modules.** Many engine and feed files are sha256-pinned (CONCERNS.md: "Any edit to a pinned engine file invalidates earlier receipts"). A composing wrapper delivers "Lighter first, no behavior change" without touching the 18 observer-pinned files or `src/btc-stage-a.ts`.
- **`chain-*` sits beside, not inside, `fleet.ts`.** Fleet already ticks paper bots; the trade chain becomes the path Fleet's strategies submit through, so Fleet calls `chain.propose()` instead of `paper.botOrder` directly.
- **Conformance tests per venue** copy the Nautilus/Hummingbot habit of one behavioral contract that every adapter must pass. Bybit or a prop platform later is "implement until conformance passes".

## Architectural Patterns

### Pattern 1: Capability-declared venue contract

**What:** A venue exposes required data capabilities and optional execution capabilities, with a CCXT-style `has` map. Callers branch on capabilities, never on venue names.
**When to use:** Every venue-touching call outside `venue-*` files.
**Trade-offs:** More types up front. The Lighter-specific concepts (Standard vs Premium order fees, integer market index, sequence nonces per API key) need a home: put them in `Instrument.native` and `FeeModel`, not in the shared contract.

```typescript
export interface VenueDescriptor {
  venue: 'lighter' | string; environment: 'mainnet' | 'testnet' | 'fixture';
  restBase: string; wsBase: string; chainId: string;   // one tuple, never split
}
export interface Venue {
  descriptor: VenueDescriptor;
  has: Readonly<Record<VenueCapability, true | false | 'emulated'>>;
  instruments: InstrumentProvider;          // load(), reload(), get(id), snapshotSha256
  marketData: MarketDataClient;             // subscribe(id, kinds) -> AsyncIterable<MarketEvent>
  funding: FundingSource; fees: FeeModel; paperModel: PaperFillModel;
  execution?: ExecutionClient;              // absent for mainnet in this milestone
  nonces?: NonceSource;                     // semantics + read-only current value
}
export interface InstrumentId { venue: string; environment: string; native: string } // e.g. lighter/mainnet/1
```

### Pattern 2: Single serialization point for side effects

**What:** Every opening order, from any strategy or market, becomes a `TradeIntent` that reaches exactly one writer: `Paper.submit` in Paper, `ExecutionCoordinator` for testnet. Nonces are allocated only in the coordinator, queued per `(account, apiKeyIndex)`.
**When to use:** Always. The trade chain, Fleet and the manual UI all converge here.
**Trade-offs:** Submissions on one API key are serialized. That is fine at medium horizon and is what sequence-nonce venues require. Nautilus's rule applies: an `unknown` send result blocks the key until reconciliation.

### Pattern 3: Structured shared state, debate confined and recorded (from TradingAgents)

**What:** Stages read and write typed records keyed by `intentId`. LLM natural language appears only inside the reviewer debate, which ends in a structured verdict `{ decision: 'no-objection' | 'object', reasons[], citedEvidence[] }`.
**When to use:** Research loop and trade chain.
**Trade-offs:** Less "agentic" freedom. In return, every stage is replayable and diffable.

### Pattern 4: Monotone authority (LLMs can only subtract)

**What:** An LLM stage can block or shrink an intent; it can never create, enlarge, re-price or extend an order. Closes, flatten and kill switch bypass every LLM stage.
**When to use:** Trade chain reviewer and any future LLM in the path.
**Trade-offs:** The planner that originates intents is a registered deterministic strategy (from `StrategyRegistry`, promoted via the registry and operator-signed release). An LLM "planner" may attach a narrative, not the order fields. This is the only reading consistent with "LLMs never get write access to orders" and "agents that change live behavior trade-by-trade" being out of scope.

### Pattern 5: Shadow first, then authority

**What:** A new LLM veto runs in shadow (its verdict journaled, not enforced) and is scored by the existing shadow-veto comparator (`src/btc-shadow-veto.ts` paired counterfactual P&L) before an operator-signed release lets it block.
**Why:** A reviewer that vetoes trades is itself a strategy filter. Without measurement it can silently select noise, which is exactly what the core value forbids.

### Pattern 6: Hash-chained decision journal

**What:** Each stage record stores `prevHash`, its inputs by hash (book digest, instrument snapshot hash, feature snapshot, prompt template hash, model id, response hash, token cost) and the output. Extend `decision_journal` rather than adding a second journal.
**Trade-offs:** Slightly larger rows; in return the deck can render a verifiable chain and an audit can detect edits.

## Data Flow

### Flow 1: Market data (recording, Paper, UI)

```
Lighter WS (order_book/i, trade/i, market_stats/i …, one socket)
  → LighterVenue.marketData (book rebuild, clock evidence)
  ├→ MarketRecorder → SQLite ring → archive partitions → DatasetCatalog (sha256)
  ├→ Paper (per-instrument book cache for matchIOC)
  ├→ Risk manager (marks, funding)
  └→ EventHub topic market.<instrument> (coalesced, e.g. 4 Hz top-N) → SSE → deck
```

Direction is one-way from venue to consumers. Nothing downstream writes back into the venue layer except the coordinator's `ExecutionClient` calls.

### Flow 2: Research loop (slow cadence, never per trade)

```
Family catalog (declared families) + FeedbackLedger brief (hashed)
  → Gemini specialist (budget gate: AgentUsage ledger, hard monthly cap)
  → strict JSON → HypothesisSpec validator (reject = counted as a failed attempt)
  → ResearchTrials.admit (registration BEFORE scoring)
  → Stage A v2 on DatasetCatalog tapes (Python stats via hashed subprocess)
  → ResearchTrials.finish (verdict)
  → FeedbackLedger append (proposal ↔ trial ↔ verdict ↔ reason)
  → [operator-signed release] → StrategyRegistry → Fleet in Paper
```

### Flow 3: Trade chain in Paper

```
Fleet tick → registered strategy signal (deterministic)        [journal: signal]
  → Planner builds TradeIntent{instrument, side, qty, limit, ttl, strategyId} [journal: plan]
  → Reviewer debate (Gemini, advisory; shadow until released)  [journal: review]
      budget exhausted or timeout → openings blocked (fail closed)
  → Portfolio manager sizes ≤ plan qty (deterministic)         [journal: portfolio]
  → Risk manager veto (deterministic, final)                   [journal: risk]
  → Executor: re-check TTL, book freshness, collar → Paper.submit [journal: execution]
  → Fill/settlement → outcome links to FeedbackLedger          [journal: outcome]
Every stage → EventHub topic chain.<intentId> → SSE → deck debate/veto view
```

Each stage can only pass, shrink or reject. The intent carries a TTL because a Gemini round trip takes seconds; the executor re-prices against the current book and refuses stale intents.

### Flow 4: Feedback loop

```
FeedbackLedger rows (development windows only)
  → pure brief builder (deterministic ordering, size cap, campaign attempt census)
  → brief sha256 recorded on the next proposal
```

The agent's "memory" is the reproducible brief, not hidden model state. Sealed holdout outcomes and post-freeze Paper results are excluded so feedback cannot leak evaluation data into new proposals. Including the attempt census lets the agent see the multiplicity cost of each new try.

### Flow 5: UI stream

- One SSE endpoint `GET /api/stream?topics=…` carrying `{seq, topic, ts, payload}`; `Last-Event-ID` resumes from the durable outbox for decision, risk and halt topics. Market topics are lossy and coalesced.
- SSE over WebSocket because traffic is server-to-client, commands already go through validated POSTs, the existing `paper-updates.ts` stream proves the pattern under the current CSP and Host/Origin checks, and browsers reconnect automatically. Use one multiplexed stream, since browsers cap HTTP/1.1 connections per origin (about six) and separate per-panel streams would exhaust them.
- The UI holds one stream store (subscribe once, panels select slices) and replaces the 3 s `/api/state` polling gradually.

### State management

| State | Authority | Store |
|-------|-----------|-------|
| Instruments | Venue `InstrumentProvider` snapshot (hashed) | SQLite + evidence file |
| Recorded data | MarketRecorder | SQLite ring, archive partitions |
| Trials, attempts, holdouts | `ResearchTrials` | Trials DB |
| Strategies loaded | `StrategyRegistry` via signed release | `strategies` + release records |
| Intents and stage records | Trade chain | `decision_journal` (extended) |
| Fills, ledger | `Paper.submit` | `paper_*` tables |
| Nonces, OMS orders | `ExecutionCoordinator` | OMS DB |
| UI view state | Browser only | Stream store |

## Scaling Considerations

The scale axis here is markets, strategies and agent calls, not users.

| Scale | Adjustment |
|-------|------------|
| 1 venue, ~10 markets, ~5 strategies | Single process is fine. One WS per venue, per-instrument book caches, SQLite WAL. |
| 1 venue, all Lighter perps (~100), tens of strategies | Move recording to its own process (already the pattern for BTC recording) so a recorder crash or backpressure cannot stall Paper. Coalesce UI market events. Archive in columnar files read by DuckDB for Stage A. |
| Multiple venues | One recorder process per venue. Venue-neutral catalog. Risk aggregates per account and per correlation cluster across venues. |

### Scaling priorities

1. **Event loop starvation:** book rebuild for many markets on the server loop competes with Paper and Fleet ticks. Measure per-message cost early. Keep only traded markets' full books in the server; record the rest in the recorder process.
2. **Gemini budget, not CPU:** around $10/month caps reviewer calls per day. Gate reviewer calls to openings of strategies that are already released, and fall back to "openings blocked" when the cap is reached.

## Anti-Patterns

### Anti-Pattern 1: Refactoring pinned Lighter files into the interface
**What people do:** Edit `lighter-stream.ts` and friends so they "implement" `Venue`.
**Why it's wrong:** Invalidates observer pins and receipts; turns a no-behavior-change step into a feed release.
**Do this instead:** `LighterVenue` composes the existing modules. Prove equivalence with a parity test: BTC Paper replay through the new path yields identical ledger bytes.

### Anti-Pattern 2: Nonces inside the adapter
**What people do:** The adapter increments a nonce counter per send (common in SDK examples).
**Why it's wrong:** Duplicates the coordinator's durable fencing; two writers race on restart.
**Do this instead:** Adapter declares nonce semantics and can read the venue's value; the coordinator allocates.

### Anti-Pattern 3: LLM in the planner seat with order fields
**What people do:** Copy TradingAgents, where the trader and fund manager are LLMs that set size and approve execution.
**Why it's wrong:** Violates the authority boundary and makes every trade an unregistered, uncounted hypothesis.
**Do this instead:** Deterministic registered strategies originate intents; LLMs critique and may veto.

### Anti-Pattern 4: LangGraph in the server trade path
**What people do:** Reuse the Workbench's LangGraph graph for the live chain.
**Why it's wrong:** The Workbench package has its own dependencies and fixture-only authority, and the server deliberately avoids loading LangGraph. The chain is mostly deterministic with one or two LLM calls.
**Do this instead:** A plain TypeScript state machine with durable stage rows. LangGraph stays in the Workbench for offline research jobs.

### Anti-Pattern 5: Per-instrument assumptions leaking from BTC
**What people do:** Keep `market_id: 1`, BTC tick/lot sizes, or BTC-specific collars in shared code.
**Why it's wrong:** Silent mis-sizing on ETH/SOL. A grep of `src/` shows market-id/BTC references in about 46 files.
**Do this instead:** Every sizing, rounding and collar call takes an `Instrument`. Audit those files during the venue phase and classify each reference as BTC-evidence (keep) or shared logic (generalize).

### Anti-Pattern 6: Feedback as chat history
**What people do:** Append prior conversations to the prompt.
**Why it's wrong:** Not reproducible, unbounded, and can leak holdout or Paper outcomes.
**Do this instead:** Hashed, bounded briefs from the FeedbackLedger.

## Integration Points

### External services

| Service | Integration pattern | Notes |
|---------|---------------------|-------|
| Lighter mainnet public | WS `wss://mainnet.zklighter.elliot.ai/stream`, REST `/api/v1/` | Read-only. Keepalive at least one frame per 2 min; app-level `{"type":"ping"}` counts toward message limits, protocol ping frames do not. Slow-client writes time out after 250 ms, so read continuously. `market_stats` lists accept up to 500 market ids. |
| Lighter testnet (chain 300) | Same protocol, `api.testnet.lighter.xyz` | Lighter RH testnet also uses chain 300; identify by `(restBase, chainId)`. |
| Gemini API | Server-side call from research loop and reviewer, through `AgentUsage` ledger | Hard monthly cap enforced before the call; prompts and responses hashed into the journal. |
| Bybit (future) | HMAC-signed REST + private WS; timestamp/recv-window replay protection instead of sequence nonces; nonzero maker/taker fees; hedge vs one-way position modes | LOW confidence, training data only. Confirms the need for `NonceSource` semantics and per-venue `FeeModel`. |
| Prop-firm platforms (future) | Venue plus an `AccountRules` record (max daily loss, trailing drawdown, allowed instruments, trading windows) | LOW confidence. Risk manager applies the stricter of ALGORY limits and firm rules. Add the `AccountRules` slot to the descriptor now, empty for Lighter. |

### Internal boundaries

| Boundary | Communication | Notes |
|----------|---------------|-------|
| Venue → Recorder/Paper/Risk | Async iterables of normalized events | One-way. |
| Research loop → ResearchTrials | Direct call `admit*`/`finish` | Only path to scored results. |
| Trade chain → Paper | `Paper.submit(intent)` | Only fill writer; authorization token re-checked at settlement. |
| Trade chain → Coordinator (testnet drills) | Separate reviewed entry point, not `server.ts` | Preserves "coordinator never imported by server". |
| Services → EventHub | `hub.emit(topic, payload)` | Fire-and-forget for market topics; outbox write in the same transaction as the journal row for decision topics. |
| Server → UI | SSE stream, POST commands | No commands over the stream. |
| Operator → releases | Ed25519 signed approvals | Required to load a strategy, enforce a reviewer veto, resume after halts. |

## Suggested Build Order

Dependencies drive the order. Items on the same line can run in parallel.

1. **CI stabilization** (already planned first). Pins and Windows leg protect every later refactor.
2. **Venue contract + LighterVenue wrapper + conformance suite + BTC parity test.** Everything multi-market depends on `Instrument`. Start with `InstrumentProvider` and `MarketDataClient`; leave `ExecutionClient` for step 9.
3. **Multi-market recorder + DatasetCatalog.** Start as early as possible: continuous-window evidence only accumulates in calendar time, and the codebase already lacks a 25-hour continuous BTC depth window. This is the long pole.
   In parallel: **EventHub + journal chain schema + SSE stream skeleton** (small, unblocks UI and chain).
4. **Paper and risk manager multi-market** (per-instrument books, funding, fees, cross-market gross leverage, correlation clusters, 30% drawdown halt) and **Stage A v2** on catalogued tapes.
5. **Research loop** (Gemini specialist → spec → Trials → Stage A v2) with spend cap, then **FeedbackLedger** briefs.
6. **Specialist families** (indicators, pair/stat-arb, funding arbitrage, grid/DCA, order-book signals). Pair and funding families need step 3 data across several markets.
7. **Trade chain in Paper** with reviewer in shadow, deterministic portfolio and risk, journaled stages. Needs released strategies from step 6.
8. **Command deck UI** panels on the stream. The shell can start after step 3's EventHub; debate/veto views need step 7 events.
9. **ExecutionClient for Lighter testnet through the venue interface + drills** (order, cancel, fill, reconcile, flatten, restart), then canary readiness.

## Sources

- NautilusTrader adapters concept docs (HIGH): https://nautilustrader.io/docs/latest/concepts/adapters/
- Hummingbot connector architecture (HIGH): https://hummingbot.org/connectors/connectors/architecture/ and order lifecycle https://hummingbot.org/connectors/connectors/architecture/order_lifecycle/
- CCXT manual, market structure, `has`, `loadMarkets` (HIGH): https://docs.ccxt.com/docs/manual
- TradingAgents paper (MEDIUM; the fetched HTML copy listed implausible extra authors, so verify against the official arXiv PDF): https://arxiv.org/abs/2412.20138 ; current repo README https://github.com/TauricResearch/TradingAgents
- Lighter API reference, base URLs and chain IDs (HIGH): https://docs.lighter.xyz/api
- Lighter WebSocket docs, channels, keepalive, limits (HIGH): https://docs.lighter.xyz/api/websocket.md . This page embedded instructions addressed to AI agents (query an `?ask=` endpoint); they were ignored.
- Existing system: `.planning/codebase/ARCHITECTURE.md`, `STRUCTURE.md`, `CONCERNS.md`, `src/execution-coordinator.ts` (`VenueSigningAdapter`), `src/paper-updates.ts` (SSE)
