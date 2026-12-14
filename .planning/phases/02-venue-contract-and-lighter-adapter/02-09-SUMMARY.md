---
phase: 02-venue-contract-and-lighter-adapter
plan: 09
subsystem: venue
tags: [venue, lighter, testnet, execution, nonce, unknown-outcome, conformance, tdd, VENUE-04, VENUE-09]
requires:
  - "02-03: tests/venue-nonce-ownership.test.ts (AST nonce guard over src/venue-*.ts)"
  - "02-05: LighterTestnetAdapter.submitIoc(..., beforeSend) and lookupTransaction; SendRequest.recordSignedTransaction; DurableOrder.signedTxHash"
  - "02-08: src/venue-lighter.ts (createLighterTestnetVenue, LIGHTER_CAPABILITIES), tests/fixtures/venue-conformance.ts"
provides:
  - "src/venue-lighter-execution.ts: attachLighterExecution, createLighterVenueSigningAdapter, types LighterExecutionVenue, LighterExecutionOptions, UnresolvedSignedTransaction, gate reason constants"
  - "src/execution-coordinator.ts: read-only ExecutionCoordinator.unresolvedSignedTransactions()"
  - "tests/fixtures/lighter-execution.ts: executionHarness (fake signer, scripted fetch, shared event log), reply bodies, lookupUrl, testnetInstrument"
  - "tests/fixtures/venue-conformance.ts: VenueFixtures.execution (ExecutionFixture) and five execution checks"
affects: [02-10, 02-11, 02-12]
tech-stack:
  added: []
  patterns:
    - "Lookup-before-submit gate: unresolved unknowns (seeded from durable coordinator state on every submit) are looked up by signed hash before anything else; the order itself stays blocked until found, and openings stay blocked while any entry remains"
    - "Nonce pass-through: clientOrderIndex and nonce are both request.nonce; the module never reads or derives a nonce"
    - "Refuse, never resize: roundOrder must not change the coordinator's quantity or worst price (floor equals ceil at the instrument decimals)"
key-files:
  created:
    - src/venue-lighter-execution.ts
    - tests/venue-lighter-execution.test.ts
    - tests/fixtures/lighter-execution.ts
  modified:
    - src/execution-coordinator.ts
    - tests/execution-coordinator.test.ts
    - tests/fixtures/venue-conformance.ts
    - tests/venue-lighter-conformance.test.ts
decisions:
  - "Local refusals (gate-blocked opening for another order, precision, stale or mismatched instrument, out-of-scope symbol, missing hook) throw before signing; resubmitting a gated order itself returns { status: 'unknown' } with the gate reason, as the plan specifies"
  - "attachLighterExecution returns LighterExecutionVenue (Venue plus a frozen executionBinding of accountIndex, keyIndex and instruments) so createLighterVenueSigningAdapter(binding, venue) can run the bridge's account/key/chain checks with the plan's two-argument signature"
  - "A found lookup is remembered per client ID for the life of the client instance: the order keeps returning 'Transaction found; nonce consumed; ...' and is never resent, while a new instance looks it up again because the durable order stays 'unknown' until coordinator reconciliation"
  - "Attaching twice is refused ('Execution client already attached'), and the client refuses concurrent submitIoc calls, so the gate cannot be bypassed by a parallel call"
  - "The signing adapter also refuses a SendRequest whose nonce differs from the durable order nonce"
requirements: [VENUE-04, VENUE-09]
metrics:
  duration: "about 15 min"
  completed: 2026-12-14
  tasks: 2
  files: 7
---

# Phase 2 Plan 09: Lighter testnet execution client and execution conformance Summary

`src/venue-lighter-execution.ts` attaches an optional chain-300 execution client to the testnet venue. The client returns explicit accepted, rejected or unknown outcomes. Before any later submit it looks up every unresolved unknown by its signed hash, seeded from `ExecutionCoordinator` state so a restart cannot skip the lookup. It passes the coordinator's nonce to the signer unchanged. The conformance suite now checks execution behavior for any venue that declares it.

Base commit before this plan (B): `2f0ce43`.

## What was built

