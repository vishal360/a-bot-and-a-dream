---
qualia: writeup
---

# ALGORY Carbon 4 re-review and end-to-end P0–P8 build, verification, and stop-rule playbook

## 1. Executive verdict: does Carbon 4 change the plan?

**Top-level capital and architecture verdict (unchanged): STAY FLAT on live, testnet, and autonomous paper trading; RETAIN ALGORY as the single authority for trial admission, order reservations, ledger accounting, risk halts, and release.** At pinned commit `1429675713a9afb08bd8ed291252715b0875d5ca`, zero scored prospective Bitcoin (BTC) perpetual holdout trials and zero qualified forward-paper runs exist, Lighter mainnet BTC perpetual (market ID 1) has zero qualified prospective execution-evidence windows, and account-level funding settlement remains uncorroborated. [[claim:C-263d6270dfc7]] [[claim:C-709e344eee38]] [[claim:C-aab14ec33bf2]] Both the earlier Qualia Auto review and two independent Carbon 4 passes—a direct code-and-simulation discriminator audit and a fresh context-blind source review—agree that migrating the host terminal to Vibe-Trading, Fincept, OpenBB, or Jesse is unwarranted, replacing the cold Python comma-separated-values (CSV) statistics adapter with DuckDB slows median execution (`2.668 s` vs `2.166 s` at 256 rows; `2.902 s` vs `2.390 s` at 9,000 rows), and deterministic rule validation must precede any paid large-language-model (LLM) reviewer or tournament. [[claim:C-bef226ad4d67]] [[claim:C-a8a3cb5d63fc]] [[claim:C-c8fcca682194]]

**Tactical, statistical, and engineering plan (substantially changed): YES—Carbon 4 reverses five core execution assumptions in the Auto plan and uncovers eighteen concrete implementation and mathematical defects across phases P0 through P6.** Where the Auto pass relied primarily on newly authored external fixtures, auditing the production TypeScript and Python modules line-by-line proved that simply lengthening `record-btc-archive.ts`, deploying two unmodified `LighterStream` observers, or merging `plan-capacity.patch` alone cannot produce a valid or statistically powered BTC trial. [[claim:C-fa2c75e21b5a]] [[claim:C-4985bcf054e2]] [[claim:C-1a73724d1362]]

| Decision axis | Earlier Qualia Auto plan | Carbon 4 finding and revised plan | Evidence |
| --- | --- | --- | --- |
| **1. Where statistical edge is proved vs where Lighter depth is used** | Extend uninterrupted Lighter WebSocket capture past 85 hours so one prospective holdout window tests net positive excess return. | **Split into a two-stage gate.** At the draft breakout's verified 5-year entry rate (`529` entries in `43,824` hours = `0.2897/day`), reaching `30` closed round trips with 80% probability requires `2,882` hours (`120.08` days)—nearly 4× `EVALUATOR_LIMITS.maxWindowHours` (`750 h`) and 50× the 5-level 65-second-sliced depth-projection frame limit (`57.54 h` at `96,260` frames/h). Even at a strong true annualized Sharpe ratio of `1.0`, a 31-day window has `4.71%` single-benchmark power (`< 1%` under the current simultaneous raw-dollar dual benchmark even at `1.65` excess Sharpe). **Stage A** falsifies statistical edge on locked multi-year historical bars (`2021–2023` development, untouched `2024–2025` validation) under conservative friction (`2, 5, 10 bps` one-way + funding bounds) against an exposure-matched benchmark. **Stage B** scopes `72 h–30 d` Lighter depth and forward paper strictly to falsifying execution slippage, fill ratio, funding micro-USDC parity, and state reconciliation. | [[claim:C-cf859b0d7859]] [[claim:C-83aaaeca3044]] [[claim:C-1a73724d1362]] [[claim:C-45ef69aeaf08]] |
| **2. First patch before any holdout freeze or capture** | Merge `plan-capacity.patch` (`critique-btc-plan.ts` ideal hour floor) and audit capture budgets. | **Fix four hard P0/P1 code blockers first.** (a) `scripts/research-holdouts.ts::materialChecks` demands `StrategyRegistry` wrapper digest `cc6c4e07...` while `src/btc-preflight-binding.ts::mapConfig` demands raw file digest `d2699822...` for `btc-hourly-breakout-draft`. (b) `src/research-holdouts.ts::checkHoldoutProvenance` rejects rolled `<uuid>-rN` capture IDs, boundary-straddling buffers, and archives over `1,000` captures (`20.78 h` at the Azure rate, shorter than the 24h warmup). (c) `src/btc-preflight-binding.ts` counts `unmarkableBoundaries` without rejecting, letting `admitHoldoutTrial` burn a one-use holdout before `evaluateFrozenBtcTrial` turns `missing-equity-marks` into `void`. (d) `LighterStream.tick()` disconnects the entire WebSocket on any 5-second `market_stats` pause even while `order_book` deltas remain unbroken. | [[claim:C-972373dd49c7]] [[claim:C-fa2c75e21b5a]] [[claim:C-cb94f8b047e5]] [[claim:C-4985bcf054e2]] |
| **3. Benchmark & warmup specification in `evaluateBtcExecution` and `decideBtcTrial`** | Keep flat cash and 100% `fundedLong` paired stationary bootstrap; calibrate block length. | **Align warmup, require `minimumTrades >= 25` on edge tests, and test exposure-matched excess.** Currently `fundedLong` enters at `fromMs` while the candidate is forced flat for 25 warmup hours, allowing a single post-warmup trade (`minimumTrades = 1`) after a `-4%` warmup drop to pass both 95% bounds; conversely, on post-warmup windows, requiring raw dollar dominance over both `0%` beta (`flat`) and `100%` beta (`fundedLong`) simultaneously collapses 30d–90d power to `0.15%–0.80%` at `1.65` excess Sharpe. We also verified directly that `arch.bootstrap.StationaryBootstrap` already shares exact block indices across the four stress scenarios when `periods` and `seed` match. | [[claim:C-1a73724d1362]] [[claim:C-45ef69aeaf08]] [[claim:C-fb3bb0359550]] |
| **4. Simulator-to-`Paper` execution and risk parity** | Freeze whether `maxDepthLevels` counts raw or unconsumed levels (`replay.md`). | **Repair five concrete P1/P2 divergences and risk leaks.** Add opposite-side trade-through / zero-size liquidity replenishment to both `evaluateBtcExecution` (`consumed` map) and `Paper` (`paper_liquidity`), enforce Lighter's `$10.00` `min_quote_amount` and a `<= 90%` capital sizing buffer (`Paper` reserves a 50 bps price collar that rejects full-capital orders accepted by `evaluateBtcExecution`), reconcile `bestBid` (`5 s`) vs `stats.mark` (`15 s`) valuation, and fix `Paper.prepare` (`agentOpen`) and `FleetManager.rebuildOpenNotional` subtracting exit proceeds rather than proportional opening cost basis. | [[claim:C-56c1f90b9ec2]] [[claim:C-baee89306edf]] [[claim:C-a69513d1b83d]] |
| **5. P3–P6 portability, LLM governance, release chain, and testnet OMS** | Spend 1–2 engineer-weeks building an external Workbench export/import subsystem; defer P4–P6. | **Fix root contracts directly (`< 1` day for Workbench portability; `~2–3` days for P3–P6 safety bugs).** Replace `stat.dev:stat.ino` in `workbench_meta` with an immutable `workspaceId` row inside `trials.sqlite` (`trials_meta`) + `nlink === 1`; reject `'unknown-answerable'` evasions in `validateClaims`; remove the `'gemini'`-only lock, `tools === 0` rejection, and `24 h` window crash (`82.84 h` mean breakout spacing) in `AgentUsageLedger` / `btc-shadow-veto`; fix `AgentPromotion` (`55/100` hit rate, fair-coin `p = 0.184`) and `conformal_calibration.py` (in-sample coverage tautology); allow rolling P5 release renewals to eliminate the mandatory 9-to-16-day disarm gap and downward limit ratchet; and convert `ExecutionCoordinator` product notional to `bigint` while mapping synchronous testnet rejections (`code !== 200`) to `rejected` rather than permanent `unknown` account lockouts. | [[claim:C-90e7e83cc769]] [[claim:C-576ee09722c4]] [[claim:C-7ec04ba467f3]] [[claim:C-975e5ba83603]] |

Table: Architectural and methodological changes introduced by the Carbon 4 re-review relative to the Qualia Auto pass. [[claim:C-bef226ad4d67]] [[claim:C-fb3bb0359550]] [[claim:C-857cf0523871]]

### Immediate mergeable repair verified in this review

Alongside the original 3-file `plan-capacity.patch` (`14/14` tests passing) [[claim:C-2b2a4ba9152c]], this Carbon 4 review built and clean-tree verified [[file:algory-direction-review/carbon4-critical-fixes.patch:carbon4-critical-fixes.patch]] across 8 files (`scripts/critique-btc-plan.ts`, `scripts/research-holdouts.ts`, `src/research-holdouts.ts`, `src/btc-input-snapshot.ts`, `src/btc-trial-decision.ts`, `src/btc-frozen-evaluation.ts`, `tests/research-holdouts.test.ts`, and `tests/btc-trial-decision.test.ts`). The patch:
1. Reports both ideal alternating window bounds (`theoreticalMinimumWindowHoursForRequestedFloor`) and historical-cadence bounds (`expectedClosedRoundTripsAtHistoricalCadence` and `expectedWindowHoursForRequestedFloorAtHistoricalCadence` at `529 / 43,824` entries/hour) in `critiqueBtcPlan`. [[claim:C-cf859b0d7859]] [[claim:C-64677058ab85]]
2. Resolves the dual-hash Catch-22 in `scripts/research-holdouts.ts::materialChecks` when `btcEvaluatorPlanSha256` is pinned for `btc-hourly-breakout-draft`. [[claim:C-972373dd49c7]] [[claim:C-64677058ab85]]
3. Admits rolled `<uuid>-r<N>` capture IDs and up to `50,000` capture chunks in `src/research-holdouts.ts::checkHoldoutProvenance`. [[claim:C-fa2c75e21b5a]] [[claim:C-64677058ab85]]
4. Refuses snapshots with `unmarkableBoundaries > 0` in `src/btc-input-snapshot.ts` **before** `admitHoldoutTrial` can spend a one-use holdout, and maps `missing-equity-marks` to `inconclusive` (`missing-equity-marks`) rather than `void` (`invalid-data`) in `src/btc-trial-decision.ts` and `src/btc-frozen-evaluation.ts`. [[claim:C-cb94f8b047e5]] [[claim:C-64677058ab85]]

