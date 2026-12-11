# Agent Workbench dashboard actions (synthetic fixtures only)

**AI agents → Agent Workbench** can now create a named fixture workspace, submit a job from the
fixed synthetic catalog, and **Run**, **Cancel**, **Retry** and **Reconcile** jobs. While a job is
running or cancelling it polls the durable view every 2 seconds and refreshes the run artifacts.

Everything stays synthetic: no market or personal data, no network, models, holdouts, risk,
orders, execution, release or promotion authority. The underlying model is unchanged
([jobs](AGENT_WORKBENCH_JOBS.md), [workbench](AGENT_WORKBENCH.md)).

## How it works

| Piece | File |
| --- | --- |
| Typed actions, body bound, fixed subprocess, worker table | `src/agent-workbench-actions.ts` |
| Routes | `src/server.ts`: `POST /api/agents/workbench/actions`; `GET /api/agents/workbench` (adds `catalog`); `GET /api/agents/workbench?workspace=<name>` (adds `dashboardWorkers`) |
| UI | `src/web/AgentWorkbenchPanel.tsx`, styles in `src/web/agents.css` |
| Tests | `tests/agent-workbench-actions.test.ts`, `e2e/workbench-actions.pw.ts` |

**Root dependencies only.** The server never imports `research/workbench/src/jobs.ts` or
LangGraph. It imports the root-safe `workspace.ts`, `job-store.ts` and `hypothesis.ts`, as the
read view already did. Each job action runs one fixed subprocess:

```
<running bun> research/workbench/src/jobs-cli.ts exec --lab-dir <server data/lab>/<workspace>
```

- **No shell:** argv is an array; one typed JSON command goes on stdin.
- **Working directory:** `research/workbench`.
- **Environment:** only `PATH`, `SystemRoot`/`windir`, `TEMP`/`TMP`/`TMPDIR`, `HOME`/`USERPROFILE`,
  `LOCALAPPDATA`/`APPDATA` and `LANG`, plus tracing forced off. No keys, tokens or LangSmith settings.
- **Path:** the lab root is fixed when the server starts (`resolve('data/lab')`). Requests supply
  only a validated workspace name, so no request can choose a path or a command.

**Action body** (at most 4 KiB, checked against `Content-Length` and while streaming). The usual
localhost Host check and same-origin JSON check apply. Exact fields only:

```json
{ "action": "create-workspace", "workspace": "demo" }
{ "action": "submit", "workspace": "demo", "run": "first", "hypothesis": "synthetic-drift-demo", "seed": 7, "bars": 500 }
{ "action": "run" | "cancel" | "retry", "workspace": "demo", "jobId": "<uuid>" }
{ "action": "reconcile", "workspace": "demo" }
```

- `seed` and `bars` are optional.
- There is no `exec`, `work`, `status` passthrough, reference, reason or path field.
- Cancel always sends the fixed reason `dashboard request`.

**Responses** omit host paths and PIDs. They return `job { jobId, runName, state, effectiveState,
attempt, updatedAt }`, `deduplicated`, `changed` and a note; for `reconcile`, job-ID lists. Status
codes:

| Code | Meaning |
| --- | --- |
| 200 | Action processed. Run returns once its worker is launched. |
| 400 | Bad body, field or value |
| 403 | Host/Origin/content-type check failed |
| 404 | Unknown workspace or job |
| 409 | Refused by the job store (wrong state, duplicate name with a different request, duplicate run click, existing directory) |
| 413 | Body over 4 KiB |
| 429 | Too many concurrent actions or workers |
| 503 | A Workbench process could not start or did not return its response |
| 504 | A quick command passed 30 s; refresh status, the store is authoritative |

## Run and the event loop

- **Quick actions** (`submit`, `cancel`, `retry`, `reconcile`) await their subprocess
  asynchronously, with a 30 s timeout and at most 4 at once. `create-workspace` runs in process
  (`initWorkspace`); it never adopts an existing directory.
- **Run** first checks that the job's durable state is `queued`. It then starts a separate
  `work` process for exactly that job and returns immediately. The server never waits for it.
