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

Standard queue jobs are synthetic only. There are no LLM calls, market or personal data, file inputs, network,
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
| `research/workbench/src/transfer-cli.ts` | Offline physical transfer of a closed synthetic job workspace |
| `research/workbench/test/jobs.test.ts` | Regression tests |
| `research/workbench/test/helpers/child-job.ts` | Child-process worker that can hold or crash at a workflow point |
| `research/workbench/test/jobs-cancellation.test.ts` | Cancellation-intent and reconcile window regressions |
| `research/workbench/test/helpers/child-op.ts` | Child-process `work`/`cancel` that can hold at one point and crash at another |

The Windows integration shares the Workbench's SQLite sidecar path checks
before opening the job store.

## Job store: `jobs.sqlite`

- **Location:** a new sibling file in the workspace directory, next to `workbench.json`,
  `workbench.sqlite`, `checkpoints.sqlite` and `trials.sqlite`.
- **Creation:** the first submitter initializes a private copy of `jobs.sqlite` on the same
  filesystem, commits the schema and workspace binding, and closes it. A short workspace write
  transaction serializes publication: the first creator renames its complete store into place;
  another creator opens and validates the published store.
- **Binding:** SQLite `application_id` `0x414c574a` ("ALWJ"), an exact table/index/trigger
  layout, and a meta row bound to the workspace UUID.
- **Refused, nothing changed:** an empty file at the public job-store path, a non-SQLite file, a foreign SQLite file, an altered layout, or a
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

### Synthetic BTC proposal and frozen spec handoff

The offline test freezes canonical JSON bytes for a market-1 synthetic BTC proposal and a separate spec referencing the proposal SHA-256. It re-reads both by digest and maps the spec's seed and bar count to the existing catalog job after checking the candidate parameters. The Workbench CLI receives only bounded inputs and the two immutable references; it does not fetch documents or execute an arbitrary strategy spec.

Identical submissions before and after execution returned the same job and request digest on attempt 1. Before the worker ran, the fixture tried both a replacement spec digest alone and the complete alternative 241-bar request in place of the frozen 240-bar request. Both were refused under the original run name, with one queued job, zero trials and zero artifacts. The original job then produced one verified trial; its reference inputs matched both frozen documents, its candidate matched the frozen parameters, and its terminal digest matched the generated result. Repeating the work command found no queued job.

Run `bun test ./research/workbench/test/jobs.test.ts -t 'synthetic BTC proposal and frozen spec'`. [Workbench regression: 66 passed](../data/item58-btc-handoff-20261209T231208Z.xml). This test covers provenance and admission only; the data generator and scoring rule remain deterministic stubs.

The [read-only portfolio fixture](../research/workbench/test/helpers/portfolio-handoff.ts) receives the frozen document bytes and seven identity fields: trial ID, evaluation hash, proposal and spec hashes, result hash, graph review hash and independent Reviewer receipt hash. It reopens the successful job and reproduces the existing review evidence before comparing the pins. The frozen proposal and spec must match both the job references and registry inputs; the spec must agree with the admitted candidate. Only a synthetic evidence note is returned, with allocation, promotion, Paper and orders all unauthorized.

The extended test rejects substitutions of each identity field, mismatched proposal/spec bytes, and a replacement spec accompanied by its own valid hash. All workspace files match their pre-read byte hashes after the accepted and refused reads. [Workbench regression: 66 passed](../data/item58-portfolio-20261209T231356Z.xml). This exercises portfolio evidence intake; it does not establish a real strategy's suitability for allocation.

### Prospective approval on a fresh synthetic fixture

A fixture-only issuer signed a decision naming the exact hypothesis and frozen-plan SHA-256 hashes, the workspace, the run and the synthetic admission scope. The fixture checked the signature and its own observation time before submitting through the normal job path. Missing, backdated but observed late, wrong-hypothesis, wrong-plan, wrong-scope, denied and forged decisions each left zero queued jobs and zero trials. One valid decision resulted in one completed synthetic trial. Its four registry references matched the hypothesis, plan, signed decision and observation receipt.

[Fresh approval evidence](../data/item58-prospective-approval-erebp2dr/evidence.json) includes the signed decision and public verification key. [Workbench regression: 71 passed](../data/item58-prospective-approval-erebp2dr/workbench.xml). This earlier fixture used a test wrapper. Workspace-level enforcement is available below. The archived BTC trial has no new approval.

Reproduce with `python -B data/verify_synthetic_prospective_approval.py`. The verifier snapshots the archived Stage A trial receipt, proposal, plan and report, and compares the operator registry database and WAL before and after the fixture.

### Prospective BTC hypothesis and frozen specification on a development fixture

A fresh fixture issuer approved the failed-auction rationale for Lighter BTC market 1 and its exact four-hour specification before admission. The hypothesis asks whether a completed hourly breach and reclaim can mean-revert. The specification sets a six-hour prior low, top-quartile close, next-open long entry and four-hour hold. It links back to the exact hypothesis bytes. The signed Workbench plan binds both document hashes as ordered references, the workspace, run and cutoff via the existing Ed25519 approval protocol.

The five-hour substitution changed only the hold duration. It was a well-formed specification, but the original signature did not cover its plan hash. The submit CLI returned `Approval plan digest mismatch`; an immediate readback found **zero jobs and zero trials**. The same approval then queued the four-hour original, and a separate worker admitted one workspace-private synthetic trial. Its registry references matched both documents, the catalog hypothesis, approved job plan and signed decision. Only the deterministic stub ran. The archived real BTC trial still has no attributable pre-admission approval.

Reproduce with `bun test ./research/workbench/test/btc-fixture-submission.test.ts`. To submit existing fixture documents, use `bun scripts/workbench-btc-fixture-submit.ts <workspace> <run> <hypothesis.json> <spec.json> <approval.json>` on an approval-required synthetic workspace. The command hashes the supplied files, including their trailing newlines; it accepts no caller-supplied document hashes. [Fresh receipt and signature readback](../data/item58-btc-spec-approval-bmtfsp58/evidence.json) ? [Pre-admission refusal](../data/item58-btc-spec-approval-bmtfsp58/fixture-iD9rQ7/before-admission.json) ? [87 Workbench tests passed](../data/item58-btc-spec-approval-bmtfsp58/workbench.xml).

