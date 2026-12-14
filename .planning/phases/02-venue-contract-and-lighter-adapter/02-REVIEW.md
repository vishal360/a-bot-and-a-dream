---
phase: 02-venue-contract-and-lighter-adapter
reviewed: 2026-12-14T16:28:26Z
depth: standard
iteration: 3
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
  critical: 0
  warning: 0
  info: 8
  total: 8
status: issues_found
---

# Phase 2: Code Review Report (iteration 3)

**Reviewed:** 2026-12-14T16:28:26Z
**Depth:** standard (fix commits `ca0ceb4..80252bd` checked against iteration 2, plus the current state of all 11 files)
**Files Reviewed:** 11
**Status:** issues_found (Info only; no Critical or Warning findings remain)

## Summary

Since iteration 2 only `src/venue-lighter-execution.ts`, `src/venue.ts` (doc comment) and `tests/venue-lighter-execution.test.ts` changed.

Status of the iteration-2 findings:

- **CR-01 (a send that overlaps `reconcileUnknowns()` claims a nonce, then throws): resolved.** `validate()` returns `CLIENT_BUSY` while `busy` is set (`venue-lighter-execution.ts:147`). The coordinator `preflight` goes through `validate()` in `prepare()` (`execution-coordinator.ts:360`) and in `submit()` (line 411). In `submit()` the pre-flight runs before the lease write (413) and the `oms_nonces` / `oms_highwater` writes (421-422). From the pre-flight to `busy = true` in `submitIoc()` (line 157), execution stays synchronous. The path runs through the atomic commit, `assertCurrentLease()` (439), `adapter.send()` and `orderCheck()`, with no `await` before `client.submitIoc()` sets `busy`. So no reconcile or second send can start between the busy check and the claim. I traced the send-time re-checks for a refusal that the pre-flight could miss:
  - `seed()` in `submitIoc()` does not see the just-claimed order. `unresolvedSignedTransactions()` (`execution-coordinator.ts:192-199`) skips a `submitting` order whose lease is live, so the `found` / own-gate early returns (lines 162-164) do not fire.
  - `check()` gets the same instant. `dispatchAt` is `order.dispatchAttemptAt`, the same `now` that the pre-flight received.
  - The instrument reader is read in the same turn.

  The coordinator-level test at `tests/venue-lighter-execution.test.ts:380` covers both `prepare()` and `submit()` while a reconcile is in flight.
- **WR-01 (gate reasons claimed "not found" without a not-found lookup): resolved.** `entryReason()` (lines 110-115) returns `GATE_NOT_FOUND` only when the cached lookup state is `not-found`, which cannot occur while `LIGHTER_TX_NOT_FOUND_CODES` is empty. Otherwise it returns `GATE_NOT_LOOKED_UP` or `GATE_UNREADABLE`. `blockedReason()` reports the least-established entry first. The own-order return (line 164) uses the same function.

The other properties I checked:

- **Lookup before retry.** `GATE_OWN` (line 127) and the own-gate return (line 164) never resend an unresolved order. `GATE_LOOKUP_PENDING` (line 130) refuses every order until this client instance has looked up each hashed entry. `reconcileUnknowns()` runs outside any lease and records a lookup that threw as `unreadable`.
- **Host guards.** `guardVenueFetch` and `guardLighterHosts` (`venue-identity.ts:44-68`) are unchanged since iteration 2 and still force `redirect: 'error'`. The adapter `#read` pins `LIGHTER_TESTNET_ORIGIN` and also sets `redirect: 'error'` (`lighter-testnet-adapter.ts:115`).
- **Server isolation.** `src/server.ts` imports `venue-lighter` and `venue-identity` only. The only importers of `venue-lighter-execution`, `execution-coordinator`, `lighter-testnet-adapter` and `testnet-execution-bridge` are `execution-account-halt.ts` (type-only), `testnet-execution-bridge.ts` and `venue-lighter-execution.ts`.
- **Nonce ownership.** The client forwards `request.nonce` as both `nonce` and `clientOrderIndex` (line 171) and never derives one. The signing adapter refuses a send whose nonce differs from the durable order nonce (line 271).

I could not run `bun test` here because `bun` is not on PATH in this shell. The fix report records 1592 pass, 0 fail.

