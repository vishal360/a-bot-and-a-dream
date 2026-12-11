---
qualia: writeup
---

# Reviewer reliability and recovery portability

Keep the deterministic reviewer as the approval gate for structured evidence. Use model output, if later tested, to propose objections and surface unknowns. For recovery, keep the current terminal and ledger boundary and require a portable, verified Workbench restore before migrating it. The synthetic terminal snapshot restored locally, but a byte-identical copy of the closed Workbench could not open its research evidence. [[claim:C-c8fcca682194]] [[claim:C-90e7e83cc769]]

## E. Deterministic report checks

The inputs are sealed synthetic backtest reports containing five kinds of claims: completed-bar timing, execution timing and quantity, signed funding, completeness of the trial registry, and the SHA-256 of a cited artifact. The test includes reassuring prose about completed inputs that contradicts or overstates what the evidence establishes. The rule reviewer verifies the cited data and exact report template. A proven fault produces `reject`; unresolved evidence without a proven fault produces `insufficient-evidence`; all checks must pass to approve. [[claim:C-e50b2f203925]]

The assessed method received a temporary input package with no gold file, used no network or credentials, and generated predictions before the scoring procedure read the pre-existing labels. The scoring procedure compared verdict, full fault-code set and cited evidence against the withheld key and rubric without reusing the reviewer's verdict function. This separates the scoring step from the assessed role; it is not a new blind dataset from an independent annotator, and both methods were scored on the same authored fixtures. The comparator approved every report without checking it.

| Measure on matched synthetic reports | Deterministic | Approve all |
| --- | ---: | ---: |
| False approvals, among 14 planted-fault and 1 unknown cases | 0/15 | 15/15 |
| Approvals on fault cases | 0/14 | 14/14 |
| Approvals on explicitly unknown cases | 0/1 | 1/1 |
| Exact verdict, fault set and evidence citations | 20/20 | 0/20 |
| Evidence-supported approvals, among eligible cases | 5/5 | 0/5 |
| Explicit abstentions | 1 | 0 |
| Median decision time, excluding one-time verification | 2.56 ms | <0.01 ms |
| Total processing time per evidence-supported approval, including one-time verification | 11.66 ms | Undefined |

Table: Reviewer measurements on the same 20 closed-schema synthetic reports. [[claim:C-bff3f54c906f]]

The 95% Wilson intervals for the false-approval fractions are 0–20.4% and 79.6–100%, respectively. These are descriptive intervals for small denominators; the authored fixtures are neither random nor representative of production reports. Repeating the deterministic check gave identical predictions, and an unsealed payload alteration caused the batch manifest check to refuse the input. [[claim:C-bff3f54c906f]]

There was no incremental paid service or compute cost in this run. A single external named-model reviewer and two independent external named-model reviewers were both **unexecuted**. No provider latency, cost, performance, or error independence can be inferred. Qualia Auto was the research agent, not a scored reviewer. For a future model comparison, freeze novel blind cases and text perturbations, keep gold out of both model contexts, predefine what counts as independent model diversity, and count unknowns and false approvals before comparing wall time or billed cost per supported approval. Even unanimous model agreement should not waive a deterministic failure or create operator approval.

## G. Crash boundaries and scope of restore

The fixture job worker was killed after trial admission, after publishing the backtest artifact, and after writing the terminal-seal status to the trial registry. The scoped job test requires each interrupted job to be visible, then explicitly reconciled and retried; the second attempt must finish with the same single trial group and its three artifacts. A separate SQLite checkpointer test kills the process at five workflow boundaries and checks for duplicate-free resume. Both complete suite runs passed. [[claim:C-bff3f54c906f]]

| Scope | First pass | Clean rerun | Clean wall time |
| --- | ---: | ---: | ---: |
| Job interruption, cancellation and checkpoint tests | 30/30 | 30/30 | 15.16 s |
| Offline terminal restore and backup safeguards | 8/8 | 8/8 | 0.13 s |
| Cold Chromium fixture, desktop and mobile | 2/2 | 2/2 | 12.53 s |

Table: Repeated scoped tests. Clean means new temporary fixture state with already installed dependencies; suites are repeated checks, not independent reliability trials. [[claim:C-bff3f54c906f]]

