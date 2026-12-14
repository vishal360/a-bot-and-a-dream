# Phase 2: Venue Contract and Lighter Adapter - Research

**Researched:** 2026-12-14
**Domain:** TypeScript venue abstraction over existing Lighter modules; offline byte-parity proof; testnet execution outcome handling
**Confidence:** HIGH for repo facts and pin sets (verified by grep, AST scan and hashing in this session); MEDIUM for Lighter API facts (official docs fetched, but tx status values are undocumented); LOW for tx status code meanings (not documented anywhere found)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

#### Contract shape
- Paper receives a `Venue` object in place of its direct `lighter*` imports. `src/server.ts` constructs `LighterVenue` and passes it in. `paper.ts` is not a pinned file and may change. The 18 observer-pinned files may not change.
- Execution lives in a separate optional module (for example `src/venue-lighter-execution.ts`). The server never imports it, so `src/server.ts` still never imports `ExecutionCoordinator`, the testnet bridge or the testnet adapter, directly or transitively. Add a test for the transitive import closure.
- The capability map is fixed per venue and network, for example `execution: false` on mainnet. A call to an undeclared capability is refused.
- Scope is BTC on Lighter market 1 only. Making shared modules market-agnostic is Phase 3.

#### Parity proof
- Before any Paper edit, record a golden ledger from the current code: a sha256 over the canonical serialization of the Paper SQLite tables after a fixed BTC replay. Commit it as a pinned fixture. The venue path must reproduce it byte for byte.
- Replay inputs are the existing offline BTC parity fixture (`src/paper-parity-fixture.ts`) plus one recorded capture already in the repository. There is no live network.
- `LighterVenue` composes the pinned `lighter-*.ts` files without editing them. A test re-checks the 18 pinned hashes.

#### Execution and identity
- Venue identity is `(restBase, chainId)`. Only mainnet (`https://mainnet.zklighter.elliot.ai`, 304) and testnet (300) pairs are valid. A mismatched pair throws at construction.
- The code uses two testnet hosts: `testnet.zklighter.elliot.ai` in `src/lighter.ts` and `src/operations.ts`, and `api.testnet.lighter.xyz` in `src/lighter-testnet-adapter.ts`. Research must check Lighter's documentation and pin one host for chain 300. The other is refused unless the documentation confirms it.
- An `unknown` outcome triggers a transaction lookup (by hash or nonce) before any retry. The order stays blocked until the lookup resolves it.
- An AST test proves no module outside `ExecutionCoordinator` allocates or increments nonces.

#### Precision and rounding
- Size rounds down, toward zero, to the size decimals.
- Prices round conservatively: buy limits down, sell limits up. An order never pays more than intended.
- Orders below the venue's minimum base or quote amount are rejected with a reason and never enlarged.
- Missing or stale metadata refuses the order (fail closed). Use integer or string-decimal math only, with no float rounding.

### Claude's Discretion
- File names, type names and the exact module split, within the boundaries above.

### Deferred Ideas (OUT OF SCOPE)
- ETH and SOL support and the classification of BTC-hard-coded modules (VENUE-08): Phase 3.
- `AccountRules` enforcement (VENUE-07): Phase 5.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| VENUE-01 | `Venue` contract: instrument metadata, market data, funding, fees, Paper fill model, optional execution client, each with a declared capability map | Contract shape in Architecture Patterns; capability map per identity; Paper touch points listed in Q1 |
| VENUE-02 | `LighterVenue` wraps existing `lighter-*.ts`; none of the 18 pinned files changes | Exact 18-file list and current hashes (Q2); additional pin sets that also must not change (null-calibration supplement, BTC engine sources) |
| VENUE-03 | BTC Paper replay through the venue path produces identical ledger bytes | Golden procedure with `setSystemTime` + deterministic `crypto.randomUUID` (verified working on Bun 1.4.4), canonical table dump (Q3) |
| VENUE-04 | Explicit accepted/rejected/unknown; `unknown` forces tx lookup before retry; only `ExecutionCoordinator` allocates nonces | `GET /api/v1/tx?by=hash` documented; signer returns `txHash` before `sendTx`; AST scanner prototype and current findings (Q4, Q5) |
| VENUE-05 | Price/size precision, minimum quote and rounding applied inside the adapter from venue metadata | Current float rounding at `src/fleet.ts:46,288-297`; strict Paper validation via `units()`; rounding spec (Q7) |
| VENUE-06 | Identity `(restBase, chainId)` so 304 and 300 cannot be confused | Official table: mainnet 304, testnet `https://api.testnet.lighter.xyz` 300, and Robinhood Chain testnet also uses 300 (Q4) |
| VENUE-09 | Conformance suite checks any `Venue` with recorded fixtures | Suite design and fixture inventory (Q8) |
</phase_requirements>

## Project Constraints (from CLAUDE.md)

- Risk manager, executor, kill switches and registry stay deterministic code. LLMs never override a loss limit.
- Tech stack: Bun 1.4.4 + TypeScript (strict, ESM, `node:` prefix, `import type` for types, relative imports without extension). Reuse existing modules rather than rewrite.
- No new console logging in `src/`. Record durable facts in the store or return them in status objects.
- Fail closed: guards return verdicts with reasons; boundaries validate and throw specific `Error` messages.
- Money is integer (BigInt atoms/micros). Pure modules are schema-versioned and sha256-pinned.
- Constructor injection of `Store`, `fetch`, feed and clocks so tests substitute them.
- Testnet is chain 300. No mainnet signing or order path exists, and none may be added.
- `src/server.ts` never imports the coordinator, bridge or adapter ("Wiring the coordinator into the server" is a named anti-pattern). No inline logic in `src/server.ts`. No request-supplied paths.
- The 18 observer-pinned feed files change only in deliberate feed releases.
- Tests mirror modules (`src/x.ts` -> `tests/x.test.ts`), helpers in `tests/fixtures/*.ts`. PascalCase `type` aliases preferred over `interface`. 2-space indent, single quotes, semicolons, dense style.
- Typecheck is the only static gate (`bun run typecheck`). `bun run check` = typecheck + test + build.
- Start file-changing work through a GSD command (`/gsd-execute-phase`).

## Summary

The Paper/server path reaches Lighter in a small number of places: `src/paper.ts` (REST base via `lighterHosts.mainnet` at `paper.ts:382`, `LighterStream` type, the fee-schedule constants), `src/server.ts` (constructs `LighterStream` at `server.ts:49`, `LighterMarkets` at `server.ts:82`, `Operations` with default `fetch` at `server.ts:47`), and `src/fleet.ts` (receives the stream through a structural `FleetFeed` type and does its own float rounding at `fleet.ts:46,288-297`). Everything else that names a Lighter host is research or evidence code (candles, funding bundle, archive audit, holdouts, recorders) and should stay untouched in this phase. Several files the planner might be tempted to edit are pinned by mechanisms beyond the 18 observer files: `src/operations.ts`, `src/lighter-fee-schedule.ts`, `src/paper-fee-matching.ts`, `src/paper-funding.ts`, `src/paper-ledger.ts`, `src/fee-rate.ts` and `src/paper-ioc-budget.ts` are in the Stage A null-calibration supplemental pin set (`research/stage_a_null_calibration_source_pins.json`), and `src/lighter-fee-schedule.ts` is also a BTC engine source (`src/btc-preflight-binding.ts:43-46`). `src/paper.ts`, `src/fleet.ts`, `src/server.ts`, `src/paper-parity-fixture.ts`, `src/lighter-testnet-adapter.ts` and `src/execution-coordinator.ts` are not pinned anywhere (hash search returned zero references).

