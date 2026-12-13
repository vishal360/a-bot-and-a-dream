# Protocol Pins

A protocol pin is a SHA-256 that binds a study, receipt or feed release to the exact bytes of the code and data it used. A study CLI checks its pins before it runs and refuses to run when any pinned byte has changed. That refusal is the evidence guard: a result can only be cited against the bytes that produced it.

## Where pins live

These pins are deliberate. None of them is ever updated by editing a hash to make a check pass.

- `PLAN_SHA`, `PLAN_PIN` and `PLAN` constants in `research/item43_*.py`. Each binds a study module to its `research/*_plan.json` bytes.
- `sourcePins`, `pins`, `workerSourceLfSha256` and `sourceLfPins` in `research/*_plan.json`. Each binds a plan to the engine and worker sources it was registered against.
- Receipt SHA-256 values quoted in `docs/BTC_TRIAL_STATISTICS.md`.
- The 18 `acceptanceSourceFiles` listed in `scripts/lighter-acceptance-evidence.ts`. These are the observer-pinned feed files.
- `data/verified-evidence/**` (stored `-text`, so the published bytes never change).
- `research/lighter-btc-standard-fee.json` (`eol=lf`; the holdout freeze hashes its exact bytes).
- `data/qualia-audit-20261204-23cce2d5/**` (stored `-text`).
- The pinned operator keys in `src/paper-release-operator-keys.ts`.
- The `src/btc-stage-a.ts` and `research/btc_trial_statistics.py` hashes used by tests and plans.
- The eol rules in `.gitattributes`. They make raw-byte pins reproducible on Windows and Linux checkouts, so changing one is a pin change.

## Policy

1. A pin changes only through a new, dated record in `research/protocol_pin_ledger.json`. The record names the plan, the dependency, the old hash, the new hash, the diff classification (protocol-relevant or not), the evidence for that classification and who decided.
2. Closed studies are never re-pinned. Their lock and run CLIs keep refusing a changed engine. A ledger record explains the divergence; it does not reopen the study or change its receipt chain.
3. A protocol-relevant engine change gets a new schema or a new versioned module, and a new study registers against it. It never gets a new hash written onto the old plan.
4. The observer-pinned feed files and `data/verified-evidence/` change only through the feed-release process, with a fresh acceptance run. They are not covered by this ledger.
5. Reviewers reject any diff that changes only a hash in `research/*_plan.json` or a `PLAN_*` constant without a matching ledger record.

## The item-43 entry

`research/item43_locked_replication_plan.json` pins `src/btc-stage-a.ts` at `c910493d05f88dcf367d7fe6a9381ce7f24b13f6d839e893fb3ea1e70137d799`. The engine has since moved to `fa7d42705f497d424e7cca72d6cf35cca29c18ef03516136197e10c9d8b29c58`. The other 11 source pins of that plan still match.

The change is additive and is classified as not protocol-relevant for the study's registered rules:

- Six new rule families (`DIP`, `RELIEF`, `BREAKOUT6`, `BREAKOUT3`, `SQUEEZE`, `STRONG_CLOSE`) were added. Each requires `tape.market === 'lighter-btc-1'`, and none is a rule the study registered.
- `StageAPolicy` gained an optional `maximumBlockExposureDriftBps`. When the field is absent, `passed` and the output object are unchanged.
- `simulate()` gained an optional `hourlyExposure` accumulator with no effect on results.

The plan was not re-pinned in place. Editing `sourcePins` would change the plan bytes, which forces a new `PLAN_SHA` in `research/item43_locked_replication.py`. Both values are bound by the closed study's receipt (`planSha256`, `implementationSha256`) and both files are LF-pinned in `.gitattributes`. A re-pin would therefore break the receipt chain the study's evidence depends on. The divergence is instead recorded as ledger entry `item43-locked-replication-btc-stage-a-engine-moved` with status `closed-study-engine-moved` (operator decision 2026-12-12, `.planning/phases/01-stabilize-and-calibrate/01-CONTEXT.md`). The study's CLIs keep refusing the moved engine.

## Enforcement

`research/test_protocol_pins.py` runs in the Python research suite (`python -B -m unittest discover -s research -p "test_*.py"`). It checks:

- Every pin in every `research/*_plan.json` either equals the current hash of its file or is covered by a ledger entry whose `currentSha256` equals the current hash. Unledgered drift fails the suite.
- Every ledger entry still matches the plan's pinned value and the file's current hash. If a ledgered engine moves again, the suite fails until a new record is written.
- Every plan-hash constant in `research/item43_*.py` equals the hash of its plan file, computed the way the owning module computes it. A new module with a plan constant must be added to the test's `PLAN_CONSTANTS` table.

Pin keys that contain `/` are relative to the repository root. Other keys are relative to `research/`. `sourcePins` hash raw bytes. `pins`, `workerSourceLfSha256` and `sourceLfPins` hash the bytes after replacing CRLF with LF.

New plans should use `sourceLfPins` for any pinned file that has no eol attribute in `.gitattributes`. A raw-byte pin on such a file differs between a Windows checkout with `core.autocrlf=true` and a Linux checkout, so it cannot be verified on both.

## Stage A null-calibration source pins

The committed measurement receipt and decision identify the pre-registered `research/stage_a_null_calibration_plan.json` by its LF hash. Editing the plan would break that evidence chain. `research/stage_a_null_calibration_source_pins.json` records the same plan hash and extends its six pins. The supplement covers every file reachable by relative imports from `src/btc-stage-a.ts`, `scripts/stage-a-null-dgp.ts` and `scripts/stage-a-null-calibration.ts`, including the three entry points, minus the files already pinned in the plan. Five original pins cover TypeScript sources and one covers the Python worker.

`research/test_null_calibration_sources.py` checks the exact set and both workflow path lists, including the decision and the Python environment. It uses Node and the project TypeScript compiler installed by `bun install --frozen-lockfile` to follow literal relative imports without executing the source files. `research/test_protocol_pins.py` audits the original and supplemental hashes against current LF-normalized bytes and the ledger. The receipt itself retains the original six pins.

This applies to later edits to `src/operations.ts`, `src/promotion.ts`, `src/research-lab.ts`, `src/vault.ts` and all other files in the import graph.

1. Review the dependency diff. If the graph changes, update supplemental membership and both `null-calibration.yml` path lists together. Preserve existing pins for changed dependencies.
2. Obtain a green **Null calibration** workflow run on the new bytes. Record the run ID and the tested revision.
3. For each changed supplemental dependency, add a dated entry to `research/protocol_pin_ledger.json` with a unique `id`, `recordedAt`, `plan` set to `research/stage_a_null_calibration_source_pins.json`, the repository-relative `dependency`, the original `pinnedSha256`, the new `currentSha256`, `status`, `classification`, `rationale` citing the run ID and revision, `consequence` and `decidedBy`. Keep one current entry per plan, dependency and original hash. Re-run both audits. The original plan and observer release rules still apply.

## Optional item-43 equivalence receipt

An equivalence receipt could re-score the locked item-43 rows with the current engine and confirm identical outputs for the study's rules. It needs git-ignored inputs under `data/` (including `data/item43-locked-replication/pinned-sources/`) that a fresh clone does not have, so it cannot run in CI. It is an operator decision and is not part of the pin audit.