Clean-tree verification passed all `58` tests and `827` `expect()` assertions across 5 suites—including `tests/lighter-acceptance-inspection.test.ts`—while leaving all 18 observer-pinned files in `acceptanceSourceFiles` completely untouched and keeping `algory-direction-review/upstream` byte-clean (`git status --porcelain` empty). [[claim:C-263d6270dfc7]] [[claim:C-64677058ab85]]

---

## 2. Master architecture: how the whole roadmap fits together

To finish all 83 checklist items (`41` currently checked, `42` open including `8` formal gates and `2` optional items in `docs/BTC_ROADMAP.md`) without wasting engineering weeks or burning unrepeatable holdouts, enforce one strict division of responsibilities from start to finish:

1. **Single Authority Boundary (`ALGORY Core`):** Only `ResearchTrials` (`src/research-trials.ts`) admits scored runs or consumes holdouts; only `Paper.submit` (`src/paper.ts`) writes simulated paper fills and reservations; only `ExecutionCoordinator` (`src/execution-coordinator.ts`) manages future testnet/live nonces, leases, and reservations; and only offline Ed25519-signed operator approvals (`src/paper-release-approval.ts`) arm a candidate slot. [[claim:C-723582ef6459]] [[claim:C-fd9a7f1f1eda]] No Python script, Nautilus comparator, or LLM agent ever receives write access to these stores. [[claim:C-bef226ad4d67]]
2. **Observer-Pin Isolation Rule:** `scripts/lighter-acceptance-evidence.ts` hashes 18 exact files (`package.json`, `bun.lock`, `scripts/accept-lighter.ts`, `scripts/lighter-acceptance-*`, `src/path-safety.ts`, `src/lighter*.ts`, `src/paper-math.ts`, `src/store.ts`, `src/domain.ts`). Any edit to those 18 files invalidates historical acceptance reports unless the frozen observer source package is preserved separately and a fresh 24-hour acceptance run is executed after feed edits settle. Keep all non-feed work outside those 18 files, and batch `src/lighter-stream.ts` (`CD-04`) into one deliberate feed-continuity release. [[claim:C-4985bcf054e2]] [[claim:C-64677058ab85]]
3. **Two-Stage Qualification Funnel:**
   - **Stage A (Multi-Year Historical Falsification — Cheap, High Statistical Power):** Test pre-declared, zero-free-parameter or strictly attempt-counted causal rules on the verified 5-year hourly bar archive (`2021–2023` development = `26,280` hours; locked `2024–2025` validation = `17,544` hours) [[claim:C-ad720ce9d251]] plus the sealed 90-day Lighter 5-minute screening bundle (`25,920` bars) under conservative one-way execution cost grids (`2, 5, 10 bps`) and explicit funding sensitivity. [[claim:C-c715127d0146]] Require `>= 25` closed trades, positive net excess over flat cash, risk-adjusted/drawdown parity vs buy-and-hold, and `p <= 0.05` against an exposure-matched block-resampled benchmark after multiplicity adjustment across **every** attempted configuration. [[claim:C-45ef69aeaf08]] [[claim:C-77da9e018b5b]]
   - **Stage B (Lighter Prospective Depth & Forward Paper — Microstructure & Settlement Conformity):** Only a rule that survives Stage A earns a frozen Lighter market 1 prospective depth evaluation (P1) and a 30-day strict forward-paper run (P2). In Stage B, `72 h–30 d` of Lighter book/funding data falsifies **execution conformity**: realized fill completeness, one-way spread + latency slippage (`p95` within the Stage A cost bound, e.g., `<= 5 bps`), exact micro-USDC funding reconciliation against operator account records, zero unexplained replay-vs-`Paper` state divergences, and bounded drawdown. [[claim:C-1a73724d1362]] [[claim:C-e2d85f1e9257]]

---

## 3. Step-by-step review and build guide: P0 through P8 till roadmap completion

Every phase below covers: (a) open roadmap items (by exact line number in `docs/BTC_ROADMAP.md`), (b) current code state and Carbon 4 findings, (c) exact how-to-build instructions, (d) exact verification commands and invariants, and (e) **hard stop / pivot / park rules ("when to stop")**.

---

### Phase P0a — Archive and eligibility audit (5/5 checked; foundation maintenance)

- **Roadmap status:** All 5 checkboxes checked (`src/archive-audit.ts`, `scripts/audit-archive.ts`, `src/btc-archive-continuity.ts`). Real snapshot audits found at most 2 non-contiguous complete UTC hours and a 108-minute longest run locally, plus 1 passed exact UTC hour (`96,260` frames, `49` captures, `221,158,160` bytes) on Azure. [[claim:C-c9816ff90f70]] [[claim:C-aab14ec33bf2]]
- **Carbon 4 code audit finding:** `extractBtcArchiveDepth` (`src/archive-audit.ts:219,257`) enforces `request.levels * request.maxObservations <= 500_000` and hardcodes `coverageQualified: false`. At `levels = 5` and the observed Azure frame rate (`26.74` frames/s), even slicing `65 s` per hour (`5 s` mark lookback + `60 s` attempt window) overflows `100,000` observations at `57.54` hours! [[claim:C-e17125f4541a]] [[claim:C-83aaaeca3044]]
- **How to build & maintain:**
  1. In `src/archive-audit.ts::extractBtcArchiveDepth`, add an optional `maxIntervalMs` thinning/coalescing mode or stream hourly decision/mark windows directly from verified segment audits, and set `coverageQualified: true` **only** when `verifyBtcArchiveContinuity` confirms a single unbroken snapshot-rooted segment (or verified lossless dual-collector union) across `[fromMs, toMs)` with `excludedSegments.length === 0`.
  2. In `src/btc-depth-provenance.ts::verifyBtcDepthProjection`, require `report.coverageQualified === true` for any non-fixture prospective trial.
- **How to verify:**
  ```sh
  bun test ./tests/archive-audit.test.ts ./tests/btc-archive-probe.test.ts
  bun run scripts/audit-archive.ts --archive <archive-dir> --market BTC --out <report.json>
  ```
- **When to stop:** Stop archive projection immediately if `refused > 0`, `unrootedSuccessors > 0`, `clockBreaks > 0`, or `coverageWindow.coveredByOneQualifiedRun === false`. Never stitch across an unrooted reconnect gap. [[claim:C-8e5f46adafa7]]

---

### Phase P0b — Shared research trials registry (4/5 checked; 1 gate open)

- **Open item (`BTC_ROADMAP.md` line 111 — Gate):** *The optional mechanics check (P0c) must write registry rows before any of its comparisons are scored, once it is implemented.*
- **Carbon 4 code audit findings:**
  1. `ResearchTrials` (`src/research-trials.ts`) properly uses `BEGIN IMMEDIATE`, immutable triggers, and `TRIALS_SCHEMA_V2`, and `admitHoldoutTrial` atomically marks holdouts spent. [[claim:C-723582ef6459]]
  2. However, `src/research-holdouts.ts::checkHoldoutProvenance` rejected rolled `-rN` capture IDs and `> 1,000` captures, and `scripts/research-holdouts.ts::materialChecks` had the `StrategyRegistry` vs raw-file `artifactHash` Catch-22—both fixed in `carbon4-critical-fixes.patch`. [[claim:C-fa2c75e21b5a]] [[claim:C-972373dd49c7]] [[claim:C-64677058ab85]]
  3. `research/spa_verify.py` omits `block_size` in `arch.bootstrap.SPA`/`StepM` and only adjusts multiplicity inside one passed JSON file rather than querying cumulative `ResearchTrials` attempts on the same dataset. [[claim:C-975e5ba83603]]
- **How to follow & build:**
  1. Apply `carbon4-critical-fixes.patch` so `checkHoldoutProvenance` and `materialChecks` work on real rolled captures and `btc-hourly-breakout-draft`. [[claim:C-64677058ab85]]
  2. Add a helper `clipHoldoutCapturesToWindow(captures, window)` in the capture-to-provenance builder (`src/btc-input-lineage.ts` / runner) that rejects captures disjoint from `[window.startMs, window.endMs)` and clips boundary-straddling start/end buffer captures to `[Math.max(startedMs, window.startMs), Math.min(endedMs, window.endMs)]` while recording both raw and clipped timestamps in the manifest.
  3. Add a `'mechanics-conformance'` non-economic lane or require `startCliTrial(root, { lane: 'capture-replay', ... })` before any scored comparison in the P0c mechanics script so line 111's gate is enforced by code, while keeping pure synthetic deterministic unit tests unscored.
  4. Update `research/spa_verify.py` to require an explicit `--mean-block-periods` argument and accept the full historical ledger of prior candidate return columns from `ResearchTrials` on that dataset window so family-wise error is controlled across **all** cumulative human and agent attempts. [[claim:C-77da9e018b5b]] [[claim:C-975e5ba83603]]