### Archived failed-auction positions against the signed fixture specification

The [isolated schedule check](../research/verify_failed_auction_schedule.py) verifies the original fixture decision and its registered document references, then checks the Stage A archive ZIP, frozen plan and strategy source SHA-256. It imports the verified ZIP member rather than the current checkout. A one-byte source substitution was refused before import. The earlier fixture worker still ran the drift stub; this separate check ran the archived position function on invented hourly bars only.

The signed rule and hand-labelled positions agreed at all **1,920 opens** across eight 240-bar tapes. In the discriminating case, the close of hour 6 triggered long exposure at opens 7 through 10. Hour 10 itself qualified again, but its exit decision left open 11 flat. The distinct signal at close 11 could enter at open 12. Removing that later signal kept the schedule flat after exit. Other tapes checked the six-hour lookback, warm-up, strict breach and reclaim, and the inclusive top-quartile boundary.

Run `python -B research/verify_failed_auction_schedule.py` from the checkout with the retained archive, signed fixture and pinned Bun. [Verification receipt](../data/item58-archived-auction-schedule-0t7vfj53/evidence.json) ? [Synthetic OHLC inputs](../data/item58-archived-auction-schedule-0t7vfj53/synthetic-bars.json) ? [Archived function output](../data/item58-archived-auction-schedule-0t7vfj53/positions.json). Schedule parity neither measures returns nor supplies approval for the historical trial.

### Run the archived failed-auction rule inside a signed fixture job

This execution fixture uses the ordinary submit, worker, trial seal and Reviewer path on a private Workbench workspace. It runs the frozen BTC schedule on **invented OHLC bars**. It does not run a market-data backtest or compute P&L. The older BTC document approval and its drift-stub result retain their original meaning.

The execution specification identifies market 1, the failed-auction hypothesis, the six-hour prior-low test, top-quartile close, next-open entry, four-hour hold and no re-entry at the exit decision. An Ed25519 workspace approval binds an ordered set of references for the exact specification, archived TypeScript source, and synthetic tape. The local inputs are `auction-fixture/spec.json` and `auction-fixture/bars.json` under the new workspace. The source digest must also match the independently pinned archived module; jobs cannot supply executable code or select its path.

To reproduce on the retained checkout, run `bun test ./research/workbench/test/archived-auction-job.test.ts` with the pinned Bun. Set `ALGORY_AUCTION_FIXTURE_PARENT` to an existing directory to retain the fresh workspace, public key, signed decision and readback receipts. To replay the independent review of a retained run, use `bun research/workbench/src/cli.ts role-receipt --lab-dir <workspace> --run <run-name> --role reviewer`.

The [retained job](../data/item58-signed-auction-execution-4xojvkk8/evidence.json) admitted one private trial, `6bb67a6d-e8a7-544a-a00b-1c68b01907eb`. The [sealed result](../data/item58-signed-auction-execution-4xojvkk8/backtest-result.json) binds the specification, source, and bars by SHA-256. The [Reviewer receipt](../data/item58-signed-auction-execution-4xojvkk8/reviewer-receipt.json) binds that result to the signed plan and decision. All 240 opens matched: long at 7–10 and 12–15, flat at 11 and everywhere else. [Pre-admission refusals](../data/item58-signed-auction-execution-4xojvkk8/fixture-YFWS49/before-admission.json) left zero jobs and trials; the operator registry stayed at five groups throughout.

### Reviewer rejects a forged exit position

In the [disposable signed auction test](../data/item58-auction-review-exit-control/evidence.json), the fixture changes only open 11 from flat to long before publication and recomputes the position digest. The normal publication path seals that result, so the seal verifies against the published bytes. The Reviewer independently reconstructs the schedule from the signed inputs: the four-hour hold ends before open 11, and the qualifying signal on the exit decision cannot re-enter there. The mismatch fails the job, and the Reviewer issues no receipt.

### Approval-required synthetic job CLI

Initialize a **new** workspace with a trusted Ed25519 public key (lowercase hex of SPKI DER). The key is bound at initialization in both the workspace sentinel and immutable store metadata. Existing workspaces retain their ordinary submission behavior.

```text
bun research/workbench/src/cli.ts init --lab-dir <new-dir> --approval-key <public-key-hex>
bun research/workbench/src/jobs-cli.ts submit --lab-dir <dir> --run <name> --hypothesis <catalog-name> --seed <seed> --bars <bars> --max-attempts 1 --approval <envelope-json>
bun research/workbench/src/jobs-cli.ts work --lab-dir <dir> --job <returned-job-id>
```

Alternatively send the submit command with an `approval` object to `jobs-cli.ts exec --lab-dir <dir>` on stdin. To issue a decision, use key-sorted canonical JSON and the workspace ID returned by init:

1. Hash the full validated catalog hypothesis with the selected seed and bars and an empty reference list to obtain `hypothesisSha256`.
2. Hash `{schema:"synthetic-job-plan-v1",run,hypothesisSha256,seed,bars,maxAttempts,references}` for `planSha256`. Use the resolved seed and bars; in protected mode the default attempt ceiling is one. References are the original ordered ID/digest pairs (up to seven, leaving three for approval).
3. Sign the canonical UTF-8 bytes of `{schema:"synthetic-job-approval-v1",workspaceId,run,hypothesisSha256,planSha256,cutoff}` with Ed25519. Supply `{hypothesisSha256,planSha256,cutoff,signature}` to submit. The cutoff is a UTC ISO timestamp with milliseconds and the signature is lowercase hex. See the [executable signing example](../research/workbench/test/approval-cli.test.ts).
4. The job store checks its own submission timestamp under the write lock: equality or later is refused. The signed decision is retained in the immutable request. A separate worker rechecks it against that stored time; a timely request can run after the cutoff. Direct run/resume cannot bypass job control. This approval authorizes one synthetic job, not a BTC trial, portfolio allocation or orders.

