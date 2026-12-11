# Agent Workbench evidence reader (P3 slice)

Kiro produced the initial four-file patch from `735b957` on Claude Opus 5.5
High. The local integration checked patch SHA-256
`2529b8563e20fdd0ec354a80ae8b8e22997a51f40aa3eae26de6b5365e29d9ae`,
fixed strict Bun test typing, and rejects sparse input arrays.

The local Workbench CLI can project retained facts, pinned by expected
digests from a trusted run receipt. Use the run name, an explicit canonical
UTC cutoff, and one to three artifact kind and digest pairs.

```powershell
bun research/workbench/src/cli.ts evidence --workspace <name> --run <run> --as-of <UTC-with-milliseconds> --expect backtest-result=<sha256>
```

The CLI refuses unknown runs and runs created after the cutoff. It displays
missing, invalid and out-of-scope fields explicitly. The deterministic graph and
existing artifact formats use the same contracts. Model-facing roles still
need their budget, required-answer checks and real evidence adapters.

Windows verification passed both TypeScript projects and all 59 Workbench
tests. The suite exercised the actual LangGraph fixture, CLI projection,
and the existing checkpoint and job recovery paths.

A read-only projection of one Workbench run's published artifacts into typed facts, and a
validator for typed claims that cite those facts. It prepares the later Researcher and
Independent Reviewer roles (roadmap P3: "typed proposals and citations, and explicit unknowns")
without calling a model. Everything here is **synthetic fixture evidence**. It does not score,
approve, promote, size or order anything.

| File | Role |
| --- | --- |
| `research/workbench/src/evidence-reader.ts` | Pure core: request validation, projection, claim validation, bound tool pair |
| `research/workbench/src/evidence-store.ts` | Concrete read-only adapter over `Workspace.open(dir, { readonly: true })` |
| `research/workbench/test/evidence-reader.test.ts` | Positive, negative, tamper and read-only cases |

The existing artifacts, their bytes and schema, the engine closure (`agents.ts`), the workflow,
the registry, run and recovery paths, the stores and the UI are unchanged.

## Seam and scope

The core receives one injected reader with exactly the signature of `Workspace.artifact`:

```ts
type ArtifactSource = { artifact(runId: string, kind: ArtifactKind): Artifact | null };
```

No paths, SQL, filesystem, sockets, clock, model or secrets cross the seam. The core imports only
types from `agents.ts` and `workspace.ts`, plus canonical hashing from `ids.ts`. A test pins that
import list.

The caller (trusted orchestrator or terminal code, never the agent) fixes the scope:

```ts
{ runId: '<exact run UUID>', asOf: '<canonical UTC instant>', expected: [{ kind, sha256 }, ...] }
```

- `runId` must be an exact lowercase UUID. Run names are not accepted.
- `asOf` must be in `Date.prototype.toISOString` form. An artifact whose `publishedAt` is later
  than `asOf` is out of scope (`after-as-of`), and citing it is a `future-citation`. The core
  never reads the clock.
- `expected` lists 1–3 kinds, each at most once, with the immutable digest the caller already
  holds. Sources for that digest: the checkpointed `proposalSha256`/`backtestSha256`/`reviewSha256`,
  the registry terminal `resultSha256`, or a run report captured earlier. Unlisted kinds are
  `not-requested`.

## Projection

For each requested kind the core re-reads the artifact through the seam and assigns one status.
The checks run in this order:

1. `unreadable`: the source threw, for example a tampered store row.
2. `missing`
3. `identity-mismatch`: the source returned another run or kind.
4. `oversize`: over 256 KiB.
5. `digest-mismatch`: the SHA-256 of the canonical body, recomputed here, differs from the source's
   digest, its byte count or the caller's expected digest.
6. `after-as-of`
7. `unsupported-shape`: not the exact v1 keys and literals, or a review verdict that contradicts
   its own checks.
8. `in-scope`

Only `in-scope` artifacts yield facts. Every field in the closed enumeration appears exactly once:
either as a fact or in `unknown` with a reason.

| Kind | Fields (unit) |
| --- | --- |
| research-proposal | `proposal.hypothesisSha256` (sha256), `proposal.strategyId` (identifier), `proposal.lookbackBars` (bars), `proposal.thresholdUnits` (synthetic-units), `proposal.ruleSign` (direction-sign), `proposal.planSteps` (count) |
| backtest-result | `result.trialId` (uuid), `result.proposalSha256` / `result.seriesSha256` (sha256), `result.bars` / `result.barsInMarket` (bars), `result.syntheticScoreUnits` / `result.maxSyntheticDrawdownUnits` (synthetic-units), `result.positionChanges` (count), `binding.resultCitesProposal` (boolean) |
| review | `review.verdict` (label), `review.checksTotal` / `review.checksPassed` / `review.checksFailed` (count), `review.citedProposalSha256` / `review.citedResultSha256` (sha256), `binding.reviewCitesProposal` / `binding.reviewCitesResult` (boolean) |

- **Binding facts** compare one artifact's recorded reference with the other artifact's
  recomputed digest. They are cited against the artifact that holds the reference. When the other
  artifact is out of scope the fact is unknown (`depends-on-unavailable`).
- **Cited review digests** come only from the review evidence entry whose ref is exactly
  `workbench:<runId>/<kind>`. Without that entry the fact is `not-recorded`.
- **Evidence IDs** have the form `workbench:<runId>/<kind>@<sha256>#<field>`.

## Claims

Claims are untrusted input, such as a future model's output:

```ts
{ claim: 'value', field, value, unit, citation: { runId, kind, sha256, field } }
{ claim: 'unknown', field }
```

