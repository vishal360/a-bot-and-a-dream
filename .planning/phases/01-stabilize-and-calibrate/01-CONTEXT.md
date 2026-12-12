# Phase 1: Stabilize and Calibrate - Context

**Gathered:** 2026-12-12
**Status:** Ready for planning
**Mode:** Smart discuss, infrastructure phase. No grey areas needed operator input.

<domain>
## Phase Boundary

This phase delivers four things:
- CI tests every push across all four suites (root Bun, Workbench, Python unittest, Playwright) on both Linux and Windows.
- The research environment is pinned and reproducible: Bun 1.4.4 everywhere, Python 3.12 with a hashed `uv` lockfile.
- The 3 failing Python tests are fixed, and a written re-pin policy covers protocol pins.
- The Stage A gate's false-pass rate on synthetic null families is at or below 5%, the cause of the old excess is documented, and a CI secret scan runs.

It also requires a per-session operator token for every state-changing server endpoint. This phase adds no trading features.

</domain>

<decisions>
## Implementation Decisions

### Locked by project constraints (from PROJECT.md, STATE.md and the operator)
- The 18 observer-pinned feed files must not change. They change only in deliberate feed releases.
- Evidence files, protocol pins and sealed holdouts are preserved. Holdouts stay sealed. Any re-pin (for example the stale `src/btc-stage-a.ts` pin in `item43_locked_replication`) is an explicit, documented act with a written reason. It is never a silent hash update.
- Do not launch any new live data capture, including candle capture.
- `server.ts` must never import the ExecutionCoordinator, the bridge or the testnet adapter.
- Calibration fixes the gate's false-pass rate on nulls only. The gate is never loosened so that real strategies pass. Diagnose the cause first and record it, then fix.
- The operator works on Windows. The Windows CI job is a first-class gate, not best-effort.
- The session-token design must keep the existing Windows launcher and the browser terminal working without manual token copying on the local machine.

### Operator decisions after research (2026-12-12)
- **Calibration:** measure the real production `evaluateStageA` gate on 200 synthetic null families for each of three null processes: i.i.d. random walk, dependent residual (autocorrelated, no edge) and volatility regimes. If any process exceeds 5% false passes, add a stricter extra condition on top of the existing pass. The gate can only get stricter. A property test must prove that the new gate never passes anything the old gate rejected. The new gate is a new versioned module, and the pinned `btc_trial_statistics.py` and `btc-stage-a.ts` are not edited. Pre-register the measurement plan before running it.
- **Merge blocking:** Claude sets up branch protection on `main` of `vishal360/a-bot-and-a-dream` with the gh CLI, requiring the CI checks to pass. Admin direct pushes stay allowed unless the operator says otherwise.
- **`uptill.txt`:** delete the stale tracked file in this phase. It remains recoverable from git history.

### Operator decisions after plan check (2026-12-12)
- **Launcher token storage:** the Windows launcher may store the operator token only DPAPI-encrypted (`ConvertFrom-SecureString`, CurrentUser scope), in a file whose ACL is restricted to the current user. It is never stored in plain text. The server never persists or logs the token, and removes `ALGORY_OPERATOR_TOKEN` from `process.env` after reading it, so child processes don't inherit it.
- **Gate tightening and old frozen studies:** if calibration shows a fix is needed, wiring the calibrated gate into the Stage A runner changes the engine identity. Old frozen plans and reports would then fail closed on the new code and verify only on their archived checkout. Before applying it, Claude must list every affected frozen Stage A plan (under `data/funding-evidence/` and `data/item58-*`), including any with unopened confirmation holdouts, and get the operator's explicit approval. The engine-identity check itself must never be weakened. The engine move is recorded in `research/protocol_pin_ledger.json` and `docs/PROTOCOL_PINS.md`.

### Operator decision during execution (2026-12-12, after plan 01-02)
- **`.gitattributes` exception for four item-43 plan files:** the operator approved editing `.gitattributes` for exactly these files, overriding the research note "never edit .gitattributes in this phase" for them only:
  - `research/item43_campaign_null_plan.json` and `research/item43_selection_null_plan.json` are marked `-text` and re-staged with `git add --renormalize`, so git stores their exact current mixed-ending bytes.
  - `research/item43_after_cost_power_plan.json` and `research/item43_prior_adjustment_plan.json` are marked `text eol=lf`.

  Working-tree bytes and every `PLAN_*` constant must stay byte-identical, which is verified by sha256 before and after. The fix must be proven with `research/test_protocol_pins.py` on fresh LF and `core.autocrlf=true` clones. No other `.gitattributes` line changes. It must land before plan 01-08.

### Claude's Discretion
Implementation choices not listed above are at Claude's discretion: CI layout, scanner choice, uv project layout and token mechanism. Base them on the research, codebase conventions and the ROADMAP success criteria.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `.github/workflows/ci.yml`: one job (Bun 1.4.4, `bun install --frozen-lockfile`, `npm ci` in research/workbench, `bun run check`).
- Python tests: `python -B -m unittest discover -s research -p 'test_*.py'`, with `ALGORY_RESEARCH_PYTHON` falling back to `Bun.which('python')`.

### Established Patterns
- Known issues are listed in `.planning/codebase/CONCERNS.md`, and test structure in `.planning/codebase/TESTING.md`.
- The Dockerfile and README say Bun 1.4.2 while CI uses 1.4.4. duckdb, pandas and nautilus_trader are unpinned.

### Integration Points
- Server routes live in `server.ts` and its routers. The Windows launcher is described in `docs/WINDOWS_LAUNCHER.md`.

</code_context>

<specifics>
## Specific Ideas

- Optional, not a tracked requirement: disable LangSmith tracing if it exists.
- This phase can run in parallel with planning for Phase 8 (the model router), which depends only on Phase 1.

</specifics>

<deferred>
## Deferred Ideas

None. The discussion stayed within phase scope.

</deferred>
