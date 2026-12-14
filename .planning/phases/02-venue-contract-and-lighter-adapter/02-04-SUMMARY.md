---
phase: 02-venue-contract-and-lighter-adapter
plan: 04
subsystem: venue-precision
tags: [precision, rounding, bigint, metadata, tdd, VENUE-05]
requires: []
provides:
  - "src/venue-precision.ts: exactDecimal, floorAtoms, ceilAtoms, atomsToDecimal, budgetQuantityAtoms, scaleQuantityAtoms, precisionFromMarket, parseLighterInstrument, roundOrder, INSTRUMENT_MAX_AGE_MS (120_000)"
  - "Types InstrumentPrecision, LighterInstrument, InstrumentVerdict, PrecisionVerdict, RoundingIntent, RoundingVerdict"
affects: [02-07, 02-08, 02-09]
tech-stack:
  added: []
  patterns: ["BigInt atoms on exact decimal strings, scale-aligned integer comparison for notional minimums", "length (40) and scale (18) caps checked before BigInt parsing", "fail-closed verdicts with reason and detail; deep Object.freeze on parsed instruments"]
key-files:
  created:
    - src/venue-precision.ts
    - tests/venue-precision.test.ts
  modified: []
decisions:
  - "scaleQuantityAtoms refuses a fraction above 1 ('Invalid fraction') so a reduction can never grow the order"
  - "parseLighterInstrument treats any is_frozen value other than undefined or false as frozen (market-inactive), stricter than is_frozen === true"
  - "roundOrder throws on an invalid side (programmer error) and returns verdicts for every value-level refusal; invalid inputs are reported before minimum checks"
  - "VENUE-05 is not marked complete: Fleet adoption of this module lands in 02-07"
requirements: [VENUE-05]
metrics:
  duration: "about 5 min"
  completed: 2026-12-14
  tasks: 2
  files: 2
---

# Phase 2 Plan 04: Exact Venue Precision Summary

`src/venue-precision.ts` rounds orders and validates Lighter instrument metadata with BigInt atoms only: size and buy limits floor, sell limits ceil, below-minimum orders are refused, and missing, inactive, frozen or stale metadata refuses the order.

## What was built

- **exactDecimal** parses a non-negative number or string into `{ digits, scale }`. It accepts plain decimals, a leading `.` and the `e-` form that `String(number)` produces. It refuses signs, spaces, separators, `e+`/`e5` forms, strings over 40 characters and scale over 18, before any BigInt work (T-02-11).
- **floorAtoms / ceilAtoms / atomsToDecimal** convert between exact decimals and atoms at 0..8 decimals (`'Invalid precision'` otherwise).
- **budgetQuantityAtoms** computes `floor(budget / price)` in size atoms exactly. `(57, 100, 4)` gives `5700n`, where the float path `Math.floor((57 / 100) * 10 ** 4)` gives `5699`. A test proves the result never exceeds the budget and that one more atom would.
- **scaleQuantityAtoms** computes `floor(quantity * fraction)` in size atoms; `(0.03, 0.5, 5)` gives `1500n`.
- **precisionFromMarket** reads `supported_size_decimals`, `supported_price_decimals`, `min_base_amount` (through `units()` from `src/paper-math.ts`, so it refuses exactly as Paper would) and `min_quote_amount`. It accepts the Fleet fixture's numeric minimums (`0.001`, `10`).
- **parseLighterInstrument** checks the row is a record, `market_id` is a safe integer equal to the requested id, the symbol is present, the market is an active unfrozen perp, and `now - fetchedAt` is within `maxAgeMs` (default `INSTRUMENT_MAX_AGE_MS = 120_000`, mirroring Paper). It also requires valid signing decimals (`size_decimals`, `price_decimals`) and reports `signingMatchesSupported`. The returned instrument and its nested objects are frozen.
- **roundOrder** floors size, floors buy limits and ceils sell limits. It refuses `invalid-quantity`, `invalid-price` (including a buy limit that floors to zero), `minimum-quantity` and `minimum-notional`. The notional check uses the rounded limit, or the exact reference price for market orders, compared as scale-aligned integers.

`tests/venue-precision.test.ts` holds 128 table-driven cases, including a grid that asserts the rounded quantity never exceeds the input, buy limits never exceed the input and sell limits are never below it.

## Verification

- `bun test tests/venue-precision.test.ts`: 128 pass, 0 fail.
- `bun run typecheck`: clean.
- Grep gates: no `Math.floor/round/ceil`, `toFixed` or `parseFloat`; one import line (`import { units } from './paper-math';`); no `console.`.
- `git diff 2b6dffd -- $FROZEN33` and `git diff ae4f453 -- $PINNED_EXTRA`: no diff.
- `tests/lighter-acceptance-inspection.test.ts`, `tests/venue-observer-pins.test.ts` and `tests/venue-nonce-ownership.test.ts`: 284 pass, 0 fail. The new `src/venue-*.ts` file passes the nonce-ownership scan.

## TDD Gate Compliance

- RED: `3a470d7` `test(02-04): add failing venue precision vectors` (failed with "Cannot find module '../src/venue-precision'").
- GREEN: `50b6e0b` `feat(02-04): exact venue precision and metadata validity`.
- REFACTOR: not needed.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing critical functionality] Fraction above 1 refused in scaleQuantityAtoms**
- **Found during:** Task 1
- **Issue:** The behavior block did not bound `fraction`. A fraction above 1 would size a reduction larger than the position, contradicting "an order is never enlarged".
- **Fix:** `scaleQuantityAtoms` throws `'Invalid fraction'` when `fraction > 1`; a test covers it.
- **Files modified:** src/venue-precision.ts, tests/venue-precision.test.ts
- **Commits:** 3a470d7, 50b6e0b

**2. [Rule 2 - Missing critical functionality] Non-boolean is_frozen treated as frozen**
- **Found during:** Task 1
- **Issue:** The plan refuses `is_frozen === true`. A value such as `1` or `'true'` would pass that check and let a frozen market through.
- **Fix:** Any `is_frozen` other than `undefined` or `false` returns `market-inactive`; a test covers `is_frozen: 1`.
- **Files modified:** src/venue-precision.ts, tests/venue-precision.test.ts
- **Commits:** 3a470d7, 50b6e0b

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: src/venue-precision.ts
- FOUND: tests/venue-precision.test.ts
- FOUND: 3a470d7
- FOUND: 50b6e0b