The [separate-process receipt](../data/item58-cli-approval-uh45_3nu/evidence.json) records five refused submissions with zero jobs and zero trials. Submit PID 3396 queued one signed request; worker PID 32556 completed its sole trial after the submission cutoff. All three registered approval hashes matched. The archived BTC trial and the five-group operator registry were unchanged. [Workbench regression: 72 passed](../data/item58-cli-approval-uh45_3nu/regression.xml).

### Independent review and portfolio intake for a signed job

For new approval-required jobs, the deterministic Reviewer reopens the immutable job request, verifies the signature at its recorded submission time, and checks the approved references against the sealed trial. Its v2 receipt records the hypothesis, plan and decision hashes it verified. Older v1 receipts remain readable but cannot establish that the Reviewer performed this check.

Use the original signed submission envelope and the three hashes retained for that run:

```text
bun research/workbench/src/cli.ts approved-handoff --lab-dir <dir> --job <job-id> --approval <envelope-json> --hypothesis-sha256 <hex> --plan-sha256 <hex> --decision-sha256 <hex>
```

The handoff opens the workspace read-only. It checks the supplied approval against the job and trial, replays the independent Reviewer receipt and binds the portfolio readback to that receipt. A valid signature issued for another run does not transfer approval. An accepted handoff grants no allocation, promotion, Paper or order authority.

The [fresh signed-handoff receipt](../data/item58-approved-handoff-iag8vfxr/evidence.json) records one completed synthetic trial. Intake recovered the original three hashes from the signed job, registry and Reviewer receipt. A second decision signed by the same key for another run returned exit 1 with `Approval plan digest mismatch` under the original pins, a swapped decision pin, and a fully swapped pin set. Both signatures verified under their intended run names. All workspace files were byte-identical before and after intake. Reproduce with `bun test ./research/workbench/test/approved-handoff.test.ts`. [Workbench regression: 73 passed](../data/item58-approved-handoff-iag8vfxr/regression.xml).

### Recover a signed synthetic job after trial admission

Run `python -B data/verify_synthetic_approved_retry.py` to create a fresh, approval-required fixture. The first worker exits at the after-admission hook with SQLite checkpointing enabled. Recovery uses the job CLI's `reconcile`, `retry` and `work` commands for the original job ID. The attempt ceiling of two is part of the signed plan.

The verifier reopens copies of the final databases, checks the first worker's recorded exit and interrupted trial status, and verifies the original signature against the workspace key. It recomputes the hypothesis, plan and decision hashes, compares them with the sole trial's registered inputs and Reviewer receipt, and calls the read-only portfolio intake with those hashes.

The [fresh signed retry receipt](../data/item58-approved-retry-vpehd6f_/evidence.json) records one started trial with no result after attempt 1 exited. Reconciliation marked that attempt interrupted. Attempt 2 reused the same trial and completed it. The verified Reviewer receipt and portfolio intake matched the original three hashes; the read-only intake did not change workspace bytes. The operator registry remained at five trial groups with unchanged database and WAL hashes. [Workbench regression: 74 passed](../data/item58-approved-retry-vpehd6f_/regression.xml).

### Recover a signed synthetic job after result publication

Run `python -B data/verify_synthetic_approved_retry.py --after-publication` for the interval between publishing the result and sealing the trial. This selects only the publication-loss case. The verifier compares the original publication timestamp and SHA-256 with the stored result after retry, rehashes its body bytes, checks the terminal seal, and verifies all three approval hashes at Reviewer and portfolio intake. The worker may recompute the deterministic result on retry; the publication check concerns the stored artifact, not the number of scorer invocations.

The [fresh publication-loss receipt](../data/item58-approved-publication-retry-igm5zrmo/evidence.json) records the first worker exiting with the trial still started and unsealed. The second worker sealed the original 534-byte result with unchanged SHA-256 and publication time (2026-12-10 00:51:59.377 UTC). The Reviewer verified the original signed decision, hypothesis and plan; portfolio intake matched that receipt. Exactly one job and one trial existed, and the operator registry remained unchanged at five trials. [Focused regression: 36 assertions passed](../data/item58-approved-publication-retry-igm5zrmo/junit.xml).

### Concurrent first submission of a signed request

Two real submit CLI processes waited at a shared gate with identical arguments and one Ed25519-signed envelope. Both had signalled readiness before release; the fresh workspace had no job store and no trials. Both callers exited 0 with the same job ID and request digest. One reported a new job and the other reported deduplication. Before work there was exactly one queued event, one job and zero trials. A separate worker completed one trial on attempt 1; its registered references matched the signed hypothesis, plan and decision hashes.

[Fresh receipt with process IDs and counts](../data/item58-signed-submit-race-attiao03/evidence.json) ? [Focused test: 23 assertions](../data/item58-signed-submit-race-attiao03/junit.xml). Reproduce with `bun test ./research/workbench/test/signed-submit-race.test.ts`. This gate synchronizes caller release; it does not determine which process reaches path validation first.

#### First submitter observes a missing job store

The focused regression pauses the first CLI between its actual missing-file lookup for `jobs.sqlite` and its parent-directory check. A second CLI submits the identical signed request and exits before the first resumes. This tests the transition from a missing path to a fully initialized store; it does not exercise a reader opening a partially initialized database.

Run `bun test ./research/workbench/test/signed-submit-race.test.ts -t "appears during path validation"`.

[Before the fix](../data/signed-submit-path-validation-u3p8hrg3/full-file-before-fix.log), the resumed process refused the new ordinary file as unreadable. Path validation now repeats the file lookup once when the directory listing contradicts the initial missing-file result. A newly visible entry must pass the usual link and native canonical-path checks; a listed entry that remains unreadable is refused.

In the [fresh fixed run](../data/item58-first-submit-path-race-gpcr4lqf/evidence.json), the second caller created the job before the first resumed. Both exited 0 with the same job ID and request hash. The paused caller deduplicated; the single queued event led to one completed trial. The five-group operator registry and archived BTC artifacts were unchanged. [Forced-race result](../data/item58-first-submit-path-race-gpcr4lqf/junit.xml) ? [Backup and path controls, including dangling junctions](../data/item58-first-submit-path-race-gpcr4lqf/path-controls.xml).