- **How to verify:**
  ```sh
  bun test ./tests/research-trials.test.ts ./tests/research-trials-lanes.test.ts ./tests/research-holdouts.test.ts
  ```
- **When to stop:** Refuse and void any historical or prospective return number that does not carry a pre-existing `trial_groups` UUID admitted **before** evaluation began. If cumulative attempted configurations on a development split exceed the predeclared attempt budget (recommended ceiling: `<= 8` total rule configurations across the entire campaign), **stop adding variants**; either validate the single pre-committed winner on the untouched validation split once or collect new future data. [[claim:C-77da9e018b5b]]

---

### Phase P0c — Data: screening lane, execution-evidence lane, funding & routing (20/26 checked; 6 open)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 132 (pending):* Lengthen continuous qualified BTC quote/depth runs.
  - *Line 181 (pending):* Ongoing funding coverage aligned with any qualified execution-evidence window.
  - *Line 184 (pending):* Verify funding boundary, ordering, rounding and finality semantics.
  - *Line 185 (pending):* Account-level funding settlement and independent venue corroboration.
  - *Line 187 (pending):* Confirm the account's effective routing and cost evidence for venue-facing operation; representative depth/spread and end-to-end latency sensitivity.
  - *Line 192 (pending, optional):* One-engineer-day mechanics check on one sealed capture (`matchIOC`, capture replay, pinned Nautilus).
- **Carbon 4 code audit findings:**
  1. **Critical root cause of capture disconnects (`src/lighter-stream.ts:207`):** `LighterStream.tick()` disconnects the whole WebSocket whenever `market_stats` goes quiet for `> 5,000 ms`, tearing down healthy `order_book` streams and defeating redundant collectors. [[claim:C-4985bcf054e2]]
  2. **Storage & duration budget (`scripts/record-btc-archive.ts`):** At `221,158,160` bytes/hour, linear scaling reaches `8 GiB` in `38.84` hours (`15.92 GB` at `72 h`), and gzip/zstd compression is not used on closed `.json` capture chunks. [[claim:C-c9816ff90f70]] [[claim:C-4333e8bb6267]]
  3. **Byte-only funding gate (`scripts/research-holdouts.ts:103`):** `materialChecks` verifies SHA-256 of `gates['funding-semantics']` without checking schema or account corroboration, allowing `research/funding-semantics.json` (a cadence-only file) to pass! [[claim:C-61cf2ad5a261]]
  4. **Depth-cap ordering divergence (`src/btc-execution-evaluator.ts` vs `src/backtest-replay.ts`):** After best-level liquidity is consumed, `btc-execution-evaluator.ts` counts `maxDepthLevels` over *remaining positive* levels whereas `backtest-replay.ts` slices raw quoted levels first (`seq=5` divergence at `maxDepthLevels=1`). [[claim:C-56c1f90b9ec2]]
- **How to build & follow step-by-step:**
  1. **Step P0c.1 — Inspect the already-launched Azure 25-hour run first (`0` code edits):** When the detached VM run finishes, run `bun scripts/inspect-btc-archive-probe.ts <run-dir> --expect-status-sha256 <watchdog-pin>`. Record exact bytes/hour, reconnect reasons, and peak clock divergence.
  2. **Step P0c.2 — Decouple `market_stats` pauses from `order_book` continuity (`src/lighter-stream.ts`):**
     - Add an explicit stream option `disconnectOnStaleStats?: boolean` (default `true` for legacy live UI if desired, `false` in `record-btc-archive.ts`, or track `statsStale` per channel without calling `this.disconnect('Stale market stats...')` while `order_book` deltas continue arriving within `staleMs` and socket ping/pong is healthy).
     - *Note:* Because `src/lighter-stream.ts` is one of the 18 files in `acceptanceSourceFiles`, commit this change cleanly, archive the prior December 2 acceptance bundle with its frozen source package, and run one fresh 24-hour acceptance witness after testing so `hashAcceptanceSources(root)` matches HEAD again! [[claim:C-4985bcf054e2]] [[claim:C-64677058ab85]]
  3. **Step P0c.3 — Right-size continuous capture (`scripts/record-btc-archive.ts`):** Keep continuous depth collection scoped to **Stage B execution qualification** (`72 hours` single-run or `7–14 days` rolling zstd-compressed archive with `maxMiB` raised to disk-verified headroom), NOT 4-month Sharpe discovery. [[claim:C-83aaaeca3044]] Optionally run two collectors on separate processes/hosts **only after** `Step P0c.2` is merged so isolated socket hiccups are bridged while shared upstream gaps still fail closed. [[claim:C-8e5f46adafa7]] [[claim:C-4985bcf054e2]]
  4. **Step P0c.4 — Build the typed `funding-semantics` and `routing-cost` verifier (`src/lighter-funding-corroboration.ts` + `scripts/research-holdouts.ts`):**
     - Define strict schema `algory-lighter-btc-settlement-corroboration-v1` requiring: `venue: 'lighter'`, `marketId: 1`, `symbol: 'BTC'`, `accountSettlementVerified: true`, `minimumMatchedBoundaries >= 48` (covering long, short, flat, zero-rate, and near-boundary fill cases), `unexplainedMicrosDiffs: 0`, `boundaryOrderingPolicy: 'pre-boundary-inventory' | ...`, `roundingRule: 'floor-micros' | ...`, `finalityLagSeconds`, and `effectiveFeeTier: 'standard'`.
     - Update `scripts/research-holdouts.ts::materialChecks` so `gate === 'funding-semantics'` parses and validates this schema (refusing `research/funding-semantics.json` and any `accountSettlementVerified: false` document!). [[claim:C-61cf2ad5a261]]
     - To populate this receipt legitimately (operator action outside this review): read `>= 48` hours of read-only authenticated `/api/v1/positionFunding` and `/api/v1/account` records from a minimum-size `$15` operator test position on Lighter market 1, reconcile every timestamp and micro-USDC payment against `fundingPayment` (`src/paper-ledger.ts:31`), and measure end-to-end order-to-receipt RTT percentiles (`p50, p95, p99`) plus `measureBtcDisplayedCosts` across `0.001–0.05 BTC`. [[claim:C-e2d85f1e9257]]
  5. **Step P0c.5 — Optional P0c Mechanics Check (Line 192):** Run the already-built exact-integer Python oracle (`algory-direction-review/experiments/replay/oracle.py`) against `matchIOC`, `backtest-replay.ts`, and `btc-execution-evaluator.ts` after unifying `maxDepthLevels` ordering (freeze on *unconsumed* visible levels within `adverseCapBps`, or raw exchange book depth if modeling shallow L2 feeds—pick one and enforce in both modules). [[claim:C-56c1f90b9ec2]] Only spend 1 day adding a Python 3.13 virtualenv test for `nautilus_trader==2.0.0rc9` (`LGPL-3.0-only`, subprocess-isolated via JSON artifacts) if you later want a third-party L2 matching cross-check; it is **not** required for the first decision. [[claim:C-a7c5ea8f703b]]
- **When to stop in P0c:**
  - **Stop Lighter funded claims** if account `positionFunding` reveals hidden funding/routing spreads or non-reproducible settlement marks that erase the strategy's historical cost margin.
  - **Stop continuous capture spending** if after `Step P0c.2` Lighter's upstream `order_book/1` channel itself drops sequence nonces more than once per 72 hours (in which case cap depth replay at segmented 24h–72h execution-cost audits rather than requiring 30-day unbroken WebSocket sockets).

---

### Phase P1 — Trial protocol, Stage A historical falsification, and Stage B prospective BTC evaluation (7/13 checked; 6 open incl. 1 gate)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 217 (pending):* Pre-registration recorded in the registry before any test (hypothesis, cadence, feasible size/tier costs, funding treatment with flat and funded benchmarks, dependence-aware uncertainty, risk bound, rejection rules, one untouched holdout).
  - *Line 224 (pending):* Bar-native BTC rule with lookahead and recursive-indicator checks, causal funding, and measured spread/depth at size.
  - *Line 225 (pending):* Qualify continuous execution coverage independently, bind it to the evaluator, and verify reconciliation with forward-paper liquidity, precision, exposure, and ledger policies.
  - *Line 226 (pending):* Freeze benchmark decision and risk bounds, add preregistered exposure-matched null where sample supports it, and enforce attempt-aware statistics when multiple configurations are tried.
  - *Line 227 (pending):* Connect the qualified BTC rule to a reviewed scored runner that verifies exact inputs, calls one-use holdout admission before evaluation, and computes frozen benchmarks and uncertainty.
  - *Line 232 (gate):* One holdout run (`passed-criteria`, `not-promoted`, or `inconclusive` -> stay flat; changed design needs new data).
- **Carbon 4 code & mathematical audit findings:**
  1. **Warmup benchmark bias (`src/btc-execution-evaluator.ts:322`):** `fundedLong` buys at `fromMs` while `strategy` cannot trade until `fromMs + 25h`, polluting `25 / H` of the paired equity series with forced-flat warmup drift and enabling 1-trade false passes! [[claim:C-1a73724d1362]]
  2. **Dual raw-dollar benchmark power collapse (`src/btc-trial-decision.ts:80`):** Requiring `flat.lower > 0` AND `fundedHold.lower > 0` simultaneously yields `0.15%–0.80%` pass rates over 30–90 days even when true excess Sharpe is `1.65`! [[claim:C-45ef69aeaf08]]
  3. **Evaluator-vs-`Paper` divergences (`src/btc-execution-evaluator.ts`):** Missing `minQuoteAmount` (`$10.00`), missing `Paper`'s 50 bps cash reservation buffer (or `< 100%` sizing cap), missing 1-second retry spacing, and permanent `consumed` (`side:price`) liquidity poisoning across revisited price ticks! [[claim:C-baee89306edf]] [[claim:C-a69513d1b83d]]
