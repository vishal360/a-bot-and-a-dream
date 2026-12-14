---
phase: 02-venue-contract-and-lighter-adapter
plan: 06
subsystem: venue-contract
tags: [venue, identity, fetch-guard, types, lighter, tdd, VENUE-01, VENUE-06]
requires:
  - "02-04: src/venue-precision.ts types (InstrumentPrecision, InstrumentVerdict, RoundingIntent, RoundingVerdict)"
provides:
  - "src/venue-identity.ts: LIGHTER_MAINNET (mainnet.zklighter.elliot.ai, 304), LIGHTER_TESTNET (api.testnet.lighter.xyz, 300), LighterIdentity, assertLighterIdentity, guardVenueFetch, guardLighterHosts, LIGHTER_DOCS_REVIEWED_AT, LIGHTER_DOCS_URL"
  - "src/venue.ts (types only): VenueCapabilityName, VenueCapabilities, VenueRest, VenueMarketData, VenueInstruments, VenueFunding, VenueFees, VenuePaperFill, ExecutionOutcome, TransactionLookup, VenueOrderRequest, VenueExecutionClient, VenueCapabilityMap, Venue, PaperVenue"
affects: [02-07, 02-08, 02-09, 02-10, 02-11, 02-12]
tech-stack:
  added: []
  patterns: ["identity as an exact (restBase, chainId) pair compared with === on both fields", "origin check before any I/O plus forced redirect 'error'", "types-only contract module with structural execution shapes to keep execution code out of the server closure", "type-level Exact<> assertion pinning which capability may be null"]
key-files:
  created:
    - src/venue-identity.ts
    - src/venue.ts
    - tests/venue-identity.test.ts
  modified: []
decisions:
  - "guardLighterHosts strips trailing dots from the hostname before the Lighter-family check, so 'mainnet.zklighter.elliot.ai.' cannot pass through unguarded"
  - "Both guards refuse unparseable input (fail closed) and read the URL from Request objects instead of String(Request)"
  - "venue.ts uses `import type { LIGHTER_FEE_SCHEDULE }` with `typeof` instead of `typeof import(...)` type queries; same types, and both closure walkers see a plain import record"
  - "VENUE-01 and VENUE-06 stay unmarked: plans 02-08, 02-10, 02-11 and 02-12 build the Lighter venue and wire identity into consumers"
requirements: [VENUE-01, VENUE-06]
metrics:
  duration: "about 13 min"
  completed: 2026-12-14
  tasks: 2
  files: 3
---

# Phase 2 Plan 06: Venue contract and identity Summary

Venue identity is now the exact `(restBase, chainId)` pair with two frozen reviewed constants and origin guards that refuse unreviewed Lighter hosts before any I/O, and `src/venue.ts` defines the `Venue` contract as types only with a capability map where only `marketData` may be null.

## What was built

**Identity (`src/venue-identity.ts`, no imports)**
- `LIGHTER_MAINNET = { venue: 'lighter', network: 'mainnet', restBase: 'https://mainnet.zklighter.elliot.ai', chainId: 304 }` and `LIGHTER_TESTNET = { ..., restBase: 'https://api.testnet.lighter.xyz', chainId: 300 }`, both frozen.
- `assertLighterIdentity(restBase, chainId)` returns the matching frozen constant or throws `Venue identity (<restBase>, <chainId>) is not a reviewed Lighter pair`. Refused vectors include swapped chains, the old testnet host, the Robinhood Chain testnet host with chain 300, RH mainnet, a trailing `/`, `/api`, `http:`, string chain IDs, `NaN` and `undefined`.
- `guardVenueFetch(identity, request)` refuses any origin other than `restBase` with `Venue request origin refused` before calling `request`, and merges `redirect: 'error'` into `init`.
- `guardLighterHosts(identity, request)` refuses only Lighter-family hosts (`lighter.xyz`, `*.lighter.xyz`, `*.zklighter.elliot.ai`) whose origin is not `restBase`. Binance and Alpaca calls pass through with `init` unchanged (the same object).
- Both guards keep a `preconnect` that delegates to the inner fetch, so each result typechecks as `typeof fetch`.
- `LIGHTER_DOCS_REVIEWED_AT = '2026-12-14'` and `LIGHTER_DOCS_URL`, because Lighter has no version endpoint.