#### Read-only list during first job-store initialization

A read-only list can return no jobs while the first submitter is still initializing its private database. The public `jobs.sqlite` path is absent until the complete schema and workspace binding can be opened. A pre-existing empty file at that path is not a valid store and is never interpreted as an empty queue.

[Before-and-after receipt](../data/item58-job-init-list-oohwx80v/evidence.json): while the submitter was paused with a zero-byte file, the reader originally exited 1. With private initialization it exited 0 with an empty list before release. Independent SQLite readback after release found one queue event, one worker attempt and one completed trial. Separate controls refused a pre-existing empty public store unchanged on both list and submit. [Full Workbench regression: 80 passed](../data/item58-job-init-list-oohwx80v/workbench.xml). To reproduce the interleaving, run `bun test ./research/workbench/test/jobs-init-race.test.ts`. A writer killed before publication can leave a private staging directory; readers do not open it.

#### Submitter exits before job-store publication

If the first submitter dies before publishing the job store, a read-only list should return an empty queue. Resubmit the same signed request before its original approval cutoff. Since no job was queued, this is a new submission on attempt 1; there is no job ID to pass to the retry command. The private staging file from the dead process can be left in place.

[Fresh initializer-loss receipt](../data/item58-job-init-loss-b3o44vp_/evidence.json): submitter 28388 exited on SIGKILL with only a private zero-byte store. After its exit, a separate list returned no jobs. Submitter 26052 used the original arguments and signature; the published store recorded one queued event, and the worker completed the only trial on attempt 1. The abandoned file retained its identity, size and timestamps. Run `bun test ./research/workbench/test/jobs-init-race.test.ts -t "first submitter crashes before publication"` ([focused test result](../data/item58-job-init-loss-b3o44vp_/junit.xml)).

#### Submitter exits after job-store publication and before queueing

Publication of `jobs.sqlite` and acceptance of a signed request are distinct. The rename exposes a database with a committed schema and workspace binding. Queueing happens later, when the request and its first queue event commit together. If the submitter dies between these operations, list can open the published store even though no job ID exists yet. Resubmit the original signed request while its approval is valid.

The [post-rename crash receipt](../data/item58-published-store-loss-pnui3zub/evidence.json) records SIGKILL immediately after the real rename returned. The retained 40,960-byte database passed the SQLite integrity check, was bound to the signed workspace, and contained no requests or events. A separate list opened it and returned no jobs. A fresh submit process reused the identical signed arguments and the same public file; one job was queued and one trial completed on attempt 1. Reproduce with `bun test ./research/workbench/test/jobs-init-race.test.ts -t "reuses the published store"` ([focused test](../data/item58-published-store-loss-pnui3zub/junit.xml); [full Workbench regression](../data/item58-published-store-loss-pnui3zub/workbench.xml)).

### Predeclared retry ceiling on a synthetic job

Pass `--max-attempts 2` at CLI submission, or `maxAttempts: 2` on the typed submit command, to allow the initial attempt plus one explicit retry. The bound counts queued attempts, not successful scores. It is part of the immutable v2 job request. Omitting it preserves the original v1 request identity and retry behavior. The worker batch limit (`--max`) is separate. Older v1-only readers refuse v2 requests; use an updated worker for bounded jobs.

The store checks the next attempt inside the same write transaction that appends its queue event. A refusal leaves the failed or interrupted state untouched; it neither cancels nor seals an unresolved trial. The [two-attempt regression](../data/item58-attempt-ceiling-20261209T231833Z.xml) interrupted attempt 1 after admission and attempt 2 after result publication. Both saw the same trial. A third queue entry and resubmission with a wider limit were refused. Repeating the original submission returned the existing job, with no state change and no queued work.

The [two-process retry race](../data/item58-retry-race-20261209T232019Z.xml) starts with one admitted trial, an interrupted first attempt and a limit of two. A test-only barrier holds both retry callers after they read the same event sequence and before they request the queue append. Releasing both lets the real store decide: one caller queues attempt 2; the other is refused because the job changed since its read. The durable log grows by exactly one event and the registry record is unchanged. Reproduce with `bun test ./research/workbench/test/jobs-cancellation.test.ts -t 'two retry processes'`.

### Local relocation readback

The [closed-copy fixture reader](../research/workbench/test/helpers/closed-job.ts) verifies a completed synthetic job after its workspace is copied to a new local directory. SQLite switched the four temporary source databases to rollback-journal mode before closure: a first probe found WAL and shared-memory files after ordinary reads, so dropping sidecars would not be a valid copy procedure. The fixture requires exactly the four closed databases and sentinel, and pins all five files before the copy.

Read-only SQLite connections on the copy matched the original job/request, run, trial/evaluation, result and review artifact hashes, Reviewer receipt and latest checkpoint. The complete file hashes were unchanged after inspection. Replacing only the copied registry with a valid registry from a second synthetic workspace was refused against the original source pins; the source remained unchanged.

The standard Workbench opener also refused the **unmodified** copy: a physical copy changes the registry file identity. The readback verifies archived evidence; it does not rebind a workspace, resume a worker or demonstrate cross-host portability. Reproduce with the synthetic BTC proposal test above. [Local-copy Workbench receipt: 66 passed](../data/item58-local-copy-20261209T231640Z.xml).

### Resume after a same-volume directory move

The [runnable relocation exercise](../data/synthetic-job-relocation-bodiyjzg/evidence.json) interrupted a fresh synthetic job after it published its backtest result, reconciled it, and closed the workspace. All four databases were switched to rollback-journal mode and all five workspace files were hashed. A normal CLI retry on a byte-identical physical copy refused the new registry file identity before queuing work.

Renaming the whole closed directory on the same volume preserved the original registry file identity. At the new path, retry first refused a substituted registry from another synthetic workspace. After restoring the original file, `jobs-cli.ts retry --lab-dir <moved-directory> --job <job-id>` queued attempt 2 and `work` completed it. The request, job, run, sole trial and existing result digest matched. The original three checkpoints were retained and two descendants appended. The operator registry and WAL hashes stayed unchanged.

