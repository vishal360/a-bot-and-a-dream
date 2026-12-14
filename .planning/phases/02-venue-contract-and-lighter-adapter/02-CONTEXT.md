# Phase 2: Venue Contract and Lighter Adapter - Context

**Gathered:** 2026-12-14
**Status:** Ready for planning

<domain>
## Phase Boundary

All Lighter access goes through one `Venue` contract. `LighterVenue` is its first implementation, and BTC Paper behaves exactly as before. Requirements: VENUE-01, VENUE-02, VENUE-03, VENUE-04, VENUE-05, VENUE-06, VENUE-09. Generalizing to ETH and SOL (VENUE-08) is Phase 3. `AccountRules` enforcement (VENUE-07) is Phase 5. No mainnet signing or order path is added.

</domain>

<decisions>
## Implementation Decisions

### Contract shape
- Paper receives a `Venue` object in place of its direct `lighter*` imports. `src/server.ts` constructs `LighterVenue` and passes it in. `paper.ts` is not a pinned file and may change. The 18 observer-pinned files may not change.
- Execution lives in a separate optional module (for example `src/venue-lighter-execution.ts`). The server never imports it, so `src/server.ts` still never imports `ExecutionCoordinator`, the testnet bridge or the testnet adapter, directly or transitively. Add a test for the transitive import closure.
- The capability map is fixed per venue and network, for example `execution: false` on mainnet. A call to an undeclared capability is refused.
- Scope is BTC on Lighter market 1 only. Making shared modules market-agnostic is Phase 3.

### Parity proof
- Before any Paper edit, record a golden ledger from the current code: a sha256 over the canonical serialization of the Paper SQLite tables after a fixed BTC replay. Commit it as a pinned fixture. The venue path must reproduce it byte for byte.
- Replay inputs are the existing offline BTC parity fixture (`src/paper-parity-fixture.ts`) plus one recorded capture already in the repository. There is no live network.
- `LighterVenue` composes the pinned `lighter-*.ts` files without editing them. A test re-checks the 18 pinned hashes.

### Execution and identity
- Venue identity is `(restBase, chainId)`. Only mainnet (`https://mainnet.zklighter.elliot.ai`, 304) and testnet (300) pairs are valid. A mismatched pair throws at construction.
- The code uses two testnet hosts: `testnet.zklighter.elliot.ai` in `src/lighter.ts` and `src/operations.ts`, and `api.testnet.lighter.xyz` in `src/lighter-testnet-adapter.ts`. Research must check Lighter's documentation and pin one host for chain 300. The other is refused unless the documentation confirms it.
- An `unknown` outcome triggers a transaction lookup (by hash or nonce) before any retry. The order stays blocked until the lookup resolves it.
- An AST test proves no module outside `ExecutionCoordinator` allocates or increments nonces.

### Precision and rounding
- Size rounds down, toward zero, to the size decimals.
- Prices round conservatively: buy limits down, sell limits up. An order never pays more than intended.
- Orders below the venue's minimum base or quote amount are rejected with a reason and never enlarged.
- Missing or stale metadata refuses the order (fail closed). Use integer or string-decimal math only, with no float rounding.

### Resolved after research (2026-12-14, Claude's discretion per the operator's "don't ask" instruction)
- **Replay inputs.** No raw WebSocket capture is tracked in git. Do not copy git-ignored `data/archive` captures into the repository. The parity golden uses the offline REST fixture (`BTC_FIXTURE_*`), replayed on a frozen clock by a new deterministic driver, plus the scripted stream frames already committed in `tests/paper-stream.test.ts` for the stream-mode arm. State this substitution in the plan and summary.
- **Testnet host.** Pin `https://api.testnet.lighter.xyz` for chain 300 (docs.lighter.xyz). Refuse `testnet.zklighter.elliot.ai`, which is undocumented and already fails DNS. The testnet panel in the pinned `LighterMarkets` will show disconnected. Accept this and record it in the summary.
- **Signed transaction hash.** Before `sendTx`, the coordinator records the signed `txHash` durably through a hook on the send request (for example `recordSignedTransaction`), so an `unknown` outcome always has a hash to look up. Do not keep a separate journal in the execution module.
- **Transaction status codes.** Lighter does not document them. Treat statuses other than found or not found as opaque and keep the order blocked. Record real testnet responses in the operator-run testnet phase (17).
- **Calibration pin set.** Do not edit any file in `research/stage_a_null_calibration_source_pins.json` (this includes `src/operations.ts`, `src/lighter-fee-schedule.ts`, `src/paper-fee-matching.ts`, `src/paper-funding.ts`, `src/paper-ledger.ts`, `src/paper-ioc-budget.ts` and `src/fee-rate.ts`), or any of the 18 observer files. Cover them through injection, for example a venue-guarded `fetch` passed to `LighterMarkets` and `Operations`.
- **Observer pin manifest.** Commit `tests/fixtures/observer-pins.json`, generated with `hashAcceptanceSources` at the phase base, and test against it.
- **Fleet rounding.** Exact integer flooring may size an order one atom larger than the old float floor. It never exceeds the budget. This is accepted under the no-float decision, and a dedicated Fleet test covers it.

### Claude's Discretion
- File names, type names and the exact module split, within the boundaries above.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/lighter.ts` (pinned): `lighterHosts`, `LighterMarkets` (orderBookDetails polling).
- `src/lighter-stream.ts`, `lighter-book.ts`, `lighter-stats.ts`, `lighter-trades.ts`, `lighter-evidence.ts` (pinned): WebSocket books, stats, trades and capture evidence.
- `src/lighter-fee-schedule.ts`, `src/paper-fee-matching.ts`, `src/fee-rate.ts`: fee schedule and IOC fill matching, which form the Paper fill model.
- `src/lighter-testnet-adapter.ts`, `src/testnet-execution-bridge.ts`: chain 300 transport returning accepted, rejected or unknown. Nonces are passed in by the caller.
- `src/execution-coordinator.ts`: `VenueSigningAdapter`, `AccountBinding`, durable `oms_nonces`.
- `src/paper-parity-fixture.ts`, `src/paper-parity-paper.ts`, `tests/paper-parity*.test.ts`: offline BTC Paper replay harness.

### Established Patterns
- Constructor injection of `Store`, `fetch` and the feed, so tests can substitute them.
- Integer money (BigInt atoms and micros). Schema-versioned, sha256-pinned evidence.
- Guards fail closed and return verdicts with reasons. Boundaries validate and throw specific errors.

### Integration Points
- `src/paper.ts` imports `lighterHosts` and `LighterStream`, and uses `/api/v1/orderBookDetails` via `lighterHosts.mainnet` (line ~382).
- `src/server.ts` constructs `LighterMarkets`, `LighterStream` and `Paper`.
- `src/fleet.ts:276-297` applies the size decimals and the minimum base and quote amounts itself. This should come from the venue metadata.
- `src/lighter-funding-bundle.ts` imports `src/lighter.ts`.

</code_context>

<specifics>
## Specific Ideas

- Build our own TypeScript interface. Do not adopt CCXT or a community Lighter SDK, because they own nonces and retries that the coordinator must own (roadmap handoff note).
- The interface should later fit Bybit, another DEX and prop-firm adapters (V2-VENUE-01..04).

</specifics>

<deferred>
## Deferred Ideas

- ETH and SOL support and the classification of BTC-hard-coded modules (VENUE-08): Phase 3.
- `AccountRules` enforcement (VENUE-07): Phase 5.

</deferred>
