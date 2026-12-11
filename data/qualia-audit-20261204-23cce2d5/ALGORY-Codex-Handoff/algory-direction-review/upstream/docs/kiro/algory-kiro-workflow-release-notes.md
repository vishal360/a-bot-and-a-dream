# ALGORY P3–P8 implementation notes (Kiro handoff)

**Status:** planning document, read-only. Nothing here was implemented, activated or billed.
**Source checked:** published `main` at `735b957387d4ca1d0fb3464ec83d8facda0cba6c`, read from Git objects.
**Scope:** Lighter BTC perpetual, market ID `1`, Standard regular IOC (0 bps maker and taker,
fee artifact `research/lighter-btc-standard-fee.json`, SHA-256
`09d0abb373584d89817900efebad83f7e5a22341cb58ae1e3049e9c52566e3b7`).
**Invariant:** ALGORY is the only owner of trial admission, holdouts, artifact identity, risk,
order intent, ledger and release. "Reject, stay flat" is a valid outcome at every gate.

Conventions:

- **published** means present at `735b957` with the file and line anchor given.
- **local** means operator-reported Windows changes since `735b957`, not in the published tree:
  the dashboard job actions, the review follow-up, the Windows process-start identity for jobs
  and leases, and the offline BTC preflight. Anchors to them name the Kiro patch, not a line.
- **PROPOSED** marks schemas, files, commands and tests that do not exist yet.

---

## 1. Synopsis

1. **P3 next.** Replace the three Workbench stubs with typed specialist contracts, still
   fixture-only. Add a citation and Unknown validator, model budget reservations and a hard
   boundary that keeps every role away from scoring, holdouts, risk and orders. Only the
   deterministic Backtest Worker scores, and only through the governed registry runner.
2. **P4 after P1/P2 evidence.** Shadow veto runs on paired windows, net of model cost, counting
   foregone winners. Challengers start only after a qualified champion exists, with sealed
   forward windows and per-window budgets.
3. **P5.** Fixed-version operator approval, one candidate slot, and an atomic
   activate/rollback transaction with a durable intent and recovery. This builds on the
   published offline release verifier.
4. **P6.** Three separate tracks: off-machine backup and restore with an independent watchdog;
   isolated testnet with an official signer, authenticated reconciliation and explicit operator
   scope; and the incident drill matrix.
5. **P7 and P8.** One bounded funded pilot only after every gate and explicit authority, then
   size increases only on repeated prospective evidence.

Section 11 gives a commit-sized sequence of 26 commits, section 12 the dependency map,
section 13 the tests and Windows commands, and sections 14–15 stop conditions and checklists.

---

## 2. Verified anchors at `735b957`

