# BTC roadmap and status backlog

Last updated 2026-12-03 IST. Scope: the Lighter BTC perpetual (market ID 1), paper first, toward an operator-approved finished product. ALGORY is the terminal and the only owner of order intent, ledger, risk and release, with one execution path. A valid outcome at every gate is "reject, stay flat". Profit, sustained feed acceptance and funding corroboration each require evidence.

The [upstream reuse decisions](UPSTREAM_REUSE.md) record which components to adopt, the evidence needed for each integration, and the Windows statistics, reporting and workflow restart probes.

For account transfer, start with the [continuation handoff](CONTINUE_ALGORY.md). The local checklist has 41 of 83 P0–P8 entries checked and 42 open, including 8 gates and 2 optional entries. The first strategy holdout and forward paper are still ahead.

Status qualifiers used below:

- **source** — implemented in the repository.
- **verified** — the stated check was run and its result recorded.
- **pending** — not done.
- **gate** — evidence required before the applicable run, promotion or release. Independent implementation and fixture testing can proceed in parallel.

## Current verdict

- **Screening input: ready.** A sealed, independently verified bundle of 90 completed UTC days of public BTC 5-minute venue candles exists (P0c screening lane). It is screening input only.
- **Feed acceptance: passed.** The Azure 24-hour BTC market-1 observation completed December 2 at 17:51:31 IST. The independent inspector reported 99.6531797% healthy with zero sequence gaps or recording failures. [Azure evidence](CLOUD_ACCEPTANCE.md#azure-student-subscription)
- **Strategy and forward evidence: pending.** The operator selected Standard, and the BTC evaluator and offline release verifier use the published regular IOC schedule. The candidate still needs a frozen protocol, qualified continuous execution history and verified funding before scoring.

December 3 Windows watchdog verification completed with 787 passing tests, one Unix-only signal fixture skipped and zero failures. PowerShell 7 displayed both the active watch and the independently reproduced overnight failure. The earlier holdout rehearsals used the real Python worker, all 16 browser checks passed, and the production build passed. Typecheck passed, and all 18 source hashes from the retained Azure verification still match the checkout.

December 3 release rollback and capture follow-through finished with 793 passing tests, one Unix-only signal fixture skipped and zero failures. Typecheck, the production build, and both Research Lab browser checks passed. The Windows retry independently replayed all 142,785 accepted frames and reproduced its failed continuity verdict. [Rollback rehearsal](PAPER_RELEASE_MANIFEST.md#rollback-planning-and-recovery-rehearsal) · [BTC data verdict](BTC_DATA_VERDICT.md)

## Work that can proceed during feed acceptance

The completed Azure observation supplies one P0 evidence gate for Lighter BTC. While execution coverage and funding are being qualified, P1 runner development, P2 paper wiring with fixtures, P3 workflow implementation, and offline P5–P6 preparation can advance.

| Workstream | Can build and verify now | Activation or release dependency |
|---|---|---|
| Data and observation | Public read-only archive acquisition, hash and continuity audits, funding and fee evidence preparation, and replay fixtures. | Sustained acceptance comes from an independently inspected completed report. Continuous execution history needs its own archive coverage check. |
| BTC evaluator and paper | Causal completed bars, latency-aware fills, time-aligned funding, paper/replay reconciliation, benchmarks, cost sensitivity, uncertainty and reports on synthetic fixtures. Implement the holdout entry point and forward-paper gates against isolated stores. | Under the current P1 plan, actual scoring requires eligible candidate, frozen protocol, tier-bound costs and the P0 evidence gates. Strict forward paper additionally requires the qualified holdout result and release manifest. |
| Agent Workbench and terminal | Task graph, receipts and artifacts, restart and duplicate handling, scoped evidence tools, model accounting, chart markers, reports, promotion and rollback flow fixtures. | Use qualified evidence for numeric claims and actual evaluation. Shadow veto requires comparable windows. Challenger evaluation follows a qualified champion. |
| Operations and testnet | Offline signer vectors, connector fixtures, synthetic reconciliation/failure drills, backup and restore verification, independent monitoring integration and runbooks. | Venue-facing testnet drills require qualified research and explicit testnet configuration and authority. Funded promotion requires completed operational and economic gates. |

Develop against isolated fixtures, databases and dependency workspaces. The active observer hashes the files in `acceptanceSourceFiles` at its start and end, including `package.json`, `bun.lock`, feed code and shared paper math. Use a separate checkout for changes to those files or installs that rewrite the lockfile. Protect the active observer, evidence directory and workstation from restarts, sleep and resource contention. Finalize acceptance from the published report and independent inspector. If the run fails, retain its evidence, identify the measured failure and repeat the required observation after correcting the cause. Independent development can continue.

## Feature inventory

### Already owned (source, before this increment)

- [x] **source** Public Lighter feed with sequence/staleness checks, bounded evidence ring and rolling captures (`src/lighter-stream.ts`, `src/lighter-book.ts`, `src/lighter-evidence.ts`).
- [x] **source** Durable capture archive with raw-file digests and detached manifests (`src/data-engine.ts`); backup snapshots and readback manifests (`src/backup.ts`, `src/backup-verification.ts`).
- [x] **source** Paper account: `Paper.submit` is the only paper ledger writer; depth-walked IOC matching (`matchIOC`), reservations, restart reconciliation, protections, approximate liquidation (`src/paper*.ts`).
- [x] **source** Modeled hourly funding from public history; venue corroboration not implemented (`src/paper-funding.ts`, `src/replay-funding.ts`).
- [x] **source** Capture replay with monotonic arrival, depth, guards and fault cancellation, bounded to one capture of at most 2,000 frames (`src/backtest-replay.ts`); candle replay without funding cash flows (`src/backtest-klines.ts`).
- [x] **source** Research Lab jobs with retained inputs, engine/strategy identity and exact rerun, candles only (`src/research-jobs.ts`, `src/research-lab.ts`); CLI walk-forward, own-capture and SPA/StepM screens (`scripts/research-*.ts`, `research/spa_verify.py`).
- [x] **source** Promotion gate; with no `research/promotions.json` it runs in permissive `unverified` mode (`src/promotion.ts`).
- [x] **source** Deterministic paper fleet with feed guard, equity brake, session-only authorization and durable Why/history decision evidence (`src/fleet.ts`, `src/journal.ts`).
- [x] **source** AI shadow proposals with expiring contracts, quorum, outcome grading and an HTTP-attempt cap; the paper executor is unwired and token cost is not recorded (`src/agent-runtime.ts`).
- [x] **source** Alerts outbox and health checks (`src/alerts.ts`, `src/alert-outbox.ts`, `src/health.ts`).
- [x] **source** Isolated testnet coordinator, adapter and bridge, not wired to the server and without a real signer (`src/execution-coordinator.ts`, `src/lighter-testnet-adapter.ts`, `src/testnet-execution-bridge.ts`).
- [x] **source** Ten-workspace terminal UI (`src/web/`).

### This increment

- [x] **source** P0a read-only archive and eligibility audit (`src/archive-audit.ts`, `scripts/audit-archive.ts`, `tests/archive-audit.test.ts`).
- [x] **verified** Windows typecheck; focused audit tests 18/18; Bun suite 585/585 on the P0a-based tree (local run).
- [x] **source** P0b research trials registry, applied locally with its review fix. See [RESEARCH_TRIALS.md](RESEARCH_TRIALS.md).
- [x] **verified** Audit + registry tree: Windows typecheck; full Bun run 605 pass, 1 Windows SIGTERM-specific skip, 0 fail; browser suite 12 pass after the registry fix. Audit, registry and candle fixture suites combined: 48 pass, 1 Windows SIGTERM-specific skip, 0 fail.
- [x] **source** P0c bounded public BTC candle collector, including the optional raw `O/H/L/C` compatibility fix and its parser regression (`src/lighter-candles.ts`).
- [x] **verified** 90-day screening bundle sealed and independently verified (P0c below).
- [x] **verified** Previous increment (before the research candidate, acceptance witness and observation work): integrated all-source Windows run with the public funding exporter fix: 617 passed, 1 Windows Unix-SIGTERM fixture skipped, 0 failed, across 75 files. Full Windows typecheck passed.
- [x] **verified** Earlier integrated Windows checkpoint: 666 passed, one Unix SIGTERM
  fixture skipped, zero failures across 79 files. Typecheck, production build
  and all 12 desktop and mobile browser checks passed.
- [x] **source** Public funding exporter fix (`scripts/fetch-replay-funding.ts`): Lighter query bounds are exclusive, so the exporter requests padded bounds and trims the output to the inclusive requested UTC hours. Strict gap and finality validation is unchanged.
- [x] **verified** Public hourly funding exported for the screening span (P0c below). No strategy was scored and no order was sent.
- [x] **source** Draft research-only BTC rule and preregistration, unregistered and unscored ([BTC_PREREGISTRATION_DRAFT.md](BTC_PREREGISTRATION_DRAFT.md)); acceptance root witness ([LIGHTER_ACCEPTANCE_WITNESS.md](LIGHTER_ACCEPTANCE_WITNESS.md)).
- [x] **verified** Offline audits of locally frozen index snapshots. **Historical:** report sha256 `cdf6a045f5847adeadceced02c5db04091cc4b91fd4c2f3fb9e34ac31e8f98bd`. **Current:** report sha256 `5d39cef7a24d12eca73c31a0ba08427d5b61a524695864ca784b8c0a70b3a2c9`. The recorder is still running elsewhere, so each column describes its own snapshot only.

| Snapshot figure (BTC, market ID 1) | Earlier snapshot | Audit baseline | December 2 re-audit |
|---|---|---|---|
| Locally integrity-qualified captures | 1,277 | 1,487 | 3,158 |
| Refused | 0 | 0 | 3 |
| Book and stats both present, across disjoint periods | 26.92 h | 30.03 h | 65.92 h |
| Coverage gaps | 374 | 514 | 865 |
| Complete 1-minute buckets | 1,346 | 1,449 | 3,341 |
| Complete 5-minute buckets | 160 | 164 | 429 |
| Complete UTC 1-hour buckets | 0 | 0 | 2 |
| Longest contiguous complete 1-minute run | 79 | 79 | 108 |
| Registered strategies / bar-native eligible | 7 / 0 | 7 / 0 | 7 / 0 |

"Qualified" means local digest, manifest and replay checks passed. It is not independent or off-machine verification.

The December 2 re-audit is retained at `data/independent-audit-archive-20261202-185809.json`, canonical report digest `3bff80256cfe3e0711b27f3aba8ab451324a0f84440e5c0331d863a527c623a4`. It scanned 3,161 indexed captures through December 1 at 10:27 UTC. Three zero-byte-filled manifest sidecars failed JSON validation and were excluded. Their bytes remain intact. New writes flush before publication. At most one complete UTC hour appears in any one continuous run. No funding history was supplied to this audit. [Archive writing](DATA_ENGINE.md#integrity)

## Backlog

### P0a — Archive and eligibility audit

- [x] **source** Audit CLI and functions.
- [x] **verified** Focused tests and full Bun suite (local).
- [x] **verified** Snapshot audit with a not-ready verdict (figures above).
- [x] **verified** Re-run on a later frozen snapshot. Report `5d39cef7…b3a2c9` (audit baseline above) had no complete UTC hour bucket.
- [x] **verified** Re-audit after continuity improved from 79 to 108 complete minutes in one run. The December 2 report `3bff80256cfe3e0711b27f3aba8ab451324a0f84440e5c0331d863a527c623a4` records two complete UTC hours across disjoint runs. The prospective execution-coverage gate stays open.

### P0b — Shared research trials registry

- [x] **source** Registry and its review fix applied locally. See [RESEARCH_TRIALS.md](RESEARCH_TRIALS.md).
- [x] **verified** Local verification complete (figures in the inventory above). Existing Research Lab legacy records remain readable.
- [x] **source** Registry active for the scoring entrypoints in the normal app and CLI source:
  - Research Lab submissions, reruns and cache hits;
  - capture replay and the legacy HTTP backtest;
  - CLI walk-forward;
  - own-capture walk-forward;
  - the single-capture promotion screen.
- Scripts that only generate configurations (for example sweep attempt files) do not score and are not registry lanes.
- [x] **verified** No scored BTC trial has been started.
- [ ] **gate** The optional mechanics check (P0c) must write registry rows before any of its comparisons are scored, once it is implemented.

### P0c — Data: two separate lanes

The screening lane and the execution-evidence lane must not substitute for each other.

**Screening lane (longer history, venue-native BTC candles):**

- [x] **verified** Public endpoint spot check (manual, no credentials): BTC market 1 at 5 minutes returned the 12 expected rows in each of three one-hour windows 7, 30 and 90 UTC days back.
- [x] **source** Bounded collector and CLI with fixture tests (`src/lighter-candles.ts`, `scripts/fetch-lighter-btc-candles.ts`, `tests/lighter-candles.test.ts`). Operator instructions and caveats: [LIGHTER_CANDLES.md](LIGHTER_CANDLES.md).
- [x] **verified** Local review and verification of the collector change, including the optional raw-field fix. The first real collection failed closed on a row carrying the documented optional raw `O/H/L/C` fields and preserved its raw responses without `klines.json`. After the parser fix, a retry in a new directory sealed. The parser regression is kept in `tests/lighter-candles.test.ts`.
- [x] **verified** Acquisition of 90 completed UTC days, `[2026-08-30, 2026-11-28)`: status `sealed`, 52 public pages, 25,920 contiguous 5-minute candles, zero missing buckets.
  - Bundle digest `f85e19440c20fde31e565b33811b3e7ed3eb9e50350cdbf79655097d726ef2e1`.
  - Normalized klines digest `2ec8ff3ba133a22c4f66ed586df6daeff63228839d0e82d4c99ffed762c13b9a`.
- [x] **verified** Independent check: manifest and all 52 page hashes recomputed, normalized file hash recomputed, the dataset accepted by Research Lab input parsing, and exact bucket alignment confirmed. No scoring was run.
- Data acquisition is not a scored research trial and is not written to the registry as one. A pre-registered evaluation references the bundle digest when it eventually runs.
- [x] **verified** Checked Lighter's published access and API terms and recorded the local retention and redistribution scope for the candle data. [Venue terms](LIGHTER_CANDLES.md#venue-terms)
- [x] **source** Lane labeled screening only in the bundle caveats and docs. It cannot support execution, fill or funding claims.

**Execution-evidence lane (continuous qualified quote, depth and funding):**

- [ ] **pending** Lengthen continuous qualified BTC quote/depth runs. The December 2 re-audit found two complete UTC hour buckets in disjoint runs and a longest contiguous complete-minute run of 108 minutes. This is too short for the hourly rule's warmup and prospective evaluation.
  - The read-only archive CLI now checks a specified number of complete UTC hours in one locally verified run. A fixture crossing a UTC funding boundary shows why total complete hours and consecutive hours differ. [Capture continuity check](DATA_ENGINE.md#capture-continuity-check)
  - The isolated December 2 live recorder smoke reconciled all 1,693 accepted frames in one qualified capture. The separate UTC-hour probe `3e2978df-10f9-4290-87f5-aff490c9deb3` failed before its target after the wall/monotonic guard tripped. Disk replay recovered all 31,414 accepted frames. The tape shows two stats gaps and a gradual offset change approaching −1,000 ms. [Data verdict](BTC_DATA_VERDICT.md)
  - The overnight retry replayed 151,179 of 151,179 frames with zero clock breaks and failed the exact target after a reconnect. Extended capture and validation support the 25-hour warmup and first eligible close check. A synthetic 25-hour archive passed and split connections were refused. A scored window must also leave time for fills and satisfy the planned sample floor. [Extended continuity](DATA_ENGINE.md#extended-btc-continuity)
  - The December 4 Azure exact-hour run passed independent replay with all 96,260 frames matched and zero coverage gaps. A fresh 25-hour recording is running on that VM with an independent watchdog. Production warmup and decision-window qualification remain open. [Hour and extended run](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)
- [x] **verified** 24-hour feed acceptance run under the documented policy (`src/lighter-acceptance.ts`). Azure run `3a681b9a-ef3b-4c9f-b1cd-3525d9f0cb54` passed unchanged duration, health, clock and integrity limits. The exact report remains on the VM alongside the full run evidence. [Azure report](CLOUD_ACCEPTANCE.md#azure-student-subscription)
- [x] **source** Acceptance root witness: `scripts/accept-lighter.ts` retains a snapshot-rooted prefix of the connection root before rolling can evict it, instead of replaying unrooted ring successors. Thresholds unchanged. See [LIGHTER_ACCEPTANCE_WITNESS.md](LIGHTER_ACCEPTANCE_WITNESS.md).
- Earlier: the local read-only Windows preflight freshly reported Local CMOS Clock as the time source, unsynchronized strata and no verified recent sync, so BTC 24-hour acceptance was not started on this desktop. The existing cloud-run deferral and platform clock policy remain in force.
- **Earlier Windows observations.** A separate 24-hour BTC observation started
  after a verified current-source short pass and ended early. The verified Azure
  pass above supersedes this historical feed result. These runs scored no strategy.
  - Windows recovered external clock synchronization after operator action. The
    preflight was over budget immediately afterwards and passed after the clock settled.
  - Linux clock backend: matched upstream Chrony 4.3 source and real Chrony 4.8 output.
  - Windows corrected short observer, first attempt: start and end clock checks passed, healthy fraction 94.995% (below the 99% criterion), one stale-stats disconnect, root witness healthy, zero recording failures.
  - Ubuntu first sample: 84.969% healthy, three stale-stats reconnects, both clock checks passed.
  - Independent unmodified public feed probe (65 s): both documented stats modes (single-market and selected-market) showed three arrival gaps over 5 s, with publication gaps of about 8 s at most, while the book's maximum gap was 251 ms. A later 55 s raw probe was calm (worst stats gap 2 s).
  - The second corrected Windows sample finished at 84.98% healthy. Three stale
    market-stats disconnects, zero sequence gaps and zero recording errors were
    recorded. The start and final clock uncertainties were 162 and 161 ms.
  - Successful clock checks and the direct publication timing probe isolate the
    immediate failure to intermittent stats-channel gaps beyond the 5 s limit.
    The bounded resubscription probe received a newly timestamped message with
    the same reported mark and index. This did not establish a fresher venue
    observation. It is not part of the observer or trading paths.
  - The subsequent current-source Windows sample completed at 100% healthy,
    with 1,087 accepted frames and clock uncertainty of 114–118 ms. Independent
    inspection passed. Run `f49d4456-b08d-480b-9e12-1694b420fa7c`,
    report SHA-256 `121ac18b7c31e9fef7c6ea402a94ba859fc91d982663da6bbf7a76a2b2d148fb`.
  - The separate sustained run `aac7d65b-b929-4501-84d7-35139b122acd` started
    on 2026-11-29 at 07:24 IST. At 13:25 IST it had observed 361 minutes and
    recorded zero sequence gaps, 110 stale events and zero recording failures.
    The report published at 00:26:53 IST on 2026-11-30. The run ended after 17h 2m 47s, with 99.1214% healthy time, 146 stale events, zero sequence gaps and zero recording failures. Clock uncertainty of 2,058.689 ms triggered shutdown. The report also exceeded the maximum unhealthy interval, sampling gap and clock drift limits. Independent inspection confirmed the failed acceptance verdict and the evidence artifact hashes. [Failure investigation](CONTINUE_ALGORY.md#november-30-failure-investigation)
  - The revised observer passed a 120-second public BTC observation at 100% healthy and zero disconnects. Sustained retry `54242432-6d69-4565-9728-937249cca97b` ended during a power outage with no final report. Its last heartbeat, 2026-12-01 15:58:35 IST, showed 16h 42m 31s recorded, 37 stale-feed disconnects, zero sequence gaps and zero recording failures. The interrupted evidence is retained. [Power interruption](CONTINUE_ALGORY.md#december-1-power-interruption)
  - After the reboot clock settled, the 60-second probe `99ba0236-de01-4985-ad42-5fd8d0c42a43` passed independent inspection. The new BTC-only 24-hour run `98229b69-fe07-470e-ab7f-4e0b0c28ba61` began 2026-12-01 at 16:40 IST. [Current observer](CONTINUE_ALGORY.md#check-the-btc-observer-and-retained-evidence)
- [x] **source** A bounded BTC feed diagnostic compares receipt and publication
  timing for the book and both official stats subscriptions. It checks that all
  three delivered BTC frames and writes reports exclusively. See
  [LIGHTER_FEED_DIAGNOSTIC.md](LIGHTER_FEED_DIAGNOSTIC.md).
- [x] **verified** The packaged diagnostic completed a three-minute public BTC
  run with all three channels and zero identity mismatches. Each stats channel
  reached a 4.0 s maximum publication gap, and the book reached 450 ms with zero
  sequence breaks. This calm sample follows earlier eight-second stats gaps.
  Report SHA-256 `9fb43fe193c519748bdf6328b2f3ee2d2a4f423776ba99f60df7432923576153`.
- [x] **verified** Public hourly funding research inputs for BTC market 1, exported with the fixed exporter:
  - 2,160 consecutive hourly rows (three exports of 720) from 2026-08-30 00:00 to 2026-11-27 23:00 UTC inclusive, covering the 90 settled candle days;
  - 22 consecutive hourly rows from 2026-11-28 00:00 to 21:00 UTC inclusive;
  - 3 further finalized rows through 2026-11-29 00:00 UTC;
  - 2,185 contiguous rows in total. These are public history inputs, not account settlement.
- [ ] **pending** Ongoing funding coverage aligned with any qualified execution-evidence window. The public exporter seals raw responses and rederives exact lineage offline. The December 4 refresh independently verified 18 consecutive hours, including the opening boundary of the passed Azure hour, and cross-checked 25 public-pool comparisons. The longer capture and account settlement are pending. [Funding evidence](LIGHTER_FUNDING_EVIDENCE.md#december-4-exact-hour-funding-evidence)
- [x] **verified** Live read-only public BTC funding comparison: 25 of 25 compared hours candidate-consistent, zero missing matched hours, 12 retained artifacts hash-checked. Details: [LIGHTER_FUNDING_EVIDENCE.md](LIGHTER_FUNDING_EVIDENCE.md).
- [x] **verified** Read-only dataset catalog and Research Lab view show source, venue, market, cadence, observed span, gaps, digest, and screening versus execution status. Eight pinned evidence records are published with the source. Full replay inputs remain on their collecting hosts. [Catalog](BTC_DATA_VERDICT.md#research-lab-catalog)
- [ ] **pending** Verify funding boundary, ordering, rounding and finality semantics. The public comparison does not establish account settlement.
- [ ] **pending** Account-level funding settlement and independent venue corroboration. Not established until evidence exists.
- [x] **verified** Operator selected Standard for regular BTC IOC research. The freeze check binds the public 0 bps rates and order path to the hashed fee artifact. Other published tiers are separately testable. [Standard fee binding](../research/lighter-btc-standard-fee.json) · [Lighter fee schedule](https://docs.lighter.xyz/trading/trading-fees)
- [ ] **pending** Confirm the account’s effective routing and cost evidence for venue-facing operation. [The first archived spread and depth-at-size measurements](BTC_DATA_VERDICT.md#displayed-spread-and-depth-at-size) cover 1,211 book-update seconds of diagnostic tape. Complete representative depth and spread measurements and end-to-end latency sensitivity before scored evaluation.
- [x] **verified** The written verdict records the exact screening span and separately records no eligible execution-evidence span. The actual qualification gate below remains open. [Data verdict](BTC_DATA_VERDICT.md)

**Optional mechanics check:**

- [ ] **pending, optional** One-engineer-day check on one sealed capture: a fixed IOC schedule through `matchIOC`, capture replay and pinned-version Nautilus. Not implemented; scored comparisons are gated on registry rows (P0b).
  - Log input hashes and versions, and classify the first divergence per order.
  - Pass: zero unexplained material differences (status, one size step, one price tick, fee or quote beyond rounding, aggregate hurdle effect).
  - Explained policy differences, such as persistent paper liquidity consumption versus replay release, can still invalidate affected economics.
  - Simulator agreement is not venue evidence.

### P1 — Trial protocol and one fixed BTC rule

No scored trial has started. The feed observation passed. P1 scoring still requires candidate eligibility, the pre-registered protocol, tier-bound costs and qualified execution evidence. The screening bundle can inform a pre-registered screen.

- [x] **source** Draft research-only rule `btc-hourly-breakout-draft`, version `draft-2` (`src/btc-hourly-breakout.ts`, `tests/btc-hourly-breakout.test.ts`): long/flat signal targets on complete UTC hours, 24-hour entry and 12-hour exit channels, gap reset and warmup, actual contiguous run length, strict input checks, no system clock and no economics. A signal target is not a position; exposure and funding persist until a later modeled fill. It is unregistered and not wired into Fleet, UI or any scored entrypoint, so the P0a registry figure of 0 bar-native eligible strategies still holds.
- [x] **source** Draft preregistration: [BTC_PREREGISTRATION_DRAFT.md](BTC_PREREGISTRATION_DRAFT.md). Standard regular IOC is selected. Measured latency, size, spread/slippage, uncertainty parameters and rejection thresholds still need to be bound before freezing. The 60/30 historical split is a proposed screen. A holdout must be untouched, with a fresh prospective window after the freeze when prior use cannot be excluded.
- [x] **source** Registry v2 validates and freezes a prospective BTC protocol
  once its gates have evidence. It refuses overlapping BTC holdout windows
  and consumes a holdout and admits its trial in one transaction. Its freeze
  command re-inspects current-source BTC-only sustained feed evidence. Existing
  v1 registries retain their normal lanes and can migrate with a verified
  exclusive backup. See [RESEARCH_TRIALS.md](RESEARCH_TRIALS.md).
- [x] **verified** Windows typecheck and the 21 focused holdout and diagnostic
  fixtures passed, including NTFS backup publication, concurrency, stale or
  wrong-market acceptance evidence and one-use admission. No operator database
  was migrated and no real holdout was registered or consumed.
- [x] **verified** Offline evaluator and trace with partial or missed fills, latency, freshness, funding, explicit unknown marks, elapsed-time equity, two benchmarks and individual round trips. Bounded multi-fragment depth projection retains exact frame provenance. The `arch` worker reproduced identical output on repeated synthetic base and adverse simulations. [Evaluator and capture depth](BTC_EXECUTION_EVALUATOR.md) · [Paired statistics](BTC_TRIAL_STATISTICS.md)
- [x] **verified** Offline structural preflight maps the exact fee, evaluator and statistics configuration, detects mismatched engine and input digests, and checks complete candle structure and funding through the last included hour. Fixture tests cover unrepresentable parameters, changed bytes, incomplete inputs and future observation times. The eventual freeze must also bind the configuration, candle and depth provenance, measured sizing and all stress cases. [BTC input preflight](BTC_PREFLIGHT_BINDING.md)
  - The isolated freeze-to-seal rehearsal pins the evaluator plan before registration, verifies the exact input manifest, evaluates four committed scenarios from private snapshot bytes and seals the one-use result. The real Python worker exercised all four cases. A separate fixture reconstructs lineage from raw candles, depth, market metadata and public funding response bytes and pins both digests. Independently confirmed coverage, prior-access custody, account settlement and production admission orchestration remain open. [Registered input snapshot](BTC_PREFLIGHT_BINDING.md#registered-input-snapshot) · [Scenario rehearsal](BTC_TRIAL_STATISTICS.md#mandatory-scenario-rehearsal)
- [ ] **pending** Pre-registration recorded in the registry before any test:
  - hypothesis, and a cadence chosen from the data verdict;
  - feasible size and tier-bound costs;
  - funding treatment, with flat and funded buy-and-hold benchmarks;
  - dependence-aware uncertainty, a risk bound and rejection rules;
  - one untouched holdout.
- [x] **verified, optional** The plan-only review found a half-open-window error and clarified terminal benchmark economics. The CLI pins the plan bytes and reviews the decision-hour and trade ceilings before reading any result. The evaluator binding rejects an impossible trade floor at freeze. [Plan review](BTC_PREREGISTRATION_DRAFT.md#plan-only-review)
- [ ] **pending** Bar-native BTC rule with lookahead and recursive-indicator checks, causal funding, and measured spread/depth at size.
- [ ] **pending** Qualify continuous execution coverage independently, bind it to the evaluator and verify reconciliation with forward-paper liquidity, precision, exposure and ledger policies. Version 3 evaluates fractional modeled fees exactly to quote micros and the Standard baseline uses zero fees.
- [ ] **pending** Freeze the benchmark decision and risk bounds, add the preregistered exposure-matched null where the sample supports it, and enforce attempt-aware statistics when multiple configurations are tried.
- [ ] **pending** Connect the qualified BTC rule to a reviewed scored runner that
  verifies exact inputs, calls one-use holdout admission before evaluation and
  computes the frozen benchmarks and uncertainty. The isolated one-use runner
  executes this sequence through artifact sealing and readback using the real Python worker.
  Production admission still requires material evidence verification and review. [Isolated runner](BTC_TRIAL_STATISTICS.md#isolated-one-use-runner)
- [ ] **gate** One holdout run. Either it meets the pre-declared criteria, or it is rejected or marked inconclusive and stays flat. A changed design needs new data.

### P2 — Strict forward paper

- [x] **verified** Offline reconciliation compares an independent, exact-integer expectation with persisted records from real `Paper.submit` on temporary fixtures. Paper-matched policy gives exact parity through two SQLite restarts, including one while holding exposure and one after funding. Retrying the settled hour adds zero ledger and audit rows. The default research assumption reproduces the mapped persistent-liquidity divergence. Changed fees fail with the first inconsistent fill. [Paper parity tool](PAPER_PARITY.md)
- [ ] **pending** Run the evaluated candidate and Paper on the same qualified policy and venue inputs. Prove effective orders, costs and liquidity remain reconciled across restarts, data gaps and funding boundaries.
- [ ] **pending** Strict promotion manifest for the single candidate; fixed release hash; feed acceptance passed.
- [ ] **pending** Forward paper through `Paper.submit`, including no-trade periods, outages and open positions.
- [ ] **pending** BTC Fleet deployment card with strategy version and evidence, session controls, decision reasons, order/fill reconciliation, exposure and protective state, and expiry or halt/recovery status. Track qualified paper performance against the frozen expectations, including fees, funding, turnover, drawdown, missed fills and divergence.
- [ ] **gate** Results fall inside the pre-registered band, candidate fills reconcile with recorded captures, and there is no material unexplained divergence. No forward results exist in Git today.

### P3 — Agent Workbench, evidence analyst and model accounting

- [x] **verified** Isolated LangGraph Workbench with the real ALGORY trial registry, immutable hypothesis and result artifacts, independent deterministic review, single-run leases and synchronous SQLite checkpoints. Windows verifies the CLI, same-input retries, process exits at five points, refusal of a concurrent worker and protection against a substituted trial registry. [Agent Workbench](AGENT_WORKBENCH.md)
- [x] **source** Deterministic evidence brief in Fleet with record-scoped typed citations, and durable shadow-model request and token accounting with an optional daily reservation ceiling. [Fleet journal](FLEET.md) · [Model accounting](AGENT_MODEL_ACCOUNTING.md)
- [x] **verified** Read-only Workbench history in the AI Agents workspace with role stages, artifact hashes, trial state and reviewer verdict. QuantStats exports compounded return and drawdown from the reconciled common equity grid, with deterministic cross-process fixture output. [Agent Workbench](AGENT_WORKBENCH.md) · [QuantStats export](BTC_TRIAL_STATISTICS.md)
- [x] **verified** The running port 3001 dashboard automatically discovers and opens its newest named fixture. Desktop and mobile tests cover initial discovery. The running browser view displays the saved `btc-workflow` run and all three stage artifacts.
- [x] **verified** Durable synthetic job submission, listing and worker CLI with immutable requests, duplicate-submit protection and same-trial resume on the Windows SqliteSaver. The dashboard lists jobs and attempts beside saved run evidence. [Workbench job controls](AGENT_WORKBENCH_JOBS.md)
- [x] **verified** The synthetic job CLI durably records cancellation before sealing the trial. Recovery covers worker claim races, stale reconciliation attempts and a late cancellation after a completed run. [Cancellation and recovery](AGENT_WORKBENCH_JOBS.md)
- [ ] **pending** Connected workflow from BTC hypothesis to evidence, frozen strategy specification, deterministic backtest job, independent review and portfolio handoff. Use LangGraph.js for graph and checkpoints, plus the Vibe task and artifact patterns. Persist references to canonical trial and artifact records. Verify crash and retry after admission and artifact publication, duplicate and concurrent submissions, explicit cancel/resume and terminal errors.
- [ ] **pending** Four specialist AI roles. The **BTC Researcher** attaches timestamped evidence to a hypothesis. The **Strategy Designer** proposes explicit rules, sizing assumptions, invalidation and a test plan. The **Independent Reviewer** checks data quality, leakage, costs, overfitting and the strongest failure case. The **Portfolio and Execution Adviser** explains exposure, allocation, fills and slippage and makes recommendations. The **Backtest Worker** runs the deterministic evaluator. The risk and order engine applies limits and handles order authority.
- [ ] **pending** First workflow release connects the Researcher and Independent Reviewer to the backtest evidence. Add the Designer and Adviser once the corresponding strategy and portfolio contracts are available. Use a role allowlist, timestamp-bounded evidence, typed proposals and citations, and explicit unknowns. Keep access to holdouts, credentials, risk, orders and deployment with the trusted terminal and operator.
  - The read-only fake-provider CLI passed against a genuine Workbench fixture. It gives the Researcher proposal facts only and verifies a sealed same-run result for the Reviewer. The synthetic provider responses can now be recorded to versioned transcripts and replayed against the exact validated evidence packet. Tests cover future evidence, dropped claims, false digests, transcript substitution and forged authority. Real-provider graph integration and real-evidence roles remain open. [Role rehearsal and transcript replay](AGENT_WORKBENCH_EVIDENCE.md#record-and-replay-a-fixture-role-transcript)
- [x] **verified** The terminal creates named synthetic fixtures and submits, runs, cancels, reconciles and retries durable jobs. Desktop and mobile Edge cover duplicate submit and recovery after a worker exits after trial admission. Retry reuses that trial. [Dashboard job controls](AGENT_WORKBENCH_DASHBOARD.md)
- [ ] **pending** Link evidence chains and authorized reruns for real strategy versions to their scored trial and qualified paper history once those workflows qualify.
- [ ] **pending** Lightweight Charts integration for candles, capture replay, signals, fills and equity, with source and gap labels. Connect Research Lab, Fleet, Strategy Journal and Portfolio & Risk through those records. Render a report over qualified strategy evidence once available.
- [ ] **pending** Configure real rate tiers and dispatch bounds for the specialist roles, then compare the read-only analyst against the deterministic Fleet brief. Keep the model away from orders, writes and credentials.
- [ ] **gate** Every visible material numeric or causal claim carries a valid evidence ID and value, or an explicit Unknown. Answerable-question coverage is a secondary metric. The analyst is compared against a deterministic baseline, with its spend attributed.

### P4 — Shadow veto, then challenger

- [ ] **pending** 4a: rule plus deterministic filter versus rule plus model veto, in shadow on paired windows, net of model cost and counting foregone winners. The offline comparator verifies input and protocol pins and independently rederives each pair’s model cost from a sealed usage snapshot under a frozen quote-currency conversion. Real forward-paper counterfactuals and graph attribution remain open. [Paired comparison](BTC_TRIAL_STATISTICS.md#paired-shadow-veto)
- [ ] **pending** 4b: challenger loop, only after a qualified champion exists.
  - Every proposal and attempt is recorded.
  - Evaluation uses forward windows that start after a proposal freezes, and results stay sealed until the window closes.
  - Each window has a challenger budget, and an opened holdout is never reused.
  - The loop cannot deploy code or change risk settings.
- [ ] **pending, optional** Additional funding/flow/liquidity skills, point-in-time context providers, forecast challengers and bounded exploration packages when they address a measured need. Keep exploration attempts in the shared registry and outside sealed evaluation. Track after-cost improvement and keep a reusable record of rejected hypotheses.
- [ ] **gate** "Unmeasurable" is an acceptable result. The champion is kept unless a challenger passes.

### P5 — Operator-approved versions and rollback

- [x] **verified** Offline release manifest CLI pins the exact candidate and evidence hashes, current BTC evaluator, Standard cost scope, forward bounds, and previous release digest. Fixtures are always blocked, and candidate checks return offline review facts. [Paper release verifier](PAPER_RELEASE_MANIFEST.md)
- [ ] **pending** Versioned champion artifact (strategy, parameters, engine and data identities) with explicit operator approval. An offline Ed25519 decision check now binds the exact prequalified candidate, review, chain head, time and risk envelope to a pinned operator key. Operator-key enrollment, candidate qualification and production slot authorization remain open. [Operator decision signature](PAPER_RELEASE_MANIFEST.md#operator-decision-signature)
- [ ] **pending** One-action rollback with an audit record. Restore a prior version only with valid release authority. The current evidence and validity windows require parking the slot when the predecessor has expired. The [offline planner and rollback rehearsal](PAPER_RELEASE_MANIFEST.md#rollback-planning-and-recovery-rehearsal) verify exact predecessor pins, reject looser risk caps and exercise atomic parking and retry. Authenticated activation and production slot integration remain open.
- [ ] **pending** Operator release record with decision evidence, scope, allowed settings, activation history and risk boundaries. Make failed activation and interrupted rollback recoverable and auditable. Only one approved champion can control the candidate slot.

### P6 — Operations and testnet

- [ ] **pending** Off-machine backup with an independent restore drill, watchdog and alert path. The [local sealed snapshot rehearsal](NEXT_STAGES.md#sealed-terminal-ledger-restore) verified the audit, ledger inventory and halt state. The separate [local archive watchdog](DATA_ENGINE.md#local-archive-watchdog) now records heartbeat and verified failure transitions for the active BTC capture. Separate-host monitoring and alert delivery remain open.
- [ ] **pending** Official signer verification and isolated Lighter testnet integration, with scoped credentials, explicit session controls, fresh account economics, and authenticated order/fill/position reconciliation.
- [ ] **pending** Account-wide exposure, leverage, loss, drawdown and order-rate limits with pending-order reservations. Validate venue-native reduce-only protection, independent halt and flatten state, and fail-closed recovery before reopening exposure.
- [ ] **pending** Venue and operator drills for restart during submission, unknown orders, duplicates, partial fills, cancel/fill races, disconnects, rate limits, stale data, rejected protection, power loss and failed flatten. Record evidence, operator remedies and recovery outcomes.
- [ ] **pending** Deployment security and supervision, encrypted or otherwise appropriately protected backups, isolated execution resources, secret redaction, authenticated remote access if used, independent monitoring and incident runbooks. Restore a sealed copy on a separate host and verify the ledger and evidence.
- [ ] **gate** All drills pass. Offline engineering can proceed in parallel. Venue-facing testnet validation follows viable research and explicit testnet authority.
- A Nautilus execution adapter is considered only after a documented operational deficit and equivalent evidence, behind ALGORY as the only ledger writer.

### P7 — Gated funded canary

- [ ] **gate** Passing forward economics, completed operations and testnet gates, and explicit operator authority with a declared, bounded loss and purpose.
- [ ] **pending** One bounded BTC live pilot with an operator-approved mandate, version, size, loss limit, monitoring and stop conditions. Reconcile actual orders, fills, fees, funding and account state. Measure the gap from paper and enforce the stop conditions.

### P8 — Scaling

- [ ] **gate** Repeated prospective evidence within a declared mandate, measured costs and capacity, and no unresolved incidents. Each increase is revalidated.
- [ ] **pending** Measure slippage, capacity, drawdown and reliability at each approved size. Review champion decay and challenger results. Keep degradation, halt and rollback paths exercisable. Any expansion beyond Lighter BTC needs separate venue, strategy and evidence qualification.

## Historical claims

Repository documents report that the built-ins failed an own-venue train screen, that the AI ensemble scored 35/80, and that `research/calibration.json` recorded n=113 at 47.8%. These are reported history, not reproducible from Git, and are not evidence of current performance.
