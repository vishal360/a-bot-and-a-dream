---
phase: 02-venue-contract-and-lighter-adapter
plan: 01
subsystem: paper-parity
tags: [paper, golden, parity, venue, tests]
requires: []
provides:
  - "tests/fixtures/paper-ledger-canonical.ts: canonicalPaperLedger(store), canonicalPaperLedgerBytes(store)"
  - "tests/fixtures/paper-golden-driver.ts: runPaperGolden(arm, makePaper), legacyPaper, PaperFactory"
  - "tests/fixtures/paper-venue-golden.json: pinned sha256 and row counts for rest, restart, stream"
affects: [02-10]
tech-stack:
  added: []
  patterns: ["frozen clock via bun:test setSystemTime", "counter UUIDs via spyOn(crypto, 'randomUUID')", "Paper construction through an injected factory"]
key-files:
  created:
    - tests/fixtures/paper-ledger-canonical.ts
    - tests/fixtures/paper-golden-driver.ts
    - tests/fixtures/paper-venue-golden.json
    - tests/paper-venue-golden.test.ts
  modified: []
decisions:
  - "VENUE-03 golden pinned at 8811329 from unmodified src/paper.ts (recordedAtCommit 642bbab); digest is sha256 of the UTF-8 canonicalJson bytes"
  - "Golden state rows are ordered by key, not rowid, so a refactor that reorders state writes without changing values keeps the golden"
  - "Only state.ingestionHash is excluded from the golden (Operations-owned random bytes); no other nondeterminism needed stubbing beyond the frozen clock and counter UUIDs"
requirements: [VENUE-03]
metrics:
  duration: "about 10 min"
  completed: 2026-12-14
  tasks: 2
  files: 4
---

# Phase 2 Plan 01: Paper Ledger Golden Summary

The Paper ledger golden is pinned. A frozen-clock, counter-UUID BTC Paper replay runs fully offline in three arms (REST, restart, stream). Each arm yields a sha256 over canonical JSON of the Paper SQLite tables. All three values were recorded from the unmodified `src/paper.ts` and committed, tests-only, in 8811329.

## Golden values

| Arm | sha256 | Key row counts |
|-----|--------|----------------|
| rest | `abf79ad0235e938a8fd1b8779b8dbcd70f26e8838a7d10822234cd41a6bc2963` | 5 orders, 3 fills, 1 funding, 22 audit |
| restart | `54cd01ab867b093ff311fccf32418f8f3ba1773377a76b81808fe869c880d332` | 5 orders, 3 fills, 1 funding, 25 audit |
| stream | `2d40c11e2e0047486e2df30f67f3028312f4adbc3122d0f6efbd6a0816e6ab60` | 2 orders, 2 fills, 0 funding, 12 audit |

- Golden commit: `88113295927ae2d9e6ecb1a1fd4486c2990a4fc3`. It contains only `tests/fixtures/paper-venue-golden.json` and `tests/paper-venue-golden.test.ts`, with no `src/` path.
- `recordedAtCommit`: `642bbab3014310979a68563ba5f1cab1dadd2882`. `git diff ae4f453 -- src` was empty at recording time, and `git log ae4f453..HEAD -- src/paper.ts` prints nothing.
- Digest definition: sha256 hex of the UTF-8 `canonicalJson` bytes of `canonicalPaperLedger(store)`. This equals `parityDigest` of the canonical object.
- Excluded: `state.ingestionHash`, reason "Operations-owned random bytes created by rotateToken; not Paper ledger state". Nothing else is excluded.
- Determinism was checked in-process (each test runs its arm twice in fresh temp DBs) and across two separate `bun test` processes, which wrote byte-identical outputs.

## Replay inputs (substitution)

The REST and restart arms replay the `BTC_FIXTURE_*` offline REST fixture from `src/paper-parity-fixture.ts` on a frozen clock. The clock starts at 2026-01-01T00:10:00.000Z and moves in +1050 ms steps instead of `Bun.sleep`. The stream arm uses the scripted socket and frames copied from `tests/paper-stream.test.ts:18-39`. No raw WebSocket capture is tracked in git, and the git-ignored `data/archive` captures were not copied into the repository (CONTEXT resolved decision).

## Tasks

| Task | Name | Commit | Files |
|------|------|--------|-------|
| 1 | Canonical ledger dump and frozen-clock golden driver | 642bbab | tests/fixtures/paper-ledger-canonical.ts, tests/fixtures/paper-golden-driver.ts, tests/paper-venue-golden.test.ts |
| 2 | Record and pin the golden in its own commit | 8811329 | tests/fixtures/paper-venue-golden.json, tests/paper-venue-golden.test.ts |

## Verification

- `bun test tests/paper-venue-golden.test.ts tests/paper-parity-fixture.test.ts`: 42 pass, 0 fail.
- `bun run typecheck`: clean.
- `bun test tests/lighter-acceptance-inspection.test.ts`: 273 pass, 0 fail. `tests/venue-observer-pins.test.ts` does not exist yet, so it was skipped.
- FROZEN33 shows no diff against 2b6dffd, and PINNED_EXTRA shows no diff against ae4f453.
- Acceptance greps: `algory-paper-ledger-canonical-v1` appears 2 times, `makePaper` 7 times and `Bun.sleep` 0 times. `git status --porcelain -- src` is empty.

## Deviations from Plan

1. **Commit split.** Task 1's three files went into their own commit (642bbab), following the per-task commit protocol. Task 2's commit (8811329) adds the JSON and the pinned-value assertions. The plan's text asks for one commit holding all four files. The constraint behind that instruction still holds: the golden commit lists only `tests/` paths and comes before any `src/paper.ts` change.
2. **Key-ordered state rows.** State rows in the canonical dump are ordered by `key`. The other tables use rowid. `INSERT OR REPLACE` moves a state row's rowid on every write, so rowid order would tie the golden to write order instead of stored values. Plan 02-10 needs the golden to survive a refactor that changes write order but no values.
3. **Additions.** The driver returns an optional `fundingRetry` field (restart arm only) so Test 2 can assert zero added rows. The canonical object records `presentTables`, and SQLite BLOB values would be serialized as `{ blobHex }`. None of the dumped tables currently contain BLOBs.
4. **Extra test.** The test file has a sixth test that checks the fixture's schema names, the recording commit, the excluded list and that each arm's sha256 is 64 hex characters.

5. **VENUE-03 left open.** `requirements.mark-complete VENUE-03` was run, then reverted in REQUIREMENTS.md. VENUE-03 needs the venue-path replay to match this golden, and that comes in plan 02-10. This plan only supplies the pinned baseline.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: tests/fixtures/paper-ledger-canonical.ts, tests/fixtures/paper-golden-driver.ts, tests/fixtures/paper-venue-golden.json, tests/paper-venue-golden.test.ts
- FOUND: 642bbab, 8811329