- **How to build & execute P1 (exact two-stage sequence):**
  1. **Step P1.1 — Repair `btc-execution-evaluator.ts` (`v4` bump with full backwards-trace tests):**
     - Add `minQuoteAmount: string` to `EvaluatorInput['market']` (validated against recorded Lighter metadata `"10.000000"` in `verifyBtcInputLineage`) and terminate/refuse intents whose notional at best price is `< minQuoteAmount`. [[claim:C-d2c7cd60c86e]] [[claim:C-baee89306edf]]
     - Enforce `notionalPerOrderUsd <= 0.90 * capital` in `btc-preflight-binding.ts` (matching `Paper`'s 50 bps collar + leaving a 10% cash buffer for breakout price excursions above `referencePrice` and hourly funding debits). [[claim:C-a69513d1b83d]]
     - Replace permanent `consumed.get("${side}:${price}")` with **book-cleared replenishment**: clear `consumed` for `buy:p` whenever an accepted book observation has `bids[0][0] >= p` or `asks` no longer quotes `p` (or `asks` size at `p` drops to `0` on delta replay), and symmetrically clear `sell:p` when `asks[0][0] <= p` or `bids` clears `p`—while preserving cumulative subtraction across back-to-back retries on static resting quotes! Also enforce `>= 1,000 ms` between attempts on the same intent to match `Paper`'s single-flight cadence. [[claim:C-baee89306edf]] [[claim:C-a69513d1b83d]]
     - Start `fundedLong`'s first decision at `firstPossibleDecisionMs = fromMs + WARMUP_HOURS * HOUR` (or slice `btcStatisticsInput` from `firstPossibleDecisionMs` to `toMs`) so both `strategy` and `fundedLong` start at `capital` at the exact close of warmup! [[claim:C-1a73724d1362]]
  2. **Step P1.2 — Upgrade `btc_trial_statistics.py` and `btc-trial-decision.ts` to Exposure-Matched + Multiplicity-Aware Inference:**
     - Compute realized long-exposure fraction $$\bar{w} = \frac{1}{T_{\text{eval}}} \sum_{t=1}^{T_{\text{eval}}} \mathbf{1}\{\text{pos}_{t-1} > 0\}$$ and define the **exposure-matched benchmark change** in each post-warmup hour $$t$$:
       $$\Delta B_t^{\text{exp}} = \bar{w}\,\Delta E_t^{\text{fundedLong}} + (1 - \bar{w})\,\Delta E_t^{\text{flat}}$$
     - Also generate `M >= 1,000` **circularly shifted / block-permuted exposure schedules** (preserving exact holding-period lengths, trade count, and turnover cost count!) to form a finite-sample exposure-matched permutation p-value alongside the paired stationary bootstrap confidence interval on $$\Delta E_t^{\text{cand}} - \Delta B_t^{\text{exp}}$$ and $$\Delta E_t^{\text{cand}} - \Delta E_t^{\text{flat}}$$. [[claim:C-77da9e018b5b]] [[claim:C-45ef69aeaf08]]
     - Enforce `minimumTrades >= 25` for any Stage A statistical edge test, and adjust `alpha` across all `K` attempted candidates (`alpha_eff = 0.05 / K` or Romano–Wolf StepM with matched hourly block length `meanBlockPeriods = 24`). [[claim:C-77da9e018b5b]] [[claim:C-1a73724d1362]]
  3. **Step P1.3 — Run Stage A (Multi-Year Historical Falsification Gate) BEFORE Spending Capture Time:**
     - Freeze the exact set of pre-declared causal candidates in `ResearchTrials` (e.g., the 3 already-specified rules in `docs/QUALIA_STRATEGY_RESEARCH.md`: (1) `24h/12h` hourly breakout, (2) `20d/100d` daily trend SMA, (3) `100d`-uptrend-filtered `24h` Bollinger `-2 SD` hourly dip-buyer—or if testing volatility control from Experiment F, a `12h`-EWMA volatility-targeted variant). [[claim:C-cf859b0d7859]] [[claim:C-8d3299aff43e]]
     - Run lookahead prefix-invariance tests (truncate at 20 random timestamps and verify identical prior signals) and recursive warmup-invariance tests (for EWMA, verify `>= 10` half-lives = `120 h` warmup leaves signals invariant to `< 1e-9`).
     - Score **2021–2023 development (`26,280 h`) first** at `2, 5, 10 bps` one-way costs + Binance 8-hour funding sensitivity (`±1` bar boundary shift check per `C-3ae4fc5a3dc4`). [[claim:C-ad720ce9d251]] [[claim:C-3ae4fc5a3dc4]] Select **at most ONE** survivor, freeze its protocol in `ResearchTrials`, and open **2024–2025 locked validation (`17,544 h`, ~211 expected breakout trades)** **exactly once**! [[claim:C-857cf0523871]]
  4. **Step P1.4 — Run Stage B (One-Use Prospective Lighter Holdout via Production Scored Runner, Lines 227 & 232):**
     - **Only if Stage A validation passes** net of `5 bps` one-way cost: promote `src/btc-holdout-rehearsal.ts` into `src/btc-holdout-runner.ts` accepting an operator registry path, requiring verified `algory-lighter-btc-settlement-corroboration-v1`, verified `coverageQualified: true` depth projection, and an explicit operator custody attestation (`priorAccessVerified: true`), then executing `verifyBtcInputLineage` **outside** the SQLite lock, `admitHoldoutTrial` inside `BEGIN IMMEDIATE`, and `evaluateFrozenBtcTrial` + exclusive artifact seal after commit. [[claim:C-723582ef6459]] [[claim:C-64677058ab85]]
- **When to stop in P1 (Critical Decision Gate!):**
  - **STOP AT STAGE A & STAY FLAT ($0 further cloud spend)** if **none** of the 3 pre-registered causal rules clears both `flat` and `exposure-matched` benchmarks (`p <= 0.05` multiplicity-adjusted, `drawdown <= cap`) at `>= 5 bps` one-way friction on 2021–2023 development OR on the single one-use 2024–2025 validation opening! Do **not** grid-search lookbacks (`18h`, `36h`, etc.) on spent validation data. If directional BTC timing shows zero robust after-cost edge, **permanently pivot or conclude ALGORY as an execution/risk research terminal with Stay-Flat verdict** (or test a market-neutral funding-carry / cross-venue basis hypothesis on fresh unpeeked data only if separately scoped). [[claim:C-77da9e018b5b]] [[claim:C-857cf0523871]]
  - **STOP AT STAGE B & STAY FLAT** if prospective Lighter execution slippage (`p95`) exceeds the Stage A survival cost bound, if fill completeness falls below `90%`, or if any mandatory stress veto (`higher-latency`, `plus-fee`, `top-level-depth` drawdown/execution guard) fails.

---

### Phase P2 — Strict forward paper (1/6 checked; 5 open incl. 1 gate)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 237 (pending):* Run evaluated candidate and `Paper` on same qualified policy and venue inputs; prove orders, costs, and liquidity stay reconciled across restarts, data gaps, and funding boundaries.
  - *Line 238 (pending):* Strict promotion manifest for the single candidate; fixed release hash; feed acceptance passed.
  - *Line 239 (pending):* Forward paper through `Paper.submit`, including no-trade periods, outages, and open positions.
  - *Line 240 (pending):* BTC Fleet deployment card with strategy version/evidence, session controls, decision reasons, order/fill reconciliation, exposure/protective state, and expiry/halt status.
  - *Line 241 (gate):* Results fall inside pre-registered band, candidate fills reconcile with recorded captures, and zero material unexplained divergence.
- **Carbon 4 code audit findings:**
  1. **`Paper.prepare` (`agentOpen`) & `FleetManager.rebuildOpenNotional` cost-basis bug (`src/paper.ts`, `src/fleet.ts`):** Subtracting exit `quoteMicros` instead of proportional entry cost basis drives `agentOpen` negative after winning longs / losing shorts and leaks permanent phantom `openNotional` in `FleetManager` after losing longs! [[claim:C-a69513d1b83d]]
  2. **Permissive fallback hazard (`src/promotion.ts`):** When `research/promotions.json` is absent, `loadPromotionGate` defaults to `PromotionMode = 'unverified'` (`allows() === true`)! As noted in `KIRO_ROADMAP_EXECUTION.md`, a strict BTC forward-paper slot must **never** fall back to `unverified`; missing/expired/malformed manifest must disarm to parked/refusing!
  3. **Mark & liquidity alignment (`src/paper.ts`):** `Paper` marks held positions at `stats.mark` (`15 s` freshness) while `evaluateBtcExecution` marks at `bestBid` (`5 s` freshness), and `paper_liquidity` (`src/paper.ts:53`) never replenishes cleared price ticks! [[claim:C-baee89306edf]] [[claim:C-a69513d1b83d]]
- **How to build & follow step-by-step:**
  1. **Step P2.1 — Fix `openNotional` accounting in `src/paper.ts` and `src/fleet.ts`:** Derive per-actor / per-bot open notional directly from held base atoms × average entry cost basis (analogous to `paperBalance`'s `closingBasis = q === held ? p.basis : p.basis * q / held` in `src/paper-ledger.ts:127`), asserting `openNotional === 0n` whenever held base atoms equal `0n`! [[claim:C-a69513d1b83d]]
  2. **Step P2.2 — Add book-cleared replenishment to `paper_liquidity` (`src/paper.ts`):** Whenever `LighterStream` or `observe()` records `bids[0].price > p` (for `buy:p`) or `asks[0].price < p` (for `sell:p`), delete stale `paper_liquidity` rows crossed by the opposite book side inside the observation transaction, matching `evaluateBtcExecution` `v4`! [[claim:C-baee89306edf]]
  3. **Step P2.3 — Emit non-synthetic candidate parity evidence (`src/paper-parity-candidate.ts`):** Notice `docs/PAPER_RELEASE_MANIFEST.md` blocks `algory.paper-parity.fixture-run.v1` and `algory.paper-parity.report.v1` by design! Build `scripts/verify-candidate-paper-parity.ts` emitting `algory.btc-candidate-paper-parity.v1` binding `marketId: 1`, `candidateArtifactSha256`, `configId`, `producedAt`, `unexplained: 0`, `unknown: 0` by replaying the recorded archive of a multi-hour live-feed `Paper` session against `evaluateBtcExecution` `v4` (reconciling `bestBid` vs `stats.mark` explicitly).
  4. **Step P2.4 — Wire the strict single-candidate BTC slot in `FleetManager` & UI (`src/fleet.ts`, `src/web/`):**
     - Require a verified `algory-btc-paper-operator-approval-v1` + `algory.btc-paper-release.manifest.v1` to arm the BTC candidate slot (never `PromotionGate.unverified`!).
     - Render the BTC Fleet deployment card in `src/web/` displaying `releaseId`, `candidateArtifactSha256`, `expiresAt` countdown, live vs frozen slippage/funding/drawdown bands, and a one-click **Park & Flatten Paper** button.
  5. **Step P2.5 — Run the 30-day (`>= 30` effective observations) strict forward-paper window (`RELEASE_POLICY.minForwardDays = 30`):** Keep `DataEngine` archiving raw WebSocket frames alongside `Paper.submit` and `PaperFunding.refresh`, and run nightly `verify-candidate-paper-parity.ts` checks.
- **How to verify:**
  ```sh
  bun test ./tests/paper.test.ts ./tests/paper-ledger.test.ts ./tests/paper-parity.test.ts ./tests/fleet.test.ts
  bun run scripts/paper-parity.ts --profile persistent-liquidity --format text
  ```
- **When to stop in P2:**
  - **IMMEDIATE PARK** if `unexplainedReconciliations > 0`, `unknownOrders > 0`, `paperBaselineHalt` or `paperLossHalt` triggers (`6%` daily equity drop or `$dailyLoss` cap in `src/paper.ts:135`), realized slippage exceeds the Stage A break-even bound after `>= 15` fills, or cumulative 30-day forward paper breaches the frozen drawdown bound. Do **not** advance to testnet/canary if P2 fails—diagnose whether failure is execution cost (revise sizing/order type on new data) or alpha decay (stop and stay flat).

---

### Phase P3 — Agent Workbench, evidence analyst, charts, and model accounting (7/14 checked; 7 open incl. 1 gate)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 251 (pending):* Connected workflow from BTC hypothesis -> evidence -> frozen spec -> deterministic backtest job -> independent review -> portfolio handoff with crash/cancel/retry recovery.
  - *Line 252 (pending):* Four specialist AI roles (`BTC Researcher`, `Strategy Designer`, `Independent Reviewer`, `Portfolio and Execution Adviser`) + deterministic `Backtest Worker`.
  - *Line 253 (pending):* First workflow release connecting Researcher + Independent Reviewer to backtest evidence with allowlist, timestamp bounds, typed citations, explicit unknowns.
  - *Line 256 (pending):* Link evidence chains and authorized reruns for real strategy versions to scored trial and qualified paper history.
  - *Line 257 (pending):* Lightweight Charts integration for candles, capture replay, signals, fills, equity, source/gap labels across Research Lab, Fleet, Strategy Journal, Portfolio & Risk, plus QuantStats report over qualified evidence.
  - *Line 258 (pending):* Configure real rate tiers and dispatch bounds for specialist roles; compare read-only analyst against deterministic Fleet brief.
  - *Line 259 (gate):* Every visible material numeric/causal claim carries valid evidence ID + value or explicit `Unknown`; answerable-question coverage tracked; analyst compared vs deterministic baseline with spend attributed.
- **Carbon 4 code audit findings & plan changes:**
  1. **1-Day Workbench Portability Fix (`research/workbench/src/workspace.ts:199`):** Instead of building a 1–2 week external export/import pipeline (`operations.md`), fix the root cause in `< 1` day! In `initWorkspace()`, insert `('workspace_id', workspaceId)` into `trials_meta` inside `trials.sqlite` (protected by immutable SQLite triggers just like `workbench_meta`), and in `Workspace.open()` check `trialsMeta.workspace_id === sentinel.workspaceId` plus `stat.nlink === 1n` instead of `stat.dev:stat.ino`! Then `cp -r` / `rsync` / `tar` backups across directories and machines open and verify natively while foreign `trials.sqlite` substitution remains 100% blocked! [[claim:C-592afe316c4e]] [[claim:C-90e7e83cc769]]
  2. **Close the `'unknown-answerable'` Evasion Loophole (`research/workbench/src/evidence-reader.ts`):** Move `'unknown-answerable'` out of `ACCEPTED` for mandatory Reviewer checklist fields (or require `answerableCoverage === 1.0` for `valid: true`), so an LLM Reviewer cannot rubber-stamp a bad backtest by claiming `unknown` on drawdown or trade count! Also bind `publishedAt` inside the hashed artifact envelope so store metadata timestamps cannot be altered without breaking `sha256`. [[claim:C-576ee09722c4]]
  3. **Generalize `AgentUsageLedger` (`src/agent-usage.ts:38,69,139`):** Replace hardcoded `'gemini'` and `tools === 0` with an allowlisted `provider` enum (`'gemini' | 'anthropic' | 'openai' | 'deterministic'`) and include `toolUsePromptTokenCount` in `prompt` billing (`prompt + toolPrompt - cached`) so multi-provider reviews and read-only `evidenceTools` calls work without throwing `'Invalid shadow usage ledger row'`! [[claim:C-6b5ae5fbd11d]] [[claim:C-7ec04ba467f3]]
  4. **Scope the 4 Specialist Roles Pragmatically:** Keep **all four roles disabled by default** until Stage A produces a candidate worth inspecting; connect `Researcher` + `Independent Reviewer` first behind the existing `rehearse-role` packet seam (`research/workbench/src/role-rehearsal.ts`), keeping `Strategy Designer` and `Portfolio Adviser` strictly proposal-only JSON generators that write into `ResearchTrials` attempt queues and **never** touch holdouts or orders. [[claim:C-c8fcca682194]]
  5. **Lightweight Charts & Cross-View Wiring (Line 257):** Implement Lightweight Charts v4 (`Apache-2.0`) in `src/web/` reading canonical JSON endpoints from `ResearchLab`, `Paper`, and `archive-audit` (`candles`, `gapMarkers` shaded grey where `markStatus === 'unknown'`, `signalMarkers`, `fillMarkers`, and `equityGrid`).
- **How to verify:**
  ```sh
  bun test ./research/workbench/test ./tests/agent-workbench-actions.test.ts ./tests/fleet-evidence-brief.test.ts
  bun node_modules/@playwright/test/cli.js test e2e/workbench-actions.pw.ts
  ```
- **When to stop in P3:**
  - **STOP PAID LLM ANALYST INTEGRATION** if on a 30-case blind planted-defect benchmark (extending Experiment E's 20 structured cases with 10 misleading free-text narratives) the LLM role has **any** false approval (`> 0%`), `< 95%` answerable-fact coverage, or adds zero true-defect catches beyond the `2.56 ms`, `$0` deterministic reviewer! Keep the `$0` deterministic reviewer as the permanent hard gate and use LLMs solely as optional human-triggered copilot summaries capped at `$1/day` (`dailyMicros = 1_000_000`). [[claim:C-c8fcca682194]] [[claim:C-bff3f54c906f]]

---

### Phase P4 — Shadow veto, volatility filter, and challenger loop (0/4 checked; 4 open incl. 1 gate & 1 optional)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 263 (pending):* 4a: rule + deterministic filter vs rule + model veto in shadow on paired windows, net of model cost and counting foregone winners.
  - *Line 264 (pending):* 4b: challenger loop, only after a qualified champion exists (all attempts recorded, forward windows frozen before start, one-use holdout, challenger budget, no deploy/risk authority).
  - *Line 269 (pending, optional):* Additional funding/flow/liquidity skills, point-in-time context providers, forecast challengers (`TimesFM`, EWMA), bounded exploration packages.
  - *Line 270 (gate):* `"Unmeasurable"` is an acceptable result; champion kept unless challenger passes.
- **Carbon 4 code audit findings:**
  1. **Deterministic 24-hour crash in `exportShadowModelCosts` (`src/agent-usage.ts:58` + `src/btc-shadow-veto.ts:74`):** Throws whenever `Date.parse(to) - Date.parse(from) > 86_400_000` (`24 h`), whereas `btc-hourly-breakout-draft` has a `> 25 h` initial warmup gap from `frozenAt` and an `82.84 h` historical mean gap between signals! Also `attempts.length === 0` returns `costMicros: null` (`unmeasurable`) instead of `"0"`, and `deterministic === 'block' && model === 'allow'` permits non-veto overrides! [[claim:C-576ee09722c4]]
  2. **Weak legacy gates (`src/agent-promotion.ts`, `research/conformal_calibration.py`):** `AgentPromotion` promotes on `55/100` hit rate (`p = 0.184`, negative expectancy possible), and `conformal_calibration.py` evaluates coverage in-sample without a split! [[claim:C-975e5ba83603]]
  3. **Volatility forecast lag (`Experiment F`):** `12 h`-half-life EWMA beats `48 h` MA on switching QLIKE (`0.652` vs `0.823`, paired diff `-0.171`), but nominal 90% intervals cover only `63.3%` in the 12 hours after a volatility switch! [[claim:C-8d3299aff43e]]
- **How to build & follow step-by-step:**
  1. **Prerequisite:** Do **not** start P4 active evaluation until a deterministic P2 champion has passed 30 days of strict forward paper!
  2. **Step P4.1 — Repair `src/agent-usage.ts`, `src/btc-shadow-veto.ts`, `src/agent-promotion.ts`, and `research/conformal_calibration.py`:**
     - Raise `exportShadowModelCosts` max span from `86_400_000` (`24 h`) to `32 * 86_400_000` (`32 days`, bounded by `LIMIT 10001`), and return `costMicros: "0"` when `attempts.length === 0 && unpriced === 0`!
     - In `compareBtcShadowVeto`, reject `deterministic === 'block' && model === 'allow'` when running in strict veto mode (`vetoOnly: true`), and include trailing model spend from the last `pair.decidedAt` through `asOf`! [[claim:C-576ee09722c4]]
     - Retire `AgentPromotion`'s `55/100` hit-rate unlock in favor of `compareBtcShadowVeto` + paired bootstrap positive net incremental PnL (`incrementalNetPnlMicros` 95% lower bound `> 0` across `>= 30` disagreements), and enforce chronological calibration/evaluation splits in `conformal_calibration.py`! [[claim:C-975e5ba83603]]
  3. **Step P4.2 — Test Cheap Causal Baselines First (`12h` EWMA Volatility Veto/Sizing vs No-Veto):** Before calling any LLM or loading `TimesFM 2.5` (`200M` Apache-2.0 checkpoint—only on strictly post-checkpoint-cutoff prospective timestamps!), run the `12h` EWMA variance forecast + out-of-sample split-conformal upper quantile as the `deterministic` filter in `compareBtcShadowVeto`. [[claim:C-8d3299aff43e]]
  4. **Step P4.3 — Bounded Challenger Loop (Line 264):** Cap challenger proposals at `<= 2` pre-registered challengers per 30-day forward window in `ResearchTrials`, scored on the identical `Paper` depth stream in read-only shadow mode.
- **When to stop in P4:**
  - If `< 30` veto disagreements accumulate over 60 days (`status: 'unmeasurable'`), or if `incrementalNetPnlMicros` net of provider token spend fails to clear `0` at the 95% paired bootstrap lower bound, **stop the veto/challenger experiment and keep the un-vetoed deterministic champion unchanged**. Never stack complexity that adds zero net dollars after foregone winners! [[claim:C-8d3299aff43e]] [[claim:C-576ee09722c4]]

---

### Phase P5 — Operator-approved versions and rollback (1/4 checked; 3 open)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 275 (pending):* Versioned champion artifact with explicit Ed25519 operator approval, key enrollment, candidate qualification, and production slot authorization.
  - *Line 276 (pending):* One-action rollback with audit record; park when predecessor expired; authenticated activation and production slot integration.
  - *Line 277 (pending):* Operator release record with decision evidence, scope, allowed settings, activation history, and risk boundaries; recoverable failed activation/rollback; single active champion slot.
- **Carbon 4 code audit findings:**
  1. **Mandatory 9-to-16-Day Disarm Gap (`src/paper-release-manifest.ts:19`):** `RELEASE_POLICY` sets `minForwardDays: 30`, `maxValidityDays: 14`, and `maxForwardAgeAtUseDays: 21`, while forbidding overlapping `forward` windows across consecutive releases (`reuse` block code)! Consequently, release `r2` cannot qualify until 30 fresh forward days pass—at least 16 days after `r1`'s 14-day validity expired (`30 - 21 = 9` days even if forward age governed)—guaranteeing a forced operational blackout between every release and forcing `assessPaperReleaseRollback` (`src/paper-release-rollback.ts:25`) to **always** return `disposition: 'park'` (`predecessor-expired`)! [[claim:C-576ee09722c4]] [[claim:C-7ec04ba467f3]]
  2. **Irreversible Downward Risk-Limit Ratchet (`src/paper-release-manifest.ts`):** Requiring `limits <= measured.maxObserved*` AND `limits <= previous.limits` shrinks USD notional caps permanently whenever BTC's dollar price dips 10% across windows and blocks manifest issuance (`maxObservedLeverage = 0`) on calm zero-trade 30-day windows! [[claim:C-576ee09722c4]]
- **How to build & follow step-by-step:**
  1. **Step P5.1 — Fix Renewal Continuity and Static Envelope Caps in `src/paper-release-manifest.ts`:**
     - Distinguish **candidate upgrade** (`candidate.configId !== previous.candidate.configId`, which requires a fresh 30-day forward window) from **same-candidate validity renewal** (`candidate.configId === previous.candidate.configId && candidate.artifactSha256 === previous.candidate.artifactSha256`, which accepts a rolling 30-day continuous forward window overlapping `previous` with zero risk breaches), OR extend `maxValidityDays` to `35` days so `r2` can qualify while `r1` has `5` days of active rollback validity remaining!
     - Change `measured` check from `limits <= measured.maxObserved*` (which forces limits down!) to **`measured.maxObserved* <= limits`** (proving forward paper **obeyed** the declared limits, even if 0 trades occurred or BTC's USD price fell!), while still requiring an explicit `intent: 'approve-limit-increase'` operator signature field to raise `limits` above `previous.limits`! [[claim:C-576ee09722c4]]
  2. **Step P5.2 — Build Single-Slot SQLite Release Table & Offline Key Enrollment (`src/release-slot.ts`):**
     - Store pinned operator Ed25519 public key (`operatorId`, `publicKeyDer`, `publicKeySha256`) in a root-owned read-only config file outside SQLite (`config/operator-keys.json`, verified by SHA-256 at startup) so SQLite compromise alone cannot enroll a rogue signer!
     - Create SQLite table `release_slot_state (slot_id TEXT PRIMARY KEY CHECK (slot_id = 'btc-perp-1'), state TEXT CHECK (state IN ('parked','active')), manifest_sha256 TEXT, approval_sha256 TEXT, expires_at TEXT, updated_at TEXT)` plus append-only `release_activation_log` protected by `BEFORE UPDATE/DELETE` triggers.
     - On startup, every tick, and before every order intent: if `state !== 'active'`, `Date.now() >= Date.parse(expires_at)`, or `verifyPaperOperatorApproval` fails, **atomically transition to `'parked'` in `BEGIN IMMEDIATE`** (never falling back to `PromotionGate.unverified`!).
     - Wire CLI `scripts/release-slot.ts enroll | activate | rollback | park` and test SIGKILL mid-activation and mid-rollback.
- **How to verify:**
  ```sh
  bun test ./tests/paper-release-manifest.test.ts ./tests/paper-release-rollback.test.ts
  ```
- **When to stop in P5:** Any signature mismatch, expired `expiresAt`, chain-head fork, or unverified artifact hash **immediately parks the slot** (`state = 'parked'`, opens blocked, `reduceOnly` closes permitted). Never auto-renew an approval without an offline human Ed25519 signature.

---

### Phase P6 — Operations, off-machine recovery, official signer, and isolated Lighter testnet drills (0/6 checked; 6 open incl. 1 gate)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 281 (pending):* Off-machine backup with independent restore drill, watchdog, and alert path.
  - *Line 282 (pending):* Official signer verification and isolated Lighter testnet integration (`chainId = 300`), scoped credentials, session controls, fresh account economics, authenticated order/fill/position reconciliation.
  - *Line 283 (pending):* Account-wide exposure, leverage, loss, drawdown, and order-rate limits with pending-order reservations; venue-native `reduceOnly`, independent halt/flatten, fail-closed recovery.
  - *Line 284 (pending):* Ten venue and operator failure drills (restart during submission, unknown orders, duplicates, partial fills, cancel/fill races, disconnects, rate limits, stale data, rejected protection, power loss, failed flatten).
  - *Line 285 (pending):* Deployment security/supervision, encrypted backups, isolated execution resources, secret redaction, authenticated remote access, independent monitoring, incident runbooks, separate-host restore.
  - *Line 286 (gate):* All drills pass (venue-facing testnet follows viable research + explicit testnet authority).
- **Carbon 4 code audit findings:**
  1. **Synchronous Rejection Permanent Account Lockout (`src/testnet-execution-bridge.ts:37` + `src/execution-coordinator.ts:207`):** When `transport.submitIoc` returns `{ status: 'rejected' }` (`body.code !== 200`, e.g., IOC price collar missed or rate limit), `createLighterTestnetBridge` throws `'Testnet acceptance unresolved'`, causing `ExecutionCoordinator.submit()` to catch and latch `o.state = 'unknown'`! Because rejected `sendTx` calls never produce a `venueOrderId` or `txHash` on Lighter, `reconcileOrder()` can **never** clear `unknown`, permanently bricking the account (`'Unresolved unknown blocks opens'`)! [[claim:C-576ee09722c4]]
  2. **JavaScript `Number` Product-Notional Overflow (`src/execution-coordinator.ts:103,149`):** `notional = quantity * worstPrice` uses float64 `number` (`MAX_SAFE_INTEGER = 9.007e15`), overflowing on `$10,000` BTC orders whenever `size_decimals + price_decimals >= 12` (e.g., `8 + 4`). [[claim:C-576ee09722c4]]
  3. **Go/WASM Signer Enum & Scale Verification (`src/lighter-testnet-adapter.ts:154`):** `submitIoc` passes `orderType === 'market' ? 1 : 0` and `timeInForce = 0` to `SignCreateOrder`, and reads `size_decimals` / `price_decimals` rather than `supported_*_decimals`. [[claim:C-524754f5defc]] Verify those exact integer enum constants (`OrderTypeLimit`, `TimeInForceImmediateOrCancel`) offline against the pinned official Lighter SDK (`elliottech/lighter-python` `262d2f8e3160`, Apache-2.0) or official Go signer vectors before sending any testnet packet.
  4. **Whole-File Snapshot Memory Read (`docs/NEXT_STAGES.md`):** `verify-backup.ts` and `verify-terminal-restore.ts` read snapshot files into RAM to hash them; switch to streaming 4 MiB chunk hashing (`Bun.CryptoHasher.update(chunk)`) and encrypt off-host backups with `age` (`rclone` + `age` public-key encryption) so no secret key resides on the trading box to write encrypted backups. [[claim:C-de2c0cc8559a]]
- **How to build & execute P6 step-by-step:**
  1. **Step P6.1 — Repair `ExecutionCoordinator` and `testnet-execution-bridge.ts` Offline First:**
     - Convert `quantity`, `worstPrice`, `margin`, `reservedNotional`, `reservedMargin`, `maxNotional`, `maxTotalNotional`, `equity`, `available`, and `grossNotional` in `src/execution-coordinator.ts` to string-serialized `bigint` (or explicit integer micro-USDC after exact `floorDiv` decimal normalization `(BigInt(qtyAtoms) * BigInt(priceAtoms) * 1_000_000n) / 10n ** BigInt(sd + pd)`!). Normalizing reservations directly to **micro-USDC (`bigint`)** also eliminates the `mixed market product scales` hazard noted in `testnet-execution-bridge.ts`! [[claim:C-576ee09722c4]]
     - Extend `VenueSigningAdapter.send` return union to `{ accepted: true; transactionId: string } | { accepted: false; definitiveVenueRejection: true; code: number; reason: string }`. Map definitive venue rejections (`HTTP 200` with `body.code !== 200` where Lighter guarantees non-execution) atomically to `o.state = 'rejected'` with `reservedNotional = 0n, reservedMargin = 0n`, while keeping HTTP 5xx, network drops, and timeouts in `o.state = 'unknown'`! Add an authenticated `reconcileAbsentByNonce(snapshotWithHigherNextNonceAndZeroOpenOrder)` path so a timeout whose nonce was never consumed on-chain can also be safely resolved! [[claim:C-576ee09722c4]]
  2. **Step P6.2 — Offline Official Signer Vector Proof (Line 282a):** Pin exact WASM binary SHA-256 from Lighter's official release, run deterministic offline test vectors (known dummy key on chain `300`, exact `txType` and `txInfo` JSON field inspection verifying `TimeInForce == IOC`, `ReduceOnly == 1`, `MarketIndex == 1`, `ClientOrderIndex == nonce`), and refuse initialization if WASM SHA-256 differs.
  3. **Step P6.3 — Off-Machine Encrypted Backup, Separate-Host Restore & Dead-Man Watchdog (Lines 281, 285):**
     - Stream-hash `terminal.sqlite`, `research-trials.sqlite`, and the fixed Workbench directory (with `trials_meta.workspace_id`), encrypt with `age -r <operator-pubkey>`, push via `rclone`, and run `verify-terminal-restore.ts` + `Workspace.open({ readonly: true })` in a daily cron on a **separate monitoring host/container**. [[claim:C-90e7e83cc769]]
     - Run an **off-host dead-man heartbeat monitor** (polling signed `/api/health` over Tailscale/WireGuard mTLS) that pages Telegram + secondary webhook/email if the trading host stops heartbeating for `> 60 s` (since a crashed host cannot flush its own SQLite `alert-outbox.ts`!).
  4. **Step P6.4 — Execute All 10 Isolated Testnet Failure Drills (`chainId = 300`, Dedicated Scoped API Key `keyIndex >= 4`, Only After P2 Passes):**
     - Run a deterministic drill harness (`scripts/drill-lighter-testnet.ts`) against Lighter testnet (`https://testnet.zklighter.elliot.ai`) with a dedicated testnet subaccount, requiring signed before/after snapshots for all ten required scenarios:
       1) `SIGKILL` while `state === 'submitting'`: require disarmed restart, order in `'unknown'`, opens blocked, and clean resolution via `reconcileAccount` plus venue order query;
       2) Ambiguous timeout (`AbortSignal` after send): require `'unknown'` latch with zero duplicate nonce resend and clean resolution via authenticated account/order poll;
       3) Duplicate `clientId` submission: require idempotent return of the existing `DurableOrder` with zero network packets;
       4) Partial IOC fill: require `filledQuantity < quantity`, IOC cancel of residual, and cumulative unique `fillId` rows in `oms_fills`;
       5) Cancel/fill race: require that terminal `filled` cannot regress to `canceled` and reservation clears once;
       6) WebSocket disconnect for `20 s`: require stale-feed guard to block opens immediately while `reduceOnly` flatten via REST/WS reconciliation remains available;
       7) HTTP 429 rate limit or `code !== 200` rejection: require clean transition without permanent lockout or retry storm [[claim:C-576ee09722c4]];
       8) Stale account snapshot (`> snapshotMaxAgeMs`): require `prepare` and `submit` refusal;
       9) Rejected `reduceOnly` protection (position already flat): require reconciliation without opening reverse exposure;
       10) Simulated power loss plus failed first flatten (price moved past `worstPrice` collar): require operator halt latch and bounded stepped-collar `reduceOnly` flatten retry to close exposure to `0`, verified by a fresh `TrustedAccountSnapshot`.
