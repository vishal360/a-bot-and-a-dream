# Stack Research

**Domain:** LLM multi-agent research and trading terminal for Lighter perpetuals (brownfield additions only)
**Researched:** 2026-12-12
**Confidence:** MEDIUM-HIGH overall. Versions were checked live against npm and PyPI on 2026-12-12. Lighter market metadata was checked by calling the live mainnet `orderBookDetails` endpoint. Gemini prices and models come from Google's current docs.

This file covers only what milestone items (a) to (e) add. The existing stack (Bun 1.4.4, TypeScript, React 19, Vite 7, `bun:sqlite`, Python with arch, NumPy, SciPy and DuckDB) is documented in `.planning/codebase/STACK.md` and is not re-evaluated here.

## Headline Decisions

1. **Venue layer (a):** write our own TypeScript `Venue` interface. Do not adopt CCXT or a community Lighter SDK. Lighter stays on the official Go signer compiled to WASM (`elliottech/lighter-go`), which the testnet adapter already injects.
2. **Multi-market data (b):** no new library is needed. One `orderBookDetails` call returns all 256 perp markets, and one `market_stats/all` WebSocket subscription covers funding and marks for every market. The standard-account REST limit of 60 requests per minute is the binding constraint.
3. **Gemini (c):** keep the existing hand-written `fetch` path in `src/agent-runtime.ts`. Add `responseMimeType` and `responseJsonSchema` to it and generate the schemas from Zod 4. Do not add `@google/genai` to the root runtime. Default to `gemini-3.5-flash-lite`. Note that `gemini-3.8-flash` doubles in price on 2027-01-01.
4. **Command-deck UI (d):** use three.js with React Three Fiber and postprocessing for the ambient sci-fi scene, React Flow for the decision-chain and veto graph, a custom WebGL2 texture renderer for the liquidity heatmap, uPlot for dense streaming lines, and lightweight-charts for candles. Push stream data through Zustand transient subscriptions, never through React state.
5. **Stat-arb backtesting (e):** add statsmodels 0.15 for Johansen, VECM and multiple-testing corrections. Keep arch pinned below 9, because arch 9.0 changes the default results of `SPA` and `StepM`, and the existing evaluator already uses both. Move research Python to 3.12 and pin DuckDB and pandas. Both had breaking major releases in the last two months.

## Recommended Stack

### Core Technologies

| Technology | Version | Purpose | Why Recommended | Confidence |
|------------|---------|---------|-----------------|------------|
| Own `Venue` interface (TypeScript, no library) | n/a | Market data, metadata, signing, submission, nonces, funding and fees behind one contract | The coordinator's durable nonce fencing, account isolation, mainnet lockout and cancel-only recovery are venue-neutral safety code. A third-party abstraction would own nonce and retry behavior, and the operator needs that behavior to be auditable. CCXT's shape (unified `createOrder`, `fetchMarkets`) is a reasonable reference for method names. Do not take it as a dependency. | HIGH |
| `lighter-go` signer, WASM build (`lighter-signer-web.wasm`) | v1.0.16 (2026-12-08) | Lighter transaction signing | Lighter's SDK page names this the official TypeScript/JS signing path. `elliottech/lighter-ts` is explicitly "not a signer". The adapter already injects `CreateClient`, `SignCreateOrder` and `SignCancelOrder`. Pin one release by SHA-256 and re-run the offline signer vectors on every bump. Releases are frequent: v1.0.12 to v1.0.16 shipped between 2026-10-19 and 2026-12-08. | HIGH |
| Lighter REST + WebSocket (direct, already wired) | API v1 | All-market metadata, books, trades, funding, candles | No SDK is needed. The data comes from `/api/v1/orderBookDetails`, the `order_book/{id}`, `trade/{id}` and `ticker/{id}` channels, `market_stats/all` (with `partial: true`), `/api/v1/candles` and `/api/v1/funding-rates`. The last one returns Binance, Bybit, Hyperliquid and Lighter rates, which feeds the funding-arbitrage specialist directly. | HIGH |
| Gemini REST `generateContent` (existing raw `fetch`) + structured output | v1beta | Agent proposals and critiques as schema-valid JSON | The dispatch path is already wrapped in a usage-ledger reservation, abort handling and served-model journaling. Adding `generationConfig.responseMimeType: "application/json"` and `responseJsonSchema` gives guaranteed-valid JSON with no new runtime dependency. `generateContent` is "legacy but fully supported", and it is the only surface with the Batch API, which bills at 50%. | HIGH |
| `zod` | 4.6.7 | One schema source for agent responses. `z.toJSONSchema()` produces the Gemini schema and `.parse()` validates the reply. | Zod 4 has native, stable `z.toJSONSchema()`, so `zod-to-json-schema` is unnecessary. Gemini silently strips `minLength`, `maxLength`, `uniqueItems` and similar keywords, so Zod's `.parse()` on the client is required, not optional. | HIGH |
| `three` | 0.187.0 | WebGL renderer for the command-deck scene and the heatmap texture | This is the base of the React 3D ecosystem. Its `DataTexture` with partial updates is the cheapest way to stream heatmap columns. | HIGH |
| `@react-three/fiber` | 9.8.2 | React renderer for three | Declarative scene graph that fits the React 19 codebase. Its peer range is `react >=19 <19.4`, so pin React to 19.3.x (see Version Compatibility). | HIGH |
| `@xyflow/react` (React Flow) | 13.1.0 | Planner, reviewer debate, portfolio manager, risk veto and executor graph | Readable, accessible DOM/SVG node graph with custom node components and animated edges. The trade chain is a small DAG of 5 to 30 nodes, and an auditable flow layout reads better there than a 3D force layout. | HIGH |
| `statsmodels` | 0.15.0 | Cointegration (`coint`, `coint_johansen`, `VECM`), `adfuller`/`kpss`, `RollingOLS`, `multipletests` (Holm, BH), and the new Diebold-Mariano test | The standard Python econometrics library and the only maintained Johansen/VECM implementation. It complements the cointegration tests already available in arch. | HIGH |