| Area | Anchor | Role in later phases |
|---|---|---|
| Trial registry | `src/research-trials.ts:258` `class ResearchTrials`; `admit` :392; `finish` :464; `registerHoldout` :496; `admitHoldoutTrial` :528; `engineIdentity` :162; `sourceClosure` :141 | The only admission path. Every P3 scoring call and P4 challenger attempt goes through `admit`/`admitHoldoutTrial`. Do not change the schema; v1/v2 layout digests are pinned. |
| Workbench graph | `research/workbench/src/workflow.ts:145` `runWorkbench`; nodes `researcher` :48, `backtest` :55 (calls `ws.registry.admit` :62, `ws.publish` :68, `finish` :70/:74), `reviewer` :79; `addNode` :90 | P3 replaces the stub bodies, keeps node order and idempotence. |
| Stub contracts | `research/workbench/src/agents.ts` `ResearchProposal` :10, `BacktestResult` :15, `Review` :21; `researcherStub` :28, `backtestStub` :65, `reviewerStub` :71 | P3 versions these as v2 typed artifacts. The `synthetic: true` and `approval: false` literals stay. |
| Checkpointer | `research/workbench/src/checkpointer.ts:51` `bunSqliteCompat`; `openSqliteSaver` :78; `requirePinned` :35; `disableTracing` :14 | Reused unchanged; `durability: 'sync'`. |
| Jobs | `research/workbench/src/jobs.ts:50` `parseJobCommand`; `runEvidence` :91; `finalizeCancellation` :150; `reconcileJobs` :181; `cancelJob` :221; `retryJob` :257; `workJobs` :310; `executeJobCommand` :327 | P3 roles run inside jobs; budget pauses map onto existing states. |
| Run report | `research/workbench/src/report.ts:8` `reportFor` | Extended read-only with role artifacts. |
| Dashboard view | `src/agent-workbench-view.ts` `workbenchView`; `src/server.ts` route `/api/agents/workbench` | Read path for P3 artifacts. Local: `src/agent-workbench-actions.ts`. |
| Model accounting | `src/agent-usage.ts:54` `AgentUsageLedger`; `reserve` :92; `finish` :108; `AgentSpendBlocked` :8; used at `src/agent-runtime.ts:453` `reserveRequest`, :485, :513 | P3 roles reserve before every outbound attempt with the same ledger. |
| Shadow agents | `src/agent-runtime.ts:69` `AgentRuntime`; `tick` :222; `executorWired` :215; contracts `src/agent-contract.ts:30`/:46/:63/:68; quorum `src/agent-ensemble.ts:15`; promotion stats `src/agent-promotion.ts:223`/:244 | P4 shadow veto reads these. The executor stays unwired. |
| Evidence brief | `src/fleet-evidence-brief.ts:13` `btcFleetEvidenceBrief`; fact shape :7 `{ evidenceId, field, value }`, IDs `fleet-decision:<id>:<field>` :23 | Pattern for citations and the deterministic baseline to beat in P3. |
| Fleet gate | `src/fleet.ts:260` `promotion.allows` on open; :424, :455 config changes; :547 status | P5 activation sets what `allows` sees. |
| Promotion gate | `src/promotion.ts:111` `PromotionGate`; `loadPromotionGate` :185; `manifestErrors` :73 | Current permissive `unverified` mode without `research/promotions.json`. P5 replaces activation source, not this check. |
| Release verifier | `src/paper-release-manifest.ts:334` `verifyPaperReleaseManifest`; status values :72; `strictJsonParse` :256; CLI `scripts/paper-release-manifest.ts` | P5 activation requires its non-blocked verdict plus approval. |
| Paper | `src/paper.ts:40` `class Paper`; `private async submit` :475 (only ledger writer); callers `order` :464, bot :467, agent :473 | Every P2/P5 order path ends here. |
| Risk | `src/execution-risk.ts:17` `ExecutionRisk`; `reserve` :51 | P6 account-wide limits extend this, not a parallel engine. |
| Evaluator | `src/btc-execution-evaluator.ts:305` `evaluateBtcExecution`; draft rule `src/btc-hourly-breakout.ts` | Backtest Worker calls the governed runner around this, never directly from a role. |
| Testnet | `src/execution-coordinator.ts:57` `ExecutionCoordinator` (`submit` :168, `VenueSigningAdapter` :35); `src/lighter-testnet-adapter.ts:52` (origin :3, chain 300 :4); `src/testnet-execution-bridge.ts:14` | P6 testnet isolation; not wired to the server. |
| Backup and health | `src/backup.ts:24` `DbBackup`; `src/backup-verification.ts` `sqliteIntegrity` :19, `IndependentCopyVerifier` :12; `src/health.ts:36` `HealthMonitor`, `tick` :146 | P6 off-machine restore and watchdog. |
| Observer pins | `acceptanceSourceFiles` (18 paths, `scripts/lighter-acceptance-evidence.ts`) | Never edit in place while an observation runs; use an isolated checkout. |

---

## 3. P3 — specialist contracts, review and supervised mechanisms

### 3.1 Immediate slice (fixture-only, no model calls)

Goal: the graph carries typed, versioned role artifacts with provenance and citation checks,
while every role stays deterministic. Model-backed roles come later behind the same contracts.

Roles and authority:

