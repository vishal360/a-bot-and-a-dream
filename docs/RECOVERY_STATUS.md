# Recovery assessment — 2026-11-12

Read-only project assessment; no project source changes, server startup, trading, credential access, commits or pushes. Audit scripts, copied database and isolated frontend build are outside the project under the session workspace.

## Repository reconciliation

GitHub main and local .git/refs/heads/main: 4f211f261da4d0e1e246c9f6780f0ac68ea08ec6, published 2026-11-11, 'Harden research and durability, add locked execution foundations and Windows launcher'.

Compared all 242 remote blobs using Git blob SHA-1 against local bytes and CRLF-normalized bytes: 32 exact; 204 equivalent after CRLF normalization; zero missing; six changed. Local Git index has 242 entries, all identical to remote tree. This is direct index/tree inspection because Git is not installed/on PATH, not a git-status invocation.

Modified tracked files:
- README.md
- data/resumption/acceptance-hardening-state.ts
- scripts/lighter-review-bundle.ts
- src/server.ts
- src/web/main.tsx
- src/web/style.css

Local-only product files absent from GitHub:
- docs/ALGORY_RESEARCH_HANDOFF.md
- e2e/research.pw.ts
- src/research-jobs.ts
- src/research-lab.ts
- src/research-worker.ts
- src/web/CommandCenter.tsx
- src/web/ResearchLab.tsx
- src/web/algory.css
- tests/research-jobs.test.ts
- tests/research-lab.test.ts
- tests/research-upload.test.ts

These form the subsequent ALGORY / unified Research Lab increment. Two modified helper files add the existing Dashboard.cmd filename to source-review allowlists. Do not replace this folder with a fresh clone: it would omit unpublished work and private runtime data.

## Documentation precedence

Newest local product handoff: docs/ALGORY_RESEARCH_HANDOFF.md. Execution/durability stages: docs/NEXT_STAGES.md. Audit and remaining gates: docs/IMPLEMENTATION_STATUS.md. Broader chronological history: docs/HANDOFF.md and uptill.txt. Older ROADMAP/HANDOFF sections contain superseded completion, enablement, backup and research claims; they are historical, not current runtime proof.

## Recovered state

Original database was not opened. Copied terminal.sqlite, WAL and SHM to recovery-audit/database-copy; SQLite quick_check returned ok. This is a structural check, not full semantic reconciliation.

Copied database counts: fills=0, decision_history=0, decision_journal=0, research_jobs=5, audit=576, lighter_captures=4, lighter_capture_frames=5545.

Recovered archive: 863 files, 1,123,619,247 bytes. Backups: six files, 64,140,254 bytes. Journal archive: one file, 190,974 bytes. Counts establish presence only; archive coverage, backups and older histories remain unverified. vault.key exists; contents were not read. .env absent. This checkout may not contain the original operator database/history. Inspect backups and archived journals separately before concluding history is lost. Never publish runtime data or keys.

## Implemented scope

Local Bun/TypeScript/React/Vite/SQLite terminal; manual signed long/short paper IOC trading on public Lighter depth; reservations, cancellation/restart fencing, modeled funding/margin/liquidation, local protections; fleet strategies, feed guards and risk limits; Gemini proposal/ensemble shadow pipeline and separately unlocked bounded paper-agent execution; durable decision history, alert outbox and verified local backup primitives; replay and historical research, four research-only minute strategies; isolated testnet coordinator/adapter/bridge foundations. Local unpushed work adds ALGORY command center, guided uploads/costs/fixed-rule chronological folds/cost stress and cancellable research workers.

No real-money execution route, actual signer/testnet acceptance, independent strategy approval or demonstrated profitable strategy. Funding arithmetic is modeled, not independently venue-corroborated. Local stops cannot operate during downtime.

## Verification performed now

- TypeScript: PASS, bundled Node invoked existing TypeScript compiler --noEmit.
- Production frontend: PASS, bundled Node invoked Vite, output isolated under recovery-audit/frontend-build (46 modules; ~349KB JS, ~49KB CSS). First attempt hit sandbox subprocess EPERM; exact rerun with approved wider access passed.
- Copied database SQLite quick_check: ok.
- GitHub/local full tracked-file hash comparison: completed.
- Unit/integration and Playwright suites: NOT rerun; Bun unavailable. Git unavailable in PATH/usual installation locations. Existing notes report historical 543 unit/integration and eight browser passes; those are not fresh post-reset results.
- No trading server launched, no API/model calls or 24h observation started.

## Source-review findings to fix first

1. Agent scheduling versus grading: src/agent-runtime.ts defaults intervalMs to 600000 (line 93), grades only at tick start (177), creates ensemble expiries after 900000ms (235), and censors label lag above 60000ms (315-321). In ordinary default cadence a 15-minute ensemble prediction is first revisited around 20 minutes, about five minutes late, so it is censored instead of contributing to the gate. Tests use a 60000ms configured interval and manually call tick at 901 seconds (tests/agent.test.ts:33,105). Add default-cadence regression and separate timely outcome collection from expensive model-proposal scheduling; do not loosen label tolerance merely to pass.
2. Request cap undercounts transport: cap checked per persona and incremented after askModel (agent-runtime.ts:191,216), but askModel can issue up to three HTTP attempts per configured primary/fallback model (360-383). Thus the reported cap is not a hard cap on actual HTTP requests or spending. Reserve/count every outbound attempt durably before dispatch; add retry/fallback/day-boundary tests and distinguish request from monetary budgets.

3. Paper agent execution is not wired by the production server. src/server.ts:63-76 constructs AgentRuntime without options.execute; src/agent-runtime.ts:400-401 rejects an unlocked execution attempt with 'no executor is wired'. The paper executor and optional runtime hook exist, but the dashboard's unlocked 'paper orders live' status overstates actual availability. Restore accurate status first; do not silently enable the missing hook.

These are static findings, not reproduced Bun failures in this reset environment. Research jobs also retain summaries/hashes rather than original uploaded candles; preserve original datasets independently for reproducibility.

## Recommended sequence

1. Preserve complete recovered folder including private DB/WAL/SHM/key/archive, separately secure backup.
2. Restore Bun and Git; verify locked dependencies and run full unit/integration/E2E against isolated fixtures.
3. Fix agent scheduling and per-HTTP-attempt cap with regression coverage.
4. Inspect backup/journal histories and reconcile recovered runtime state; configure missing secrets locally, never in chat.
5. Have operator accept recovered UI; review and commit unpublished Research Lab work separately.
6. Acquire relevant provenance-documented history, track every research attempt, freeze candidates and collect untouched forward evidence; no screen establishes profitability.
7. Operator-owned sustained feed/cloud acceptance; provision independently verified encrypted remote backups, alerting and host supervision.
8. Only as a separate explicitly authorized phase: actual testnet signer, authenticated account/order/fill reconciliation, currency-normalized account risk, native protections and independent watchdog. Mainnet remains locked.
