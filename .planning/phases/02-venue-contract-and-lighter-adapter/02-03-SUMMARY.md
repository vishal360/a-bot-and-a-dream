---
phase: 02-venue-contract-and-lighter-adapter
plan: 03
subsystem: venue-guards
tags: [nonce-ownership, ast-scan, tests, VENUE-04]
requires: []
provides:
  - "tests/venue-nonce-ownership.test.ts: scanSource(file, text, { ignoreCoordinatorExemption? }) with rules (a)-(d), ALLOWLIST keyed by file and rule, repo scan over src (minus src/web) and scripts"
affects: [02-05, 02-09]
tech-stack:
  added: []
  patterns: ["TypeScript compiler API AST scan (ts.createSourceFile + ts.forEachChild)", "planted-violation self-tests before the repo scan", "allowlist entries need a reason and must match a live finding", "exemption opt-out to prove the exempt file really holds the patterns"]
key-files:
  created:
    - tests/venue-nonce-ownership.test.ts
  modified: []
decisions:
  - "Nonce-ownership scan covers 262 .ts/.tsx files under src (minus src/web) and scripts; the only allowlisted finding is scripts/lighter-feed-drills.ts:43 rule (b) `nonce - 1`, a synthetic order_book begin_nonce"
  - "Rule (d) execution set is src/lighter-testnet-adapter.ts, src/testnet-execution-bridge.ts and top-level src/venue-*.ts; a nonce property there must be an identifier or a property chain rooted at an identifier"
  - "VENUE-04 is not marked complete: this plan covers only the nonce-ownership clause; the accepted/rejected/unknown outcome clause lands in 02-05 and 02-09"
requirements: [VENUE-04]
metrics:
  duration: "about 5 min"
  completed: 2026-12-14
  tasks: 2
  files: 1
---

# Phase 2 Plan 03: Nonce Ownership Guard Summary

An AST test now proves that no module in `src/` (minus `src/web`) or `scripts/` outside `src/execution-coordinator.ts` allocates, increments or invents a nonce, and planted-violation self-tests show the scanner catches each rule it claims.

## What was built

`tests/venue-nonce-ownership.test.ts` defines `scanSource(file, text, options)`, which parses with `ts.createSourceFile` (TSX for `.tsx` names) and reports `{ file, line, rule, text }` findings:

- **(a)** a string, no-substitution template or template span containing `oms_nonces`, `oms_highwater` or `oms_observed_nonces`.
- **(b)** `++`/`--`, or `+=`, `-=`, `+`, `-` where an operand, after unwrapping parentheses, `!`, `as`, `satisfies`, type assertions and the left side of `??`, is an identifier or property access named `/nonce/i`.
- **(c)** a literal containing `nextNonce` or a `.nextNonce()` call, except in the read-only reader `src/lighter-testnet-adapter.ts`.
- **(d)** in the execution set only, a `nonce:` property assignment whose value is not an identifier or a property chain rooted at an identifier. Shorthand `{ nonce }` is allowed.

All rules skip `src/execution-coordinator.ts` unless `ignoreCoordinatorExemption` is set.

Self-tests A-F plant each violation in fake file names and check the exact rule letters, the allowed forms (`{ nonce }`, `{ nonce: request.nonce }`, `{ clientOrderIndex: nonce, nonce: nonce }`, `nonce > 2 ** 48 - 1`), the adapter's reader exemption, and that the same planted block yields no findings in the coordinator but 8 findings in a copy-named file. A seventh test pins the finding shape and 1-based line.

The repo scan `only ExecutionCoordinator allocates nonces` (30 s timeout):

- **File count:** 262 files scanned (assertion `> 150`); the walk is checked to include the coordinator, the testnet adapter and the testnet bridge, and to exclude `src/web/`.
- **Findings dropped by the allowlist:** exactly one, `scripts/lighter-feed-drills.ts:43 (b) nonce - 1` (synthetic `begin_nonce` in a feed-drill book frame). No other findings.
- **Non-vacuity:** scanning the coordinator with the exemption removed yields rule (a) findings (the file has 10 lines naming the nonce tables). Every allowlist entry needs a non-empty reason and must match a live finding, so a stale entry fails.

## Verification

- `bun test tests/venue-nonce-ownership.test.ts`: 8 pass.
- `bun run typecheck`: exit 0.
- `bun test tests/lighter-acceptance-inspection.test.ts tests/venue-observer-pins.test.ts tests/venue-nonce-ownership.test.ts`: 284 pass, 0 fail.
- FROZEN33 shows no diff against 2b6dffd; PINNED_EXTRA shows no diff against ae4f453.

## Commits

| Task | Commit | Message |
|------|--------|---------|
| 1 (RED) | 5c76a1f | test(02-03): add failing self-tests for the nonce-ownership scanner |
| 1 (GREEN) | afa470c | feat(02-03): implement the AST nonce-ownership scanner |
| 2 | 727be6f | test(02-03): scan src and scripts for nonce allocation outside the coordinator |

## Deviations from Plan

**1. [Rule 1 - Test correctness] Self-test B uses `(x.nonce ?? 0) - 1` instead of `x.nonce ?? 0 - 1`.**
- **Found during:** Task 1.
- **Issue:** By operator precedence, `x.nonce ?? 0 - 1` parses as `x.nonce ?? (0 - 1)`, which does no arithmetic on the nonce, so it cannot be a rule (b) case.
- **Fix:** The self-test uses the parenthesized form, which exercises the `??` left-side unwrap the plan describes.
- **Files modified:** tests/venue-nonce-ownership.test.ts. **Commit:** 5c76a1f.

The scanner also unwraps `satisfies` and `<T>` type assertions in addition to the plan's list. This is a small widening of rule (b), so wrapped nonce arithmetic still gets caught.

## TDD Gate Compliance

The RED commit 5c76a1f (7 failing tests against a placeholder `scanSource`) comes before the GREEN commit afa470c (7 pass). No refactor commit was needed.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: tests/venue-nonce-ownership.test.ts
- FOUND: 5c76a1f, afa470c, 727be6f
