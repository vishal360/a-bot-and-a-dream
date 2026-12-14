---
phase: 02-venue-contract-and-lighter-adapter
fixed_at: 2026-12-14T16:08:18Z
review_path: .planning/phases/02-venue-contract-and-lighter-adapter/02-REVIEW.md
iteration: 1
findings_in_scope: 7
fixed: 7
skipped: 0
status: all_fixed
---

# Phase 2: Code Review Fix Report

**Fixed at:** 2026-12-14T16:08:18Z
**Source review:** .planning/phases/02-venue-contract-and-lighter-adapter/02-REVIEW.md
**Iteration:** 1

**Summary:**
- Findings in scope: 7 (CR-01, WR-01 to WR-06; Info findings out of scope)
- Fixed: 7
- Skipped: 0

**Validation (worktree, after all fixes):**
- `bun run typecheck`: 0 errors.
- `bun test ./tests`: 1590 pass, 20 skip, 0 fail (1610 tests, 170 files).
- `tests/venue-nonce-ownership.test.ts`, `tests/venue-server-closure.test.ts`, `tests/venue-observer-pins.test.ts`, `tests/paper-venue-golden.test.ts`: 26 pass, 0 fail.
- No observer-pinned file, calibration-pinned file, golden fixture or Phase 1 frozen path was touched. Every changed file had already changed in Phase 2. `src/server.ts` still imports no execution module (closure test green). Nonce allocation stays in `ExecutionCoordinator`.

## Fixed Issues

### CR-01: Pre-sign refusals in the execution client run after the nonce is claimed and wedge the API key

**Files modified:** `src/execution-coordinator.ts`, `src/venue-lighter-execution.ts`, `src/venue.ts`, `tests/fixtures/lighter-execution.ts`, `tests/venue-lighter-execution.test.ts`
**Commit:** d150345
**Status:** fixed: requires human verification (state-handling logic)
**Applied fix:**
- `VenueSigningAdapter` gained an optional `preflight(intent, now)` hook. `ExecutionCoordinator.prepare()` calls it before saving the reservation. `submit()` calls it inside its transaction after all coordinator checks, before the lease insert and the `oms_nonces`/`oms_highwater` writes. A throw rolls the transaction back, so the order stays `prepared` with `nonce: null` and `cancelPrepared()` works.
- `VenueExecutionClient.validate(request, at?)` returns a verdict and does no I/O. It covers scope, stale metadata, signing decimals, min base and quote, precision and the unknown gate. `submitIoc` runs the same check, so direct callers still fail closed.
- Instruments are read through a live getter (`instruments: () => record`), and each read is checked again. A refresh therefore takes effect, and frozen metadata no longer goes stale permanently.
- Freshness is judged at the coordinator's dispatch instant. The signing adapter passes `order.dispatchAttemptAt` as `dispatchAt`, so the pre-flight and the send cannot disagree across the 120 s boundary.
- New regression tests:
  - Stale metadata at submit: the refusal leaves no unknown order, no nonce and no dispatch attempt, `cancelPrepared` succeeds, and a refreshed reduce-only close then submits with nonce 40.
  - Below-minimum and out-of-scope intents are refused at prepare and nothing is stored. A reduce-only close then submits.
  - `validate` verdicts are returned without I/O.

### WR-01: Unknown-outcome lookups run inside the dispatch lease, after nonce allocation

**Files modified:** `src/venue.ts`, `src/venue-lighter-execution.ts`, `tests/fixtures/venue-conformance.ts`, `tests/venue-lighter-execution.test.ts`
**Commit:** fba66ec
**Status:** fixed: requires human verification (gate logic)
**Applied fix:**
- New `reconcileUnknowns(): Promise<UnknownGateReport>`. The runner calls it before `ExecutionCoordinator.submit()`, outside any lease. It looks up every unresolved hash (found results are cached) and reports `found`, `not-found`, `unreadable` or `no-hash` per order.
- `submitIoc` now does no network I/O before the send.
- To keep the CONTEXT rule that a lookup happens before any retry, `validate` refuses every order with `GATE_LOOKUP_PENDING` until each unresolved hash has been looked up once by this client instance. A restart creates a new instance, so lookups are needed again. This refusal happens in pre-flight, so it never claims a nonce.
- `reconcileUnknowns` shares the client's concurrency guard.
- Updated tests:
  - Gate, restart and conformance tests now look up through `reconcileUnknowns`.
  - New coordinator test: after an unknown, a reduce-only close is refused at prepare with nothing stored, and after `reconcileUnknowns` it submits with nonce 41.
  - New test: `submitIoc` with a pending lookup refuses before signing and before the lease check.

### WR-02: The in-memory gate diverges from durable coordinator state