| Role | Produces | May read | Never |
|---|---|---|---|
| BTC Researcher | `hypothesis-brief` | Scoped evidence tools (section 3.4) | Holdouts, results of unregistered trials, credentials, risk, orders |
| Strategy Designer | `strategy-spec` | Hypothesis brief | Scores, data beyond the brief |
| Backtest Worker (deterministic) | `backtest-result` | Frozen spec plus registry-admitted inputs | Anything not admitted; not an LLM |
| Independent Reviewer | `review` | All artifacts, registry group, stored evidence | Changing any artifact; approving |
| Portfolio and Execution Adviser | `portfolio-note` | Reviewed result, read-only paper state | Orders, risk settings, release |

Order of delivery: Researcher and Reviewer first (with the existing deterministic Backtest
Worker), then Designer and Adviser once their contracts are used by a real evaluation.

### 3.2 PROPOSED artifact envelope (v2)

All roles share one envelope. It is stored through the existing immutable `ws.publish`
(`workspace.ts`), so digest checks, one-write and conflict refusal are inherited.

```json
{
  "kind": "hypothesis-brief",
  "version": 2,
  "synthetic": true,
  "approval": false,
  "role": { "id": "btc-researcher", "implementation": "deterministic-fixture-v1", "modelReservationId": null },
  "provenance": {
    "runId": "<uuid>", "trialId": "<uuid>|null", "parentArtifacts": [{ "kind": "...", "sha256": "<hex>" }],
    "engineHash": "<hex>", "evidenceCutoffUtc": "2026-11-28T00:00:00Z", "createdBy": "workbench"
  },
  "claims": [
    { "id": "c1", "text": "Funding was positive in 18 of 24 hours.", "type": "numeric",
      "value": 18, "unit": "hours", "citations": ["funding:btc-1:2026-11-28T00:00Z/24h:positiveCount"] },
    { "id": "c2", "text": "Depth at 0.05 BTC during Asia hours.", "type": "numeric", "value": null, "unknown": { "reason": "no qualified depth window" } }
  ],
  "body": { "...role-specific typed fields..." }
}
```

Rules:

- `synthetic: true` until a run uses qualified evidence. A real run uses `synthetic: false` only
  after P1 gates. `approval` is always the literal `false`; approval exists only in P5 records.
- `trialId` is `null` for pre-scoring roles. Only the Backtest Worker artifact carries a trial.
- `modelReservationId` links to `AgentUsageLedger` (null for deterministic roles).

### 3.3 Citation and Unknown validator (PROPOSED `research/workbench/src/claims.ts`)

A pure function run before every publish and again by the Reviewer:

1. Every `claims[]` entry of `type` `numeric` or `causal` has either `citations` (one or more)
   or `unknown.reason`, never both, never neither.
2. Each citation ID resolves through the scoped evidence registry for this run. The resolved
   value must equal `value` exactly (after the declared unit). This is the TRA exact-value check.
3. Every cited evidence timestamp is at or before `evidenceCutoffUtc`. Anything later is a
   leakage refusal.
4. Citation IDs must be in the role's allowlist (section 3.4). A holdout, prospective window,
   ledger or account ID is refused outright.
5. Free text with digits not backed by a claim is refused (simple numeric-token scan of `text`
   fields outside `claims`).

Output: `{ ok, failures: [{ claimId, rule, detail }] }`. A failing artifact is not published; the
job ends `failed` with the rule list, and a retry re-runs the role.

### 3.4 Scoped evidence tools (PROPOSED)

- One read-only function per evidence family, each returning `{ evidenceId, field, value,
  observedAt, sourceSha256 }`, modelled on `btcFleetEvidenceBrief` (`src/fleet-evidence-brief.ts:7`).
- Families for BTC: sealed candle bundle (digest `f85e1944…`), public funding history, qualified
  capture windows (from the archive audit), fee artifact, Fleet decisions.
- Each tool takes a `cutoff` and refuses anything later. Holdout windows registered in the run's
  registry are subtracted from every range before the tool reads.
- Public Lighter Agent Kit read schemas may supply fixture shapes (MIT); authenticated account
  reads stay outside every role.

### 3.5 Blocked-scoring trust boundary

- Roles receive no handle to `ResearchTrials`, `Paper`, `ExecutionRisk`, `FleetManager`, the
  evaluator or any filesystem path. The graph passes them typed artifacts and evidence-tool
  results only.
