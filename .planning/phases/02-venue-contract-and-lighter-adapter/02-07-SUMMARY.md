---
phase: 02-venue-contract-and-lighter-adapter
plan: 07
subsystem: fleet
tags: [fleet, sizing, precision, rounding, venue-precision, tdd, VENUE-05]
requires:
  - "02-04: src/venue-precision.ts (budgetQuantityAtoms, scaleQuantityAtoms, atomsToDecimal, precisionFromMarket, roundOrder)"
provides:
  - "src/fleet.ts: Fleet order sizing is exact BigInt flooring from venue metadata; minimum base and quote checks come from roundOrder"
  - "tests/fleet.test.ts: unchanged-quantity cases, the 57/100 one-atom boundary vector, minimum blocks, malformed-metadata refusal, half-close flooring"
affects: [02-08, 02-09, 02-12]
tech-stack:
  added: []
  patterns: ["Fleet computes size atoms in BigInt and converts to number only at the Paper boundary (Number(rounded.quantity))", "precision refusal maps onto the existing market-metadata skip so journal reasons stay unchanged"]
key-files:
  created: []
  modified:
    - src/fleet.ts
    - tests/fleet.test.ts
decisions:
  - "Fleet accepts the one-atom boundary change: budget 57 at ask 100 with 4 size decimals now sizes 0.57 (float floor gave 0.5699); the notional never exceeds the budget"
  - "Malformed or out-of-range market metadata (precisionFromMarket refusal) skips with the existing 'market-metadata' / 'Market metadata unavailable' reason, checked right after the market lookup and before strategy evaluation"
  - "roundOrder 'invalid-quantity' maps to the existing 'minimum-quantity' block; 'invalid-price' maps to 'executable-price'; a scaleQuantityAtoms throw maps to 'reduction-quantity'"
  - "Fleet adds no metadata freshness check; Paper re-checks metadata age against its own 120 s bound before any order executes"
requirements: [VENUE-05]
metrics:
  duration: "about 15 min"
  completed: 2026-12-14
  tasks: 2
  files: 2
---

# Phase 2 Plan 07: Fleet exact sizing through venue-precision Summary

Fleet now sizes every paper order with the exact BigInt functions in `src/venue-precision.ts` instead of float `floorTo`, so budget 57 at ask 100 sizes 0.57 rather than 0.5699, and orders below the venue minimum base or quote amount are still blocked with the same reason codes and messages.

## What was built

**Sizing block (`src/fleet.ts`)**
- `floorTo` is deleted. The module imports `atomsToDecimal, budgetQuantityAtoms, precisionFromMarket, roundOrder, scaleQuantityAtoms` from `./venue-precision`.
- Right after the market lookup, `precisionFromMarket(market)` runs. A refusal (for example `supported_size_decimals` of `'x'` or `9`) returns `skip(bot, 'market-metadata', 'Market metadata unavailable')`, the same reason and message as a missing market.
- Opens: `budgetQuantityAtoms(budget, bestPrice, sizeDecimals)`. A throw (price that cannot be parsed exactly) blocks with `executable-price`.
- Closes: `scaleQuantityAtoms(|position|, fraction, sizeDecimals)`. A throw, or a result above the position, blocks with `reduction-quantity`.
- `roundOrder({ side, quantity, referencePrice: bestPrice }, precision)` then applies the minimums: `minimum-quantity` and `invalid-quantity` map to `Quantity below venue minimum ${market.min_base_amount} ${bot.symbol}`, `minimum-notional` maps to `Order value below venue minimum $${market.min_quote_amount}`, `invalid-price` maps to `executable-price`.
- `quantity = Number(rounded.quantity)` is passed to `paper.botOrder`, so Paper's input type is unchanged. No other check, reason code, journal field, constructor or `FleetFeed` type changed.

**Tests (`tests/fleet.test.ts`)**
- Boundary: budget 57, ask 100, 4 decimals submits 0.57; notional <= 57; journal detail `57.00 USD`. The test also pins that the old float path gave 0.5699.
- Ordinary budget 1000 at ask 101 still submits 9.9009. The existing breakout test (1000 / 102.2 -> 9.7847) and close tests (0.5) pass unchanged.
- Ask 20000 with budget 10 blocks `minimum-quantity` / `Quantity below venue minimum 0.001 BTC`; budget 10 at ask 101 (0.099 x 101 = 9.999) blocks `minimum-notional` / `Order value below venue minimum $10`.
- Size decimals `'x'` and `9` produce only `market-metadata` skips and no submission.
- Half close of 0.0301 at 4 decimals submits 0.015.

## Accepted behavior difference

Exact integer flooring can size an order one atom above the old float floor (57 / 100 -> 0.57 instead of 0.5699). It never exceeds the budget. This is the CONTEXT "Fleet rounding" decision, covered by the boundary test.

## Metadata freshness note

Fleet adds no metadata freshness check in this phase. Its market metadata comes from Paper's status snapshot (the `paperMarkets` state that Paper refreshes from orderBookDetails through the venue), and Paper re-checks metadata age against its own 120 s bound (src/paper.ts:558,678) before any order executes, so stale metadata still refuses the order downstream. (`LighterMarkets` feeds only the /api/markets display, not Fleet.)

## Verification

- RED: `bun test tests/fleet.test.ts` failed on the boundary and malformed-metadata tests before Task 2 (commit 2bfe938).
- GREEN: `bun test tests/fleet tests/promotion.test.ts tests/venue-precision.test.ts tests/venue-nonce-ownership.test.ts tests/venue-server-closure.test.ts tests/paper-venue-golden.test.ts tests/lighter-acceptance-inspection.test.ts tests/venue-observer-pins.test.ts`: 895 pass, 0 fail. `bun run typecheck` clean.
- Full root suite `bun test ./tests`: 1489 pass, 20 skip, 0 fail (previous 1483 plus the 6 new Fleet tests).
- FROZEN33 shows no diff against 2b6dffd; PINNED_EXTRA shows no diff against ae4f453.
- Greps: `floorTo` 0, `Number(market.min_(base|quote)_amount)` 0, `from './venue-precision'` 1.

## Deviations from Plan

**1. Acceptance grep `from './lighter` is 1, not 0**
- **Found during:** Task 2
- **Issue:** `src/fleet.ts` already had `import type { PublicTrade } from './lighter-trades'` before this plan. The plan's action says "do not import any ./lighter* module", which this plan honors; the grep counts the pre-existing type-only import.
- **Fix:** None. Removing the existing type import is outside this plan's scope and adds no runtime dependency (type-only, erased at build).
- **Files modified:** none
- **Commit:** n/a

Otherwise the plan executed as written.

## TDD Gate Compliance

- RED: `test(02-07)` commit 2bfe938.
- GREEN: `feat(02-07)` commit d8b2907 after it.
- No refactor commit was needed.

## Commits

| Task | Name | Commit | Files |
| ---- | ---- | ------ | ----- |
| 1 | Fleet sizing tests, including the boundary vector | 2bfe938 | tests/fleet.test.ts |
| 2 | Route Fleet sizing through venue-precision | d8b2907 | src/fleet.ts |

## Requirement status

VENUE-05 is marked complete: precision, minimum base, minimum quote and rounding from venue metadata are applied and tested in `src/venue-precision.ts` (02-04) and in Fleet (this plan). The Lighter testnet execution adapter (02-09) calls `roundOrder` for its own orders; 02-12 is the phase gate that re-runs every suite.

## Self-Check: PASSED

- FOUND: src/fleet.ts, tests/fleet.test.ts
- FOUND: commits 2bfe938, d8b2907
