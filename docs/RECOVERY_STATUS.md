# Recovery and reliability status — 2026-11-28

This is the current post-reset recovery summary. The dated handoffs and audits linked below contain more detail; older historical sections are not current runtime evidence.

## December 9 separate-host recovery

The [protected terminal restore](NEXT_STAGES.md#protected-terminal-restore-on-algory-btc-observer) verified the real December 1 database and ledger on the encrypted OS disk of `algory-btc-observer`. Temporary SSH access was removed and retested. On the same VM the [signed journal fixture](../data/paper-release-observer-readback-20261209/readback.json) verified four linked actions and two historical signatures, stayed parked on reread, and rejected the older generation against the latest receipt (exit 2). These are two distinct artifacts. Recurring backups and unattended alert delivery still need independent evidence.

## Source control and recovered increment

- GitHub `main` includes the recovered implementation in `58e1240` and its documentation checkpoint in `cc5cbe6`. A fresh fetch confirmed `cc5cbe6` as the shared baseline before the 2026-11-28 update.
- Before the hardening work, a hash comparison found all 242 GitHub tree files present locally, plus the recovered ALGORY/Research Lab implementation and six modified tracked files. The recovered local source was kept; it was not replaced with a fresh clone.
- The committed increment includes the ALGORY Command Center and Research Lab; bounded, retained research input/evidence and attempt records; fail-closed exact rerun; agent timer/request accounting/stale proposal safeguards; honest `executorWired` status with the execution hook left unwired; and Windows junction/reparse path checks.
- The 2026-11-28 increment adds structured Fleet decision evidence and history paging, the revised desktop and mobile workspaces, and the separate Windows shortcut wrapper. The [handoff](HANDOFF.md) describes the current paths and operating boundaries.

## Verification evidence

The 2026-11-28 Windows fixture run passed typecheck, production build, 567 Bun tests across 70 files and all 12 desktop/mobile Edge tests. The visual review exercised all ten destinations at 360, 390, 768, 1024 and 1440 px.

Historical recovery verification ran against commit `58e1240` on 2026-11-26 using workspace-local Bun 1.4.4, a workspace-local temporary directory and the recovered dependencies:

- TypeScript `tsc --noEmit`: **PASS** (exit 0).
- Unit/integration tests `bun test ./tests --timeout 20000`: **564 passed, 0 failed**, across 70 files, 3,738 assertions.
- Acceptance-hardening helpers: **4 passed, 0 failed**, 41 assertions.
- Production build: **PASS**, 46 modules, 351.48 kB JS / 48.91 kB CSS before gzip.
- `git diff --check`: **PASS**.
- Playwright browser flows were **not** rerun in this verification. No server, model API, feed acceptance run or venue order was started.

These are software checks, not proof of strategy profitability, feed continuity, venue conformance, operational reliability or live readiness.

### Local SQLite restore acceptance (2026-12-09)

The offline backup verifier checks both SQLite page integrity (`PRAGMA integrity_check`) and declared foreign keys (`PRAGMA foreign_key_check`). An older manifest with a matching SHA-256 and byte count is still rechecked. If a referenced parent row is missing, restore fails before creating the destination directory.

Reproduce with `bun test ./tests/backup-verification.test.ts`. The fixture first restores a valid parent/child pair, then removes the parent with foreign-key enforcement disabled. Page integrity still reports `ok`; the snapshot cannot be sealed or restored even with a matching manifest. This is a local check of declared constraints; it does not verify relationships stored only in application payloads or establish off-machine recovery. The independent Python terminal inventory reader now checks foreign keys too. Its fixture reproduced the earlier false acceptance with matching snapshot and ledger pins. Run `python -B -m unittest discover -s research -p test_verify_terminal_restore_inventory.py`.

## Recovered private/runtime data

The original database was never opened or modified. An isolated copy of the current DB plus WAL/SHM passed SQLite `quick_check`. Its observed row counts included fills=0, decision_history=0, decision_journal=0, research_jobs=5, audit=576, lighter_captures=4, lighter_capture_frames=5545.

Three saved SQLite backups were separately copied before inspection; each passed `quick_check`. Their observed fills, decision_history and decision_journal counts were all zero. The recovered JSONL journal contained 700 records from 2026-10-27 10:00:00Z through 10:00:49Z; its exact timestamp cadence matches a test fixture, so it is not accepted as evidence of genuine operator activity. It is not proof that no other history exists elsewhere.

The recovered market archive contains approximately 863 files / 1.12 GB. This confirms data is present, not that the archive is complete, independently backed up or suitable for a candidate strategy. The vault key was present but never read. No `.env` file was present. Keep databases, WAL/SHM, archive, backups, vault key and credentials private; none belong in Git.

A pre-hardening snapshot is stored outside the project under `recovery-audit/pre-hardening-20261112/`, with a SHA-256 manifest at `recovery-audit/pre-hardening-manifest.json`. These are local recovery artifacts, not project source or proof of off-machine backup.

## Reliable paper experimentation: current boundaries

### Research evidence

The Research Lab can retain the exact submitted JSON value, normalized request, dataset/strategy/engine identities, result and accepted attempt history in SQLite. Exact rerun is an explicit new recorded attempt and is permitted only when engine/runtime and strategy identities still match. Cache hits are recorded but do not count as independent observations. Capacity is bounded and fails closed rather than silently evicting evidence. The recorded JSON value is not the original HTTP/CSV byte stream; retain the original source file independently. User-declared provenance and hashes are not independent proof of data authenticity. Legacy jobs without retained inputs remain viewable but are unverified and cannot be exactly rerun.

Chronological fixed-parameter folds and cost sensitivity are screens only. Strategy search/optimization, a complete cross-tool trial ledger, independent untouched holdouts and prospective economic evidence remain incomplete. Candle research does not fully model funding, borrow, depth, impact, queue position or liquidation. Funding replay semantics remain modeled, not independently corroborated with venue account/settlement evidence.

### AI agents and paper execution

- A separate 15-second timer grades pending proposals while the model proposal cadence remains 10 minutes. Grading retains the existing late-label censoring policy; stale or missing observations are not converted into returns.
- Every Gemini HTTP dispatch attempt, including retries and fallbacks, is durably reserved before dispatch against the daily request ceiling. A legacy nonzero per-persona counter without the new attempt ledger fails closed for that UTC day rather than pretending its old count exactly measures actual HTTP attempts.
- Stale inputs/quorums are rejected. Outcome anchors use post-response market observations and record bounded timing uncertainty; they are still an experimental label, not an exact exchange-time prospective return series.
- The production server does **not** wire the optional AI paper-order executor. `executorWired` is false, promotion unlock is rejected and UI says unavailable. Do not wire it without separately designing durable exposure/intent lifecycle, duplicate prevention, closing, reconciliation and risk tests. Deterministic paper fleet and AI model shadow proposals are distinct systems.
- The 100-outcome / 55% / three-day threshold is only a software gate for a bounded paper experiment. It does not establish net returns, statistical confidence or an economic edge. Prompt memory is not model training.

### Execution, operations and deployment

No live execution route is enabled. Testnet coordinator/adapter sources are isolated foundations and no real signer, testnet submission, authenticated account/fill reconciliation, normalized portfolio-currency risk, native protective-order management or independent exposure watchdog has been validated. Local stop monitoring cannot operate while the server is down.

The December 9 drill verified a protected copy and independent restore on the Azure VM. The attended console drill verified publisher-loss delivery and recovery. Recurring offsite backup and an unattended operator alert path remain open. No 24-hour feed acceptance or multiweek forward record is asserted here.

## Next steps (evidence-first)

1. Check archive schema, cadence, gaps and symbol/product coverage offline before using it for research. Preserve original inputs and record every attempt across tools.
2. For forward paper observation, define the strategy, metrics, time window, invalidation rules, costs and data-quality gates in advance. Record inconclusive outcomes and failures.
3. Budget model costs and keep the paper-execution hook unwired until its intent lifecycle and risk behavior have independent coverage.
4. Track testnet acceptance, venue-correlated funding/accounting, independent backups and alerts, and explicit operator authority as separate prerequisites. Mainnet remains locked.

See [the current handoff](HANDOFF.md), [implementation audit](IMPLEMENTATION_STATUS.md), [execution/durability stages](NEXT_STAGES.md), and [Research Lab guide](ALGORY_RESEARCH_HANDOFF.md).
