# Agent Workbench (first slice: synthetic fixture)

The Agent Workbench runs a three-agent research pipeline as a LangGraph graph:

```
Researcher (deterministic stub) -> Backtest Worker (deterministic synthetic stub) -> Independent Reviewer (deterministic, evidence-linked)
```

This slice proves the plumbing: durable checkpoints, research trial registry admission and
terminal records, immutable artifacts, crash recovery and single-worker leases. It uses no market
data, LLM, network, credentials or real strategy. Every output is labelled synthetic. Nothing is
profit, performance, evidence or approval, and nothing touches orders, risk, the paper ledger,
promotions or holdouts.

## Where it lives

| Path | Purpose |
| --- | --- |
| `research/workbench/package.json` | Standalone package with pinned dependencies and `"trustedDependencies": []` |
| `research/workbench/package-lock.json` | Exact npm dependency tree with package integrity hashes |
| `research/workbench/src/cli.ts` | CLI entry |
| `research/workbench/src/workflow.ts` | LangGraph `StateGraph`, the three nodes, recovery and verification |
| `research/workbench/src/agents.ts` | Deterministic stubs (the backtest worker's hashed engine, with `hypothesis.ts`) |
| `research/workbench/src/hypothesis.ts` | The bounded synthetic hypothesis catalog (the only graph input) |
| `research/workbench/src/workspace.ts` | Workspace directory, sentinel, artifact store, runs, leases |
| `research/workbench/src/checkpointer.ts` | `SqliteSaver` over a `bun:sqlite` compatibility object, pin checks |
| `research/workbench/src/ids.ts` | Canonical hashing and deterministic UUIDs |
| `research/workbench/test/` | Tests and child-process helpers |

## Install

```powershell
cd research/workbench
npm ci --ignore-scripts --no-audit --no-fund
bun run src/cli.ts doctor             # must report ok: true
```

Pinned versions (exact, no ranges): `@langchain/langgraph` 1.7.5,
`@langchain/langgraph-checkpoint-sqlite` 1.1.1, `@langchain/core` 1.5.1. The CLI reads the installed
`package.json` versions from `research/workbench/node_modules`. It refuses to run, before recording
anything, if any pin is missing or different.

`better-sqlite3` is installed as a JavaScript dependency of the SQLite checkpointer, but its native
addon is never built or loaded. `--ignore-scripts` and the empty `trustedDependencies` stop its
install script. `doctor` reports whether a native binary happens to be present; the workbench never
needs one.

## Commands

All commands print one JSON document. Exit codes: 0 success, 1 refused, failed or incomplete,
2 usage error.

```powershell
bun run src/cli.ts catalog
bun run src/cli.ts doctor
bun run src/cli.ts init    --workspace demo            # creates data/lab/demo (must not exist)
bun run src/cli.ts init    --lab-dir C:\tmp\wb-run-1   # or a NEW directory anywhere
bun run src/cli.ts run     --workspace demo --run first --hypothesis synthetic-drift-demo [--seed 7] [--bars 500] [--ref fixture:doc=<sha256>]
bun run src/cli.ts resume  --workspace demo --run first
bun run src/cli.ts inspect --workspace demo [--run first]
```

Open **AI agents → Agent Workbench** in the terminal. The panel discovers named fixture workspaces under the terminal’s `data/lab` directory, selects the most recently created workspace, and opens its latest run. Switch workspaces from the picker or use **Refresh Workbench** after a CLI run. Each workspace shows up to 25 runs with stage artifacts, hashes, trial state and reviewer verdict. The [job control CLI](AGENT_WORKBENCH_JOBS.md) submits and runs persisted synthetic jobs using the same stores.

- **Hypotheses:** `--hypothesis` names a catalog entry (`synthetic-drift-demo`,
  `synthetic-reversion-demo`). `--seed` (0 to 2³¹−1) and `--bars` (100 to 5000) are bounded
  integers.
- **References:** `--ref id=sha256` attaches up to 10 opaque immutable reference IDs with digests.
  They are recorded, never read. IDs starting with `holdout` or `prospective` are refused.
- **No file input:** no command reads an input file.
- **Same name:** `run` with an existing run name and the same input resumes it. A different input
  under the same name is refused.
- **Inspect:** `inspect` opens every store read-only. It does not resume, hold the lease, or change
  database bytes. SQLite may leave empty `-wal`/`-shm` sidecars.

Run JSON fields:

| Field | Meaning |
| --- | --- |
| `status` | `completed`, `incomplete-resumable`, `review-inconsistent`, `failed-closed`, `not-admitted` or `trial-<status>` |
| `run` | Run name, deterministic `runId` (also the LangGraph `thread_id`), deterministic `trialId`, `inputSha256` |
| `artifacts` | `research-proposal`, `backtest-result`, `review`: digest, bytes, publication time |
| `registry` | The workspace registry group: lane, status, outcome, `resultSha256`, `evaluationHash` |
| `syntheticMetrics` | Integer units from the seeded fixture series |
| `review` | Reviewer verdict, always with `approval: false`, plus any failed checks |
| `checkpoint` | Checkpointer kind, `durability: "sync"`, whether the run resumed from a checkpoint, and fresh-connection verification |
| `recovery` | Whether the run already existed, and any dead worker whose lease was taken over |
| `holdouts` | Workspace registry holdout counts (always 0) |
| `synthetic`, `approval`, `label` | Always `true`, `false`, and the fixture label |

## Workspace

A workspace is one directory under `data/lab/<name>` (git-ignored) or a new `--lab-dir`:

| File | Contents |
| --- | --- |
| `workbench.json` | Immutable sentinel: workspace UUID and store names. Written exclusively and last at init |
| `workbench.sqlite` | Runs, immutable artifacts, run leases. Exact layout plus app ID `ALWB`, bound to the workspace UUID |
| `checkpoints.sqlite` | LangGraph checkpoints. App ID `ALWC` and a binding row; only `SqliteSaver`'s own `checkpoints`/`writes` tables may be added |
| `trials.sqlite` | A workspace-private research trials registry, created fresh as exact v2 |

The workbench database binds its trial registry by filesystem device and file identity. It refuses a replaced registry, including a genuine empty ALGORY registry. To move an existing closed synthetic job to a physical copy, use the [explicit transfer procedure](AGENT_WORKBENCH_JOBS.md#explicit-transfer-of-a-closed-synthetic-job-workspace). Use `init` for an independent fixture with new identities.

These are separate from `data/terminal.sqlite`, the operator trial registry
(`data/research-trials.sqlite`) and the archive. The workbench never calls `trialsPath()` and
ignores `ALGORY_RESEARCH_TRIALS_DB`. Fixture trials therefore never add to the operator
registry's multiplicity counts.

Opening a workspace validates everything before any store is used, and refuses on any failure:

- `init` refuses an existing directory, so existing files are never adopted.
- The sentinel must be exact.
- Each store must be an ordinary file: not a symlink, and with no other hard link.
- `workbench.sqlite` must have the exact layout.
- Both SQLite stores must be bound to the sentinel's workspace UUID.
- The registry must pass the registry's own exact v1/v2 check, and contain only groups written by
  `research/workbench`.

## Identity

- **Run ID:** `runId = uuid5-shape(sha256("algory-workbench-run-v1" | {workspaceId, name}))`.
- **Trial ID:** `trialId = uuid5-shape(sha256("algory-workbench-trial-v1" | {runId, inputSha256}))`.
- **Input digest:** `inputSha256` is the canonical hash of the validated hypothesis.
- **Run record:** the run row is written once. Reusing a name with a different input, trial ID or
  workspace is refused.
- **Registry admission:** the backtest worker calls the existing `ResearchTrials.admit({ id: trialId, ... })`
  before it scores. That call is idempotent for the same ID and identity. A different identity
  under that ID (for example after the stub source changed) is refused, and the run fails closed.
- **Engine:** the hashed source closure of `research/workbench/src/agents.ts` and `hypothesis.ts`.
- **Candidate artifact hash:** the hash of the stub generator and rule source.

## Recovery model

The durable truth is the three stores. The checkpoint records where to resume.

1. The `run` record is written, then the run lease is taken.
2. The graph is invoked with `durability: "sync"`, so each step's checkpoint is persisted before
   the next step starts.
3. If a checkpoint exists, every artifact digest it carries must exist unchanged in the artifact
   store, or the run fails closed. The graph then continues from that checkpoint. Without a
   checkpoint it starts from the input. Every node is idempotent against the stores:

| Abort point | On resume |
| --- | --- |
| After the proposal artifact | Researcher re-publishes the identical artifact (verified, not duplicated) |
| After registry admission | Same group returned by `admit`; the result is computed and published once; `finish` |
| After result artifact publication | Identical artifact verified and kept (original publication time); `finish` |
| After the terminal record | `finish` with the same status and result digest is a no-op |
| After the review artifact | Reviewer re-publishes the identical review |

4. After the run, the final state is read back. For `SqliteSaver`, a new connection must return the
   same checkpoint ID with the review digest. Otherwise the run reports `failed-closed`
   (synchronous recovery not verified).

**Fail-closed cases:**

- an artifact whose stored digest does not match its bytes;
- a checkpoint pointing at a different artifact;
- an existing artifact with different content;
- a registry group with a different identity;
- a trial that is already terminal with no matching stored result.

For example, if `research-trials.ts reconcile --include-research-lab` marks a crashed run
`interrupted`, the run is not re-scored. Start a new run name.

**Leases:** one worker per run, using a `leases` row taken under `BEGIN IMMEDIATE`. A second worker
is refused while the holder's process is alive. It is also refused when the holder is this same
process, or a process on another host. A dead holder on this host is taken over and reported in
`recovery.leaseTakenOverFrom`. Checkpoint writes happen only while the lease is held. PID reuse
could make a dead holder look alive; then the run is refused, never raced.

## The SQLite checkpointer

`SqliteSaver.fromConnString` would construct `better-sqlite3`, so it is never called. The
constructor gets a small compatibility object over a validated `bun:sqlite` connection:

- `pragma(text)` runs `PRAGMA text`;
- `exec`;
- `prepare(sql)` returns a cached `db.query` with `get` mapping `null` to `undefined`, plus `all`
  and `run`;
- `transaction(fn)` uses explicit `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`. Bun's own transaction
  wrapper keeps Windows file handles open after close.

Tracing is forced off and LangSmith keys are removed before LangChain modules load.

## The stubs

- **Researcher:** derives fixed `lookback`/`threshold` params from the seed. There is no search.
- **Backtest worker:** generates a seeded xorshift integer series (not market data) and scores a
  sign-of-change rule in integer units. Output is byte-identical on every platform and every retry.
- **Reviewer:** does not trust graph state. It re-reads both artifacts (digest-checked) and
  regenerates the series and metrics. It checks the registry group's status, terminal digest, list
  digests, candidate, inputs and lane. It then publishes a verdict (`fixture-consistent` or
  `fixture-inconsistent`) with evidence references, always `approval: false`.

## Tests

`bun test ./test` from `research/workbench`.

- **`test/workbench.test.ts`:** the graph uses LangGraph's `MemorySaver` as an injected test
  checkpointer, so these tests run without the SQLite checkpointer package. They cover:
  - hypothesis bounds, stub determinism and workspace no-adoption;
  - store, sentinel and registry tamper cases, including replacement by a valid but unrelated empty registry;
  - immutable artifacts and identity conflicts;
  - complete-once runs and reruns;
  - in-process aborts at all five points (resume from checkpoint);
  - SIGKILLed child processes at all five points (restart with no checkpoint, store-driven
    recovery, dead-lease takeover);
  - a live holder refusing a second worker, and 4 concurrent fresh attempts;
  - tamper, conflicting identity and reconciled-interrupted fail-closed cases;
  - no network (a preload refuses `fetch`/`WebSocket`/`Bun.connect`), no operator registry writes
    and no holdouts;
  - the `bun:sqlite` compatibility object;
  - CLI usage, init, inspect (read-only) and the missing-pin refusal.
- **`test/sqlite-saver.test.ts`:** runs only when the pinned `@langchain/langgraph-checkpoint-sqlite`
  is installed, and is otherwise skipped with the reason printed. It covers:
  - the CLI end to end with `SqliteSaver`;
  - SIGKILL at all five points followed by CLI `resume` from the durable checkpoint;
  - CLI lease refusal.

Run the tests on the target workstation after `doctor` confirms the exact packages are installed. The SqliteSaver cases exercise a fresh process and connection with synchronous checkpoint commits.

## Known gaps

- **Registry lane:** the trials registry has no workbench lane, and the registry code was out of
  scope. Fixture trials use lane `research-lab`, with `entry: research/workbench` and
  `config.synthetic: true`, in a workspace-private registry. A dedicated lane needs a registry
  change in a later slice.
- **Checkpoint schema check:** `checkpoints.sqlite` checks object names only for `SqliteSaver`'s
  tables. Their DDL is the upstream package's.
- **Synthetic only:** each role uses deterministic fixtures. Concurrency is per-run. Different runs in one workspace proceed independently.
- **Local integrity only:** hashes detect local corruption. They do not authenticate against
  someone able to rewrite the workspace.
