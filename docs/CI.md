# CI

The workflow is `.github/workflows/ci.yml` ("Verify terminal"). It runs on every push, every
pull request and on manual `workflow_dispatch`. It has no schedule; the nightly run belongs to
the null-calibration workflow (see below). Workflow permissions are `contents: read`.

## Gap closure (2026-12-13)

The first push to `main` tested `3a9fa4c63647181945d10d23e98c8781ccc803a8`. [Verify terminal 49099837993](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49099837993) failed on attempt 1. Linux passed in 7m00s and the secret scan passed in 10s, including the independent 64-hex signer test. Windows failed in 7m16s before Playwright. The two full-minute disk replay fixtures took 15.65s and 13.93s. The 14-layout registry check took 5.92s. All exceeded Bun's default 5s timeout. The correction gives these three fixtures 45s, 45s and 20s respectively. Their assertions and simulated clocks stay unchanged. No workflow rerun was requested.

[Null calibration 49099838016](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49099838016) passed on attempt 1 for that push. All 12 shards and the merge succeeded. The merge RESULT and [receipt artifact 16670298081](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49099838016/artifacts/16670298081) agree. The base gate on the 90-day measurement seeds admitted 0/200 independent families, 0/200 dependent-residual families and 1/200 volatility-regime families. All 600 rows and the plan and source hashes matched the registered measurement. The separate per-process ceiling was 10/200. This checks false passes under those synthetic conditions. It provides no profitability evidence.

[Verify terminal 49103280200](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49103280200) tested `c1cff779d7da7eb21cba68bb167b69b45a3dce0b` on push, attempt 1. Linux passed in 6m05s and the secret scan in 9s. Windows passed the corrected root suite and Workbench, then failed with 25/26 browser cases in a 12m23s job. The mobile Workbench actions server exited with code 1 before health verification. This was not a poll timeout. The old fixture discarded stderr, so a port collision is a plausible cause, not a confirmed one. In `650255b` the fixture requests an OS-assigned port, waits for the actual child to announce it and retains that origin on restart. A bounded error classifier can report known startup failures without exposing arbitrary logs.

[Verify terminal 49105873086](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49105873086) tested `2547db8178f16442d59e0500c31b6cc3c0a31ea2` on push, attempt 1. Linux passed in 6m29s and the secret scan in 6s. Windows reached 25/26 Edge cases in 11m40s. Both Workbench servers started. The desktop case failed waiting for the workspace picker after creation. The network trace in artifact 16673655649 showed the POST returned 200 in 4.277s and the subsequent GET had not finished when the 5s assertion expired. Command-dependent checks now use a 30s budget, aligned with the subprocess limit. This does not retry the command, change a production timeout or extend unrelated assertions.

[Verify terminal 49107710225](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49107710225) passed on **attempt 1** for the `main` push at `0cc784c641dfc5ad3c6b61f175a276a4a96bf9e8`. Windows kept its default short TEMP. There was no long-path override or five-second health timeout. The secret scan took 7s and included the independent 64-hex signing key check.

| Job | Duration | Root passed / skipped | Workbench passed / skipped | Research passed / skipped | Azure passed | Edge passed |
|---|---:|---:|---:|---:|---:|---:|
| Windows | 11m02s | 1,307 / 20 | 85 / 7 | 167 / 1 | 38 | 26 / 26 |
| Linux | 6m49s | 1,303 / 24 | 85 / 7 | 166 / 2 | 38 | 26 / 26 |

The three earlier failures remain visible. No failed workflow was rerun to obtain a pass. Through `0cc784c` the corrections changed tests and documentation, not the engine, calibration inputs or workflows. Later, `d28a5a3` changed only the Windows root step of the terminal workflow; the calibration workflow is unchanged. The calibration evidence belongs to `3a9fa4c` only. No scheduled run had appeared when checked on 2026-12-13. The 03:17 UTC schedule is configured, not independently observed.