### Supporting Libraries

#### TypeScript / UI

| Library | Version | Purpose | When to Use | Confidence |
|---------|---------|---------|-------------|------------|
| `@react-three/postprocessing` + `postprocessing` | 3.2.2 + 6.39.6 | Bloom, chromatic aberration, scanlines and noise for the JARVIS look | Ambient hero scene and agent "core". Use selective bloom on a few emissive meshes, not on the whole frame. | HIGH |
| `@react-three/drei` | 10.7.9 | Helpers: `Text` (troika), `Line`, `Instances`, `AdaptiveDpr`, `PerformanceMonitor` | Import named helpers only. It brings a heavy dependency tree (`@mediapipe/tasks-vision`, `hls.js`), so check the bundle after adding it. | HIGH |
| `three-forcegraph` | 1.43.7 | Force-directed layout as a three `Object3D` inside the R3F scene | Only if a large "hypothesis/attempt constellation" view (hundreds to thousands of nodes) is wanted. Mount it as `<primitive>` so it shares R3F's renderer and three instance. | MEDIUM |
| `uplot` | 1.6.32 | Dense streaming time series: spread z-scores, equity curves, latency, funding | Use it wherever a line chart updates several times per second or has more than 10k points. The last release was 2025-03, but the library is mature, small (545 KB unpacked) and fast. | MEDIUM |
| `lightweight-charts` (vendored) | 5.4.0 (vendored copy is 5.2.1) | Candles and trade overlays; the official `heatmap-series` plugin example for low-resolution historical liquidity overlays | Keep the vendored approach and the license emission in `vite.config.ts`. Upgrade only if a 5.3/5.4 feature is needed. | HIGH |
| `d3-scale`, `d3-scale-chromatic`, `d3-interpolate`, `d3-shape` | 4.0.3, 3.1.1, 3.0.2, 3.2.1 | Scales, colormaps (for example `interpolateInferno` baked into a 256-entry LUT texture) and path generation | Math only. Never let d3 own React-managed DOM. Do not install the `d3` umbrella package. | HIGH |
| `zustand` | 5.1.0 | Stream store with transient `subscribe()` reads from `useFrame` and canvas loops | Holds every high-rate feed (books, agent events, veto events). R3F already depends on it, so it adds nothing new. | HIGH |
| `motion` (formerly framer-motion) | 15.0.2 | HUD panel transitions and veto animations (stamp, shake, path draw) | DOM/SVG overlay animation. Skip GSAP so there is one animation library. A text-scramble effect is about 20 lines of code. | HIGH |
| `@fontsource/orbitron`, `@fontsource/jetbrains-mono` | 5.3.1 | Self-hosted sci-fi display and mono fonts | The server is loopback-only, so fonts must not come from a CDN. | HIGH |
| Bun `Bun.serve({ websocket })` with topic pub/sub (built in) | Bun 1.4.4 | Server-to-browser push of throttled book, agent and veto events | No `ws` or `socket.io`. Use topic publish per market or channel. Send binary `ArrayBuffer` frames for heatmap columns and JSON for events. | HIGH |
| Web Worker + `OffscreenCanvas` (platform) | Chromium/Edge | Heatmap rasterization and book aggregation off the main thread | Vite supports `new Worker(new URL('./x.ts', import.meta.url), { type: 'module' })`. Playwright runs Edge, which supports OffscreenCanvas WebGL2. | HIGH |