- Only the `backtest` node calls `ws.registry.admit` (today `workflow.ts:62`) and, for a real
  holdout, `admitHoldoutTrial` (`research-trials.ts:528`) before scoring. No role node may.
- A static test (PROPOSED `research/workbench/test/boundary.test.ts`) greps role modules for
  forbidden imports: `research-trials`, `paper`, `execution-*`, `fleet`, `promotion`,
  `registerHoldout`, `admitHoldoutTrial`, `fetch(`, `Bun.spawn`.
- A runtime guard: the role runner executes with an evidence-tool object only; calling anything
  else throws `WorkbenchBoundaryViolation` and the job fails closed.

### 3.6 Model budgets and supervised mechanisms

When a role becomes model-backed:

- Reserve before every outbound attempt with `AgentUsageLedger.reserve` (`agent-usage.ts:92`),
  exactly as `AgentRuntime.reserveRequest` does (`agent-runtime.ts:453`), including retries and
  fallbacks; finalize with `finish` (:108). A thrown `AgentSpendBlocked` maps to job state
  `failed` with `error.kind = "budget-blocked"`; retry only after the operator raises or resets
  the ceiling.
- PROPOSED per-role caps in the spend policy: max attempts per job, max tokens per attempt, max
  wall time per node.
- Supervision: the operator sees each reservation, the role, model, tokens and outcome in the
  run report. No role can start a job, retry itself or change its own budget.
- Prompt inputs are the envelope plus evidence-tool results only; no secrets, keys or paths.
- Record prompt template digest and model ID in `role` for reproducibility.

### 3.7 Review contract (Independent Reviewer)

Checks, each recorded as `{ check, passed, evidence }`:

1. Every artifact passes digest and envelope validation; parent chain is complete.
2. Claims validator passes on every artifact.
3. Data quality: candle and capture inputs carry their audit verdict and digest.
4. Leakage: no evidence after cutoff; registry inputs exclude holdout windows.
5. Costs: the result uses the Standard fee artifact digest above and the evaluator version.
6. Overfitting: attempt count for this hypothesis family from the registry; multiplicity noted.
7. Strongest failure case: one explicit adverse scenario (wider spread, longer delay) and its
   result, from the evaluator's adverse lane.
8. Registry group is `completed`, list-verified, and sealed with the result digest (existing).

Verdicts: `fixture-consistent` / `fixture-inconsistent` for synthetic runs; for real runs
`evidence-consistent` / `evidence-insufficient` / `evidence-contradicted`. Never `approved`.

### 3.8 P3 gate

Every visible material numeric or causal claim has a valid evidence ID and value, or an explicit
Unknown. A model analyst is compared against the deterministic Fleet brief on the same
questions, with its spend attributed. Coverage of answerable questions is a secondary metric.

---

## 4. P4 — shadow veto, then challenger

### 4.1 4a: shadow veto (after a qualified rule exists in forward paper)

- Paired arms on the same windows: rule plus deterministic filter versus rule plus model veto.
  Both arms run in shadow; neither reaches `Paper.submit`.
- PROPOSED record per decision point:

```json
{ "kind": "veto-decision", "version": 1, "windowId": "<uuid>", "ruleSignalId": "fleet-decision:123",
  "deterministic": "allow|block", "model": "allow|block|unavailable", "modelReservationId": "<id>",
  "counterfactual": { "entryPriceMicros": "...", "exitPolicy": "rule", "netPnlMicros": null } }
```

- The counterfactual is priced after the window closes through the same `matchIOC`/evaluator
  rules, including foregone winners and avoided losers.
- Net result = model-arm PnL − deterministic-arm PnL − attributed model cost (from the usage
  ledger, converted at a declared rate).
- "Unmeasurable" (too few comparable windows) is a valid outcome and leaves the deterministic
  filter in place.

### 4.2 4b: challenger governance (only after a qualified champion)

- Every proposal and every attempted configuration is admitted to the registry before scoring.
- Evaluation windows start after the proposal freezes; results stay sealed until the window
  closes. An opened holdout is never reused (registry v2 already refuses overlap and reuse).