[Verify terminal 49108968533](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49108968533) tested the documentation-only push `a138f17e87fd17b18d59e3e0add0b365f648c5a3` on attempt 1. Linux passed in 6m09s and the secret scan in 9s. Windows failed in 8m33s before Edge. The two SQLite migration tests in `tests/research-holdouts.test.ts` took 13.28s and 16.70s, up from 0.42s and 0.64s for the identical test and implementation on the preceding push. Both hit Bun's five-second default. This broke the consecutive-pass requirement.

The Windows root suite now sets a 30s Bun default for tests without a specified budget. A local Bun 1.4.4 probe accepted a 5.2s case and still failed a deliberately over-budget case at its explicit 50ms limit. There are no automatic retries. Local defaults, Linux, the Workbench, browser tests, production deadlines and the 45-minute CI job limit are unaffected. Slow tests without their own deadline can now take longer to report a hang on Windows CI.

The local run of that Windows command found a separate fault before publication. The piped-stdout operator banner test guessed port 56216, which falls inside a Windows excluded range (56133-56232 on the operator machine), and the server exited after 137 ms. In `635af00` both operator tests start with `PORT=0` and read the announced listener through one stdout reader that still feeds the no-leak assertions. The local Windows root check then passed 1,307 tests with 20 skips and zero failures, and the build passed.

[Verify terminal 49118090128](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49118090128) passed on **attempt 1** for the `main` push at `635af00a89bcc37e5b0792913731a460d579ba63`. Windows used `C:\Users\RUNNER~1\AppData\Local\Temp` with no override and ran `bun test ./tests --timeout "30000"`. The secret scan took 8s, and both planted-key self-tests (AWS/PEM and 64-hex) were detected before the clean full-history scan.

| Job | Duration | Root passed / skipped | Workbench passed / skipped | Research passed / skipped | Azure passed | Edge passed |
|---|---:|---:|---:|---:|---:|---:|
| Windows | 10m33s | 1,307 / 20 | 85 / 7 | 167 / 1 | 38 | 26 / 26 |
| Linux | 6m31s | 1,303 / 24 | 85 / 7 | 166 / 2 | 38 | 26 / 26 |

The push that adds this record is the second consecutive check. Its result is recorded in `01-24-SUMMARY.md` and the Phase 1 check-in, so no further record-only push is needed. Null calibration did not trigger on these pushes because no calibration path changed; its evidence remains run 49099838016 on `3a9fa4c`.

## Jobs and check names

| Check name | Runner | What it runs |
|---|---|---|
| `suites (ubuntu-latest)` | ubuntu-latest | All four suites: root Bun, Workbench, Python unittest, Playwright |
| `suites (windows-latest)` | windows-latest | The same four suites on Windows |
| `secret-scan` | ubuntu-latest | gitleaks self-test, then a scan of the full git history |

The matrix uses `fail-fast: false`, so a failure on one OS does not cancel the other.

## What each `suites` step proves

| Step | Proves |
|---|---|
| setup-bun `1.4.4` | The suites run on the pinned Bun version |
| setup-uv `0.13.15` | The research environment is built by the pinned uv |
| Show the runner TEMP (Windows) | The log records the runner's 8.3 short TEMP (`C:\Users\RUNNER~1\...`) |
| Bun version pins (Linux) | `Dockerfile` uses only `oven/bun:1.4.4` and README says "tested with 1.4.4" (STAB-04) |
| `bun install --frozen-lockfile` | Root dependencies match `bun.lock` exactly |
| `npm ci` in `research/workbench` | Workbench dependencies match its `package-lock.json` |
| `uv lock --check --project research` | `research/uv.lock` is current for `research/pyproject.toml` |
| `uv sync --project research --locked --group reporting` | The locked Python 3.12 environment installs from hashed wheels |
| Research import smoke | arch 8.0.0, duckdb 1.5.6, pandas 2.x, statsmodels and nautilus_trader import under Python 3.12 |
| `ALGORY_RESEARCH_PYTHON` | Any Python the root suite spawns is the locked venv interpreter |
| Python unittest (`research`, `scripts/azure`) | Both Python suites pass in the locked environment |
| Root suite | Linux: `bun run check`. Windows: `bun run typecheck && bun run test --timeout 30000 && bun run build`. Both run the same root tests before the production build. |
| `bun test ./test` in `research/workbench` | The Workbench suite |
| Ensure Microsoft Edge | Edge is present; installs it only when missing |
| `bun run test:e2e` | Playwright desktop and mobile Edge projects |
| Upload Playwright report | On e2e failure, `playwright-report/` and `test-results/` are kept as artifact `playwright-<os>` |