- **When to stop in P6:** Keep testnet and mainnet locked if any of the ten drills leaves an unrecoverable `unknown` state [[claim:C-576ee09722c4]], writes a secret into logs or SQLite, flips a `reduceOnly` order through zero, or fails separate-host restore verification [[claim:C-90e7e83cc769]].

---

### Phase P7 — Gated funded canary (0/2 checked; 2 open incl. 1 gate)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 291 (gate):* Passing forward economics (P2), completed operations and testnet gates (P6), and explicit operator authority with a declared, bounded loss and purpose.
  - *Line 292 (pending):* One bounded BTC live pilot with operator-approved mandate, version, size, loss limit, monitoring, and stop conditions; reconcile actual orders, fills, fees, funding, and account state; measure gap from paper and enforce stop conditions.
- **Carbon 4 code audit note:** `ExecutionCoordinator` (`src/execution-coordinator.ts:62`) and `LighterTestnetAdapter` (`src/lighter-testnet-adapter.ts:57`) explicitly enforce `if (!['fixture', 'testnet'].includes(binding.environment)) throw new Error('MAINNET/unsupported environment denied')`. [[claim:C-ae3be97947a0]] Keeping mainnet absent in P0–P6 is sound safety design. Only after P0 through P6 pass every gate should you add a separate `MainnetCanaryAdapter` (`chainId = 304`) gated behind both an offline Ed25519 `algory-btc-live-canary-mandate-v1` signature and hard-coded canary caps (`MAX_CANARY_NOTIONAL_USD = 100`, `MAX_CANARY_LOSS_USD = 25`, `MAX_LEVERAGE = 1`).
- **How to build & operate P7:**
  1. **Mandate & Capital Isolation:** Fund a dedicated Lighter mainnet subaccount with **only** the bounded canary capital (e.g., `$150 USDC`, `$100` max order notional = `~0.00100 BTC` >= `0.00007 BTC` `min_base_amount` and `>= $10` `min_quote_amount`, `1x` cash-collateralized, `$20` hard cumulative loss latch). [[claim:C-d2c7cd60c86e]] Use a scoped API key (`keyIndex >= 4`) with **withdrawal permissions cryptographically disabled** (L1 wallet key kept offline in cold storage, never on the trading host).
  2. **Parallel Shadow Paper Twin:** Run `Paper` in parallel on the exact same live WebSocket feed and candidate decisions so every live mainnet intent has a paired `Paper` counterfactual fill, fee, and hourly funding record.
  3. **Automated Reconciliation Loop (every 60s and after every fill/hour):** Reconcile live Lighter `/api/v1/account`, fills, and `/api/v1/positionFunding` against `ExecutionCoordinator` + ledger to `1` base atom (`0.00001 BTC`) and `1` micro-USDC (`$0.000001`), logging live-minus-paper implementation shortfall in bps.
