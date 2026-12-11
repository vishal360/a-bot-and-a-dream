# Agent Workbench evidence reader (P3 slice)

Kiro produced the initial four-file patch from `735b957` on Claude Opus 5.5
High. The local integration checked patch SHA-256
`2529b8563e20fdd0ec354a80ae8b8e22997a51f40aa3eae26de6b5365e29d9ae`,
fixed strict Bun test typing, and rejects sparse input arrays.

## Evidence receipts in the fixture graph

New synthetic runs record an immutable Researcher receipt after publishing the proposal and before admitting the trial. The Independent Reviewer records a second receipt after the registry has sealed the result and before the review artifact is published. Each receipt binds the run, trial, input digest, original artifact hashes, cutoff, typed claims, packet hash and response hash. The reviewer also binds the trial's evaluation hash. Both receipts use the deterministic fixture provider.

Cutoffs come from the stored artifact and seal times. The graph can reproduce the same receipt after a crash. On resume, it checks the receipt against the checkpoint and revalidates the cited values from the stored artifacts. Job reconciliation requires valid receipts before marking a new run complete. A corrupt receipt blocks resume and completion without opening another trial.

The workspace adds two immutable tables when opened for writing. Existing workspaces still open read-only. Existing runs keep their graph profile, original artifacts, checkpoints and trial IDs. New runs use the evidence receipt profile. The dashboard shows pending, verified or invalid evidence under each role. Verified status shows the claim count and the receipt digest. CLI `inspect` reports the same role summary.

Open the `btc-evidence-demo` fixture workspace and the `evidence-demo` run for the locally saved example. Read either saved receipt and its citations with the read-only command below. It checks the receipt against the original data again before printing claims.

```powershell
bun research/workbench/src/cli.ts role-receipt --workspace btc-evidence-demo --run evidence-demo --role researcher
bun research/workbench/src/cli.ts role-receipt --workspace btc-evidence-demo --run evidence-demo --role reviewer
```

The Workbench fixture still keeps execution and admission with deterministic code. Real-provider access and market evidence stay gated on provider budgeting and authorization, qualified inputs and the scoring workflow.

### Local Reviewer benchmark baseline

The December 5 check derived verdicts from the pinned raw records for all 20 Qualia Reviewer cases before reading their separate gold labels. It reproduced all 20 exact verdict and issue-code sets, with zero false accepts. The results were 14 rejects, 5 accepts and 1 insufficient-evidence verdict. The checks covered decision time, fill timing and quantity, funding sign, attempt inventory and artifact hashes.

The local receipt is `data/workbench-qualia-reviewer-baseline-20261205.json`, with canonical body SHA-256 `96fbb18da9bf33d816f8eee23f8d9e2153df27d476bda641a9ceb10d38ae5fa9`. Its evidence, case and label digests are retained in the receipt. The expanded blind benchmark adds eight boundary cases and grades exact citation witnesses alongside verdicts and optional pinned ledger cost. Keep the labels local. [Blind reviewer benchmark](WORKBENCH_REVIEWER_BENCHMARK.md)

## Read-only evidence projection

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

The projection reads the same canonical proposal, result and review artifacts, including for runs created before role receipts were introduced.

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
checkpoints. Paid-provider dispatch remains separate from the graph's deterministic fixture receipts.

## Parked BTC trade-flow review and portfolio intake

The fixed trade-flow filter on the lagged BTC price signal stopped at the planning gate. This is a retrospective development review of Lighter BTC market 1. The Researcher cites the [full-denominator IOC audit](../data/btc-trade-flow-full-denominator-20261206/admission-with-partials.json) and [public funding witness](../data/btc-trade-flow-full-denominator-20261206/funding-witness.json). In a separate process, the deterministic Reviewer reopens both files against the canonical SHA-256 pins, checks that the funding witness points to the audit, and reconstructs the findings from the path records.

| Across 93 price signals | Filtered candidate | Price-only control |
| --- | ---: | ---: |
| Chronological cost-bounded cycles | 13 | 17 |
| Retrospective nonoverlapping ceiling | 21 | 37 |
| Planning floor per lane | 25 | 25 |

Even the candidate ceiling falls four cycles short. Neither lane completed 25 cycles chronologically. June 1, July 1 and August 1, 2026 are isolated development dates: the longest contiguous block is one day against a 90-day floor. The witness accounts for 29 modeled funding debits; Standard-account settlement is still unverified.

