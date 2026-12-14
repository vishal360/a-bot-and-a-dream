# Phase 2: Venue Contract and Lighter Adapter - Pattern Map

**Mapped:** 2026-12-14
**Files analyzed:** 27 (5 new `src/` modules, 6 modified `src/` modules, 16 new test/fixture files)
**Analogs found:** 26 / 27
**Base commit:** `2e32a82` (record pins and golden from here, before any `src/paper.ts` edit)

Hard limits that override every pattern below:
- Never edit the 18 observer files (`acceptanceSourceFiles`, `scripts/lighter-acceptance-evidence.ts:6-11`) or any file in `research/stage_a_null_calibration_source_pins.json` (`src/operations.ts`, `src/lighter-fee-schedule.ts`, `src/paper-fee-matching.ts`, `src/paper-funding.ts`, `src/paper-ledger.ts`, `src/paper-ioc-budget.ts`, `src/fee-rate.ts`, ...). Analogs from those files are read-only references.
- `src/venue-lighter.ts` sits in the server closure, so it must never import `src/venue-lighter-execution.ts`, `src/execution-coordinator.ts`, `src/testnet-execution-bridge.ts` or `src/lighter-testnet-adapter.ts`.

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|---|---|---|---|---|
| `src/venue.ts` (new, types only) | model (types) | n/a | `src/execution-coordinator.ts:6-50`, `src/fleet.ts:16-28` | role-match |
| `src/venue-identity.ts` (new) | config + guard | request-response (fetch guard) | `src/lighter-testnet-adapter.ts:3-4,76-98` | exact |
| `src/venue-precision.ts` (new) | utility | transform | `src/paper-math.ts:1-17` | exact |
| `src/venue-lighter.ts` (new) | service (composition) | request-response + streaming | `src/btc-mark-parity.ts:57-67`, `src/testnet-execution-bridge.ts:14-43` | role-match |
| `src/venue-lighter-execution.ts` (new) | service (adapter) | request-response | `src/testnet-execution-bridge.ts` | exact |
| `src/paper.ts` (modify) | service | request-response | itself (`:1-18,73,381-387`) | self |
| `src/server.ts` (modify) | composition root | wiring | itself (`:5-10,47-55,76,82-84`) | self |
| `src/fleet.ts` (modify, rounding only) | service | transform | itself (`:46,276-298`) | self |
| `src/paper-parity-fixture.ts` (modify, host constant) | test harness | request-response | itself (`:8,143-146`) | self |
| `src/lighter-testnet-adapter.ts` (optional additive change) | adapter | request-response | itself (`:158-178`) | self |
| `src/execution-coordinator.ts` (modify, `recordSignedTransaction` hook) | service (OMS) | CRUD | itself (`:42-50,396-411`) | self |
| `tests/fixtures/paper-ledger-canonical.ts` | test helper | transform | `src/paper-parity.ts:91-99`, `src/paper-parity-fixture.ts:117-121` | role-match |
| `tests/fixtures/paper-golden-driver.ts` | test helper | batch replay | `src/paper-parity-fixture.ts:136-242` | exact |
| `tests/fixtures/paper-venue-golden.json` | fixture data | n/a | none in `tests/fixtures/` (all `.ts`) | no analog (format given in RESEARCH Q3 step 4) |
| `tests/fixtures/observer-pins.json` | fixture data | n/a | output of `hashAcceptanceSources` (`scripts/lighter-acceptance-evidence.ts:12-20`) | data-shape match |
| `tests/fixtures/venue-conformance.ts` | test helper (suite factory) | n/a | `tests/paper-stream.test.ts:28-40` (fixture factory) | partial |
| `tests/paper-venue-golden.test.ts` | test | integration | `tests/paper-parity-fixture.test.ts:1-40` | exact |
| `tests/venue-observer-pins.test.ts` | test | static | `tests/lighter-acceptance-inspection.test.ts:101-116` | exact |
| `tests/venue-server-closure.test.ts` | test | static | `src/research-trials.ts:153-176` + `research/test_null_calibration_sources.py:19-41` | role-match |
| `tests/venue-nonce-ownership.test.ts` | test | static (AST) | `research/test_null_calibration_sources.py:19-41` (TS compiler API use) | partial |
| `tests/venue-identity.test.ts` | test | unit | `tests/lighter-testnet-adapter.test.ts:20-26` | exact |
| `tests/venue-precision.test.ts` | test | unit | `tests/lighter-testnet-adapter.test.ts:44-` (precision refusals) | role-match |
| `tests/venue-lighter-conformance.test.ts` | test | conformance | `tests/paper-stream.test.ts`, `tests/btc-mark-parity.test.ts` | role-match |
| `tests/venue-lighter-execution.test.ts` | test | unit | `tests/testnet-execution-bridge.test.ts:15-30`, `tests/lighter-testnet-adapter.test.ts:7-17` | exact |
| `tests/fleet.test.ts` (extend) | test | unit | itself (`:11,49`) | self |
| `tests/fixtures/lighter-testnet-orderbookdetails-8b090afd.json` (recorded body) | fixture data | n/a | `BTC_FIXTURE_MARKET` in `src/paper-parity-fixture.ts` | partial |
| `docs/LIGHTER.md:39` (optional doc fix) | doc | n/a | n/a | n/a |

