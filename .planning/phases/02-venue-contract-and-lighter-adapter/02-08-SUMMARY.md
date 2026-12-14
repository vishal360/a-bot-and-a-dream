---
phase: 02-venue-contract-and-lighter-adapter
plan: 08
subsystem: venue
tags: [venue, lighter, conformance, capabilities, fixtures, tdd, VENUE-01, VENUE-02, VENUE-09]
requires:
  - "02-04: src/venue-precision.ts (parseLighterInstrument, roundOrder, INSTRUMENT_MAX_AGE_MS)"
  - "02-06: src/venue.ts (Venue, VenueCapabilities, VenueCapabilityMap), src/venue-identity.ts (LIGHTER_MAINNET, LIGHTER_TESTNET, assertLighterIdentity)"
provides:
  - "src/venue-lighter.ts: LIGHTER_CAPABILITIES, createLighterVenue, createLighterMainnetVenue, createLighterTestnetVenue, lighterPaperVenue, assertPaperVenue"
  - "tests/fixtures/venue-conformance.ts: venueConformance(label, make, fixtures) and type VenueFixtures (execution?: never, extended by 02-09)"
  - "tests/venue-lighter-conformance.test.ts: conformance runs for mainnet (stream), mainnet REST-depth and testnet, plus LighterVenue specifics"
  - "tests/fixtures/lighter-testnet-orderbookdetails-8b090afd.body: recorded public testnet orderBookDetails body, 7066 bytes, sha256 8b090afd1105a7ea..."
affects: [02-09, 02-10, 02-11, 02-12]
tech-stack:
  added: []
  patterns:
    - "Capability gate: a frozen per-network boolean map decides; undeclared throws 'not declared', declared testnet execution throws 'not attached', only marketData may be null"
    - "Composition by reference: fees, paperFill and funding return the pinned objects (LIGHTER_FEE_SCHEDULE, matchIocWithFee, new PaperFunding) rather than copies"
    - "rest.get builds restBase + path and calls request(url, init) with the caller's init object unchanged, so Paper's golden REST call stays identical"
key-files:
  created:
    - src/venue-lighter.ts
    - tests/fixtures/venue-conformance.ts
    - tests/venue-lighter-conformance.test.ts
    - tests/fixtures/lighter-testnet-orderbookdetails-8b090afd.body
  modified: []
decisions:
  - "Committed the public testnet orderBookDetails body (data/lighter-testnet-orderbookdetails-20261209T133101Z/response.body) as a test fixture; it is public market metadata, not a data/archive WebSocket capture, so the CONTEXT rule against copying captures does not cover it"
  - "The recorded body has no CR or LF byte, so .gitattributes is unchanged; the committed blob hash was checked after commit (8b090afd...)"
  - "instruments.parse applies the Phase 2 market scope (mainnet 1, testnet 4096) before looking up the row, so an out-of-scope market always gets 'market out of Phase 2 scope' whether or not the body lists it; a body with code other than 200 or no order_book_details array is 'metadata-unavailable'"
  - "assertPaperVenue compares the four identity fields with LIGHTER_MAINNET (not object reference) and requires instruments, funding, fees and paperFill declared"
  - "A testnet venue given a marketData stream throws 'Venue capability marketData not declared for https://api.testnet.lighter.xyz#300'; a missing request throws 'Venue request must be a function'"
  - "The TSDoc names the execution attachment module by role ('the Lighter execution attachment module (plan 02-09)') instead of its file path, so the plan's zero-match grep for execution module names holds"
requirements: [VENUE-02]
metrics:
  duration: "about 13 min"
  completed: 2026-12-14
  tasks: 2
  files: 4
---

# Phase 2 Plan 08: LighterVenue composition and conformance suite Summary

`src/venue-lighter.ts` builds the Lighter venue for the two reviewed identities by composing the pinned modules by reference, and a reusable conformance suite checks it from recorded fixtures for mainnet with a stream, mainnet in REST-depth mode and testnet.

## What was built