## Secret scan

The `secret-scan` job checks out the full history (`fetch-depth: 0`) and downloads the gitleaks
8.30.1 Linux x64 tarball. It verifies the tarball with `sha256sum -c` against a digest written
literally in the workflow, not against a downloaded checksums file.

Every gitleaks call passes `--config .gitleaks.toml` and `--gitleaks-ignore-path .gitleaksignore`
explicitly. gitleaks only auto-detects these files in the scanned directory, so without the flags
the self-test would run default rules and would not prove that our config leaves real keys visible.

1. **Planted-key self-test.** At runtime the job writes an AWS-style access key id and a PEM
   private-key block into `$RUNNER_TEMP/planted`, assembled from fragments so no detectable key is
   ever committed. It scans that directory with `--exit-code 3` and fails unless the exit code is 3.
2. **Hex self-test.** A separate scan must catch a synthetic 64-hex signing key in `signer.env` with exit code 3. The other fixtures cannot make this check pass.
3. **History scan.** `gitleaks git .` scans every commit with `--exit-code 1`. On failure the job uploads the SARIF report as `gitleaks-sarif`.

On 2026-12-13 the operator approved narrowing the hex exception. The default rules stay enabled.
For `generic-api-key`, `condition = "AND"` requires both the exact reviewed checksum of
`binance/raw/funding_api_probe.json` and the exact path of its single archived manifest,
`data/qualia-audit-20261204-23cce2d5/ALGORY-Codex-Handoff/algory-qualia-results/03-checks/checks-manifest.json`.
A different 64-hex value in that same file still gets scanned. `.gitleaksignore` lists the exact
fingerprints of two synthetic test fixtures. Any new finding fails the job. Never add a finding to
the ignore file without the operator checking it, and never add `gitleaks:allow` comments to files
under `data/`, whose bytes are pinned.

## Windows facts

- **8.3 short TEMP.** The Windows runner keeps its default short path. The root and workbench
  `bunfig.toml` test preloads resolve the temporary directory before test modules create scratch
  paths. They set `TEMP`, `TMP` and `TMPDIR` for the test process. Pass the resolved environment
  explicitly to child processes that build their own scratch paths. The production path guards
  and the Python suites still run with their original protections.
- **Line endings in the review archive.** A `core.autocrlf=true` clone (the Windows runner
  default) shows 19 files under `data/qualia-audit-20261204-23cce2d5/` as modified, because of a
  nested `.gitattributes` in that archive. The workflow has no "clean working tree" check for this
  reason. If one is ever added, it must exclude that path.
- **Edge.** Ubuntu and Windows runner images ship Microsoft Edge. The workflow checks
  `microsoft-edge-stable`/`microsoft-edge` on Linux and the standard `msedge.exe` paths on Windows,
  and runs `bun node_modules/@playwright/test/cli.js install msedge` only when Edge is missing
  (with `sudo` on Linux).
- `tests/dashboard-launcher.test.ts` runs only on Windows, so the Windows leg is the first place
  it runs in CI.