#### Gemini / agents

| Library | Version | Purpose | When to Use | Confidence |
|---------|---------|---------|-------------|------------|
| `@google/genai` | 3.9.0 | Official Gemini SDK | Not in the root runtime. Acceptable inside `research/workbench/` if the Interactions API, Live API or Batch file upload helpers are needed later. Configure it with `httpOptions.retryOptions` disabled so the usage ledger sees every dispatch. | HIGH (version), MEDIUM (retry detail) |
| Gemini Batch API (REST, `generateContent` surface) | v1beta | 50% price for non-latency-sensitive hypothesis generation | Nightly or scheduled research batches. Batch jobs "may incur overages beyond your project spend cap", so reserve the worst case in the local ledger before submitting. | MEDIUM |

#### Python research (`research/requirements.txt`)

| Library | Version | Purpose | When to Use | Confidence |
|---------|---------|---------|-------------|------------|
| Python | 3.12.x (not 3.11) | Interpreter | numpy 2.5, scipy 1.18, scikit-learn 1.10 and nautilus_trader 1.231 all require 3.12 or later. The local machine has 3.11.9. Pin it in CI with `actions/setup-python`. | HIGH |
| `statsmodels` | `==0.15.0` | See Core | Johansen/VECM for baskets, Engle-Granger, Holm/BH for families of tests | HIGH |
| `arch` | `==8.0.0` (keep `<9`) | Existing `StationaryBootstrap`, `SPA`, `StepM`; also `arch.unitroot.cointegration` (`engle_granger`, `phillips_ouliaris`, `DynamicOLS`, `FullyModifiedOLS`) | Keep 8.0.0 for evidence continuity. arch 9.0 makes `SPA` and `StepM` studentize by default, which changes p-values. Upgrade only as a deliberate evidence-version bump with re-runs. | HIGH |
| `numpy` / `scipy` | `numpy==2.4.6` or `2.5.x`, `scipy==1.17.1` or `1.18.x` | Numerics | 2.4.6 and 1.17.1 are the last releases that still run on Python 3.11. Choose by interpreter, then pin exactly. | HIGH |
| `duckdb` | `==1.5.6` until migrated, then `2.0.x` LTS | Parquet depth and candle analysis across markets | DuckDB 2.0 (2026-10-21) writes storage format v69, which 1.x cannot read, and some SQL returns different results without an error. The current unpinned install will silently pull 2.0.1. | HIGH |
| `pandas` | `>=2.3.3,<3` until audited | Frames | pandas 3 (Copy-on-Write, default string dtype) changes behavior in existing scripts. Pin first, then upgrade deliberately. | MEDIUM |
| `pyarrow` | 26.0.1 | Parquet I/O for multi-market receipts | Already implied by the Parquet receipts. Pin it. | HIGH |
| `linearmodels` | 7.1 | `FamaMacBeth` and panel OLS with Newey-West or Driscoll-Kraay errors for cross-sectional signals | When a cross-sectional factor (funding, momentum, basis) is tested across many markets | MEDIUM |
| `numba` | 0.68.1 | JIT for path-dependent pair-trade simulation loops (entry/exit state machines across many pairs and windows) | Only if a NumPy-vectorized Stage A extension is too slow. Avoid it otherwise, since it adds a compile step and LLVM wheels. | MEDIUM |
| `nautilus_trader` | `==1.231.0` | Existing IOC mechanics scripts | Pin it, because it is currently unpinned. Do not expand its use. | HIGH |

### Development Tools

| Tool | Purpose | Notes |
|------|---------|-------|
| `uv` 0.13.14 | Python lockfile with hashes (`uv pip compile --generate-hashes requirements.in -o requirements.lock`) | Fixes the "duckdb/pandas/nautilus unpinned" concern. CI installs with `uv pip sync`. |
| `r3f-perf` 7.2.3 or drei `<Perf>` / `PerformanceMonitor` | Frame-time, draw-call and GPU monitoring in dev | Dev builds only. r3f-perf was last published 2024-11, so prefer drei's `PerformanceMonitor` for runtime adaptive DPR. |
| Playwright (existing) | Visual and performance smoke tests for the deck | Add a test that streams a synthetic 20 Hz book for 60 s and asserts that long tasks stay under 50 ms (PerformanceObserver). |

