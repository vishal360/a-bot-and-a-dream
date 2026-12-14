---
phase: 02-venue-contract-and-lighter-adapter
plan: 11
subsystem: server
tags: [venue, server, wiring, lighter, guard]
requires:
  - phase: 02-02
    provides: server closure test (tests/venue-server-closure.test.ts)
  - phase: 02-06
    provides: LIGHTER_MAINNET, guardVenueFetch, guardLighterHosts in src/venue-identity.ts
  - phase: 02-08
    provides: createLighterMainnetVenue in src/venue-lighter.ts
  - phase: 02-10
    provides: new Paper(store, venue) constructor
provides:
  - Server builds one Lighter mainnet venue and passes it to Paper; feed is venue.marketData
  - Pinned LighterMarkets and Operations guarded through constructor injection
  - Static wiring test plus testnet-host refusal behavior test
affects: [02-12]
tech-stack:
  added: []
  patterns:
    - "Pinned modules are guarded by injecting a venue-guarded fetch into their constructors, never by editing them"
key-files:
  created:
    - tests/venue-server-wiring.test.ts
  modified:
    - src/server.ts
key-decisions:
  - "Server Lighter access goes through the mainnet venue; LighterMarkets gets guardVenueFetch(LIGHTER_MAINNET, fetch), Operations gets guardLighterHosts(LIGHTER_MAINNET, fetch)"
  - "The testnet market panel now reports disconnected and Operations.syncLighter for network=testnet is refused; testnet display or account sync is Phase 3 or a feed release"
requirements-completed: [VENUE-01, VENUE-06]
duration: 20min
completed: 2026-12-14
---

# Phase 2 Plan 11: Server Venue Wiring Summary

**The server now builds one Lighter mainnet venue, hands it to Paper and reads market data from `venue.marketData`, and the pinned LighterMarkets and Operations reach Lighter only through venue-guarded fetches passed into their constructors.**

## Performance

- **Duration:** about 20 min
- **Completed:** 2026-12-14
- **Tasks:** 2
- **Files modified:** 2

## Accomplishments

- `src/server.ts`: `createLighterMainnetVenue({ store, request: fetch, stream: {...} })`, `const feed = venue.marketData`, `new Paper(store, venue)`. Fleet, DataEngine and every later `feed` use are unchanged because the variable name stayed.
- `new LighterMarkets(guardVenueFetch(LIGHTER_MAINNET, fetch))`: polling may reach only `https://mainnet.zklighter.elliot.ai`, with `redirect: 'error'`.
- `new Operations(store, new Vault('data/vault.key'), guardLighterHosts(LIGHTER_MAINNET, fetch))`: Lighter-family hosts must be the mainnet origin; Alpaca and Binance pass through with init unchanged.
- `tests/venue-server-wiring.test.ts` (4 tests): static assertions over the construction lines, and a behavior test showing the exact Operations testnet sync URL (`https://testnet.zklighter.elliot.ai/api/v1/account?by=index&value=1`) is refused before the fake is called while `https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT` reaches it.
- `src/lighter.ts` and `src/operations.ts` are not edited (pin guards pass).

## Task Commits

1. **Task 1: Construct the venue in the server and guard pinned consumers** - `0ab4c7e` (feat)
2. **Task 2: Static wiring test and end-to-end run** - `c8e618a` (test)

## Accepted Consequences

- **Testnet market panel:** `LighterMarkets` polls `lighterHosts.testnet` (the undocumented `testnet.zklighter.elliot.ai`) every 10 s. The guard refuses it, so the testnet panel shows `disconnected / quotes may be stale`. This is accepted per CONTEXT. No e2e spec asserts testnet market status.
- **Testnet account sync:** `src/operations.ts` (null-calibration pinned) hard-codes `https://testnet.zklighter.elliot.ai` for `network=testnet`, so `Operations.syncLighter` (`/api/lighter/sync`) for a saved testnet connection now fails with `Venue request origin refused`. That host is undocumented and already failed DNS. Mainnet sync is unaffected. Reading a testnet account through `api.testnet.lighter.xyz` needs an Operations change, which requires a Null calibration run and a protocol pin ledger entry, so a testnet display or testnet account sync belongs to Phase 3 or a feed release.

Dependency grep outputs (Task 1 acceptance):

`grep -rnE "lighter/sync|syncLighter" tests e2e`:
```
tests/operations.test.ts:90:    const pending = o.syncLighter();
tests/operations.test.ts:137:    ... expect((await o.syncLighter()).status).toContain('NOT verified');
tests/operator-session-http.test.ts:18:  'risk/allocation', ..., 'lighter/save', 'lighter/d...   (route-name list for the operator-session gate)
```
Both `tests/operations.test.ts` hits inject their own mock request into `Operations`; `tests/operator-session-http.test.ts` only lists protected route names. No test or e2e spec sends a testnet sync through the server's guarded fetch.

`grep -rnE "network: *'testnet'|network\":\"testnet" e2e`: no output.

## Verification

- `bun run typecheck`: clean.
- `bun test tests/venue-server-closure.test.ts tests/operations.test.ts`: 229 pass, 0 fail.
- `bun test tests/lighter-acceptance-inspection.test.ts tests/venue-observer-pins.test.ts tests/venue-server-closure.test.ts tests/venue-nonce-ownership.test.ts`: 288 pass, 0 fail.
- `bun run check`: 1581 pass, 20 skip, 0 fail across 170 files; Vite build OK.
- `bun run test:e2e`: 26 passed (desktop-edge and mobile-edge), 0 failed, offline fixtures via e2e/market-preload.ts.
- `git diff --exit-code 2b6dffd -- $FROZEN33` and `git diff --exit-code ae4f453 -- $PINNED_EXTRA`: no diff.
- `git diff ae4f453 -- e2e`: empty.
- `grep -cE "execution-coordinator|testnet-execution-bridge|lighter-testnet-adapter|venue-lighter-execution" src/server.ts`: 0; the closure test still passes.

## Requirements

VENUE-01 (Venue contract with capability map) and VENUE-06 (identity is `(restBase, chainId)`) are complete: the contract and identity from 02-06/02-08 are now the only Lighter path in the server process.

## Deviations from Plan

None - plan executed exactly as written.

## Issues Encountered

None.

## Next Phase Readiness

Plan 02-12 can verify the phase end to end; the git-history ancestry test from 02-10 should be run on a full-depth checkout there.

## Self-Check: PASSED

- FOUND: src/server.ts, tests/venue-server-wiring.test.ts
- FOUND: 0ab4c7e, c8e618a