- **pwsh 7 module path.** `run:` steps on the Windows runner use PowerShell 7, which sets
  `PSModulePath` for its own modules. A Windows PowerShell 5.1 child (`powershell.exe`, as the
  launcher uses) that inherits it can fail to load `Microsoft.PowerShell.Security` (`Get-Acl`,
  `Set-Acl`, `ConvertTo-SecureString`). `Dashboard.cmd` never runs with that variable, so the
  launcher test removes `PSModulePath` from the environment of its `powershell.exe` children.

## Playwright

Since plan 01-03, every non-ingest POST needs the `X-Algory-Operator` session header. Plan 01-14
moved the e2e specs to that flow, and the Playwright step passes on both OSes (24 tests across
the desktop-edge and mobile-edge projects). It is deliberately not `continue-on-error`.

## First green run (plan 01-08)

- Run [49044635248](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49044635248) on
  `main` at `dbac4d6`: all three checks concluded `success`.
- Check names as GitHub reports them (`gh api repos/vishal360/a-bot-and-a-dream/commits/<sha>/check-runs --jq '.check_runs[].name'`):
  `suites (ubuntu-latest)`, `suites (windows-latest)`, `secret-scan`.
- Windows TEMP printed by the workflow: `TEMP=C:\Users\RUNNER~1\AppData\Local\Temp TMP=C:\Users\RUNNER~1\AppData\Local\Temp`
  (the 8.3 short form). The Python suites passed under it.
- Edge: already installed on both images ("Edge present" on Linux and Windows); no install ran.
- Windows launcher test: reported `(pass) Windows launcher ...`, not skipped.
- Counts in that run, Windows / Linux: Python research 164 / 164 (1 / 2 skipped), scripts/azure 38 / 38,
  root Bun 1274 pass 20 skip / 1273 pass 21 skip, Workbench 85 pass 7 skip on both, Playwright 24 passed on both.
- Failure probe: run [49045425940](https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49045425940) on the throwaway branch `gsd/phase-01-failure-probe` (commit `ffaabe4`, one test expecting 1 to be 2). `suites (ubuntu-latest)` and `suites (windows-latest)` both concluded `failure` at the root suite step; the branch was then deleted on the remote and locally.

Triage fixes, one line each (runs 49037962941 to 49042969293):

- `ea5b8b4` Python unittest (research), both OSes: `item66_shadow_priced_uncertainty.py` spawned the
  operator machine's `../.tools` Bun path; it now falls back to the Bun on PATH, like the unpriced module.
- `3dcbc55` launcher test, Windows: a cold Start hands its inherited stdout/stderr pipes to the
  long-lived server, so `Bun.spawnSync` waited for its 60 s timeout. Launcher output now goes to files.
- `7929321` candle recorder, Windows flake: `renameSync` onto the heartbeat failed with `EPERM` for up
  to about 1.4 s after the first heartbeat was published by link + unlink. The rename now retries only
  that Windows sharing error on a regular-file target, for at most 3 s.
- `d1417cc`, `178d9ac` launcher test cleanup: a bounded `EBUSY` wait, then diagnostics naming the files
  and processes left in the fixture root. They showed a cold Start that spawned the server but never
  wrote `owner.json`.
- `dbac4d6` launcher test, Windows: removes the pwsh 7 `PSModulePath` for its `powershell.exe` children
  (see "Windows facts"), and cleanup no longer hides the first assertion failure.

## Action pinning

Every third-party action is pinned to a full 40-character commit SHA with a trailing comment
naming the release (`actions/checkout` v7.0.1, `oven-sh/setup-bun` v2.2.0, `astral-sh/setup-uv`
v10.4.2, `actions/upload-artifact` v7.0.2). Resolve a new SHA with
`gh api repos/<owner>/<repo>/git/ref/tags/<tag>` and, for annotated tags, dereference with
`gh api repos/<owner>/<repo>/git/tags/<sha>`. Checkouts use `persist-credentials: false`.

## Real BTC worker tests (`ALGORY_VERIFY_REAL_BTC_WORKER`)

`ALGORY_VERIFY_REAL_BTC_WORKER=1` is not set in Phase 1 CI. Reasons:

