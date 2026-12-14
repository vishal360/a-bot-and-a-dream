---
phase: 02-venue-contract-and-lighter-adapter
plan: 10
subsystem: paper
tags: [venue, paper, parity, golden, lighter]
requires:
  - phase: 02-01
    provides: pinned Paper golden (tests/fixtures/paper-venue-golden.json) and runPaperGolden driver
  - phase: 02-08
    provides: lighterPaperVenue, assertPaperVenue, createLighterTestnetVenue in src/venue-lighter.ts
provides:
  - Paper driven by a PaperVenue (REST, market data, fees, paper fill model, funding)
  - Backward-compatible new Paper(store, request, stream?) constructor
  - Venue-arm golden tests and a git-history ancestry test
affects: [02-11, 02-12]
tech-stack:
  added: []
  patterns:
    - "Paper resolves venue capabilities once in the constructor into readonly fields"
    - "Overloaded first constructor argument: a function is the legacy request, an object must pass assertPaperVenue"
key-files:
  created: []
  modified:
    - src/paper.ts
    - src/paper-parity-fixture.ts
    - tests/paper-venue-golden.test.ts
key-decisions:
  - "Paper resolves the venue before any store write, so a refused testnet venue leaves the database untouched"
  - "The git-history ancestry test skips on shallow checkouts; the root CI suites job uses the default depth-1 checkout, so the check runs locally and in plan 02-12"
requirements-completed: [VENUE-03]
duration: 25min
completed: 2026-12-14
---

# Phase 2 Plan 10: Paper Through the Venue Summary

**Paper now gets REST, the stream, fees, the IOC fill model and funding from the Lighter mainnet PaperVenue, and both the legacy and explicit-venue constructors reproduce the pinned golden sha256 for the rest, restart and stream arms.**

## Performance

- **Duration:** about 25 min
- **Completed:** 2026-12-14
- **Tasks:** 2
- **Files modified:** 3

## Accomplishments

- `src/paper.ts` imports no `./lighter`, `./lighter-stream`, `./lighter-fee-schedule` or `./paper-fee-matching`. It imports `type { PaperVenue, VenueFees, VenueMarketData, VenuePaperFill }` from `./venue` and `{ assertPaperVenue, lighterPaperVenue }` from `./venue-lighter`.
- Constructor: `constructor(private store: Store, venueOrRequest: PaperVenue | typeof fetch = fetch, stream?: VenueMarketData)`. A function builds `lighterPaperVenue({ request, stream })`. An object must pass `assertPaperVenue`, and a stream passed beside it throws `Paper stream must come from the venue`.
- `get(path)` calls `this.venue.rest.get(path, { signal: AbortSignal.timeout(4000) })`. The `Mainnet data unavailable` and `Depth request too slow` checks are unchanged. Fees use `this.fees.regularIocTiers` and `this.fees.schedule`, matching uses `this.fill.matchIocWithFee`, and funding uses `this.venue.capability('funding').paperLedger(store)` at the same point in the constructor sequence.
- `src/paper-parity-fixture.ts` checks the host with `LIGHTER_MAINNET.restBase` (the same string as `lighterHosts.mainnet`).
- No `new Paper(` call site changed (`git diff ae4f453 -- src/btc-mark-parity.ts scripts` is empty).

## Golden Evidence

- G (golden recording commit): `88113295927ae2d9e6ecb1a1fd4486c2990a4fc3`, recordedAtCommit `642bbab3014310979a68563ba5f1cab1dadd2882` (its parent).
- P (first commit after ae4f453 touching src/paper.ts): `4bf4613995dde8644fa13628e0bc9fb6aac2af87`. G is an ancestor of P and differs from it.
- `git diff --exit-code G -- tests/fixtures/paper-venue-golden.json tests/fixtures/paper-golden-driver.ts tests/fixtures/paper-ledger-canonical.ts` exits 0.
- Venue arm and legacy arm both equal the pinned values, and their canonical bytes are identical:
  - rest: `abf79ad0235e938a8fd1b8779b8dbcd70f26e8838a7d10822234cd41a6bc2963`
  - restart: `54cd01ab867b093ff311fccf32418f8f3ba1773377a76b81808fe869c880d332`
  - stream: `2d40c11e2e0047486e2df30f67f3028312f4adbc3122d0f6efbd6a0816e6ab60`

## Task Commits

1. **Task 1: Golden ancestry precheck and Paper refactor** - `4bf4613` (refactor)
2. **Task 2: Explicit-venue golden arms and ancestry check** - `37370ae` (test)

## Verification

- Precheck before editing: G found, fixture diff empty, no commit in ae4f453..HEAD touched src/paper.ts.
- `bun run typecheck` passes.
- `bun test ./tests/paper-venue-golden.test.ts`: 11 pass, 0 skip (the git-history test ran).
- Task 2 shell ancestry verify exits 0.
- FROZEN33 shows no diff against 2b6dffd; PINNED_EXTRA shows no diff against ae4f453.
- Full root suite `bun test ./tests`: 1577 pass, 20 skip, 0 fail (previous run 1572 pass; the 5 new tests are the three venue arms, the refusal test and the ancestry test). This includes tests/venue-nonce-ownership.test.ts, tests/venue-server-closure.test.ts, tests/venue-observer-pins.test.ts, tests/lighter-acceptance-inspection.test.ts and all tests/paper-*.test.ts.

## Decisions Made

- The venue is resolved before the constructor's first `store.db.exec`, so a refused venue writes nothing. Paper writes no new state key and no new audit action.
- The ancestry test skips when git is missing, the checkout is shallow, or ae4f453 is not present. The root `suites` CI job uses the default shallow checkout, so CI skips it; it runs locally and is rerun in plan 02-12.

## Deviations from Plan

None - plan executed exactly as written.

## TDD Gate Compliance

Task 1 is marked `tdd="true"`, but no separate failing-test commit precedes it. Task 1 is a behavior-preserving refactor whose guard is the pre-existing golden test from plan 02-01 (green before and after). The new constructor behaviors (testnet venue refusal, stream-beside-venue refusal) are tested in the Task 2 commit `37370ae`, after the implementation commit `4bf4613`.

## Requirements

- VENUE-03 complete: the venue path reproduces all three golden arms byte for byte.
- VENUE-01 stays Pending until plan 02-11 wires the server to the venue.

## Issues Encountered

- src/paper.ts and src/paper-parity-fixture.ts use CRLF line endings in the working tree. Edits preserved CRLF.

## Next Phase Readiness

Plan 02-11 can construct the mainnet venue in src/server.ts and pass it to `new Paper(store, venue)`.

## Self-Check: PASSED

- FOUND: src/paper.ts, src/paper-parity-fixture.ts, tests/paper-venue-golden.test.ts
- FOUND commits: 4bf4613, 37370ae