Reproduce with `python -B data/verify_synthetic_job_relocation.py`. This exercises the existing opener without changing the stored binding. For a physical copy, see the explicit transfer procedure below.

### Explicit transfer of a closed synthetic job workspace

Use this command for a physical copy to a new destination. Ordinary `jobs-cli.ts` commands still require the bound registry file identity.

```text
bun research/workbench/src/transfer-cli.ts <closed-source> <new-destination> <trusted-manifest-sha256>
```

Stop processes using the source and reconcile interrupted jobs. Close all connections and consolidate the four synthetic SQLite stores into rollback-journal mode before pinning them; never discard WAL files to make a snapshot appear closed. From the trusted source, hash the bytes of each of the five files: `workbench.json`, `workbench.sqlite`, `jobs.sqlite`, `checkpoints.sqlite`, and `trials.sqlite`. The manifest digest is SHA-256 of the UTF-8, compact, key-sorted JSON object mapping each basename to its lowercase SHA-256, without a trailing newline. Keep that digest separately from the directory being transferred. A digest taken from an untrusted replacement does not establish its provenance.

For example, this read-only command prints the pin from a trusted, already closed source:

```text
python -c "import hashlib,json,sys; from pathlib import Path; d=Path(sys.argv[1]); names=('workbench.json','workbench.sqlite','jobs.sqlite','checkpoints.sqlite','trials.sqlite'); pins={n:hashlib.sha256((d/n).read_bytes()).hexdigest() for n in names}; print(hashlib.sha256(json.dumps(pins,sort_keys=True,separators=(',',':')).encode()).hexdigest())" <closed-source>
```

Keep the source and destination offline and under exclusive control throughout transfer, including idle clients. The command validates the source with the normal workspace opener, checks the five file hashes, verifies physical copies and SQLite integrity, then updates the registry binding only in the destination's workbench database. The destination lacks an active sentinel until the source sentinel and original registry have been retired. The remaining source files are evidence, not a second runnable workspace. A process or machine failure during cutover can leave neither side runnable; do not reassemble the source or promote a pending sentinel by hand.

An exclusive lock beside the source serializes transfer requests for that directory identity before either opens a source database. A crash may leave the lock in place; it is not an authorization to activate either copy.

The [Windows transfer exercise](../data/synthetic-job-transfer-dch448lg/evidence.json) moved job `4234cee3-bb5c-5694-adbe-79c940e4252c` to a new registry file identity. Attempt 2 completed the original trial `5eede33e-3c53-504a-8bc9-43de360d94b9`, extending three checkpoints to five while preserving the published result and its timestamp. A wrong manifest, an occupied destination, and a byte-identical substitute for either registry were refused. The retired source refused retry and a second transfer. The operator registry and WAL hashes did not change.

Reproduce with `python -B data/verify_synthetic_job_transfer.py`. In the [69-test Workbench regression](../data/item58-physical-transfer-20261210T001602Z.xml), two processes were released together against one source and different destinations; only the winner could open its destination. This verifies a local physical copy, not cross-host cutover or recovery from power loss.

### Transfer process loss before destination activation

Reproduce this boundary with `python -B data/verify_synthetic_transfer_cutover_loss.py` in a fresh synthetic fixture. The transfer's test-only pause occurs after it verifies the retired registry and immediately before it renames the destination's pending sentinel to `workbench.json`. Only the supervised transfer process receives the pause setting.

In the [Windows crash drill](../data/synthetic-transfer-cutover-loss-pveno7yu/evidence.json), the verifier matched PID 13004 to its live child and checked the retired registry and pending destination sentinel before killing it. Fresh retries at both paths exited 1 with `Workspace file missing: workbench.json`. The source's retired registry and the destination copy both contained the original unsealed trial; all three checkpoints, twelve checkpoint writes, and two artifacts matched the pre-transfer snapshot. The job stayed interrupted on attempt 1. The transfer lock and pending sentinel were left in place. This verifies a process exit at cutover; neither workspace was activated or recovered. [Workbench regression: 69 passed](../data/item58-cutover-loss-regression-20261210T001747Z.xml).

### Recover an interrupted transfer after retirement

During transfer, retain the `CUTOVER_SHA256=<hex>` line from the transfer process's stderr outside both workspaces. Keep the original trusted source manifest digest as well. The manifest identifies the five original files; the cutover digest also identifies the transfer owner, retirement and destination for this particular copy. A digest computed from files first encountered after the crash is not a substitute for either trusted pin.

After a local process exit with the source retired and the destination sentinel still pending, keep both paths offline and run:

```text
bun research/workbench/src/transfer-cli.ts --recover <retired-source-workspace> <staged-destination> <trusted-manifest-sha256> <trusted-cutover-sha256>
```

Supply the original source workspace path, not the directory containing the retired registry. Recovery only activates the authenticated destination. Use the usual job `retry` and `work` commands there to resume an interrupted job; activation alone does not queue it. Transfers that never recorded a trusted cutover pin, including the earlier crash drill, cannot use this command.

The [fresh Windows recovery drill](../data/synthetic-transfer-cutover-recovery-17xg4e0i/evidence.json) first tried recovery while transfer PID 26000 was alive. It was refused. After the supervisor killed that child, both an incorrect manifest pin and an incorrect cutover pin were refused. Changing the staged workbench database also caused refusal. Once the original bytes were restored in place, two independent recovery processes competed: one published the destination sentinel and the other was refused. A repeated recovery failed. The retired source still refused retry because it had no active sentinel.

Destination attempt 2 completed the sole original trial, extending the same run from three checkpoints to five with its published result and publication time unchanged. Operator registry main and WAL hashes stayed unchanged. Reproduce with `python -B data/verify_synthetic_transfer_cutover_recovery.py`. The [70-test Workbench regression](../data/item58-cutover-recovery-20261210T002317Z.xml) also refused a byte-identical substitution for the retired registry. This verifies same-host recovery after loss of the transfer process. Machine power loss remains untested.