**Files modified:** `src/venue-lighter-execution.ts`, `tests/fixtures/lighter-execution.ts`, `tests/fixtures/venue-conformance.ts`, `tests/venue-lighter-execution.test.ts`
**Commit:** 498b63b
**Status:** fixed: requires human verification (gate logic)
**Applied fix:**
- `seed()` now rebuilds the gate from `options.unresolved()` on every call, and the `found` cache is pruned with it. The client no longer adds its own unknowns, because the coordinator records them durably.
- Openings stay blocked while the coordinator reports any unresolved order, found or not, which matches the coordinator.
- The test harness and the conformance suite now keep a simulated durable list, filled the way the coordinator fills it.
- New tests:
  - A found lookup does not unblock openings until the durable order is reconciled.
  - An order the coordinator stops reporting leaves the gate even though its hash was never found.

### WR-03: Every HTTP 400 is classified as `not-found`

**Files modified:** `src/lighter-testnet-adapter.ts`, `tests/lighter-testnet-adapter.test.ts`, `tests/venue-lighter-execution.test.ts`, `tests/fixtures/lighter-execution.ts`
**Commit:** 60ae723
**Status:** fixed: requires human verification (classification logic)
**Applied fix:**
- Added `LIGHTER_TX_NOT_FOUND_CODES`, an empty `ReadonlySet<number>`. `not-found` is returned only for a 400 whose integer code is in that set, so every 400 is `unreadable` for now.
- The set should be filled from a recorded testnet not-found response in the operator-run phase 17.
- The adapter test now asserts that 400 with codes 21500, 400, 429 and 1 is `unreadable`.

### WR-04: Paper's REST reads in the server bypass the venue fetch guard and follow redirects

**Files modified:** `src/server.ts`, `tests/venue-server-wiring.test.ts`
**Commit:** d3ebe2f
**Applied fix:**
- The server now builds the mainnet venue with `request: guardVenueFetch(LIGHTER_MAINNET, fetch)`.
- New wiring test:
  - It pins that text in `src/server.ts`.
  - It shows that the guarded venue request sends `redirect: 'error'` and so fails on a 302.
  - It shows that another origin is refused before I/O.
- `tests/paper-venue-golden.test.ts` stays green, because the golden uses its own offline fixture request.

### WR-05: `guardLighterHosts` host-family check has gaps, and non-Lighter requests can redirect into Lighter

**Files modified:** `src/venue-identity.ts`, `tests/venue-identity.test.ts`
**Commit:** a4f35f4
**Applied fix:**
- The Lighter host family is now matched on the registrable domain: `lighter.xyz`, `*.lighter.xyz`, `elliot.ai` and `*.elliot.ai`. The apex domains and other `elliot.ai` hosts are therefore refused unless they equal the identity's restBase.
- I took the review's simpler alternative: every guarded request, pass-through origins included, now gets `redirect: 'error'`. A redirect from Alpaca or Binance can no longer land on a refused Lighter host.
- Trade-off: `src/operations.ts` (calibration-pinned, not edited) makes only plain GET API reads to Alpaca and Binance, so it does not rely on redirects. If a provider ever redirects, Operations now reports "Provider request failed" instead of following, which is fail closed.
- Tests now expect `redirect: 'error'` on pass-through calls and refuse `zklighter.elliot.ai`, `elliot.ai`, `other.elliot.ai` and `ELLIOT.AI.`.

### WR-06: Execution scope is not limited to the Phase 2 BTC market, and instruments are not tied to the venue's parser

**Files modified:** `src/venue-lighter-execution.ts`, `tests/venue-lighter-execution.test.ts`
**Commit:** ca0ceb4
**Applied fix:**
- Every instrument read, at attach time and on each later read, refuses any symbol other than `BTC` on market 4096.
- Each read also checks the precision fields again: decimals are integers 0..8, `minBaseAtoms` is a positive bigint, `minQuote` has a non-negative bigint `digits` and a `scale` of 0..18, `signingMatchesSupported` is a boolean, and `fetchedAt` is a safe integer.
- A malformed live read is refused in pre-flight, so the order stays `prepared` with no nonce. A coordinator-level test covers this.
- The existing binding error messages are unchanged.

## Notes for the developer

- **Runner contract change.** A testnet runner must now call `client.reconcileUnknowns()` before `ExecutionCoordinator.submit()` whenever the coordinator reports unresolved orders. Until it does, pre-flight refuses with `GATE_LOOKUP_PENDING` and nothing is claimed. The server has no runner, so nothing in the repo calls it yet.
- **Interface change.** `LighterExecutionOptions.instruments` and `executionBinding.instruments` are now getters. `VenueExecutionClient` gained `validate` and `reconcileUnknowns`.
- **Residual send-time throws.** A few send-time throws can still follow a nonce claim: the nonce above uint48, a binding mismatch between the adapter and the order, and an instruments getter that returns different data between pre-flight and send in the same synchronous turn. They match the testnet bridge's existing behavior or need a misconfigured caller.
- **Info findings.** IN-01 to IN-05 were out of scope (`critical_warning`) and were not changed.

---

_Fixed: 2026-12-14T16:08:18Z_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
