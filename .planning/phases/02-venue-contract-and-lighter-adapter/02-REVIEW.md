---
phase: 02-venue-contract-and-lighter-adapter
reviewed: 2026-12-14T00:00:00Z
depth: standard
files_reviewed: 11
files_reviewed_list:
  - src/venue.ts
  - src/venue-identity.ts
  - src/venue-precision.ts
  - src/venue-lighter.ts
  - src/venue-lighter-execution.ts
  - src/execution-coordinator.ts
  - src/lighter-testnet-adapter.ts
  - src/paper.ts
  - src/paper-parity-fixture.ts
  - src/fleet.ts
  - src/server.ts
findings:
  critical: 1
  warning: 6
  info: 5
  total: 12
status: issues_found
---

# Phase 2: Code Review Report

**Reviewed:** 2026-12-14
**Depth:** standard (Phase 2 diff `fe15c8e..HEAD`, plus called code in `src/testnet-execution-bridge.ts`, `src/paper-math.ts`, `src/paper-ledger.ts`, `src/lighter-stream.ts`, `src/operations.ts`)
**Files Reviewed:** 11
**Status:** issues_found

## Summary

The rounding math in `src/venue-precision.ts` is correct. I checked floor/ceil, budget and fraction sizing, the scale-aligned min-notional comparison, the `e-` parsing and the input bounds by hand and found no off-by-one or float leak. Venue identity construction, the trailing-dot and origin checks, the Paper golden path and the Fleet rounding change also behave as the CONTEXT decisions describe. Paper behavior is unchanged in the code paths I traced: fees, fill model and funding are the same objects by reference, and the REST URL string and init are passed through unchanged.

The main defect is in the new testnet execution path. `src/venue-lighter-execution.ts` makes many deterministic refusals (stale metadata, minimum quantity or notional, precision, scope). They all run inside `VenueSigningAdapter.send`, after `ExecutionCoordinator.submit()` has durably claimed the nonce. The coordinator records any throw from `send` as `unknown`. The instrument snapshot is frozen at attach time, so after 120 s every submit takes this path. One such refusal leaves an `unknown` order that has no hash and no venue evidence, so it can never be reconciled. It also leaves a nonce claim that blocks every later testnet submission for that API key, reduce-only closes included. The unknown-outcome gate around this path has three related problems. Its lookups run inside the lease window. It never syncs removals with durable state. It classifies every HTTP 400 as `not-found`.

The server is still isolated from execution modules: `src/venue.ts` is types-only, and `src/venue-lighter.ts` imports no execution code. Nonce allocation stays in `ExecutionCoordinator`. The identity guard does not cover Paper's REST reads in the server, and its host-family check has gaps.

## Critical Issues

### CR-01: Pre-sign refusals in the execution client run after the nonce is claimed and wedge the API key

**File:** `src/venue-lighter-execution.ts:83-91`, `src/venue-lighter-execution.ts:121`, with `src/execution-coordinator.ts:408-416,438-442`
**Issue:** `ExecutionCoordinator.submit()` inserts `oms_nonces` and `oms_highwater` and moves the order to `submitting` (lines 413-416). Only after that does it call `adapter.send`. Any throw from `send` turns the order into `unknown` (lines 438-442). Phase 2 adds these deterministic refusals inside `send`, before anything is signed:

- Line 84 `Market outside the execution scope`.
- Line 86 `Instrument metadata stale`. `options.instruments` is copied and frozen once at attach (line 121) and has no refresh path, so this check fails for every order once 120 s (`INSTRUMENT_MAX_AGE_MS`) have passed since the metadata fetch. The test at `tests/venue-lighter-execution.test.ts:173` pins the refusal but not what happens to the coordinator afterwards.
- Line 87, signing decimals mismatch.
- Line 90, `roundOrder` refusal. `minimum-quantity` and `minimum-notional` are reachable from any ordinary intent, because `prepare()` knows nothing about venue minimums.
- Line 91, precision violation.
- Line 81, gate-blocked opening (see WR-02).

