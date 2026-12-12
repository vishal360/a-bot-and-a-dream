# Testing Patterns

**Analysis Date:** 2026-12-12

## Test Framework

**Runner:**
- Bun test (`bun:test`), Bun pinned to 1.4.4 (CI: `.github/workflows/ci.yml`; local pinned binary at `../.tools/bun-1.4.4`).
- No Bun test config file. Suites: root `tests/` and `research/workbench/test/` (the workbench has its own `package.json`, lockfile and `tsconfig.json`).
- Python `unittest` for `research/test_*.py` (44 test files), invoked via `unittest discover -s research -p 'test_*.py'` with `-B` (no bytecode). The interpreter used in the docs is `data/btc-statistics-test-env/Scripts/python.exe` (docs/BTC_TRIAL_STATISTICS.md); `data/` is untracked, so that environment is unverified on a fresh clone.
- Playwright `^1.64.0` for browser e2e (`playwright.config.ts`).

**Assertion Library:**
- `expect` from `bun:test` (`toBe`, `toMatchObject`, `toHaveLength`, `toContain`, `toBeTruthy`) and `expect` from `@playwright/test`.
- Python: `self.assertEqual`, `assertRaisesRegex`, `assertIsNone`, `assertTrue`.

**Run Commands:**
```bash
bun run test                                  # bun test ./tests
bun run typecheck                             # tsc --noEmit
bun run check                                 # typecheck + test + vite build (what CI runs)
bun test ./tests/feed-health.test.ts          # preferred: explicit paths
cd research/workbench && bun test ./test      # workbench suite (needs `npm ci` there first)
bun run test:e2e                              # vite build, then Playwright via bun
python -B -m unittest discover -s research -p 'test_*.py'   # documented in docs/ALGORY_CHECKPOINT_20261212.md; narrow with -p 'test_<name>.py'
data/btc-statistics-test-env/Scripts/python.exe -B -m unittest discover -s research -p 'test_btc_regime_exposure_rehearsal.py'   # explicit interpreter form (docs/BTC_TRIAL_STATISTICS.md)
```

**Environment for verification runs:**
- Use explicit `./tests/...` paths, the pinned Bun 1.4.4, and a canonical Windows TEMP (tests call `realpathSync.native(tmpdir())`, so a short-name or junction TEMP breaks path comparisons).
- `ALGORY_RESEARCH_PYTHON` points the Bun statistics worker (`src/btc-statistics-worker.ts`, `scripts/btc-stage-a.ts`) at the interpreter; docs set it with `$env:ALGORY_RESEARCH_PYTHON = (Resolve-Path 'data/btc-statistics-test-env/Scripts/python.exe').Path`. Without it the code falls back to `Bun.which('python')`.
- Last recorded results (docs/ALGORY_CHECKPOINT_20261212.md): `bun test ./tests` 1,238 passed / 4 skipped over 153 files; `bun test ./research/workbench/test` 92 passed over 16 files; Python discover 159 run, 155 passed, 4 skipped. Canonical Windows TEMP and pinned Bun 1.4.4 are stated there; exact `../.tools/bun-1.4.4` path is from the task notes and unverified in the repo.
- `ALGORY_VERIFY_REAL_BTC_WORKER=1` enables real-worker tests that are otherwise skipped (`tests/btc-stage-a.test.ts`, `tests/btc-stage-a-campaign.test.ts`).
- CI (`.github/workflows/ci.yml`, workflow "Verify terminal", on `push` and `pull_request`, `contents: read`) has one job `check` on `ubuntu-latest`: `actions/checkout@v4`, `oven-sh/setup-bun@v2` with `bun-version: '1.4.4'`, `bun install --frozen-lockfile`, `npm ci` (working directory `research/workbench`), `bun run check`. It is the only workflow file. It does not run Python unittest, Playwright, or the workbench suite directly (`bun run check` = typecheck + `bun test ./tests` + `vite build`).

## Test File Organization

**Location:**
- Separate directories, not co-located: `tests/` (root), `research/workbench/test/`, `e2e/`. Python tests sit beside their scripts in `research/`.