- **When to stop in P7 (Automatic Latched Kill-Switches):**
  - **HALT & FLATTEN IMMEDIATELY (`reduceOnly` IOC + revoke session)** if **any** of the following triggers:
    1) Cumulative net realized + unrealized drawdown from canary peak reaches the signed mandate loss cap (e.g., `$20` / `-13.3%`, well before any margin risk at `1x`);
    2) Any single unexplained balance, position, or funding discrepancy `> $0.05` (`50,000` micros) or any `'unknown'` order unresolved for `> 30 s`;
    3) Mean live-minus-paper one-way slippage across `>= 10` live fills exceeds `+3.0 bps` above the P2 paper estimate or pushes projected net expectancy negative;
    4) Account fee tier / Standard 0 bps IOC routing changes upstream on Lighter without operator re-approval;
    5) Off-host watchdog loses heartbeat for `> 60 s`.
  - **Canary Graduation Criterion (Minimum 30 Days & `>= 20` Live Fills):** Advance to P8 **only** if zero kill-switches fired, 100% of orders/fills/funding reconciled cleanly, live-vs-paper slippage stayed within the Stage A stress budget, and net live + shadow tracking falls inside the frozen P1/P2 confidence band.

---

### Phase P8 — Staged scaling and long-term adaptive supervision (0/2 checked; 2 open incl. 1 gate — Roadmap Completion)