## Pattern Assignments

### `src/venue.ts` (types only)

**Analog:** `src/execution-coordinator.ts:6-50` and `src/fleet.ts:16-28`

Conventions to copy: string-literal unions for states, TSDoc on fields that carry policy, structural interfaces that existing objects already satisfy (Fleet's `FleetFeed` is satisfied by `LighterStream` without a nominal type).

`src/execution-coordinator.ts:42-50`:
```typescript
export interface SendRequest {
  order: Readonly<DurableOrder>; nonce: number; fence: number; leaseOwner: string;
  /** Signing adapter must recheck lease, authorization and risk before signing and dispatch. */
  assertCurrentLease: () => void;
}
export interface VenueSigningAdapter {
  /** HTTP acceptance is NOT execution. Any error is ambiguous; no automatic resend. */
  send(request: SendRequest): Promise<{ accepted: true; transactionId: string }>;
}
```
`src/lighter-testnet-adapter.ts:27-30` (outcome union to reuse for `ExecutionOutcome`):
```typescript
export type TestnetSubmission =
  | { status: 'accepted'; txHash: string }
  | { status: 'rejected'; reason: 'Venue rejected transaction' }
  | { status: 'unknown'; reason: 'Transaction outcome unknown; reconcile before any further action' };
```
`src/fleet.ts:20-28` (structural market-data type; `venue.marketData` must satisfy this so Fleet needs no type change):
```typescript
export interface FleetFeed {
  status(): Parameters<FeedHealthGuard['sample']>[0];
  read(marketId: number, limit?: number): { bids: ...; asks: ...; receivedAt?: ...; stats?: ... } | null;
  evidence?: { recentTrades(marketId: number, limit?: number): PublicTrade[] } | null;
}
```
Use `type` aliases (project prefers PascalCase `type` over `interface`, CLAUDE.md), but `interface` is accepted where it mirrors `VenueSigningAdapter`. Use `import type` for every import into this file, so it adds no runtime edges to the server closure.

---

### `src/venue-identity.ts` (identity constants + guarded fetch)

**Analog:** `src/lighter-testnet-adapter.ts`

Constants pattern (`:3-4`):
```typescript
export const LIGHTER_TESTNET_ORIGIN = 'https://api.testnet.lighter.xyz';
export const LIGHTER_TESTNET_CHAIN_ID = 300;
```
Construction-time refusal pattern (`:77-79`): check every identity field and refuse override keys explicitly.
```typescript
if (!options || options.sessionOptIn !== true || options.environment !== 'testnet' || options.chainId !== 300) throw new Error('Explicit chain 300 testnet session opt-in required');
// Reject runtime URL/config overrides as well as typed misuse; there is exactly one transport origin.
if (['url', 'baseUrl', 'baseURL', 'host', 'origin'].some(k => k in options)) throw new Error('Testnet URL overrides are forbidden');
```
Fetch hardening pattern (`:98`), copy the init flags into the guarded fetch:
```typescript
const response = await this.#request(LIGHTER_TESTNET_ORIGIN + path, { ...init, redirect: 'error', signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
```
Identity table to implement: RESEARCH.md "Identity table" (`Object.freeze({ venue: 'lighter', restBase, chainId } as const)`, `assertLighterIdentity` throws `Venue identity (${restBase}, ${chainId}) is not a reviewed Lighter pair`). Mainnet `restBase` must be the exact string `'https://mainnet.zklighter.elliot.ai'` from `src/lighter.ts:1` so Paper's URL concatenation stays byte-identical.

Guarded fetch notes:
- Compare `new URL(input).origin === identity.restBase` before calling the inner fetch. Refuse anything else with a thrown `Error`, before any I/O.
- Preserve the `preconnect` property shape used by injected fetches (`Object.assign(async (...) => ..., { preconnect: ... })`, `src/paper-parity-fixture.ts:143,158`; `src/btc-mark-parity.ts:65`), so `typeof fetch` typechecks.
- For `LighterMarkets` and `Operations` (pinned, cannot change): build a guard that allows only the mainnet origin, so their hard-coded `testnet.zklighter.elliot.ai` calls are refused. `LighterMarkets` already catches failures into `'disconnected / quotes may be stale'` (`src/lighter.ts:22`).
- Do not pass `redirect: 'error'` into the Paper `rest.get` path. Paper's init is exactly `{ signal: AbortSignal.timeout(4000) }` (RESEARCH Pattern 2) and the golden depends on the injected request seeing the same call. Apply hardening flags only on the guard path used for the execution client and the server-level guards, or verify the golden still matches.

---

### `src/venue-precision.ts` (exact floor/ceil, `roundOrder`, metadata validity)

**Analog:** `src/paper-math.ts:1-17` (`units`; pinned, so do not add functions there)

Decimal parsing and atom math to mirror (`:2-16`):
```typescript
export function units(value: number | string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 8) throw new Error('Invalid precision');
  let text = String(value);
  if (text.startsWith('.')) text = '0' + text;
  if (/^\d+(?:\.\d+)?e-\d+$/.test(text)) { /* expands e- notation */ }
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Invalid decimal economics');
  const [whole, fraction = ''] = text.split('.');
  if (fraction.slice(decimals).replace(/0/g, '')) throw new Error('Quantity/price violates precision');
  const result = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((fraction.slice(0, decimals).padEnd(decimals, '0')) || '0');
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Economics overflow');
  return result;
}
const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b;
```
`floorAtoms` = same parse, but truncate `fraction.slice(decimals)` instead of throwing. `ceilAtoms` = floor plus `1n` when the dropped digits are nonzero. Reuse `units(min_base_amount, sizeDecimals)` directly for the minimums (strict, so a malformed minimum refuses).

Explicit-decimal boundary (`src/lighter-testnet-adapter.ts:56-62`):
```typescript
// Only explicit decimal strings enter the signing boundary. Never round floats or exponent notation.
if (typeof value !== 'string' || value.length > 40 || !/^\d+(?:\.\d+)?$/.test(value)) throw new Error('Explicit decimal string required');
```
Verdict shape (guards return a reason, CLAUDE.md "Fail closed"): `{ ok: true, quantity, limitPrice } | { ok: false, reason: 'minimum-quantity' | 'minimum-notional' | 'metadata-unavailable' | ... }`. Reuse Fleet's existing `blocked(...)` reason strings `'minimum-quantity'` and `'minimum-notional'` (`src/fleet.ts:294,297`) so journal entries keep the same reason codes.

Metadata-validity checks to mirror: `src/paper.ts:397` (safe-integer `market_id`, `supported_size_decimals` in 0..8, positive `min_base_amount`) and `src/lighter-testnet-adapter.ts:152` (`market_type === 'perp'`, `status === 'active'`). Freshness bound 120 000 ms (RESEARCH A1, `paper.ts:558,678`).

Caution: `tests/fleet.test.ts:11` passes numeric minimums (`min_base_amount: 0.001, min_quote_amount: 10`) and `market_id: 0`. `String(0.001)` is `'0.001'`, which `units` accepts, but tiny floats stringify as `1e-7` (handled by the `e-` branch). The precision module must accept `number | string` minimums the same way `units` does, or the Fleet tests break.

---

### `src/venue-lighter.ts` (LighterVenue composition, no execution import)

**Analogs:** `src/btc-mark-parity.ts:57-67` (composes `LighterStream`, `Operations`, `Paper` around one injected fetch) and `src/testnet-execution-bridge.ts:14-27` (factory that validates, freezes, then builds the transport).

`src/btc-mark-parity.ts:60,65-67`:
```typescript
const stream = new LighterStream(store, { connect: () => socket, clock: () => clock, marketStats: true, tradeEvidence: true });
const refuseNetwork: typeof fetch = Object.assign(async () => { throw new Error('Mark parity is offline'); }, { preconnect() {} });
new Operations(store, {} as Vault, refuseNetwork);
const paper = new Paper(store, refuseNetwork, stream);
```
`src/testnet-execution-bridge.ts:14-27` (factory shape: validate inputs, `Object.freeze` copies, then construct):
```typescript
export function createLighterTestnetBridge(binding: AccountBinding, options: TestnetAdapterOptions,
  markets: Readonly<Record<string, TestnetMarket>>): VenueSigningAdapter {
  if (binding.environment !== 'testnet' || binding.chainId !== '300' || ...) throw new Error('Testnet bridge account/key/chain binding mismatch');
  binding = Object.freeze({ ...binding });
  ...
  const transport = new LighterTestnetAdapter(options);
  return { async send(request) { ... } };
}
```
Server construction to absorb (`src/server.ts:49-53`): the `LighterStream` options object, including the `onUpdate` callback that references `paper`, must pass through unchanged. Either accept `streamOptions` in `createLighterVenue({ network, store, fetch, stream })` or accept an already-built stream.

Fees and fill model: re-export the same objects, never copies. `src/paper.ts:7,214-222` reads `LIGHTER_FEE_SCHEDULE.version`, `.orderPath` and `LIGHTER_REGULAR_IOC_TIERS`; `venue.fees.schedule === LIGHTER_FEE_SCHEDULE` must hold by identity.

Capability refusal: message `Venue capability <x> not declared for <identity>` (RESEARCH Q8.2). Declare `execution: false` here.

Also export `lighterPaperVenue({ request, stream })` used by Paper's compat path (RESEARCH Pattern 1).

---

### `src/venue-lighter-execution.ts` (testnet execution client, outside server closure)

**Analog:** `src/testnet-execution-bridge.ts` (whole file, 43 lines)

Imports (`:1-2`), extend with `./venue-lighter` and `./venue-identity`:
```typescript
import { assertTestnetMarketBinding, LighterTestnetAdapter, type TestnetAdapterOptions, type TestnetMarket } from './lighter-testnet-adapter';
import type { AccountBinding, VenueSigningAdapter } from './execution-coordinator';
```
Module doc (`:9-13`): copy the "Optional bridge only; never imported by server and never reads credentials." TSDoc.

Nonce pass-through (`:28-37`), the client never chooses a nonce:
```typescript
async send(request) {
  const { order, nonce, assertCurrentLease } = request;
  for (const key of ['environment', 'chainId', 'accountId', 'apiKeyId', 'generation'] as const)
    if (order.binding[key] !== binding[key]) throw new Error('Order bridge binding mismatch');
  ...
  assertCurrentLease();
  const response = await transport.submitIoc({ market, clientOrderIndex: nonce, nonce, ... }, assertCurrentLease);
  if (response.status !== 'accepted') throw new Error('Testnet acceptance unresolved; coordinator must retain reservation');
  return { accepted: true, transactionId: response.txHash };
}
```
The AST nonce test (d) requires every `nonce:` property initializer here to be an identifier or a property access on a parameter, as above.

Signed-hash capture (Pitfall 7): `src/lighter-testnet-adapter.ts:162-169` keeps only `txInfo`:
```typescript
const signed = checked(sign());
const info = signed.txInfo;
if (signed.txType !== expectedType || typeof info !== 'string' || !info || info.length > 100000) throw new Error('Invalid signed transaction');
txInfo = info;
```
Either wrap the injected signer's `SignCreateOrder` result to read `txHash`, or make an additive adapter change that validates `signed.txHash` with the same regex used for `tx_hash` (`:174`, `/^[a-zA-Z0-9_-]{1,256}$/` — note real hashes start with `0x`, which this regex already accepts) and calls a pre-send hook. The adapter is not pinned. Then call `request.recordSignedTransaction(txHash)` before `sendTx`.

Lookup after `unknown`: reuse the adapter's bounded `#json` reader pattern (`:90-130`: `AbortController` + `Promise.race` deadline, 2 MiB streamed cap, fatal UTF-8 decode, `record(body)` check) for `GET /api/v1/tx?by=hash&value=<txHash>`. Map to `'found' | 'not-found' | 'unreadable'` (RESEARCH "Unknown outcome gate"); treat `status` as opaque.

Testnet market: BTC is 4096; market 1 throws `'Testnet market 1 is not bound'` (`lighter-testnet-adapter.ts:43`).

---

### `src/paper.ts` (modify: venue in place of `lighter*` imports)

**Analog:** itself.

Imports to remove (`:3,7,11`):
```typescript
import { lighterHosts } from './lighter';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS } from './lighter-fee-schedule';
import type { LighterStream } from './lighter-stream';
```
Constructor to make backward-compatible (`:73`):
```typescript
constructor(private store: Store, private request: typeof fetch = fetch, private stream?: LighterStream) {
```
REST call to route through `venue.rest.get` with an identical URL string and init (`:381-387`); keep the `!response.ok`, JSON and 4000 ms checks and their messages in Paper:
```typescript
private async get(path: string) {
  const start = Date.now(), response = await this.request(lighterHosts.mainnet + path, { signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new Error('Mainnet data unavailable');
  const body = await response.json();
  if (Date.now() - start > 4000) throw new Error('Depth request too slow');
  return body;
}
```
Funding callback stays as is (`:113`, `path => this.get(path)`), so the pinned `PaperFunding` sees the same calls. Do not add rounding to the order path (`:318,401,527-528,545-546,664-667` use strict `units`). Do not write any new state key (Pitfall 3). There are 45 `new Paper(` call sites; keep `(store, request, stream?)` working.

---

### `src/server.ts` (modify: construct `LighterVenue`, guard pinned consumers)

**Analog:** itself. Current lines:
```typescript
// :47
const operations = new Operations(store, new Vault('data/vault.key'));
// :49-54
const feed = new LighterStream(store, { marketStats: true, tradeEvidence: true, onUpdate: () => { paper.onFeedUpdate(); updates.request(); void paper.monitor()... } });
const paper = new Paper(store, fetch, feed);
// :76
const fleet = new FleetManager(store, paper, feed, journal, strategyRegistry, feedGuard, { onWatchChange: ... }, undefined, promotion);
// :82
const markets = new LighterMarkets();
```
Target: `Operations(store, vault, venueGuardedFetch)` (third arg exists, `src/operations.ts:33`), `new LighterMarkets(venueGuardedFetch)` (`src/lighter.ts:5` takes `request`), `new Paper(store, venue)`, `FleetManager(store, paper, venue.marketData, ...)`, and `DataEngine(store, venue.marketData.evidence, ...)` (`:60`). Build the guarded fetch over the runtime `fetch` at construction time, after the e2e preload swaps `globalThis.fetch` (`e2e/market-preload.ts:75-78`, Pitfall 4). Keep construction inline and thin (CLAUDE.md anti-pattern "Inline logic in `src/server.ts`"): the factory lives in `src/venue-lighter.ts`.

---

### `src/fleet.ts` (modify: rounding via `venue-precision`)

**Analog:** itself. Replace the float helper (`:46`) and sizing block (`:276-298`):
```typescript
const floorTo = (value: number, decimals: number) => Math.floor(value * 10 ** decimals) / 10 ** decimals;
...
const sizeDecimals = market.supported_size_decimals as number;
quantity = floorTo(budget / bestPrice, sizeDecimals);                               // open
quantity = floorTo(Math.abs(position!.quantity) * proposal.fraction, sizeDecimals); // close
if (!Number.isFinite(quantity) || quantity <= 0 || quantity < Number(market.min_base_amount)) return blocked('minimum-quantity', `Quantity below venue minimum ${market.min_base_amount} ${bot.symbol}`, { checks: riskChecks });
if (quantity * bestPrice < Number(market.min_quote_amount)) return blocked('minimum-notional', `Order value below venue minimum $${market.min_quote_amount}`, { checks: riskChecks });
```
Keep the `blocked(reason, message, { checks })` call shape and messages. Keep `quantity: number` for `paper.botOrder` (convert the exact decimal string with `Number(...)`). `budget / bestPrice` is itself a float division; do the division in BigInt atoms (budget micros times `10^sizeDecimals` divided by price atoms) to honor "no float rounding". Fleet's market import path stays `./paper` (`leverageLimit`, `:8`); no `./lighter*` import is added.

---

### `src/paper-parity-fixture.ts` (modify: host constant)

**Analog:** itself (`:8,145-146`):
```typescript
import { lighterHosts } from './lighter';
...
if (!url.startsWith(lighterHosts.mainnet + '/')) throw new Error('Offline fixture: unexpected host');
const path = url.slice(lighterHosts.mainnet.length), parsed = new URL(url);
```
Swap to `LIGHTER_MAINNET.restBase` (identical string). Nothing else changes.

---

### `src/execution-coordinator.ts` (modify: `recordSignedTransaction` hook)

**Analog:** itself. Extend `SendRequest` (`:42-46`) with a hook. Implement it like the existing durable writes inside `submit` (`:396-398,407-411`):
```typescript
this.db.query('INSERT INTO oms_nonces VALUES (?,?,?)').run(key, nonce, order.clientId);
...
this.atomic(() => {
  this.assertLease(o);
  if (response.accepted !== true || !response.transactionId?.trim()) throw new Error('Ambiguous adapter response');
  o.state = 'acknowledged'; o.transactionId = response.transactionId; o.updatedAt = this.now(); this.save(o);
});
```
The hook should run under `this.atomic`, call `this.assertLease(o)`, validate the hash string, and persist it on the order payload (for example a `signedTxHash` field on `DurableOrder`, which is stored as JSON in `oms_orders.payload`). It must not touch `oms_nonces`/`oms_highwater`; allocation stays only at `:394-397`.

---

### `tests/fixtures/paper-ledger-canonical.ts`

**Analogs:** `src/paper-parity.ts:91-99` (serializer) and `src/paper-parity-fixture.ts:117-121` (table listing via `sqlite_master`).
```typescript
export function canonicalJson(value: unknown): string { ... sorted keys, skips undefined, throws on non-finite ... }
export const parityDigest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
```
```typescript
const tables = (store.db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map(r => r.name).filter(n => n !== 'sqlite_sequence');
```
Table set and ordering rules: RESEARCH Q3 "Ledger bytes" (rows by `rowid`, `fills WHERE account='paper-mainnet'`, whole `audit`, `state` keys starting `paper` plus `allocationPct`, exclude `ingestionHash` with a named reason). Schema string `'algory-paper-ledger-canonical-v1'`.

---

### `tests/fixtures/paper-golden-driver.ts`

**Analog:** `src/paper-parity-fixture.ts:136-242` (copy its structure, swap sleeps for clock steps).

Setup to copy (`:160-174`):
```typescript
const dir = mkdtempSync(join(realpathSync(tmpdir()), 'algory-paper-parity-'));
const path = assertFixtureDbPath(join(dir, 'fixture.sqlite'), dir);
writeFileSync(path, '', { flag: 'wx' });
store = new Store(path);
new Operations(store, {} as any); new ExecutionRisk(store);
let paper = new Paper(store, request);
store.set('allocationPct', BTC_FIXTURE_SESSION.allocationPct);
store.set('paperSession', { ...store.get('paperSession'), capital: BTC_FIXTURE_SESSION.capital, feeBps, latencyMs: BTC_FIXTURE_SESSION.latencyMs });
paper.configure({ enabled: true });
```
Replace `:168-169` (hour wait) and `:195` (`await Bun.sleep(1050)`) with `setSystemTime(now += 1050)` from RESEARCH "Deterministic Paper replay harness". Keep the duplicate retry (`:204-207`), `settleFunding(hour + 2h + 1000)` (`:213-214`) and the restart `reopen` arm (`:176-192,215-224`). The `assertFixtureDbPath` prefix check requires the temp dir name to start with `algory-paper-parity-`. Cleanup pattern (`:236-238`): close the DB and `rmSync` in `finally`, throw if removal fails. The injected `request` (`:143-158`) is not exported; either export it from `src/paper-parity-fixture.ts` (unpinned) before recording the golden, or copy it into the driver. Exporting it is a `src/` edit, so do it in the same Wave 0 commit as the golden and keep it behavior-free.

Isolation note at the top of the file, per CLAUDE.md comment convention.

---

### `tests/paper-venue-golden.test.ts`

**Analog:** `tests/paper-parity-fixture.test.ts:1-25`
```typescript
import { test, expect } from 'bun:test';
...
const SLOW = 60000;
async function runWithNetworkRefused() {
  const original = globalThis.fetch;
  let outbound = 0;
  const refuse = () => { outbound++; throw new Error('Unexpected network request from Paper fixture'); };
  const blocked = Object.assign(async () => refuse(), { preconnect: refuse });
  globalThis.fetch = blocked;
  try { ... expect(outbound).toBe(0); return result; } finally { globalThis.fetch = original; }
}
```
Use the same global-fetch counter around both arms (legacy `new Paper(store, request)` and `new Paper(store, lighterPaperVenue({ request }))`). Assert `sha256` equals `tests/fixtures/paper-venue-golden.json` and that two fresh runs are byte-identical. Pass the `SLOW` timeout as the third `test` argument.

---

### `tests/venue-observer-pins.test.ts` + `tests/fixtures/observer-pins.json`

**Analog:** `tests/lighter-acceptance-inspection.test.ts:101-106`
```typescript
test('source fingerprints cover the observer and runtime dependencies reproducibly', async () => {
  const root = new URL('../', import.meta.url);
  const sources = await hashAcceptanceSources(fileURLToPath(root));
  expect(sources.map(s => s.file)).toEqual([...acceptanceSourceFiles]);
  expect(sources.every(s => s.bytes > 0 && /^[a-f0-9]{64}$/.test(s.sha256))).toBe(true);
```
New test: `expect(await hashAcceptanceSources(root)).toEqual(await Bun.file(new URL('./fixtures/observer-pins.json', import.meta.url)).json())`. JSON shape is `EvidenceHash[]` = `{ file, bytes, sha256 }` (`scripts/lighter-acceptance-evidence.ts:12`). Generate it at base `2e32a82` from `hashAcceptanceSources`, not by hand.

---

### `tests/venue-server-closure.test.ts`

**Analogs:** `src/research-trials.ts:153-176` (regex closure, handles Worker `new URL(...)` entries) and `research/test_null_calibration_sources.py:19-41` (TS `preProcessFile` walk).

```typescript
export function sourceClosure(root: string, entries: string[]): TrialSource[] { ... returns { file, sha256 }[] sorted ... }
```
```javascript
const ts = require('typescript');
for (const { fileName: spec } of ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true).importedFiles) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
  const base = path.resolve(path.dirname(file), spec);
  const options = [base, base + '.ts', path.join(base, 'index.ts')];
  const target = options.find(p => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
  if (!target) throw new Error(`Unresolved import ${spec} in ${name}`);
```
In the Bun test use `import ts from 'typescript'` (devDependency 5.9.3) directly instead of spawning node. Add `.tsx` to the candidate list, since `src/server.ts` reaches no TSX today but the walker should not silently skip it. `sourceClosure` throws on paths outside the project (`:163`), which covers `../research/workbench/src/workspace` (inside root) correctly. Negative control: a temp entry importing `src/venue-lighter-execution.ts` must be detected.

---

### `tests/venue-nonce-ownership.test.ts`

**Analog:** `research/test_null_calibration_sources.py:19-41` (only existing TS compiler API consumer). No existing AST-visitor test; follow RESEARCH Q5 rules (a)-(d) and the allowlist `{ 'scripts/lighter-feed-drills.ts': 'synthetic order_book begin_nonce' }`. Expected current hits: `src/execution-coordinator.ts` (8 literals), `src/lighter-testnet-adapter.ts` (1 `/api/v1/nextNonce` read, `:134`). Include the self-test with synthetic `nonce++` source.

---

### `tests/venue-identity.test.ts`

**Analog:** `tests/lighter-testnet-adapter.test.ts:20-26` (loop over bad inputs, each must throw):
```typescript
for (const bad of [{ sessionOptIn: false }, { environment: 'mainnet' }, { chainId: 304 }, { url: LIGHTER_TESTNET_ORIGIN }, { baseURL: 'https://mainnet.zklighter.elliot.ai' }, ...]) {
  expect(() => new LighterTestnetAdapter({ ...f.options, ...bad } as any)).toThrow();
}
```
Bad pairs: RESEARCH Q8.1 (mainnet base with 300, testnet base with 304, `testnet.zklighter.elliot.ai` with 300, `api.rh-testnet.lighter.xyz` with 300, trailing slash, path suffix, `http:`). Also assert `Object.isFrozen(identity)`.

---

### `tests/venue-precision.test.ts`

**Analog:** `tests/lighter-testnet-adapter.test.ts:44+` ("rejects invalid precision, float inputs, nonpositive values, and unsafe integers before signing or fetching"). Table-driven vectors: buy/sell, exact boundary, below min base, below min quote, never enlarged, inactive/frozen/stale/missing metadata. Add a Fleet boundary vector where float `Math.floor(x * 10 ** d)` lands one atom low.

---

### `tests/fixtures/venue-conformance.ts` + `tests/venue-lighter-conformance.test.ts`

**Analogs:** `tests/paper-stream.test.ts:18-40` (scripted socket + stream + Paper fixture factory) and `src/btc-mark-parity.ts:57-79` (replay frames through a stubbed socket and compare with a directly built `LighterBook`).

Socket stub and stream construction (`tests/paper-stream.test.ts:20-34`):
```typescript
class Socket {
  readyState = 1; sent: any[] = [];
  onopen: StreamSocket['onopen'] = null; onmessage: StreamSocket['onmessage'] = null; onerror: StreamSocket['onerror'] = null; onclose: StreamSocket['onclose'] = null;
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; }
  open() { this.onopen?.call(this as any, {} as Event); }
  emit(frame: unknown) { this.onmessage?.call(this as any, { data: JSON.stringify(frame) } as MessageEvent); }
}
const stream = new LighterStream(store, { marketStats: true, clock: () => ({ ...clock }), tickMs: 60000, retryMs: 1, random: () => 0,
  onUpdate: () => paper.onFeedUpdate(), connect: () => { const socket = new Socket(); sockets.push(socket); return socket; } });
```
Book frame helper (`:37`) and stats frame (`:19`) are the committed scripted frames that replace the raw capture (CONTEXT "Replay inputs"). Export `venueConformance(label, make, fixtures)` that registers `describe/test` blocks; it is the first suite-factory helper in `tests/fixtures/`, so keep it a plain function with no top-level side effects. Market fixture for mainnet: `BTC_FIXTURE_MARKET` from `src/paper-parity-fixture.ts`.

---

### `tests/venue-lighter-execution.test.ts`

**Analogs:** `tests/lighter-testnet-adapter.test.ts:4-17` and `tests/testnet-execution-bridge.test.ts:15-30`.

Fake signer and request capture (`tests/lighter-testnet-adapter.test.ts:7-16`):
```typescript
function fixture(reply: unknown = { code: 200, tx_hash: '0xfakehash' }) {
  const calls: { fn: string; args: unknown[] }[] = [], http: { url: string; init?: RequestInit }[] = [];
  const signer: LighterTestnetWasm = {
    CreateClient(...args) { calls.push({ fn: 'client', args }); return {}; },
    SignCreateOrder(...args) { calls.push({ fn: 'order', args }); return { txType: 14, txInfo: '{"signed":"fake"}' }; },
    SignCancelOrder(...args) { calls.push({ fn: 'cancel', args }); return { txType: 15, txInfo: '{"cancel":"fake"}' }; },
  };
  const options: TestnetAdapterOptions = { sessionOptIn: true, environment: 'testnet', chainId: 300, privateKey: fakeKey, keyIndex: 4, accountIndex: 77,
    signer, request: (async (url, init) => { http.push({ url: String(url), init }); return new Response(JSON.stringify(reply)); }) as unknown as typeof fetch };
```
Add `txHash` to the fake `SignCreateOrder` result. Send request shape (`tests/testnet-execution-bridge.test.ts:27-28`):
```typescript
await bridge.send({ order: { binding, symbol: 'BTC', quantity: 1234, worstPrice: 5000123, side: 'buy', reduceOnly: false } as any,
  nonce: 9, fence: 1, leaseOwner: 'fixture', assertCurrentLease: () => { checks++; } });
```
Assert: signer received exactly `nonce` at positional index 16 of `SignCreateOrder` args (`tests/lighter-testnet-adapter.test.ts:30`); after `unknown`, the next HTTP call is `/api/v1/tx?by=hash&value=<txHash>` and no `/api/v1/sendTx` precedes it; `recordSignedTransaction` is called before the first `sendTx`. Use the fake key constant pattern `'FAKE_TEST_KEY_NEVER_REAL'` and assert it never appears in captured HTTP.

---

### `tests/fleet.test.ts` (extend)

**Analog:** itself. Fixture metadata (`:11`) and construction (`:49`):
```typescript
const marketMeta = { symbol: 'BTC', market_id: 0, supported_price_decimals: 2, supported_size_decimals: 4, min_base_amount: 0.001, min_quote_amount: 10 };
const fleet = new FleetManager(store, paper, feed, journal, registry, guard, {}, { mono: () => mono, wall: () => wall });
```
Numeric minimums and `market_id: 0` here mean the precision module must accept numbers and must not apply the mainnet `market_id === 1` scope inside Fleet sizing. Add the identical-quantities test over existing inputs plus the one-atom boundary vector.

## Shared Patterns

### Fail-closed boundary errors
**Source:** `src/lighter-testnet-adapter.ts:36-40,77-84`; `src/execution-coordinator.ts:72-74`
**Apply to:** `venue-identity.ts`, `venue-precision.ts`, `venue-lighter.ts`, `venue-lighter-execution.ts`
```typescript
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
function requireInteger(v: unknown, max?: number): asserts v is number { if (!integer(v, max)) throw new Error('Invalid nonnegative safe integer'); }
```
Throw `Error` with a specific message at construction or at the boundary. Guards used in decision paths (Fleet sizing) return `{ ok: false, reason }` instead.

### Injected fetch with `preconnect`
**Source:** `src/btc-mark-parity.ts:65`; `src/paper-parity-fixture.ts:143,158`
**Apply to:** guarded fetch in `venue-identity.ts`, all test fakes
```typescript
const refuseNetwork: typeof fetch = Object.assign(async () => { throw new Error('Mark parity is offline'); }, { preconnect() {} });
```

### Global network refusal in tests
**Source:** `tests/paper-parity-fixture.test.ts:12-25`
**Apply to:** `paper-venue-golden.test.ts`, `venue-lighter-conformance.test.ts` (transport guard), `venue-lighter-execution.test.ts`

### Temp SQLite fixture guard
**Source:** `src/paper-parity-fixture.ts:107-121` (`assertFixtureDbPath`, `assertFreshStore`)
**Apply to:** golden driver; any test that opens an `ExecutionCoordinator` DB (use `mkdtempSync(join(realpathSync(tmpdir()), ...))` as in `tests/testnet-execution-bridge.test.ts:4-6`)

### Hashing
**Source:** `scripts/lighter-acceptance-evidence.ts:13` (`sha256` via `Bun.CryptoHasher`), `src/paper-parity.ts:99` (`parityDigest`)
**Apply to:** observer-pins test, golden fixture, recorded testnet body pin. Do not write a new hasher or serializer.

### Freeze identity and metadata copies
**Source:** `src/testnet-execution-bridge.ts:18,22`; `src/lighter-testnet-adapter.ts:6,155`
```typescript
binding = Object.freeze({ ...binding });
return Object.freeze({ market_id: row.market_id, size_decimals: row.size_decimals, price_decimals: row.price_decimals });
```
**Apply to:** `LIGHTER_MAINNET`/`LIGHTER_TESTNET`, `venue.identity`, parsed instruments.

### Style
Dense TS: 2-space indent, single quotes, semicolons, packed one-line object literals, lines up to about 200 chars, `node:` prefix for built-ins, relative imports with no extension, no `console` in `src/`, TSDoc on exported types explaining policy (CLAUDE.md).

## No Analog Found

| File | Role | Data Flow | Reason |
|---|---|---|---|
| `tests/fixtures/paper-venue-golden.json` | fixture data | n/a | No committed JSON fixtures exist in `tests/fixtures/` (all are `.ts`). Use the shape `{ schema, sha256, rowCounts, recordedAtCommit }` from RESEARCH Q3 step 4. JSON fixtures are parsed, not byte-hashed, so no `.gitattributes` entry is required; add `text eol=lf` anyway if any test hashes the file bytes. |

Partial-analog notes for the planner:
- `tests/venue-nonce-ownership.test.ts`: no AST-visitor test exists in TS. The only compiler-API use is the node script inside `research/test_null_calibration_sources.py:19-41`. Use RESEARCH Q5 for the rule set.
- `tests/fixtures/venue-conformance.ts`: first `describe`-registering suite factory in the repo.
- Transaction lookup (`/api/v1/tx`) has no existing caller; reuse the adapter's `#json` bounded reader.

## Metadata

**Analog search scope:** `src/` (non-web), `tests/`, `tests/fixtures/`, `scripts/lighter-acceptance-evidence.ts`, `research/test_null_calibration_sources.py`, `e2e/market-preload.ts`
**Files scanned:** 22
**Pattern extraction date:** 2026-12-14