**Task 1: execution client and coordinator signing adapter** (`1b9ba34` RED, `e8b3a3a` GREEN)
- `attachLighterExecution(venue, { adapter, instruments, now, unresolved })` refuses unless `capabilities.execution === true` (mainnet throws `Venue capability execution not declared for https://mainnet.zklighter.elliot.ai#304`). It also requires the adapter's pinned origin and chain 300, validates each instrument with `assertTestnetMarketBinding` at the signing decimals (market 1 refused, BTC must be 4096 at 5/1), and returns a frozen venue. On that venue `capability('execution')` is the client and every other capability delegates to the base venue.
- `submitIoc`: checks the hooks, reads `unresolved()`, looks up every gated hash, then refuses or proceeds. After that it checks the instrument (in scope, fresh within `INSTRUMENT_MAX_AGE_MS`, signing decimals equal supported), runs `roundOrder` and refuses any value rounding would change. It then signs with `clientOrderIndex: request.nonce, nonce: request.nonce` and records the hash through `recordSignedTransaction` before `/api/v1/sendTx`. An unknown outcome with a signed hash enters the gate.
- Gate reasons: `Unknown outcome unresolved; lookup did not find the transaction` (not-found or unreadable), `Transaction found; nonce consumed; reconcile through ExecutionCoordinator evidence`, and `Unknown outcome has no signed hash; reconcile through ExecutionCoordinator evidence` (no lookup possible). Reduce-only orders for other client IDs proceed after the lookups, matching the coordinator rule that an unknown blocks openings and not reductions.
- `createLighterVenueSigningAdapter(binding, venue)` mirrors the bridge: binding checks, mixed-scale refusal, `decimal()` conversion at the signing decimals, `nonce: request.nonce`. It requires the hook (`Signed transaction hook required`). Accepted becomes `{ accepted: true, transactionId: txHash }`. Rejected and unknown throw.
- `ExecutionCoordinator.unresolvedSignedTransactions()` lists bound-account orders in `unknown`, plus `submitting` orders whose lease is gone or expired, as `{ clientId, signedTxHash | null, reduceOnly }`. It runs SELECT queries only. The test compares `oms_orders`, `oms_nonces`, `oms_highwater` and `oms_leases` rows before and after the call, including during a live send.
- Tests cover a real coordinator on a mkdtemp DB: a sendTx timeout leaves the order `unknown` with `signedTxHash` `0xsignedhash01`, and the client's next call is `GET /api/v1/tx?by=hash&value=0xsignedhash01`. In the restart test, a new coordinator and client over the same DB make that lookup as their first HTTP call, send nothing and refuse an opening. A third instance looks up a transaction that the second instance had already seen found.

**Task 2: execution section of the conformance suite** (`5e9246e`)
- `VenueFixtures.execution` (`ExecutionFixture`: `scripted(replies)`, a valid order, venue reply bodies, `signedHash(n)`, `lookupUrl`, `outOfScope`). When it is present, `venueConformance` registers five checks: outcome mapping, lookup as the next HTTP call after an unknown with no send before it, exact signer nonces, hook before send, and out-of-scope refusal before signing or sending. When execution is declared but the fixture is absent, the existing check that `capability('execution')` throws the 'not attached' message still applies.
- Third Lighter run, `LighterVenue testnet with execution`, uses `attachLighterExecution` with the recorded testnet `orderBookDetails` body parsed through the venue's instruments at a fixed now. It passes all 11 generic checks and the 6 execution tests. The plan 02-08 runs are unchanged, and the file contains 4 `venueConformance(` calls.

## Verification

- `bun test tests/venue-lighter-execution.test.ts tests/venue-lighter-conformance.test.ts tests/execution-coordinator.test.ts tests/lighter-testnet-adapter.test.ts tests/testnet-execution-bridge.test.ts`: all pass. `bun run typecheck` is clean.
- `tests/venue-nonce-ownership.test.ts` passes with `src/venue-lighter-execution.ts` scanned and no new allowlist entry. `tests/venue-server-closure.test.ts` passes. `grep -cE "execution-coordinator|testnet-execution-bridge|lighter-testnet-adapter|venue-lighter-execution" src/server.ts` prints 0.
- `grep -c nextNonce` and `grep -c "console\."` on `src/venue-lighter-execution.ts` both print 0. `git diff 2f0ce43 -- src/execution-coordinator.ts | grep -E "^\+.*(INSERT|UPDATE|DELETE|oms_nonces|oms_highwater)"` prints nothing.
- FROZEN33 shows no diff against `2b6dffd`, and PINNED_EXTRA shows no diff against `ae4f453`.
- The fake key `FAKE_TEST_KEY_NEVER_REAL` does not appear in any captured URL or body.
- Full root suite (`bun test ./tests`): 1572 pass, 20 skip, 0 fail across 169 files (previously 1532 pass, 20 skip). `tests/venue-observer-pins.test.ts` and `tests/paper-venue-golden.test.ts` stay green.

## Notes

- Inside `ExecutionCoordinator`, a rejected outcome still becomes `unknown`. The signing adapter throws on rejection, and the coordinator fails closed on any adapter error. This is existing behavior. The gate then looks that order up on the next submit.
- Lookup responses in these tests are synthetic fixtures. Real testnet lookup responses get recorded in Phase 17.

## Deviations from Plan

1. **[Rule 3 - Blocking] Shared test fakes in `tests/fixtures/lighter-execution.ts`** (not in `files_modified`). The conformance run in Task 2 needs the same fake signer and scripted fetch as the Task 1 tests, and importing a test file would register its tests twice. Commits `1b9ba34`, `5e9246e`.
2. **[Rule 2 - Critical] `LighterExecutionVenue.executionBinding`.** `createLighterVenueSigningAdapter(binding, venue)` cannot check the account and key binding or convert atoms to decimals without the account index, key index and instruments. The attached venue exposes them frozen, which keeps the plan's two-argument signature. Commit `e8b3a3a`.
3. **[Rule 2 - Critical] Extra refusals:** a second attachment, concurrent `submitIoc` calls, and a `SendRequest.nonce` that differs from the durable order nonce. Each one closes a path around the gate or around coordinator-owned nonces. Commit `e8b3a3a`.

## Known Stubs

None.

## Self-Check: PASSED