The bridge this replaces (`src/testnet-execution-bridge.ts:28-37`) only refuses on binding or symbol. The resulting order has these properties:
1. It is `unknown` with `signedTxHash` null, so `unresolvedSignedTransactions()` seeds it as a `GATE_NO_HASH` entry that can never be looked up.
2. It cannot be reconciled. `reconcileOrder` (line 457) needs verified venue evidence with a `venueOrderId`, and no such evidence exists because nothing was sent.
3. It holds a testnet nonce claim that the venue never consumes, so `s.nextNonce <= high.nonce` (line 408) refuses every later submit on that API key. That includes reduce-only protective closes, which the gate otherwise exempts.

A routine refusal such as "order below $10 minimum" or "metadata older than 2 minutes" therefore permanently locks the account's ability to reduce exposure. This contradicts the fail-closed intent: refusing the order is correct, but taking away the ability to close is not.
**Fix:** Run every deterministic check before the coordinator claims a nonce, and keep metadata live. For example, have the execution client expose a pure `validate(order)` that the coordinator (or the caller of `prepare()`) runs before `submit()`, and read instruments through a getter instead of a frozen record:
```ts
export type LighterExecutionOptions = {
  adapter: TestnetAdapterOptions;
  /** Current parsed instruments; re-read on every validate/submit. */
  instruments: () => Readonly<Record<string, LighterInstrument>>;
  now: () => number;
  unresolved: () => readonly UnresolvedSignedTransaction[];
};
// client.validate(request) returns { ok: false, reason } for scope/stale/precision/minimum;
// callers refuse before ExecutionCoordinator.prepare()/submit(), so no nonce is ever claimed for a refusable order.
```
If a check must stay inside `send`, the adapter needs a distinct "refused before signing" result. The coordinator can then mark such an order `rejected` without venue evidence, since `cancelPrepared`-style proof is available because nothing was signed (no `signedTxHash`, and the throw happened before `beforeSend`). It also needs an operator-reviewed path to release the testnet nonce claim. Add a coordinator-level test where a min-notional refusal is followed by a reduce-only submit.

## Warnings

### WR-01: Unknown-outcome lookups run inside the dispatch lease, after nonce allocation

**File:** `src/venue-lighter-execution.ts:69-75`
**Issue:** The "lookup before any retry" step runs inside `submitIoc`, which runs inside `send`. At that point the coordinator has already claimed the nonce and started the lease TTL (`leaseTtlMs`). Each lookup can take up to the adapter timeout (10 s by default, 30 s at most) and runs one after another for every gate entry. Two slow or unreadable lookups can outlast the lease. The adapter's `assertCurrentLease()` at signing then throws `Testnet transaction signing failed`, and the coordinator turns the new order into an `unknown` with no hash. That is the same wedge as CR-01. A reduce-only close is also delayed by N sequential lookups before it can be signed.
**Fix:** Make the lookup an explicit reconciliation step that runs before `ExecutionCoordinator.submit()`, for example `client.reconcileUnknowns(): Promise<GateReport>`, called by the runner. Keep `submitIoc` as a synchronous gate check against the latest results, so it adds no network I/O inside the lease.

### WR-02: The in-memory gate diverges from durable coordinator state