### Loss of the recovery process before activation

The [recovery claim loss drill](../data/synthetic-recovery-claim-loss-ex1z4sfk/evidence.json) killed recovery PID 23880 after it acquired its exclusive claim and verified the source manifest and staged files, immediately before destination activation. A fresh recovery using the same two trusted pins exited 1 with `EEXIST` at that claim. The claim retained its file identity and bytes. Both source and destination job retries exited 1 with `Workspace file missing: workbench.json`.

Read-only comparisons found the same unsealed trial, three checkpoints, twelve checkpoint writes and two artifacts as before transfer. The job stayed interrupted on attempt 1; the pending sentinel and recovery claim remain in place. The operator registry and WAL hashes did not change. Reproduce on a fresh synthetic fixture with `python -B data/verify_synthetic_recovery_claim_loss.py`. [Workbench regression: 70 passed](../data/item58-recovery-claim-loss-20261210T002513Z.xml).

### Process exit after job claim, before graph entry

Admission, result publication and review already had process-exit tests. The new job test kills a child after its durable transition to `running`, before it can enter LangGraph. It uses the pinned SQLite saver and one synthetic job in a temporary workspace.

| Attempt | Last observed boundary | Durable evidence on reopen |
| --- | --- | --- |
| 1 | Job claimed; graph not entered | No run, trial or artifact; reconcile records `not-started`. |
| 2 | Backtest result published before terminal seal | One started trial, proposal, result, Researcher receipt and checkpoint. |
| 3 | Same job reclaimed; graph not re-entered | Run, registry record, artifacts, receipt and checkpoint exactly match the attempt-2 snapshot. |
| 4 | Explicit retry completes | Original trial sealed with the original result reference and SHA-256; one trial and exactly three canonical artifacts including the review. |

The test checks the live worker PID before each kill. Repeated submission deduplicates without queuing work; recovery uses explicit reconciliation and retry. This establishes local same-workspace identity only. The real hypothesis, frozen specification and portfolio handoff in item 58 remain open.

Run `bun test ./research/workbench/test/jobs.test.ts -t 'job claim survives'` from the repository root. [Focused receipt](../data/item58-claim-20261209T230929Z.xml) ? [65-test Workbench regression](../data/item58-workbench-20261209T230938Z.xml).

## Isolated Stage A development job

Run `bun research/workbench/src/stage-a-development-job.ts` from the repository root with the retained December 4 reproduction checkout, Bun 1.4.4 and the pinned research Python environment. The [one-shot job](../research/workbench/src/stage-a-development-job.ts) creates a fresh local directory under `data/`. It checkpoints the frozen inputs, runs the archived evaluator on the original two-member family, writes the computed evaluation, then verifies the entire evaluation against the original development seal. It does not submit a synthetic catalog job.

The [receipt](../data/item58-stage-a-job-PpQ8Mx/receipt.json) records the input and scorer identity through the frozen plan, both checkpoint IDs, the registered candidate identity and the seal comparison. The failed-auction configuration was `btc-hourly-failed-auction-v1:44136fa3`. At 5 and 10 bps, 75 cycles closed in each case and excess over cash was respectively -1,379,039,695 and -1,941,611,906 quote micros. Both failed. The full canonical evaluation SHA-256 was `261b76ee49de75b6c7d49abeed525a8ee6ba3a49ac346afca36e2ee056753387`.

A fresh development admission on the unchanged plan was refused because its prospective reservation had already started ([isolated attempt](../data/item58-stage-a-job-DwXyL9/)). That registry contained zero trials. The completed replay used no admission or clock override, did not read confirmation data, and left the original registry database and WAL hashes unchanged. This tests real scorer execution in a checkpointed graph. The independent review and portfolio readback of this checkpoint are recorded below. Local process loss before scoring and immediately after evaluation publication are covered below. Other recovery boundaries and real-job queue controls remain open.

### Cancel an isolated Stage A job before scoring

Use `--cancel-before-score <directory> <job-id> <pre-score-checkpoint-id>` on the isolated replay CLI. Cancellation and scoring compete to publish the same exclusive file, `score-claim.json`. A cancellation binds the frozen plan, job and checkpoint. The graph stays at its pre-score checkpoint; the durable claim tells the worker that it may not enter scoring. A repeated cancellation reads the original decision. Once a scorer owns the slot, pre-score cancellation is too late.

The [cancellation exercise](../data/stage-a-pre-score-cancel-evidence-2yek443i/evidence.json) cancelled job `25dadc9f-7f89-41ba-8fee-765860f49404` while its worker was paused. After that worker was terminated, a fresh process refused to resume with `Job cancelled before scoring`. Repeating cancellation returned the same bytes and preserved the [cancellation record](../data/item58-stage-a-job-mpywOW/score-claim.json). A stale checkpoint and cancellation of an already scored fixture were refused. All three checkpoint rows and their writes stayed unchanged. No evaluation or completion receipt was produced; the archive, original registry and WAL hashes stayed unchanged.

Reproduce with `python -B data/verify_stage_a_pre_score_cancel.py`. [Workbench and Reviewer regression: 73 passed](../data/item58-pre-score-cancel-regression-20261209T235305Z.xml). This verifies cancellation before the real evaluator starts; it does not verify cancellation during scoring.

### Cancel and resume competing for one pre-score claim

Both processes reported ready at the same checkpoint before the supervisor released them to create `score-claim.json`. In the [recorded race](../data/stage-a-cancel-resume-race-evidence-u2n3cbsd/evidence.json), cancellation (PID 20444) won. Resume (PID 3972) and a fresh resume process (PID 19976) both refused the [same cancellation](../data/item58-stage-a-job-phBOWr/score-claim.json). The three checkpoints and their writes were unchanged, with no evaluation or receipt. The original archive and trial registry main/WAL hashes were unchanged. This run observed the cancellation-winning ordering.

Reproduce on a fresh isolated job with `python -B data/verify_stage_a_cancel_resume_race.py`. The verifier checks the outcome for whichever process wins. [Workbench regression: 68 passed](../data/item58-cancel-resume-race-regression-20261209T235521Z.xml).

