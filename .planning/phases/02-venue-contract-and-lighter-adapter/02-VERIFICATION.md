---
phase: 02-venue-contract-and-lighter-adapter
verified: 2026-12-14T17:20:00Z
status: human_needed
score: 11/11 must-haves verified (1 by recorded scope override)
overrides_applied: 1
overrides:
  - must_have: "All Lighter access goes through one Venue contract"
    reason: "Scoped to the terminal server process (Paper, Fleet, DataEngine, LighterMarkets, Operations), as plans 02-06 and 02-11 specified. Standalone research and acceptance scripts keep direct public reads; scripts/accept-lighter.ts is observer-pinned and cannot change. Routing the remaining scripts is carried to Phase 3 with VENUE-08 (classify BTC/market-1 modules)."
    accepted_by: "Claude, under the operator's 2026-12-14 instruction to decide in-phase choices without asking; the operator may overrule at the phase check-in"
    accepted_at: "2026-12-14T17:20:00Z"
human_verification:
  - test: "Start the terminal (bun start or the launcher), open the dashboard and watch the Desk and Operations pages for a few minutes against live Lighter mainnet public data"
    expected: "Mainnet markets list fills, the BTC book and Paper status update, Fleet sees market metadata, and the testnet markets panel shows disconnected (accepted consequence). No 'Venue request origin refused' errors for mainnet reads."
    why_human: "A server run opens the live WebSocket feed and the DataEngine archives captures, which this session does not start on its own. A single public REST read through guardVenueFetch(LIGHTER_MAINNET) returned HTTP 200 with 256 markets and BTC market 1 metadata (size 5, price 1, min quote 10), and the old testnet host was refused, but only a live dashboard run covers the stream and UI."
---

# Phase 2: Venue Contract and Lighter Adapter Verification Report