The offline portfolio intake reopens the pinned evidence and verifies the stored Reviewer receipt. It returns `park-before-scoring`, allocation 0 and no order authority. A changed audit or funding digest is refused even when the caller supplies the correct file hash for the changed packet. No scored trial or holdout was used.

The CLI writes canonical JSON to stdout and prints its file SHA-256 on stderr. Save stdout as UTF-8 bytes without transcoding (use the binary-capture verifier below on Windows). Supply those file hashes to the next role; the separate content hash in `receipt.sha256` identifies the stored Reviewer body.

```text
bun scripts/workbench-trade-flow-review.ts research
bun scripts/workbench-trade-flow-review.ts review <research.json> <research-file-sha256>
bun scripts/workbench-trade-flow-review.ts intake <research.json> <research-file-sha256> <review.json> <review-file-sha256>
```

[Three-process run and refusal evidence](../data/item58-trade-flow-review-zv2zbael/evidence.json) ? [Reviewer](../data/item58-trade-flow-review-zv2zbael/reviewer.json) ? [Portfolio intake](../data/item58-trade-flow-review-zv2zbael/portfolio.json) ? [Binary-capture verifier](../data/item58-trade-flow-review-zv2zbael/verify.py) ? [Regression results](../data/item58-trade-flow-review-zv2zbael/workbench.xml).

## Sealed BTC development evidence

The BTC development panel in Agent Workbench shows local Lighter BTC Stage A
development seals from the canonical registry. The dashboard verifies exact plan
and result bytes before showing modeled costs, excess returns, drawdown and checks.
Unpublished and invalid results do not disclose economic values. The synthetic
jobs below the panel have their own fixtures and controls.

```powershell
bun scripts/publish-workbench-btc-development.ts <trial-id> <campaign-directory>
bun scripts/workbench-btc-brief.ts <trial-id> <report-sha256> <as-of-utc> [claims.json]
```

Publish only after an independent Stage A inspection. The publisher copies the
two sealed files to `data/btc-workbench-evidence` in one directory publication.
An exact repeat is idempotent. Keep the independent report digest from inspection
and use a canonical UTC cutoff with milliseconds for the brief.

The first real development trial `e2f71c7c-ef25-b479-751e-5aba8b72f11c` is published
locally. Its report SHA-256 is `79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af`.
See the [funded campaign](BTC_FUNDED_DEVELOPMENT.md) for both pinned source files
and the independently reproduced outcome.

A value claim has `claim: "value"`, `evidenceId`, `value` and `unit` from the
packet. Quote micro amounts are strings. An explicit unknown has
`claim: "unknown"`, `field` and `reason` from the packet. Claim verification
exits 1 for unsupported claims and 2 for unverified input. The brief excludes
confirmation data and file locations. It sends nothing to a provider and
grants no paper, order or approval authority.

### Researcher and reviewer receipts

Open **AI agents → BTC development evidence → Researcher and reviewer receipts** on the selected trial. The dashboard verifies the receipt against the exact plan and sealed result and displays the blocker selected for each required 5 and 10 bps one-way cost scenario. The 2 bps diagnostic remains in the result table. The Researcher sees the frozen development dates, policy and candidate family. The Reviewer sees the exact mandatory scenario facts and must cite one supported blocker or clearance for every scenario. Actual fills, account settlement and prospective net return are explicit unknowns.

Run these commands from the repository root. Keep the original report digest and the receipt digest in the handoff.

```powershell
$trial = 'e2f71c7c-ef25-b479-751e-5aba8b72f11c'
$report = '79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af'
$asOf = '2026-12-04T21:39:20.904Z'
bun scripts/workbench-btc-review.ts record $trial $report $asOf
bun scripts/workbench-btc-review.ts verify $trial $report deterministic 083495f4730720c4a0d0a31cc10ed7d30b7f78b82845ee4ffc153fee53487367
bun scripts/workbench-btc-review.ts packet $trial $report $asOf researcher
bun scripts/workbench-btc-review.ts packet $trial $report $asOf reviewer
```