1. Those tests (`tests/btc-stage-a*.test.ts`, `tests/btc-preflight-binding.test.ts`) have
   130-150 s timeouts and would run on both OS legs of every push.
2. The uv lock moves numpy 2.4.6 to 2.5.5 and scipy 1.17.1 to 1.18.1. That can change bootstrap
   draws behind their fixed expectations, which would turn this phase into rewrites of evidence
   expectations.
3. The null-calibration job (plans 01-07 to 01-12) already runs the real Python worker through the
   unmodified `evaluateStageA` on every Stage A change and nightly. That covers the spawn, hash-echo
   and interval-parsing integration.

Plan 01-09 runs the real-worker tests once locally and records the result for a later phase.
`ALGORY_RESEARCH_PYTHON` still points at the uv venv in the suites job.

## LangSmith tracing

The workflow sets `LANGSMITH_TRACING=false` and `LANGCHAIN_TRACING_V2=false` for every job. Code
already disables tracing (`src/agent-workbench-actions.ts` forces `LANGSMITH_TRACING=false`); the
workflow variables add a second layer. CI holds no LangSmith or Gemini credentials.

## Null calibration

First successful run on main: run 49047718086,
https://github.com/vishal360/a-bot-and-a-dream/actions/runs/49047718086 (push of `6b406ee`). The
workflow is `.github/workflows/null-calibration.yml` ("Null calibration"). It runs the Stage A gate
in force over 200 synthetic null families for each of the three null processes (`iid`,
`dependent-residual`, `volatility-regimes`). It fails if any process has more than 10/200 false
passes.

**Gate in force.** The workflow reads `gateInForce` from
`research/stage_a_null_calibration_decision.json` with `jq` at run time instead of hardcoding it.
Today that is decision `no-gate-change`, gate `base`, seed set `measurement` (family indexes of
the pre-registered measurement set). If the decision file ever sets `inflation`, the shard step
fails closed, because the harness only implements the base gate.

**Triggers and why.** The cadence is `path-filtered-nightly`, the pre-registered rule for a run
longer than about 10 minutes. Plan 01-09 measured 8,406,495 ms of summed computeMs (140.1 min,
23.5 min wall time with six local shards). The workflow runs on:

- `push` to `main` and `pull_request`, both with the same paths filter: `src/btc-stage-a.ts`,
  `src/btc-stage-a-*.ts`, `src/btc-trial-decision.ts`, `src/btc-statistics-worker.ts`,
  `src/btc-statistics-input.ts`, `src/btc-hourly-breakout.ts`, `src/btc-history-schedule.ts`,
  `src/paper-math.ts`, `research/btc_trial_statistics.py`, `research/pyproject.toml`,
  `research/uv.lock`, `research/stage_a_null_calibration_*.json`, `scripts/stage-a-null-*.ts` and
  the workflow file itself. Keep the two lists identical.
- `schedule` nightly at 03:17 UTC (`17 3 * * *`).
- `workflow_dispatch`.

**Jobs.** `shard` is a 12-way matrix (`fail-fast: false`, 40 min timeout). The count is
ceil(8,406,495 ms / 8 min) = 18, capped at the plan's maximum of 12. Each shard syncs the locked
research venv, points `ALGORY_RESEARCH_PYTHON` at it, and runs
`stage-a-null-calibration.ts run --shard i/12`. It uploads `shard-i.json` even when the shard exits
1, so the receipt can still be written. `null-calibration` (the check name) waits for all shards,
merges them, and always uploads `receipt.json` as artifact `null-calibration-receipt` (90-day
retention). The merge exits 1 when any process exceeds 10/200 and 2 when it refuses missing,
overlapping or inconsistent shards. Either exit fails the job.

**First run.** Wall time was 4.2 min (251,651 ms). Summed computeMs was 2,330,249 ms (38.8 min).
Linux runners with one shard each are faster than the six-way-contended Windows measurement.
Receipt runtime: Bun 1.4.4, linux, Python 3.12.16, arch 8.0.0, numpy 2.5.5.