**Phase Goal:** All Lighter access goes through one `Venue` contract, `LighterVenue` is its first implementation, and BTC Paper behaves exactly as before.
**Verified:** 2026-12-14T16:58:16Z
**Status:** human_needed (scope item resolved by recorded override; live dashboard check pending)
**Re-verification:** No, initial verification

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
| --- | --- | --- | --- |
| 1 | SC1: A BTC Paper replay through the venue path produces ledger bytes identical to the current path | VERIFIED | `tests/paper-venue-golden.test.ts` passes for the legacy and explicit-venue arms (rest, restart, stream) against `tests/fixtures/paper-venue-golden.json`. Independent check: I extracted commit 8811329 (pre-venue `src/paper.ts`, which still imports `./lighter`, `./lighter-fee-schedule`, `./lighter-stream`) with `git archive` into a scratch directory and ran the same golden test there: 6 pass, 0 fail. The old code and the new venue path both reproduce the same pinned sha256 values. |
| 2 | Golden recorded before the first `src/paper.ts` edit and unchanged since | VERIFIED | `git merge-base --is-ancestor 8811329 4bf4613` succeeds; 4bf4613 is the first commit touching `src/paper.ts` after the phase base ae4f453; the golden fixture has a single commit (8811329); 8811329 touched no `src/` file. The in-repo history test also asserts the driver and canonicalizer are unchanged since the golden. |
| 3 | SC2a: The venue conformance suite passes against `LighterVenue` using recorded fixtures | VERIFIED | `tests/fixtures/venue-conformance.ts` (17 tests in the factory) runs for mainnet and testnet in `tests/venue-lighter-conformance.test.ts`; all pass. Recorded testnet body sha256 matches 8b090afd...1235. Mainnet uses the committed offline `BTC_FIXTURE_*` market, depth and funding fixtures (no recorded mainnet body exists in git; CONTEXT resolved decision). |
| 4 | SC2b: None of the 18 observer-pinned files differs from its pinned hash | VERIFIED | `tests/fixtures/observer-pins.json` holds 18 entries; `tests/venue-observer-pins.test.ts` passes. Independently, `git diff --stat ae4f453 2cb8062` over the 18 paths is empty and `sha256sum` of the working-tree files matches the manifest (the manifest hashes CRLF checkout bytes per `.gitattributes`). |
| 5 | SC3a: An `unknown` outcome triggers a transaction lookup before any retry | VERIFIED | `src/venue-lighter-execution.ts`: the same client ID is never resent (`GATE_OWN` / gate-reason returns with no network I/O); every submit is refused with `GATE_LOOKUP_PENDING` until `reconcileUnknowns()` has looked up each unresolved signed hash via `GET /api/v1/tx?by=hash&value=`; the gate is reseeded from `ExecutionCoordinator.unresolvedSignedTransactions()` on every call, so a restart also requires the lookup. Tests: "after an unknown, the order is never resent and reconcileUnknowns looks it up by signed hash" (HTTP sequence POST, GET, GET, GET), "a real coordinator: sendTx timeout leaves the order unknown with the signed hash; the next call is the lookup", and the restart tests. The lookup is enforced as a gate, not run automatically; a future runner must call `reconcileUnknowns()` (no runner exists yet; accepted). |
| 6 | SC3b: A test proves no code outside `ExecutionCoordinator` allocates nonces | VERIFIED | `tests/venue-nonce-ownership.test.ts` walks `src/` (minus `src/web`) and `scripts/` with the TypeScript compiler API (267 files), with self-tests A-F proving each rule catches planted violations and one allowlisted feed-drill finding that must still match. Passes. Nonce allocation is in `src/execution-coordinator.ts:414-422` only. |
| 7 | SC4a: Orders are rounded to each market's price and size precision and minimum quote amount from venue metadata | VERIFIED | `src/venue-precision.ts` uses BigInt atoms on exact decimal strings: size floors, buy limits floor, sell limits ceil, below-minimum base or quote refuses with a reason, never enlarges. Used by `src/fleet.ts:195-305` (precisionFromMarket, budgetQuantityAtoms, scaleQuantityAtoms, roundOrder; old float `floorTo` gone) and by the testnet execution client (`roundOrder` plus exact-precision check). Paper keeps its own unchanged refusals for off-precision or below-minimum orders, which the golden requires. |
| 8 | SC4b: A testnet (300) identity cannot be used with a mainnet (304) REST base, or the reverse | VERIFIED | `assertLighterIdentity` in `src/venue-identity.ts` accepts only `(https://mainnet.zklighter.elliot.ai, 304)` and `(https://api.testnet.lighter.xyz, 300)` by strict equality; `createLighterVenue` calls it at construction and refuses URL overrides; `attachLighterExecution` additionally requires the adapter's pinned testnet origin and chain. `tests/venue-identity.test.ts` passes. |
| 9 | Paper takes a `Venue`; `src/paper.ts` imports no `./lighter*` module | VERIFIED | `src/paper.ts` imports only `./venue` types and `./venue-lighter`; REST goes through `this.venue.rest.get(path, { signal: AbortSignal.timeout(4000) })` (line 396); fees, fill and funding come from `venue.capability(...)`. Testnet venues and stray streams are refused. |
| 10 | Server builds the mainnet venue, all server-process Lighter calls are guarded, and the server never reaches execution code | VERIFIED | `src/server.ts:48-86`: `new Operations(..., guardLighterHosts(LIGHTER_MAINNET, fetch))`, `createLighterMainnetVenue({ request: guardVenueFetch(LIGHTER_MAINNET, fetch), ... })`, `new Paper(store, venue)`, Fleet/DataEngine/agents read `venue.marketData`, `new LighterMarkets(guardVenueFetch(LIGHTER_MAINNET, fetch))`. `tests/venue-server-closure.test.ts` (two walkers plus a planted-import negative control) and `tests/venue-server-wiring.test.ts` pass. |
| 11 | Goal: All Lighter access goes through one `Venue` contract | UNCERTAIN | True for the server process (truth 10). Not true for standalone scripts, which still call Lighter directly: `scripts/record-btc-archive.ts`, `scripts/fetch-lighter-btc-candles.ts`, `scripts/corroborate-lighter-funding.ts`, `scripts/observe-lighter-funding.ts`, `scripts/lighter-account-funding.ts`, `scripts/check-lighter-testnet-btc-metadata.ts`, `scripts/verify-lighter-stream.ts`, `scripts/lighter-feed-drills.ts`, and the pinned `scripts/accept-lighter.ts`. Plan 02-11 scoped the truth to "every Lighter network call in the server process". No later phase explicitly covers the scripts. Needs an operator decision. |

**Score:** 10/11 truths verified (1 uncertain, 0 failed)

### Required Artifacts