The retained deterministic receipt recorded six Researcher claims and twelve Reviewer claims. For both trend breadth and failed auction, the Reviewer reproduced a cash excess failure at 5 and 10 bps. The evidence cutoff is the saved Stage A seal, so this is a retrospective review. The receipt is under `data/btc-workbench-evidence/<trial-id>/role-review-v1-deterministic/receipt.json`. Keep it alongside the existing plan and report.

To validate externally prepared responses, generate each role's packet separately. Return an object with `schema: "algory-btc-development-role-response-v1"`, the exact `role`, its `packetSha256`, `claims`, and `decisions`. Copy exact values and units from the cited facts, include each `requiredFields` claim, and use the unknown format above for explicit unknowns. The Researcher sets `decisions` to an empty array. The Reviewer returns one `{candidate, costBps, reason}` in packet order for each scenario, selecting one allowed reason and attaching the claims in its `witnesses`.

```powershell
bun scripts/workbench-btc-review.ts record $trial $report $asOf researcher.json reviewer.json
bun scripts/workbench-btc-review.ts verify $trial $report imported <retained-imported-receipt-sha256>
```

Each method publishes one complete directory atomically. An exact retry returns the same receipt. A competing response, mismatched cutoff, dropped witness, forged authority field, or changed source fails validation. `verify` exits 1 for a missing receipt and 2 for invalid evidence. The dashboard independently reconstructs both roles' validation and shows unavailable or invalid receipts without claim values. The imported label identifies local input and carries no assertion about model identity.

### Bounded BTC role dispatch

The operator CLI can send the two historical role packets to Gemini. It rebuilds one packet at a time from the registry and original Stage A evidence, so there is no external packet upload path. The Researcher packet has the frozen plan facts. The Reviewer packet has the sealed development facts and explicit unknowns. The request has no trading or research tools. There is a distinct authorization plan, rate card, and attempt directory for each role.

Prepare and independently pin two JSON files per role. Inspect the output of `workbench-btc-review.ts packet` for the exact packet the role may receive. The first retained trial's packet SHA-256 values are `221c1fbef27b46c2f019cca1b3c75131af253f392c11a90a2cec0568eced3e48` for the Researcher and `49f1ac5e3df3022f51da915ba889299595ab1cc6f4110e9bbbaab0e1f7c9c9e4` for the Reviewer at the original seal cutoff.

| Record | Required fields |
| --- | --- |
| Cost plan | `schema` set to `algory-btc-development-role-cost-plan-v1`, `role`, `packetSha256`, `model`, canonical UTC `from` and exclusive `to`, integer `maximumPromptTokens`, and decimal-string `maximumCostMicros`. The authorization window lasts at most 24 hours and starts at or after the evidence cutoff. |
| Rate card | `schema` set to `algory-btc-development-role-gemini-rate-v1`, `model`, exact `responseModelVersion`, `costPlanSha256`, and integer USD millionths per million tokens for `inputMicrosPerMillion`, `outputMicrosPerMillion`, and `cachedMicrosPerMillion`. |

Confirm the account's pricing tier and response version before authorizing a call. Keep the dedicated API key in `ALGORY_BTC_ROLE_GEMINI_API_KEY`. The CLI first checks that the declared prompt limit and the fixed 4,096-token output limit fit the local cost reservation at the supplied rates. It then submits the exact request to the token-count endpoint and allows one generation only if that count and the live authorization window still qualify. Generation reserves the full local cap before sending. Returned output and thinking token usage, the model version, and every citation are checked afterward. The estimates come from frozen prices and provider usage metadata. Actual billed cost requires a separate billing reconciliation. [Gemini pricing](https://aistudio.google.com/docs/pricing) · [Token counting API](https://aistudio.google.com/api-reference/tokens/count-tokens)

Use the `$trial`, `$report`, and `$asOf` values above. Replace the path and digest variables with independently retained pins. Each `dispatch` command contacts Gemini and requires the explicit authorization flag. `verify` and `seal` are offline and do not need the key.