- **Open items (`BTC_ROADMAP.md`):**
  - *Line 296 (gate):* Repeated prospective evidence within a declared mandate, measured costs and capacity, and no unresolved incidents; each increase revalidated.
  - *Line 297 (pending):* Measure slippage, capacity, drawdown, and reliability at each approved size; review champion decay and challenger results; keep degradation, halt, and rollback paths exercisable; any expansion beyond Lighter BTC needs separate venue, strategy, and evidence qualification.
- **How to build & follow P8 to complete the entire roadmap:**
  1. **Geometric Size Ladder with Per-Rung Depth & Impact Gates:** Scale notional in discrete operator-signed rungs—e.g., **Rung 1:** `$100` (P7 canary) -> **Rung 2:** `$500` -> **Rung 3:** `$2,000` -> **Rung 4:** `$5,000` -> **Rung 5:** `$10,000+`—never more than `2.5x–5x` per step, keeping leverage at `1x` (or `<= 2x` with hard liquidation distance `> 45%`).
  2. **Pre-Rung Capacity Proof (`measureBtcDisplayedCosts` + Realized Impact Curve):** Before signing Rung `k+1`, run `measureBtcDisplayedCosts` across the preceding 30 days of archived Lighter market 1 books at the proposed `orderQuantity_{k+1}` **plus** fit realized slippage vs book depth from Rung `k` fills. Refuse Rung `k+1` if `p95` depth-walked one-way cost at `orderQuantity_{k+1}` exceeds `50%` of the strategy's historical gross edge per trade! (If IOC size begins walking multiple ticks, split execution into bounded child IOC slices or cap strategy capacity at Rung `k`.) [[claim:C-56979ef0ba13]] [[claim:C-c715127d0146]]
  3. **Minimum Dwell Time & Non-Overlapping Evidence per Rung:** Require `>= 30` calendar days and `>= 15` round-trip fills (or `>= 720` reconciled hours with `0` operational incidents and live-vs-paper shortfall `<= 2 bps`) at Rung `k` before signing the `algory-btc-live-mandate` for Rung `k+1`. Never count sub-slices of one 30-day run as multiple rungs!
  4. **Continuous Champion Decay Monitor (CUSUM / Rolling Drawdown Brake) & Monthly Rollback Drill:**
     - Track rolling 90-day post-cost excess return vs the **exposure-matched benchmark** (`w_bar * fundedLong + (1 - w_bar) * flat`) and peak-to-trough equity drawdown.
     - Run a scheduled monthly **live park-and-resume drill** while flat (verifying one-click operator park, alert delivery, and clean backup restore) so rollback and halt paths never bit-rot.
  5. **Expansion Beyond Lighter BTC (Second Strategy or Second Venue):** Treat a new strategy (e.g., daily trend or volatility-targeted carry) or a new venue (e.g., Hyperliquid or Binance perp where legally eligible) as a **brand-new P0 -> P7 pipeline**: verify data/API terms, build an isolated venue adapter behind `ExecutionCoordinator`, run Stage A multi-year falsification, corroborate venue-specific funding/fees/precision, pass 30-day P2 paper parity, pass all 10 P6 testnet drills, and start at a `$100` P7 canary.