| Artifact | Expected | Status | Details |
| --- | --- | --- | --- |
| `src/venue.ts` | Types-only Venue contract with capability map | VERIFIED | 142 lines; imported by paper, venue-lighter, venue-lighter-execution |
| `src/venue-identity.ts` | Identity table and fetch guards | VERIFIED | 68 lines; used by server, venue-lighter, paper-parity-fixture |
| `src/venue-precision.ts` | Exact rounding and metadata validity | VERIFIED | 169 lines; used by fleet, venue-lighter, venue-lighter-execution |
| `src/venue-lighter.ts` | LighterVenue composing pinned modules | VERIFIED | 119 lines; fees/fill/funding by reference; used by server and paper |
| `src/venue-lighter-execution.ts` | Optional testnet execution client | VERIFIED | 281 lines; outside the server closure by design; exercised with a real coordinator in tests |
| `src/execution-coordinator.ts` | `recordSignedTransaction`, `signedTxHash`, `unresolvedSignedTransactions`, `preflight` | VERIFIED | Hook persisted under `this.atomic` with `assertLease` (lines 430-438) |
| `src/lighter-testnet-adapter.ts` | beforeSend hook, `lookupTransaction` | VERIFIED | Wired from venue-lighter-execution |
| `src/fleet.ts` | Exact sizing via venue-precision | VERIFIED | Lines 11, 195-305 |
| `src/paper.ts` | Venue-driven Paper with legacy constructor | VERIFIED | Golden passes on both constructors |
| `src/server.ts` | Venue construction and guarded injection | VERIFIED | Lines 10-11, 48-86 |
| `tests/fixtures/paper-venue-golden.json` + driver + canonicalizer | Pinned golden | VERIFIED | Unchanged since 8811329 |
| `tests/fixtures/observer-pins.json` | 18 pinned hashes | VERIFIED | Matches working tree and phase-base blobs |
| `tests/fixtures/venue-conformance.ts` | Reusable conformance factory | VERIFIED | Run for mainnet, testnet and a scripted execution venue |
| `tests/venue-*.test.ts` (8 files) | Identity, precision, conformance, execution, nonce, pins, closure, wiring | VERIFIED | All pass |

### Key Link Verification

| From | To | Via | Status | Details |
| --- | --- | --- | --- | --- |
| `src/server.ts` | `src/paper.ts` | `new Paper(store, venue)` | WIRED | Line 58 |
| `src/server.ts` | `src/lighter.ts` LighterMarkets | `guardVenueFetch(LIGHTER_MAINNET, fetch)` | WIRED | Line 86 |
| `src/server.ts` | `src/operations.ts` | `guardLighterHosts(LIGHTER_MAINNET, fetch)` third argument | WIRED | Line 48 |
| `src/paper.ts` | venue REST | `this.venue.rest.get(path, { signal })` | WIRED | Line 396; same URL string and init as before (golden) |
| `src/venue-lighter.ts` | `assertLighterIdentity` | construction-time check | WIRED | Line 73 |
| `src/venue-lighter.ts` | fee schedule, IOC matcher, PaperFunding | same references | WIRED | Lines 28-30 |
| `src/venue-lighter-execution.ts` | adapter `submitIoc(..., beforeSend)` and `lookupTransaction` | composition | WIRED | Lines 170-173, 191 |
| `src/execution-coordinator.ts` submit | `adapter.send({ ..., recordSignedTransaction })` | hook under lease | WIRED | Lines 430-440 |
| `src/fleet.ts` | `src/venue-precision.ts` | import | WIRED | Line 11 |
| `src/server.ts` | `src/venue-lighter-execution.ts` | must not exist | ABSENT (as required) | Closure test passes |

### Data-Flow Trace (Level 4)

| Artifact | Data Variable | Source | Produces Real Data | Status |
| --- | --- | --- | --- | --- |
| `src/paper.ts` | market metadata, depth, funding | `venue.rest.get` -> guarded global fetch to mainnet (server); offline fixture (tests) | Yes (offline golden proves identical bytes; live path needs human check) | FLOWING |
| `src/fleet.ts` | `market` precision | `paper.status().markets` (stored `paperMarkets` from venue REST) | Yes | FLOWING |
| DataEngine / agents / health | `feed` | `venue.marketData` (LighterStream built by the venue) | Yes | FLOWING |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
| --- | --- | --- | --- |
| Phase tests | `bun test tests/paper-venue-golden.test.ts tests/venue-*.test.ts tests/lighter-testnet-adapter.test.ts tests/execution-coordinator.test.ts tests/fleet.test.ts` | 890 pass, 0 fail across 54 files | PASS |
| Pre-venue code reproduces the golden | `git archive 8811329` into scratch, `bun test tests/paper-venue-golden.test.ts` | 6 pass, 0 fail | PASS |
| Typecheck | `bun run typecheck` | exit 0 | PASS |
| Full root suite | `bun test ./tests` | 1592 pass, 20 skip, 0 fail across 170 files (173.6 s) | PASS |
| Hosted CI | `gh run view 49337253264` | Verify terminal, push to main, headSha 2cb8062, attempt 1, success; jobs suites (ubuntu), suites (windows), secret-scan all success | PASS |
| Only one workflow ran on the SHA | `gh run list --commit 2cb8062` | Only "Verify terminal" (Null calibration not triggered) | PASS |
| Post-push commits are docs only | `git diff --name-only 2cb8062 HEAD` | `.planning/ROADMAP.md`, `.planning/STATE.md`, `02-12-SUMMARY.md` | PASS |