- Per-window challenger budget (attempts and model spend), declared in the protocol.
- The loop cannot deploy code, change risk, or touch the candidate slot. A passing challenger
  produces a P5 release candidate for operator approval, nothing more.
- Exploration tools (Optuna, TimesFM 2.5, Qlib/RD-Agent) only here, under the same admission.

---

## 5. P5 — fixed-version approval, one slot, activation and rollback

### 5.1 PROPOSED release record

```json
{
  "kind": "release-decision", "version": 1, "releaseId": "<uuid>",
  "manifestSha256": "<hex>", "verifierStatus": "prequalified-pending-external-prerequisites",
  "candidate": { "strategyId": "btc-hourly-breakout", "configId": "...", "artifactSha256": "<hex>", "engineHash": "<hex>" },
  "scope": { "venue": "lighter-mainnet-paper", "marketId": 1, "maxOrderNotionalMicros": "...", "maxGrossNotionalMicros": "...", "expiresAt": "..." },
  "previousReleaseId": "<uuid>|null",
  "approvedBy": "operator", "approvedAt": "...", "evidenceSha256s": ["..."]
}
```

### 5.2 Activation transaction (PROPOSED `src/release-slot.ts`)

One SQLite table group in `data/terminal.sqlite`, append-only by trigger (same pattern as the
registry): `release_decisions`, `slot_events`.

1. **Intent:** append `slot_events { kind: 'activate-intent', releaseId, from: currentId }`
   under `BEGIN IMMEDIATE`, only if no other intent is open.
2. **Verify:** re-run `verifyPaperReleaseManifest` (`src/paper-release-manifest.ts:334`) on the
   exact bytes; require approval record and unexpired scope.
3. **Quiesce:** pause the bot through existing Fleet controls; wait for no pending IOC
   reservation (`ExecutionRisk`).
4. **Switch:** write the new promotion source that `PromotionGate.allows` reads, then append
   `activated`. Only one release can be `active`.
5. **Resume** is a separate operator action.

Rollback is the same transaction with `rollback-intent` to `previousReleaseId`.

Recovery on start: an open intent without `activated` or `aborted` is reported, never
auto-completed. The operator chooses finish or abort; both re-verify. A crash between switch and
`activated` is detected by comparing the gate's loaded source digest with the slot state.

Tests (PROPOSED): crash after intent, after quiesce, after switch; two concurrent activations;
rollback with an open position (must keep protections and refuse new exposure until resumed);
expired scope; tampered manifest bytes.

---

## 6. P6 — operations, testnet and incidents (three separate tracks)

### 6.1 Backup, restore and watchdog

- Keep `DbBackup` (`src/backup.ts:24`) and `sqliteIntegrity` (`backup-verification.ts:19`).
- Implement an `IndependentCopyVerifier` (`backup-verification.ts:12`) for the chosen off-machine
  target (rclone readback already exists). Restic only if encrypted versioned storage is needed.
- Restore drill on a clean host: integrity check, ledger totals, registry layout digest, evidence
  hashes. Record a `restore-drill` artifact.
- Watchdog outside the terminal host: Healthchecks dead-man ping from `HealthMonitor.tick`
  (`health.ts:146`), or an Uptime Kuma poll of `/api/health`. Drill: stop the terminal and
  confirm the independent alert.

### 6.2 Isolated testnet

- Official signer (`elliottech/lighter-go`) behind `VenueSigningAdapter`
  (`execution-coordinator.ts:35`); first an offline test vector for chain 300, no account access.
- Separate process, data directory and credentials; never mounted in the mainnet paper server.
- Authoritative reconciliation: venue order, fill and position reads authenticated with the
  scoped testnet key are the source of truth; local intent is reconciled to them, and any
  unknown order blocks new exposure.
- Explicit operator scope record: account, key ID, chain, max notional, expiry. The coordinator
  refuses without a matching unexpired scope.

### 6.3 Incident matrix (drills before P7)