```powershell
bun scripts/workbench-btc-role-dispatch.ts dispatch $trial $report $asOf researcher $researcherPlan $researcherPlanSha $researcherRate $researcherRateSha --authorize-provider
bun scripts/workbench-btc-role-dispatch.ts dispatch $trial $report $asOf reviewer $reviewerPlan $reviewerPlanSha $reviewerRate $reviewerRateSha --authorize-provider
bun scripts/workbench-btc-role-dispatch.ts verify $trial $report $asOf reviewer $reviewerPlan $reviewerPlanSha $reviewerRate $reviewerRateSha $reviewerDispatchSha
bun scripts/workbench-btc-role-dispatch.ts seal $trial $report $asOf $researcherPlan $researcherPlanSha $researcherRate $researcherRateSha $researcherDispatchSha $reviewerPlan $reviewerPlanSha $reviewerRate $reviewerRateSha $reviewerDispatchSha
```

Keep each dispatch's printed `receiptFileSha256` for verification. The directory under `data/btc-workbench-role-dispatch` preserves the request, prompt count, usage ledger, and exact provider response where available. A failed count stops before generation and the frozen plan stays consumed. A transport failure, incomplete response, unknown usage, or overrun leaves an audit record and requires a new explicit authorization for any repeat. A duplicate or concurrent command fails on the already claimed plan directory. Preserve that directory when investigating interruptions.

Sealing independently rereads both responses and their pricing evidence and publishes `role-review-v1-provider/receipt.json` with the four exact plan and rate files under `dispatch-inputs-v1/`. The review binds both dispatch receipts and all four input digests. **Budgeted provider review** rechecks the Stage A citations, role responses and original usage ledgers from `data/btc-workbench-role-dispatch`. It displays estimated combined spend in USD after both archive checks pass. The estimate uses the archived rates and token usage. Billing remains unverified.

If an older receipt predates the archived inputs, the dashboard reports that dispatch evidence is unavailable. Run the same `seal` command with the original pins to attach the four inputs offline. The original receipt digest stays the same. Modified evidence withholds the provider claims and estimate. The deterministic review and the Stage A result remain available if they verify independently. The existing real trial was rehearsed with a simulated transport using its actual role packets and citations. Provider-measured evidence and qualified strategy review remain open.

### Resume or cancel a paired role workflow

The pinned LangGraph and SQLite checkpointer run the Researcher, the Reviewer, and review sealing in order. Each completed stage saves its receipt digest against the exact workflow. A Windows process lease serializes graph workers for the same trial, including requests with different combinations of plans. Every resume rechecks the reports, quotations, rate pins, and retained provider usage before accepting a checkpoint.

Put the two plans and two rate cards beside the workflow request. Use the verified `$trial`, `$report`, and `$asOf` above and the approved combined cap in `$approvedPairCapMicros`. The sum of the two role maximums must fit inside that cap. Here is a request template for four files with the indicated names.

```powershell
$researcherPlanSha = (Get-FileHash researcher-plan.json -Algorithm SHA256).Hash.ToLowerInvariant()
$researcherRateSha = (Get-FileHash researcher-rate.json -Algorithm SHA256).Hash.ToLowerInvariant()
$reviewerPlanSha = (Get-FileHash reviewer-plan.json -Algorithm SHA256).Hash.ToLowerInvariant()
$reviewerRateSha = (Get-FileHash reviewer-rate.json -Algorithm SHA256).Hash.ToLowerInvariant()
@{
  schema = 'algory-btc-provider-workflow-request-v1'
  trialId = $trial
  reportSha256 = $report
  asOf = $asOf
  maximumCostMicros = [string]$approvedPairCapMicros
  researcher = @{ planFile = 'researcher-plan.json'; planSha256 = $researcherPlanSha; rateFile = 'researcher-rate.json'; rateSha256 = $researcherRateSha }
  reviewer = @{ planFile = 'reviewer-plan.json'; planSha256 = $reviewerPlanSha; rateFile = 'reviewer-rate.json'; rateSha256 = $reviewerRateSha }
} | ConvertTo-Json -Depth 4 | Set-Content workflow.json -Encoding utf8
$workflowSha = (Get-FileHash workflow.json -Algorithm SHA256).Hash.ToLowerInvariant()
```

Run the following from the ALGORY repository root and set `$workflowFile` to the request file's path. Keep the request's pinned digest. The first `run` can initialize or resume locally. Only the version carrying the explicit authorization flag can start generation.

