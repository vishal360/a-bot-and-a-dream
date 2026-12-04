# Agent Workbench job controls (P3, synthetic fixture)

Durable submission and control of synthetic Agent Workbench runs
([AGENT_WORKBENCH.md](AGENT_WORKBENCH.md)). A **job** is an immutable, deduplicated request to run
one named synthetic run, plus an append-only event log; the last event is the job's state.

Execution reuses the existing workflow unchanged:

- the workspace sentinel and store checks;
- the per-run lease;
- deterministic run and trial IDs, and registry `admit`/`finish`;
- immutable digest-checked artifacts;
- LangGraph checkpoints (`SqliteSaver`, `durability: "sync"`).

Jobs are synthetic only. There are no LLM calls, market or personal data, file inputs, network,
holdouts, or any trading, risk, release or promotion authority.

**AI agents → Agent Workbench** lists the 25 latest jobs in the selected fixture
workspace, with their effective state, attempt and job ID. **Refresh Workbench**
reloads the job list and saved run history. Use the CLI for job commands.

## Files

| Path | Purpose |
| --- | --- |
| `research/workbench/src/job-store.ts` | Job store, state transitions and status reads used by the terminal |
| `research/workbench/src/jobs.ts` | Typed commands, worker, cancellation and `executeJobCommand` adapter |
| `research/workbench/src/jobs-cli.ts` | CLI (argv commands, or one JSON command on stdin) |
| `research/workbench/test/jobs.test.ts` | Regression tests |
| `research/workbench/test/helpers/child-job.ts` | Child-process worker that can hold or crash at a workflow point |
| `research/workbench/test/jobs-cancellation.test.ts` | Cancellation-intent and reconcile window regressions |
| `research/workbench/test/helpers/child-op.ts` | Child-process `work`/`cancel` that can hold at one point and crash at another |

The Windows integration shares the Workbench's SQLite sidecar path checks
before opening the job store.

## Job store: `jobs.sqlite`

- **Location:** a new sibling file in the workspace directory, next to `workbench.json`,
  `workbench.sqlite`, `checkpoints.sqlite` and `trials.sqlite`.
- **Creation:** created only by the first `submit`, by exclusive creation. A concurrent creator
  joins the same initialization under `BEGIN IMMEDIATE`.
- **Binding:** SQLite `application_id` `0x414c574a` ("ALWJ"), an exact table/index/trigger
  layout, and a meta row bound to the workspace UUID.
- **Refused, nothing changed:** a non-SQLite file, a foreign SQLite file, an altered layout, or a
  store bound to another workspace.
- **Read-only cases:** `status` and `list` never create it.
- **Tables:**
  - `job_requests` (immutable);
  - `job_events` (append-only, every transition);
  - `jobs_meta` (immutable).

  Triggers reject updates and deletes.
- **Journal:** SQLite uses a transient rollback journal. Linked, redirected and
  non-file journals, WAL or SHM sidecars are refused before SQLite opens the store.

## Identity and deduplication

```
request      = { version: "algory-workbench-job-request-v1", workspaceId, run, hypothesis }   (hypothesis = the validated synthetic catalog entry)
requestSha256 = canonical sha256(request)
jobId        = uuid5-shape(sha256("algory-workbench-job-v1" | { workspaceId, requestSha256 }))
```

- **Same request:** submitting it again returns the same job with `deduplicated: true`. That holds
  even when processes submit concurrently.
- **Same run name, different request:** refused.
- **Existing run with a different hypothesis:** submitting for a run name already in the workspace
  with a different hypothesis is refused.
- **Retries:** use the same job, the same deterministic `runId`/`trialId` and the same artifacts.
  A retry is never a new evaluation. To try again after `cancelled` or `succeeded`, use a new run
  name.

## States

| From | Allowed to |
| --- | --- |
| (new) | `queued` |
| `queued` | `running`, `cancel-requested` |
| `running` | `succeeded`, `failed`, `cancel-requested`, `interrupted` |
| `cancel-requested` | `succeeded`, `failed`, `cancelled` |
| `failed` | `queued` (retry, attempt + 1), `cancel-requested` |
| `interrupted` | `queued` (retry, attempt + 1), `cancel-requested` |
| `succeeded`, `cancelled` | final |