Lighter's official API page lists mainnet `https://mainnet.zklighter.elliot.ai` (chain 304) and testnet `https://api.testnet.lighter.xyz` (chain 300). It also lists Robinhood Chain testnet `https://api.rh-testnet.lighter.xyz` with the same chain ID 300 and tells integrators to keep base URL and chain ID together. `testnet.zklighter.elliot.ai` is not listed, and the repo's own record shows it failed DNS on 2026-12-09 (`docs/LIGHTER_TESTNET_ADAPTER.md:39`). Pin `https://api.testnet.lighter.xyz` for chain 300 and refuse the old host. Transaction lookup is `GET /api/v1/tx?by=hash|sequence_index&value=...`. There is no documented lookup by nonce. The WASM signer returns `txHash` together with `txInfo` before `sendTx`, so the execution client can retain the hash and look it up after an `unknown`. The current adapter discards it (`src/lighter-testnet-adapter.ts:165-168`). The numeric meanings of `EnrichedTx.status` are not documented anywhere found.

The parity proof can be made exact without editing Paper. `bun:test`'s `setSystemTime` plus a `spyOn(crypto, 'randomUUID')` counter make Paper's REST-mode run fully deterministic (both verified on Bun 1.4.4 in this session; `tests/paper-stream.test.ts:1,50` already uses `setSystemTime`). The existing `runBtcPaperParityFixture` cannot be reused as-is for the golden because it sleeps on the real clock (`paper-parity-fixture.ts:168-169,195`), and Paper's single-flight check compares `Date.now()` (`paper.ts:625`). Use a new golden driver that replays the same `BTC_FIXTURE_*` constants and advances the frozen clock instead. No raw Lighter WebSocket capture is tracked in git. A suitable root capture exists only in the git-ignored local archive.

**Primary recommendation:** Wave 0 records the golden from unmodified code and adds pin, import-closure and nonce AST guards. Wave 1 adds `src/venue.ts` (types only), `src/venue-lighter.ts` (composition) and `src/venue-precision.ts` (exact rounding). Wave 2 switches Paper, server and Fleet through a backward-compatible Paper constructor. Execution goes in `src/venue-lighter-execution.ts`, which the server never reaches.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Venue identity `(restBase, chainId)` + capability map | API / Backend (`src/venue-lighter.ts`) | — | Deterministic code validated at construction; never request-supplied |
| Instrument metadata + rounding | API / Backend (`src/venue-precision.ts`) | Database (`paperMarkets` state written by Paper, unchanged) | Pure integer math; Paper keeps strict validation |
| Market data (WS book/stats/trades) | API / Backend (existing `LighterStream`, owned by `LighterVenue`) | — | Same instance passed to Paper, Fleet, DataEngine, health |
| Funding, fees, Paper fill model | API / Backend (wrappers over `paper-funding`, `lighter-fee-schedule`, `paper-fee-matching`) | Database (`paper_funding`) | Pinned modules composed, not edited |
| Execution client (testnet only) | Standalone module outside server closure | Execution OMS DB (`ExecutionCoordinator`) | Coordinator owns nonces, leases and durable state |
| Venue status display | Browser (`src/web/MarketBoard.tsx`) | API (`/api/markets`) | Reads only; backend authoritative |

## Standard Stack

### Core
| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| Bun runtime + `bun:test` | 1.4.4 (verified locally `~/.bun/bin/bun.exe --version`) | Runtime, tests, `setSystemTime`, `spyOn` | Project-pinned runtime |
| `bun:sqlite` | bundled | Golden canonical dump reads | Existing store |
| `typescript` compiler API | 5.9.3 (verified `node_modules/typescript/package.json`) | AST nonce test, import-closure test (`ts.preProcessFile`, `ts.createSourceFile`) | Already a devDependency; Phase 1 used it in `research/test_null_calibration_sources.py:28` |
| Existing modules | repo | `canonicalJson`/`parityDigest` (`src/paper-parity.ts:91-99`), `sourceClosure` (`src/research-trials.ts:153-176`), `hashAcceptanceSources` (`scripts/lighter-acceptance-evidence.ts:15-20`), `units` (`src/paper-math.ts:2`) | Reuse rather than rewrite |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Own `Venue` interface | CCXT, `lighter-python`/`lighter-go` SDK | Rejected by roadmap. Verified reason: `lighter-python/lighter/signer_client.py` owns an `OPTIMISTIC` nonce manager (`nonce_manager.nonce_manager_factory`, `async_hard_refresh_nonce` on "invalid nonce", `acknowledge_failure`), which conflicts with coordinator-owned nonces |
| New deterministic golden driver | Reuse `runBtcPaperParityFixture` and canonicalize timestamps/UUIDs afterwards | Post-hoc canonicalization hides real time-dependent changes (funding hour, risk day). A frozen clock gives raw bytes with nothing masked |

**Installation:** none. This phase installs no packages.

## Package Legitimacy Audit

No external packages are installed in this phase. slopcheck was not run because there is nothing to check. `typescript` 5.9.3 is already locked in `bun.lock` (observer-pinned; do not regenerate).