```powershell
bun scripts/workbench-btc-role-workflow.ts status $workflowFile $workflowSha
bun scripts/workbench-btc-role-workflow.ts run $workflowFile $workflowSha
bun scripts/workbench-btc-role-workflow.ts run $workflowFile $workflowSha --authorize-provider
bun scripts/workbench-btc-role-workflow.ts cancel $workflowFile $workflowSha
```

Use the same request and digest after an interruption. A valid terminal provider receipt resumes offline even if the original generation window expired. A claimed plan without a verifiable terminal receipt is reported as ambiguous and blocks the pair. Inspect its existing dispatch ledger before preparing a distinct authorization. When the workflow reaches a new paid step without authorization, it returns `waiting-authorization`. If a later eligible window has yet to open, an authorized run returns `waiting-window`. A stopped workflow exits 1 and a validation failure exits 2.

Cancellation is durable and applies at the next workflow boundary. An already committed provider generation may finish and its evidence is kept. The cancelled workflow cannot start another generation or publish the paired review. Once the sealed review exists, cancellation is refused. Keep the state under `data/btc-workbench-role-workflows` together with the sibling dispatch evidence store. Rebinding that store is refused so an interrupted generation cannot disappear during recovery.

## Offline Strategy Designer and Portfolio / Execution Adviser (task 59)

Both commands emit one JSON object: the scoped input packet, the deterministic response bound to its canonical packet digest, and the canonical response digest. To verify a saved answer, retain the response digest independently and replay the same scope. A changed input, cutoff, claim, missing field or recommendation changes the digest. The provider cap for each command is **zero calls, zero input/output tokens and zero USD micros**. Neither command invokes a model, evaluator, risk engine or order service.

**Strategy Designer:** select an existing synthetic Workbench run and its published proposal. No new run or trial is needed. For example, from the repository root:

```powershell
bun research/workbench/src/cli.ts design-strategy --lab-dir $lab --run $run --as-of $cutoff --expect "research-proposal=$proposalSha"
# Optional exact readback: append --expect-response $responseSha
```

The `algory-strategy-designer-input-v1` packet projects only the selected run's proposal, with the artifact ID, SHA-256, field, literal unit and publication time. The `algory-strategy-spec-preview-v1` response proposes the signed lookback rule for the next bar, unit sizing, an invalidation condition and a one-shot test plan. These are synthetic assumptions. It does not estimate a market size or score. A missing, late or substituted proposal yields no spec; another artifact kind is refused. The workspace uses its usual read-only SQLite connections; SQLite may create empty WAL and shared-memory sidecars in the **synthetic workspace**.

**Portfolio / Execution Adviser:** use an independently pinned, standalone rollback-mode terminal snapshot. Select a BTC Fleet decision that recorded a position and an earlier Paper submission by the same bot and strategy.

```powershell
bun scripts/workbench-portfolio-preview.ts $snapshot $snapshotSha $decisionId $priorSubmissionId $cutoff
# Optional exact readback: append the expected response SHA-256.
```

The `algory-portfolio-execution-input-v1` packet has timestamped Fleet and Paper facts. The adapter reconciles signed BTC exposure against at most 256 exact v2 Paper fills before the decision, across actors in that Paper account. It links the selected submission to its settlement by order ID, actor, market, side, quantity and clock. The `algory-portfolio-note-preview-v1` response cites this exposure and the prior fill's size and fee. Signed adverse slippage compares the fill's settled quote per BTC to the recorded submission-side touch (positive = worse; fees excluded). It is unknown when that quote is missing or arrived too late. Same-instant ledger ambiguity, too much history or missing exact settlements withhold the allocation preview; contradictory exposure or identity fails verification. The current decision and prior submission must also carry the same recorded strategy artifact SHA-256. The Adviser cites both journal rows; a missing version on either row (including an older table without the column) withholds the recommendation and execution attribution. Different hashes for the same named strategy fail the join. A hash pin establishes which local snapshot was read, not that its journal is complete or exchange-authenticated. Snapshot commands do not create WAL sidecars.

Missing evidence is reported as `{field, reason}`. Account allocation weights and actual venue fills are outside this packet. Exit 0 means a preview is available; a blocked preview prints its reasons and exits 1. A proposed spec or portfolio note cannot change a backtest, a limit, allocation, Paper state or an order. Qualified strategy inputs, full-account valuation, graph persistence of these previews and provider-backed evaluation remain open.

Offline check (temporary fixture stores, no trial admission):

