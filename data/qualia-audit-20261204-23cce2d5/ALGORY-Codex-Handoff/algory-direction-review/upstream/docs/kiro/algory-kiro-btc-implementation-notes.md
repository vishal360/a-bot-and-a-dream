# ALGORY BTC P0/P1/P2 implementation playbook (Kiro handoff notes)

Notes only. No source was changed, no real data, account, registry, order or credit action was taken.
Author context: Kiro reviews in this session of published `vishal360/a-bot-and-a-dream` main.

## 0. Ground truth and labels

| Label | Meaning |
| --- | --- |
| **[PUB]** | Read in a clean clone of published main `735b957387d4ca1d0fb3464ec83d8facda0cba6c` (= `origin/main` when these notes were written). File:line refers to that commit. |
| **[LOCAL]** | Reported by the operator for the unpublished Windows checkout. Not seen by Kiro. Must be re-verified after it is published. |
| **[PROP]** | Proposal in these notes. Not implemented anywhere. |
| **[KIRO-PATCH]** | Session patch files under `/projects/sandbox/` (not published). |

Baseline facts:

- [PUB] `docs/BTC_ROADMAP.md:7` says 33 of 81 P0–P8 items checked. [LOCAL] says 35/83. Neither is a qualification.
- [PUB] Market scope: Lighter mainnet BTC perpetual, market 1 (`src/btc-execution-evaluator.ts:22`, `src/research-holdouts.ts:15-16`).
- [PUB] Fee: Standard regular IOC is 0/0 bps maker/taker with a 300 ms published taker delay (`src/lighter-fee-schedule.ts:13`). The artifact `research/lighter-btc-standard-fee.json` is bound field by field by `verifyLighterBtcFeeBinding` (`src/lighter-fee-schedule.ts:38-48`). Schedule `checkedOn: 2026-11-29`. Kiro could not re-fetch docs.lighter.xyz (HTTP 403).
- 300 ms is a **floor for the tested lane, not a measured latency**. Measured end-to-end latency remains an input (`docs/BTC_ROADMAP.md:174`, pending).
- [PUB] No BTC strategy has been scored. No holdout is registered (`docs/BTC_ROADMAP.md:103,200`). The 24 h sustained run `aac7d65b-…` was in progress. No qualifying verdict exists.
- [PUB] Time and data gates found in published source: the Research Lab worker has a 120 s wall budget (`src/research-jobs.ts:159`), and the smoke statistics worker has a 30 s timeout (`scripts/btc-evaluator-smoke.ts:51`). **No CPU-time gate was found in published source.** If the local checkout has one, publish it and cite it here.
- [PUB] Burn semantics: a holdout stays consumed whatever the trial's terminal status is (`src/research-trials.ts:524-556`, `docs/RESEARCH_TRIALS.md:292-297`).

Session artifacts (not published):

| File | SHA-256 | Status |
| --- | --- | --- |
| `algory-btc-paper-parity.patch` | `1f395350…36b511` | Content later published in 735b957 (`src/paper-parity*.ts`). |
| `algory-paper-release-manifest.patch` | `f06db3ca…a0da08` | Published in 735b957 with changes (`PAPER_RELEASE_FEE`, `expectedChainHead`). |
| `algory-holdout-funding-finality.patch` | `887ec2c3…267101` | Superseded by [LOCAL] aligned funding. Do not apply on top of local. |
| `algory-btc-preflight-binding.patch` | `f0441c3c…f249f9` | Superseded by [LOCAL] structural preflight. Its challenge findings are in §6 and §17. |

---

## 1. Current files and entrypoints [PUB]