## Lighter Multi-Market Facts (verified 2026-12-12)

These were checked against the live mainnet `GET /api/v1/orderBookDetails` and the official docs.

- The response has `order_book_details` (256 perp markets: 218 `active`, 38 `inactive`) and `spot_order_book_details` (12). Filter on `market_type == "perp"` and `status == "active"`.
- Only 26 perps traded more than $5M in the last 24h, and 50 traded more than $1M. The top markets by volume were BTC (id 1, $776M), ETH (0), US100 (181), SOL (2), NVDA (110), ZEC (90), HYPE (24), XAU (92), SPY (128) and QQQ (129). Many liquid markets are RWAs (equity indices, single stocks, metals, oil).
- Fields to normalize per market: `market_id`, `symbol`, `size_decimals`, `price_decimals`, `supported_size_decimals`, `supported_price_decimals`, `min_base_amount`, `min_quote_amount`, `default_initial_margin_fraction` (500 means 5%, so 20x), `min_initial_margin_fraction`, `maintenance_margin_fraction`, `closeout_margin_fraction`, `maker_fee`/`taker_fee` (strings, `"0.0000"` for standard accounts), `funding_clamp_small/big`, `open_interest_limit`, `market_config.market_margin_mode` (1 means isolated-only, as on 6 markets), `market_config.trading_hours`, `market_config.force_reduce_only`, `is_frozen`, and `start_timestamp`/`end_timestamp`.
- RWAs trade 24/7, but outside the underlying's hours the price is derived from the order book, not the oracle. Corporate actions cause delisting and settlement instead of an adjustment. Stat-arb across RWA and crypto pairs must treat off-hours as a different regime.
- Mainnet chain ID is **304**, and testnet is **300** (`https://api.testnet.lighter.xyz`). The docs say to keep the base URL and chain ID together in config.
- Rate limits for a standard account:
  - REST allows 60 requests per rolling minute per IP or L1 address.
  - Opening a WebSocket counts against the REST limit.
  - WebSocket limits are 50 connections per IP, 1000 subscriptions per IP and 200 client messages per minute (`{"type":"ping"}` counts, protocol ping frames do not).
  - The server closes a connection that sends no frame for 2 minutes and sends `shutdown` before redeploys (close code 1012).
  - Order-book updates arrive in batches every 50 ms. Check continuity with `begin_nonce == previous nonce`. A reconnect needs a fresh snapshot.
- Sizing: 30 markets × (`order_book` + `trade`) + 1 `market_stats/all` is 61 subscriptions on 1 to 2 connections, well within the limits. Candle backfill over REST for 30 markets must be throttled to well under 60 requests per minute and run as a resumable job.

## Gemini Budget Facts (verified 2026-12-12)

| Model | Paid price per 1M tokens (in / out) | Batch | Thinking default | Use for |
|-------|-------------------------------------|-------|------------------|---------|
| `gemini-3.5-flash-lite` | $0.30 / $2.50 | $0.15 / $1.25 | `minimal` | **Default** for strategy specialists and proposers |
| `gemini-3.1-flash-lite` | $0.25 / $1.50 | $0.125 / $0.75 | `minimal` | Cheapest current fallback |
| `gemini-3.8-flash` | $0.75 / $3.75 until 2026-12-31, then **$1.50 / $7.50** | half | `medium` (no `minimal`) | Reviewer, with `thinkingLevel: "low"` |
| `gemini-4-hydrogen` | $1.50 / $7.50 | $0.75 / $3.75 | `high` | Occasional deep review only. Its default thinking burns output tokens. |
| `gemini-2.5-flash` | deprecated, reroutes to `gemini-3.5-flash-lite` | | | Remove from config. The rate card would be wrong. |

- Rough capacity at $10/month: assume 6k input and 1.5k output tokens per call, with thinking counted as output. That gives about 1,800 calls on 3.5 Flash-Lite (about 3,600 batched) and about 490 calls on 3.8 Flash after the January price change.
- Thinking tokens bill as output, and `maxOutputTokens` caps thinking plus answer together. Set `thinkingLevel` explicitly on every request.
- Three cap layers:
  1. The local usage ledger is authoritative. It reserves the worst case (input tokens × input price + `maxOutputTokens` × output price) before dispatch.
  2. The AI Studio project spend cap is experimental and lags about 10 minutes, so it can overshoot.
  3. Use a Prepay billing account with auto-reload off. At $0 balance the API returns HTTP 402.