**LighterVenue (`src/venue-lighter.ts`)**
- `LIGHTER_CAPABILITIES` is frozen. Mainnet declares `instruments, marketData, funding, fees, paperFill` and `execution: false`. Testnet declares `instruments, fees, execution`.
- `createLighterVenue({ restBase, chainId, request, marketData? })` calls `assertLighterIdentity`, requires a function `request`, refuses the keys `url, baseUrl, baseURL, host, origin` with `Venue URL overrides are forbidden`, and refuses a stream on testnet. The returned venue and all its parts are frozen.
- `rest.get(path, init)` refuses a path that does not start with a single `/` (`Venue path refused`, thrown before any I/O), re-checks that `new URL(restBase + path).origin === restBase`, then returns `request(url, init)`. It does not add `redirect` or copy `init`, so Paper's golden call (plan 02-10) stays identical.
- `capability(name)`: an undeclared name throws `Venue capability <name> not declared for <restBase>#<chainId>`. Testnet `execution` throws `... not attached ...`. Mainnet `marketData` returns the stream, or `null` in REST-depth mode.
- `instruments.parse` refuses markets outside Phase 2 scope, refuses a missing or duplicated row, then delegates to `parseLighterInstrument`. `round` is `roundOrder`.
- `fees` returns `LIGHTER_FEE_SCHEDULE` and `LIGHTER_REGULAR_IOC_TIERS` by reference. `paperFill` returns `matchIocWithFee`. `funding` is `{ source: 'lighter-mainnet-fundings-1h', paperLedger: store => new PaperFunding(store) }`.
- `createLighterMainnetVenue({ store, request, stream })` constructs `new LighterStream(store, stream)` and returns `Venue & { marketData: LighterStream }`, where `marketData` is the same instance `capability('marketData')` returns. `createLighterTestnetVenue({ request })`, `lighterPaperVenue({ request, stream? })` and `assertPaperVenue(venue)` complete the exports.
- Imports are limited to `./venue` (type), `./venue-identity`, `./venue-precision`, `./lighter-stream`, `./lighter-fee-schedule`, `./paper-fee-matching`, `./paper-funding` and `./store` (type). The module itself writes nothing to any store.

**Conformance suite (`tests/fixtures/venue-conformance.ts`)**
- `venueConformance(label, make, fixtures)` registers one `describe` with tests for: the exact six capability names, refusal of every undeclared capability (and of an unattached execution client), the null case (only fixture-listed `inactive` capabilities, which must be `marketData`, return null), identity construction and bad pairs, transport (global `fetch` swapped for a counter and never called; every injected request URL has the identity origin), instrument parsing with inactive, frozen, missing, duplicate and stale refusals, rounding vectors derived from the parsed precision (buy floor, sell ceil, below minimum base, below minimum quote, exact minimum kept, never enlarged), market data parity against a directly built stream, funding parity against `new PaperFunding`, fee references and the paper fill legs.

**Lighter runs (`tests/venue-lighter-conformance.test.ts`)**
- `LighterVenue mainnet`: scripted socket, book and stats frames; `read(1)` through the venue equals a directly built `LighterStream` (epoch UUID removed before comparison).
- `LighterVenue mainnet REST-depth`: `lighterPaperVenue({ request })` with `inactive: ['marketData']`.
- `LighterVenue testnet`: market 4096 parsed from the recorded body.
- Funding parity produces exactly one `paper_funding` row for the 12:00 UTC hour from `BTC_FIXTURE_FUNDING`, with `paperFundingState.blocked === false`. The fill run reproduces the open-long legs `10000000x3000`, `10000555x2001`, quote micros `5001111056` and fee micros `1000223` from `researchExpectation()`.
- `LighterVenue specifics` covers the Task 1 behavior block, and a separate test pins the recorded body at 7066 bytes and sha256 `8b090afd1105a7eadfa9e9dbe58e0325bd8ece6bf3c9d1e7da23c65c4c1c1235`.
- Every store is `':memory:'` and is closed, and every stream is stopped, in a file-level `afterEach`. Each test has a 30 000 ms timeout.

