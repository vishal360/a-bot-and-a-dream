---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: executing
stopped_at: Completed 02-12-PLAN.md
last_updated: "2026-12-14T16:52:00.000Z"
last_activity: 2026-12-14
progress:
  total_phases: 18
  completed_phases: 1
  total_plans: 36
  completed_plans: 36
  percent: 6
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-12-13)

**Core value:** No trade, real or simulated, happens unless a strategy has survived honest, attempt-counted evidence and every trade passes an independent veto and deterministic risk limits.
**Current focus:** Phase 2 — Venue Contract and Lighter Adapter

## Current Position

Phase: 2 (Venue Contract and Lighter Adapter) — EXECUTING
Plan: 12 of 12
Status: Phase 2 executed and verified (12/12 plans; Verify terminal 49337253264 green on attempt 1 at 2cb8062). One live dashboard check is pending in 02-HUMAN-UAT.md; Phase 3 has not started.
Last activity: 2026-12-14

Progress: [██████████] 100% of Phase 2 (12 of 12 plans)

## Performance Metrics

The original sixteen estimates are retained below. Cleanup work and overlapping checks were not timed consistently, so these durations are not an elapsed-time or delivery estimate.

| Plan | Duration | Tasks | Files |
|---|---|---|---|
| Phase 01 P01 | 6min | 2 tasks | 3 files |
| Phase 01 P02 | 15 min | 2 tasks | 5 files |
| Phase 01 P03 | 45min | 2 tasks | 7 files |
| Phase 01 P06 | 10 min | 3 tasks | 10 files |
| Phase 01 P07 | 25 min | 3 tasks | 4 files |
| Phase 01 P04 | 8 min | 2 tasks | 12 files |
| Phase 01 P14 | 13 min | 2 tasks | 10 files |
| Phase 01 P09 | 75min | 2 tasks | 5 files |
| Phase 01 P05 | 40 min | 3 tasks | 8 files |
| Phase 01 P15 | 23 min | 3 tasks | 14 files |
| Phase 01 P08 | 100min | 2 tasks | 6 files |
| Phase 01 P10 | 2min | 0 tasks | 1 files |
| Phase 01 P11 | 2min | 0 tasks | 1 files |
| Phase 01 P16 | 2min | 0 tasks | 1 files |
| Phase 01 P12 | 15min | 2 tasks | 2 files |
| Phase 01 P13 | about 25 min | 2 tasks | 1 files |
| Phase 02 P01 | 10 min | 2 tasks | 4 files |
| Phase 02 P02 | 15 min | 2 tasks | 3 files |
| Phase 02 P03 | 5 min | 2 tasks | 1 files |
| Phase 02 P04 | 5 min | 2 tasks | 2 files |
| Phase 02 P05 | 6 min | 2 tasks | 4 files |
| Phase 02 P06 | 13 min | 2 tasks | 3 files |
| Phase 02 P07 | 15 min | 2 tasks | 2 files |
| Phase 02 P08 | 13 min | 2 tasks | 4 files |
| Phase 02 P09 | 15 min | 2 tasks | 7 files |
| Phase 02 P10 | 25 min | 2 tasks | 3 files |
| Phase 02 P11 | 20 min | 2 tasks | 2 files |
| Phase 02 P12 | about 30 min | 2 tasks | 0 files |