`validateClaims(source, request, claims)` builds a fresh projection from the source. It never
accepts a projection from the caller. Claims never throw. Each claim gets one closed status:

- **Accepted:**
  - `supported`;
  - `unknown-accepted` (the field is not answerable in this scope);
  - `unknown-answerable` (the claim is honest, but the evidence did answer the field; counted for
    coverage).
- **Rejected:**
  - `malformed`;
  - `unknown-field`;
  - `duplicate-claim`;
  - `unknown-with-citation`;
  - `cross-run-citation`;
  - `citation-field-mismatch`;
  - `citation-kind-mismatch`;
  - `future-citation`;
  - `citation-not-in-scope`;
  - `citation-digest-mismatch`;
  - `cited-fact-unknown`;
  - `wrong-unit`;
  - `wrong-value`.

Values must match the fact strictly in both type and value, so `"12"` does not match `12`.
Numbers must be safe integers. A set is `valid` only when it is a non-empty array of at most 64
claims and every claim is accepted.

`evidenceTools(source, request)` returns a frozen `{ project, validate }` pair bound to one
scope. Every `validate` re-reads the source, so an artifact that changes after projection is
caught.

## Use

```ts
import { withRunEvidence } from './src/evidence-store';
const outcome = withRunEvidence(dir, { runId, asOf, expected }, tools => tools.validate(claims));
```

The callback must be synchronous, because the workspace closes on return. A callback that
returns a promise is refused.

## Tests

Run `bun test ./test/evidence-reader.test.ts` from `research/workbench`. These tests do not use
`helpers/fixtures.ts`, which loads `@langchain/langgraph`, so they run without the pinned
packages. The fixture run is published through the real `Workspace` API using the stubs' own
outputs. Its review is a `reviewerStub` over a short check list, not the workflow's private checks.

They cover:

- **Read-only:** database bytes are unchanged, and only empty `-wal`/`-shm` sidecars appear, as
  in the existing CLI inspect test.
- **Independent recomputation:** the test regenerates the series, reruns `stubRule` and compares.
- **Positive claim sets**, including explicit unknowns.
- **Every rejected status**, plus the set-level errors.
- **Untrusted sources:** forged bodies, wrong byte counts, foreign artifacts, a throwing source,
  missing and oversized artifacts, off-schema bodies and a self-contradicting review.
- **Pinning:** a caller digest that differs from the store yields no facts for that kind.
- **Tampering:** a tampered SQLite row makes that artifact unreadable.
- **Strict requests:** malformed requests are rejected.
- **Re-reads:** each validation reads the source again.
- **Imports:** the core's import list is pinned.

One extra case runs a genuine `runWorkbench` with `MemorySaver` and validates a full claim set
using digests from the run report. It runs only where `@langchain/langgraph` 1.7.5 is installed,
and is otherwise skipped with a printed reason.

## Role rehearsal

Use the `rehearse-role` subcommand on a named synthetic run. Copy artifact digests
and timestamps from `inspect`. Supply an ISO UTC cutoff with milliseconds and
the `research-proposal` digest for either role. Supply the `backtest-result`
digest only for `reviewer`.

```powershell
bun research/workbench/src/cli.ts rehearse-role --workspace <name> --run <run> --role researcher --as-of <utc> --expect research-proposal=<sha256>
bun research/workbench/src/cli.ts rehearse-role --workspace <name> --run <run> --role reviewer --as-of <utc> --expect research-proposal=<sha256> --expect backtest-result=<sha256>
```

### Record and replay a fixture role transcript

Append `--transcript-out <new-file>` to a successful `rehearse-role` invocation to save its versioned provider response. The CLI publishes the canonical record exclusively and returns its byte count and SHA-256. Keep that digest separately. On a later invocation, use the same role, evidence hashes, run and `--as-of` cutoff, then append `--transcript-in <file> --transcript-sha256 <retained-sha256>` instead. Replay checks the exact bytes and packet identity, then runs the normal citation, value and approval-field checks against the pinned artifacts. An edited claim still fails when its file has been rehashed. The transcript contains synthetic evidence and grants no permissions.

The fake provider receives only a versioned packet of role-specific facts. It
receives no tools, paths, strategy outputs for the Researcher, or release
authority. ALGORY validates every required citation again from the store. The
Reviewer also checks the registry's sealed result reference and availability
time. Unsupported or unavailable claims block the rehearsal. A successful run
prints the packet and response hashes and uses exit code 0. A blocked or invalid
rehearsal exits 1. The command is read-only and uses the existing artifacts and
checkpoints. Paid provider transcripts and integration into the durable graph
are separate work.

## Integration notes and open concerns

- **Researcher and Reviewer hookup:** a later graph node builds `evidenceTools` from its trusted
  run identity and checkpointed digests. It gives the model only `project()` output and accepts
  only claims for which `validate(...).valid` is true. A rejected set fails closed or goes back for
  revision. A new artifact kind must not be published until the claim contract and the
  registry's admission rules are reviewed.
- **`publishedAt` is store metadata, not digest-bound.** Someone able to rewrite the workspace
  can change it. The workspace's existing local-integrity limit applies.
- **Run existence is not checked.** The seam deliberately excludes `runs`. An unknown run ID
  yields `missing` for every kind.
- **Size bound:** the 256 KiB check runs on the canonical text. A hostile in-process source could
  still pass a huge object; the real store bounds bodies at publication.
- **Synthetic v1 only:** real BTC evidence needs its own kinds, units, provenance and as-of rules
  before any market-data claim is allowed.
- **Dashboard and jobs:** the adapter opens the workspace the same read-only way as
  `src/agent-workbench-view.ts`. No server route, UI or job-store hookup is included.
