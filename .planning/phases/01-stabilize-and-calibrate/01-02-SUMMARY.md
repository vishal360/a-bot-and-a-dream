---
phase: 01-stabilize-and-calibrate
plan: 02
subsystem: research-evidence-pins
tags: [python, unittest, protocol-pins, evidence, windows]
requires: []
provides:
  - "research/test_protocol_pins.py executable pin audit (audit() over research/*_plan.json, plan-hash constant check)"
  - "research/protocol_pin_ledger.json algory-protocol-pin-ledger-v1 with the item-43 closed-study-engine-moved entry"
  - "docs/PROTOCOL_PINS.md re-pin policy"
  - "Alias-safe scratch roots in the two depth archive tests"
affects:
  - "01-06 / 01-08 (CI matrix runs the pin audit; four item-43 plan constants fail on fresh clones until .gitattributes is fixed, see deferred-items.md)"
  - "01-07 (stage_a_null_calibration_plan.json sourceLfPins is already supported by the audit)"
tech-stack:
  added: []
  patterns: ["pin ledger: reviewed divergences pin both old and current hash, so later drift fails", "audit mirrors each study module's hash method (raw vs CRLF->LF)"]
key-files:
  created:
    - research/test_protocol_pins.py
    - research/protocol_pin_ledger.json
    - docs/PROTOCOL_PINS.md
    - .planning/phases/01-stabilize-and-calibrate/deferred-items.md
  modified:
    - research/test_collect_lighter_free_depth.py
    - research/test_combine_lighter_depth_archives.py
decisions:
  - "item-43 src/btc-stage-a.ts pin divergence recorded as ledger entry closed-study-engine-moved; plan, PLAN_SHA and receipt chain untouched"
  - "Pin audit hash methods: sourcePins raw bytes; pins, workerSourceLfSha256, sourceLfPins CRLF->LF; keys with / are repo-root relative"
  - "Pin audit also covers item43_prior_adjustment.py PLAN constant (named PLAN, not PLAN_SHA/PLAN_PIN)"
  - "Plan-constant check stays strict even though four constants fail on fresh clones; the fix needs a .gitattributes change and is deferred to the operator"
metrics:
  duration: "about 15 min"
  completed: 2026-12-12
  tasks: 2
  files: 5
---

# Phase 1 Plan 02: Alias test fixes, pin ledger and re-pin policy Summary

The two depth-archive tests now resolve their scratch roots so an 8.3 short-name TEMP no longer trips the unchanged production alias guard, and the stale item-43 `src/btc-stage-a.ts` pin is an explicit, dated ledger record enforced by a new stdlib pin audit over every `research/*_plan.json`.

## Tasks

| Task | Name | Commit | Files |
|---|---|---|---|
| 1 | Canonicalize scratch roots in the two alias tests | 5c9e002 | research/test_collect_lighter_free_depth.py, research/test_combine_lighter_depth_archives.py |
| 2 (RED) | Failing protocol pin audit | 08ccfc8 | research/test_protocol_pins.py |
| 2 (GREEN) | Pin ledger and re-pin policy | 08b108b | research/protocol_pin_ledger.json, docs/PROTOCOL_PINS.md |

## Verification

- Precondition: `tempfile.gettempdir()` is `C:\Users\AWPERA~1\AppData\Local\Temp`. Before the fix both tests raised `ValueError: Archive root resolves through an alias`; after it both pass.
- `git diff --exit-code` on `research/collect_lighter_free_depth.py` and `research/combine_lighter_depth_archives.py` is clean.
- `test_protocol_pins.py`: 3 errors without the ledger (RED), 5/5 pass with it (GREEN). With an empty ledger, `audit()` reports exactly `item43_locked_replication_plan.json: unledgered pin drift for src/btc-stage-a.ts`.
- Ledger `currentSha256` recomputed: `fa7d42705f497d424e7cca72d6cf35cca29c18ef03516136197e10c9d8b29c58` (raw and LF hashes are equal, the file is `eol=lf`).
- No diff to `research/*_plan.json`, `research/item43_*.py` or `.gitattributes` since 8c451e3.
- Full research suite with `research/.venv` Python: OK.
- Fresh-clone check (two local clones of 08b108b): the four pin-audit tests over `sourcePins`/`pins`/`workerSourceLfSha256` and the ledger pass on both the LF clone and the `core.autocrlf=true` clone. `test_plan_sha_constants_match_plan_bytes` fails on both (see Issues).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing coverage] Plan-constant check includes `PLAN` in `item43_prior_adjustment.py`**
- **Found during:** Task 2
- **Issue:** The plan named only `PLAN_SHA`/`PLAN_PIN` constants, but `item43_prior_adjustment.py` holds its plan hash in a constant named `PLAN`. Matching only the two names would leave that plan unchecked.
- **Fix:** The regex accepts `PLAN`, `PLAN_SHA` and `PLAN_PIN`, and an explicit `PLAN_CONSTANTS` table (module, constant name, hash method) must equal the discovered set, so a new study module cannot escape the check.
- **Commit:** 08ccfc8