**Naming:**
- `tests/<module>.test.ts` mirrors `src/<module>.ts`. Workbench: `research/workbench/test/<area>.test.ts`. E2E: `e2e/<area>.pw.ts`. Python: `research/test_<script>.py`.

**Structure:**
```
tests/*.test.ts              # bun unit/integration tests, flat
tests/fixtures/*.ts          # shared data builders (btc-stage-a.ts, candle-hour-heartbeats.ts) and child worker scripts
research/workbench/test/*.test.ts
research/workbench/test/helpers/*.ts   # fixtures.ts, child-*.ts (spawned processes), *-gate.ts (race gates), no-network.ts
e2e/*.pw.ts, e2e/market-preload.ts, e2e/fixtures/btc-replay.html
research/test_*.py
```

## Test Structure

**Suite Organization:**
```typescript
import { test, expect } from 'bun:test';
import { FeedHealthGuard, feedPolicyDefaults } from '../src/feed-health';
import { Store } from '../src/store';

const policy = { ...feedPolicyDefaults, healthyResumeMs: 5000, fractionWindowMs: 60000 };

test('a streaming healthy feed passes after the recovery dwell', () => {
  const guard = new FeedHealthGuard(new Store(':memory:'), policy);
  guard.sample(status(), 1000, Date.now());
  expect(guard.verdict(2000).allowed).toBe(false);
  expect(guard.verdict(7000).allowed).toBe(true);
});
```
- Flat top-level `test(...)`, no `describe`. Names are full-sentence behavior claims ("counter regression latches integrity failure until restart, even after recovery").
- Local builder with overrides (`status(overrides)`) and a spread-modified policy constant at file top.
- Python: one `unittest.TestCase` class per subject, descriptive snake_case method names (`test_clock_failure_and_native_sequence_failure_are_distinct`), `with self.assertRaisesRegex(ValueError, '...')`.

**Patterns:**
- Setup: construct subjects inline in each test with `new Store(':memory:')` or a fresh temp directory. Avoid shared mutable state.
- Teardown: collect temp dirs in an array and clean in `afterEach`:
```typescript
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function scratch() {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'stage-a-campaign-'));
  directories.push(dir);
  return dir;
}
```
- Close DB handles before deleting (Windows cannot remove open files): `withWorkspace(dir, fn)` in `research/workbench/test/helpers/fixtures.ts` always closes.
- Python uses `with TemporaryDirectory() as scratch` and `duckdb.connect(':memory:')`.
- Conditional tests: `const workerTest = process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1' ? test : test.skip;`, `test.skipIf(...)` (SqliteSaver paths in the workbench), `@unittest.skipUnless(duckdb, ...)`.

## Mocking

**Framework:** None. There is no `mock()`/`spyOn` use in `tests/`. Isolation comes from dependency injection, in-memory stores, fixtures and process-level preloads.

**Patterns:**
```typescript
// Inject a test checkpointer instead of the real SqliteSaver
const memory = () => ({ checkpointer: { saver: new MemorySaver(), label: 'injected-test' as const } });
const exec = (dir: string, command: unknown) => executeJobCommand(dir, command, memory());

// Forbid network in a child process via --preload (research/workbench/test/helpers/no-network.ts)
globalThis.fetch = Object.assign(async (input) => record(`fetch ${String(input)}`), { preconnect: ... });
globalThis.WebSocket = class { constructor(url) { record(`websocket ${url}`); } };
```
- E2E starts the real `src/server.ts` with `bun --preload e2e/market-preload.ts` and `FLEET_EVIDENCE_FIXTURE=1`, so the market feed is stubbed at load time and the UI runs against the built `dist/` copied into a temp dir.
- Time: pass explicit monotonic and wall-clock arguments (`guard.sample(status, 1000, BASE_WALL + 1000)`) with `BASE_WALL = Date.parse('2026-10-27T00:00:00Z')`. Do not stub `Date`.

**What to Mock:**
- Network, WebSocket, checkpointer persistence, market feeds (via injection or `--preload`).

**What NOT to Mock:**
- SQLite (use `:memory:` or a temp file), the filesystem (use temp dirs), and spawned workers: crash-recovery and race tests run the real worker as a child process (`Bun.spawn([process.execPath, CHILD_JOB, ...])`).