`cancelled` is reachable only from a recorded `cancel-requested` intent. There is no direct path.

Every transition is a compare-and-append under `BEGIN IMMEDIATE`. Illegal transitions and lost
races are refused. `running` and `cancel-requested` events carry the worker (`host`, `pid`,
`token`).

`status` is read-only. It reports a computed `effectiveState` as well:

- `interrupted-unreconciled`: the recorded worker is a dead process on this host;
- `worker-on-other-host`: the worker's liveness cannot be checked from here.

**Reconcile** settles jobs whose recorded worker or canceller is a dead process on this host. It
decides from durable evidence only (see [Reconcile](#reconcile)).

## Cancellation (intent first, cooperative, not instant)

Every cancel happens in two steps.

**Step 1: record the intent.** This is one compare-and-append in the job store, under
`BEGIN IMMEDIATE`. It decides against concurrent worker claims (`queued` to `running`) and
retries (`failed`/`interrupted` to `queued`), which use the same compare-and-append. Exactly one
side wins.

| State at the moment of the append | Intent recorded | Who finishes it |
| --- | --- | --- |
| `running` (live worker) | `cancel-requested`, `mode: "cooperative"`, the worker recorded | The worker, at its next safe boundary |
| `queued`, `failed`, `interrupted` | `cancel-requested`, `mode: "finalize"`, the canceller recorded | The canceller, right away |

If the state changed before the lock was taken (for example a worker claimed the job), the cancel
decides again from the new state. Before step 1, a cancel is refused, with nothing changed, if a
live process outside the job already holds the run lease.

**Step 2: finalize.** This is idempotent and safe to repeat:

1. Seal an admitted trial that is still `started` as `cancelled`, under the run lease. It is
   re-read under the lease, so a run that finished in between keeps its own terminal.
2. Append `cancelled` from the intent.

Nothing is sealed before the intent is durable, so a sealed trial always has a recorded intent
next to it. If the run lease is held by a live process when finalization runs, the intent stays
recorded. The result says `pending`, and that run is not stopped or blocked. A repeated `cancel`
or `reconcile` finishes it later.

**Crash windows, all tested:**

| Canceller dies | State left | Finished by |
| --- | --- | --- |
| After the intent, before sealing | Intent recorded, trial still `started` | `reconcile` (`finalizedBy: "reconcile"`, `deadCanceller`), or a repeated `cancel`; trial sealed then |
| After sealing, before `cancelled` | Intent recorded, trial `cancelled` | A repeated `cancel` (`finalizedBy: "repeated-cancel"`, `sealed: false`), or `reconcile` |

While a finalize intent is recorded, no worker can claim the job and `retry` is refused.

**Cooperative boundaries.** A running job's worker checks for the intent only where the durable
state is coherent:

| Boundary | What is durable when the job becomes `cancelled` |
| --- | --- |
| `before-start` | Nothing new |
| `after-proposal-artifact` | Proposal artifact only; no registry trial |
| `after-admission` | Trial admitted, not scored. Sealed `cancelled` under the run lease (truthful attempt count) |
| `after-terminal` | Trial scored and sealed `completed`; the independent review was not produced |

- **Not a boundary:** between result publication and its terminal record
  (`after-backtest-artifact`). A cancel there takes effect at `after-terminal`.
- **Too late:** after the review is written, the run completes. The job is `succeeded` with
  `lateCancel: true`.

Recorded on the job: `cancelRequestedAt`, `mode`, the boundary and `durablePhase`. Nothing
claims instant cancellation. A UI must show `cancel-requested` until the job is `cancelled` or
`succeeded`.

If a finalize-mode cancellation finds the run already genuinely complete (finished outside job
control), the job is still `cancelled` as asked, and the outcome says `runAlreadyComplete: true`.

**Drift.** The existing `cli.ts run/resume` does not know about jobs. If a job was cancelled before
admission and someone later completes that run with `cli.ts`, `status` reports
`drift: "The run was completed outside job control after this job was cancelled."`

## Reconcile

The workflow persists in this order: run record, run lease, proposal artifact, registry
admission (`started`), result artifact, registry terminal (`completed`), review artifact, final
checkpoint, lease release. The job event (`succeeded`/`failed`/`cancelled`) comes after all of
these, in a separate SQLite file. `runEvidence` reads the stores in that order and reports
`durablePhase`:

- `not-started`
- `run-recorded`
- `proposal`
- `admitted`
- `result-published-unsealed`
- `scored`
- `reviewed`
- `trial-<status>`

It also reports `complete`. That is true only for genuinely completed workflow evidence:

- every artifact passes its digest check;
- the trial is `completed`, list-verified, and sealed with the current result digest;
- the result is bound to the trial and the proposal;
- the review passes all its checks with `approval: false`;
- the review's evidence digests equal the current proposal, the current result and the registry
  group's evaluation hash.

For a job whose worker or canceller is dead on this host, reconcile does the following:

| Recorded | Evidence | Reconcile records |
| --- | --- | --- |
| `running` | complete | `succeeded` (`recoveredBy: "reconcile"`) |
| `running` | not complete | `interrupted` (`durablePhase`); `retry` resumes |
| `cancel-requested`, cooperative | complete | `succeeded` with `lateCancel: true`: the worker lost the race and the run finished |
| `cancel-requested`, cooperative | not complete | Finalize: `cancelled`, `boundary: "worker-exited"`, with `durablePhase` and the trial sealed if still open |
| `cancel-requested`, finalize | any | Finalize (also when the recorded canceller is this process) |

Digest failures are reported in `errors`, and the job is left as it was. A forged review that
passes its digest check but not the evidence binding counts as not complete. Neither is ever
treated as success.

A review written just before a crash, before the final checkpoint, is complete store evidence. A
later `cli.ts resume` re-runs only the idempotent reviewer step.

## Workers and leases

`work` does the following:

1. reconciles dead workers and cancellers;
2. picks queued jobs oldest first, or the one `--job`;
3. leaves a job `queued` and reports `deferred: true` if its run lease is held by a live process;
4. claims the job (`queued` to `running`, refused if another worker won);
5. runs `runWorkbench`, which takes the run lease itself.

**Outcomes:**

| Run result | Job state |
| --- | --- |
| Run `completed` | `succeeded` |
| Any other run status, or a refusal | `failed`, with the bounded error and the durable run summary |
| Cooperative cancel at a safe boundary | `cancelled` |

**Concurrency:**

- Several `work` processes can run at once. Each job is claimed by exactly one, and a run is never
  executed twice concurrently.
- A worker killed mid-run leaves the job `running` with a dead PID. Reconcile then marks it
  `interrupted`, and `retry` followed by `work` resumes it. With `SqliteSaver` the resume starts
  from the durable checkpoint; in any case it returns the same registry group and artifacts.
- `work` checks the pinned SQLite checkpointer before claiming anything, so a misinstalled worker
  never fails a job.

## CLI

```powershell
cd research/workbench
bun run src/jobs-cli.ts submit    --workspace demo --run first --hypothesis synthetic-drift-demo [--seed 7] [--bars 500] [--ref fixture:doc=<sha256>]
bun run src/jobs-cli.ts status    --workspace demo --job <job-uuid>
bun run src/jobs-cli.ts list      --workspace demo [--limit 50]
bun run src/jobs-cli.ts cancel    --workspace demo --job <job-uuid> [--reason "operator stop"]
bun run src/jobs-cli.ts retry     --workspace demo --job <job-uuid>
bun run src/jobs-cli.ts work      --workspace demo [--job <job-uuid>] [--max 5]
bun run src/jobs-cli.ts reconcile --workspace demo
'{"type":"status","jobId":"<job-uuid>"}' | bun run src/jobs-cli.ts exec --workspace demo
```

- **Workspace selection:** `--lab-dir <path>` may replace `--workspace`. The workspace must already
  exist (`cli.ts init`).
- **Output:** every command prints one JSON document.
- **Exit codes:** 0 means the command executed (job outcomes are in the JSON), 1 means refused or
  failed, 2 means a usage error.

## Integration contract (for later mounting)

**Entry point:** `executeJobCommand(dir, command)` in `jobs.ts`, or the subprocess
`bun run research/workbench/src/jobs-cli.ts exec --workspace <name>` with one JSON command on
stdin (at most 16 KiB). The subprocess keeps the LangGraph dependencies inside the workbench
package; root code should not import `research/workbench` modules.

**Commands** (`parseJobCommand`: exact fields, bounded values, unknown fields refused):

```ts
{ type: 'submit', run, hypothesis, seed?, bars?, references?: { id, sha256 }[] }
{ type: 'status', jobId } | { type: 'list', limit? }                       // read-only, safe to poll
{ type: 'cancel', jobId, reason? } | { type: 'retry', jobId } | { type: 'reconcile' }
{ type: 'work', jobId?, maxJobs? }                                         // long-running; run in a separate worker process
```

**Responses** always include `ok`, `command`, `workspace`, `synthetic: true` and `approval: false`.
A job view has:

- `jobId`, `runName`, `requestSha256`, `submittedAt`;
- `state`, `effectiveState`, `attempt`, `updatedAt`;
- `worker`, `cancelRequestedAt`;
- `outcome`, which carries the run status, trial status, artifact digests, review verdict, and the
  boundary or error;
- `hypothesis`, and the last 50 `events`.

`status` adds `run` (the durable run summary) and `drift`. A `cancel` response can return a job
still in `cancel-requested`, with a `note`. That means cooperative (the worker stops at its next
safe boundary) or pending finalization (a live run holds the lease). Show it as such; do not show
it as cancelled. `reconcile` returns `succeeded`, `interrupted`, `cancelled`, `pending`,
`skippedLive`, `skippedOtherHost` and `errors`.

**Mounting rules:**

- **Read-only UI:** poll `status`/`list` only.
- **Dashboard actions:** mounted as `POST /api/agents/workbench/actions`. See [dashboard actions](AGENT_WORKBENCH_DASHBOARD.md).
- **Control endpoints:** `submit`/`cancel`/`retry` are quick and safe to serve on request.
- **`work`:** belongs in a separate supervised worker process. Never run it inside the HTTP server
  process.
- **Workspace scope:** only named lab workspaces with valid sentinels. Never pass user paths.

**Workbench API relied on:**

- `Workspace.open(dir, { readonly })`, with `id`, `dir`, `run()`, `lease()`,
  `acquireLease()`/`releaseLease()` and `registry`;
- `workspaceDir`, `NAME`, `immediate`;
- `runWorkbench`, `reportFor`, `runIdFor`, `trialIdFor`, `WorkbenchAbort` and the five `hooks.at`
  points.

If the Windows tree changed any of these, adapt `jobs.ts` there.

## Verification

From `research/workbench`: `bun test ./test`. The job tests use LangGraph's `MemorySaver` as an
injected test checkpointer, and child processes run the real worker. They cover:

- the typed command bounds;
- immutable, deduplicated submission (including 4 concurrent CLI submits);
- store no-adoption and tamper refusals, with bytes unchanged;
- the transition table and illegal retries and cancels;
- refusal to settle a new attempt using a stale running-state snapshot;
- queued cancellation;
- transient-failure retry, and a deterministic failure staying failed;
- SIGKILLed workers at 3 points: `interrupted-unreconciled`, then reconcile, retry and resume with
  no duplicates;
- cooperative cancellation held at all 5 workflow points, recording the exact boundary, artifacts
  and trial state above;
- cancel-requested followed by a worker crash, completed by reconcile;
- (`test/jobs-cancellation.test.ts`) no direct path to `cancelled`;
- the intent winning against a claim, and a claim that won first turning the cancel cooperative;
- the intent winning against a retry;
- a canceller SIGKILLed after its intent and after its seal, finished by reconcile and by a
  repeated cancel;
- finalization staying pending, without stopping a live run lease holder, then completing;
- a worker SIGKILLed after durable completion (`after-run`, `after-review-artifact`), reconciled
  to `succeeded`;
- a lost cancellation race (`succeeded`, `lateCancel`) versus cancellations taken after scoring
  and after admission;
- tampered and forged completion evidence never reconciled to success;
- 6 worker/canceller races ending in one truthful settled state;
- a live run lease deferring work and blocking cancel, then takeover after the holder dies;
- 3 concurrent workers over 3 jobs, each run exactly once, and 2 workers racing on one job;
- the CLI, including stdin `exec`, usage exits and the refusal-before-claim without pins;
- no holdouts, and the existing `cli.ts inspect` still working.

The `SqliteSaver` job tests verify same-trial resume and recovery after a late
cancellation followed by a worker exit. They require the pinned
`@langchain/langgraph-checkpoint-sqlite` dependency.

## Process identity and PID reuse

Two layers judge whether a recorded process still exists. Both now use the same rule
(`research/workbench/src/process-identity.ts`):

- **Job snapshot:** `effectiveState`, read by `status`, `list`, `reconcile`, `cancel` and the
  dashboard view.
- **Run lease:** `Workspace.acquireLease`, which decides whether a retry or another worker may
  take over the run.

**Start identity.** New worker and canceller events carry `worker.start`. New lease tokens are
`<uuid>.<start>` (the `leases` table and every schema, layout digest and registry file are
unchanged). The identity is read without a subprocess:

| Platform | Identity | Source |
| --- | --- | --- |
| Linux | `linux:<boot_id>:<starttime>` | `/proc/sys/kernel/random/boot_id` and field 22 of `/proc/<pid>/stat`; one bounded read each |
| Windows | `win32:<creation FILETIME>` | `OpenProcess` with query and synchronize access, a zero-timeout `WaitForSingleObject`, and `GetProcessTimes` through `bun:ffi`. [Microsoft process handles](https://learn.microsoft.com/en-us/windows/desktop/procthread/process-handles-and-identifiers) · [Bun FFI](https://bun.sh/docs/runtime/ffi) |

**Judgement of a recorded holder:**

| Recorded holder | Now | Result |
| --- | --- | --- |
| Same host, start recorded | Same PID runs with the same start | Alive: refused, not reconciled |
| Same host, start recorded | No such process, a zombie, or an exited process with a lingering handle | Dead: reconcile and take over |
| Same host, start recorded | PID runs with a **different** start | `pid-reused`: dead, taken over (`takenOverFrom.reason`) |
| Same host, start recorded | Probe cannot tell (access denied, FFI unavailable, unparsable) | **Unknown: fail closed**. Shown as `worker-liveness-unknown`, listed in `reconcile.skippedUnknown`, lease refused (`liveness cannot be determined`) |
| Same host, no start (legacy record) | — | Previous PID-only check, unchanged |
| Other host | — | Fail closed (`worker-on-other-host`), unchanged |

"This process" means the same PID and the same start identity. A legacy record with this PID
still counts as this process. A record with this PID but a different start was written by an
earlier, dead process, so it is taken over.

**Recovery:**

- **Reused PID:** nothing to do. `reconcile` marks the job `interrupted`, `retry` re-queues it,
  and `work` takes over the stale lease and completes on the same run and trial.
- **Unknown liveness:** first make the probe work again. Run the dashboard and workers as the
  same Windows user, or restore `/proc` access. The next `status`/`reconcile` then decides.
- **Probe permanently unavailable:** stop every worker for that workspace. If a job is genuinely
  abandoned, move the fixture workspace aside and start a new one. Do not edit stores or leases by
  hand.
- **Legacy records:** these keep the old PID-only behaviour until the PID exits. Any new attempt
  records a start identity.
- **Unsupported platforms** (for example macOS): no identity is recorded, so behaviour stays
  PID-only as before.

## Known gaps

- **PID liveness:** a reused PID is detected through the start identity (see above). Legacy
  records without one, and platforms without a probe, keep the PID-only check.
- **Late cancellation:** the cooperative cancel cannot interrupt a node mid-way. The longest gap
  is one node.
- **No cross-database atomicity:** the job event and the registry or artifact writes are separate
  SQLite files and are not atomic together. The design orders them instead: the job store records
  the decision (claim, retry or cancellation intent) before any registry or artifact effect, and
  reconcile reads the stores' durable phase afterwards. Every crash window is therefore either
  finished idempotently or reported.
- **Cancel finalization can wait:** with a live run lease holder present, finalization waits for
  a repeated cancel or reconcile. It never forces the run to stop.
- **Direct CLI bypass:** a direct `cli.ts run` on a job's run name is not blocked. It is serialized
  by the run lease, and reported as `drift` where it matters.
