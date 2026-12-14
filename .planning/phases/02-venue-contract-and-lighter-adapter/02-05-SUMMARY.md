---
phase: 02-venue-contract-and-lighter-adapter
plan: 05
subsystem: venue-execution
tags: [testnet, lighter, oms, unknown-outcome, tx-hash, tdd, VENUE-04]
requires: []
provides:
  - "src/lighter-testnet-adapter.ts: optional beforeSend(signedTxHash) on submitIoc (3rd arg) and cancelOrder (5th arg); signed-hash match on acceptance; lookupTransaction(txHash) -> TransactionLookup"
  - "Type TransactionLookup = found { txHash, status } | not-found { txHash } | unreadable { txHash }"
  - "src/execution-coordinator.ts: DurableOrder.signedTxHash and optional SendRequest.recordSignedTransaction(txHash)"
affects: [02-09, 02-12]
tech-stack:
  added: []
  patterns: ["durable before effect: signed hash persisted under the lease before sendTx", "bounded reader (#read) that admits a 400 body only when the caller opts in", "opaque venue status integers; only found and not-found are readable"]
key-files:
  created: []
  modified:
    - src/lighter-testnet-adapter.ts
    - tests/lighter-testnet-adapter.test.ts
    - src/execution-coordinator.ts
    - tests/execution-coordinator.test.ts
decisions:
  - "lookupTransaction found requires HTTP 200, body.code 200, exact hash equality and a safe-integer status; HTTP 400 with a non-200 safe-integer code is not-found; every other outcome, including HTTP 200 with a non-200 code, is unreadable"
  - "The adapter checks the signed hash only when beforeSend is supplied, so existing callers and signer results without txHash keep their behavior"
  - "recordSignedTransaction is idempotent for the same hash and refuses a different second hash ('Signed transaction hash already recorded')"
  - "VENUE-04 is not marked complete: plan 02-09 builds the execution client that requires the hook and reconciles unknown orders"
requirements: [VENUE-04]
metrics:
  duration: "about 6 min"
  completed: 2026-12-14
  tasks: 2
  files: 4
---

# Phase 2 Plan 05: Signed-hash hook and transaction lookup Summary

The testnet adapter now hands the signer's `txHash` to a `beforeSend` hook before `sendTx` and can look a transaction up by hash, and the coordinator persists that hash on the durable order under the current lease, so an `unknown` outcome has something to reconcile against.

## What was built

**Adapter (`src/lighter-testnet-adapter.ts`)**
- `submitIoc(order, assertCurrentLease?, beforeSend?)` and `cancelOrder(marketId, orderIndex, nonce, assertCurrentLease?, beforeSend?)`. When `beforeSend` is given, `#submit` requires `signed.txHash` to match `/^[a-zA-Z0-9_-]{1,256}$/`, calls the hook, and only then sends. A missing or invalid hash, or a throwing hook, ends in the existing `'Testnet transaction signing failed'` with no HTTP call. Order of events is fence, sign, hook, fence, fetch.
- After `sendTx`, an accepted body whose `tx_hash` differs from the signed hash is returned as the existing `unknown` submission.
- `#json` now delegates to a private `#read` that returns `{ httpStatus, body }` and accepts an optional `acceptHttpStatus` predicate. Default behavior (throw `'Request failed'` on non-2xx) is unchanged for every existing caller.
- `lookupTransaction(txHash)` issues `GET /api/v1/tx?by=hash&value=<encodeURIComponent(hash)>` against the pinned origin. It throws `'Invalid transaction hash'` before any fetch for a bad hash, never throws after validation, does not take the `#busy` flag, and has no retries. Timeouts, non-JSON, invalid UTF-8, bodies over 2 MiB, hash mismatch, non-integer status and any HTTP status other than 200/400 are `unreadable`.

**Coordinator (`src/execution-coordinator.ts`)**
- `submit()` builds `recordSignedTransaction` next to `assertCurrentLease` and passes it to `adapter.send`. It runs in `this.atomic`: `assertLease(o)`, hash validation (`'Invalid signed transaction hash'`), reload of the order requiring `submitting` with the same fence and lease owner, conflict check, then save. The in-memory order is updated too, so the later acknowledgement save keeps the hash.
- A refused hook throws inside the adapter's `send`, so the order becomes `unknown` through the existing catch path.
- Nonce allocation and all `oms_nonces` / `oms_highwater` queries are untouched (`git diff ae4f453 -- src/execution-coordinator.ts | grep -E "^[+-].*oms_(nonces|highwater)"` prints nothing). A test confirms nonce rows are identical with and without the hook.

Status integers stay opaque: Lighter does not document them, so `found` only means the nonce was consumed and the transaction must never be resent. Real testnet lookup responses are recorded in Phase 17.

## Tasks

| Task | Name | Commits | Files |
| ---- | ---- | ------- | ----- |
| 1 | Adapter signed-hash hook and transaction lookup | 3ed7ecf (RED), cfeb8f0 (GREEN) | src/lighter-testnet-adapter.ts, tests/lighter-testnet-adapter.test.ts |
| 2 | Coordinator recordSignedTransaction hook | aeb5a4b (RED), 52816d9 (GREEN) | src/execution-coordinator.ts, tests/execution-coordinator.test.ts |

## Verification

- `bun test` on lighter-testnet-adapter, testnet-execution-bridge, execution-coordinator, lighter-acceptance-inspection, venue-observer-pins, venue-server-closure and venue-nonce-ownership: 127 pass, 0 fail, 1 skip (pre-existing `skipIf(!rcloneExecutable)` in testnet-execution-bridge).
- `bun run typecheck` clean.
- FROZEN33 has no diff against 2b6dffd; PINNED_EXTRA has no diff against ae4f453.
- `src/server.ts` has 0 references to execution-coordinator, testnet-execution-bridge or lighter-testnet-adapter.
- Host pin `LIGHTER_TESTNET_ORIGIN = 'https://api.testnet.lighter.xyz'` unchanged; tests assert the fake key never appears in captured HTTP.

## Deviations from Plan

**1. [Rule 1 - Bug] Test helper default parameter swallowed the `undefined` txHash case**
- **Found during:** Task 1 GREEN
- **Issue:** The new `hashed(reply, txHash = signedHash)` helper replaced an explicit `undefined` with the default hash, so the "missing txHash" case was actually testing a valid hash.
- **Fix:** The helper takes `{ txHash }` as an options object; `{}` now means no hash.
- **Files modified:** tests/lighter-testnet-adapter.test.ts
- **Commit:** cfeb8f0

## TDD Gate Compliance

RED commits 3ed7ecf and aeb5a4b precede GREEN commits cfeb8f0 and 52816d9. In Task 1 RED, the new "without the hook" regression case passed by design (it pins existing behavior); every behavior case failed.

## Known Stubs

None.

## Self-Check: PASSED