## Fixtures and Factories

**Test Data:**
```typescript
const status = (overrides: any = {}) => ({
  state: 'streaming', epoch: 'epoch-1',
  counts: { disconnects: 0, gaps: 0, stale: 0, invalid: 0, recordingFailures: 0 },
  books: [{ market, status: 'healthy' }], stats: [{ marketId: 0, stats: { mark: 100 } }], ...overrides
});
```
- Scenario builders for the registry: `priorStageA(db, offset, rules)`, `priorScreen(...)`, `current(...)` in `tests/btc-stage-a-campaign.test.ts`. Shared constants (`DEV`, `CONFIRM`, `RULE`, `POLICY`, `tape`) are exported from `tests/fixtures/btc-stage-a.ts`.
- Workbench helpers in `research/workbench/test/helpers/fixtures.ts`: `freshWorkspace`, `withWorkspace`, `snapshot` (sha256 of every file, used to prove read-only operations change nothing), `tamperStore` (edits SQLite bypassing triggers to test integrity checks), `spawnChild`/`finished`/`waitFor`.
- Gate helpers for deterministic races: `research/workbench/test/helpers/*-gate.ts` and `child-*.ts` with crash points (`crashAt`).
- Python builds Parquet/gzip fixtures in-test with DuckDB and `BytesIO`; module constants `DATE`, `AT`, `CASE` at file top.

**Location:**
- Never touch `data/`, `data/lab`, or the operator trials registry in tests. Workbench tests set `ALGORY_RESEARCH_TRIALS_DB` to a temp path when spawning children.

## Coverage

**Requirements:** None enforced. No coverage tooling or thresholds configured.

**View Coverage:**
```bash
bun test --coverage ./tests/feed-health.test.ts   # ad hoc only
```

## Test Types

**Unit Tests:**
- Pure/stateful modules driven through public methods with injected stores (`tests/feed-health.test.ts`, `tests/agent-streaks.test.ts`, `tests/alerts.test.ts`). Fail-closed and latch behaviors get explicit tests.

**Integration Tests:**
- Real SQLite, real temp files, real child processes: `tests/btc-stage-a-campaign.test.ts`, `tests/backup*.test.ts`, `research/workbench/test/jobs.test.ts`, `signed-submit-race.test.ts`, `jobs-init-race.test.ts`, `jobs-cancellation.test.ts`. Tests assert on durable state (row counts, artifact kinds, file hashes) and on refusals, not only return values.
- Python tests exercise the evidence scripts with synthetic data and assert on specific error messages.

**E2E Tests:**
- Playwright (`e2e/*.pw.ts`, `testMatch: '**/*.pw.ts'`), 45 s timeout, `workers: 1`, Microsoft Edge channel (`channel: 'msedge'`), projects `desktop-edge` (1440x900) and `mobile-edge` (390x844, touch). Trace and screenshot kept on failure. Requires `bun run build` first (copies `dist/`).
- Each spec picks a random port (`32000 + Math.floor(Math.random() * 10000)`), starts the server in a temp dir, polls `/api/health` until 200, and kills it in `finally` (SIGKILL fallback).
- Locators are role/label based (`getByRole`, `getByLabel`, `getByText(..., { exact: true })`); specs handle both desktop picker and mobile nav. Collect `pageerror` events and assert none.

## Common Patterns

**Async Testing:**
```typescript
async function ready(child, text = 'READY') {
  const s = track(child), deadline = Date.now() + 15000;
  while (!s.text.includes(text)) { if (Date.now() > deadline) throw new Error(`child did not print ${text}`); await Bun.sleep(10); }
}
```
- Bounded polling with a deadline instead of fixed sleeps; Playwright uses `expect.poll(...)`.

**Error Testing:**
```typescript
expect(verdict.allowed).toBe(false);
expect(verdict.reason).toContain('integrity');
```
```python
with self.assertRaisesRegex(ValueError, 'invalid market'):
    load_native(db, legacy, DATE)
```
- Assert both the refusal and its reason text; for CLIs assert `exitCode` and parsed JSON (`jobsCli(args, stdin)` returns `{ exitCode, json }`).

---

*Testing analysis: 2026-12-12*