```powershell
bun test ./tests/workbench-advisory-previews.test.ts
```

## Integration notes and open concerns

- **Researcher and Reviewer hookup.** The graph uses its own run identity and checkpointed digests.
  The role contract accepts a complete required field set with a supported citation for each field.
  New market evidence requires reviewed kinds, units, provenance and admission rules.
- **`publishedAt` is store metadata, not digest-bound.** Someone able to rewrite the workspace
  can change it. The workspace's existing local-integrity limit applies.
- **Run existence is not checked.** The seam deliberately excludes `runs`. An unknown run ID
  yields `missing` for every kind.
- **Size bound:** the 256 KiB check runs on the canonical text. A hostile in-process source could
  still pass a huge object; the real store bounds bodies at publication.
- **Role dispatch.** The fixture graph uses synthetic kinds. Real Stage A
  development evidence has verified role packets and retrospective receipts.
  The separate operator CLI supports bounded provider dispatch and a
  restartable retrospective graph. Provider-measured evidence and qualified
  strategy workflow integration remain open.
- **Dashboard and jobs.** The dashboard uses the read-only status view. Job recovery verifies both
  receipts before reporting a completed new run.

### Persist and replay a Portfolio Adviser handoff (P3 item 59)

Use this handoff to pass the exact offline Adviser note and its cited Paper evidence to a local reviewer. Start with a standalone snapshot, the preview response SHA-256 and the expected Fleet strategy artifact SHA-256. Both selected decisions must cite that same strategy version. The first command reconstructs the preview and prints the proposed record and its file digest without writing anything:

```powershell
$scope = @($snapshot, $snapshotSha, $decisionId, $priorSubmissionId, $cutoff, $strategySha, $responseSha)
bun scripts/workbench-portfolio-handoff.ts pin @scope
```

Inspect the recommendation, execution evidence and missing fields. Keep the returned `handoffSha256` independently as `$handoffSha`. Use an operator-controlled local directory that already exists and a dedicated JSON filename:

```powershell
bun scripts/workbench-portfolio-handoff.ts save @scope $handoffFile $handoffSha
bun scripts/workbench-portfolio-handoff.ts replay @scope $handoffFile $handoffSha
```

`algory-portfolio-adviser-handoff-v1` contains the strategy pin, scoped preview packet, response and response digest. The handoff digest covers the exact UTF-8 file bytes (key-sorted JSON and one LF). Save publishes a flushed file by hard link without replacing an existing destination; the local filesystem must support hard links. A byte-identical retry returns `already-saved`. Replay rebuilds the preview from the supplied snapshot and compares the complete saved file before printing the record. A blocked recommendation, different strategy, bad pin, conflicting file or missing replay file exits 2. A usable preview may still report unknown slippage, allocation weight or venue fills; the handoff preserves those limitations.

This is a handoff of recorded Paper evidence. Its zero provider budget and preview-only authority carry through; it opens no trial and submits no orders. The v1 handoff does not establish strategy performance or approve deployment. Verify with temporary fixtures: `bun test ./tests/workbench-portfolio-handoff.test.ts`.

**Order attribution (item 59).** A matching strategy hash is necessary but does not identify which submission owns a fill if two submissions claim the same order ID. The Adviser now requires exactly one Fleet submission with that ID by the selected decision time and one matching Paper settlement strictly before it to attribute execution. A linked Fleet outcome is not another submission. Later rows do not affect historical attribution. Conflicting in-scope rows exit 2 before save, even if the account's aggregate BTC exposure reconciles. Unambiguous previews retain their existing hashes.

The CLI regression uses a standalone Paper fixture: save succeeds with a linked outcome and a later submission; moving the competing submission inside the cutoff or duplicating the earlier settlement refuses save and preserves the original handoff. Run it with `bun test ./tests/workbench-portfolio-handoff.test.ts -t 'one causal'`. This verifies local journal attribution. It supplies neither a qualified after-cost strategy nor the full-account valuation needed for an allocation weight.

### Pass a reviewed development result to the Portfolio Adviser

The `reviewed-development` input verifies the sealed Stage A development report and reconstructs the selected Researcher/Reviewer receipt using the read-only registry. The named candidate must occur exactly once in that trial and its registered artifact hash must match the requested strategy. Only that candidate's 5 and 10 bps decisions enter the note; witnesses cite the report. Select one trial explicitly. No holdout lookup, trial admission, provider dispatch or Paper session is needed.

