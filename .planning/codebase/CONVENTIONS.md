# Coding Conventions

**Analysis Date:** 2026-12-12

## Naming Patterns

**Files:**
- TypeScript source in `src/` and `scripts/` uses kebab-case, with a domain prefix: `src/feed-health.ts`, `src/btc-stage-a.ts`, `src/agent-workbench-actions.ts`, `src/alert-outbox.ts`.
- Tests mirror the module: `src/feed-health.ts` -> `tests/feed-health.test.ts`. Test helpers live in `tests/fixtures/*.ts` (kebab-case, named after the area, e.g. `tests/fixtures/btc-stage-a.ts`).
- Playwright specs use the `.pw.ts` suffix (not `.spec.ts`): `e2e/paper.pw.ts`.
- Python scripts in `research/` use snake_case with a verb or domain prefix (`audit_lighter_*`, `verify_*`, `btc_*`, `item43_*`, `collect_*`, `compare_*`). Python tests are `research/test_<module>.py`.
- The standalone workbench (`research/workbench/`) has its own `src/`, `test/` and `test/helpers/` (singular `test`, not `tests`).

**Functions:**
- camelCase in TypeScript (`freezeStageA`, `stageAConfidenceBps`, `executeJobCommand`). snake_case in Python (`plan_cases`, `load_native`).
- Factory/helper names in tests are short nouns or verbs: `status(...)`, `scratch()`, `priorStageA(...)`, `submit(...)`.

**Variables:**
- camelCase locals; UPPER_SNAKE for module constants (`BASE_WALL`, `DAY`, `HOUR`, `CHILD_JOB`, `WORKBENCH`, Python `FILE_BYTES`, `NEAR_NS`).
- Units go in the name: `healthyResumeMs`, `staleMs`, `NEAR_NS`, `FLOW_LOOKBACK_US`, `minimumHealthyFraction`, `costBps`.

**Types:**
- PascalCase `type` aliases are preferred over `interface` (`FeedPolicy`, `FeedEpisode`, `TrialAdmission`). Classes are PascalCase (`FeedHealthGuard`, `ResearchTrials`, `Workspace`, `JobStore`).
- Unions of string literals for states: `'healthy' | 'degraded' | 'unhealthy'`.
- Python test classes: `<Subject>Tests(unittest.TestCase)` (`ExitTradeActivityTests`).

## Code Style

**Formatting:**
- No Prettier, ESLint, Biome or `.editorconfig` is configured. Match the surrounding file.
- 2-space indent in TS, 4-space in Python. Single quotes in TS, double quotes for Python docstrings and some constants.
- Semicolons always in TS. Dense style: multiple short statements per line and object literals packed on one line are normal (see `tests/feed-health.test.ts`, `research/workbench/test/helpers/fixtures.ts`). Lines frequently run 120-200 chars.
- Underscore numeric separators for large literals: `86_400_000`, `3_600_000`.

**Linting:**
- None. Type checking is the only static gate: `bun run typecheck` (`tsc --noEmit`) with `strict: true`, `moduleResolution: Bundler`, `types: ["bun"]` in `tsconfig.json`. It includes `src`, `tests`, `scripts/*.ts`, `e2e`, `playwright.config.ts`, `vite.config.ts` (not `research/workbench`, which has its own `research/workbench/tsconfig.json`).
- `any` is accepted in tests (`overrides: any = {}`, `as any`) and in thin helpers; avoid it in `src/`.

## Import Organization

**Order:**
1. Test framework (`bun:test`, `@playwright/test`) or Node/Bun built-ins (`bun:sqlite`, `node:fs`, `node:os`, `node:path`).
2. Third-party packages (`@langchain/langgraph`).
3. Relative imports of code under test (`../src/...`, `../scripts/...`), then local fixtures/helpers (`./fixtures/...`, `./helpers/...`).

- Use the `node:` prefix for built-ins. Use `import type` / inline `type` for type-only imports (`import type { Store } from './store'`, `type JobState`).
- Relative imports have no file extension (`'../src/feed-health'`).
- Python: stdlib first (alphabetical, `from x import` and `import x` intermixed), then sibling research modules imported flat by module name (`from verify_btc_funding_coverage import pinned_json, require`). Optional deps use `try: import duckdb / except ImportError: duckdb = None`.

**Path Aliases:**
- None. ESM only (`"type": "module"`).

## Error Handling

**Patterns:**
- Fail closed. Guards return a verdict with a reason rather than throwing (`FeedHealthGuard.verdict()` returns `{ allowed, state, reason }`); unknown or missing input counts as unhealthy (`src/feed-health.ts`).
- Validate at boundaries and throw `Error` with a specific message; Python uses a shared `require(condition, message)` that raises `ValueError` (`research/verify_btc_funding_coverage.py`). Tests assert the message with `assertRaisesRegex`.
- Inputs that feed evidence are pinned by hash and size (`pinned_json(path, pin, max_bytes)`); reject on mismatch.
- Commands accepted from outside are typed, bounded, and unknown/oversized fields are refused (`research/workbench/src/jobs.ts`, `parseJobCommand`).
- Latching failures: an integrity failure stays set until restart (`integrityFailed`).
- Child-process protocols print `RESULT <json>`, `REPORT <json>` or `REFUSED <reason>` lines on stdout; callers parse by prefix.

## Logging

**Framework:** Not detected. No logging library. Operational state is recorded in SQLite stores (`src/store.ts`) and evidence files, not log lines.

**Patterns:**
- Do not add console logging to `src/` modules. Record durable facts via the store or return them in status objects.
- `cv_debug.log` at the repo root is a stray artifact, not a logging convention.

## Comments

**When to Comment:**
- Comment the invariant or intent, not the mechanics. TSDoc `/** ... */` on exported types, fields and classes explains policy (`/** Fail-closed feed verdict for automated exposure. ... */`).
- Test files open with an isolation note when relevant (`// Isolation: temporary workspaces only; ...` in `research/workbench/test/jobs.test.ts`).
- Python modules start with a one-line docstring describing purpose; functions are mostly uncommented.

**JSDoc/TSDoc:**
- Used on types and helpers where behavior is non-obvious; no `@param`/`@returns` tags.

## Function Design

**Size:** Small helpers are common, but long single functions exist in scripts and tests. Prefer small pure functions that take explicit time arguments (`guard.sample(status, monoMs, wallMs)`; `guard.verdict(monoMs)`) so tests do not need real clocks.

**Parameters:** Positional for few arguments; an options object for several (`spawnChild({ labDir, run, mode, ... })`). Defaults via destructuring or default params. Inject dependencies (store, checkpointer, policy) through the constructor or argument: `new FeedHealthGuard(new Store(':memory:'), policy)`, `executeJobCommand(dir, command, memory())`.

**Return Values:** Plain data objects (`{ allowed, state, reason }`, `{ exitCode, json }`). Nullable fields use `null`, not `undefined` (`end: null`, `reason: string | null`).

## Module Design

**Exports:** Named exports only; no default exports. Classes and pure functions are exported side by side with their types.

**Barrel Files:** Not used. Import directly from the module file.

## Project Skills

Not applicable. `.claude/` contains only `settings.local.json`; there is no `.claude/skills/` directory. `.agents/` does not exist.

---

*Convention analysis: 2026-12-12*
