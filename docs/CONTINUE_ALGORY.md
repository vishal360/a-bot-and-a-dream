# Continue ALGORY on another account

Handoff for 2026-11-29. Open [vishal360/a-bot-and-a-dream](https://github.com/vishal360/a-bot-and-a-dream) on `main` and use this file as the starting point. The pre-publication base was `6a316bb0a55b9a1f56da9b5884867fe9ea141ce6`. Use the Git revision containing this handoff as the source checkpoint. The [BTC roadmap](BTC_ROADMAP.md) records the current gates. The [historical handoff](HANDOFF.md) preserves earlier decisions and work.

## Start the next Codex chat

On the same Windows PC, choose **Work in → This computer** and select the existing `deepseek-harness/default-workspace/a-bot-and-a-dream` checkout. Keep **Worktree** off for the first status read so the chat can see existing local evidence. On another machine, open a fresh checkout of the published revision. Local runtime state is available on the collecting PC. Use an isolated checkout for work that needs to change active observer dependencies.

> Continue my ALGORY project from the current GitHub main. Read docs/CONTINUE_ALGORY.md, docs/BTC_ROADMAP.md and docs/UPSTREAM_REUSE.md, then check Git status and the separate BTC observer. We chose Lighter BTC perpetual, market 1, and Standard regular IOC. The goal is a measured after-cost edge and a supervised self-improving terminal. Use Kiro for most substantive implementation, with the repo selected and Claude Opus 5.5 High. Let its response finish before sending another message. Verify the source revision, challenge the design, review the patch, run the real Windows tests, and integrate it. Start with fixture-only Workbench actions and the evidence-gated BTC evaluation work. Preserve the observer, the canonical trial registry and the central risk and order path. Update me after each completed milestone with what shipped, what passed, what remains and any decision you need. Keep this handoff and the roadmap current.

```powershell
git rev-parse --show-toplevel
git status --short --branch
git log -1 --format='%H %s'
git remote -v
```

Read files in place and preserve any subsequent operator changes. Git tracks source, tests, lockfiles and runbooks. The terminal ledger, vault and keys, market captures, observer reports, local fixture workspaces, logs, dependencies and recovery ZIPs are machine-local. An account on a different machine can reproduce the software fixtures from Git and needs separately supplied evidence to inspect this PC's run.

## Product choices

- **Scope.** Start with BTC perpetual on Lighter mainnet, market ID `1`, and move through research, forward paper, isolated testnet, an explicitly approved funded pilot, then scaling. A different commodity or venue would need data and connector work, market-hours and contract rules, its own cost and settlement evidence, and a fresh strategy evaluation. BTC remains the priority.
- **Decision with Kiro.** Keep ALGORY as the terminal and system of record. Adopt targeted components behind stable interfaces. ALGORY owns trial admission, holdouts, artifact identity, order intent, execution reservations, risk, fills, ledger and release. The agent workbench proposes and reviews. The deterministic backtest worker scores only through the governed runner.
- **Terminal design.** Vibe-Trading informed workflow grouping and inspectable task artifacts, OpenBB informed panel hierarchy, Jesse informed chart and trade context, and Fincept informed workstation ideas. ALGORY uses its own layout. The desktop rail groups Desk, Research and Operations. Phone users reach the ten screens through **Go to workspace**. Fleet's **Why? → Evidence brief** fields are timestamped, cited or explicitly unknown.
- **Operations.** Start and Stop target the launcher-owned port 3001 terminal. The separate read-only 24-hour observer has its own process and progress window. Mainnet order execution is locked. No assessed candidate, approved champion, live signer or profitable result was established by this delivery.

The [upstream decision record](UPSTREAM_REUSE.md) covers Vibe-Trading, Tauric TradingAgents, Bijective TRA, OpenBB, Fincept, NautilusTrader, TimesFM, Awesome Quant, ML4T, and the additional sources we evaluated. The ordering is driven by the next measurable bottleneck. Scores or agent counts from a comparison cannot qualify an ALGORY strategy.

## Read the active observer before touching the terminal

| Item | Recorded state |
| --- | --- |
| Sustained run | `aac7d65b-b929-4501-84d7-35139b122acd`, started 2026-11-29 07:24 IST |
| Progress window | **ALGORY BTC 24-hour feed progress** |
| Expected end | About 2026-11-30 07:24 IST if uninterrupted |
| 2026-11-29 13:25 IST heartbeat | 361 minutes observed, streaming, 0 sequence gaps, 110 stale events, 0 recording failures. No final report at this checkpoint. |
| Verified short run | `f49d4456-b08d-480b-9e12-1694b420fa7c`, healthy fraction 100%, 1,087 accepted frames, 114–118 ms clock uncertainty, report SHA-256 `121ac18b7c31e9fef7c6ea402a94ba859fc91d982663da6bbf7a76a2b2d148fb` |

```powershell
$run = 'aac7d65b-b929-4501-84d7-35139b122acd'
$dir = Join-Path 'data/acceptance' $run
Get-Content -LiteralPath (Join-Path $dir 'run.json') -Raw
if (Test-Path -LiteralPath (Join-Path $dir 'report.json')) {
    bun run scripts/inspect-lighter-acceptance.ts $run
}
```

The process ID in the current heartbeat belongs to the observer. Use its advancing timestamp and current process identity to establish liveness. After the report exists, require a verified completed report with `sustainedFeedAccepted: true`. If it fails, keep the run directory and use the reported clock, sampling, recording, feed and witness results to diagnose the cause. Policy requires at least 99% observed healthy time, a longest unhealthy interval of at most 30 seconds, a maximum sampling gap of 2.5 seconds and no more than 2 seconds of clock drift, alongside the other evidence checks. Heartbeat counters alone cannot determine the final verdict.

Windows originally reported Local CMOS Clock and failed the external-time preflight. Operator action restored an external time source. The first synchronized probe was over budget, and later probes passed after settling. Separate Windows and Linux short runs then showed intermittent stats-channel gaps. Raw probes also found arrival and publication gaps while book delivery was continuous. A later current-source Windows short run passed, so the independent 24-hour run could begin. The Ubuntu Chrony backend applies the same clock policy. The software review bundle format still records Windows process and time-service snapshots. Historical failures and the calm follow-up are recorded in the [BTC roadmap](BTC_ROADMAP.md), [feed diagnostic](LIGHTER_FEED_DIAGNOSTIC.md), [cloud runbook](CLOUD_ACCEPTANCE.md), and [foundation gate](LIGHTER_FOUNDATION_GATE.md).

Preserve the original process and its run directory. The 18 paths in `acceptanceSourceFiles` are byte-pinned. They include the root Bun manifest and lock, and shared observer/feed and paper-math sources. Git operations that only stage, commit and push leave the running files in place. Checkout, reset, root dependency changes, line-ending rewrites, and edits to those source files need an isolated copy while observation continues. To verify existing evidence, use the original checkout with matching source bytes. Git line-ending normalization can make a fresh checkout differ from the byte hashes even when it contains the same source revision.

## Use and verify the local dashboard

The verified launcher URL is [http://127.0.0.1:3001](http://127.0.0.1:3001/). Use the Start or Stop desktop shortcut or `Dashboard.cmd`. The launcher uses this checkout's runtime state and checks the PID, executable, process start time and script before stopping. Never substitute a kill by executable name or port.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/dashboard-control.ps1 -Action Status
Invoke-RestMethod http://127.0.0.1:3001/api/health
Invoke-RestMethod http://127.0.0.1:3001/api/agents/workbench
```

If the Workbench API returns `404` on the active local dashboard after a source update, check whether the managed server predates that route. Inspect the paper session, pending IOC, Fleet and shadow state before a dashboard-only refresh. Port ownership and shortcut setup are in the [Windows launcher guide](WINDOWS_LAUNCHER.md).

**AI agents → Agent Workbench** automatically discovers the newest named fixture. On this PC `algory-demo-20261129` contains the saved `btc-workflow` and `btc-job-demo` runs. `btc-job-demo` succeeded on its first attempt, with a completed synthetic trial, a proposal, a backtest result, and a `fixture-consistent` review. The terminal displays jobs and their effective states. Submission, work, cancellation, retry and reconciliation are available from the CLI. Dashboard action buttons remain a development item.

## Implementation and evidence inventory

| Area | What shipped and what the next owner should know |
| --- | --- |
| Public BTC inputs | The bounded candle collector sealed 25,920 contiguous 5-minute candles over 90 completed UTC days. It handles documented optional raw OHLC fields. The data is eligible for screening. The continuous quote/depth audit still needs a new qualified snapshot and a written execution-evidence verdict. [Candles](LIGHTER_CANDLES.md) · [Roadmap evidence](BTC_ROADMAP.md) |
| Funding | Fixed exclusive public API query bounds and retained 2,185 contiguous public hourly rows. The public comparison saw 25 candidate-consistent matched hours. Account-level payment amount, ordering, eligibility, rounding and finality remain to be established. [Funding evidence](LIGHTER_FUNDING_EVIDENCE.md) |
| Standard fees | The operator selected Standard regular BTC IOC, 0 bps maker and taker, with a published 300 ms venue taker delay. The local simulator was configured to the Standard profile and a 300 ms model delay. Actual measured latency has its own input. The holdout freeze validates the scoped JSON bytes and SHA-256 `09d0abb373584d89817900efebad83f7e5a22341cb58ae1e3049e9c52566e3b7`. Git keeps this evidence file in LF on Windows. Evaluator v3 and Paper share exact decimal fee arithmetic. The adverse Standard lane widens spread and increases modeled delay while retaining the selected fee rate. [Fee artifact](../research/lighter-btc-standard-fee.json) · [Lighter schedule](https://docs.lighter.xyz/trading/trading-fees) |
| Registry and scoring | Registry v2 supplies immutable trial identity, distinct lanes, verified backup migration and one-use prospective holdouts. The hourly long/flat breakout draft and draft preregistration remain unscored. No prospective holdout was registered, admitted or consumed by this delivery. [Registry](RESEARCH_TRIALS.md) · [Preregistration](BTC_PREREGISTRATION_DRAFT.md) |
| BTC evaluator | Causal completed bars, time-aligned snapshots and funding, depth/fee/latency modeling, benchmarks, exact input hashes, reproducible base/adverse outputs, and explicit unknowns. The capture-depth converter binds bounded frame sets to complete snapshot-rooted evidence. Paired `arch` / QuantStats outputs reconcile on the same UTC equity samples. [Evaluator](BTC_EXECUTION_EVALUATOR.md) · [Statistics and reporting](BTC_TRIAL_STATISTICS.md) |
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

Use a test temp directory outside `data/`. Full Windows tests need loopback HTTP/WebSocket and junction support. A restrictive sandbox can prevent both. Desktop and mobile browser projects use Microsoft Edge and start their own fixture servers. Python reporting uses the pinned requirements from `research/requirements-reporting.txt`. Run the Python worker with that environment and `python -m unittest discover -s research -p test_btc_trial_statistics.py`.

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

Use the repo-backed Kiro conversation with the repository selected and **Claude Opus 5.5 High**. Wait for the full response. Open the existing response before starting a new chat. Verify repo revision explicitly, especially now that the original sandbox base `6a316bb` has been superseded. If the signed-in account cannot open a previous session, use this handoff and the published files with a new repo-backed session. Start from the current revision to avoid reapplying old layered patches.

| Session | Reuse its context for |
| --- | --- |
| [Source Audit of Bot Repository Implementation](https://app.kiro.dev/session/2b9ab901-a22d-4896-ae38-f71e3f147cfb) | Independent repo audit, terminal ownership decision, what to adopt behind ALGORY interfaces, and evidence gates for first BTC profit claims |
| [ALGORY P0b research trials registry](https://app.kiro.dev/session/8cfe0c99-0e05-4904-8327-36693f69a0f0) | Registry v2, Linux clock/funding work, prospective holdouts, Workbench fixture, durable jobs, cancellation and reconciliation review |
| [BTC paper release manifest verifier](https://app.kiro.dev/session/2500c47e-2312-44d7-9491-b3f61cac89b8) | BTC paper parity and offline release manifest |

Latest patch deliveries were verified by SHA-256 before integration. The published source includes Windows and local-scope adjustments.

| Patch filename | Kiro export SHA-256 |
| --- | --- |
| `algory-workbench-job-controls.patch` | `f327db8d6c1d034b8aac71eac0d061ace0bd6b53ed70f964c4752db910ffa584` |
| `algory-workbench-cancellation-review.patch` | `1831d7a78583c8912dd611146b4a6ba20534b67de2d6a099833fbe522e284270` |
| `algory-paper-release-manifest.patch` | `f06db3ca7438c73f7e1a9bbd98f5fa630780110b81c61870e60061f5d2a0da08` |

Local review bound release facts to the current evaluator and Standard schedule, bounded total evidence before file reads, corrected Windows subprocess and temporary-database tests, refused linked job sidecars, and made stale reconciliation compare the exact job event. Kiro's Linux sandbox could not complete the pinned SqliteSaver checks. Windows completed those tests using the actual local dependencies. The already integrated patches serve as work history.

## What remains and what to do next

The P0–P8 checklist has 33 of 81 entries checked, with 48 open including 9 listed gates and 3 optional entries. P0 is 20/32, P1 5/12, P2 1/6, P3 6/13, P4 0/4, P5 1/4, and P6–P8 0/10. This is an unweighted checklist count. The [roadmap](BTC_ROADMAP.md) explains the unfinished evidence and operational requirements.

1. **Build now in parallel with observation.** Let Kiro implement fixture-only queue submission, worker launch, cancellation, retry, and status in the terminal using the audited Workbench CLI and registry. Keep named local fixture scope and durable job state. Verify from desktop and mobile, including duplicates, failed jobs, retries, slow work and restart. Then connect a typed, evidence-grounded BTC Researcher and Independent Reviewer to the deterministic Backtest Worker. The Strategy Designer and Portfolio & Execution Adviser follow when their evidence and contracts qualify.
2. **Prove the first BTC economics.** Re-audit frozen depth after coverage improves. Independently inspect the final feed report, bind qualified books, funding and Standard fee assumptions, freeze one candidate and protocol, and admit one untouched holdout only after the gate checks pass. Evaluate net of spread, slippage, funding and fees against the frozen benchmarks. Record rejection or inconclusive evidence and retain the result.
3. **Reconcile forward paper.** Run the same qualified candidate and economics in replay and Paper. Account for market gaps, already-consumed depth, partial fills, restarts and funding boundaries. Collect the required forward evidence before release review. Link the Fleet session to strategy, version, order and stop evidence.
4. **Finish approval and operations.** Add authenticated release provenance, the approved-artifact record, single-candidate activation, audited rollback, an independent backup restore and watchdog, official signer vectors, then authorized isolated Lighter testnet failure drills. A funded pilot requires qualified evidence and an explicit operator mandate with a bounded loss and stop conditions.
5. **Measure improvement.** Run the shadow-veto comparison on paired windows, including missed profitable trades and model cost. Only a qualified champion opens the challenger loop. Keep proposals and attempts in the registry and use new prospective windows. Scaling requires repeated evidence at each size.

After each completed work item, report what was implemented, exact verification, the roadmap delta, anything still blocked, and whether the operator needs to act. Keep this file, the roadmap and relevant feature docs in sync. The local `source-checkpoint-jobs-release-20261129.zip` is the byte-verified pre-publication source archive for the prior base; SHA-256 `24942503939a45ae6e3fae2daacdb29a2efcc6ed1b6fc08c6d171534276fbba9`. The Git revision that includes this file is the handoff for a different account.