Reproduce the retained December 4 trend-breadth result from the repository root:

```powershell
$strategy = 'e26f26272f93b112803f2874212eaa6a96c56e0ef215b53db229c82a0d9d65f4'
$review = @('e2f71c7c-ef25-b479-751e-5aba8b72f11c', '79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af', 'deterministic', '083495f4730720c4a0d0a31cc10ed7d30b7f78b82845ee4ffc153fee53487367', 'btc-hourly-trend-breadth-v1')
bun scripts/workbench-portfolio-preview.ts reviewed-development $strategy @review
```

Observed response SHA-256: `72fa5dda2b3e75f2c84b8e97c09a8dc962d6a5fb0e4c52e78756fa5229e62efb`. Both scenarios returned `cash-floor`; disposition **parked**, no allocation. Substituting the registered failed-auction hash (`e54403d83c7969e08a9bd40d1542011e65a7c000c0b1a8a3433699046dc8152e`) with the same review and candidate exited 2.

#### Failed-auction hypothesis to trial: verified links and missing approval

The [archived rationale](../data/funding-evidence/btc-stage-a-funded-candidate-family-20261205/reproduction-checkout/docs/BTC_FUNDED_DEVELOPMENT.md) hypothesizes that a rejected breach of a prior low can mean-revert. Its [frozen implementation](../data/funding-evidence/btc-stage-a-funded-candidate-family-20261205/reproduction-checkout/src/btc-stage-a-candidates.ts) looks for a completed hour that trades below the prior six-hour low, closes above it and finishes in the top quarter of its range. The signal targets the next open and holds for four hours. The rationale describes candle prices, not the cause of the move.

| Link | What the retained records establish |
| --- | --- |
| Archived hypothesis and proposal ? frozen plan | The pinned reproduction ZIP contains the rationale and the two-rule proposal. Combining the proposal with the frozen engine reproduces the exact plan bytes. All 43 engine sources match their hashes, including the rule implementation. |
| Frozen plan ? admission | The plan hash and development phase derive trial `e2f71c7c-ef25-b479-751e-5aba8b72f11c`, admitted December 4 at 21:39:14.403 UTC. The plan, development tape and source pins match the registry and job. The engine hash and strategy ID reproduce the registered failed-auction artifact. |
| Job ? Reviewer ? portfolio | The checkpoint and evaluation identify replay job `ce4436be-5d06-4b85-8a03-dd77980f4eaa`. The read-only Reviewer reproduced its receipt byte-for-byte. Portfolio intake reproduced the two cash-floor rejections at 5 and 10 bps, the parked decision and no allocation. |

**Missing link:** Admission has only three input references (plan, tape, source), and the trial identity's additional references are empty. The rationale and proposal are archive-pinned; no attributable pre-admission decision was found that binds the rationale or proposal hash to the approved plan hash. The registered strategy hash identifies code and the later Reviewer assessed results. Neither establishes pre-run approval. This trace does not retrospectively supply it. See the separate [prospective synthetic approval test](AGENT_WORKBENCH_JOBS.md#prospective-approval-on-a-fresh-synthetic-fixture). [Approval-required workspaces](AGENT_WORKBENCH_JOBS.md#approval-required-synthetic-job-cli) now enforce the signed decision across separate submit and worker processes. [Independent review and portfolio intake](AGENT_WORKBENCH_JOBS.md#independent-review-and-portfolio-intake-for-a-signed-job) verified all three approval hashes for one synthetic trial and refused a decision signed for another run. A [signed retry after admission](AGENT_WORKBENCH_JOBS.md#recover-a-signed-synthetic-job-after-trial-admission) preserved those hashes through review and portfolio intake on the sole original trial. A [signed retry after result publication](AGENT_WORKBENCH_JOBS.md#recover-a-signed-synthetic-job-after-result-publication) also preserved the result hash and publication time through sealing and portfolio intake. [Concurrent first submission](AGENT_WORKBENCH_JOBS.md#concurrent-first-submission-of-a-signed-request) of an identical signed request produced one queue event and one synthetic trial. A [forced missing-file interleaving](AGENT_WORKBENCH_JOBS.md#first-submitter-observes-a-missing-job-store) reproduced and fixed a spurious refusal; the resumed caller returned the job created by its peer. A [list during initialization](AGENT_WORKBENCH_JOBS.md#read-only-list-during-first-job-store-initialization) returned an empty queue before publication; both list and submit continued to refuse foreign empty stores. After [submitter death before publication](AGENT_WORKBENCH_JOBS.md#submitter-exits-before-job-store-publication), list returned no jobs and an identical signed resubmission produced one queue event and one completed trial. A [post-rename crash](AGENT_WORKBENCH_JOBS.md#submitter-exits-after-job-store-publication-and-before-queueing) left a valid empty store; resubmission used the same file and completed one trial.