| Concern | File / entry | Notes |
| --- | --- | --- |
| BTC rule | `src/btc-hourly-breakout.ts` (`BTC_HOURLY_BREAKOUT` id `btc-hourly-breakout-draft`, version `draft-2`, entry 24 h, exit 12 h; `aggregateCompleteHours`, `evaluateHourlyBreakout`) | Unregistered. Not a `Strategy`. No params. |
| Evaluator | `src/btc-execution-evaluator.ts` (`evaluateBtcExecution`, version `btc-execution-evaluator/v3`) | Pure. Two lanes: strategy and funded long. Flat grid baseline. |
| Fee-aware matching | `src/paper-fee-matching.ts`, `src/fee-rate.ts`, `src/paper-math.ts` (`matchIOC`, `units`) | Exact atoms. Fee rounds up per order. |
| Fee schedule | `src/lighter-fee-schedule.ts`, `research/lighter-btc-standard-fee.json` | |
| Funding admission | `src/replay-funding.ts` (`validateFundingHistory`, `replayFundingDigest`) | |
| Statistics bridge | `src/btc-statistics-input.ts` → `research/btc_trial_statistics.py` (`arch` bootstrap; optional quantstats) | |
| Candles (screening lane) | `src/lighter-candles.ts`, `scripts/fetch-lighter-btc-candles.ts` | Bundle manifest; `collectedAtUtc` excluded from `bundleSha256` (`:209`). |
| Archive / depth | `src/archive-audit.ts` (`auditArchive`, `extractBtcArchiveDepth`), `scripts/audit-archive.ts`, `scripts/extract-btc-depth.ts` | Depth report schema `algory-btc-archive-depth-v1`, `coverageQualified: false` (`:256-258`). |
| Registry | `src/research-trials.ts` (`ResearchTrials`, `engineIdentity`, `startCliTrial`), `scripts/research-trials.ts` (summary/export/list/show/reconcile/migrate) | v1/v2 exact layouts. |
| Holdout protocol | `src/research-holdouts.ts` (`validateHoldoutProtocol`, `checkHoldoutProvenance`) | `algory-holdout-protocol-v1`. |
| Holdout CLI | `scripts/research-holdouts.ts` (validate, freeze, list, show; `materialChecks`) | No admit/score command, by design (`:2-4`). |
| Smoke | `scripts/btc-evaluator-smoke.ts` | Built-in synthetic fixture only. |
| Paper | `src/paper.ts` (`Paper.order/botOrder/agentOrder → submit`), `src/paper-orders.ts`, `src/paper-ledger.ts`, `src/paper-funding.ts` | Live REST/WS observation. |
| Paper parity | `src/paper-parity.ts`, `src/paper-parity-paper.ts`, `src/paper-parity-fixture.ts`, `scripts/paper-parity.ts` | Fixture only. |
| Release verifier | `src/paper-release-manifest.ts`, `src/paper-release-manifest-fixture.ts`, `scripts/paper-release-manifest.ts` | Never approves. |
| Acceptance | `src/lighter-acceptance.ts`, `scripts/accept-lighter.ts`, `scripts/inspect-lighter-acceptance.ts`, `scripts/lighter-foundation-gate.ts` | Owned elsewhere. Do not edit from this track. |
| Server | `src/server.ts:54-56` opens the registry and reconciles dead owners at startup. | |

No file in published source admits a holdout and scores it. `admitHoldoutTrial` (`src/research-trials.ts:528`) has no caller.

---

## 2. Evidence schema and digest trust chain

A hash proves unchanged bytes, not truth (`src/research-trials.ts:20`). Authenticity of observer captures and funding exports is outside this chain and must be listed as an external prerequisite.

Chain, from leaves to seal. [PUB] is what exists; [PROP] is what is missing.

```
captures (archive files)  --fileSha256/embeddedSha256-->  archive audit report (reportSha256)          [PUB archive-audit]
archive audit report      --archiveAuditSha256-->         depth report algory-btc-archive-depth-v1 (sha256)  [PUB]
depth report              --observations-->               evaluator inputs.observationsSha256          [PUB evaluator digest]
candle bundle pages       --page sha256s-->               bundle manifest bundleSha256 + klines digest  [PUB]
5m klines (exact bytes)   --aggregateCompleteHours-->     hours  --> evaluator inputs.hoursSha256      [PUB]
funding export            --replayFundingDigest-->        sourceDigest --> evaluator inputs.funding     [PUB]
fee artifact bytes        --sha256-->                     protocol gates.fee-tier evidence              [PUB]
market metadata artifact  --sha256-->                     (nothing)                                     [PROP T3]
evaluator binding doc     --sha256-->                     (nothing frozen)                              [PROP T5]
protocol (canonical)      --protocolSha256-->             holdout_registrations                         [PUB]
engine closure + runtime  --engine.hash-->                protocol.engine.hash, admission compare       [PUB]
admission                 --inputs: capture:*, funding-history--> trial_inputs                          [PUB]
                           (no candles, no depth report, no observations digest)                        [gap, PROP T9]
evaluator report          --resultSha256-->               trial terminal resultSha256                   [PROP T10]
statistics result         --inputSha256 (worker echoes input digest)--> terminal metrics               [PUB smoke pattern; PROP T10]
```

Required evidence fields (proposed `algory-btc-trial-inputs-v1` manifest, [PROP T2]). Every field is exact; anything absent blocks.

| Field | Source of truth |
| --- | --- |
| `depthReport.sha256`, `bytes`, `archiveAuditSha256`, `request{fromMs,toMs,priceDecimals,sizeDecimals,levels,maxObservations}`, `fragments[]{captureId,segmentId,fileSha256,embeddedSha256}`, `coverageQualified` | `extractBtcArchiveDepth` output, recomputed with `archive-audit` `canonicalJson` |
| `candles.bundleSha256`, `klinesSha256`, `pages`, `collectedAtUtc` (declared, unhashed) | candle bundle `manifest.json` |
| `funding.sourceDigest`, `from`, `to`, `observedAt`, `rows` | `FundingHistoryInput` |
| `market.sha256` + `{market_id:1, symbol:'BTC', supported_size_decimals, supported_price_decimals, min_base_amount, min_quote_amount}` | recorded `orderBookDetails` row from the same observer run (proposed artifact) |
| `fee.sha256` | fee artifact |
| `binding.sha256` | evaluator binding doc |

Trust rule: the runner recomputes every digest from bytes. Values supplied by a caller (for example `checkHoldoutProvenance` summaries, `src/research-holdouts.ts:173-175`) are accepted only when derived inside the same process from the same bytes.