**Contract (`src/venue.ts`, `import type` only)**
- `Venue = { identity: LighterIdentity; capabilities; rest; capability<K>(name): VenueCapabilityMap[K] }`. Its TSDoc lists the three results: an undeclared capability throws; a declared but inactive capability returns null, which is allowed only for `marketData` (REST-depth mode); a declared execution capability with no client attached throws.
- `VenueMarketData` is a `Pick` of `LighterStream`. `VenueFees` and `VenuePaperFill` reuse the exact types of the pinned fee schedule and `matchIocWithFee`. `VenueFunding.paperLedger(store)` returns `PaperFunding`.
- `ExecutionOutcome`, `TransactionLookup`, `VenueOrderRequest` (with `assertCurrentLease`, `recordSignedTransaction`, and a pass-through `nonce`) and `VenueExecutionClient` are declared structurally. They mirror the coordinator and adapter shapes without importing either one.

**Tests (`tests/venue-identity.test.ts`, 10 tests)**
- Identity vectors, the identity strings checked against `lighterHosts.mainnet` and `LIGHTER_TESTNET_ORIGIN` / `LIGHTER_TESTNET_CHAIN_ID` (imported in the test only), and guard forwarding and refusal with a recording fetch stub.
- A type-level `Exact<NullableCapabilities, 'marketData'>` assertion. A negative control (temporarily making `funding` nullable) broke typecheck as expected, and the original file was restored.
- A static check that `src/venue.ts` has only `import type` lines, no execution-module specifiers, and no dynamic `import(` or `require(`.

## Verification

- `bun test tests/venue-identity.test.ts tests/venue-server-closure.test.ts tests/venue-nonce-ownership.test.ts`: 22 pass, 0 fail.
- `bun run typecheck`: clean.
- FROZEN33 shows no diff against 2b6dffd; PINNED_EXTRA shows no diff against ae4f453.
- `bun test tests/lighter-acceptance-inspection.test.ts tests/venue-observer-pins.test.ts`: 276 pass, 0 fail.
- Full root suite `bun test ./tests`: 1483 pass, 20 skip, 0 fail (1473 before this plan, plus 10 new).
- Acceptance greps: `src/venue-identity.ts` has 0 `^import` lines and 0 occurrences of the old testnet host. `src/venue.ts` has 0 non-type imports, 0 execution specifiers, and 3 occurrences of `VenueCapabilityName`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Security] Trailing-dot hostname bypass in guardLighterHosts**
- **Found during:** Task 1
- **Issue:** `https://mainnet.zklighter.elliot.ai./api` parses with hostname `mainnet.zklighter.elliot.ai.`. That hostname fails `endsWith('.zklighter.elliot.ai')`, so it would have been passed through as non-Lighter traffic without the origin check (threat T-02-19).
- **Fix:** Trailing dots are stripped before the family check. The test now refuses `mainnet.zklighter.elliot.ai.` and `API.TESTNET.LIGHTER.XYZ.`.
- **Files modified:** src/venue-identity.ts, tests/venue-identity.test.ts
- **Commit:** ec632be

**2. [Rule 2 - Correctness] Request objects in the guards**
- **Found during:** Task 1
- **Issue:** `String(new Request(url))` is `[object Request]`, so a Request input would always be refused, never checked by its real URL.
- **Fix:** The guards read `input.url` for Request inputs, and a test refuses a cross-origin Request.
- **Commit:** ec632be

## TDD Gate Compliance

Task 1: RED `a870417` (test) then GREEN `ec632be` (feat). Task 2 is `type="auto"` without `tdd`, so its tests landed with the implementation in `0412c9c`.

## Commits

- a870417: test(02-06): add failing venue identity and fetch-guard vectors
- ec632be: feat(02-06): venue identity pairs and origin-guarded Lighter fetches
- 0412c9c: feat(02-06): Venue contract types with a declared capability map

## Known Stubs

None. `src/venue.ts` is a types-only contract by design; plan 02-08 provides the Lighter implementation.

## Self-Check: PASSED
