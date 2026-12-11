# Continue ALGORY on another account

Handoff updated 2026-12-04 IST. This checkpoint follows `735b957387d4ca1d0fb3464ec83d8facda0cba6c` on `main` and includes the observer fixes, verified BTC evidence summaries, Workbench dashboard controls and offline BTC preflight. Use the Git revision containing this handoff when continuing on another machine. The [BTC roadmap](BTC_ROADMAP.md) records the current gates. The [historical handoff](HANDOFF.md) preserves earlier decisions and work. [GitHub repository](https://github.com/vishal360/a-bot-and-a-dream)

## Start the next Codex chat

The isolated BTC disk recorder and fresh-process inspector passed a live
60-second smoke. All 1,693 accepted frames were recovered. A separate UTC-hour
probe ended before the target after the wall/monotonic clock guard tripped.
Disk replay independently matched all 31,414 accepted frames and preserved
the two stats gaps. A new 60-second live test passed with 4.44 ms peak clock
divergence. The overnight retry `1babc9cf-9ed6-4994-937e-95202ecba838` completed its target and failed continuity after a reconnect. Independent replay matched 151,179 frames, with clock divergence below its cutoff. The December 3 retry `fdc80627-4162-4bc0-9ff7-2dfd005a9f33` covered 05:30–06:30 IST and failed continuity again. Independent replay matched all 142,785 frames. Research Lab pins both failed verdicts. The written verdict still records no qualified execution-evidence span. [BTC data verdict](BTC_DATA_VERDICT.md)
December 3's native Windows readback matched the retry's gradual clock drift
to a programmed clock rate adjustment. The diagnostic and recorder retain
separate evidence and the original cutoff remains in place.
December 2's public-pool funding refresh also matched 25 hours against the
candidate interpretation. Account boundary and rounding evidence remains open.
[Recorder and verification](DATA_ENGINE.md#isolated-live-btc-recorder-and-disk-verification) · [Funding refresh](LIGHTER_FUNDING_EVIDENCE.md#btc-public-pool-follow-up-on-2026-12-02)

The failed hour probe also has a reproducible displayed book cost diagnostic for
0.01, 0.015 and 0.05 BTC from 1,211 observed seconds. It measures static depth
and spread without venue latency or fills. [Measurements](BTC_DATA_VERDICT.md#displayed-spread-and-depth-at-size)

The local SQLite restore drill matched the sealed December 1 snapshot, the
ledger digest, and the halt state in a fresh directory. Off-machine custody and
restoration still need separate evidence. [Restore receipt and procedure](NEXT_STAGES.md#sealed-terminal-ledger-restore)

Gemini Neon High recommended prioritizing capture completeness and funding corroboration. This batch added a single-run archive coverage check, an exact-byte snapshot reference in the isolated one-use trial, and read-only fake-provider role contracts. [Gemini review and decisions](GEMINI_ROADMAP_REVIEW.md)

December 3 follow-through: the holdout freeze CLI now checks the evaluator plan commitment, and the isolated registered trial drove all four committed scenarios through the real Python worker before sealing an inconclusive fixture result. The isolated Paper fixture also preserved its execution trace through two database restarts, with no repeated funding rows. Production holdout orchestration and real forward-paper evidence remain open. [Plan freeze](BTC_PREFLIGHT_BINDING.md#commit-the-evaluator-plan-before-registration) · [Paper restart rehearsal](PAPER_PARITY.md#restart-and-funding-rehearsal)

The committed BTC input lineage now requires a pinned public funding bundle. A real four-hour Lighter BTC response reproduced exactly in a fresh offline process. Account settlement and continuous qualified coverage are still required for a real trial. [Public funding lineage](LIGHTER_FUNDING_EVIDENCE.md#sealed-public-history-for-btc-input-lineage)

December 3 runner follow-through: an isolated orchestration path now takes the raw verified lineage through atomic one-use admission, real Python evaluation, durable artifact publication and SQLite sealing. Two concurrent fixture calls produced one admission. Read-only inspection refuses modified result bytes. The extended recorder can collect a window past 24 hours and independently check all exact slices. A 25-hour disk fixture qualified, and the overnight real window failed under the same continuity rule. [One-use runner](BTC_TRIAL_STATISTICS.md#isolated-one-use-runner) · [Extended continuity](DATA_ENGINE.md#extended-btc-continuity)

The Windows capture's local watchdog recorded its final failed state in `data/btc-archive-watch-fdc80627/current.json` and `events.jsonl`, independently replayed the final archive and stopped at 06:30:23 IST. During a new capture, use the status file's `checkedAt` to confirm its watchdog is still checking. [Watchdog procedure](DATA_ENGINE.md#local-archive-watchdog)

December 2 independent audit: [findings verified against the local checkout](INDEPENDENT_AUDIT_REVIEW.md). Dashboard polling now preserves newer halt and reset state. The offline [four-scenario BTC rehearsal](BTC_TRIAL_STATISTICS.md#mandatory-scenario-rehearsal) ran with the real worker and shared synthetic inputs. All results were inconclusive. A separate integration test verified the synthetic freeze-to-seal path in a fresh database, including one-use admission and conflicting reseal refusal. No real holdout was registered, consumed or scored.

December 2 execution archive re-audit: 3,158 locally qualified captures, 65.92 hours of book and stats across disjoint periods, two complete UTC hours and a longest continuous run of 108 minutes. Three malformed manifest sidecars were excluded. See the private report path and digest in the [BTC roadmap](BTC_ROADMAP.md#this-increment).

December 2 milestone: [Azure sustained BTC acceptance passed](CLOUD_ACCEPTANCE.md#azure-student-subscription). Direct VM reinspection matched the dashboard report hash. The retained VM directory and local dashboard snapshot preserve the verdict. [Kiro's Workbench reader](AGENT_WORKBENCH_EVIDENCE.md) is integrated locally with a read-only evidence command.

December 2 P1 implementation: [candle, depth and venue metadata lineage](BTC_PREFLIGHT_BINDING.md) and [economic decision policy](BTC_TRIAL_STATISTICS.md) are verified locally. The fixture registry binds the lineage and input hashes. The real statistics worker returned inconclusive on both smoke cases. No real scored trial or admission occurred.

December 2 scorer work: [BTC history screen](BTC_HISTORY_SCREEN.md) now validates the Qualia bundle and seals a registry receipt for nine synthetic cost and strategy combinations. The historical proposal is still unadmitted. Binance's public funding endpoint returned blank settlement marks for the sampled 2021–2023 events.

December 2 Qualia intake: [Three exports verified on Windows](QUALIA_RESULTS.md). The depth pilot, historical signal and placebo artifacts, funding inventory and Reviewer fixtures are staged locally. Historical trial admission still requires a bound scorer and a resolved funding and sizing policy.

December 2 Qualia options: [Kiro and Codex experiment shortlist](QUALIA_COMPUTE_IDEAS.md). A public Tardis raw sample for historical Lighter BTC market 1 was retrieved and its nonce chain checked. The snapshot and 1,006 updates can seed a paired candle and depth replay pilot.

December 2 historical research: [Qualia multi-year strategy assignment](QUALIA_STRATEGY_RESEARCH.md). A local public Binance futures inventory verified five calendar years and measured the draft breakout's signal frequency. No returns were evaluated. Use these development inputs alongside the synthetic power exercise. The prospective Lighter gates still apply.

December 2 Qualia planning: [synthetic trial-feasibility assignment and portable notebook](QUALIA_EXPERIMENT.md). The two known-answer CPU simulations passed locally. No Qualia instance or scored trial was launched for this work. The proposed study addresses the pending power-design decision before a prospective freeze.

On the same Windows PC, choose **Work in → This computer** and select the existing `deepseek-harness/default-workspace/a-bot-and-a-dream` checkout. Keep **Worktree** off for the first status read so the chat can see existing local evidence. On another machine, open a fresh checkout of the published revision. Local runtime state is available on the collecting PC. Use an isolated checkout for work that needs to change active observer dependencies.

> Continue my ALGORY project from the existing Windows checkout. Read docs/CONTINUE_ALGORY.md, docs/BTC_ROADMAP.md and docs/UPSTREAM_REUSE.md, then check Git status and the separate BTC observer. We chose Lighter BTC perpetual, market 1, and Standard regular IOC. The goal is a measured after-cost edge and a supervised self-improving terminal. Use Kiro for most substantive implementation, with the repo selected and Claude Opus 5.5 High. Read the existing completed responses before sending a new message. Verify the source revision, challenge the design, review the patch, run the real Windows tests and integrate it. Continue evidence-gated BTC evaluation from the structural preflight and develop Workbench specialist contracts using fixtures. Preserve the observer, the canonical trial registry and the central risk and order path. Update me after each completed milestone with what shipped, what passed, what remains and any decision you need. Keep this handoff and the roadmap current. Publish when I ask.

```powershell
git rev-parse --show-toplevel
git status --short --branch
git log -1 --format='%H %s'
git remote -v
```

Read files in place and preserve any subsequent operator changes. Git tracks source, tests, lockfiles, runbooks and curated verification records in `data/verified-evidence/`. A fresh checkout can render Research Lab's eight hash-pinned dataset records. The terminal ledger, vault and keys, raw market data, full observer reports, local fixture workspaces, logs, dependencies and recovery ZIPs stay in their existing storage. Independent raw replay requires those retained inputs. [Evidence custody](BTC_DATA_VERDICT.md#publication-and-evidence-custody)

## Product choices

- **Scope.** Start with BTC perpetual on Lighter mainnet, market ID `1`, and move through research, forward paper, isolated testnet, an explicitly approved funded pilot, then scaling. A different commodity or venue would need data and connector work, market-hours and contract rules, its own cost and settlement evidence, and a fresh strategy evaluation. BTC remains the priority.
- **Decision with Kiro.** Keep ALGORY as the terminal and system of record. Adopt targeted components behind stable interfaces. ALGORY owns trial admission, holdouts, artifact identity, order intent, execution reservations, risk, fills, ledger and release. The agent workbench proposes and reviews. The deterministic backtest worker scores only through the governed runner.
- **Terminal design.** Vibe-Trading informed workflow grouping and inspectable task artifacts, OpenBB informed panel hierarchy, Jesse informed chart and trade context, and Fincept informed workstation ideas. ALGORY uses its own layout. The desktop rail groups Desk, Research and Operations. Phone users reach the ten screens through **Go to workspace**. Fleet's **Why? → Evidence brief** fields are timestamped, cited or explicitly unknown.
- **Operations.** Start and Stop target the launcher-owned port 3001 terminal. The separate read-only 24-hour observer has its own process and progress window. Mainnet order execution is locked. No assessed candidate, approved champion, live signer or profitable result was established by this delivery.

The [upstream decision record](UPSTREAM_REUSE.md) covers Vibe-Trading, Tauric TradingAgents, Bijective TRA, OpenBB, Fincept, NautilusTrader, TimesFM, Awesome Quant, ML4T, and the additional sources we evaluated. The ordering is driven by the next measurable bottleneck. Scores or agent counts from a comparison cannot qualify an ALGORY strategy.

## Check the BTC observer and retained evidence

| Item | Recorded state |
| --- | --- |
| Cloud status dashboard | Desktop shortcut **ALGORY BTC Acceptance** or `START-CLOUD-ACCEPTANCE.cmd`. Local viewer at `http://127.0.0.1:38745/`, backed by private Azure status snapshots every minute. Refreshes every 15 seconds, flags heartbeats older than 3 minutes, and independently verifies the final report. Optional sound alerts while open. Connection is stored in ignored `data/cloud-acceptance/dashboard.json`. [Dashboard runbook](CLOUD_ACCEPTANCE_DASHBOARD.md) |
| Azure sustained run | `3a681b9a-ef3b-4c9f-b1cd-3525d9f0cb54` passed at 2026-12-02 17:51:31 IST on Ubuntu 24.04 in India South Central. Direct VM reinspection reproduced `verified-completed`, sustained acceptance true, BTC market 1, 99.6531797% healthy, zero sequence gaps and recording failures. The report SHA-256 is `8055934415292ba63f54f98efd18dbaf3033c3dc1ba85616680b3016f5086c31`. Keep the entire VM directory and both probe records. [Cloud evidence and operation](CLOUD_ACCEPTANCE.md#azure-student-subscription) |
| Separate Windows sustained run | `98229b69-fe07-470e-ab7f-4e0b0c28ba61` started 2026-12-01 16:40 IST after the post-reboot short pass. No final report was present when checked December 2 after the Azure verdict. |
| Sustained retry interrupted by power loss | `54242432-6d69-4565-9728-937249cca97b` started 2026-11-30 23:16 IST. Its last heartbeat was 2026-12-01 15:58:35 IST, after 16h 42m 31s (69.62%). It showed 37 stale events and disconnects, zero sequence gaps and zero recording failures. The observer process ended and there is no final report. The inspector returned `pending-or-interrupted` with `sustainedFeedAccepted: false`. |
| Progress window | **ALGORY BTC acceptance live** |
| Previous sustained run | `aac7d65b-b929-4501-84d7-35139b122acd` failed at 2026-11-30 00:26:53 IST after 17h 2m 47s. The independent inspector verified the retained artifact hashes and returned `sustainedFeedAccepted: false`. Report SHA-256 `64d19373cddd04c33f252abcfbdd0cce34fadcd7306e3025f7abfacc27d3fef3`. |
| Measured result | 99.1214% healthy, 146 stale events, zero sequence gaps and zero recording failures. Clock uncertainty hit 2,058.689 ms at the check that stopped the run. The final report also recorded a 31.258 s unhealthy stretch, a 23.017 s sample gap and 2,072.822 ms clock drift. |
| Post-reboot verified short run | `99ba0236-de01-4985-ad42-5fd8d0c42a43`, 60 seconds, 100% healthy, no disconnects, 1,002.63 ms maximum sample gap, 54.16 ms drift, 524–996 ms clock uncertainty. Report SHA-256 `69cfdbbb58c81718fffee92ba28d4e7dcf3ac3ad41b6c14975221b9f9a184902`. |
| Current-source verified short run | `15bdc5a9-bdf6-4fe6-98b3-5d9bcff00cf3`, 120 seconds, 100% healthy, no disconnects, 1,010.92 ms maximum sample gap, 227.11 ms drift, 990–1,002 ms clock uncertainty. Report SHA-256 `26da016be9dc9175271e2b3e66e183d429296d932023202ee3d766edad2a2785`. |

```powershell
$run = '98229b69-fe07-470e-ab7f-4e0b0c28ba61'
$dir = Join-Path 'data/acceptance' $run
pwsh -NoProfile -File scripts/check-status.ps1 -RunId $run
if (Test-Path -LiteralPath (Join-Path $dir 'report.json')) {
    bun run scripts/inspect-lighter-acceptance.ts $run
}
```

Run `pwsh -NoProfile -File scripts/check-status.ps1 -RunId $run -Watch` for a live readout in the current console. Omit `-Watch` for one snapshot. The bar measures elapsed observation time and uses fractional arithmetic. The verdict stays pending until the observer publishes a report. The Windows display preserves the timestamp's original offset when it calculates heartbeat age and allows the observer to replace heartbeat files while the reader is open.

The process ID in the current heartbeat belongs to the observer. Use its advancing timestamp and current process identity to establish liveness. After the report exists, require a verified completed report with `sustainedFeedAccepted: true`. If it fails, keep the run directory and use the reported clock, sampling, recording, feed and witness results to diagnose the cause. Policy requires at least 99% observed healthy time, a longest unhealthy interval of at most 30 seconds, a maximum sampling gap of 2.5 seconds and no more than 2 seconds of clock drift, alongside the other evidence checks. Heartbeat counters alone cannot determine the final verdict.

### December 1 power interruption

Windows logged unexpected restarts around 16:01 and 16:22 IST. The interrupted run's heartbeat, market metadata and SQLite database plus WAL and SHM are preserved in place. A second byte-verified copy and the file hashes are in the ignored `scratch-acceptance-observer-nov30/outage-retained-54242432-6d69-4565-9728-937249cca97b` directory. A separate copy passed SQLite `quick_check`. The last recorded progress cannot carry over to a new run because the policy requires an uninterrupted observation. After power resumed, Windows Time reported 4,027 ms of uncertainty against the 2,000 ms limit, then 2,039 ms and 996 ms on later syncs. The old Windows scheduled launcher was absent.

Windows originally reported Local CMOS Clock and failed the external-time preflight. Operator action restored an external time source. The first synchronized probe was over budget, and later probes passed after settling. Separate Windows and Linux short runs then showed intermittent stats-channel gaps. Raw probes also found arrival and publication gaps while book delivery was continuous. A later current-source Windows short run passed, so the independent 24-hour run could begin. The Ubuntu Chrony backend applies the same clock policy. The software review bundle format still records Windows process and time-service snapshots. Historical failures and the calm follow-up are recorded in the [BTC roadmap](BTC_ROADMAP.md), [feed diagnostic](LIGHTER_FEED_DIAGNOSTIC.md), [cloud runbook](CLOUD_ACCEPTANCE.md), and [foundation gate](LIGHTER_FOUNDATION_GATE.md).

### November 30 failure investigation

The shutdown check used a Windows Time network reference with a successful sync 4.34 seconds earlier. Root dispersion was 1,236.737 ms, absolute phase offset was 786.124 ms and half the root delay was 35.828 ms. Their sum was 2,058.689 ms, above the 2,000 ms limit. Windows recorded separate clock steps of +1,090 ms, +1,106 ms and −1,281 ms earlier in the observation. The historical report recorded the longest sampling gap without timestamps for its endpoints. The available logs do not identify what blocked that interval. Recent reconnect diagnostics cite stale market stats. There were no recorded sequence gaps or recording errors.

The observer now samples while a single clock/heartbeat operation is pending. File sync and atomic rename use asynchronous filesystem operations. It drains the outstanding update before final reporting, propagates clock and write failures, and still scores actual sample gaps under the same rules. The report records the largest gap's UTC endpoints and the progress stage active at its end. That stage is diagnostic context. It cannot identify which OS or application operation caused a gap.

Preserve the failed run directory. The two-minute observation confirms the revised sampling path on the current Windows host. It cannot establish sustained clock stability. The Ubuntu environment selected the `PHC0` reference, which the current policy refuses, so the retry uses Windows and its passing external-time preflight. The 18 paths in `acceptanceSourceFiles` are byte-pinned during an observation. They include the root Bun manifest and lock, and shared observer/feed and paper-math sources. Git operations that only stage, commit and push leave the running files in place. Checkout, reset, root dependency changes, line-ending rewrites, and edits to those source files need an isolated copy while a new observation runs. To verify existing evidence, use the original source bytes. Git line-ending normalization can make a fresh checkout differ from the byte hashes even when it contains the same source revision.

## Use and verify the local dashboard

The verified launcher URL is [http://127.0.0.1:3001](http://127.0.0.1:3001/). Use the Start or Stop desktop shortcut or `Dashboard.cmd`. The launcher uses this checkout's runtime state and checks the PID, executable, process start time and script before stopping. Never substitute a kill by executable name or port.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/dashboard-control.ps1 -Action Status
Invoke-RestMethod http://127.0.0.1:3001/api/health
Invoke-RestMethod http://127.0.0.1:3001/api/agents/workbench
```

If the Workbench API returns `404` on the active local dashboard after a source update, check whether the managed server predates that route. Inspect the paper session, pending IOC, Fleet and shadow state before a dashboard-only refresh. Port ownership and shortcut setup are in the [Windows launcher guide](WINDOWS_LAUNCHER.md).

**AI agents → Agent Workbench** automatically discovers the newest named fixture. On this PC `algory-demo-20261129` contains the saved `btc-workflow` and `btc-job-demo` runs. `btc-job-demo` succeeded on its first attempt with a completed synthetic trial and all three artifacts. The terminal creates a fixture and submits, runs, cancels, reconciles and retries jobs through the same durable job store and worker as the CLI. Desktop and mobile Edge tests include a worker exit after admission and a retry that completes under the original trial ID. [Dashboard controls](AGENT_WORKBENCH_DASHBOARD.md)

## Implementation and evidence inventory

| Area | What shipped and what the next owner should know |
| --- | --- |
| Public BTC inputs | The bounded candle collector sealed 25,920 contiguous 5-minute candles over 90 completed UTC days. It handles documented optional raw OHLC fields. The data is eligible for screening. The continuous quote/depth audit still needs a new qualified snapshot and a written execution-evidence verdict. [Candles](LIGHTER_CANDLES.md) · [Roadmap evidence](BTC_ROADMAP.md) |
| Funding | Fixed exclusive public API query bounds and retained 2,185 contiguous public hourly rows. The public comparison saw 25 candidate-consistent matched hours. Account-level payment amount, ordering, eligibility, rounding and finality remain to be established. [Funding evidence](LIGHTER_FUNDING_EVIDENCE.md) |
| Standard fees | The operator selected Standard regular BTC IOC, 0 bps maker and taker, with a published 300 ms venue taker delay. The local simulator was configured to the Standard profile and a 300 ms model delay. Actual measured latency has its own input. The holdout freeze validates the scoped JSON bytes and SHA-256 `09d0abb373584d89817900efebad83f7e5a22341cb58ae1e3049e9c52566e3b7`. Git keeps this evidence file in LF on Windows. Evaluator v3 and Paper share exact decimal fee arithmetic. The adverse Standard lane widens spread and increases modeled delay while retaining the selected fee rate. [Fee artifact](../research/lighter-btc-standard-fee.json) · [Lighter schedule](https://docs.lighter.xyz/trading/trading-fees) |
| Registry and scoring | Registry v2 supplies immutable trial identity, distinct lanes, verified backup migration and one-use prospective holdouts. The hourly long/flat breakout draft and draft preregistration remain unscored. No prospective holdout was registered, admitted or consumed by this delivery. [Registry](RESEARCH_TRIALS.md) · [Preregistration](BTC_PREREGISTRATION_DRAFT.md) |
| BTC evaluator | Causal completed bars, snapshots and funding, depth/fee/latency modeling, benchmarks and explicit unknowns. The offline preflight checks structural inputs, exact bytes, current engine digest and configuration. The evaluator and holdout admission use the same last included hourly funding boundary. Capture provenance, the registered binding and actual scoring remain gated. [Evaluator](BTC_EXECUTION_EVALUATOR.md) · [Input preflight](BTC_PREFLIGHT_BINDING.md) · [Statistics and reporting](BTC_TRIAL_STATISTICS.md) |
| Paper parity | The independent exact-integer comparator reconciles fixture expectations to actual `Paper.submit` records. Matching persistent-liquidity rules gives exact parity. The replenishment case exposes the liquidity mismatch and the deliberate changed-fee case fails. Candidate parity on shared qualified venue data remains open. [Paper parity](PAPER_PARITY.md) |
| Synthetic Workbench | LangGraph orchestrates a deterministic Researcher, Backtest Worker, and Independent Reviewer with immutable proposals/results/reviews and canonical registry IDs. The Windows Bun SQLite adapter runs the pinned upstream SqliteSaver synchronously. Fixture stores validate their sentinel, registry file identity and linked SQLite sidecars. Requests deduplicate. Retries use the same run and trial. Cancellation records intent before trial sealing and recovery verifies genuine completion, including late cancellation and stale worker claims. [Workbench](AGENT_WORKBENCH.md) · [Jobs and state transitions](AGENT_WORKBENCH_JOBS.md) |
| Agent evidence and budgets | Fleet's deterministic brief exposes bounded record-scoped facts. AI Agents records each model attempt, reports tokens and can enforce an optional daily reservation ceiling before dispatch. Real specialist roles remain pending. The order engine owns execution and model tools must keep holdout and approval state out of scope. [Fleet](FLEET.md) · [Model accounting](AGENT_MODEL_ACCOUNTING.md) |
| Release verifier | Offline CLI verifies exact bytes, pinned chain head, candidate and evaluator version, Standard cost scope, evidence digests, forward risk bounds and expiry. The fixture always blocks. Structural prequalification is the strongest result. Provenance, real forward evidence, operator approval, activation and rollback are separate gates. [Release manifest](PAPER_RELEASE_MANIFEST.md) |
| Runtime and testnet | Local paper sessions, Fleet, durable journal, backup verification, alerts, and a locked testnet foundation already exist. Live credentials, signer operation, venue reconciliation, independent restore/watchdog drills and funded authorization remain open. [Next-stage foundations](NEXT_STAGES.md) · [Roadmap](BTC_ROADMAP.md) |

## Reproduce the software checks

The tested Windows runtime is Bun 1.4.4. The portable binary on the current PC is under `../.tools/bun-1.4.4/bun-windows-x64/bun.exe` relative to the checkout if Bun is absent from PATH. In a fresh copy install root dependencies with `bun install --frozen-lockfile`. The terminal can build and show Workbench history with just the base install. To run Workbench jobs or their tests, install the separate package with `npm ci --prefix research/workbench --ignore-scripts --no-audit --no-fund`. The checkpointer adapter uses Bun SQLite. Its dependency's native installation script is unnecessary.

```powershell
bun run typecheck
bun node_modules/typescript/bin/tsc --project research/workbench/tsconfig.json --noEmit
bun test --timeout 20000 ./tests
bun test ./research/workbench/test
bun run build
bun node_modules/@playwright/test/cli.js test
```

Use a canonical test temp directory outside `data/`. Full Windows tests need loopback HTTP/WebSocket and junction support. A restrictive sandbox can prevent both. The desktop and mobile Research Lab browser tests use Microsoft Edge and start a fixture server with `PORT=0`, which lets the OS select the listening port. Same-origin checks use the bound port. Python reporting uses the pinned requirements from `research/requirements-reporting.txt`. Run the Python worker with that environment and `python -m unittest discover -s research -p test_btc_trial_statistics.py`.

The November 30 Windows verification passed both TypeScript checks, the production build, 750 root tests with one POSIX signal test skipped, 49 Workbench tests, all 14 desktop/mobile Edge cases and all five Python statistics and QuantStats tests. The local port 3001 dashboard was started with the verified build and showed the existing synthetic evidence. The independent observer inspection passed the 120-second sample. The subsequent Azure sustained run has a separate verified pass above.

For a fresh synthetic demo, choose a new named workspace. These commands exercise only the catalog fixture.

```powershell
bun research/workbench/src/cli.ts doctor
bun research/workbench/src/cli.ts init --workspace handoff-demo
$submitted = (bun research/workbench/src/jobs-cli.ts submit --workspace handoff-demo --run btc-demo --hypothesis synthetic-drift-demo | ConvertFrom-Json)
bun research/workbench/src/jobs-cli.ts work --workspace handoff-demo --job $submitted.job.jobId
bun research/workbench/src/jobs-cli.ts status --workspace handoff-demo --job $submitted.job.jobId
bun run scripts/paper-parity.ts --profile persistent-liquidity --format text
bun run scripts/paper-release-manifest.ts fixture --format text
```

The offline release fixture exits 1 with a blocked verdict by design. The default paper parity fixture illustrates the research replenishment policy. The persistent-liquidity profile is the exact-match check.

The publication checks covered 729 root tests with one Windows Unix `SIGTERM` skip, 43 Workbench tests with the actual synchronous SQLite checkpointer, four review-package helper checks, five Python reporting checks, and all 12 desktop/mobile Edge tests. The root, Workbench and review-helper typechecks and Vite build passed. A separate base-only staging export compiled, built and passed both Workbench API-view tests, and reproduced the exact hashed fee JSON bytes.

The packaging and verification paths now share the same source allowlist, including Workbench source and its lock. The tamper regression suite verifies each failure case on a small source fixture. The root dashboard job view reads the SQLite store without importing LangGraph. These fixes were made during pre-push verification.

## Kiro work and decisions to carry forward

For future implementation, start with the [December 1 Kiro roadmap execution notes](KIRO_ROADMAP_EXECUTION.md). They link the original playbooks, follow-up corrections, and the source-backed checks to run before any score or release.

Use the repo-backed Kiro conversation with the repository selected and **Claude Opus 5.5 High**. Wait for the full response. Open the existing response before starting a new chat. Verify repo revision explicitly, especially now that the original sandbox base `6a316bb` has been superseded. If the signed-in account cannot open a previous session, use this handoff and the published files with a new repo-backed session. Start from the current revision to avoid reapplying old layered patches.

| Session | Reuse its context for |
| --- | --- |
| [Source Audit of Bot Repository Implementation](https://app.kiro.dev/session/2b9ab901-a22d-4896-ae38-f71e3f147cfb) | Independent repo audit, terminal ownership decision, what to adopt behind ALGORY interfaces, and evidence gates for first BTC profit claims |
| [ALGORY P0b research trials registry](https://app.kiro.dev/session/8cfe0c99-0e05-4904-8327-36693f69a0f0) | Registry v2, Workbench fixture and durable jobs, dashboard actions and review, exact worker identity |
| [BTC paper release manifest verifier](https://app.kiro.dev/session/2500c47e-2312-44d7-9491-b3f61cac89b8) | BTC paper parity and offline release manifest, funding finality, evaluator preflight and review |

Patch deliveries were verified by SHA-256 before integration. The table records Kiro's exports. Local review added Windows process and browser checks, canonical engine validation, stricter input bounds and exact half-open funding alignment.

| Patch filename | Kiro export SHA-256 |
| --- | --- |
| `algory-workbench-job-controls.patch` | `f327db8d6c1d034b8aac71eac0d061ace0bd6b53ed70f964c4752db910ffa584` |
| `algory-workbench-cancellation-review.patch` | `1831d7a78583c8912dd611146b4a6ba20534b67de2d6a099833fbe522e284270` |
| `algory-paper-release-manifest.patch` | `f06db3ca7438c73f7e1a9bbd98f5fa630780110b81c61870e60061f5d2a0da08` |
| `algory-workbench-dashboard-actions.patch` | `14d5bc6a303e38759d742b3b9fdc885c10bb8ded64bfbaec8770e97d2487c2c3` |
| `algory-workbench-dashboard-review.patch` | `ee3db073c1131973df01afde75e590f037551cb1547bf287dba5f1cfebf112c1` |
| `algory-workbench-pid-identity.patch` | `1f20ef56e2d4aa30ed83ef53427ab9cdb6210fb51ce9b0a39478bb211cda1f2c` |
| `algory-holdout-funding-finality.patch` | `887ec2c3480a6047aa73d64ca90f8374ce22c03d65c51367a7d734ae82267101` |
| `algory-btc-preflight-binding.patch` | `f0441c3c67fecd3e306c661e152bc12cc39fbbb3aa3002357a3b0ee802f249f9` |

Local review bound release facts to the current evaluator and Standard schedule, bounded total evidence before file reads, corrected Windows subprocess and temporary-database tests, refused linked job sidecars, and made stale reconciliation compare the exact job event. Kiro's Linux sandbox could not complete the pinned SqliteSaver checks. Windows completed those tests using the actual local dependencies. The already integrated patches serve as work history.

## What remains and what to do next

The P0–P8 checklist has 41 of 83 entries checked, with 42 open including 8 gates and 2 optional entries. P0 is 25/32, P1 7/13, P2 1/6, P3 7/14, P4 0/4, P5 1/4, and P6–P8 0/10. This is an unweighted checklist count. The [roadmap](BTC_ROADMAP.md) explains the unfinished evidence and operational requirements.

The [operator runbook](BTC_OPERATOR_RUNBOOK.md) gives exact Windows and Azure steps for public archive recording and verification, funding exports, and offline rehearsals. The December 3 Windows retry ended at 22:45:54 IST after crossing the clock guard. Independent replay matched all 47,585 frames and reproduced the failure. The December 4 Azure exact-hour retry `ad59441a-4fab-43c9-81e6-ca766b05b109` passed. The watchdog pin and a fresh inspector matched 96,260 frames with zero coverage gaps. The detached 25-hour run `0a55e221-a07b-4881-94c4-ebb573c8e4e8` is targeting December 4 at 16:30 through December 5 at 17:30 IST. Both services and the warmup heartbeat were verified. [Pinned hour verdict and extended run](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)

December 4 engineering added a pinned offline shadow-veto comparator, a sealed model-cost receipt and an authenticated operator decision check. Local fixtures verify all three paths, including foregone wins, missing spend and signed substitution. The provider snapshot receipt and public funding bundle have independent read-back checks. Real forward evidence, operator enrollment, and single-slot runtime integration are still pending. [Paired shadow veto](BTC_TRIAL_STATISTICS.md#paired-shadow-veto) · [Operator decision signature](PAPER_RELEASE_MANIFEST.md#operator-decision-signature)

The December 4 funding refresh extended the independently verified public history by 18 mature hours and rebuilt 25 candidate-consistent public-pool comparisons. Recorder changes check for clock divergence at the final monotonic deadline and publish a distinct, bounded disk-verification phase. The currently running Azure copy uses the pinned launch package. [Funding refresh](LIGHTER_FUNDING_EVIDENCE.md#december-4-exact-hour-funding-evidence) · [Recorder watchdog](DATA_ENGINE.md#local-archive-watchdog)

The final December 4 Windows regression finished with 804 passing tests, one Unix-only signal fixture skipped, and zero failures. TypeScript and the production build passed. The Research Lab browser suite passed three times on each Edge layout using OS-assigned fixture ports. A separate desktop and mobile check rendered the actual hash-verified Azure audit with one complete hour, zero gaps, and the report digest. The Windows test log is `data/windows-regression-final-20261204.log`. The deployed Azure archive package still matches its original SHA-256. [Azure source-package procedure](BTC_OPERATOR_RUNBOOK.md#run-the-recorder-on-azure-with-the-pc-off)

Publication verification reran all 61 Workbench tests, 12 Azure dashboard tests and two Qualia inventory tests. The catalog verifies eight packaged records without opening machine-local inputs. [Published evidence](BTC_DATA_VERDICT.md#publication-and-evidence-custody)

The P1 plan-only review found that the first eligible decision occurs at the very end of a 25-hour window. The live run checks capture through warmup. A prospective plan needs a longer window for IOC receipts and enough achievable round trips for the frozen sample floor. The plan critic reports the arithmetic and the evaluator binding enforces it at freeze. [Plan review](BTC_PREREGISTRATION_DRAFT.md#plan-only-review)

The December 1 feed observer source package is now in the published evidence directory. Fresh Git checkouts with both conversion settings matched all 19 frozen observer and inspector files and eight Azure audit source hashes. Use the frozen source package for a historical replay and compare the real run artifacts with their independent pins. [Source custody](CLOUD_ACCEPTANCE.md#azure-student-subscription)

The plan-review follow-up passed 809 Windows tests and four review helper tests. One Unix-only signal fixture was skipped. Root and review helper typechecks, the production build, and both one-use rehearsals with the actual Python statistics worker passed. The Windows result is retained in `data/windows-regression-plan-final-20261204.log`.

1. **Qualify production coverage.** Inspect the finalized 25-hour Azure run against its watchdog pin and preserve the evidence. If it fails, compare venue publications and reconnects against the retained exact-hour pass and Windows diagnostics. The offline raw-lineage receipt and exact input tracker work against fixtures. Bind verified production coverage and funding settlement evidence before running a holdout. Both synthetic roles now have versioned, digest-pinned transcript replay. Real model dispatch and graph integration remain open. [Data verdict](BTC_DATA_VERDICT.md) · [Role transcripts](AGENT_WORKBENCH_EVIDENCE.md#record-and-replay-a-fixture-role-transcript)
2. **Prove the first BTC economics.** The 24-hour Azure feed report is independently verified, and the complete 51 MiB evidence remains on the VM. Secure a verified off-machine copy and separately re-audit continuous execution depth, corroborate funding and bind Standard fee and cost assumptions. Freeze one candidate and protocol, then admit one untouched holdout after the remaining gates pass. Evaluate net of spread, slippage, funding and fees against the frozen benchmarks and preserve the result.
3. **Reconcile forward paper.** Run the same qualified candidate and economics in replay and Paper. Account for market gaps, already-consumed depth, partial fills, restarts and funding boundaries. Collect the required forward evidence before release review. Link the Fleet session to strategy, version, order and stop evidence.
4. **Finish approval and operations.** The [offline rollback planner and SQLite rehearsal](PAPER_RELEASE_MANIFEST.md#rollback-planning-and-recovery-rehearsal) are implemented. The previous approval expires before a qualifying successor can be issued under the current policy. The rehearsal parks the slot, recovers from an interrupted write and writes one receipt on retry. The verifier can check an Ed25519 operator signature against an externally pinned identity. Complete enrollment, artifact custody, single-candidate activation and the audited park action, then verify the independent restore, watchdog and official signer vectors before authorized isolated Lighter testnet failure drills. A funded pilot requires qualified evidence and an explicit operator mandate with a bounded loss and stop conditions.
5. **Measure improvement.** Run the shadow-veto comparison on paired windows, including missed profitable trades and model cost. Only a qualified champion opens the challenger loop. Keep proposals and attempts in the registry and use new prospective windows. Scaling requires repeated evidence at each size.

After each completed work item, report what was implemented, exact verification, the roadmap delta, anything still blocked, and whether the operator needs to act. Keep this file, the roadmap and relevant feature docs in sync. The local `source-checkpoint-jobs-release-20261129.zip` is the byte-verified pre-publication source archive for the prior base; SHA-256 `24942503939a45ae6e3fae2daacdb29a2efcc6ed1b6fc08c6d171534276fbba9`. The Git revision that includes this file is the handoff for a different account.