---

## 3. Strict input verification

| Input | Published checks [PUB] | Required before a scored run |
| --- | --- | --- |
| Archive | `auditArchive`: index/sidecar bounds, file hashes, clock tolerance 1000 ms, research max gap 5000 ms (`src/archive-audit.ts:34-43`). | Bind the audit `reportSha256` into the trial inputs. Verdict must name the execution-evidence span (`docs/BTC_ROADMAP.md:175`, gate). |
| Depth | Fragment overlap/regression refused (`:245-247`); `levels ≤ 200`, `maxObservations ≤ 200000`, `levels×obs ≤ 500000` (`:218-219`); `coverageQualified: false`. | Request window = frozen window; request decimals = market artifact; `levels ≥ maxDepthLevels`; fragments' captures ⊆ admitted captures; `coverageQualified` must be **true** or the run is inconclusive (needs T4). |
| Candles | Bundle: contiguous 5 m pages, finality margin 60 s (`src/lighter-candles.ts:33,68`). Rule: `aggregateCompleteHours` drops partial hours and counts them. | No missing or partial hours in `[start,end)` (count missing hours explicitly; `incompleteHours` alone misses absent hours). The candle lane is "screening only" (`docs/BTC_ROADMAP.md:122`). **Decision D1**: are venue candles admissible as signal input for the execution-evidence holdout, or must hours be built from recorded trades/book? |
| Hours | Strict alignment, OHLC sanity, gap reset (`src/btc-hourly-breakout.ts:42-58,82-110`). | Every evaluator bar must lie in the window (`src/btc-execution-evaluator.ts:128-129`). |
| Observations | Evaluator `validate` (`:137-160`): strict seq, receipt monotone, in-window, precision with an exact number round trip, ordered, uncrossed, 1..200 levels. | [LOCAL] shared validator, no empty books. Keep a single exported validator; no copies. |
| Funding | [PUB] evaluator calls `validateFundingHistory(…, from, to−1)` (`:134`); every row final (`timestamp+3600 ≤ observedAt`); digest match; explicit zero hours. Holdout provenance requires `to ≥ end` (`src/research-holdouts.ts:198-201`). | [LOCAL] aligned: last included hour `end−3600`; holdout `from ≤ start`, `to ≥ end−3600`, exact contiguous row count, `lastRow+3600 ≤ observedAt ≤ admission time`. Verify both sides use the same bound with one parity test. |
| Market metadata | None bound. The binding declares decimals and `minBaseAmount`. | Hashed `orderBookDetails` row from the same observer run. `supported_*_decimals` are the correct offline precision (`LighterBook` parses wire levels with them, `src/lighter-book.ts`). Bind `min_quote_amount` too (Kiro probe T7: a 10 USD order passed). |

---

## 4. Admissible time, coverage and mark math

Window `W = [S, E)`, UTC, whole hours. N = (E−S)/1h, with 1 ≤ N ≤ 744 (protocol max 31 d, `src/research-holdouts.ts:26,90-91`) and N ≤ 750 (`EVALUATOR_LIMITS`).

- **Registration:** `frozenAt ≤ now`, `now − frozenAt ≤ 7 d`, `now < S`, `S − now ≤ 366 d` (`src/research-trials.ts:505-509`). The window must not overlap any registration, half-open (`:512-517`).
- **Admission:** `now ≥ E` (`:532,546`). [LOCAL] also requires funding final at admission time. The holdout is burned at admission.
- **Warmup (in-window):** bar i is warmup for i < 24. The first evaluable bar is i = 24, decided at `S+25h`. The decision at `E` (bar N−1) cannot fill, because observations must be received before `E` (Kiro probe P4). Decision hours that can fill = N − 25, so N ≥ 26 is the minimum for any trade.
- **Fill eligibility** (`POLICIES.tie/freshness`, `:30-31`): `pub > d`, `recv ≥ d + latency`, `recv > d`, `0 ≤ recv − pub ≤ maxQuoteAgeMs ≤ 5000`. Deadline `d + attemptWindowMs` (exclusive), attempts ≤ 10.
- **Mark at boundary B** (`:39,186-191`): the latest observation with `pub ≤ recv ≤ B`, and `B − pub ≤ maxQuoteAgeMs`. Otherwise equity is `null` while exposed, and the statistics are `inconclusive` (`src/btc-statistics-input.ts:45`). So **every** exposed hour boundary needs a book published within ≤5 s before B. Today's archive has no complete UTC hour and a longest contiguous run of 79 min (`docs/BTC_ROADMAP.md:125`): no window qualifies.
- **Coverage:** `protocol.data.minimumCoverageFraction` is capture time / window time (`src/research-holdouts.ts:189-197`). It does not imply boundary marks. **Decision D2**: require 100 % boundary marks (recommended) or define a pre-declared partial-boundary rule. Until then, treat any unmarkable boundary as `onIncompleteCoverage: reject`.
- **Statistics:** grid = N+1 points ≤ 10001; `minimumPeriods > meanBlockPeriods`; `replications ∈ [100,5000]` and `replications×(1−conf)/2 ≥ 1`; `confidenceBps ∈ [8000,9990]` (`research/btc_trial_statistics.py:84-91`).