The [resume-first exercise](../data/stage-a-cancel-resume-race-evidence-g503occl/evidence.json) used a fresh job and separate release files. Both processes reported ready at the same pre-score checkpoint. The supervisor released resume first and observed its complete claim (PID 33512) before releasing cancellation. Cancellation (PID 32688) and a fresh cancellation process (PID 9036) both refused with `Scoring already claimed; pre-score decision is closed`. The scorer appended the scored and terminal checkpoints, publishing one evaluation matching the archived development report and one [receipt](../data/item58-stage-a-job-rhTLYW/receipt.json). Retrying cancellation changed neither artifact, the claim, nor checkpoint history. The archive and registry main/WAL hashes were unchanged; five trials remained registered and the verdict stayed parked.

Reproduce the scoring-winning ordering with `python -B data/verify_stage_a_cancel_resume_race.py --resume-first`.

### Fresh-process recovery before scoring

The [process-loss exercise](../data/stage-a-process-loss-evidence-iux4062c/evidence.json) killed Windows PID 32556 while the committed checkpoint scheduled only `develop`. There was no evaluation file or scoring claim. PID 18652 resumed job `e4659b7f-27f4-4c10-8dcd-17b682fc9744` from checkpoint `1f1f4295-dfe4-6f20-8001-abd997de7136` without rerunning input preparation. The original checkpoint rows remained unchanged; the scorer and seal comparison appended two descendants. Exactly one evaluation artifact matched the canonical evaluation in the sealed development report (SHA-256 `261b76ee49de75b6c7d49abeed525a8ee6ba3a49ac346afca36e2ee056753387`). The verdict remained parked and the original registry and WAL hashes did not change. An earlier checkpoint and a repeated resume were refused without changing the job.

Reproduce with `python -B data/verify_stage_a_process_loss.py` from the checkout. The driver starts the job with `--pause-before-score`, checks the PID and committed checkpoint, kills only its own child, and invokes `--resume <directory> <job-id> <checkpoint-id>` in a new process. Resume exclusively creates the scoring claim before invoking the pending node. This exercise covers loss **before the claim**. After the claim is published, ordinary resume is refused even if there is no evaluation. [Completed job](../data/item58-stage-a-job-LxxaQU/receipt.json) and [Workbench regression](../data/item58-pre-score-recovery-20261209T233557Z.xml).

### Scorer loss after claiming but before scoring

The [claim-loss exercise](../data/stage-a-score-claim-loss-evidence-jdmczaks/evidence.json) paused PID 29752 immediately after it published the [score claim](../data/item58-stage-a-job-fE4lUW/score-claim.json), before it invoked the scoring node. The supervisor checked the claim against the live child's PID and Windows process start time, then killed that child. A fresh `--resume` for the same job and checkpoint exited 1: `Scoring already claimed or completed; refusing another resume`.

The claim retained its file identity, modification time, size and hash. All three checkpoint rows and their recorded writes stayed unchanged, with `develop` still pending. Neither an evaluation nor a completion receipt appeared. The registry remained at five trials with unchanged database and WAL hashes. This job remains incomplete; the refusal prevents a second scoring attempt.

A subsequent [evaluation-recovery attempt](../data/stage-a-missing-evaluation-evidence-3d0iiwdj/evidence.json) used the same retained job and checkpoint with the scoring interpreter set to a nonexistent executable. `--recover-evaluation` exited 1 in `publishedResult`: [the missing evaluation produced ENOENT](../data/stage-a-missing-evaluation-evidence-3d0iiwdj/recovery.stderr) before recovery could publish a claim. The original claim, checkpoint history and writes, frozen archive, and registry database and WAL hashes were unchanged; no completion receipt was produced.

Reproduce with `python -B data/verify_stage_a_score_claim_loss.py`. [Workbench regression: 68 passed](../data/item58-score-claim-loss-regression-20261210T000512Z.xml).

### Recovery after evaluation publication

The [process-loss receipt](../data/stage-a-post-write-evidence-yio0k7b2/evidence.json) records job `01bf2403-8210-4ce0-baa5-5fdd510cd766`. The supervisor killed PID 16264 after the evaluator flushed and closed its 5,126-byte output, before the scoring node returned. The durable checkpoint still scheduled only `develop`: no result digest, outcome or seal comparison had been checkpointed. PID 7812 recovered that same job from the same checkpoint. It verified the frozen input pins and the existing evaluation bytes against the sealed development report, then completed the normal seal comparison. Its configured scoring interpreter did not exist.

The recovered file retained its original file ID, modification time, size and SHA-256 (`261b76ee49de75b6c7d49abeed525a8ee6ba3a49ac346afca36e2ee056753387`). Two checkpoints descended from the interrupted checkpoint. There was exactly one matching evaluation artifact in the completed job; the original registry and WAL hashes were unchanged. A same-length whitespace substitution in a separate copy was refused, even though it parsed as the same JSON. A second recovery of the completed job was also refused. [Job receipt](../data/item58-stage-a-job-shjqC1/receipt.json) ? [Workbench regression](../data/item58-post-write-recovery-20261209T233855Z.xml).

Reproduce with `python -B data/verify_stage_a_post_write.py`. The recovery command (`--recover-evaluation <directory> <job-id> <checkpoint-id>`) requires a matching same-host score claim whose owner has verifiably exited and an intact evaluation at the pre-score checkpoint. It cannot regenerate missing or partial output. A same-host replacement can take over a verifiably dead recovery owner before checkpoint advancement, as tested below. An older recovery claim containing only a PID lacks the start identity required for takeover. Cross-host recovery is untested.

### Takeover after recovery owner exit

The [takeover exercise](../data/stage-a-recovery-takeover-evidence-ht1q1jkj/evidence.json) stopped recovery owner PID 9056 after its first claim was flushed and before its checkpoint advanced. Before the kill, a contender was refused while the owner was alive; the evaluation, claim and checkpoint remained unchanged. After the kill, replacement PID 11032 verified that the recorded same-host process had exited and finished job `7ab5c475-acbe-425b-aff5-bc3ef8fcac6d` from the same checkpoint. The recovery processes had no usable scoring interpreter. The only evaluation retained its file ID, modification time, size and SHA-256, and the original registry and WAL hashes stayed unchanged. Failed-auction remained parked.

