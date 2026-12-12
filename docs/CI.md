# CI

The workflow is `.github/workflows/ci.yml` ("Verify terminal"). It runs on every push, every
pull request and on manual `workflow_dispatch`. It has no schedule; the nightly run belongs to
the null-calibration workflow (see below). Workflow permissions are `contents: read`.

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
| Long-path TEMP (Windows) | See "Windows facts" |
| `bun run check` | Typecheck, root `bun test ./tests`, and the production build |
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
2. **History scan.** `gitleaks git .` over every commit with `--exit-code 1`. On failure the SARIF
   report is uploaded as artifact `gitleaks-sarif`.

`.gitleaks.toml` keeps the default rules and adds one allowlist: a value that is exactly a
64-character lowercase hex string (a sha256 digest in an evidence manifest) is not a
`generic-api-key` finding. There is no path allowlist. `.gitleaksignore` lists the exact
fingerprints of two synthetic test fixtures. Any new finding fails the job. Never add a finding to
the ignore file without the operator checking it, and never add `gitleaks:allow` comments to files
under `data/`, whose bytes are pinned.

## Windows facts

- **8.3 short TEMP.** GitHub Windows runners set `TEMP` and `TMP` to the short name
  `C:\Users\RUNNER~1\AppData\Local\Temp`. About 88 root Bun tests build scratch directories from
  `tmpdir()` without resolving the path, and the unchanged path-alias guards (for example in
  `src/path-safety.ts`) then refuse them. The same happens on any machine with a short-name TEMP.
  The Windows leg therefore sets `TEMP` and `TMP` to a long-path directory
  (`<workspace>\..\ci-tmp`, resolved with `(Get-Item ...).FullName` and checked for `~`) through
  `GITHUB_ENV`. This changes the CI environment only; no guard is weakened.
  The Python suites run before that step, so they still run under the short TEMP and prove the
  alias-safe scratch roots from plan 01-02. The long-term fix is to resolve scratch roots in the
  Bun tests; it is tracked in `.planning/phases/01-stabilize-and-calibrate/deferred-items.md`.
  Once it lands, remove the long-path TEMP step.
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

## Expected Playwright failures until plan 01-14

Since plan 01-03, every non-ingest POST needs the `X-Algory-Operator` session header. The e2e
specs are updated in plan 01-14, so the Playwright step is expected to fail on both OSes until
then. It is deliberately not `continue-on-error`. Plan 01-08 triages the first runs after 01-14.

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

To be filled in by plan 01-12.

## Branch protection

To be filled in by plan 01-13.
