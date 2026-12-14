---
phase: 02-venue-contract-and-lighter-adapter
reviewed: 2026-12-14T16:16:09Z
depth: standard
iteration: 2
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
  warning: 1
  info: 7
  total: 9
status: issues_found
---

# Phase 2: Code Review Report (iteration 2)

**Reviewed:** 2026-12-14T16:16:09Z
**Depth:** standard (fix commits `96de07e..ca0ceb4` checked against iteration 1, plus the current state of all 11 files)
**Files Reviewed:** 11
**Status:** issues_found

## Summary

Status of the iteration-1 findings:

- **CR-01 (refusals after the nonce claim): mostly resolved.** `preflight` runs inside the `prepare()` and `submit()` transactions before the lease, `oms_nonces` and `oms_highwater` writes (`execution-coordinator.ts:360,411`). A throw rolls the transaction back and leaves the order `prepared` with `nonce: null`. Instruments are read live. Pre-flight and send judge freshness at the same instant: `dispatchAttemptAt` is set to the same `now` at line 423 and passed as `dispatchAt` (`venue-lighter-execution.ts:261`). No `await` runs between the pre-flight and the send-time `check()`, because `submit()`, `send()` and `submitIoc()` all run synchronously up to `adapter.submitIoc`. One send-time refusal is still reachable after the nonce claim: the concurrency guard that the WR-01 fix added. It is reported below as CR-01.
- **WR-01: resolved.** `submitIoc` does no network I/O before the send. `reconcileUnknowns()` looks hashes up outside any lease. `GATE_LOOKUP_PENDING` (line 119) refuses every order in pre-flight until each hashed unresolved order has been looked up once by this client instance. Unknown orders are still never resent, because `GATE_OWN` and the own-gate return at lines 147-150 cover them. So "lookup before any retry" holds.
- **WR-02: resolved.** `seed()` rebuilds the gate from `options.unresolved()` on every call and prunes `found` and `looked` by hash (lines 89-103). Openings stay blocked while `gate.size > 0`, whether or not the hash was found.
- **WR-03: resolved.** `LIGHTER_TX_NOT_FOUND_CODES` is empty, so every 400 is `unreadable`. A side effect is WR-01 below.
- **WR-04: resolved in the server.** `server.ts:52` passes `guardVenueFetch(LIGHTER_MAINNET, fetch)`. The golden path uses its own fixture request. A legacy `new Paper(store)` default remains (IN-06).
- **WR-05: resolved.** `isLighterHost` now covers `elliot.ai` and `*.elliot.ai`. Every guarded request gets `redirect: 'error'`. The legitimate paths still work. Operations calls only `mainnet.zklighter.elliot.ai` (allowed), `testnet.zklighter.elliot.ai` (refused by design, per CONTEXT), Alpaca and Binance (plain GET reads that do not depend on redirects). Paper and `LighterMarkets` use only the mainnet origin. The agent runtime and Telegram keep raw `fetch` and never touch Lighter.
- **WR-06: resolved.** `instrumentReader` refuses everything except BTC on market 4096 and re-checks the precision fields on every read.

Server isolation holds. `src/server.ts` imports only `venue-lighter` and `venue-identity`. `venue.ts` uses only `import type`. No module outside the execution files imports `venue-lighter-execution`, `execution-coordinator`, `lighter-testnet-adapter` or `testnet-execution-bridge`, apart from a type-only import in `execution-account-halt.ts`. Nonce ownership holds: the execution client forwards `request.nonce` as both `nonce` and `clientOrderIndex` and never derives one.

## Critical Issues

### CR-01: A send that overlaps `reconcileUnknowns()` passes pre-flight, then throws after the nonce claim and wedges the API key

**File:** `src/venue-lighter-execution.ts:133-136,142,166-168`, with `src/execution-coordinator.ts:411-424,446-450`
**Issue:** The WR-01 fix made `reconcileUnknowns()` share the client's `busy` flag with `submitIoc()`. `reconcileUnknowns()` holds `busy` across every awaited `lookupTransaction` (lines 168-184, up to the 10-30 s adapter timeout per hash). `validate()`, and so the coordinator `preflight`, does not check `busy`. The sequence is:

1. An unknown order U with a hash exists and was looked up once (for example `unreadable`), so `GATE_LOOKUP_PENDING` no longer applies.
2. The runner starts another `reconcileUnknowns()`, for example on each loop iteration as the runner contract in 02-REVIEW-FIX.md asks. It is now awaiting the lookup of U.
3. The runner submits a reduce-only close R. `prepare()` and the `submit()` pre-flight both pass. `submit()` then claims nonce N (`oms_nonces`, `oms_highwater`) and moves R to `submitting`.
4. `send()` calls `client.submitIoc()`, which throws `Concurrent execution client call forbidden` at line 142, before signing.
5. The coordinator records R as `unknown` with no `signedTxHash` (lines 446-450).

The result is the CR-01 wedge from iteration 1. The venue never sees nonce N, so `s.nextNonce <= high.nonce` (line 416) refuses every later submit on the API key, including reduce-only closes. R cannot be reconciled, because no venue evidence exists. The test at `tests/venue-lighter-execution.test.ts:209-210` pins the client-level throw. It does not cover the coordinator path, where the throw follows a nonce claim. The trigger is a likely moment: an unknown order is pending and the operator wants to close exposure.