---

## 5. Freeze schema and no digest cycle

Published constraints:

- `validateHoldoutProtocol` rejects unknown fields (`src/research-holdouts.ts:65-71,79`). A binding cannot be added to `algory-holdout-protocol-v1`.
- Engine entries must be `.ts`/`.py` (`:46,120-122`).
- Correction to an earlier Kiro claim: **gate evidence refs are any path** under `docs|research|scripts|src|data/(funding|funding-evidence|holdout-evidence)` (`scripts/research-holdouts.ts:28`). Only `evaluation-runner` must be an engine entry. A binding file *could* be hash-bound as `funding-semantics` evidence, but that misuses the gate's meaning. Do not do it.
- `holdout_registrations.protocol` is TEXT (`src/research-trials.ts:224-227`). A v2 protocol fits the v2 table **without DDL change**. The validator and `registerHoldout` need versioning.

Cycle rule [PROP T5]:

- The protocol v2 carries `evaluation: { bindingSha256, inputsSchema, metadataSha256 }`.
- The binding must **not** contain `protocolSha256` (it did in Kiro's patch; remove it). It must not contain the engine hash either, unless the binding is outside the engine closure.
- Digest order: engine closure (excludes binding, protocol and data) → binding (may include `engine.hash` + runtime facts) → protocol v2 (includes `engine.hash`, `bindingSha256`, fee and metadata digests) → registration `protocolSha256`. No back edges.
- Freeze material checks must re-read the binding bytes, verify the shape, and check its digest.
- Everything the evaluator config needs is in the binding. A `configSha256` in the registration then equals `researchHash(scalarJson(protocol.config))` (`src/research-trials.ts:503`). Note that today this covers only `{capital, notionalPerOrderUsd, leverage}`, so the admission config compare does **not** cover evaluator parameters. That is another reason they must be frozen via the binding digest.

---

## 6. Candidate identity and environment closure

- [PUB] Freeze resolves candidates through `StrategyRegistry` with builtin and research strategies (`scripts/research-holdouts.ts:65-73`). The BTC rule is absent. **Decision D3**: (a) add a "bar-rule" candidate kind to material checks, with `artifactHash` = sha256 of the rule source closure (`engineIdentity(root,['src/btc-hourly-breakout.ts']).sources`) and `params: {}`; or (b) wrap the rule as a registered `Strategy` (it is not a tick strategy; not recommended). Kiro recommends (a).
- [PUB] `engineIdentity` hashes `{version, runtime: bun:<ver>, platform, arch, sources, extra}` (`src/research-trials.ts:162-165`). A Bun upgrade, OS or arch change after freeze makes admission impossible. That is fail-closed and intended, but the operator must pin the runtime for the whole window (**D4**).
- Closure gaps:
  - `.py` is included only if listed as an entry; Python imports are not followed (`:151`).
  - `research/requirements.txt` uses ranges (`arch>=7,<9`, `numpy>=1.26`, `scipy>=1.11`): **not reproducible**.
  - `bun.lock`, the interpreter version and package versions are absent.
- **Trap:** `extra` is part of the hash, but freeze material checks recompute `engineIdentity(root, entries)` with **no** `extra` (`scripts/research-holdouts.ts:76`). Putting Python facts in `extra` therefore fails freeze until material checks accept and verify the same `extra`.
- Required lock set [PROP T6]: evaluator, rule, fee schedule, statistics bridge, preflight, runner, `btc_trial_statistics.py`. `extra` = `{ bunLockSha256, pythonVersion, pipFreezeSha256 (exact pins), requirementsSha256 }`, verified by material checks and again by the runner before admission.
- [LOCAL] recomputed engine-contents hash in the preflight: required. Kiro probe T1 showed a spoofed `engine.sources` passed when only the hash string was compared.

---

## 7. Fixed rule and benchmark warmup decision

- [PUB] The funded-long benchmark decides long at every hour from `S` (`POLICIES.benchmark`, `:40`; lane `:310-312`). The strategy cannot act until `S+25h`. The paired statistics compare the lanes over all N+1 points (`src/btc-statistics-input.ts:26-44`). The first 24 h are therefore benchmark-only exposure plus funding: a systematic bias.
- **Decision D5** (blocking for statistics, not for the preflight):
  - **A, recommended first:** score cutoff = first evaluable decision. Both lanes start at the cutoff, and equity points before it are excluded from statistics. Requires an evaluator option `scoreFromMs` (new version v4) or the benchmark lane starting at the cutoff. Fixture tests must prove no trade, exposure, mark, bootstrap point or funding before the cutoff.
  - **B:** pre-window warmup contract: bars from `[S−24h, S)` in a separately hashed warmup input. The evaluator receives them for signals only. Same cutoff guarantees as A. Needs the rule's bar-in-window check relaxed for warmup bars only.
  - **C:** keep in-window warmup and declare the bias in the protocol. Not recommended for a qualification.
- Default for current slices: in-window warmup, report `firstPossibleDecisionMs`, and report usable periods (Kiro probe T5: `minimumPeriods` currently counts warmup points).

---

## 8. Holdout admission call graph, transaction, crash, no second execution

[PUB] `admitHoldoutTrial(registrationId, {entry, candidates, config, engine, provenance})` (`src/research-trials.ts:528-556`):

1. `holdout(id)` → registration; `Date.now() < E` → refuse.
2. `checkHoldoutProvenance` (window, venue, coverage fraction, funding envelope) → refuse.
3. `prepare` (`:398-435`): candidate, config and engine digests; then compare with the frozen candidate/config/engine → refuse.
4. `write` = BEGIN IMMEDIATE: re-check time, protocol sha unchanged, no `holdout_uses` row, new trial id; `insertPrepared` (status `started`); insert `holdout_uses`. Commit. **Burned.**
5. The caller evaluates, then `finish(id, {status, outcome, resultSha256, metrics})`. The terminal-once trigger makes the seal final (`:211-213`).

Crash handling:

| When | State | Recovery |
| --- | --- | --- |
| Before step 4 commit | Nothing written | Retry allowed (same registration) |
| After commit, before seal | `started`, holdout `consumed` | `scripts/research-trials.ts reconcile` or server start → `interrupted` (`:672-686`, `src/server.ts:56`). Holdout stays consumed. **No rerun.** A new hypothesis needs a new later window. |
| Seal write fails | `started` | Same as above; a late seal can never overwrite `interrupted`. |

Runner traps:

- `startCliTrial` uses `admit()`, which refuses the holdout lane (`:393,740`). The runner must install its own exit/SIGINT/SIGTERM seal hooks around `admitHoldoutTrial`, mirroring `:745-751`.
- **Everything that can fail deterministically must run before admission:** preflight, statistics dry-run on a synthetic payload, Python import check and engine recompute. This is the main defence against wasted burns.
- No second execution in-process: evaluate exactly once after admission, hash the report, and seal. The runner must not loop over stress lanes after admission unless they were enumerated and admitted (§9).
- **Untouched-holdout gap [PUB]:** nothing stops the window's captures being scored earlier in another lane (Research Lab, replay) before admission. Admission does not check prior `trial_inputs`. [PROP T9]: refuse admission if any earlier trial input references the same `capture:<id>` or sha256, or any depth/candle digest inside W.

---

## 9. Reviewer, statistics, rejection, out-of-sample, enumerated stress cases

- **Statistics** [PUB]: the worker outputs `status: estimated | inconclusive` with `reasons` (`minimum-periods`, `minimum-trades`) (`research/btc_trial_statistics.py:120-151`). The runner must check `result.inputSha256 === sha256(payload)` (pattern at `scripts/btc-evaluator-smoke.ts:55-56`).
- **Rejection** [PUB]: `protocol.rejection` fields are validated and **applied nowhere**. [PROP T11] Define exact metrics before freezing (**D6**):
  - excess vs flat = final equity micros − capital, required ≥ `minimumExcessVsFlatUsd`, and the CI lower bound > 0 (or only the point estimate?);
  - excess vs funding benchmark likewise;
  - max drawdown over the hourly equity grid ≤ `maximumDrawdownUsd`;
  - any `null` equity, `inconclusive` statistics, fewer than `minimumTrades` closed round trips, or evaluator failure → `rejected` / `inconclusive` per the `on*` fields.

  The terminal `outcome` vocabulary is fixed: `passed-criteria`, `rejected`, `inconclusive`, never "approved".
- **Out-of-sample:** the 90-day candle bundle is screening and in-sample only (`docs/BTC_ROADMAP.md:116-122`). The holdout is prospective: the window starts after registration and registration is after freeze (enforced, §4). Design changes after seeing any holdout result need a new window (`:216`).
- **Enumerated stress cases:**
  - Kiro's mapper allowed exactly one candidate/lane. Fee-tier matrix, latency stress and widened-quote variants (`scripts/btc-evaluator-smoke.ts:68-72`) have no frozen form.
  - [PROP] protocol v2 `lanes: [{id:'primary', …}, {id:'stress-latency-700', latencyMs:700, decisive:false}, …]`. Exactly one `decisive:true`; all lanes enumerated as candidate rows at admission, so the registry counts them (`independentCandidateEvaluations`, `src/research-trials.ts:690-717`). Non-decisive lanes are diagnostics only and can only downgrade (D7).
  - Paper-tier variants (Plus, Premium) are separate hypotheses, not stress lanes.
- **Reviewer:**
  - Before freeze: optional plan-only critic with no data access (`docs/BTC_ROADMAP.md:208`). Its report digest goes in protocol v2 gate evidence.
  - After seal: independent review of the sealed trial (report hash, statistics hash, rejection computation) by a distinct reviewer. Feeds the release manifest `review` evidence, which binds `releaseId`, a limits digest and the reviewed evidence set (published release verifier).
  - The reviewer never re-runs the holdout. It recomputes digests and the rejection rule from the sealed artifacts.

---

## 10. Paper parity and forward operations (P2)

- [PUB] Parity compares normalized traces in exact atoms (`src/paper-parity.ts`). The fixture runs real `Paper.submit` offline (`src/paper-parity-fixture.ts`). Outputs never grant release, and the release verifier forces the fixture-run schema synthetic.
- Keep three things separate, each with its own artifact and words:

| Evidence | Proves | Artifact | Can it pass a release? |
| --- | --- | --- | --- |
| Feed acceptance | Observer health | `acceptance:<uuid>` report | Gate only |
| Economic qualification | One holdout score | Sealed `prospective-holdout` trial | Required, not sufficient |
| Paper parity | Paper ≡ evaluator execution policy | `algory.paper-parity.report.v1` plus market/candidate/producedAt | Required for P2, never decisive alone |

- Forward paper path [PROP T13–T15]:
  1. An adapter turns the frozen BTC rule's hourly targets into `Paper.botOrder` intents, with stable ids `pp-<intent>-<attempt>` (`src/paper-parity-paper.ts`).
  2. Capture the forward observer's depth/funding over the same hours.
  3. Run the evaluator on the captured inputs.
  4. Compare with Paper's persisted records using `observedTraceFromPaperStore`. Expected divergence: Paper's persistent consumed liquidity (verified policy) versus the evaluator's per-lane consumption. Adopt the policy into the expectation before claiming `exact-match`.
  5. The release manifest needs forward ≥30 days and ≥30 effective observations (`RELEASE_POLICY`, published `src/paper-release-manifest.ts`).
- Paper currently prices from live REST/WS observations (`src/paper.ts` `observe`). Forward parity therefore needs Paper's own recorded observations, not the archive: Paper's observation ids must be traceable to capture frames (**D8**).

---

## 11. Isolation commands

```sh
# Clean read-only source
git clone https://github.com/vishal360/a-bot-and-a-dream.git algory-ro && cd algory-ro
git checkout --detach 735b957387d4ca1d0fb3464ec83d8facda0cba6c && git status --porcelain   # must be empty
# Work in a separate worktree; never in the operator checkout
git worktree add --detach ../algory-ticket-Tn 735b957387d4ca1d0fb3464ec83d8facda0cba6c
# Registry isolation: always a temp file; bun test refuses the repo registry unless set
export ALGORY_RESEARCH_TRIALS_DB="$(mktemp -d)/trials.sqlite"
# Focused suites (offline)
bun test ./tests/btc-execution-evaluator.test.ts ./tests/btc-hourly-breakout.test.ts \
  ./tests/btc-statistics-input.test.ts ./tests/lighter-fee-schedule.test.ts \
  ./tests/research-holdouts.test.ts ./tests/research-trials.test.ts ./tests/research-trials-cli.test.ts \
  ./tests/research-trials-lanes.test.ts ./tests/paper-parity.test.ts ./tests/paper-release-manifest.test.ts
bun run scripts/btc-evaluator-smoke.ts --fee-matrix            # synthetic only
python -m pytest research/test_btc_trial_statistics.py         # in research/.venv
bun run typecheck                                               # needs bun install --frozen-lockfile
```

Never: open `data/terminal.sqlite` or `data/research-trials.sqlite` from a ticket worktree, run `freeze` without a temp `--db`, fetch real captures or funding inside tests, or touch acceptance sources.

---

## 12. Test matrix (each ticket adds its row; all synthetic)

| Area | Must cover |
| --- | --- |
| Shape | Unknown, missing, null, wrong-type fields; duplicate JSON keys; nesting bound; byte bound. |
| Determinism | Identical bytes → identical result bytes; key-order changes give identical canonical digests but different byte digests (both recorded). |
| Same input | Evaluator report digests = preflight/runner digests; one changed level, row or config value is detected. |
| Mapping | Every unmappable protocol value rejected with field/value/reason (leverage ≠ 1, worstPriceBps > 50, depth > 100, short benchmark, unequal notionals, float drift, alpha precision, fractional block, replication bounds, latency < 300 on Standard). |
| Quantity | floor(notional/ref) at size precision; never rounds up; canonical decimal; ≥ min base; notional ≥ min quote. |
| Funding | Envelope edges at `E−3600`, `E−1`, `E`; finality at `lastRow+3599/+3600`; observedAt > admission/now; gaps, duplicates, tampered digest; evaluator ↔ holdout parity. |
| Time | frozenAt future; window not ended; candles observed < E+60 s; observation from the future. |
| Coverage | Missing hour, partial hour, an unmarkable boundary while exposed, publication after receipt, stale quote at B. |
| Engine | Spoofed sources with the hash string kept; runtime/platform change; missing required source; `extra` verified by freeze and runner. |
| Admission | Early; digest mismatch; provenance mismatch; concurrent double admit (exactly one); crash after commit → `interrupted` + consumed; no rerun; prior use of the same capture refused (T9). |
| Statistics | Worker input digest echo; inconclusive reasons; bounds mirrored from the Python constants by reading the file. |
| Rejection | Each threshold boundary ± 1 micro; `null` equity → per `onIncompleteCoverage`. |
| Parity | exact-match / explained / inconclusive / fail; synthetic never eligible. |
| Purity | Preflight and runner pre-admission modules: no clock (except an injected `now`), no network, no DB write, no evaluator lanes before admission. |

---

## 13. Failure and recovery words (use exactly)

- Registry terminal statuses [PUB]: `started`, `completed`, `inconclusive`, `failed`, `cancelled`, `interrupted`, `not-started`, `not-evaluated`.
- Holdout states [PUB]: `awaiting-window-end`, `available-once`, `consumed`.
- Release verifier [PUB]: `blocked`, `prequalified-pending-external-prerequisites`.
- Parity [PUB]: `exact-match`, `explained-divergence`, `inconclusive`, `fail`.
- Preflight [LOCAL/PROP]: `blocked`, `structurally-admissible-not-qualified`. Never "qualified" until provenance flags are true.
- Trial outcome [PROP]: `passed-criteria`, `rejected`, `inconclusive`.
- Key refusal messages [PUB]: `Holdout window has not ended; admission refused`, `Holdout already used by trial …; a prospective holdout is one-use`, `Holdout … digest differs from the frozen registration; admission refused`, `trial terminal status is final`, `Trial registry admission failed; no candidate was scored`, `Draft holdout protocol refused; open gates: …`.

---

## 14. What blocks each activation

| Activation | Blocked until |
| --- | --- |
| Merge offline preflight [LOCAL] | Shared validator + recomputed engine hash (done locally), funding parity test, missing-hour count, canonical quantity, provenance flags false, min-quote bound. |
| Freeze a real protocol | All four gates satisfied with real evidence (sustained-feed, funding-semantics, fee-tier, evaluation-runner; `src/research-holdouts.ts:17-24`); protocol v2 with binding/metadata digests (T5); bar-rule candidate path (T7); engine lock incl. Python (T6); D1–D7 decided; plan-only critic optional. |
| Admit a holdout | Window ended; funding final; full preflight passed on exact bytes; prior-use check (T9); runner seal hooks (T10); statistics dry-run passed. |
| Seal a scored outcome | Rejection rule implemented (T11); evaluator `resultSha256` + statistics `inputSha256` bound; reviewer report. |
| Paper allowlist / promotion | Passed holdout; existing `PromotionGate` manifest (`src/promotion.ts`) is screen-only and cannot be used for this (`docs/ROADMAP.md:29`). Needs a new strict single-candidate manifest (`docs/BTC_ROADMAP.md:222`). |
| Forward paper | Promotion manifest, feed acceptance passed, BTC rule → Paper adapter, parity on recorded Paper observations (D8). |
| Release manifest prequalification | Forward ≥30 d, ≥30 observations, exact-match parity with candidate/market/producedAt, distinct reviewers, chain head from the release log, all external prerequisites listed. |
| Testnet / live | P6/P7 gates (`docs/BTC_ROADMAP.md:261-274`). Out of scope here. |

---

## 15. Commit-sized tickets

Each ticket: new or edited files, synthetic tests, no scoring enabled. "Deps" are prior tickets.

| # | Ticket | Deps | Acceptance |
| --- | --- | --- | --- |
| T1 | Publish the [LOCAL] structural preflight + aligned funding; add evaluator ↔ holdout funding parity test and a missing-hour count. | — | Funding matrix (§12) passes on both validators with one shared bound constant; preflight status never says "qualified". |
| T2 | `algory-btc-trial-inputs-v1` manifest type + pure verifier (recompute every digest from bytes; depth report envelope via `archive-audit` `canonicalJson`). | T1 | Tamper on any byte/fragment blocks; request ≠ window/decimals blocks; `coverageQualified:false` → `not-qualified`. |
| T3 | Market metadata artifact (hashed `orderBookDetails` BTC row) + binding check of decimals, `min_base_amount`, `min_quote_amount`. | T2 | Probe-T7 case blocked; precision mismatch blocked. |
| T4 | Depth coverage qualification: compute boundary-mark coverage and contiguous spans from the depth report; produce `coverageQualified` per D2. Pure, separate from archive-audit internals. | T2, D2 | Gap fixtures yield unmarkable boundaries → not qualified. |
| T5 | Protocol v2 (`algory-holdout-protocol-v2`): `evaluation{bindingSha256, metadataSha256, inputsSchema}`, `lanes[]`; versioned validator; material checks read and verify the binding; binding drops `protocolSha256`. Same table, no DDL. | T3, D7 | Cycle test: changing the binding changes the protocol digest, not vice versa; v1 protocols still validate; v1/v2 layout digests unchanged. |
| T6 | Engine lock: `extra` = bun.lock, Python version, exact pip freeze digest; material checks and runner recompute with the same `extra`; exact-pin requirements file for the BTC lane. | T5, D4 | Changing any of these blocks freeze and admission; probe-T1 spoof blocked. |
| T7 | Bar-rule candidate kind in material checks (rule source-closure hash, `params:{}`). | T5, D3 | The registry strategy path is unchanged; BTC rule freezes in a temp registry. |
| T8 | Warmup decision implementation (D5): evaluator v4 `scoreFromMs` or a warmup-input contract; benchmark starts at the cutoff. | D5 | No trade/exposure/mark/bootstrap/funding before the cutoff in any lane (fixture asserts). v3 results reproducible. |
| T9 | Prior-use guard: admission refuses if earlier trials reference W's captures/digests. | T2 | Fixture: a research-lab trial on the same capture → admission refused, nothing written. |
| T10 | Runner skeleton `scripts/btc-holdout-run.ts` (synthetic registry in tests only): preflight → statistics dry-run → `admitHoldoutTrial` → evaluate once → statistics → seal; own exit/signal hooks. | T1–T9 | Crash between admit and seal → `interrupted` + consumed; second invocation refused `already used`; no evaluation before admission (spy test). |
| T11 | Rejection rule (pure) over the evaluator report + statistics result → `passed-criteria / rejected / inconclusive` + metrics. | D6 | Boundary ± 1 micro tests; null equity handling. |
| T12 | Post-seal reviewer bundle: sealed trial export + recomputation script (no re-run). | T10, T11 | Reviewer recomputes the identical outcome from artifacts. |
| T13 | BTC rule → Paper adapter (hourly targets → `Paper.botOrder` with stable ids), offline fixture only. | T8 | Fixture run creates expected lifecycle; no live observation. |
| T14 | Real-candidate parity evidence: parity report with market, candidate artifact and producedAt; release verifier pins this schema. | T13, D8 | Fixture-run stays synthetic; new schema passes only with all fields. |
| T15 | Forward-paper evidence record (window, effective observations, reconciliations, breaches, unknown orders) feeding the release manifest. | T14 | Release verifier blocks fixture/synthetic; prequalifies the control only. |

Ordering: T1 → T2 → T3 → T4 ∥ T5 → T6 ∥ T7 → T8 → T9 → T10 → T11 → T12; T13–T15 after T8 (and after a passed holdout for real use).

---

## 16. Operator decisions needed

| ID | Decision | Kiro recommendation |
| --- | --- | --- |
| D1 | Are venue 5 m candles admissible signal input in the execution-evidence holdout (screening-lane data)? Also confirm candle data terms (`docs/BTC_ROADMAP.md:120`). | Allow only if the bundle covers W and was collected after E; otherwise build hours from recorded trades. |
| D2 | Boundary-mark coverage rule. | 100 % of hour boundaries markable; otherwise `inconclusive`. |
| D3 | Candidate path for the unregistered rule. | Bar-rule kind (T7). |
| D4 | Runtime pin for the window (Bun version, OS, arch, Python + packages). | Pin; no upgrades between freeze and seal. |
| D5 | Warmup/benchmark alignment. | A (score cutoff) first; B later. |
| D6 | Exact rejection metrics (point vs CI, drawdown definition). | CI lower bound > threshold for both benchmarks; drawdown on the hourly grid. |
| D7 | Stress lanes: decisive or diagnostic. | One decisive Standard lane; stress lanes diagnostic and downgrade-only; all enumerated. |
| D8 | Parity input source for forward paper. | Paper's own persisted observations, traceable to capture frames. |
| D9 | Window length vs CPU/wall budgets. | Measure evaluator + worker time on a synthetic 744 h × 200k-observation input before freezing; the runner must not use the 120 s Research Lab worker. |

---

## 17. Challenged assumptions

1. **"300 ms floor" is a published delay, not measured.** Treat it as a lower bound only. The measured end-to-end distribution and account routing are still pending (`docs/BTC_ROADMAP.md:174`). Kiro could not re-fetch the schedule (403).
2. **"0 bps Standard" applies to the declared research tier, not the account.** Effective account fees are unconfirmed.
3. **Admission's config digest covers only `{capital, notionalPerOrderUsd, leverage}`** (`src/research-trials.ts:503`). Evaluator parameters are unfrozen until T5.
4. **The fee artifact proves agreement with repo constants**, not with the live venue.
5. **Funding finality is the simulator's one-hour policy**, not settlement finality (`src/replay-funding.ts` header). Funding semantics remain unverified (`docs/BTC_ROADMAP.md:171-172`).
6. **Depth coverage is not qualified anywhere** (`coverageQualified: false`). There is no complete UTC hour yet.
7. **Engine identity does not cover Python** or lockfiles, and `extra` is not verified by freeze (`scripts/research-holdouts.ts:76`).
8. **"Untouched holdout" is not enforced** against earlier scoring of the same captures (§8).
9. **The decision at `E` is a no-op** and the first 24 h are benchmark-only. Effective decision hours are N−25.
10. **Earlier Kiro statement corrected:** gate evidence refs are not limited to `.ts/.py`. Only engine entries are.
11. **[LOCAL] claims** (35/83, the aligned funding bounds, `observedAt ≤ admission time`, the shared validator, dashboard/worker recovery) are unverified by Kiro until published. Re-run §12 on the published commit.
12. **No CPU-time gate exists in published source.** Only wall-clock timeouts (§0).