- AI Pro's $10/month credits apply only to the primary subscriber's personal account. They draw before the paid balance, but only while the paid balance is above $0. A $5 Prepay purchase is required to activate a new Prepay account.
- Free-tier content is used to improve Google products. That matches the project rule that free-tier keys never receive strategy content.
- Record the response's `modelVersion` in the journal, because deprecated IDs reroute silently.

## Installation

```bash
# Root (Bun). Pin exact versions, matching the workbench's exact-pin convention.
bun add zod@4.6.7
bun add three@0.187.0 @react-three/fiber@9.8.2 @react-three/drei@10.7.9 \
        @react-three/postprocessing@3.2.2 postprocessing@6.39.6
bun add @xyflow/react@13.1.0 uplot@1.6.32 zustand@5.1.0 motion@15.0.2
bun add d3-scale@4.0.3 d3-scale-chromatic@3.1.1 d3-interpolate@3.0.2 d3-shape@3.2.1
bun add @fontsource/orbitron@5.3.1 @fontsource/jetbrains-mono@5.3.1
bun add react@19.3.1 react-dom@19.3.1          # pin below 19.4 for the R3F peer range
bun add -d @types/three @types/d3-scale @types/d3-scale-chromatic @types/d3-interpolate @types/d3-shape
# Optional, only for a large constellation view:
# bun add three-forcegraph@1.43.7

# Lighter signer: download lighter-signer-web.wasm from the lighter-go v1.0.16 GitHub release,
# record its SHA-256 in-repo, verify offline vectors. Do not npm-install a community SDK.

# Python (research/.venv on Python 3.12)
uv pip compile --generate-hashes research/requirements.in -o research/requirements.lock
# requirements.in:
#   arch==8.0.0  statsmodels==0.15.0  numpy==2.5.5  scipy==1.18.1
#   duckdb==1.5.6  pandas==2.3.3  pyarrow==26.0.1  nautilus_trader==1.231.0
#   linearmodels==7.1        # when cross-sectional regressions start
uv pip sync research/requirements.lock
```

## Alternatives Considered

| Recommended | Alternative | When to Use Alternative |
|-------------|-------------|-------------------------|
| Own `Venue` interface | `ccxt` 4.5.97 (has `lighter` and `bybit` classes, with `watchOrderBook` and `createOrder`) | Read-only market data for a future Bybit adapter, if writing one by hand is too slow. It is 72 MB unpacked, and its Lighter class loads the signer internally and owns nonces, which conflicts with durable nonce fencing. Use `bybit-api` 4.9.0 as the lighter-weight option when Bybit lands. |
| WASM signer from lighter-go | `lighter-ts-sdk` 1.1.0, `@specialjp/lighter-sdk` 1.0.14, `lighter-sdk` (npm) 0.0.22 | Never for signing. These are single-maintainer community packages, and one has not been published since 2025-12. |
| Official `lighter-sdk` (PyPI) 1.3.2 | n/a | Only if a Python recorder or analysis job needs typed REST clients. It is OpenAPI-generated by Lighter (`elliottech/lighter-python`). The TypeScript recorder stays primary. |
| Raw `fetch` + `responseJsonSchema` | `@google/genai` 3.9.0 | When adopting the Interactions API (stateful, stored 55 days by default on paid tier), Live API, or file-based Batch helpers. It is 14 MB with `google-auth-library`, `protobufjs` and `ws`. |
| `generateContent` | Interactions API (`client.interactions.create`), which Google recommends for new projects | If background agent runs or server-side state become useful. For this project, `store=true` by default conflicts with "auditable context, not opaque memory", and Batch is unavailable there. |
| Custom WebGL2 heatmap (three `DataTexture` ring buffer + LUT shader) | lightweight-charts `heatmap-series` plugin example | Historical, low-resolution replays aligned to candles (about 300 × 100 cells). It draws cells with Canvas2D every frame and will not keep up with a live 50 ms book at depth. |
| Custom WebGL2 heatmap | Canvas2D `putImageData` column shift in a worker | A fine first version if WebGL work is deferred. Glow effects then need CSS filters. |
| React Flow for the decision chain | `react-force-graph-3d` 1.29.3 / `3d-force-graph` 1.80.3 | A standalone page. It creates its own renderer and three instance, so embedding it beside R3F means two WebGL contexts and a duplicate three. |
| uPlot | ECharts 6.1.0 | If many chart types (radar, sankey, gauge) are needed from one library. It is heavier and its sci-fi theming is harder. |
| motion | GSAP 3.15.1 (free "standard no-charge" license, ScrambleText and DrawSVG plugins) | If timeline-heavy cinematic sequences are wanted. Pick one, not both. |
| statsmodels Johansen + arch Engle-Granger | `vectorbt` 1.2.2 | Quick exploratory notebooks only. Never as a scoring path (see What NOT to Use). |
| Hand-rolled 2-state Kalman hedge ratio (NumPy, cross-checked in TS like `matchIOC`) | `pykalman` 0.11.2, `filterpy` 2.0.0, statsmodels `MLEModel` | If a full state-space model with MLE-fitted noise is needed. The hand-rolled filter is deterministic and easy to port to the Paper engine. |