## Verification

- `bun test tests/venue-lighter-conformance.test.ts`: 43 pass, 0 fail.
- `bun test` over venue-lighter-conformance, venue-identity, venue-precision, venue-server-closure, venue-observer-pins, venue-nonce-ownership, paper-venue-golden and lighter-acceptance-inspection: 475 pass, 0 fail.
- `bun run typecheck`: exit 0.
- `git diff --quiet 2b6dffd -- $FROZEN33` and `git diff --quiet ae4f453 -- $PINNED_EXTRA`: both exit 0.
- Grep checks on `src/venue-lighter.ts`: execution module names 0, `assertLighterIdentity` 2, `store.(set|audit)` / `db.(exec|query)` 0. `venueConformance(` appears 3 times in the test file.
- Full root suite `bun test ./tests`: 1532 pass, 20 skip, 0 fail (1552 tests across 168 files; up from 1489 pass by the 43 new tests).

## Commits

| Task | Commit | Message |
|------|--------|---------|
| 1 (RED) | 2dae4e7 | test(02-08): add failing LighterVenue specifics tests |
| 1 (GREEN) | 4e86ed1 | feat(02-08): implement LighterVenue composition |
| 2 | e19a2ad | test(02-08): add reusable Venue conformance suite with recorded fixtures |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] TSDoc wording versus the zero-match acceptance grep**
- **Found during:** Task 1
- **Issue:** The plan asks for a TSDoc line naming `src/venue-lighter-execution.ts`, and also requires `grep -cE "venue-lighter-execution|..." src/venue-lighter.ts` to be 0. Both cannot hold.
- **Fix:** The comment names the module by role ("the Lighter execution attachment module (plan 02-09), which imports this module, never the reverse"). The meaning is unchanged and the grep returns 0.
- **Files modified:** src/venue-lighter.ts
- **Commit:** 4e86ed1

**2. [Rule 3 - Blocking] Mainnet metadata row needs signing decimals**
- **Found during:** Task 2
- **Issue:** `BTC_FIXTURE_MARKET` has no `size_decimals` / `price_decimals`, which `parseLighterInstrument` requires, so it cannot parse as-is.
- **Fix:** The test uses `{ ...BTC_FIXTURE_MARKET, size_decimals: 5, price_decimals: 2 }` (the mainnet BTC signing decimals). `src/paper-parity-fixture.ts` is not edited.
- **Files modified:** tests/venue-lighter-conformance.test.ts
- **Commit:** e19a2ad

### Other notes
- `VenueFixtures` gained two fields beyond the plan's sketch. `requests: string[]` lets the suite check the injected request's URLs. `fees?` and `marketData.normalize?` let the generic suite compare against pinned objects and drop the stream's random epoch UUID.
- Task 2 ships tests together with the fixture in one `test(...)` commit. Its subject, `src/venue-lighter.ts`, was implemented in Task 1, so there was no separate RED state for the conformance runs.

## Requirements

- VENUE-02 is marked complete: `LighterVenue` wraps the existing `lighter-*.ts` modules and the pinned Paper modules, and none of the observer-pinned or frozen files changed.
- VENUE-01 stays Pending; it also needs 02-10 (Paper on the venue) and 02-11 (server on the venue).
- VENUE-09 stays Pending. The suite exists and passes for both identities, but `VenueFixtures.execution` is `never` until plan 02-09 adds execution-client conformance, and 02-09 also lists VENUE-09.

## Threat Flags

None. The module adds no endpoint, no store write and no execution path. T-02-25, T-02-26, T-02-27 and T-02-28 are mitigated as planned (frozen capability maps, path and origin checks, no execution imports, hash and size pin on the fixture).

## Known Stubs

None. Testnet `execution` throws 'not attached' by design until 02-09 attaches a client.

## Self-Check: PASSED

All four created files exist; commits 2dae4e7, 4e86ed1 and e19a2ad exist.