## Narrative Findings (AI reviewer)

No Critical or Warning findings. IN-01..IN-07 from iteration 2 are still present and are listed again with current line numbers. IN-08 is new. It describes behavior that predates this phase.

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

**File:** `src/venue-lighter-execution.ts:212-214`
**Issue:** Each call to `attachLighterExecution` on the same base venue creates an independent client, with its own `busy` flag, gate caches and adapter `#busy`. Two clients on one API key would not see each other's `busy` state, so the CR-01 protection holds per client only. The coordinator lease still serializes sends.
**Fix:** Track attachment in a `WeakSet` keyed by the base venue.

### IN-04: The fetch guards validate a copy of the input but forward the original object (still present)

**File:** `src/venue-identity.ts:27-29,46-48,62-65`
**Issue:** `parse()` reads `input` once, and then the original `input` goes to `fetch`. An input that stringifies differently the second time passes the guard. All current callers pass strings.
**Fix:** Forward `url.href` (or `new Request(url.href, input)` for a `Request`).

### IN-05: Fleet reports `invalid-quantity` as a below-minimum refusal (still present)

**File:** `src/fleet.ts:301-303`
**Issue:** Every verdict that is not `minimum-notional` or `invalid-price` is journaled as `minimum-quantity` with "Quantity below venue minimum".
**Fix:** Map `invalid-quantity` to its own reason and detail.

### IN-06: The legacy `Paper` constructor default still builds an unguarded venue (still present)

**File:** `src/paper.ts:79-80`, `scripts/paper-feed-check.ts:9`
**Issue:** `venueOrRequest = fetch` gives `new Paper(store)` a venue whose `rest.get` uses raw `fetch` with `redirect: 'follow'`. `scripts/paper-feed-check.ts` runs against the live mainnet that way. The server passes a guarded fetch, but the WR-04 property does not hold for this entry point.
**Fix:** In `scripts/paper-feed-check.ts`, pass `guardVenueFetch(LIGHTER_MAINNET, fetch)`. Alternatively, have `lighterPaperVenue` wrap its request in `guardVenueFetch`, if the golden's fixture request tolerates the added `redirect` field.

### IN-07: The freshness instant is caller-supplied on direct client calls (still present)

**File:** `src/venue-lighter-execution.ts:144,155,166`, `src/venue.ts:122-126`
**Issue:** `validate(request, at)` and `submitIoc({ dispatchAt })` accept any safe integer as the freshness instant. Nothing enforces the doc rule that only the coordinator signing adapter sets `dispatchAt`. A direct caller that passes an old instant gets past the 120 s staleness refusal. Every in-repo caller is correct.
**Fix:** Clamp the instant to the client clock, for example by refusing when `|at - options.now()|` exceeds a small skew. Or keep `dispatchAt` off the public `VenueOrderRequest` type and pass it only through the coordinator signing adapter.

### IN-08: A signer failure after the nonce claim leaves a no-hash `unknown` that wedges the API key (predates this phase)

**File:** `src/lighter-testnet-adapter.ts:194-206`, `src/execution-coordinator.ts:416-417,446-450`
**Issue:** Signing can still fail after the nonce claim. Examples: `SignCreateOrder` returns an error, the signer returns a malformed hash, or `recordSignedTransaction` refuses. In each case `#submit` throws `Testnet transaction signing failed`. The coordinator then records the order as `unknown` with no `signedTxHash`. No transaction left the process, so the venue never consumes nonce N. Every later submit on the key, including reduce-only closes, is refused by `s.nextNonce <= high.nonce` until the operator reconciles by hand. This is fail-closed and was already the coordinator design before Phase 2. Signing cannot run in pre-flight, because the WASM call needs the claimed nonce. The `GATE_NO_HASH` text tells the operator to reconcile through coordinator evidence. Nothing in the client distinguishes "never left the process" from "outcome unknown", and that distinction is what makes manual recovery safe.
**Fix:** No change is needed for this phase. When Phase 17 reconciliation is built, record a durable `signing-failed-before-transport` marker on the order. The coordinator could then release the claim through an operator-signed path, without guessing.

---

_Reviewed: 2026-12-14T16:28:26Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