## What NOT to Use

| Avoid | Why | Use Instead |
|-------|-----|-------------|
| Community Lighter TS SDKs for order signing | Unofficial crypto code on a path that handles keys. Single maintainers. Lighter's docs name the lighter-go WASM signer as the TS path. | lighter-go WASM v1.0.16, pinned by hash |
| CCXT as the venue abstraction | It owns retries, nonces and signer loading, which the deterministic coordinator must own. It is 72 MB. It would become a second source of truth for market metadata. | Own `Venue` interface. CCXT naming is only a reference. |
| `@google/genai` in the root agent runtime | It duplicates the working dispatch path. SDK retries (`httpOptions.retryOptions`, up to 5 attempts) happen out of the ledger's sight. It adds a 14 MB dependency tree to a repo that runs with `trustedDependencies: []`. | Existing `fetch` + `responseJsonSchema` + Zod 4 |
| `zod-to-json-schema` | Not needed with Zod 4. It was built for Zod 3's internals. | `z.toJSONSchema(schema, { target: "draft-2020-12" })` |
| Old `responseSchema` (OpenAPI subset with `Type` enum) | `responseJsonSchema` accepts standard JSON Schema (`anyOf`, `$ref`, `prefixItems`), which matches Zod output | `responseJsonSchema` |
| `gemini-2.5-flash` / `gemini-2.5-pro` in model chains | Deprecated. Calls silently reroute to 3.5 Flash-Lite and 3.8 Flash, so the rate card and journal record the wrong model. | Explicit current IDs, and log `modelVersion` |
| Free-tier Gemini keys, Interactions `store=true` | Free tier trains on content. Stored interactions keep strategy content server-side for 55 days. | Paid Prepay key, stateless `generateContent` |
| Arwes (`@arwes/react` 1.0.0-next.25020502) | A sci-fi React framework that has been in perpetual alpha. Its last publish was 2025-02, and its core was last published 2024-05. | Own HUD components with CSS variables, motion and postprocessing |
| deck.gl 9.4 | Geospatial-first (luma.gl, map views). None of the data is geographic. It would be a second WebGL stack next to three. | three/R3F + custom shader |
| visx, Recharts, Nivo (SVG) for streaming panels | SVG re-renders through React per update. They fall over above a few Hz with thousands of elements. | uPlot for lines, WebGL for heatmaps. SVG only for static panels. |
| PixiJS / `@pixi/react` | A second WebGL scene library that duplicates three | three/R3F |
| `d3` umbrella package, d3 DOM manipulation | Pulls in everything and fights React over the DOM | Individual `d3-*` math modules |
| `setState` per WebSocket message | Re-renders the tree at 20 to 100 Hz, causes jank, and blocks input during a kill-switch click | Zustand transient `subscribe` → refs → `useFrame` / rAF |
| Tailwind 4 (for this milestone) | The UI already has about 10 CSS files. A styling migration is unrequested scope. | CSS custom properties for the deck theme |
| Upgrading to TypeScript 7.0 / Vite 8 during this milestone | Both are new majors (TS 7.0.2 released 2026-12-11, Vite 8.4.2). They don't help (a) to (e) and add CI risk. | Keep `typescript ^5.9`, `vite ^7` and revisit later |
| vectorbt (or backtrader or zipline) as a scoring engine | It would be a second evaluator with different fill, fee and funding semantics than `matchIOC` and Stage A, and no attempt counting. Results would not be comparable or registered. | Extend Stage A to multi-market panels in NumPy |
| `mlfinlab` | No longer on PyPI (commercial). Unverifiable implementations. | Implement Deflated Sharpe and PBO in-house (about 60 lines, unit-tested), alongside arch `SPA`/`StepM` |
| Unpinned `duckdb`, `pandas`, `arch` | DuckDB 2.0, pandas 3 and arch 9 all released breaking majors in the last 12 months, and `pip install` picks them up silently | Exact pins in a hashed `uv` lockfile |

