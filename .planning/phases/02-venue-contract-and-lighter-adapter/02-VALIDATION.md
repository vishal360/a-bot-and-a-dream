---
phase: 2
slug: venue-contract-and-lighter-adapter
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-12-14
---

# Phase 2 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `bun:test` (Bun 1.4.4); Python `unittest` for pin audits |
| **Config file** | none (`package.json` script `test: bun test ./tests`; `tsconfig.json`; `bunfig.toml` preload) |
| **Quick run command** | `bun test tests/venue-*.test.ts tests/paper-venue-golden.test.ts tests/paper-parity-fixture.test.ts && bun run typecheck` |
| **Full suite command** | `bun run check`, then `uv run --project research --locked --no-sync python -B -m unittest discover -s research -p 'test_*.py'`, then `git diff --exit-code 2b6dffd -- <33 frozen paths>` |
| **Estimated runtime** | quick ~30 s; full ~6 min |

---

## Sampling Rate

- **After every task commit:** Run the quick run command
- **After every plan wave:** Run `bun test ./tests` plus the Python pin audits (`research/test_protocol_pins.py`, `research/test_null_calibration_sources.py`)
- **Before `/gsd:verify-work`:** Full suite must be green, frozen-path diff empty, and the golden commit must precede the first `src/paper.ts` change
- **Max feedback latency:** 60 seconds

---

## Per-Task Verification Map

Task IDs are filled in by the planner. Each row maps one requirement to its automated check.

| Requirement | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|-------------|-----------------|-----------|-------------------|-------------|--------|
| VENUE-01 | Capability map declared; undeclared capability refused; `src/paper.ts` has no direct `./lighter*` host imports | unit + static | `bun test tests/venue-lighter-conformance.test.ts tests/venue-identity.test.ts` | ❌ W0/W1 | ⬜ pending |
| VENUE-02 | 18 observer files equal the committed manifest; null-calibration supplement unchanged | static | `bun test tests/venue-observer-pins.test.ts` and `research/test_protocol_pins.py` | ❌ W0 | ⬜ pending |
| VENUE-03 | Golden ledger sha equal for the legacy-recorded golden and the venue path (plain and restart) | integration | `bun test tests/paper-venue-golden.test.ts` | ❌ W0 | ⬜ pending |
| VENUE-04 | accepted/rejected/unknown mapping; lookup precedes any retry; signed hash stored before send; nonce allocation only in ExecutionCoordinator | unit + static | `bun test tests/venue-lighter-execution.test.ts tests/venue-nonce-ownership.test.ts` | ❌ | ⬜ pending |
| VENUE-04 (server isolation) | `src/server.ts` import closure excludes coordinator, bridge, testnet adapter and venue execution module | static | `bun test tests/venue-server-closure.test.ts` | ❌ W0 | ⬜ pending |
| VENUE-05 | Size floors; buy limit floors; sell limit ceils; min base/quote refusal; missing/stale metadata refusal; Fleet uses venue precision | unit | `bun test tests/venue-precision.test.ts tests/fleet.test.ts` | ❌ / ✅ | ⬜ pending |
| VENUE-06 | Mismatched (restBase, chainId) pairs throw, including the old testnet host and chain 300 with the mainnet base | unit | `bun test tests/venue-identity.test.ts` | ❌ | ⬜ pending |
| VENUE-09 | Reusable conformance suite passes for mainnet and testnet `LighterVenue` from recorded fixtures | conformance | `bun test tests/venue-lighter-conformance.test.ts` | ❌ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `tests/fixtures/paper-ledger-canonical.ts`, `tests/fixtures/paper-golden-driver.ts`, `tests/fixtures/paper-venue-golden.json`, `tests/paper-venue-golden.test.ts` (VENUE-03), committed before any `src/paper.ts` edit
- [ ] `tests/fixtures/observer-pins.json`, `tests/venue-observer-pins.test.ts` (VENUE-02)
- [ ] `tests/venue-server-closure.test.ts` (server isolation)
- [ ] `tests/venue-nonce-ownership.test.ts` with a scanner self-test (VENUE-04)

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Real testnet transaction lookup responses | VENUE-04 | Needs an operator testnet account and signer (Phase 17) | Record live `/api/v1/tx` responses as fixtures during Phase 17 drills |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 60s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