- **Dedup:** the worker's own claim in the job store is the authoritative dedup. A second worker
  for the same job is refused by the store, and a duplicate click is refused early.
- **Limits:** at most 2 dashboard workers at once.
- **Worker table:** `dashboardWorkers` is process-local (`processLocal: true`), showing active
  workers and the last 20 exits with any refusal note. It is not job truth. After a dashboard
  restart it is empty, while the job store still shows the job `running` with its live worker.
  If that worker died, the job shows "reconciliation pending"; press **Reconcile jobs**.
- **Shutdown:** a worker is not killed when the dashboard stops. Use **Cancel** (cooperative, at
  the next safe boundary) or let it finish.

## Requirements

- **Root install:** `bun install --frozen-lockfile` is enough to build, typecheck, show history,
  create workspaces, and submit, cancel, retry and reconcile jobs. The jobs CLI loads LangGraph
  only inside `work`.
- **Run:** additionally needs the pinned Workbench package:
  `npm ci --prefix research/workbench --ignore-scripts --no-audit --no-fund`. Without it the
  worker refuses before claiming; the job stays `queued` and the panel shows a "Last dashboard
  worker note" naming `@langchain/langgraph-checkpoint-sqlite`.

## Operator use

1. Start the dashboard (launcher port 3001) and open **AI agents**.
2. If no fixture exists, enter a new workspace name (lowercase letters, digits, hyphens) and
   press **Create workspace**. Otherwise pick one, or open **New fixture workspace**.
3. Enter a run name, choose a catalog hypothesis and an optional seed, then press **Submit job**.
   Submitting the same request again says "Already submitted". The same run name with a
   different request is refused; choose a new name.
4. Press **Run** on a queued job. The status line and job states update while it runs. When done,
   the run's three artifacts and the review verdict appear under its run entry.
5. **Cancel** is immediate for queued, failed and interrupted jobs. For a running job it records
   the intent, and the worker stops at its next safe boundary; the panel shows
   "Cancellation requested" until a final state.
6. **Retry** re-queues a failed or interrupted job on the same run and trial.
7. **Reconcile jobs** settles jobs whose worker died.

The CLI keeps working on the same stores. Keyboard: every control is a native button, input or
select, the status line is `aria-live`, errors use `role="alert"`, and the forms wrap on phones
with 44 px touch targets.

## Capability limits

- Synthetic catalog only (`synthetic-drift-demo`, `synthetic-reversion-demo`). There are no
  references, file inputs, real strategies, data or models.
- No holdout, registry lane change, risk, order, release or promotion path is reachable.
  Fixture trials live in each workspace's private registry.
- **Cancellation:** cooperative and never instant. A worker on another host is shown but cannot
  be reconciled from here.
- **Process liveness:** workers and run leases record an exact process start identity (see
  [jobs: process identity](AGENT_WORKBENCH_JOBS.md#process-identity-and-pid-reuse)). A reused PID no
  longer keeps a dead worker's job **Running**. A job shown as **Worker liveness unknown · not taken
  over** is deliberately left alone; **Reconcile jobs** reports it as left alone.
- **Worker start failures:** if the worker cannot start (503), or exits at once without a result
  (for example a missing pinned package), nothing is claimed. The job stays queued and the panel
  shows the newest worker note as an alert. Fix the cause and press **Run** again.
- **Dashboard stop:** a worker started by the dashboard keeps running after the dashboard
  stops. Its final stdout write may fail once its pipe closes; that happens after its job event is
  durable. The restarted dashboard shows its true state from the store.
- The dashboard serves only workspaces under its own `data/lab`. The CLI default
  (`--workspace`) uses the checkout's `data/lab`; on the launcher these are the same folder.

## Testing

```powershell
bun run typecheck
bun test ./tests/agent-workbench-actions.test.ts ./tests/agent-workbench-view.test.ts
bun run build
bun node_modules/@playwright/test/cli.js test e2e/workbench-actions.pw.ts e2e/paper.pw.ts
```

Both test files use temporary folders only. The run step completes where the pinned Workbench
package is installed, and asserts the truthful queued refusal where it is not.