## Stack Patterns by Variant

**If a feed is high-rate (order books, trades):**
- Aggregate on the Bun server into price buckets per market (for example 100 to 200 levels around mid, 250 ms to 1 s columns). Publish binary columns over Bun WebSocket topics.
- The browser worker writes each column into a ring-buffer `Float32Array`, then into `DataTexture` via `texSubImage2D` for one column per tick. A fragment shader maps intensity through a d3-derived LUT.
- This keeps the main thread free and the upload cost at O(levels) per tick instead of O(width × levels).

**If a feed is low-rate (agent events, debate turns, vetoes, risk state):**
- Send JSON events into Zustand, then React Flow nodes and motion animations. React re-rendering is fine below about 5 Hz.
- Show veto as a state change on the risk node (red latch, edge cut animation, journal reference). Never animate something that did not happen in the journal.

**If the scene is idle (no stream, tab hidden):**
- Use `<Canvas frameloop="demand">` and call `invalidate()` from store subscriptions. Cap DPR at 1.5 with `PerformanceMonitor` / `AdaptiveDpr`. Pause the bloom pass when hidden.

**If testing a pair or basket (Python):**
- Screen with `arch.unitroot.cointegration.engle_granger` and `statsmodels.tsa.vector_ar.vecm.coint_johansen` on formation windows only.
- Estimate the half-life from an AR(1) on the spread. Fix the hedge ratio, or use a hand-rolled Kalman filter, for the trading window.
- Count every pair screened as a registry attempt. Screening 30 markets gives 435 pairs, which is a large multiplicity. Correct with Holm/BH (`statsmodels.stats.multitest`) at the screen and with `StepM`/`SPA` at selection.

**If running a cross-sectional strategy (funding, momentum, basis ranks):**
- Build a market × time panel in DuckDB, aligned on candle close with clock evidence.
- Test with `linearmodels.FamaMacBeth` (Newey-West errors), then backtest rank portfolios in the Stage A extension.

## Version Compatibility

| Package A | Compatible With | Notes |
|-----------|-----------------|-------|
| `@react-three/fiber@9.8.2` | `react@>=19 <19.4`, `three@>=0.156` | The root has `react ^19.0.0`, which could resolve to 19.4 when it ships and break the peer range. Pin `react`/`react-dom` to `19.3.1`. |
| `@react-three/postprocessing@3.2.2` | `@react-three/fiber@>=9.7.0`, `postprocessing@^6.36`, `react@^19` | |
| `three-forcegraph@1.43.7` | `three@>=0.118.3` | `three-render-objects` (used by `3d-force-graph`) needs `three>=0.179`. Make sure only one `three` copy is installed (`bun pm ls three`). |
| `@xyflow/react@13.1.0` | `react@>=18`, Node `>=20` (build) | Ships `react-compiler-runtime`. It works without enabling the React Compiler. |
| `@google/genai@3.9.0` (if used) | Node `>=22` engines | Bun 1.4 runs it, but the engines field is Node-targeted. Interactions API needs 2.3.0 or later. |
| `statsmodels@0.15.0` | Python 3.10 or later, raised NumPy/SciPy/pandas minimums, Polars input supported | 0.14.6 was the first release to import under pandas 3. 0.15 uses `rng=` instead of `seed`/`random_state`, which affects reproducibility plumbing. |
| `arch@9.0.0` | Python 3.10 to 3.15 | Changes `SPA`/`StepM` defaults (studentize). Stay on 8.0.0 until a deliberate evidence bump. |
| `numpy@2.5.x`, `scipy@1.18.x`, `scikit-learn@1.10` | Python 3.12 or later | On 3.11 the newest are numpy 2.4.6, scipy 1.17.1, scikit-learn 1.9.1 |
| `nautilus_trader@1.231.0` | Python `>=3.12,<3.15` | Forces 3.12 or later anyway |
| `duckdb@2.0.x` | Storage format v69 | Not readable by 1.x. Back up `.duckdb` files before the first 2.0 write. Parquet files are unaffected. |
| lighter-go WASM `v1.0.x` | Go `wasm_exec.js` from the same Go toolchain as the build | Ship the matching `wasm_exec.js` from the release or repo with the `.wasm`. Re-verify signer vectors on each bump. |