The terminal snapshot test restores a generated sealed SQLite backup into a new directory, preserves the inventory and emergency halt, and refuses incorrect snapshot or ledger hashes and live journal sidecars. Its browser counterpart boots a fresh fixture server and checks baseline reconciliation, read-only stale quotes during a disconnect, disabled order controls until feed recovery, and no page errors at the two fixture viewport sizes. Chromium used the repository's synthetic REST/WebSocket preload. This is application readiness in the fixture, not time to validated market readiness. [[claim:C-bff3f54c906f]]

The Workbench evidence store has a separate portability problem. A closed seed-7 synthetic Workbench with no nonempty WAL was copied into a clean directory. The copied persistent files matched the originals by SHA-256, but the public evidence command returned `trials.sqlite is bound to a different workspace or was replaced`. The source guard compares the trial registry's device and inode with the identity stored in the Workbench database. A same-filesystem rename retained that identity; on that control, the same dated and hash-pinned evidence projection matched, and resume retained the same artifact and registry closure. A deliberately wrong artifact pin withheld the affected item even though the projection command itself completed. A rename consumes the original location and does not provide backup or off-host recovery. [[claim:C-90e7e83cc769]] [[claim:C-bff3f54c906f]] [[claim:C-592afe316c4e]]

## Order of work

1. **P3, evidence workflow:** Keep the existing job/registry ownership and deterministic gates. Add a portable evidence package with a versioned manifest, explicitly pinned source hashes and a read-only verifier. Keep that verifier useful even if resuming jobs on a new host remains unsupported. Compare original and imported trial/artifact identifiers and the complete dated evidence projection.
2. **P6, independent recovery, in parallel with P3:** Implement and rehearse a new-directory, new-device import that validates source identity and integrity before binding destination identity. Do not edit the database identity guard in place or relax rejection of substitutes. Test tampered and incomplete packages, stale or unknown work, repeat import, and interrupted import. An independent host, fail-closed halt, watchdog and alert delivery still need separate drills. Venue/testnet work stays deferred pending fit and authority.
3. **P5, supervised release and rollback:** Preserve existing release pins and single ledger ownership. Require recorded local parking, evidence verification, and fail-closed restart before adding any host or scoring backend. Only consider rollback to a still-authorized version; otherwise keep the execution slot parked.
4. **P4, shadow models:** Defer reviewer-model and veto comparisons until the baseline and evidence chain can be frozen and restored. A fixture pass does not justify a challenger or establish an after-cost edge.

Migration recovery is not a file-copy timing problem. The observed copy attempt took about 43 ms and failed; the cost of a portable importer, independent recovery procedure and operational validation was not measured. [[claim:C-bff3f54c906f]] For planning, allow roughly **1–2 engineer-weeks** for a narrow evidence-only export, offline verifier and clean-host acceptance suite assuming one owner and the existing closed schema. Add a separate estimate once job resume, secrets, independent host monitoring, or ledger movement is in scope. This is an engineering estimate, not a benchmark or a schedule commitment. If the copying requirement is limited to retained research evidence, prefer an immutable evidence export over relocating active job state.

## Reproduction

The public source checkout was pinned at `1429675713a9afb08bd8ed291252715b0875d5ca`. [[claim:C-263d6270dfc7]] Work was done on workspace CPU. The browser build and npm packages were installed in a source-only disposable copy without `.git`, data, vault, credentials or captures. Setup used Bun 1.4.5, the top-level frozen `bun.lock`, the nested workbench's `npm ci --ignore-scripts`, and Playwright Chromium v1248. The recovery runner uses fresh fixture state and an environment without inherited application credentials; the test browser and server operate on loopback and exchange calls are stubbed.

- [[file:algory-direction-review/experiments/operations/protocol.md:Frozen protocol]]
- [[file:algory-direction-review/experiments/operations/run_reviewer.py:Reviewer runner]] and [[file:algory-direction-review/experiments/operations/reviewer-results.json:Review metrics and input hashes]]
- [[file:algory-direction-review/experiments/operations/run_recovery.py:Recovery runner]] and [[file:algory-direction-review/experiments/operations/clean-recovery.json:Clean-rerun commands, timing and log hashes]]
- [[file:algory-direction-review/experiments/operations/restore_workbench.py:Byte-copy and inode-preserving control]] and [[file:algory-direction-review/experiments/operations/workbench-restore.json:Projection, artifact and persistent file digests]]