Workbench, Python and e2e suites were not rerun locally; the hosted run on 2cb8062 covers them.

### Probe Execution

No probes declared by the phase plans; none run.

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
| --- | --- | --- | --- | --- |
| VENUE-01 | 02-06, 02-08, 02-10, 02-11, 02-12 | Venue contract with capability map | SATISFIED | `src/venue.ts`, `src/venue-lighter.ts` capability maps; conformance capability tests |
| VENUE-02 | 02-02, 02-08, 02-12 | LighterVenue wraps existing modules; 18 pinned files unchanged | SATISFIED | Truths 3, 4 |
| VENUE-03 | 02-01, 02-10, 02-12 | Byte-identical Paper replay | SATISFIED | Truths 1, 2 |
| VENUE-04 | 02-02, 02-03, 02-05, 02-09, 02-12 | Explicit outcomes, lookup before retry, coordinator-only nonces | SATISFIED | Truths 5, 6 |
| VENUE-05 | 02-04, 02-07, 02-12 | Precision, minimum quote and rounding from venue metadata | SATISFIED | Truth 7 |
| VENUE-06 | 02-06, 02-11, 02-12 | Identity `(restBase, chainId)` | SATISFIED | Truth 8 |
| VENUE-09 | 02-08, 02-09, 02-12 | Conformance suite with recorded fixtures | SATISFIED | Truth 3 |

All seven IDs in the roadmap appear in at least one plan. REQUIREMENTS.md maps no other ID to Phase 2 (VENUE-07 is Phase 5, VENUE-08 is Phase 3). No orphaned requirements.

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
| --- | --- | --- | --- | --- |
| (all phase-modified files) | - | TBD / FIXME / XXX | none found | - |
| (all phase-modified files) | - | TODO / HACK / placeholder | none found | - |

Code review (02-REVIEW.md, iteration 3): 0 critical, 0 warning, 8 info. The info items are left open and none breaks a success criterion. IN-06 (legacy `new Paper(store)` default builds an unguarded venue) does not affect the server, which passes a guarded venue. IN-08 (signer failure after the nonce claim leaves a no-hash `unknown`) predates the phase and fails closed.

### Accepted Consequences (confirmed, not gaps)

- The testnet markets panel and Operations testnet account sync are refused because the old `testnet.zklighter.elliot.ai` host is outside the identity table (`guardVenueFetch` / `guardLighterHosts`).
- Fleet can size one atom larger than the old float floor at exact boundaries, never above budget (`tests/fleet.test.ts`).
- The testnet runner must call `reconcileUnknowns()`; no runner exists yet.
- Lighter transaction status codes are undocumented. `LIGHTER_TX_NOT_FOUND_CODES` is empty, so a not-found reply reads as `unreadable` and the order stays blocked. Real lookup responses are deferred to Phase 17.

### Human Verification Required

#### 1. Scope of "all Lighter access" (resolved by override)

Accepted under the operator's instruction to decide in-phase choices. The server-process scope stands, and routing of the standalone scripts is carried to Phase 3 with VENUE-08. See the `overrides` frontmatter. The operator may overrule at the check-in.

#### 2. Live mainnet dashboard check

**Test:** `bun start`, open `http://127.0.0.1:3000`, and watch Desk and Operations for a few minutes.
**Expected:** Mainnet markets, the BTC book, Paper status and Fleet metadata update; the DataEngine archives; the testnet markets panel shows disconnected. No origin-refused errors on mainnet reads.
**Why human:** Verification was offline only. The guards force `redirect: 'error'` on every server Lighter call, and only live traffic shows that real responses still pass.

### Gaps Summary

No blocking gaps. Every roadmap success criterion is backed by passing tests and by independent checks: the golden reproduced on the pre-venue commit, pin hashes recomputed, git ordering checked, and CI run confirmed. One goal-level item is uncertain: standalone scripts still reach Lighter outside the Venue contract. The operator needs to decide on that, and a live smoke run is still needed.

---

_Verified: 2026-12-14T16:58:16Z_
_Verifier: Claude (gsd-verifier)_