**Packages removed due to slopcheck [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

## Findings by Research Question

### Q1. Where `src/` (excluding `src/web`) reaches Lighter directly

Verified by grep for `zklighter|lighter\.xyz|lighterHosts|/api/v1/|wss://|new WebSocket|LighterStream|LighterMarkets`.

| File:line | Access | Path | Phase 2 action |
|-----------|--------|------|----------------|
| `src/paper.ts:3,382` | `lighterHosts.mainnet + path` REST (`orderBookDetails` 264/393, `orderBookOrders` 398, `fundings` via `paper-funding` callback 113) | **Paper** | Route through `venue.rest.get(path, init)` keeping the identical URL string and init |
| `src/paper.ts:11,27,73,463` | `LighterStream` type + instance (`read`, `display`, `watch`, `status`) | **Paper** | Replace with venue market-data type; same instance |
| `src/paper.ts:7,214-222` | `LIGHTER_FEE_SCHEDULE`, `LIGHTER_REGULAR_IOC_TIERS` | **Paper** | Read through `venue.fees` (same constant objects) |
| `src/server.ts:10,49` | `new LighterStream(store, {...})` | **Server** | Construct inside the `LighterVenue` factory and expose it as `venue.marketData` |
| `src/server.ts:6,82-84` | `new LighterMarkets()` polls both `lighterHosts` every 10 s | **Server** (display `/api/markets`) | Construct with a venue-guarded `fetch` (the constructor takes `request`, `lighter.ts:5`) |
| `src/server.ts:47` + `src/operations.ts:187-188` | `Operations` default `fetch`; `syncLighter` uses `testnet.zklighter.elliot.ai` or mainnet `/api/v1/account` | **Server** | `operations.ts` is null-cal pinned, so do not edit it. Pass a venue-guarded `fetch` as the third constructor argument (pattern already used at `src/btc-mark-parity.ts:66`) |
| `src/fleet.ts:66,95,134,209-211` | Structural `FleetFeed` (`status`, `read`, `evidence`) | **Fleet** | Pass `venue.marketData` (same object); no type change needed |
| `src/fleet.ts:46,276-297` | Float `floorTo`, `Number(min_base_amount)`, `quantity * bestPrice < Number(min_quote_amount)` | **Fleet** | Replace with `venue-precision` exact functions |
| `src/paper-parity-fixture.ts:8,145-146` | `lighterHosts.mainnet` host check in injected fetch | Test harness | Use `LIGHTER_MAINNET.restBase` (identical string) |
| `src/btc-mark-parity.ts:4,60,67` | `new LighterStream`, `new Paper(store, refuseNetwork, stream)` | Evidence | Leave. The compatible Paper constructor keeps it compiling |
| `src/lighter-funding-bundle.ts:2,18` | `lighterHosts.mainnet` `/api/v1/fundings` | Evidence (in BTC engine closure through `btc-input-lineage.ts`) | Leave: an edit changes BTC engine identity |
| `src/lighter-candles.ts:21-22`, `src/lighter-btc-candle-recorder.ts:265`, `src/archive-audit.ts:36`, `src/research-holdouts.ts:18`, `src/lighter-feed-diagnostic.ts:13`, `src/lighter-evidence.ts:16` | Constants/recorders | Evidence/research | Leave (Phase 3) |
| `src/lighter-testnet-adapter.ts:3,134,146,171` | Testnet REST `nextNonce`, `orderBookDetails`, `sendTx` | Execution (outside server) | Compose from `venue-lighter-execution.ts` |
| `src/paper-funding.ts:74` | Path only, through the `get` callback Paper passes | Paper | Unchanged (pinned); Paper's callback now goes to the venue |

**Minimal set that must route through `Venue`:** `src/paper.ts`, `src/server.ts`, `src/fleet.ts` (rounding only) and `src/paper-parity-fixture.ts` (host constant). With these, every network call on the server process goes through a fetch that `LighterVenue` built and guarded, including `LighterMarkets` and `Operations`, and no pinned file changes.

"Lighter access" here means network I/O plus identity and metadata. `src/paper-btc-execution.ts:1` imports static fee constants from `lighter-fee-schedule`. It is a BTC policy module, so leave it for Phase 3 and record it as an allowed static-data import.

### Q2. Pinned and frozen files

**The 18 observer-pinned files** (`scripts/lighter-acceptance-evidence.ts:6-11`, documented at `docs/PROTOCOL_PINS.md:12`):

| File | sha256 prefix (current working tree, HEAD 50124bd) | Checkout EOL (`.gitattributes`) |
|------|------|------|
| package.json | a9e74d24dab41cab | crlf |
| bun.lock | 0b765b692adf31c7 | crlf |
| scripts/accept-lighter.ts | 7befd4fb6bbfec4b | crlf |
| scripts/lighter-acceptance-clock.ts | 2b9e0fc07a7308c0 | crlf |
| scripts/lighter-acceptance-evidence.ts | e0d1156e91d9e311 | crlf |
| scripts/lighter-acceptance-observation.ts | c8790dc8cc936e2f | crlf |
| scripts/lighter-acceptance-progress.ts | 81ffaf9cfcb62326 | crlf |
| src/path-safety.ts | 3f8506f781e7bac5 | lf |
| src/lighter.ts | 9944e57991c239d6 | crlf |
| src/lighter-stream.ts | 4179ff176bc2523c | crlf |
| src/lighter-book.ts | 6ba2a99c032450fa | crlf |
| src/lighter-stats.ts | 2d75683f6ad8a2de | crlf |
| src/lighter-trades.ts | 46e4a57887b177d7 | crlf |
| src/lighter-evidence.ts | 96417d3672c398aa | crlf |
| src/lighter-acceptance.ts | b22d5d790d46f54e | crlf |
| src/paper-math.ts | 4827bd2f9f5e7ff8 | crlf |
| src/store.ts | 2e1c2922f2d2a47c | crlf |
| src/domain.ts | ef85b7d5a05e763c | crlf |

- **Where hashes are checked today:** `hashAcceptanceSources()` hashes the working-tree bytes into each acceptance `report.json` (git-ignored `data/acceptance/*/report.json`; full hashes of `src/lighter.ts` and `src/lighter-stream.ts` were found only there). `scripts/inspect-lighter-acceptance.ts:67-68` and `scripts/lighter-review-bundle.ts:137-138` compare reports to sources. `tests/lighter-acceptance-inspection.test.ts:100-112` asserts that the observer's import closure stays inside the 18 files and that hashing is reproducible. **No committed manifest of expected hashes exists.** Phase 1 checked them with `git diff --name-only 2b6dffd -- $FROZEN` (`01-17-PLAN.md:111,256`; `01-VERIFICATION.md:33`).
- **Recommended pinned-hash test:** commit `tests/fixtures/observer-pins.json` with the full 64-hex `{file, bytes, sha256}` produced by `hashAcceptanceSources(root)` at the Phase 2 base commit. Add `tests/venue-observer-pins.test.ts` asserting `toEqual`. Because every one of the 18 files has a forced `eol` in `.gitattributes`, the bytes are the same on Windows and Linux checkouts. Also keep the `git diff --exit-code 2b6dffd -- <files>` check in plan verification.
- **Confirmed NOT pinned:** `src/paper.ts`, `src/server.ts`, `src/fleet.ts`, `src/paper-parity-fixture.ts`, `src/lighter-testnet-adapter.ts`, `src/execution-coordinator.ts`. None is in the 18, none is in any `research/*_plan.json` or `*source_pins*.json`, and `git grep` for their raw and LF hashes outside `data/` returned 0 hits. None is in the closure of `btc-stage-a.ts`, `btc-input-lineage.ts`, `btc-holdout-rehearsal.ts`, `btc-frozen-evaluation.ts` or `btc-preflight-binding.ts` (TS `preProcessFile` closure run this session).
- **Other pins Phase 2 must not disturb** (not in the CONTEXT, verified here):
  - `research/stage_a_null_calibration_source_pins.json` (36 files) includes `src/operations.ts`, `src/lighter-fee-schedule.ts`, `src/paper-fee-matching.ts`, `src/paper-funding.ts`, `src/paper-ledger.ts`, `src/paper-ioc-budget.ts`, `src/fee-rate.ts`, `src/backtest-replay.ts`, `src/research-holdouts.ts`, `src/paper-release-manifest.ts`. Editing any of them requires a green Null calibration workflow run plus a `research/protocol_pin_ledger.json` entry (`docs/PROTOCOL_PINS.md:58-62`). Do not edit them.
  - `src/btc-preflight-binding.ts:43-48` `REQUIRED_ENGINE_SOURCES` + `BTC_FROZEN_PLAN_ENGINE_SOURCES` (includes `src/lighter-fee-schedule.ts`). An edit changes BTC engine identity.
  - `src/archive-audit.ts:49` `AUDIT_SOURCES`.
- **Phase 1 frozen set** (`01-17-PLAN.md:111`): `src/btc-stage-a.ts src/btc-statistics-worker.ts src/research-jobs.ts src/research-lab.ts src/research-worker.ts research/btc_trial_statistics.py research/stage_a_null_calibration_plan.json research/stage_a_null_calibration_measurement_receipt.json research/stage_a_null_calibration_decision.json research/requirements.txt research/requirements-reporting.txt` + the 18 observer files + `scripts/lighter-review-bundle.ts`. No Phase 2 edit listed here touches this set. Reuse it as a `FROZEN` verification list with the null-cal supplemental files appended.

### Q3. Parity method and golden procedure

**How the existing harness works** (`src/paper-parity-fixture.ts:136-242`): it creates a fresh `mkdtemp` SQLite file (`assertFixtureDbPath`, `assertFreshStore`), builds `new Operations(store, {} as any)` and `new ExecutionRisk(store)`, then `new Paper(store, request)` in **REST-depth mode** (no stream) with an injected `request` that serves only `orderBookDetails`, `orderBookOrders?market_id=1&limit=100` and `fundings` from `BTC_FIXTURE_MARKET`/`DEPTH`/`FUNDING`. It runs the 5-step `BTC_FIXTURE_PLAN` plus a duplicate retry and `settleFunding(hour + 2h + 1s)`, then reads back a sanitized `ParityTrace` (`observedTraceFromPaperStore`, `src/paper-parity-paper.ts:78`) and digests it with `parityDigest` = sha256(`canonicalJson`) (`src/paper-parity.ts:91-99`). Determinism problems for a byte golden: it waits for the wall-clock hour (`:168-169`, up to 46 s), sleeps 1050 ms between orders (`:195`), and Paper stamps `new Date()` and `crypto.randomUUID()` throughout (`paper.ts:94,206,282,399,483,732`; `paper-orders.ts` `generation = crypto.randomUUID()`; `paper-automation-authorization.ts` token; `store.ts:18` audit time). `Operations` calls `randomBytes` for `ingestionHash` at construction (`operations.ts` constructor, `if (!store.get('ingestionHash')) this.rotateToken()`).

**Ledger bytes:** canonical JSON over these tables, all columns, rows ordered by `rowid` (or primary key for `WITHOUT ROWID`), TEXT payloads kept verbatim:
`paper_orders`, `paper_observations`, `paper_liquidity`, `paper_liquidity_releases`, `paper_reservations`, `paper_funding`, `paper_risk_days`, `paper_risk_reconciliations` (all `CREATE TABLE` sites found by grep), `fills WHERE account='paper-mainnet'`, the whole `audit` table (id, time, action, detail), and `state` rows whose key starts with `paper` plus `allocationPct`. Exclude `ingestionHash` (Operations, random bytes, not Paper) and name the reason in the fixture. Do not hash the SQLite file itself, because page layout is not stable.

**Golden procedure (Wave 0, recorded before any edit to `src/paper.ts`, `src/server.ts` or `src/fleet.ts`):**
1. `tests/fixtures/paper-ledger-canonical.ts`: `canonicalPaperLedger(store) -> { schema: 'algory-paper-ledger-canonical-v1', tables }` serialized with the existing `canonicalJson`.
2. `tests/fixtures/paper-golden-driver.ts`: inside a `bun:test` test, `setSystemTime(new Date('2026-01-01T00:10:00.000Z'))` and `spyOn(crypto, 'randomUUID')` returning `00000000-0000-4000-8000-<counter>`. Use a fresh mkdtemp `fixture.sqlite` (reuse `assertFixtureDbPath`), the same Operations/ExecutionRisk/Paper construction, the same injected request (import `BTC_FIXTURE_MARKET`, `BTC_FIXTURE_DEPTH`, `BTC_FIXTURE_FUNDING`, `BTC_FIXTURE_SESSION`, `BTC_FIXTURE_PLAN`, `parityOrderId`), and step the frozen clock +1050 ms instead of sleeping. Include the duplicate retry, then `settleFunding(T0hour + 2h + 1000)`. Add a second arm with the `restart` reopen sequence. Restore with `setSystemTime()` and `mockRestore()` in `finally`.
3. Run it twice in fresh DBs and require identical bytes. Any difference is a missed nondeterminism source: stub it, do not exclude it, unless it is Operations-owned and named.
4. Commit `tests/fixtures/paper-venue-golden.json` `{ schema, sha256, rowCounts, recordedAtCommit }` plus `tests/paper-venue-golden.test.ts`, **in its own commit before the first commit touching `src/paper.ts`**. Verify ordering with `git log --format=%H -- tests/fixtures/paper-venue-golden.json src/paper.ts`.
5. After the refactor, run the same driver in two arms: legacy `new Paper(store, request)` (compat path, now building a `LighterVenue` internally) and explicit `new Paper(store, lighterPaperVenue({ request }))`. Both must equal the pinned sha256. Keep `tests/paper-parity-fixture.test.ts` green as an independent check (its `observedDigest` must stay stable between runs).

Verified in this session: on Bun 1.4.4, `setSystemTime` freezes `Date.now()`/`new Date()`, and `spyOn(crypto,'randomUUID').mockImplementation(...)` takes effect (scratch test outside the repo, 1 pass). Per Bun docs, `setSystemTime` alone does not fake `performance.now()` or timers. Paper's REST mode uses `performance.now()` only for the metadata backoff (`paper.ts:260-261`) and `PaperFunding`'s 30 s throttle. Neither changes row bytes in this script.

**Recorded capture:** no raw Lighter WS capture is tracked in git. `git ls-files data` shows only `data/verified-evidence/**` (audits, manifests, observer/source tgz) and `data/resumption/*.ts`. Tests use scripted frames (`tests/paper-stream.test.ts:18-54`). Local git-ignored root captures exist. The best candidate is `data/archive/2026-11-11/1794429565672-68a45977-0520-46cb-95ef-36a9fbbc5bee.json`: 354,713 bytes, single-line JSON (eol-safe), manifest sha256 `f50233bad55d4d0209ef28575536a42f1f48c8a22732d7949df1fbadc1370cf6` matches the file, state `closed`, BTC market 1 only (`supported_price_decimals 1`, `supported_size_decimals 5`), 99 frames (1 book snapshot, 91 book updates, 1 stats snapshot, 1+5 trade frames), about 6 s. It can be replayed offline with the `btc-mark-parity.ts:57-77` pattern (socket stub, injected clock, `validateRootCapture`). Committing it is an operator decision (see Open Questions).

### Q4. Lighter official API facts

| Fact | Value | Source |
|------|-------|--------|
| Mainnet REST / WS / chain | `https://mainnet.zklighter.elliot.ai` / `wss://mainnet.zklighter.elliot.ai/stream` / 304 | [CITED: docs.lighter.xyz/api] |
| Testnet REST / WS / chain | `https://api.testnet.lighter.xyz` / `wss://api.testnet.lighter.xyz/stream` / 300 | [CITED: docs.lighter.xyz/api]; also nautilus_trader Lighter docs |
| Robinhood Chain testnet | `https://api.rh-testnet.lighter.xyz`, chain **300** (same as Lighter testnet); RH mainnet `https://api.rh.lighter.xyz`, 466324 | [CITED: docs.lighter.xyz/api]: "keep the base URL and chain ID together instead of relying on chain ID alone" |
| `testnet.zklighter.elliot.ai` | Not listed in official docs; failed DNS 2026-12-09 | `docs/LIGHTER_TESTNET_ADAPTER.md:39` |
| Tx lookup | `GET /api/v1/tx?by=hash|sequence_index&value=<string>` -> `EnrichedTx {code, hash, type, info, event_info, status:int64, transaction_index, account_index, nonce, expire_at, block_height, queued_at, executed_at, sequence_index, parent_hash, api_key_index, transaction_time, committed_at, verified_at}`; 400 -> `ResultCode {code, message}` | [CITED: docs.lighter.xyz/api/transactions/tx.md] |
| Tx status meanings | **Not documented**; no enum | Same page; nautilus docs give none either |
| Lookup by nonce | Not documented. `nextNonce` (`GET /api/v1/nextNonce?account_index&api_key_index` -> `{code, nonce}`) shows whether a nonce was consumed | [CITED: docs.lighter.xyz/api/api-keys/nextnonce.md] |
| sendTx | `POST /api/v1/sendTx` form `tx_type`, `tx_info`, `price_protection` (default true) -> `{code, message, tx_hash, predicted_execution_time_ms, ...}` | [CITED: docs.lighter.xyz/api/transactions/sendtx.md] |
| Signer result | `SignCreateOrder`/`SignCancelOrder` -> `{ error?, txType, txInfo, txHash }`; `skipNonce 0` = strict `previous + 1`; "Always pass an explicit nonce from GET /api/v1/nextNonce" | [CITED: docs.lighter.xyz/developers/reference/wasm-signer.md] |
| orderBookDetails | `GET /api/v1/orderBookDetails?market_id&filter=all|spot|perp`; `PerpsOrderBookDetail` has `size_decimals`, `price_decimals`, `supported_size_decimals`, `supported_price_decimals`, `supported_quote_decimals` (uint8), `min_base_amount`, `min_quote_amount` (string), `status` enum `inactive|active|in-settlement|waiting-for-settlement|settled`, `market_type` `perp|spot|binary_options`, `is_frozen` (bool). No field descriptions | [CITED: docs.lighter.xyz/api/orders/orderbookdetails.md] |
| Protocol/API version signal | None returned. `GET /` -> `{status, network_id, timestamp}`; `GET /info` -> `{contract_address}` only; OpenAPI doc version "1.0.0" is spec metadata | [CITED: docs.lighter.xyz/api/system/status.md, /info.md] |
| Reviewed testnet BTC metadata | BTC perp is market **4096** (not 1): `size_decimals 5`, `price_decimals 1`, supported 5/1, `supported_quote_decimals 6`, `min_base_amount "0.00020"`, `min_quote_amount "10.000000"`, `is_frozen false`; market 1 returns 400 code 21602 | Local retained bodies (sha `8b090afd...` and `aaa2703a...`, matching `docs/LIGHTER_TESTNET_ADAPTER.md:43-44`); `src/lighter-testnet-adapter.ts:6` |

**Pinning recommendation (no version endpoint exists):** pin the identity table as code constants with `docsReviewedAt: '2026-12-14'` and the doc URL, plus signer tx types `14`/`15` (`lighter-testnet-adapter.ts:8-9`). Fixtures pin response shapes by sha256. Optionally record `/info` `contract_address` and `/` `network_id` as recorded fixtures later. Do not fetch them in this phase.

### Q5. Nonce ownership

- **Allocation (only site):** `src/execution-coordinator.ts:385-398`: `nonce = testnet ? s.nextNonce : max(s.nextNonce, highwater + 1)`, `INSERT INTO oms_nonces`, `oms_highwater` upsert. Observation of venue `nextNonce` with rollback refusal at `:203-217`, staleness at `:307-309`, "never retransmit a nonce" at `:365`.
- **Reads/passes, no allocation:** `src/lighter-testnet-adapter.ts:132-141` `nextNonce()` (read-only, comment "Caller must serialize nonce allocation"), `:180-192` passes the caller's nonce to the signer; `src/testnet-execution-bridge.ts:29-35` passes `request.nonce` and reuses it as `clientOrderIndex`.
- **Unrelated "nonce" (order-book sequence):** `src/lighter-book.ts`, `lighter-stream.ts`, `lighter-evidence.ts`, `lighter-trades.ts`, `archive-audit.ts`, `backtest-replay.ts`, `fleet.ts:24,227` (`bookNonce`), `paper-liquidity.ts`, `paper-btc-execution.ts`, scripts feed drills.
- **AST prototype run this session** (TS compiler API over `src/**` minus `src/web` and `scripts/**`). It flags `++`/`--`, `+=`/`-=`, binary `+`/`-` with an operand named `/nonce/i`, string literals containing `oms_nonces|oms_highwater|oms_observed_nonces|nextNonce`, and calls to `nextNonce`. Current hits: `src/execution-coordinator.ts` (8 SQL/endpoint literals), `src/lighter-testnet-adapter.ts` (1: `/api/v1/nextNonce` read), `scripts/lighter-feed-drills.ts` (1 arithmetic: `begin = nonce - 1`, a synthetic book-frame helper at `:43`).
- **Test design (`tests/venue-nonce-ownership.test.ts`):** walk `src/` (minus `src/web`) and `scripts/`, parse with `ts.createSourceFile`, and unwrap `ParenthesizedExpression` and `??` when resolving operand names. Fail on (a) any nonce-table SQL literal outside `src/execution-coordinator.ts`; (b) any increment, compound assignment or `+/-` arithmetic on a `/nonce/i` name outside the coordinator, except an explicit allowlist `{ 'scripts/lighter-feed-drills.ts': 'synthetic order_book begin_nonce' }`; (c) any `nextNonce` endpoint literal or `.nextNonce(` call outside `{coordinator, lighter-testnet-adapter (read), venue-lighter-execution (read for snapshot only)}`; (d) in the execution set (`lighter-testnet-adapter.ts`, `testnet-execution-bridge.ts`, `venue-*.ts`), any object literal property `nonce:` whose initializer is not an identifier or property access on a parameter (blocks invented values like `nonce: Date.now()`). Add a self-test: feed the scanner a synthetic source with `nonce++` and assert that it fails.

### Q6. Server import closure

No existing transitive test exists. `tests/btc-hourly-breakout.test.ts:110` checks a file list, and `tests/paper-parity.test.ts:192` checks one module's text. Current closure of `src/server.ts` (TS `preProcessFile`, relative imports, includes dynamic `import()`): **95 files**, containing `execution-risk.ts` but **not** `execution-coordinator.ts`, `testnet-execution-bridge.ts` or `lighter-testnet-adapter.ts`. Recommended `tests/venue-server-closure.test.ts`:
1. Closure A: `sourceClosure(root, ['src/server.ts'])` from `src/research-trials.ts:157` (regex; follows `new URL('./x.ts', import.meta.url)` Worker entries such as `src/research-jobs.ts:155`).
2. Closure B: TS `preProcessFile(text, true, true)` walk (also catches `import type` and `export ... from`).
3. Assert neither contains `src/execution-coordinator.ts`, `src/testnet-execution-bridge.ts`, `src/lighter-testnet-adapter.ts`, `src/venue-lighter-execution.ts`, or any file matching `/execution-(coordinator|bridge)|testnet-adapter|venue-.*execution/`.
4. Assert no file in the closure contains a non-literal dynamic `import(` or `require(`, so the walk cannot be bypassed.
5. Negative control: run the walker on a temp entry that imports `venue-lighter-execution.ts` and assert it is detected.

Important coupling: `src/venue-lighter.ts` is in the server closure, so it must not import the execution module. Declare `execution: false` there, and let `venue-lighter-execution.ts` import `venue-lighter.ts`, never the reverse.

### Q7. Rounding

- **Current behavior:** Fleet uses float `floorTo` (`fleet.ts:46`) on `budget / bestPrice` and `|position| * fraction` (`:288,290`), then float `Number(min_base_amount)` and `quantity * bestPrice < Number(min_quote_amount)` (`:293-297`). Paper never rounds. It validates strictly with `units()` (`paper-math.ts:2-16`, which throws `'Quantity/price violates precision'` on extra digits) at `paper.ts:318,401,527-528,545-546,664-667`, and checks min quote exactly with `iocQuoteAtPrice(...) < units(min_quote_amount, 6)`. The parity plan's `trim-long#1` (quantity `0.000001`) depends on that strict rejection (`rejectCategory: 'venue-precision'`).
- **Rule that keeps the golden identical:** do not add rounding inside Paper's matcher or order path. Paper's error strings map to parity reject categories (`PAPER_REJECT_CATEGORIES`, `paper-parity-paper.ts:33`). Rounding belongs to the intent producers (Fleet, and the testnet execution client) through `venue.instruments`.
- **`src/venue-precision.ts` (new; `paper-math.ts` is pinned and cannot gain functions):**
  - Parse decimal strings with `/^\d+(\.\d+)?$/` (and the `e-` form that `units` accepts, if needed). Reject anything else.
  - `floorAtoms(value, decimals)` truncates extra fraction digits toward zero.
  - `ceilAtoms(value, decimals)` raises by one atom when nonzero digits are dropped.
  - `roundOrder({ side, quantity, limitPrice? , referencePrice }, instrument)`: size = `floorAtoms(quantity, sizeDecimals)`; buy limit = `floorAtoms`, sell limit = `ceilAtoms`. If size is 0 or below `units(min_base_amount, sizeDecimals)`, refuse with `{ ok: false, reason: 'minimum-quantity' }`. If `sizeAtoms * priceAtoms < units(min_quote_amount, quoteDec) * 10^(sizeDec + priceDec - quoteDec)` (computed with BigInt and the quote decimals aligned), refuse with `'minimum-notional'`. Never enlarge.
  - Price used for the min-quote check: the rounded limit price, or the best executable price for market orders (the price Fleet already uses).
- **Metadata validity (fail closed):** refuse if `status !== 'active'`, `market_type !== 'perp'`, `is_frozen === true` (when present), decimals not integers in 0..8, `min_base_amount` has more fraction digits than `sizeDecimals`, metadata is missing, or it is older than the freshness bound. Recommend 120 000 ms, the bound Paper already enforces at `paper.ts:558,678`. [ASSUMED threshold choice]
- **Which decimals:** Paper and Fleet use `supported_*` (unchanged). Execution signing uses `size_decimals`/`price_decimals` (`lighter-testnet-adapter.ts:142,155`; `docs/LIGHTER_TESTNET_ADAPTER.md:34`). The instrument exposes both. If they differ for a market, the execution capability refuses that market. [ASSUMED policy]
- **Fleet difference to document:** exact BigInt floor can yield one atom more than the old float floor when the float quotient lands just below a boundary (for example `x.xxx99999`). It never exceeds the budget. This is a deliberate correction required by the locked "no float rounding" decision. It is outside the Paper ledger golden, which does not exercise Fleet. Add a Fleet test over existing fixture inputs asserting identical quantities, plus one boundary vector showing the corrected case. Fleet passes `Number(decimalString)` to `paper.botOrder`, so Paper input types are unchanged.

### Q8. Conformance suite (VENUE-09)

`tests/fixtures/venue-conformance.ts` exports `venueConformance(label, make: (f: VenueFixtures) => Venue, fixtures: VenueFixtures)` that registers `describe/test` blocks. `tests/venue-lighter-conformance.test.ts` calls it twice: mainnet identity (execution off) and testnet identity (execution on, with fake signer and fetch). It checks the following.
1. **Identity:** the valid pair constructs; every mismatched pair throws (mainnet base with 300, testnet base with 304, `testnet.zklighter.elliot.ai` with 300, `api.rh-testnet.lighter.xyz` with 300, trailing slash or path variants, `http:`). `identity` is frozen.
2. **Capability map:** declared keys exactly `{ instruments, marketData, funding, fees, paperFill, execution }`. Calling an undeclared capability throws `Venue capability <x> not declared for <identity>`. Mainnet `execution: false`.
3. **Transport guard:** the injected fetch receives only URLs whose origin equals `identity.restBase`, with no redirects (`redirect: 'error'`). Other origins are refused before fetch. The global `fetch` is never called (swap `globalThis.fetch` with a counter, as in `tests/paper-parity-fixture.test.ts:12-25`).
4. **Instruments:** parse recorded `orderBookDetails` bodies (mainnet: `BTC_FIXTURE_MARKET`; testnet: retained body sha `8b090afd...`). Fail closed on inactive, frozen, missing, duplicate or stale metadata. Rounding vectors cover buy/sell, boundary, below-min-base, below-min-quote and never-enlarged cases.
5. **Market data:** replaying the recorded capture (or scripted frames) through `venue.marketData` gives the same `read(1)` top of book as a directly constructed `LighterBook` (the `btc-mark-parity.ts` pattern).
6. **Funding:** the fixture `fundings` response gives the same `paper_funding` rows as the golden.
7. **Fees:** `venue.fees.schedule === LIGHTER_FEE_SCHEDULE` (identity, version string unchanged); regular IOC tiers exposed.
8. **Paper fill model:** `matchIocWithFee` vectors reproduce the parity fixture legs (`researchExpectation()` executions, e.g. open-long `[10000000x3000, 10000555x2001]`, fee micros `1000223`).
9. **Execution (testnet only):** responses map to `accepted` (200 + `tx_hash` equal to signed `txHash`), `rejected` (integer code not 200), `unknown` (timeout, non-JSON, missing hash, hash mismatch). After `unknown`, the next action is `GET /api/v1/tx?by=hash&value=<signed txHash>` and no `sendTx` precedes it. The client never chooses a nonce: it takes `SendRequest.nonce` and the fake signer asserts that it received exactly that value. Market 1 refused on testnet; BTC is 4096.

## Architecture Patterns

### System Architecture Diagram

```
                    src/server.ts (composition root)
                               |
              createLighterVenue({ network:'mainnet', store, fetch })
                               |
        +----------------------+--------------------------+
        |                LighterVenue (src/venue-lighter.ts)
        |  identity (restBase, chainId) --validated at construction
        |  guardedFetch: origin == identity.restBase else refuse
        |  capabilities: instruments | marketData | funding | fees | paperFill | execution:false
        +---+-----------+-----------+-----------+-------------+-------------+
            |           |           |           |             |
   rest.get(path) marketData   fees      paperFill      guardedFetch
            |      (LighterStream  (lighter-fee-  (paper-fee-     |
            |       same instance)  schedule)      matching)      +--> LighterMarkets(request) -> /api/markets
            |           |                                         +--> Operations(store, vault, request)
            v           v
         Paper(store, venue) ---- validates strictly (units) ---> paper_* tables, fills, audit
            ^           ^
            |           |
   FleetManager(store, paper, venue.marketData, ...)
     sizing: venue-precision.roundOrder(intent, instrument) -> refuse | rounded intent -> paper.botOrder

  (outside server closure)
  ExecutionCoordinator --allocates nonce--> VenueSigningAdapter (venue-lighter-execution.ts)
        |                                     | sign -> keep txHash -> sendTx -> accepted | rejected | unknown
        +<-- unknown: lookupTransaction(txHash) GET /api/v1/tx?by=hash  (must precede any retry)
```

### Recommended Project Structure
```
src/
├── venue.ts                    # types only: VenueIdentity, Capabilities, Venue, Instrument, ExecutionOutcome
├── venue-identity.ts           # LIGHTER_MAINNET / LIGHTER_TESTNET constants, assertIdentity, guardedFetch
├── venue-precision.ts          # exact floor/ceil atoms, roundOrder, metadata validity
├── venue-lighter.ts            # LighterVenue composition (no execution import)
└── venue-lighter-execution.ts  # testnet execution client; imports adapter + coordinator types; never reached by server
tests/
├── fixtures/paper-ledger-canonical.ts, paper-golden-driver.ts, paper-venue-golden.json, observer-pins.json, venue-conformance.ts
├── paper-venue-golden.test.ts, venue-observer-pins.test.ts, venue-server-closure.test.ts, venue-nonce-ownership.test.ts
└── venue-identity.test.ts, venue-precision.test.ts, venue-lighter-conformance.test.ts, venue-lighter-execution.test.ts
```

### Pattern 1: Backward-compatible Paper constructor
**What:** `constructor(store, venueOrRequest: PaperVenue | typeof fetch = fetch, stream?: PaperStream)`. When given a function, Paper builds `lighterPaperVenue({ request, stream })` itself. `paper.ts` then imports only `./venue` types and `./venue-lighter`, and no `./lighter`, `./lighter-stream` or `./lighter-fee-schedule`.
**Why:** there are 45 `new Paper(` call sites (server 1, scripts 1, `btc-mark-parity` 1, parity fixture 2, tests 40). Keeping them unchanged avoids churn in evidence modules and lets the golden run both arms.
**Discriminator:** `typeof arg === 'function'` means legacy fetch. An object must have a frozen `identity` equal to `LIGHTER_MAINNET`, otherwise throw `Paper requires the Lighter mainnet venue`.

### Pattern 2: Byte-identical REST delegation
`venue.rest.get(path, init)` must call `request(identity.restBase + path, init)` with the same string concatenation and the same `{ signal: AbortSignal.timeout(4000) }` init that `paper.ts:382` uses. Keep Paper's own `!response.ok`, JSON parsing and the 4000 ms checks in Paper, so error messages (which feed parity reject categories) do not move.

### Anti-Patterns to Avoid
- **Editing a null-cal-pinned file "just to swap a host"** (`operations.ts`, `paper-funding.ts`, `lighter-fee-schedule.ts`). Use constructor injection of a guarded fetch instead.
- **Rounding inside Paper's order path.** It changes reject messages and categories and breaks the golden.
- **`venue-lighter.ts` importing the execution module.** That pulls the coordinator into the server closure.
- **Treating chain 300 alone as testnet identity.** Robinhood Chain testnet also uses 300.
- **Retrying after `unknown` with a new nonce before a lookup.** The first tx may still execute.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Canonical JSON / digests | New serializer | `canonicalJson`, `parityDigest` (`src/paper-parity.ts:91-99`) | Already sorted-key, undefined-skipping, used by parity reports |
| Source closure walk | New regex walker | `sourceClosure` (`src/research-trials.ts:157`) + TS `preProcessFile` | Handles Worker `new URL` entries |
| 18-file hashing | Own hasher | `hashAcceptanceSources` (`scripts/lighter-acceptance-evidence.ts:15`) | Same bytes the observer reports |
| Decimal parsing to atoms | `parseFloat`, `toFixed` | `units` for strict validation; new `floorAtoms`/`ceilAtoms` only for truncation | Float error |
| Fixture DB guard | New temp logic | `assertFixtureDbPath` (`src/paper-parity-fixture.ts:107`) | Refuses `data/` and pre-existing DBs |
| Lighter SDK / nonce manager | Port `lighter-python` nonce manager | `ExecutionCoordinator` | Coordinator is the single nonce owner |

## Common Pitfalls

### Pitfall 1: Golden recorded after Paper was touched
**What goes wrong:** the golden pins the new behavior, so it proves nothing. **How to avoid:** separate commit, ancestry check in verification. **Warning sign:** golden and `src/paper.ts` changes in the same commit.

### Pitfall 2: Hidden wall-clock dependence
**What goes wrong:** funding hour, risk day or the `Date.now() - lastUse < 1000` single-flight check (`paper.ts:625`) differ between runs. **How to avoid:** frozen clock, advanced explicitly by 1050 ms. **Warning sign:** a run fails only near hour or day boundaries.

### Pitfall 3: Paper stores venue identity or metadata in new state keys
**What goes wrong:** the ledger dump changes. **How to avoid:** the venue writes nothing to Paper's store. Paper still writes `paperMarkets` as today.

### Pitfall 4: Guarded fetch blocks the e2e preload
`e2e/market-preload.ts:76-78` mocks `globalThis.fetch` for `mainnet.zklighter.elliot.ai` and `testnet.zklighter.elliot.ai`. Build the guarded fetch over the runtime `fetch` at construction time (after preload), as today. Expect the testnet `LighterMarkets` panel to report `disconnected` once the old host is refused, because `LighterMarkets` (pinned) hard-codes `testnet.zklighter.elliot.ai`. Check e2e assertions on testnet market status.

### Pitfall 5: `operations.test.ts:132` expects the old testnet host
That test injects its own mock into `Operations`, so it stays green. The server-level guard refuses the host at runtime. Do not "fix" `operations.ts` (null-cal pinned).

### Pitfall 6: Testnet BTC is market 4096
The adapter refuses market 1 on testnet (`lighter-testnet-adapter.ts:43`). The "market 1 only" scope applies to mainnet Paper.

### Pitfall 7: Signed hash discarded
`#submit` keeps only `txInfo` (`lighter-testnet-adapter.ts:165-168`). The execution module must capture `txHash` by wrapping the injected signer's `SignCreateOrder`/`SignCancelOrder` results, or by a small additive adapter change (the adapter is not pinned), and store it durably before `sendTx`.

## Code Examples

### Deterministic Paper replay harness (verified primitives)
```typescript
// Source: Bun docs https://bun.com/docs/test/dates-times; verified on Bun 1.4.4 this session
import { setSystemTime, spyOn } from 'bun:test';
let n = 0;
const uuid = spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` as any);
let now = Date.parse('2026-01-01T00:10:00.000Z'); setSystemTime(now);
try {
  for (const [i, step] of BTC_FIXTURE_PLAN.entries()) {
    if (i) setSystemTime(now += 1050);          // replaces Bun.sleep(1050)
    await paper.order({ id: parityOrderId(step.intentId, step.attempt), ...step.body });
  }
  await paper.settleFunding(Math.floor(now / 3_600_000) * 3_600_000 + 2 * 3_600_000 + 1000);
} finally { uuid.mockRestore(); setSystemTime(); }
```

### Identity table
```typescript
// Source: https://docs.lighter.xyz/api (reviewed 2026-12-14)
export const LIGHTER_MAINNET = Object.freeze({ venue: 'lighter', restBase: 'https://mainnet.zklighter.elliot.ai', chainId: 304 } as const);
export const LIGHTER_TESTNET = Object.freeze({ venue: 'lighter', restBase: 'https://api.testnet.lighter.xyz', chainId: 300 } as const);
export function assertLighterIdentity(restBase: string, chainId: number) {
  const match = [LIGHTER_MAINNET, LIGHTER_TESTNET].find(i => i.restBase === restBase && i.chainId === chainId);
  if (!match) throw new Error(`Venue identity (${restBase}, ${chainId}) is not a reviewed Lighter pair`);
  return match;
}
```

### Unknown outcome gate (execution client)
```typescript
// Lookup endpoint: https://docs.lighter.xyz/api/transactions/tx.md
// state: 'found' -> nonce consumed: never resend; hand to coordinator reconciliation (order/fill evidence).
// state: 'not-found' | 'unreadable' -> stays unknown; no automatic retry in Phase 2.
async function lookupTransaction(txHash: string): Promise<{ state: 'found' | 'not-found' | 'unreadable'; status?: number }>;
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Testnet host `testnet.zklighter.elliot.ai` | `https://api.testnet.lighter.xyz` | Before 2026-12-09 (old host fails DNS) | Refuse the old host in venue identity |
| Chain ID identifies network | `(restBase, chainId)` pair | Robinhood Chain testnet shares 300 | VENUE-06 must compare both |
| SDK-managed nonces (lighter-python optimistic manager) | Caller-managed explicit nonce from `nextNonce` | Current docs | Matches coordinator ownership |

