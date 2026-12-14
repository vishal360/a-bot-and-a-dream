---
phase: 02-venue-contract-and-lighter-adapter
fixed_at: 2026-12-14T16:45:00Z
review_path: .planning/phases/02-venue-contract-and-lighter-adapter/02-REVIEW.md
iteration: 2
findings_in_scope: 2
fixed: 2
skipped: 0
status: all_fixed
---

# Phase 2: Code Review Fix Report (iteration 2)

**Fixed at:** 2026-12-14T16:45:00Z
**Source review:** .planning/phases/02-venue-contract-and-lighter-adapter/02-REVIEW.md (iteration 2)
**Iteration:** 2
**Previous iteration:** .planning/phases/02-venue-contract-and-lighter-adapter/02-REVIEW-FIX.iter1.md fixed CR-01 and WR-01..WR-06 of the iteration-1 review in commits d150345, fba66ec, 498b63b, 60ae723, d3ebe2f, a4f35f4 and ca0ceb4.

**Summary:**
- Findings in scope: 2 (fix scope critical_warning; IN-01..IN-07 not attempted)
- Fixed: 2
- Skipped: 0

## Fixed Issues

### CR-01: A send that overlaps `reconcileUnknowns()` passes pre-flight, then throws after the nonce claim and wedges the API key

**Files modified:** `src/venue-lighter-execution.ts`, `src/venue.ts`, `tests/venue-lighter-execution.test.ts`
**Commit:** a650493
**Applied fix:** `validate()` now returns `{ ok: false, reason: CLIENT_BUSY }` ("Execution client busy; reconcile or submit in progress") while the client's `busy` flag is set. The busy check sits in `validate()` and not in `check()`, because `submitIoc()` calls `check()` after it sets `busy` itself. The coordinator `preflight` (in both `prepare()` and `submit()`) goes through `validate()`, so an overlapping reconcile or send now refuses before the lease, `oms_nonces` and `oms_highwater` writes. The pre-flight and the `submitIoc()` busy check run in the same synchronous turn, so the two cannot disagree. The `VenueExecutionClient.validate` doc in `src/venue.ts` records the new refusal.

New coordinator-level test: "a real coordinator: a reduce-only close that overlaps reconcileUnknowns claims nothing, then submits after it". Unknown order A holds nonce 40 and has been looked up once (unreadable). A reduce-only close R is prepared. While a second `reconcileUnknowns()` awaits its lookup:
- `prepare()` of another close is refused with the busy reason and stores nothing.
- `submit('R')` is refused with the busy reason. R stays `prepared` with `nonce: null` and no `dispatchAttemptAt`. `unresolvedSignedTransactions()` still lists only A. `oms_nonces` (read from the SQLite file) holds only `(40, A)`. The signer was not called.
- After the reconcile resolves, `submit('R')` is acknowledged with nonce 41.

I confirmed that this test fails with the busy check removed. The client-level overlap test also asserts the busy verdict from `validate()`.

### WR-01: Gate reasons say "lookup did not find the transaction" when no lookup said so

**Files modified:** `src/venue-lighter-execution.ts`, `tests/venue-lighter-execution.test.ts`
**Commit:** 80252bd
**Applied fix:** A new `entryReason()` builds each reason from the cached lookup state: no hash gives `GATE_NO_HASH`; found gives `GATE_FOUND`; no cached lookup gives the new `GATE_NOT_LOOKED_UP` ("transaction not looked up yet by this client"); a cached `not-found` gives `GATE_NOT_FOUND`; anything else (`unreadable`, or a lookup that threw) gives the new `GATE_UNREADABLE` ("lookup unreadable, transaction presence unknown"). `blockedReason()` reports the least-established entry, in the order no-hash, not looked up, unreadable, not-found, found. The own-order return in `submitIoc()` uses the same function. `GATE_NOT_FOUND` keeps its text and is documented as reachable only from a `not-found` lookup, which cannot happen while `LIGHTER_TX_NOT_FOUND_CODES` is empty.

New test: "gate reasons follow the cached lookup state and never claim absence without a not-found lookup". It checks the opening verdict and the own-order outcome together at each stage: never looked up, a lookup that times out, an HTTP 400, and found. It also checks that a second order nobody has looked up outranks a found one, and then reads unreadable after its lookup. Existing assertions that expected `GATE_NOT_FOUND` now expect `GATE_NOT_LOOKED_UP` or `GATE_UNREADABLE`, matching the lookup state at that point.

This is gate-state logic. It is covered by the tests above but is worth a human read of `entryReason()` and `blockedReason()`.

## Validation

- `bun run typecheck`: passes.
- `bun test ./tests`: 1592 pass, 20 skip, 0 fail (1612 tests across 170 files).
- `tests/venue-nonce-ownership.test.ts`, `tests/venue-server-closure.test.ts`, `tests/venue-observer-pins.test.ts` and `tests/paper-venue-golden.test.ts`: 26 pass, 0 fail.
- No observer-pinned file, Phase 1 frozen path, calibration-pinned source or golden fixture was edited. `.planning/config.json` was not staged.

---

_Fixed: 2026-12-14T16:45:00Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 2_