| Incident | Detection | Required behaviour | Evidence |
|---|---|---|---|
| Restart during submit | Durable order in `submitting` | Query venue by client ID before any resend | Drill log, reconciled order |
| Unknown order at venue | Reconcile mismatch | Halt new exposure; operator resolves | Halt record |
| Duplicate submit | Same client ID twice | Venue dedup or local refusal | Order list |
| Partial fill then cancel race | Fill after cancel ack | Ledger follows venue fills | Fill reconciliation |
| Disconnect / stale data | Feed guard | No new entries; protections stay | Feed-guard journal |
| Rate limit | 429 | Back off, no retries beyond budget | Attempt log |
| Rejected protection | Venue reject | Flatten or halt; alert | Alert outbox |
| Power loss | Process gone | Watchdog alert; restart reconciles before reopening | Watchdog alert, restart log |
| Failed flatten | Position nonzero after flatten | Retry bounded, then page operator | Alert, position snapshot |
| Clock drift | Clock preflight | Refuse to trade | Preflight record |

---

## 7. P7 — bounded funded pilot

Only after: passing forward paper (P2), P5 release, every P6 drill, and an explicit operator
mandate with purpose, size, maximum loss, duration and stop conditions. One BTC strategy, one
version, smallest viable size. Daily reconciliation of orders, fills, fees, funding and account
state against paper; measure the gap. Any stop condition halts and requires a new decision.

## 8. P8 — scaling

Each size increase needs repeated prospective evidence at the current size, measured slippage
and capacity, no open incidents, and a new release decision. Degradation, halt and rollback stay
exercised. Any venue or asset beyond Lighter BTC is a new qualification.

---

## 9. Upstream reuse

| Reuse now (behind ALGORY interfaces) | Why |
|---|---|
| LangGraph.js 1.7.5 + checkpoint-sqlite 1.1.1 (via `bunSqliteCompat`) | Already verified with sync durability |
| `arch` stationary bootstrap, QuantStats 0.0.86 | Already reconciled on one UTC grid |
| Vibe task/artifact patterns, Tauric reviewer, TRA scopes and exact-value citations | Contracts in section 3 |
| Lightweight Charts | Read-only markers after a UI smoke test, with attribution |
| Official Lighter signer; Lighter Agent Kit read schemas; Hummingbot fixtures | P6 testnet and fixtures |
| Healthchecks or Uptime Kuma | Independent watchdog |

| Leave until justified | Trigger |
|---|---|
| NautilusTrader as execution | Documented operational deficit; never as ledger writer. Pinned rc only for the optional mechanics comparison |
| Optuna, TimesFM, Qlib, RD-Agent | Qualified champion plus budgeted challenger windows |
| OpenBB providers | A specific context series with checked terms |
| skfolio | Multiple independently qualified strategies |
| CCXT, MLflow, DuckDB | Measured gap the registry/archive cannot cover |
| Vibe full runtime, Fincept/Jesse/NoFx code | Reference only; license review first |

---

## 10. Evidence artifact examples (PROPOSED names)

| Artifact | Contents | Produced by |
|---|---|---|
| `hypothesis-brief` v2 | Envelope, claims with citations/Unknowns | Researcher |
| `strategy-spec` v1 | Rules, sizing, invalidation, test plan, cadence | Designer |
| `backtest-result` v2 | Trial ID, evaluator version, input digests, base/adverse metrics | Backtest Worker |
| `review` v2 | Checks 1–8, verdict, evidence refs | Reviewer |
| `veto-decision` | Section 4.1 | P4 shadow |
| `release-decision`, `slot_events` | Section 5 | P5 |
| `restore-drill` | Host, snapshot digest, integrity, ledger totals | P6 |
| `incident-drill` | Row of section 6.3, outcome, operator remedy | P6 |
| `pilot-daily` | Venue vs paper reconciliation, fees, funding, gap | P7 |

---

## 11. Commit-sized sequence

Each commit is independently testable and leaves the tree green. "Fixture" means no network, no
model and no real data.