| Process | Families | False passes | Wilson 95% | Accepted (max 10) |
|---|---|---|---|---|
| `iid` | 200 | 0 | 0 to 0.0188 | yes |
| `dependent-residual` | 200 | 0 | 0 to 0.0188 | yes |
| `volatility-regimes` | 200 | 1 (family 129, `btc-hourly-failed-auction-v1`) | 0.0009 to 0.0278 | yes |

All 600 receipt rows are byte-identical to the Windows rows in
`research/stage_a_null_calibration_measurement_receipt.json`, so the gate result reproduces
across operating systems.

**Run it manually.** A `workflow_dispatch` run on the same commit (run 49048206321) also concluded
success. Use `gh workflow run "Null calibration" --ref main`, then
`gh run watch <id> --exit-status` and `gh run download <id> -n null-calibration-receipt`.

**Required check: no.** GitHub leaves a required check pending forever when a paths filter skips
the workflow, which would block every unrelated PR. The required checks stay `secret-scan`,
`suites (ubuntu-latest)` and `suites (windows-latest)`. A calibration regression fails the
workflow on the matching push or PR and in the nightly run.

## Branch protection

Set on 2026-12-13 by plan 01-13 with
`gh api -X PUT repos/vishal360/a-bot-and-a-dream/branches/main/protection`. The check names
were read from the check runs of the green "Verify terminal" run 49048850380 on commit
`b7084ae`, where all three concluded success under the GitHub Actions app (id 15368).

Effective settings, read back from `GET .../branches/main/protection`:

| Setting | Value | Meaning |
|---|---|---|
| Required status checks | `secret-scan`, `suites (ubuntu-latest)`, `suites (windows-latest)` (app id 15368) | A PR into `main` cannot merge until all three pass on its head commit |
| `strict` | false | The PR branch need not be rebased onto the latest `main` before merging; this avoids forced rebases for a single operator, and the checks are still required on the PR head |
| `enforce_admins` | false | Admins (the operator) can push directly to `main` and can override a blocked merge. Everyone else must go through a PR with passing checks |
| `allow_force_pushes` | false | Nobody can force-push `main` |
| `allow_deletions` | false | Nobody can delete `main` |
| Required PR reviews | none | A solo operator has no second reviewer |
| Push restrictions | none | |
| `required_linear_history` | false | |

`null-calibration` is not required. Its cadence in
`research/stage_a_null_calibration_decision.json` is `path-filtered-nightly`, and GitHub leaves
a required check pending forever when a paths filter skips the workflow, which would block every
unrelated PR (see "Null calibration" above).

To inspect the settings:
`gh api repos/vishal360/a-bot-and-a-dream/branches/main/protection`.

**Probe PR (2026-12-13).** PR #1, https://github.com/vishal360/a-bot-and-a-dream/pull/1, came
from the throwaway branch `gsd/phase-01-merge-probe` (head `76e1565`). It added
`tests/zz-merge-probe.test.ts`, one test that expects 1 to be 2. The push and pull_request events
each ran "Verify terminal" (runs 49049907865 and 49049912112), with these results:

| Check | Conclusion (both runs) | Cause |
|---|---|---|
| `suites (ubuntu-latest)` | FAILURE | root suite: 1273 pass, 1 fail (`deliberate merge-blocking probe`) |
| `suites (windows-latest)` | FAILURE | root suite: 1274 pass, 1 fail (`deliberate merge-blocking probe`) |
| `secret-scan` | SUCCESS | |

`gh pr view 1 --json mergeStateStatus` reported `BLOCKED` (with `mergeable` `MERGEABLE`, so there
was no conflict and the failing required checks were the only blocker). The PR was closed without
merging (`CLOSED unmerged`). The branch was deleted on origin and locally, and
`tests/zz-merge-probe.test.ts` never reached `main`.