[Trace receipt with full hashes](../data/item58-failed-auction-trace-3z9glub4/evidence.json). Reproduce from the checkout with `python -B research/verify_failed_auction_trace.py`. This reads development evidence only and does not invoke the scorer. Registry database and WAL hashes matched before and after, with five existing trials.

A [prospective failed-auction fixture](AGENT_WORKBENCH_JOBS.md#prospective-btc-hypothesis-and-frozen-specification-on-a-development-fixture) now verifies this document binding for a new synthetic admission. It does not alter the historical finding. A separate [archived schedule check](AGENT_WORKBENCH_JOBS.md#archived-failed-auction-positions-against-the-signed-fixture-specification) verifies the signed four-hour timing against the original implementation on synthetic bars.

#### Failed-auction readback from the original registry

Item 58's [retained portfolio readback](../data/item58-failed-auction-development-handoff.json) used the other candidate in the same December 4 development seal. The registered configuration was `btc-hourly-failed-auction-v1:44136fa3`, parameters `{}`, with frozen plan SHA-256 `2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e`. The report and deterministic Independent Reviewer receipt matched the original pins above. The candidate had 75 closed cycles in each mandatory scenario. At 5 and 10 bps one-way the review's cited excess over cash was respectively -1,379,039,695 and -1,941,611,906 quote micros, matching the sealed report.

The portfolio reader returned **parked**, no allocation, zero provider calls allowed and no Paper, order, release, risk-change or backtest authority. Supplying the trend-breadth artifact hash for failed-auction was refused (exit 2). Read-only queries before and after matched on the original trial, candidate rows and input pins; the total trial count stayed at five. This is a retrospective intake of a deterministic review, not a new job, human review, or operational allocation.

The [isolated Stage A development job](AGENT_WORKBENCH_JOBS.md#isolated-stage-a-development-job) recomputed the frozen family and reproduced the full sealed evaluation; failed-auction remained parked, with no new admission. The [checkpoint review and portfolio readback](AGENT_WORKBENCH_JOBS.md#independent-review-of-the-completed-job-checkpoint) bound the failed-auction decisions to the evaluation from the completed job, rejected a substituted digest, and preserved the parked verdict without admission or execution authority.

To reproduce the portfolio readback, use the same trial, report and review pins as above:

```powershell
$review[4] = 'btc-hourly-failed-auction-v1'
bun scripts/workbench-portfolio-preview.ts reviewed-development e54403d83c7969e08a9bd40d1542011e65a7c000c0b1a8a3433699046dc8152e @review
```

Expected portfolio response SHA-256: `666e73c07a6edf82c95d382aa1559ecc7c70133669931db95b7c5fcc266edf4c`. Readback receipt SHA-256: `8337c6ffba4c65e3575e011261eebf3d58575ca2cd1617a9e61735068afe76cb`.

The full [Windows regression receipt](../data/algory-roadmap-p3-adviser-20261209T134538833Z-windows.log) after this change passed 1,067 tests with 2 skipped and no failures. It records the worker configuration and unchanged P3 source and test hashes.

For a matching Paper snapshot, append `--development-review @review` to any of the handoff commands above. The v2 record retains the original Paper preview alongside the separately pinned retrospective review. Both Fleet decisions must name the reviewed candidate and artifact; the review's evidence cutoff cannot exceed the requested handoff cutoff. This is a retrospective comparison, not evidence that a review informed either historical decision. The joined save/replay was verified on isolated fixtures; no matching operational Paper history or qualified after-cost result is asserted. Omitting the option preserves v1 bytes.