Each owner records its host, PID and process start identity in an exclusively created claim file. A successor keeps the earlier claim intact and includes its SHA-256 in the next claim; the [completion receipt](../data/item58-stage-a-job-7gY50K/receipt.json) pins generation 2. A live or unverifiable owner cannot be displaced. This covers a fully written claim before checkpoint advancement, not partial claims, loss after the graph advances, or cross-host takeover.

Reproduce: `python -B data/verify_stage_a_recovery_takeover.py`. [Workbench regression: 68 passed](../data/item58-recovery-owner-20261209T234239Z.xml).

### Recovery with compareSeal pending

The [scored-checkpoint exercise](../data/stage-a-compare-seal-evidence-_43ir2ez/evidence.json) killed PID 32704 after scoring committed but before the seal comparison ran. The fourth checkpoint already contained the evaluation digest and parked outcome; its only pending node was `compareSeal`, and there was no receipt. PID 14088 resumed the same job from that checkpoint with no usable scoring interpreter. It appended one terminal checkpoint whose parent was the scored checkpoint. The only node write from that parent was `verifiedReportSha256`.

The evaluation retained its file identity, modification time, size and SHA-256. Recovery published exactly one [receipt](../data/item58-stage-a-job-IJkePS/receipt.json) naming the scored and terminal checkpoints. The original registry and WAL hashes were unchanged, with five trials. Attempts to recover while the scorer was alive, from the preceding pre-score checkpoint, or after the receipt existed were refused without changing the job.

Run `python -B data/verify_stage_a_compare_seal.py` to reproduce. The fresh process uses `--recover-compare-seal <directory> <job-id> <scored-checkpoint-id>`; it verifies the pending node, pre-score parent, frozen inputs and evaluation against the development seal before acquiring its recovery claim. The scoring node is disabled for this mode. [Workbench and Reviewer regression: 73 passed](../data/item58-compare-seal-regression-20261209T234942Z.xml).

### Receipt recovery after terminal checkpoint commit

The [terminal-receipt exercise](../data/stage-a-terminal-receipt-evidence-fyzz72tu/evidence.json) killed scoring worker PID 23952 after checkpoint `1f1f42ad-22d3-6d60-8003-75c472484494` committed and before any receipt existed. A separate SQLite reader verified the terminal state while that worker was still alive. Recovery refused the live owner and, after the kill, refused the preceding nonterminal checkpoint.

Two fresh processes requested the missing receipt for job `b8b12d1a-483c-4db7-b4f1-ee4cc50a6290`. Only PID 18120 published [receipt.json](../data/item58-stage-a-job-gPjZWu/receipt.json); repeating recovery left that file unchanged. Recovery verifies the latest checkpoint and its ancestry read-only, checks the existing evaluation against the registry-sealed development report, and publishes flushed receipt bytes without replacing an existing receipt. Neither process had a usable scoring interpreter. All five checkpoint rows and their writes, the evaluation file identity and bytes, the original archive, and the registry and WAL hashes were unchanged. One receipt was added and no trial was admitted. The verdict remained parked.

Reproduce with `python -B data/verify_stage_a_terminal_receipt.py`. To finalize a missing receipt for this frozen job, use `--recover-receipt <directory> <job-id> <terminal-checkpoint-id>`. This tests a local process exit before publication, not host loss. [Workbench and Reviewer regression: 73 passed](../data/item58-terminal-receipt-regression-20261209T234614Z.xml).

### Independent review of the completed job checkpoint

The [archived hypothesis-to-trial trace](AGENT_WORKBENCH_EVIDENCE.md#failed-auction-hypothesis-to-trial-verified-links-and-missing-approval) verifies which failed-auction specification this job replayed and identifies the missing pre-admission approval reference.

The [Reviewer](../scripts/workbench-stage-a-job-review.ts) opens the completed job checkpoint read-only, checks its parent and the durable `compareSeal` write, hashes the evaluation file, and compares its canonical contents with the original registry seal. Its scenario facts come from that job file. Their citations name the job, checkpoint and evaluation digest. The earlier trial-only review cannot satisfy these checks.

The [Reviewer receipt](../data/item58-stage-a-checkpoint-review.json) binds checkpoint `1f1f4281-1ee5-6fe0-8003-527933c0775e` and evaluation SHA-256 `261b76ee49de75b6c7d49abeed525a8ee6ba3a49ac346afca36e2ee056753387`. A separate portfolio process read that receipt, checked its file digest and reproduced it from the checkpoint and registry before selecting the failed-auction decisions. Both mandatory costs failed the cash floor. The [portfolio receipt and refusal evidence](../data/item58-stage-a-checkpoint-portfolio.json) records **parked**, no allocation, no execution authority, and five registry trials before and after. Neither process ran the scorer.

Read back the two stages independently in PowerShell, using the existing receipt for the portfolio input:

```powershell
$scope = @('data/item58-stage-a-job-PpQ8Mx', 'ce4436be-5d06-4b85-8a03-dd77980f4eaa',
  '1f1f4281-1ee5-6fe0-8003-527933c0775e', '261b76ee49de75b6c7d49abeed525a8ee6ba3a49ac346afca36e2ee056753387')
bun scripts/workbench-stage-a-job-review.ts @scope
bun scripts/workbench-portfolio-preview.ts reviewed-job @scope data/item58-stage-a-checkpoint-review.json 59c13d04fef7354e024b17cb264146e6430c1ba7f5e6bb422f1129787bb6a7cf
```

Using the sealed **report** SHA-256 in place of the job **evaluation** SHA-256 was refused by both processes (exit 2). A pre-score checkpoint, the original trial-only Reviewer receipt, and an altered job review carrying its own correct file hash were also refused. [Regression: 92 tests passed](../data/item58-job-review-regression-20261209T233254Z.xml). This is deterministic local review after graph completion; it does not establish in-graph recovery or cross-host execution.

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