**File:** `src/venue-lighter-execution.ts:45-60,74,81`
**Issue:** `seed()` only adds entries. An entry leaves `gate` only when a lookup returns `found`. Two consequences follow:
1. An order that the coordinator has since reconciled to `rejected` or `canceled` stays in `gate` until the process restarts if its hash never shows up (for example, a transaction rejected before indexing returns `not-found` forever). While it stays, line 81 throws for every opening. Under CR-01 each such throw creates a new `unknown` order.
2. When an order is `found`, it moves to `found` and leaves `gate`, so line 81 stops blocking openings even though the durable order is still `unknown`. The header comment (lines 5-6) says "openings stay blocked while any unknown is unresolved". The coordinator's own check at `execution-coordinator.ts:374,389` currently hides this gap, but the client's stated invariant is false.
**Fix:** On each submit, rebuild the gate from `options.unresolved()`. Drop entries that the durable reader no longer reports, and keep `found` only as a cache of lookup results:
```ts
const rows = options.unresolved();
const live = new Set(rows.map(r => r.clientId));
for (const id of [...gate.keys()]) if (!live.has(id)) gate.delete(id);
for (const id of [...found.keys()]) if (!live.has(id)) found.delete(id);
// openings blocked while live.size > 0 (found or not), matching the coordinator
```

### WR-03: Every HTTP 400 is classified as `not-found`

**File:** `src/lighter-testnet-adapter.ts:129` (in `lookupTransaction`)
**Issue:** `httpStatus === 400 && Number.isSafeInteger(body.code) && body.code !== 200` returns `{ state: 'not-found' }`. With that rule, invalid-parameter errors, rate limiting, temporary indexer errors, or any other 400 that Lighter answers with an integer code all count as proof of absence. CONTEXT says Lighter does not document these codes and that anything other than found or not found must stay opaque. No consumer treats `not-found` as permission to resend today, but `TransactionLookup` is the contract that Phase 17 reconciliation will build on. A not-found result shortly after `sendTx` also does not prove the transaction will never land.
**Fix:** Pin the exact not-found code (or code plus message) once the operator records a real testnet response. Until then, return `unreadable` for every 400:
```ts
if (httpStatus === 400 && body.code === LIGHTER_TX_NOT_FOUND_CODE /* pinned from recorded testnet evidence */) return { state: 'not-found', txHash };
```

### WR-04: Paper's REST reads in the server bypass the venue fetch guard and follow redirects

**File:** `src/server.ts:51`, `src/venue-lighter.ts:53-63`, `src/paper.ts:396`
**Issue:** The server builds the mainnet venue with `request: fetch`. `venue.rest.get` checks only the origin of the URL it builds. It forwards the caller's `init` unchanged, so the default `redirect: 'follow'` applies. A 3xx from the mainnet host (or from anything on its path) can move Paper's `orderBookDetails` and `orderBookOrders` reads to another origin, and Paper would then simulate fills against those books. In the same file, `LighterMarkets` gets `guardVenueFetch` (line 85) and `Operations` gets `guardLighterHosts` (line 48), so the venue that Paper uses is the only Lighter consumer without `redirect: 'error'`. The comment at `venue-lighter.ts:61` explains why `rest.get` forwards init unchanged: the golden. That reason does not apply to the server, because the golden runs through the offline fixture `request`.
**Fix:** Pass the guarded fetch in the server. The golden is unaffected.
```ts
const venue = createLighterMainnetVenue({ store, request: guardVenueFetch(LIGHTER_MAINNET, fetch), stream: { ... } });
```
Add a server-wiring assertion that the venue request refuses a redirect.

### WR-05: `guardLighterHosts` host-family check has gaps, and non-Lighter requests can redirect into Lighter

**File:** `src/venue-identity.ts:32-35,59`
**Issue:** `isLighterHost` matches `lighter.xyz`, `*.lighter.xyz` and `*.zklighter.elliot.ai`. It does not match the apex `zklighter.elliot.ai` or other `*.elliot.ai` hosts, which then pass through unguarded with the caller's init. Non-Lighter requests (Alpaca, Binance) also keep `redirect: 'follow'`. A redirect from any pass-through origin can therefore reach the refused `testnet.zklighter.elliot.ai` or any other Lighter host. The guard checks only the first URL, so the CONTEXT rule that the other testnet host is refused does not hold across redirects.
**Fix:** Match the family on the registrable domain, and refuse redirects into it:
```ts
const host = hostname.replace(/\.+$/, '');
return host === 'lighter.xyz' || host.endsWith('.lighter.xyz') || host === 'elliot.ai' || host.endsWith('.elliot.ai');
```
For pass-through origins, use `redirect: 'manual'` and refuse a `Location` that lands on a Lighter-family host. Alternatively, use `redirect: 'error'` everywhere if Operations does not rely on redirects.