## Accumulated Context

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- [Roadmap]: Order is stabilize, venue interface, market-agnostic core, multi-market data, risk, Stage A v2, model router, agent loop, families, trade chain, deck, phone app, extras, testnet drills, canary readiness.
- [Roadmap]: The provider-neutral model router (AGENT-09, AGENT-10) is Phase 8, before any agent calls a live model in Phase 9. No role is built against one vendor's API.
- [Roadmap]: The regime analyst (STRAT-14) is built first in Phase 10, before the families that filter on it and before the Phase 13 reviewers that use it as context.
- [Roadmap]: VENUE-07 (AccountRules) is mapped to Phase 5 because the risk manager enforces it. EXTRA-01 (weekly report) is mapped to Phase 13 because it reports the Paper proving run. EXTRA-04 (phone strategy controls) is mapped to Phase 15.
- [Roadmap]: v1 ends at canary readiness (Phase 18). The canary is not run.
- [Phase 01]: Research Python env is locked by research/uv.lock (universal, hashed); requirements.txt stays byte-identical because its sha256 is part of engine identities
- [Phase 01]: arch 8.0.0 approved by operator as genuine bashtage/arch after PyPI check
- [Phase 01]: item-43 src/btc-stage-a.ts pin divergence recorded as ledger entry closed-study-engine-moved; closed study plan, PLAN_SHA and receipt chain untouched
- [Phase 01]: Pin audit stays strict: research/test_protocol_pins.py fails on unledgered drift; sourcePins raw bytes, pins/workerSourceLfSha256/sourceLfPins CRLF->LF
- [Phase 01] Server startup refuses plaintext ALGORY_OPERATOR_TOKEN. Launchers pass ALGORY_OPERATOR_TOKEN_SHA256. The frozen ResearchJobs Worker may inherit this digest, which cannot authenticate. Server headers are limited to 256 characters.
- [Phase 01] Local same-origin JSON stops work without a session. Reset, enabling, orders, cancellations and risk changes stay protected. Halt leaves existing positions open.
- [Phase 01] Windows CI keeps default TEMP. Bun test preloads canonicalize scratch paths in the root and workbench suites.
- [Phase 01]: ALGORY_VERIFY_REAL_BTC_WORKER stays unset in Phase 1 CI; null calibration covers the real worker
- [Phase 01]: Stage A null-calibration plan pre-registered in its own commit (ec0316b), LF sha256 0aee8d2d...e1b pinned as PLAN_LF_SHA256; harness refuses any other plan bytes
- [Phase 01]: Null calibration costs about 11.3 s per family serial on Windows; the full 600-family run (~113 min) exceeds 10 min, so per the plan the CI job is path-triggered, nightly and manual, not a required check
- [Phase 01]: Browser stores the operator token in sessionStorage only when it is base64url of 43-512 chars; any #operator= fragment is stripped even when rejected
- [Phase 01]: Static POST guard in tests/web-operator-session.test.ts accepts only fetch( or api( callees for method: 'POST', so a new wrapper fails until reviewed
- [Phase 01]: e2e operator token is randomBytes(32) base64url minted once per Playwright worker; servers restarted within a spec reuse it
- [Phase 01]: Foreign-Origin 403 e2e requests also carry the operator header so they keep testing the Origin gate
- [Phase 01]: Stage A null calibration: no gate change; base gate false passes iid 0/200, dependent-residual 0/200, volatility-regimes 1/200 (limit 10/200); plans 01-10 and 01-11 not needed
- [Phase 01]: Null-calibration CI cadence is path-filtered-nightly: measured summed compute 8,406,495 ms (140 min) exceeds the pre-registered 10-minute rule
- [Phase 01]: The 14.5-17.5% figure is the item-43 worker stress study, not the production gate; production bootstrap SD ratios are 0.555-1.017, but the two-lane conjunction and cost-5 drag keep the family false-pass rate low
- [Phase 01]: A3 failed on the operator desktop: Brave launched by Start-Process (ShellExecute) dropped the #operator= fragment, so plan 01-15's ?bootstrap= fallback is triggered and STAB-08 stays open
- [Phase 01]: Read-OperatorToken returns the launcher token only for the recorded live PID with matching start ticks that owns the listener on the port
- [Phase 01]: Bootstrap fallback (01-15): launchers open a one-time 60 s ?bootstrap= code minted with the operator token in a header; the page strips it and exchanges it once for a browser token; no #operator= URL is ever opened
- [Phase 01] Bootstrap codes never verify as operator tokens. If the launcher gets no valid code, it opens the plain URL for viewing and emergency stops.
- [Phase 01]: Operator desktop check of the bootstrap flow passed 2026-12-13 (Brave via ShellExecute, port 3001); STAB-08 closed
- [Phase 01]: CI check names for branch protection are suites (ubuntu-latest), suites (windows-latest) and secret-scan (first green run 49044635248 at dbac4d6)
- [Phase 01]: Candle-recorder Windows flake fixed in the recorder: bounded win32 EPERM/EACCES/EBUSY retry of the atomic heartbeat rename onto a regular file, failing closed after 3 s
- [Phase 01]: Launcher test drops the pwsh 7 PSModulePath for its powershell.exe children, matching how Dashboard.cmd runs
- [Phase 01]: Plan 01-10 not triggered (decision: no-gate-change): no calibrated gate is built; base gate false passes 0/200, 0/200, 1/200 against the pre-registered limit of 10/200 — Pre-registered branch rule in 01-10; decision file sha256 084a6ed2ef25901f337ac9f970eb0f0096b2226824d998dea52d43deb3715003
- [Phase 01]: Plan 01-11 not triggered (decision: no-gate-change): Stage A runner not rewired, engine identity unchanged, so no frozen-plan inventory or operator approval is needed — gateInForce.gate is base in research/stage_a_null_calibration_decision.json (sha256 084a6ed2...3715003)
- [Phase 01]: Plan 01-16 not triggered (decision: no-gate-change): workbench evidence, brief and review readers unchanged; runner writes no calibration block — gateInForce.gate is base and 01-11 was skipped
- [Phase 01]: Null calibration runs as 12 shards (ceil(8,406,495 ms / 8 min) = 18, capped at 12); first CI run wall 4.2 min, summed computeMs 2,330,249 ms
- [Phase 01]: Null calibration is not a required check (path-filtered-nightly); regressions fail the matching push/PR run and the nightly run
- [Phase 01]: Stage A base-gate null result reproduces across OS: all 600 Linux CI rows (run 49047718086) equal the Windows measurement rows
- [Phase 01]: Phase 01: main requires secret-scan, suites (ubuntu-latest) and suites (windows-latest) (app 15368); strict false so a solo operator is never forced to rebase
- [Phase 01]: Phase 01: branch protection keeps enforce_admins false per the operator; admins can push directly and override a blocked merge; force pushes and deletion of main are blocked
- [Phase 01]: Phase 01: null-calibration is not a required check because its path filter would leave it pending forever on unrelated PRs
- [Phase 02]: VENUE-03 golden pinned at 8811329 from unmodified src/paper.ts (recordedAtCommit 642bbab); rest abf79ad0..2963, restart 54cd01ab..d332, stream 2d40c11e..ab60; digest is sha256 of canonicalJson bytes; only state.ingestionHash excluded
- [Phase 02]: Golden canonical dump orders state rows by key (INSERT OR REPLACE moves rowids); other tables by rowid
- [Phase 02]: Phase 2 02-02: observer pins generated by hashAcceptanceSources at befc69f; server closure 96 files (sourceClosure) / 95 (preProcessFile); one exact data: URL exemption in archived-auction-fixture.ts
- [Phase 02]: Nonce-ownership AST scan (tests/venue-nonce-ownership.test.ts) covers 262 files in src (minus src/web) and scripts; only allowlisted finding is scripts/lighter-feed-drills.ts:43 rule (b)
- [Phase 02]: Nonce rule (d) execution set: src/lighter-testnet-adapter.ts, src/testnet-execution-bridge.ts, top-level src/venue-*.ts; nonce properties there must be pass-through identifiers
- [Phase 02]: src/venue-precision.ts is BigInt-only; INSTRUMENT_MAX_AGE_MS = 120_000 mirrors Paper's metadata bound; scaleQuantityAtoms refuses fractions above 1 so reductions never grow
- [Phase 02]: parseLighterInstrument treats any is_frozen other than undefined or false as frozen (market-inactive); VENUE-05 stays open until Fleet adopts the module in 02-07
- [Phase 02]: 02-05 lookupTransaction: found needs HTTP 200, code 200, exact hash and a safe-integer status; HTTP 400 with a non-200 integer code is not-found; everything else is unreadable; status integers stay opaque
- [Phase 02]: 02-05 recordSignedTransaction runs under assertLease, is idempotent for the same hash and refuses a different second hash; VENUE-04 stays open until 02-09 requires the hook
- [Phase 02]: 02-06 identity is the exact (restBase, chainId) pair: (mainnet.zklighter.elliot.ai, 304) and (api.testnet.lighter.xyz, 300); guardLighterHosts strips trailing hostname dots before the Lighter-family check, and both guards refuse unparseable input and read Request.url
- [Phase 02]: 02-06 src/venue.ts is types-only with structural execution shapes; only marketData may be null in VenueCapabilityMap (type-level test); VENUE-01 and VENUE-06 stay open until 02-08/02-10..02-12 implement and wire them
- [Phase 02]: 02-07 Fleet sizes through src/venue-precision.ts (budgetQuantityAtoms, scaleQuantityAtoms, roundOrder); budget 57 at ask 100 now sizes 0.57 instead of 0.5699, never above budget; precision refusal skips as market-metadata; reason codes unchanged; VENUE-05 complete
- [Phase 02]: 02-07 Fleet adds no metadata freshness check; Paper re-checks metadata age (120 s) before any order executes
- [Phase 02]: 02-08 LighterVenue (src/venue-lighter.ts) composes pinned modules by reference; frozen capability maps (mainnet execution false, testnet marketData/funding/paperFill false); rest.get passes restBase + path and the caller's init unchanged
- [Phase 02]: 02-08 committed the public testnet orderBookDetails body as tests/fixtures/lighter-testnet-orderbookdetails-8b090afd.body (public metadata, not a WebSocket capture; no CR/LF so .gitattributes unchanged)
- [Phase 02]: 02-08 instruments.parse applies the Phase 2 market scope (mainnet 1, testnet 4096) before the row lookup; VENUE-02 complete, VENUE-09 stays open until 02-09 adds execution conformance
- [Phase 02]: 02-09 src/venue-lighter-execution.ts attaches the testnet execution client; unknown outcomes force a lookup by signed hash before any submit, seeded from ExecutionCoordinator.unresolvedSignedTransactions() (read-only) so restarts look up first; openings blocked while unresolved, reductions allowed
- [Phase 02]: 02-09 local refusals (gate-blocked opening, precision change, stale instrument, out-of-scope symbol, missing hook) throw before signing; orders are never resized; signing adapter takes (binding, venue) via LighterExecutionVenue.executionBinding; VENUE-04 and VENUE-09 complete
- [Phase 02]: 02-10 Paper takes a PaperVenue; legacy new Paper(store, request, stream?) builds lighterPaperVenue internally; new Paper(store, venue) requires assertPaperVenue and refuses a separate stream; venue resolved before any store write
- [Phase 02]: 02-10 venue and legacy arms reproduce the golden byte for byte (rest abf79ad0..2963, restart 54cd01ab..d332, stream 2d40c11e..ab60); G 8811329 is an ancestor of first Paper edit P 4bf4613; VENUE-03 complete, VENUE-01 open until 02-11
- [Phase 02]: 02-10 git-history ancestry test skips on shallow checkouts (root CI suites job is depth 1); it runs locally and in 02-12
- [Phase 02]: 02-11 server builds one mainnet venue (createLighterMainnetVenue), new Paper(store, venue), feed = venue.marketData; LighterMarkets gets guardVenueFetch(LIGHTER_MAINNET, fetch), Operations gets guardLighterHosts(LIGHTER_MAINNET, fetch); pinned files unedited; VENUE-01 and VENUE-06 complete
- [Phase 02]: 02-11 accepted: testnet market panel reports disconnected and Operations.syncLighter for network=testnet is refused (pinned operations.ts hard-codes the undocumented testnet.zklighter.elliot.ai); testnet display or account sync is Phase 3 or a feed release
- [Phase 02]: 02-12 Phase 2 head 2cb8062 (with review fixes d150345..80252bd) fast-forwarded to main after clean full-history gitleaks (251 commits); Verify terminal run 49337253264 passed on attempt 1 (ubuntu 6m38s, windows 10m23s, secret-scan 9s; Edge 26/26 both); Null calibration not triggered

### Pending Todos

Keep Phase 1 open. Review the outstanding items in 01-VERIFICATION.md. Pause after Phase 1 for operator feedback.

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 261214-x15 | Fix dashboard freeze: archive retention re-hashed ~24 GB every 10 s once data/archive passed its 8 GiB cap; startup index check now runs in background batches | 2026-12-14 | 44a3697, da47ea2 | [261214-x15](./quick/261214-x15-fix-archive-retention-freeze/) |

### Blockers/Concerns

- Phase 3: standalone research scripts (record-btc-archive, fetch-lighter-btc-candles, funding observers, testnet metadata check, verify-lighter-stream, feed drills) still read Lighter directly. Route them through the venue with VENUE-08; scripts/accept-lighter.ts is observer-pinned and stays as is.
- Archive retention: data/archive is 8.6 GB, over its 8 GiB cap, and cannot be pruned until an offsite independent-copy verifier is configured or old archives are moved manually. Retention is reported as blocked; it no longer freezes the server (quick 261214-x15).
- Phase 2 live check: confirm the dashboard against live mainnet data (02-HUMAN-UAT.md). The testnet markets panel and testnet account sync are refused by design until a venue-based testnet read exists.
- The registered calibration supports no gate change. The operator accepted digest isolation for the frozen Worker. Unsigned local emergency stops passed both Edge projects. Follow plan 01-24 for the exact hosted verification records.
- Phase 4: depth evidence only accumulates in real time and no 25-hour continuous qualified depth window exists. Start the recorder early.
- Phase 11: the order-book family may not have enough qualified continuous depth within the milestone. Lighter spot and collateral rules for funding carry are unverified.
- Phase 13: no evidence yet that any family has an edge. Three survivors may not be reachable. Gates must not be lowered to hit the count.
- Phase 8: about $10/month buys roughly 490 `gemini-3.8-flash` calls after 2027-01-01. Confirm how Pro credits are drawn.
- Research flags (run research before planning): Phases 2, 3, 5, 7, 11, 17.

## Deferred Items

Items acknowledged and carried forward from previous milestone close:

| Category | Item | Status | Deferred At |
|----------|------|--------|-------------|
| *(none)* | | | |

## Session Continuity

Last session: 2026-12-14T16:52:00.000Z
Stopped at: Completed 02-12-PLAN.md
Resume file: None