| # | Phase | Commit | Main files | Depends on |
|---|---|---|---|---|
| 1 | P3 | Artifact envelope v2 types and validator, no callers | PROPOSED `research/workbench/src/envelope.ts` + tests | — |
| 2 | P3 | Claims validator (rules 1–5) | PROPOSED `claims.ts` + tests | 1 |
| 3 | P3 | Fixture evidence tools with cutoff and holdout subtraction | PROPOSED `evidence-tools.ts` + tests | 2 |
| 4 | P3 | Boundary test and runtime guard | PROPOSED `boundary.test.ts`, role runner | 3 |
| 5 | P3 | Researcher fixture role emits `hypothesis-brief` v2; workflow node swapped | `workflow.ts:48`, `agents.ts` | 1–4 |
| 6 | P3 | Reviewer v2 checks 1–8 on fixture chain | `workflow.ts:79`, `agents.ts:71` | 5 |
| 7 | P3 | Report and dashboard show claims, citations, Unknowns | `report.ts:8`, `agent-workbench-view.ts`, panel | 6 |
| 8 | P3 | Role budget reservations wired to `AgentUsageLedger` (deterministic roles reserve 0, path tested) | `agent-usage.ts:92` callers | 5 |
| 9 | P3 | Designer fixture role and `strategy-spec` | new node between researcher and backtest | 6 |
| 10 | P3 | Adviser fixture role and `portfolio-note` | new node after reviewer | 6 |
| 11 | P3 | Governed backtest runner: Worker calls evaluator only through registry admission | `workflow.ts:55`, `btc-execution-evaluator.ts:305` | P1 runner |
| 12 | P3 | First model-backed Researcher behind flag, fixture prompts, recorded spend | role runner | 8, operator budget |
| 13 | P3 | Analyst vs deterministic Fleet brief comparison harness | PROPOSED script | 12 |
| 14 | P4 | Veto decision record and counterfactual pricer (fixture) | PROPOSED `src/shadow-veto.ts` | P2 forward paper |
| 15 | P4 | Paired-window report net of model cost | same | 14 |
| 16 | P4 | Challenger admission and per-window budget | registry callers | qualified champion |
| 17 | P5 | Release decision records, append-only | PROPOSED `src/release-slot.ts` | — |
| 18 | P5 | Activate transaction with intent/verify/quiesce/switch | same, `fleet.ts`, `promotion.ts` | 17 |
| 19 | P5 | Rollback and start-up recovery | same | 18 |
| 20 | P6 | `IndependentCopyVerifier` implementation and restore drill script | `backup-verification.ts:12` | — |
| 21 | P6 | External watchdog ping and drill | `health.ts:146` | — |
| 22 | P6 | Offline signer vector test | `lighter-testnet-adapter.ts` | — |
| 23 | P6 | Testnet scope record and coordinator refusal without it | `execution-coordinator.ts:57` | 22 |
| 24 | P6 | Authenticated reconciliation and incident drills (section 6.3) | coordinator, bridge | 23, testnet authority |
| 25 | P7 | Pilot mandate record and daily reconciliation | PROPOSED | all gates, operator |
| 26 | P8 | Size-step decision records | PROPOSED | 25 evidence |

---

## 12. Dependency map

```
P0 feed acceptance ─┐
P0c data verdict ───┼─> P1 frozen protocol + holdout run ─> P2 forward paper ─┐
Fee artifact ───────┘                                                          │
                                                                               ├─> P4a shadow veto
P3 commits 1–10 (fixture, now) ──> P3 11 (needs P1 runner) ──> P3 12–13        │
                                                                               └─> P4b challengers (needs champion)
P5 17–19 (offline, now) ──> activation needs P2 result + release verifier verdict
P6 20–23 (offline, now) ──> P6 24 needs viable research + testnet authority
P7 needs P2 + P5 + all P6 drills + operator mandate ──> P8
```

---

## 13. Tests and Windows commands

Existing (from `docs/CONTINUE_ALGORY.md`), run before and after each commit:

```powershell
bun install --frozen-lockfile
npm ci --prefix research/workbench --ignore-scripts --no-audit --no-fund
bun run typecheck
bun node_modules/typescript/bin/tsc --project research/workbench/tsconfig.json --noEmit
bun test --timeout 20000 ./tests
bun test ./research/workbench/test
bun run build
bun node_modules/@playwright/test/cli.js test
bun run scripts/paper-release-manifest.ts fixture --format text   # exits 1, blocked by design
```

PROPOSED new tests per commit:

