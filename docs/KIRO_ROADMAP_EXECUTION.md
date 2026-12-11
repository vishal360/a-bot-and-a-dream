# ALGORY roadmap execution notes

**December 12, 2026 checkpoint:** [current disposition, evidence and complete change inventory](ALGORY_CHECKPOINT_20261212.md). The canonical [BTC checklist](BTC_ROADMAP.md#backlog) is **44/83 (53.0%), 39 open**.

December 1, 2026. Kiro reviewed the connected `vishal360/a-bot-and-a-dream` repository at published revision `735b957387d4ca1d0fb3464ec83d8facda0cba6c` and received a summary of the unpublished Windows work. Use [the current handoff](CONTINUE_ALGORY.md) for checkout and runtime instructions and [the BTC roadmap](BTC_ROADMAP.md) for gate status.

## Starting point

- The product stays focused on Lighter BTC perpetual, market 1, through Standard regular IOC. The published 300 ms delay is the baseline floor in the local structural preflight. Executable size, spread and end-to-end latency remain evidence inputs.
- The local checkout has the synthetic Workbench dashboard, durable job actions, and native Windows process identity recovery. Existing Workbench roles use deterministic fixtures. A crash after admission can retry the same synthetic trial; the one-use prospective holdout rules are stricter.
- The offline BTC preflight checks structure, exact bytes and configuration. It explicitly leaves candle and depth provenance, coverage qualification and the frozen binding pending. The independent 24-hour feed report answers a feed-operability question. A successful report still leaves capture-window qualification, economics and forward paper to be proved separately.
- The local evaluator and holdout validator agree on the half-open UTC window. Funding through `end - 3600` is required, including explicitly zero hours. Every supplied settlement row must be mature when observed and the observation time cannot be in the future.
- At the December 1 03:54 IST check, the new observer was streaming after 4 h 37 m with seven stale-feed disconnects, zero sequence gaps and zero recording failures. It had no final report. Recheck live status through the handoff before using that observation in a decision.

## How to use the notes

Treat designs as implementation proposals until the matching code, fixtures and gate evidence exist. Start from the current local files, since some published modules predate the local preflight, funding change and Workbench controls. Give each new change one reviewable purpose and its own tests. Preserve the 18 byte-pinned observer sources while that process is collecting.

1. Work first on exact evidence provenance and a synthetic-only freeze-to-seal rehearsal. In parallel add the first Workbench specialist contracts to the existing synthetic graph.
2. Recheck the observer report independently when complete. Review a qualified archive interval separately, establish funding semantics and freeze the research choices before viewing the prospective window. Holdout admission is one transaction and the holdout stays spent after a post-admission crash.
3. Replay the same frozen version and inputs through the evaluator and Paper. Establish parity and earn forward evidence before asking for release approval. The structural release verifier, a fixture result, and a model's recommendation carry no activation authority.
4. Keep any champion or challenger change supervised. Complete the independent backup and restore, watchdog, signer checks and testnet drills before asking for a funded pilot. The operator controls any subsequent rollout.

## Kiro source notes

These are the original Markdown exports from the three repo-backed sessions using Claude Opus 5.5 High. Their hashes were checked before copying to this checkout. Start with the corrections section and the current local sources if an original note and a follow-up differ.

| Review | Where to start |
| --- | --- |
| Evidence, one-use trial, Paper | [P0–P2 implementation playbook](kiro/algory-kiro-btc-implementation-notes.md) and [synthetic rehearsal and failure matrix](kiro/algory-kiro-btc-fixture-addendum.md). Read the final BTC design corrections below before building this fixture. [BTC session](https://app.kiro.dev/session/2500c47e-2312-44d7-9491-b3f61cac89b8) |
| Workbench through rollout | [P3–P8 implementation playbook](kiro/algory-kiro-workflow-release-notes.md) and [Workbench safety and rollback addendum](kiro/algory-kiro-workflow-safety-addendum.md). The addendum corrects the spend and approval assumptions in the broad plan. [Workbench session](https://app.kiro.dev/session/8cfe0c99-0e05-4904-8327-36693f69a0f0) |
| Independent critical path | [Initial review](kiro/algory-kiro-critical-path-review.md) followed by [errata and power-analysis addendum](kiro/algory-kiro-critical-path-addendum.md). Use the addendum for stale-feed context, funded benchmark behavior and the decision taxonomy. [Original source-audit session](https://app.kiro.dev/session/2b9ab901-a22d-4896-ae38-f71e3f147cfb) |
| Observer and archive operations | [Read-only triage card](kiro/algory-kiro-observer-operations.md) and the source-checked notes below. This covers live PID versus stale display, absent or invalid reports, Windows clock and power logs, fallback hosts, and a pass with insufficient execution coverage. |

## Decisions to record before the first window

| Decision | Working direction |
| --- | --- |
| Historical data disposition | Treat already reviewed history as development unless the project can establish non-use for the specific hypothesis. A prospective evaluation starts after the protocol is frozen. |
| Minimum meaningful edge and detectable effect | Choose the units, practical threshold, benchmark policy, desired sensitivity and cost stresses before the window. Estimate power using development data and sensitivity assumptions. Use observed closed trades and dependence, not the raw number of hour marks. The current evaluator is capped at 750 hours and has 24 hours of in-window warmup. If those limits make the test underpowered, record whether the goal is a feasibility check or a new reviewed evaluator design. |
| Liquidity and benchmark fairness | The funded benchmark targets a fixed long quantity each hour. Once filled, there is no further entry while at target. Remaining quantity can be retried. Measure how persistent side/price consumption affects the benchmark and strategy on development fixtures. Freeze the policy and reporting window before viewing prospective results. |
| Prospective failure rules | Cover feed failure, missing provenance, insufficient sample, a completed economics miss, and a crash after admission separately. No admissible trial is created by preflight refusal. After admission the same holdout cannot be scored again. |
| Models, release and operations | Obtain an explicit spend ceiling before provider calls and operator decisions on backup destination, watchdog, testnet authority and any eventual pilot mandate. Use fixture budgets and isolated dry runs for engineering. |

## Review notes that affect priority

- The independent source audit prioritizes evidence, measurable cost inputs and a feasible test before wider agent work. The workflow review identifies a small parallel fixture slice. The existing restart and duplicate tests already cover the basic synthetic Workbench contract. The immediate product increment is a typed Researcher and Independent Reviewer around the existing deterministic worker. Broader roles and UI work depend on a useful evidence contract.
- The initial audit's stale-event forecast was based on an older reported snapshot. Use the actual run ID and report for any diagnosis. The paired estimates of returns, trade counts and block lengths in that review are scenarios. They are not observed strategy results, minimum acceptable returns, or chosen preregistration values.
- Model output stays within typed proposals and references to scoped records. Validate both numeric values and the renderer's coverage of allowed claims. A source-import check adds regression coverage, while the broker and process capability boundary enforce access and spending in a model-backed run.
- Keep a single fenced activation slot. The approval and desired version can be recorded atomically in the local ledger. Actual disarming, reconciliation, fencing and a confirmed safe handoff need durable stages with their own restart checks.
- The v2 registry treats a holdout as consumed after the admission transaction commits. In the statistical addendum, treat any proposed post-crash recompute as work for review. Verify existing sealed bytes without rerunning the holdout. Reconcile a dead, unsealed trial to interrupted and retain its consumed window.
- The evaluator and funding caps are 750 hours. The existing protocol is tighter at 31 days (744 hours). A longer single holdout also needs a reviewed protocol change. The local reporting environment has `arch==8.0.0` and exports `arch.bootstrap.optimal_block_length`. No power calculation or prospective test was performed for these notes.
- Power planning should apply the proposed full decision rule jointly on the same resampled time blocks across benchmarks and mandatory stress cases. Compare power at a plausible effect **above** the minimum meaningful effect if the rule requires its lower bound to exceed that threshold. Resampling each benchmark independently or counting hourly marks as trades would give the wrong test.
- Use one-way hashing for the freeze. Commit the engine and dependency identity first, the binding document second, and the protocol third. The existing binding's protocol hash must change in a versioned schema before the protocol can pin the binding digest. Future capture bytes are sealed later by an independent input verifier and tied to the existing registration before it is consumed.

## Final BTC design corrections

The follow-up in the BTC session superseded parts of the synthetic rehearsal. This is the version to build against.

1. The three projected frames per hour in the 30-hour example exercise execution mechanics. For continuity, generate a separate raw capture witness with snapshot-rooted nonce chains, anchored clocks, and dense frame cadence. Run `auditArchive` first and require the declared complete buckets. Test the threshold on both sides, a nonce break, resnapshot, capture roll and a real process restart with a new monotonic origin. Only then project the hourly mark and fill windows and prove that the projection retains all eligible frames. A short dense fixture can cover CI while a seeded long fixture checks volume and performance.
2. Verify large evidence files before the SQLite write lock. Use a private, content-addressed, retained snapshot whose manifest is written last. Hash exactly the private buffers or read descriptors that the evaluation will use, verify provenance and independently anchor the manifest digest. In `BEGIN IMMEDIATE` recheck the registration and overlap/consumption facts, bind the verified digest, and insert the trial and use rows. Run no large file hashes or evaluation under that lock. After commit, give the evaluator the verified inputs only.
3. Reserve the future window at registration and reject overlapping evidence reads or trial admissions across governed non-holdout lanes. At actual admission check prior-use spans and capture/digest identities. A separately recorded custody and access attestation is still required for human access or a lane that cannot prove its inputs. Preserve amendments and abandonment as proposed append-only records.
4. Keep one primary Standard lane and preregister mandatory stress cases as vetoes. Record each evaluated scenario under the same one-use holdout. Each lane must carry the same input identity, or an explicit, frozen deterministic transform that can be independently recalculated. Shared data makes the scenarios correlated, so they do not provide independent evidence. The compact decision vocabulary is `passed-criteria`, `not-promoted` with a reason, and `inconclusive`. A crashed, interrupted trial has no economic verdict. The existing tests already cover one winner, a crashed admitted worker, and refusal of re-admission after reconciliation. The future runner also needs this proof end to end.
5. Validate the power design without prospective outcomes. The current statistics worker jointly resamples the two benchmark differences inside one payload. Shared block indices across stress cases need an explicit implementation and test. Report the chance of a pass, a false pass at the floor, and inconclusiveness under realistic development scenarios. If the 744-hour ceiling prevents useful sensitivity, choose a feasibility-only aim or review a longer design before the freeze.

## Workbench and release corrections

- Keep the initial fixture deterministic, with a fake-provider test lane behind the same typed contract. It needs one scoped evidence pack and one existing deterministic backtest worker. Validate omissions, source scope, both observation and availability cutoffs, and numeric transformations. Structured “Unknown” requires an actual evidence gap. Keep arbitrary source text as data and keep role code outside the registry, release and execution capabilities.
- Deterministic roles do not reserve provider spend. Real attempts must reserve before dispatch under a durable, deduplicated attempt identity. An uncertain or timed-out charge remains reserved conservatively until reconciled. Reuse the accounting policy while isolating Workbench records from the legacy shadow runtime's counters. An operator-wide spending cap needs explicit accounting across both paths if both are enabled.
- The current permissive legacy promotion state is unsuitable as the fallback for a strict release slot. Missing, stale, aborted or restarted strict activation remains disarmed. Prove no overlapping writers, no automatic restart, and no reuse of spent approval. Keep authenticated reconciliation for unknown venue orders distinct from an atomic local row update.

## Observer triage notes

- The holdout feed gate already requires exactly BTC market 1 in the report and metadata. The historical Windows launchers target BTC and ETH from an older checkout. One starts and reconfigures Windows Time and the scheduled task also requests a forced resync. Treat both launchers as historical references. For the active retry, use the exact run ID in the current handoff.
- Stale and disconnect counters provide context. Acceptance also checks the duration-weighted healthy fraction, longest unhealthy stretch, maximum sample gap, clock integrity, recording integrity, and snapshot-rooted witness completeness. The forecast's reconnect budget is a planning estimate.
- A recent heartbeat means the observer has reported progress. Check PID identity and heartbeat advancement independently. Use the read-only reader with delete sharing in the triage card if manually opening `run.json` on Windows. The publisher replaces that file atomically, and a viewer holding it open can interfere.
- The standalone inspector checks report and artifact integrity. Holdout freeze additionally checks the required source hashes against the intended project files. Preserve the exact observed source bytes and original failed and completed evidence. Git line endings can change file hash identities. Publication needs its own traceable byte-for-byte verification and separate authorization.
- A sustained pass still leaves the independent archive and depth qualification open. A new host or run has its own clock and evidence verdict. A run interrupted by host failure cannot resume inside the original uninterrupted observation window.

## Commands already in the checkout

Use the Bun executable and temporary-directory setup in [the continuation handoff](CONTINUE_ALGORY.md#reproduce-the-software-checks). Keep fixtures and generated reports outside the operator's stores. Specify absolute test paths or use the project's test entrypoints to avoid discovering older sandbox copies by substring.

| Check | Existing entrypoint and what to retain |
| --- | --- |
| Observer | Read the current run ID from the continuation handoff, then run `pwsh -NoProfile -File scripts/check-status.ps1 -RunId <run-uuid>`. After the report appears, run `bun run scripts/inspect-lighter-acceptance.ts <run-uuid>`. Retain exact report, capture and source identities. |
| Capture and depth | `bun run scripts/audit-archive.ts --archive <sealed-archive> --market BTC --out <new-report>`. See `bun run scripts/extract-btc-depth.ts --help` for exact window, precision, level and hourly projection flags. Retain the audit and full projection envelope. |
| Protocol dry run | `bun run scripts/research-holdouts.ts validate --protocol <file.json>`. Record the digest and open gates. The prospective runner and freeze schema additions are future work. |
| Evaluator and statistics fixture | `bun run scripts/btc-evaluator-smoke.ts --statistics`. Run the Python suite through the isolated reporting interpreter and preserve the common UTC equity grid. |
| Paper parity fixture | `bun run scripts/paper-parity.ts --profile persistent-liquidity --format text`. Repeat with a deliberate fee mismatch and expect a failed comparison. Record the first divergence and its cause. |
| Release fixture | `bun run scripts/paper-release-manifest.ts fixture --format text`. Expect the fixture to be blocked. |
| Workbench | Typecheck the Workbench project, run its pinned SqliteSaver integration suite, then run `bun node_modules/@playwright/test/cli.js test e2e/workbench-actions.pw.ts` after building the browser assets. Verify stable job, trial and artifact identities across a crash and retry. |