- **When to stop or scale down in P8:**
  - **Step Down One Rung (`k -> k-1`)** if realized `p95` slippage at Rung `k` exceeds the pre-rung forecast by `> 2 bps` over `10` fills.
  - **Park Champion to Flat (`Rung -> $0`, Paper-Only Monitoring)** if rolling 90-day post-cost excess Sharpe vs the exposure-matched benchmark drops below `-0.5`, if live drawdown reaches `75%` of the historical maximum drawdown bound, or if a pre-registered P4 challenger beats the decaying champion on a sealed forward window (in which case the challenger still enters via P5 approval at Rung 1/2, never inheriting Rung 5 size untested!).

---

## 4. Master execution order, effort budget, and fast-fail timeline

Follow this exact wave order so you spend **zero** cloud/venue effort if the strategy has no historical edge, and **zero** testnet/ops effort until forward paper proves execution parity:

| Wave | Roadmap scope | Concrete deliverables | Effort (1 eng) | Gate / Fast-Fail Stop Condition |
| --- | --- | --- | --- | --- |
| **Wave 1 (Days 1–3)** | P0b, P1 plumbing, P3 portability | Merge `carbon4-critical-fixes.patch`; fix `btc-execution-evaluator.ts` (`v4`: replenishment, `$10` `minQuoteAmount`, `<= 90%` sizing cap, post-warmup `fundedLong` start); upgrade `btc_trial_statistics.py` (exposure-matched benchmark + `>= 25` trade floor + attempt multiplicity); fix Workbench `trials_meta.workspace_id` copy bug (`< 1 d`). [[claim:C-64677058ab85]] [[claim:C-90e7e83cc769]] | `3–4 days` (`$0` compute) | All unit/integration suites green; `18` observer pins untouched; byte-copy Workbench restore passes. |
| **Wave 2 (Days 4–5)** | **Stage A Statistical Falsification Gate** (P1 historical screen) | Freeze the `<= 3` pre-declared causal rules in `ResearchTrials`; score `2021–2023` development (`26,280 h`) under `2/5/10 bps` costs + funding sensitivity; test at most `1` survivor once on locked `2024–2025` validation (`17,544 h`) + 90d Lighter screen. [[claim:C-ad720ce9d251]] [[claim:C-857cf0523871]] | `1.5–2 days` (`$0` compute) | **PRIMARY FAST-FAIL GATE:** If no rule beats flat + exposure-matched benchmarks net of `5 bps` one-way friction on `2024–2025` validation, **STOP HERE & STAY FLAT**. Zero weeks wasted on captures or ops! |
| **Wave 3 (Days 6–9)** | P0a, P0c venue & capture qualification | Inspect completed Azure 25h probe; fix `LighterStream.tick()` 5s `market_stats` disconnect (`CD-04`) + refresh 24h acceptance witness; corroborate `>= 48 h` of operator `positionFunding` in `algory-lighter-btc-settlement-corroboration-v1`; collect `72 h–14 d` continuous Lighter depth for **Stage B** one-use prospective execution holdout. [[claim:C-4985bcf054e2]] [[claim:C-61cf2ad5a261]] | `3–4 days` eng + `3–14 d` wall capture | **STOP & STAY FLAT** if Lighter slippage (`p95`) or account funding breaks the Wave 2 cost bound or if Stage B stress vetoes fail. |
| **Wave 4 (Weeks 3–7)** | P2 strict forward paper + P5 release slot + P3 charts/reviewer | Fix `Paper`/`Fleet` cost-basis `openNotional` (`CD-07`) and `paper_liquidity` replenishment; fix P5 renewal overlap & limit ratchet (`CD-11`); wire single-slot Ed25519 arm/park + Lightweight Charts + strict deterministic Reviewer (`'unknown-answerable'` rejected); run **30-day forward paper** with nightly parity checks. [[claim:C-a69513d1b83d]] [[claim:C-576ee09722c4]] | `5–7 days` eng + `30 d` wall paper | **PARK & STAY FLAT** if 30-day forward paper has unexplained fill/funding divergence, breaches drawdown, or shows realized cost > gross edge. |
| **Wave 5 (Weeks 8–9)** | P6 off-host backup, WASM signer, & 10 testnet drills (+ optional P4 shadow veto) | Fix `ExecutionCoordinator` `bigint` notional + synchronous rejection handling (`CD-12`); verify official Lighter Go/WASM vectors offline; deploy `age`+`rclone` off-host restore cron + external dead-man alert; pass all 10 chain-300 testnet drills; optionally shadow-test `12h` EWMA volatility veto (`CD-08` fixed). [[claim:C-576ee09722c4]] [[claim:C-8d3299aff43e]] | `5–8 days` eng | **LOCKED** until `10/10` testnet drills, clean-host restore, and external dead-man paging pass with zero stuck `unknown` orders. |
| **Wave 6 (Week 10+)** | P7 `$100` live canary -> P8 staged scaling rungs | Run 30-day `$100` (`1x`) Lighter mainnet canary alongside shadow `Paper` twin under `$20` loss latch; graduate across operator-signed rungs (`$100 -> $500 -> $2k -> $5k -> $10k`) with `>= 30 d` dwell, depth-impact checks, monthly park drills, and rolling 90-day decay brake. | `2–3 days` eng + `30 d/rung` | **AUTOMATIC HALT & FLATTEN** on mandate loss cap, `> $0.05` reconciliation drift, slippage breach, or rolling 90d edge decay. |

Table: End-to-end execution waves, engineering effort, and fast-fail stop gates from current commit `1429675713a9afb08bd8ed291252715b0875d5ca` through full P0–P8 completion. [[claim:C-263d6270dfc7]] [[claim:C-bef226ad4d67]]

---

## 5. Reproducibility and companion artifacts

All Carbon 4 code-contract reproducers, calibrated Monte Carlo simulations, blind pre-read math checks, and clean-tree patch regression tests run deterministically offline on CPU without mutating `algory-direction-review/upstream`:

```sh
python -B algory-direction-review/experiments/carbon4/run_discriminators.py --out /tmp/c4-check.json
cmp /tmp/c4-check.json algory-direction-review/experiments/carbon4/run-1.json
python -B algory-direction-review/experiments/carbon4/verify_blind_math.py
git -C algory-direction-review/upstream apply --check ../carbon4-critical-fixes.patch
```

Inspect:
- [[file:algory-direction-review/carbon4-critical-fixes.patch:Verified 8-file Carbon 4 critical fixes patch]] (`58/58` tests passed, zero observer pins modified) [[claim:C-64677058ab85]]
- [[file:algory-direction-review/carbon4-independent-review.md:Context-blind Carbon 4 comparison report]] and [[file:algory-direction-review/experiments/carbon4/blind-preread.md:sealed blind pre-read]] [[claim:C-857cf0523871]]
- [[file:algory-direction-review/experiments/carbon4/run-1.json:Calibrated Carbon 4 discriminator output]] (`SHA-256: 512daa303e6beed9d8f314b7f10faeecb7f75547fd05fda88e2a3f10b4cb8648`) [[claim:C-fb3bb0359550]]
- [[file:algory-direction-review/roadmap-delta.md:Line-by-line P0–P8 open-item disposition ledger]] and [[file:algory-direction-review/review.md:Updated executive direction review]]