| Commit | Test | Must show |
|---|---|---|
| 1–2 | `envelope.test.ts`, `claims.test.ts` | Missing citation refused; value mismatch refused; cutoff leakage refused; holdout ID refused; Unknown accepted |
| 3 | `evidence-tools.test.ts` | Later-than-cutoff and holdout-window reads refused |
| 4 | `boundary.test.ts` | No role imports registry, paper, risk, fleet, promotion, network or spawn |
| 5–7 | Extend `workbench.test.ts` and crash tests | Same 5 crash points still recover; one trial, one artifact per kind |
| 8 | `role-budget.test.ts` | Reservation before attempt; `AgentSpendBlocked` maps to `failed` with no artifact |
| 11 | `governed-runner.test.ts` | Scoring without admission throws; holdout admitted once |
| 17–19 | `release-slot.test.ts` | Crash at each step recovers or reports; two activations, one wins |
| 20–21 | `restore-drill.test.ts` | Integrity and hash checks on a restored copy in a temp folder |
| 22–23 | `testnet-scope.test.ts` | Signer vector matches; coordinator refuses without scope |

All tests use temporary folders, never `data/`, the operator registry or the observer files.

---

## 14. Stop conditions

Stop and report instead of continuing when:

- any change would touch one of the 18 `acceptanceSourceFiles` while an observation runs;
- a test needs the operator registry, terminal database, credentials or network;
- a role would need registry, holdout, paper, risk or order access to pass;
- claims cannot be validated (stop the role, do not lower the rule);
- a model call would exceed the reserved budget or has no reservation;
- a scored run is requested before the P1 gates (preregistration, cost binding, data verdict,
  feed acceptance) have evidence;
- activation is requested without a non-blocked verifier verdict and an operator approval record;
- a testnet action lacks an unexpired operator scope;
- reconciliation shows an unknown order or position;
- any drill fails: fix the cause and repeat the drill, never relax its criterion.

---

## 15. Operator runbook and checklists

**Before any Kiro session:** verify `git rev-parse HEAD`, `git status`, and observer liveness
(`docs/CONTINUE_ALGORY.md`). Use an isolated checkout if observer-pinned files might change.

**P3 fixture checklist**

- [ ] Commits 1–10 merged with all tests green on Windows.
- [ ] Dashboard shows claims, citations and Unknowns per artifact.
- [ ] Boundary test lists zero forbidden imports.
- [ ] No model ceiling raised; deterministic roles reserved 0.

**P3 model-backed checklist**

- [ ] Operator sets daily ceiling and per-role caps.
- [ ] Prompt template digests recorded.
- [ ] Comparison against Fleet brief run and spend attributed.

**P4 checklist**

- [ ] Forward paper history exists for the rule.
- [ ] Paired windows declared before they start.
- [ ] Veto result reported net of model cost, including foregone winners, or "unmeasurable".

**P5 activation checklist**

- [ ] `scripts/paper-release-manifest.ts verify` returns non-blocked on the exact bytes.
- [ ] Release decision recorded with scope and expiry.
- [ ] Bot paused; no pending IOC reservation.
- [ ] Activate; confirm gate source digest matches slot state; resume separately.
- [ ] Rollback rehearsed on fixture before first real activation.

**P6 checklist**

- [ ] Off-machine copy verified; restore drill on a clean host recorded.
- [ ] Watchdog alert received with the terminal stopped.
- [ ] Signer vector verified offline.
- [ ] Testnet scope record created and expiring.
- [ ] Every row of the incident matrix drilled with evidence.

**P7 checklist**

- [ ] Written mandate: purpose, size, maximum loss, duration, stop conditions.
- [ ] Daily reconciliation report reviewed; gap to paper measured.
- [ ] Any stop condition halts trading and requires a new decision.

---

## 16. Open decisions for the operator

1. Daily model spend ceiling and per-role caps before the first model-backed role.
2. Off-machine backup target and whether encryption (Restic) is required.
3. Watchdog choice (Healthchecks vs Uptime Kuma) and alert channel.
4. Testnet account and key provisioning, and who holds the scope record.
5. Pilot mandate values when P7 is reached.