## Sources

- npm registry (`npm view`, 2026-12-12): versions, publish dates, peer dependencies and unpacked sizes for every JS package listed. HIGH.
- PyPI JSON API (2026-12-12): versions, upload dates and `requires_python` for every Python package listed. HIGH.
- Live `GET https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails` (2026-12-12): market count, fields, volumes, fees, margin modes. HIGH.
- https://docs.lighter.xyz/developers/getting-started/sdks.md: official SDK list; lighter-go WASM is the TS signer; lighter-ts is not a signer. HIGH.
- https://docs.lighter.xyz/api/websocket.md: channels, 50 ms order-book batches, nonce continuity, keepalive, `market_stats/all` with `partial`. HIGH.
- https://docs.lighter.xyz/developers/reference/rate-limits.md: 60 requests/min standard, WebSocket per-IP limits. HIGH.
- https://docs.lighter.xyz/api: chain IDs 304 (mainnet) and 300 (testnet), base URLs. HIGH.
- https://docs.lighter.xyz/trading/trading-fees.md: standard accounts 0/0 on regular orders, 300 ms taker latency. HIGH.
- https://docs.lighter.xyz/trading/real-world-assets-rwas.md: RWA off-hours pricing and corporate actions. HIGH.
- https://docs.lighter.xyz/api/funding/funding-rates.md: cross-venue funding rates endpoint. HIGH.
- GitHub API, `elliottech/lighter-go` releases (v1.0.16, 2026-12-08, includes `lighter-signer-web.wasm`) and the `elliottech` org repo list. HIGH.
- https://docs.ccxt.com/docs/exchanges/lighter: CCXT Lighter class capabilities. MEDIUM.
- https://aistudio.google.com/docs/models: current model IDs, 2.5 deprecations and reroutes. HIGH.
- https://aistudio.google.com/docs/pricing: per-model prices, batch 50%, 3.8 Flash price change on 2027-01-01, free-tier data use. HIGH.
- https://aistudio.google.com/docs/billing: spend caps (experimental, about 10 min lag, overshoot), Prepay 402 at $0, tiers. HIGH.
- https://aistudio.google.com/docs/google-ai-plans: AI Pro $10/month credits, claim flow, paid balance must be above $0. HIGH.
- https://aistudio.google.com/docs/structured-output: supported and stripped JSON Schema keywords, schema size limits. HIGH.
- https://aistudio.google.com/docs/thinking: thinking levels per model, thinking billed as output. HIGH.
- https://aistudio.google.com/docs/interactions: Interactions vs `generateContent`, storage defaults, Batch only on `generateContent`. HIGH.
- Context7 `/googleapis/js-genai`: `responseJsonSchema` config, `thoughtsTokenCount`, retry behavior in `_api_client.ts`. HIGH for config fields, MEDIUM for retry defaults.
- https://zod.dev/json-schema: `z.toJSONSchema` stable, targets, unrepresentable types. HIGH.
- https://r3f.docs.pmnd.rs/advanced/pitfalls: mutate in `useFrame`, instancing, no setState in loops. HIGH.
- GitHub `tradingview/lightweight-charts` `plugin-examples/src/plugins`: `heatmap-series` exists. HIGH.
- GitHub releases `statsmodels` v0.15.0 (2026-08-27) and `bashtage/arch` v9.0.0 (2026-11-11), v8.0.0: feature lists, results-altering changes. HIGH.
- https://duckdb.org/2026/10/21/announcing-duckdb-200.html and https://duckdb.org/docs/2.0/operations_manual/migration.html: storage format break. MEDIUM (via search summary, official URLs).
- Repo inspection: `src/agent-runtime.ts` (raw fetch Gemini path), `src/lighter-testnet-adapter.ts` (injected WASM signer), `research/*.py` (`from arch.bootstrap import SPA, StepM`), `src/web/vendor/lightweight-charts.mjs` (5.2.1). HIGH.

---
*Stack research for: ALGORY milestone additions (venue layer, multi-market Lighter data, Gemini agent loop, sci-fi command deck, stat-arb backtesting)*
*Researched: 2026-12-12*