**Fix:** Refuse in pre-flight while the client is busy. The pre-flight and the send-time check run in the same synchronous turn, so the two cannot disagree:
```ts
const check = (request: VenueOrderCheck, at: number): Checked => {
  try {
    if (busy) return { ok: false, reason: 'Execution client busy; reconcile or submit in progress' };
    // ...existing checks
```
A cleaner alternative is to drop the shared `busy` from `reconcileUnknowns()`. `LighterTestnetAdapter.lookupTransaction` does not use the adapter's `#busy`, and the lookups only write the `looked` and `found` caches, so a separate `reconciling` flag is enough. Add a coordinator-level test where `reconcileUnknowns()` is in flight during `prepare()` and `submit()` of a reduce-only close. The test should show that nothing is claimed, or that the close is sent.

## Warnings

### WR-01: Gate reasons say "lookup did not find the transaction" when no lookup said so

**File:** `src/venue-lighter-execution.ts:38,108,150`, with `src/lighter-testnet-adapter.ts:46,184`
**Issue:** After the WR-03 fix, `not-found` cannot occur, because `LIGHTER_TX_NOT_FOUND_CODES` is empty. `blockedReason()` still returns `GATE_NOT_FOUND` ("Unknown outcome unresolved; lookup did not find the transaction") for every hashed entry that is not in `found`. That covers entries whose lookups were `unreadable`, threw, or never ran. The own-order path at line 150 returns the same reason for an order nobody has looked up. These strings reach the operator through the `submitIoc` outcome and the coordinator error text. Phase 17 reconciliation will be done by hand, and "the lookup did not find it" reads as evidence that the transaction is absent. An operator could act on that, for example by releasing the nonce or resending, when no such evidence exists. CONTEXT requires non-found statuses to stay opaque.
**Fix:** Build the reason from the cached lookup state: use `GATE_NOT_FOUND` only when `looked.get(id)?.state === 'not-found'`. Otherwise use a reason such as `'Unknown outcome unresolved; lookup unreadable or not yet run'`. Do the same at line 150.

## Info

### IN-01: `roundOrder` throws, although the `VenueInstruments` contract says verdicts only (still present)

**File:** `src/venue-precision.ts:149-150`, `src/venue.ts:26`
**Issue:** `roundOrder` throws on an invalid side and on invalid decimals. The contract says "return verdicts and fail closed instead of throwing". The execution `check()` catches the throw, so only the contract text is wrong there. A Fleet caller with malformed precision would throw.
**Fix:** Return `{ ok: false, reason: 'invalid-quantity' | 'invalid-price', ... }`, or correct the comment.

### IN-02: The funding source string is duplicated, and `VenueFunding.source` is not used (still present)

**File:** `src/venue-lighter.ts:30`, `src/paper-funding.ts:19,89`
**Issue:** `'lighter-mainnet-fundings-1h'` is hard-coded in `PaperFunding`, and nothing in `src/` reads the venue's `source`.
**Fix:** Add a conformance test that the two strings are equal, or fix the doc comment.

### IN-03: The "Execution client already attached" check does not prevent a second client (still present)

**File:** `src/venue-lighter-execution.ts:198-200`
**Issue:** Each call to `attachLighterExecution` on the same base venue creates an independent client, with its own `busy` flag, gate caches and adapter `#busy`.
**Fix:** Track attachment in a `WeakSet` keyed by the base venue.

### IN-04: The fetch guards validate a copy of the input but forward the original object (still present)

**File:** `src/venue-identity.ts:27-29,46-48,62-65`
**Issue:** `parse()` reads `input` once, and then the original `input` goes to `fetch`. An input that stringifies differently the second time passes the guard. All current callers pass strings.
**Fix:** Forward `url.href` (or `new Request(url.href, input)` for a `Request`).

### IN-05: Fleet reports `invalid-quantity` as a below-minimum refusal (still present)

**File:** `src/fleet.ts:299-303`
**Issue:** Every verdict that is not `minimum-notional` or `invalid-price` is journaled as `minimum-quantity` with "Quantity below venue minimum".
**Fix:** Map `invalid-quantity` to its own reason and detail.

### IN-06: The legacy `Paper` constructor default still builds an unguarded venue

**File:** `src/paper.ts:79-80`, `scripts/paper-feed-check.ts:9`
**Issue:** `venueOrRequest = fetch` gives `new Paper(store)` a venue whose `rest.get` uses raw `fetch` with `redirect: 'follow'`. `scripts/paper-feed-check.ts` runs against the live mainnet that way. The server is fixed, but the WR-04 property does not hold for this entry point.
**Fix:** In `scripts/paper-feed-check.ts`, pass `guardVenueFetch(LIGHTER_MAINNET, fetch)`. Alternatively, have `lighterPaperVenue` wrap its request in `guardVenueFetch`, if the golden's fixture request tolerates the added `redirect` field.

### IN-07: The freshness instant is caller-supplied on direct client calls

**File:** `src/venue-lighter-execution.ts:133,141,152`, `src/venue.ts:122-126`
**Issue:** `validate(request, at)` and `submitIoc({ dispatchAt })` accept any safe integer as the freshness instant. The doc says only the coordinator signing adapter sets `dispatchAt`, but nothing enforces that. A direct caller that passes an old instant gets past the 120 s staleness refusal. Every in-repo caller is correct.
**Fix:** Clamp the instant to the client clock, for example by refusing when `|at - options.now()|` exceeds a small skew. Or keep `dispatchAt` off the public `VenueOrderRequest` type and pass it only through the coordinator signing adapter.

---

_Reviewed: 2026-12-14T16:16:09Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