## Issues Encountered

**item-43 plan-hash constants do not reproduce on fresh clones (pre-existing, deferred).** `research/item43_campaign_null_plan.json` and `research/item43_selection_null_plan.json` have mixed line endings in this working copy, but git stores them as LF and they have no eol attribute. Their `PLAN_PIN` values match only this working tree, so on any fresh clone `item43_campaign_null.py` and `item43_selection_null.py` refuse their own plans. `research/item43_after_cost_power_plan.json` and `research/item43_prior_adjustment_plan.json` also lack an eol attribute and fail their raw `PLAN_SHA`/`PLAN` on a `core.autocrlf=true` clone. The new test reports this truthfully; it was left strict rather than weakened. The fix touches `.gitattributes` (this plan forbids that, and eol rules are deliberate pins), so it is an operator decision. Details and the suggested fix are in `.planning/phases/01-stabilize-and-calibrate/deferred-items.md`. It must be resolved before 01-08's CI triage, or the new CI matrix will fail on this test. The mixed bytes were copied to `../scratch-0102/mixed-bytes-backup/` (outside the repo) as a safety copy.

## TDD Gate Compliance

- Task 1: the existing tests were the failing tests (RED verified by run, no separate test commit, the fix itself is test-only).
- Task 2: `test(01-02)` 08ccfc8 then `feat(01-02)` 08b108b. No refactor needed.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: research/test_protocol_pins.py, research/protocol_pin_ledger.json, docs/PROTOCOL_PINS.md, research/test_collect_lighter_free_depth.py, research/test_combine_lighter_depth_archives.py, .planning/phases/01-stabilize-and-calibrate/deferred-items.md
- FOUND commits: 5c9e002, 08ccfc8, 08b108b

## Follow-up: gitattributes fix (operator-approved)

Resolves the deferred "item-43 plan-hash constants do not reproduce on fresh clones" issue above. Scope came from the operator decision recorded in `01-CONTEXT.md`.

- **Commit:** 9e31736 `fix(01-02): store item-43 plan bytes exactly via gitattributes (operator-approved)`
- **`.gitattributes`:** added exactly four lines and changed no other line. `research/item43_after_cost_power_plan.json text eol=lf` and `research/item43_prior_adjustment_plan.json text eol=lf` are in the locked-study `eol=lf` block. `research/item43_campaign_null_plan.json -text` and `research/item43_selection_null_plan.json -text` sit after the existing mixed-endings `-text` entries.
- **Blobs:** `git add --renormalize` on the four plans. The two `-text` blobs now hash to `PLAN_PIN` b328d373... and b70d89f2... (before: f1b7aead... and 45bd14b1... LF blobs). The two `eol=lf` blobs were already LF and already equal `PLAN_SHA` bf90b2bc... and `PLAN` 9521897d..., so they were not re-staged as changes.
- **Verification:** before the change, the working-tree bytes of the two mixed plans matched `../scratch-0102/mixed-bytes-backup/` and their pins. After it, the sha256 of all 8 files (4 plans, 4 modules) was unchanged, `git diff` on the `.py` files was empty, and the `.gitattributes` diff was the 4 added lines only. On fresh clones of 9e31736 (`core.autocrlf=false` and `core.autocrlf=true`), all four plans hashed to their pins and `python -B -m unittest research.test_protocol_pins` (research venv) passed 5/5 in both.
- **Note:** the existing comment above the `-text` group still says "These two retained sources have mixed endings", and the group now holds four entries. The comment was left as is because the approved scope allowed no other line changes.
- **Out of scope, logged:** a `core.autocrlf=true` clone shows 19 pre-existing "modified" files under `data/qualia-audit-20261204-23cce2d5/` (nested archive `.gitattributes`). See `deferred-items.md`.