**Deprecated/outdated:** `docs/LIGHTER.md:39` still lists `testnet.zklighter.elliot.ai`. Optionally update it in this phase; it is a doc, not pinned.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Metadata freshness bound of 120 000 ms for venue rounding (reusing Paper's bound) | Q7 | Too strict refuses Fleet orders; too loose trades on stale precision |
| A2 | Execution refuses a market whose `size_decimals`/`price_decimals` differ from `supported_*` | Q7 | May refuse a valid market; no money risk |
| A3 | Lighter checks the minimum quote at the order's price | Q7 | Orders near the minimum could be venue-rejected; never enlarged either way |
| A4 | A `/api/v1/tx` 200 response with matching hash means the nonce was consumed, so never resend | Q5/Q8 | Fail-closed reading; worst case an order stays blocked |
| A5 | `EnrichedTx.status` integer meanings unknown; do not map to filled/rejected | Q4 | None if treated as opaque; the coordinator still needs order/fill evidence |
| A6 | Not-found code for `/api/v1/tx` is an HTTP 400 `ResultCode` (exact code unknown) | Q4 | Classification must not depend on a specific code number |

## Open Questions (RESOLVED)

1. **Which "recorded capture already in the repository" to use.**
   - What we know: no raw WS capture is tracked in git. The local candidate `data/archive/2026-11-11/1794429565672-68a45977-0520-46cb-95ef-36a9fbbc5bee.json` (354,713 B, sha `f50233ba...`, closed BTC root) fits. Its sibling manifest records the same sha.
   - What's unclear: whether the operator wants real mainnet capture bytes committed under `tests/fixtures/` (git-ignored evidence moving into the repo).
   - Recommendation: copy that file with its manifest into `tests/fixtures/lighter-btc-root-f50233ba.json` and pin its sha in the test (single-line JSON, so no `.gitattributes` change is needed). If the operator declines, use the scripted stream frames from `tests/paper-stream.test.ts` as the stream-mode arm and state that substitution in the plan.
   - RESOLVED: Do not copy `data/archive` captures. Use the REST fixture on a frozen clock plus the scripted stream frames (02-CONTEXT.md "Resolved after research").
2. **Testnet `LighterMarkets` display after refusing the old host.** The panel will show disconnected, because `src/lighter.ts` (pinned) cannot be changed to the new host. Recommendation: accept it and note it in the phase summary. A testnet display via the venue's own metadata read is Phase 3 or a feed release.
   RESOLVED: Accept the disconnected panel and record it in the summary (02-CONTEXT.md).
3. **Where the signed `txHash` is stored durably before `sendTx`.** Option A: add a coordinator hook `recordSignedTransaction(clientId, txHash)` called through `SendRequest` before dispatch (single durable store). Option B: a journal table owned by the execution module. Recommendation: A. The coordinator already owns order state, and the "durable before effect" convention favors it.
   RESOLVED: Option A, the coordinator `recordSignedTransaction` hook (02-CONTEXT.md).
4. **Tx status codes.** Undocumented. Recommendation: treat them as opaque in Phase 2, and record real testnet responses as fixtures in the operator-run testnet phase.
   RESOLVED: Opaque in Phase 2; the order stays blocked (02-CONTEXT.md).

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Bun | all tests | ✓ (`%USERPROFILE%\.bun\bin\bun.exe`; not on Git Bash PATH) | 1.4.4 | call by full path |
| Node | ad-hoc AST scripts | ✓ | v26.13.1 | Bun |
| TypeScript compiler API | AST/closure tests | ✓ | 5.9.3 | — |
| Python venv `research/.venv` | pin audits (`test_protocol_pins.py`, `test_null_calibration_sources.py`) | ✓ (present) | system python 3.11.9; venv per uv lock | CI runs them |
| uv | locked Python suite | ✗ on PATH | — | use `research/.venv` python or rely on CI |
| Network to Lighter | none (forbidden) | n/a | — | recorded fixtures only |

**Missing dependencies with no fallback:** none.

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | `bun:test` (Bun 1.4.4); Python `unittest` for pin audits |
| Config file | none (`package.json` script `test: bun test ./tests`; `tsconfig.json`) |
| Quick run command | `bun test tests/venue-*.test.ts tests/paper-venue-golden.test.ts tests/paper-parity-fixture.test.ts` |
| Full suite command | `bun run check` then `python -B -m unittest discover -s research -p "test_*.py"` (venv) and `git diff --exit-code 2b6dffd -- $FROZEN` |

### Phase Requirements -> Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| VENUE-01 | Capability map declared; undeclared capability refused; Paper has no `./lighter*` imports | unit + static | `bun test tests/venue-lighter-conformance.test.ts tests/venue-identity.test.ts` | ❌ Wave 0/1 |
| VENUE-02 | 18 pinned hashes equal committed manifest; null-cal supplement unchanged | static | `bun test tests/venue-observer-pins.test.ts` + `python -B -m unittest research.test_protocol_pins` (from repo root via venv) | ❌ Wave 0 |
| VENUE-03 | Golden sha equal for legacy and venue arms, plain and restart | integration | `bun test tests/paper-venue-golden.test.ts` | ❌ Wave 0 |
| VENUE-04 | accepted/rejected/unknown mapping; lookup precedes any retry; nonce AST guard | unit + static | `bun test tests/venue-lighter-execution.test.ts tests/venue-nonce-ownership.test.ts` | ❌ Wave 0/3 |
| VENUE-04 / D-server | Server closure excludes execution modules | static | `bun test tests/venue-server-closure.test.ts` | ❌ Wave 0 |
| VENUE-05 | Floor size, buy-limit floor, sell-limit ceil, min base/quote refusal, stale/missing/frozen refusal; Fleet uses it | unit | `bun test tests/venue-precision.test.ts tests/fleet.test.ts` | ❌ / ✅ (fleet exists) |
| VENUE-06 | Mismatched pairs throw (incl. RH testnet 300, old host) | unit | `bun test tests/venue-identity.test.ts` | ❌ Wave 1 |
| VENUE-09 | Reusable suite passes for mainnet and testnet `LighterVenue` | conformance | `bun test tests/venue-lighter-conformance.test.ts` | ❌ Wave 1 |

### Sampling Rate
- **Per task commit:** quick run command plus `bun run typecheck`.
- **Per wave merge:** `bun test ./tests` + Python pin audits.
- **Phase gate:** `bun run check`, Python research suite, frozen-path diff empty, golden ancestry check (golden commit precedes the first `src/paper.ts` change).

### Wave 0 Gaps
- [ ] `tests/fixtures/paper-ledger-canonical.ts`, `tests/fixtures/paper-golden-driver.ts`, `tests/fixtures/paper-venue-golden.json`, `tests/paper-venue-golden.test.ts` (VENUE-03), committed before Paper edits
- [ ] `tests/fixtures/observer-pins.json`, `tests/venue-observer-pins.test.ts` (VENUE-02)
- [ ] `tests/venue-server-closure.test.ts` (server isolation)
- [ ] `tests/venue-nonce-ownership.test.ts` with scanner self-test (VENUE-04)
- [ ] Recorded fixtures: copy of testnet `orderBookDetails` body (sha `8b090afd...`) and the chosen BTC root capture, subject to Open Question 1

## Security Domain

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | no (no new auth) | existing operator sessions |
| V3 Session Management | no | — |
| V4 Access Control | yes | Capability map refuses undeclared capabilities; server closure excludes execution |
| V5 Input Validation | yes | Strict decimal regex, BigInt atoms, metadata validity checks, bounded response size (adapter's 2 MiB reader) |
| V6 Cryptography | no new crypto | sha256 via `Bun.CryptoHasher`; signer stays injected and is never loaded by the repo |
| V12/V13 Files & API (SSRF) | yes | Guarded fetch: origin must equal identity `restBase`; `redirect: 'error'`; paths are code constants, never request-supplied |

### Known Threat Patterns

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Testnet key used against a mainnet base (or RH testnet) | Spoofing / Elevation | `(restBase, chainId)` pair check at construction; adapter already hard-codes origin and refuses URL overrides (`lighter-testnet-adapter.ts:77-79`) |
| Duplicate execution after ambiguous send | Tampering | Never resend a nonce; `unknown` blocks opens (`execution-coordinator.ts:325,357,372`); lookup by signed hash before retry |
| Stale or forged metadata enlarging orders | Tampering | Fail-closed freshness; never enlarge; exact integer math |
| Evidence pin drift via convenience edits | Repudiation | Observer-pin test, null-cal pin audit, frozen diff |
| Secret leakage | Information disclosure | No credentials in tests; never read `data/vault.key`; fake signer only |

## Sources

### Primary (HIGH confidence)
- Repo files cited inline (grep/AST/hash results from this session): `scripts/lighter-acceptance-evidence.ts`, `research/stage_a_null_calibration_source_pins.json`, `src/btc-preflight-binding.ts`, `src/paper.ts`, `src/paper-parity-fixture.ts`, `src/fleet.ts`, `src/execution-coordinator.ts`, `src/lighter-testnet-adapter.ts`, `src/testnet-execution-bridge.ts`, `src/research-trials.ts`, `docs/PROTOCOL_PINS.md`, `docs/LIGHTER_TESTNET_ADAPTER.md`, `.gitattributes`
- https://docs.lighter.xyz/api - base URLs and chain IDs
- https://docs.lighter.xyz/api/transactions/tx.md - tx lookup
- https://docs.lighter.xyz/api/transactions/sendtx.md - sendTx
- https://docs.lighter.xyz/api/api-keys/nextnonce.md - nextNonce
- https://docs.lighter.xyz/api/orders/orderbookdetails.md - metadata fields
- https://docs.lighter.xyz/developers/reference/wasm-signer.md - signer result incl. `txHash`, skipNonce
- https://docs.lighter.xyz/api/system/status.md, https://docs.lighter.xyz/api/system/info.md - no version signal
- https://bun.com/docs/test/dates-times - `setSystemTime`

### Secondary (MEDIUM confidence)
- https://raw.githubusercontent.com/elliottech/lighter-python/main/lighter/signer_client.py - SDK nonce manager behavior
- https://github.com/nautechsystems/nautilus_trader/blob/develop/docs/integrations/lighter.md - corroborates testnet host and chain 300 sharing, lookup-by-signed-hash recovery, no resend on ambiguous delivery

### Tertiary (LOW confidence)
- None used for decisions. Tx status meanings remain undocumented.

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH. There are no new packages, and all tools were verified locally.
- Architecture: HIGH. Touch points, pins and closures were verified by tooling.
- Pitfalls: HIGH for repo pitfalls, MEDIUM for Lighter tx semantics.

**Research date:** 2026-12-14
**Valid until:** 2027-01-13 for repo facts. Re-check Lighter docs before any operator testnet run (7 days).