### WR-06: Execution scope is not limited to the Phase 2 BTC market, and instruments are not tied to the venue's parser

**File:** `src/venue-lighter-execution.ts:120-125`
**Issue:** `attachLighterExecution` accepts any `LighterInstrument` record whose symbol passes `/^[A-Z0-9-]{1,32}$/` and `assertTestnetMarketBinding`. That check only enforces "BTC if and only if market 4096" and "never market 1". An `ETH` instrument on any other market ID is accepted. Phase 2 scope is BTC only, and `MARKET_SCOPE` in `venue-lighter.ts:24` enforces it for parsing but not for execution. The instruments are also plain objects, not proven to come from `venue.capability('instruments').parse`. A hand-built object with a missing `precision.minQuote` fails only later, inside `send`, which hits CR-01.
**Fix:** In `attachLighterExecution`, refuse every symbol except `BTC` with `marketId === 4096` for this phase. Re-validate each instrument's precision fields (decimals in 0..8, `minBaseAtoms > 0n`, a well-formed `minQuote`) at attach time.

## Info

### IN-01: `roundOrder` throws, although the `VenueInstruments` contract says verdicts only

**File:** `src/venue-precision.ts:149-150`, `src/venue.ts:26`
**Issue:** `src/venue.ts:26` documents `round` as "return verdicts and fail closed instead of throwing". `roundOrder` throws on an invalid side and on invalid decimals.
**Fix:** Return `{ ok: false, reason: 'invalid-quantity' | 'invalid-price', ... }` for these cases, or correct the contract comment.

### IN-02: The funding source string is duplicated, and `VenueFunding.source` is not used

**File:** `src/venue-lighter.ts:30`, `src/venue.ts:33-34`
**Issue:** The doc on `source` says it is "recorded with every funding event". `PaperFunding` hard-codes `'lighter-mainnet-fundings-1h'` itself (`src/paper-funding.ts:19,89`), and the venue value is never read in `src/`. If the two strings drift, nothing catches it.
**Fix:** Add a conformance test asserting `venue.capability('funding').source` equals the string `PaperFunding` writes, or fix the doc comment.

### IN-03: The "Execution client already attached" check does not prevent a second client

**File:** `src/venue-lighter-execution.ts:116-118`
**Issue:** `attachLighterExecution` returns a new object and leaves the base venue unchanged. Calling it twice on the same base testnet venue therefore creates two independent clients, each with its own `busy` flag, gate and adapter `#busy` flag. The check only refuses re-attaching an already-attached venue.
**Fix:** Track attachment in a `WeakSet` keyed by the base venue, or document that the check covers only re-attachment.

### IN-04: The fetch guards validate a copy of the input but forward the original object

**File:** `src/venue-identity.ts:27-29,43-45,57-61`
**Issue:** `parse()` stringifies `input` (or reads `Request.url`) once, and then the original `input` goes to `fetch`, which stringifies it again. An object whose `toString` or `url` getter returns a different value the second time passes the guard. All current callers pass plain strings, so this is hardening only.
**Fix:** For non-`Request` inputs, forward `url.href`. For a `Request`, forward `new Request(url.href, input)`.

### IN-05: Fleet reports `invalid-quantity` as a below-minimum refusal

**File:** `src/fleet.ts:299-303`
**Issue:** Every non-`minimum-notional`, non-`invalid-price` verdict falls through to `minimum-quantity` with "Quantity below venue minimum". An `invalid-quantity` verdict (an unparseable decimal) gets a misleading journal reason.
**Fix:** Map `invalid-quantity` to `reduction-quantity` or `notional-budget` with its own detail.

---

_Reviewed: 2026-12-14_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
