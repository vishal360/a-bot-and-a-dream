# Research trials registry (ALGORY BTC roadmap P0b)

A shared, local record of every scored research evaluation, written **before** the first
candidate is scored. It exists so that BTC research on Lighter can state honestly how many
configurations were tried, on which exact inputs, with which code, and how each attempt ended,
including failures, interruptions, cache hits and reruns.

ALGORY remains the sole authority for orders, risk and the paper ledger. The registry grants
nothing: it never installs `research/promotions.json`, never changes risk limits, and is not read
by execution, fleet automation or order paths. A trial record is provenance, not approval.

## Where it lives

| Item | Value |
| --- | --- |
| File | `data/research-trials.sqlite` (git-ignored by `data/*`), separate from `data/terminal.sqlite` |
| Override | `ALGORY_RESEARCH_TRIALS_DB=<path>` (server and every CLI) |
| Server default | `<server cwd>/data/research-trials.sqlite` |
| CLI default | `<repo root>/data/research-trials.sqlite` (same file when the server runs from the repo root) |
| Code | `src/research-trials.ts` (registry), `src/research-lab-trials.ts` (Research Lab lane), `src/research-trial-lanes.ts` (HTTP replay lanes) |
| Inspection | `scripts/research-trials.ts` |

The CLI graders and the inspection CLI never open `data/terminal.sqlite` for writing. The inspection
CLI opens it read-only, and only when it exists, to count unregistered history.

Registry identity: every registry file has exactly one `trials_meta` row and one of two exact
layouts. **v1** (`algory-research-trials-v1`) holds trial groups only. **v2**
(`algory-research-trials-v2`) is v1 plus the prospective holdout book. Fresh files are created
as v2 and stamped with SQLite `application_id` `0x414c4754` ("ALGT"). Opening a path first
classifies the existing file from one read snapshot. Nothing persistent changes before that:
no journal-mode switch, stamp, schema creation or write.

- **New:** a missing, zero-byte or genuinely empty SQLite file (no objects, `application_id`
  0, `user_version` 0) is initialized as v2.
- **v1:** the file must match the exact v1 layout, compared row by row against `sqlite_master`
  (type, name, table and stored CREATE SQL): every table, named and automatic index,
  `sqlite_sequence`, and all eight immutability triggers. Its meta row must say v1. A
  first-release file without the stamp is accepted; read-only opens leave it unchanged and a
  writable open stamps it. v1 files keep working for every trial lane. They are never migrated
  implicitly, and holdout operations on them are refused.
- **v2:** the exact v2 layout, a v2 meta row, and the ALGT stamp. An unstamped v2 file never
  existed legitimately and is refused.
- **Refused:** anything else fails closed and stays byte-identical, still in its original
  journal mode and unstamped. That includes a partial registry, a removed or altered trigger
  or index (same name, different SQL), extra objects, a missing, extra or other-version meta
  row, a nonzero `user_version`, a foreign file with look-alike names, `data/terminal.sqlite`,
  and non-SQLite files. The error names the missing, unexpected or altered objects.

A misconfigured `ALGORY_RESEARCH_TRIALS_DB` or `--db` therefore cannot modify another database,
and a weakened ledger cannot accept rows. Every write re-checks, inside its `BEGIN IMMEDIATE`
transaction, that the file still has the exact layout of the version verified at open. So a
trigger dropped after open blocks later writes, and a v1 handle refuses to write once another
process has migrated the file ("schema changed ... reopen it"). The connection is closed when a
check throws. Concurrent first initialization is serialized: each opener re-checks under
`BEGIN IMMEDIATE`, and only the first creates the schema. Both layout digests are pinned in tests
(`trialsLayoutDigest('v1' | 'v2')`); the v1 digest was measured from a genuine first-release
file. Any DDL change is therefore a deliberate schema-version change.

Concurrency: WAL mode, `synchronous=FULL`, `busy_timeout=5000`, every write in `BEGIN IMMEDIATE`,
plus up to 4 retries with backoff on `SQLITE_BUSY`. The server and any number of CLI runs can write
at the same time.

## Data model

* **Group**: one evaluation unit. That is one Research Lab submission, one HTTP replay, or one CLI
  grader run. It has a UUID, `lane`, `kind`, `status`, an immutable `identity` JSON and an
  `evaluationHash`.
* **Candidates**: one row per enumerated configuration (`ordinal`, `configId`, `strategyId`,
  resolved `params`, strategy `artifactHash`). A grader run over N configs records N candidates.
  It never counts as one hypothesis.
* **Inputs**: ordered rows, in the order used: `role`, a bounded `ref` (file name or label, never an
  absolute path), `sha256`, `bytes` and `count`. Raw files are hashed from the exact bytes the
  script parsed. Derived series are hashed as the normalized values passed to the evaluator: the
  `klinesDigest` of train and holdout candles, `researchHash` of request candles or funding events,
  and the capture's verified content hash.
* **Identity** (immutable, at most 64 KiB) holds the lane, candidate list digest, input list digest,
  membership (`single`, `default-builtins`, `default-builtins-and-research`, `configs-file` or
  `attempts-file` with the file's SHA-256), bounded scalar config, input/config digest, and engine.
  The engine records the Bun version, platform, arch and the SHA-256 of every repo source reachable
  by relative imports from the entry point (replay helpers, walk-forward split, quality gate,
  `research/spa_verify.py` where the verifier is used), plus extras such as `simulatorVersion` and
  `requirementsSha256`. Research Lab reuses `researchEngineIdentity()` unchanged.
  `evaluationHash` excludes kind, refs, time and owner, so repeating an identical evaluation yields
  the same hash.
* **Terminal seal** (at most 16 KiB, recorded exactly once): `status`, `recordedBy`, `reconciled`,
  and optionally `outcome`, `resultSha256`, `resultRef` (`runs:<id>`, `research_jobs:<id>` or
  `research/verdicts/<file>`), a few numeric `metrics`, and `error {kind, sha256, preview≤160}`.

SQLite triggers reject any UPDATE or DELETE of identity, candidates or inputs. They also reject a
second terminal and a re-bound external reference. Repeating the identical terminal is a no-op, so
retries are safe. Admission with a caller-supplied ID is idempotent for the same identity and
refused for a different one.

### Kinds and statuses

| Kind | Meaning | Counted as |
| --- | --- | --- |
| `execution` | New evaluation | `independentCandidateEvaluations` (every candidate, any status except `not-started`) |
| `rerun` | Explicit exact Research Lab rerun of retained input | `exactRerunCandidateEvaluations` |
| `cache-hit` | Served from an existing Research Lab job; nothing scored | `cacheHitGroups`, status `not-evaluated` |

Statuses: `started`, then exactly one of `completed`, `inconclusive` (scored but insufficient, for
example too few equity samples or Research Lab `insufficient`), `failed`, `cancelled`,
`interrupted`, `not-started` (admitted, but a downstream refusal prevented scoring) or
`not-evaluated` (cache hit). Failed, inconclusive, cancelled and interrupted executions still count
as attempts. `distinctExecutionIdentities` shows how many execution attempts were unique.

## Covered lanes (inventory at baseline `6a316bb`)

| Lane | Entry point | Admitted after | Terminal |
| --- | --- | --- | --- |
| `research-lab` | `POST /api/research/jobs`, `POST /api/research/jobs/:id/rerun` | Request validation and the single-worker pre-check, before `ResearchJobs` reserves the job or spawns the worker | Derived from `research_jobs` by `sync()` at startup, on cancel, after submit and every 2 s. Always `reconciled: true`, with `resultSha256` equal to the `research_result_seals` hash |
| `fleet-capture-replay` | `POST /api/fleet/backtest` | Capture, market, strategy and params validated | `completed`, or `inconclusive` when funding-ineligible; `failed` on a replay or save error; `resultRef runs:<id>` |
| `fleet-capture-replay` | `scripts/btc-nautilus-ioc-mechanics.ts run` | Fixed plan, portable runtime, Standard fee and sealed capture pinned before matching | Native matcher agreement or divergence sealed to `report.json`. Coverage shortfalls are `inconclusive`. The comparison carries no strategy score. [Mechanics protocol](BTC_IOC_MECHANICS.md) |
| `legacy-domain-backtest` | `POST /api/backtest` (synthetic or uploaded bars) | Config and bars validated | `completed` / `failed`; outcome `synthetic-demo` or `uploaded-unverified` |
| `capture-spa-screen` | `scripts/research-promote.ts` | Capture verified, candidates and params resolved, before the first replay | `inconclusive` (fewer than 2 eligible, or under 102 observations), `completed` (`screen-not-pass` / `screen-pass-not-promoted`), `failed` otherwise |
| `history-walkforward` | `scripts/research-walkforward.ts` | Quality gate and split, before the train lane | `inconclusive` (train samples), `completed` (`holdout-survivors` / `no-holdout-survivors`), `failed` otherwise |
| `history-walkforward` | `scripts/btc-funding-boundary-screen.ts` | Exact development plan, engine and candle pins before any returns | `completed` with `park` or `development-screen-passed`, or `failed`; no validation authority |
| `own-captures-walkforward` | `scripts/research-own-captures.ts` | Split, before the train lane. INSUFFICIENT exits before scoring are not trials | `inconclusive`, `completed`, `failed` |
| `prospective-holdout` | `scripts/btc-holdout-runner.ts score` via `ResearchTrials.admitHoldoutTrial` (v2) | Closed window, signed qualification and frozen inputs before the transaction | Sealed decision or failure. The holdout stays consumed regardless. [Production runner](BTC_HOLDOUT_RUNNER.md) |

Research Lab cross-reference: the group stores `{system: 'research-jobs', db: <hash of the research
DB path>, id: <jobId>, ref: {attemptId, evidenceId}}`. Research Lab files are untouched. The
research-jobs, research-lab, worker and strategy sources are hashed into the Research Lab engine,
so leaving them unchanged keeps exact rerun, export and cache reuse working for existing rows.
`/api/research/attempts` and the job, evidence and catalog APIs are unchanged. Submit, rerun and
cancel return the same job objects as before. The two replay endpoints add a
`trial: {id, terminalRecorded}` field to their response.

CLI reports gain `researchTrialId`, and their `resultSha256` is the SHA-256 of the report bytes
written.

### Explicit omissions (not trials, or not covered)

* `scripts/research-sweep.ts` only enumerates candidate definitions. It is not a trial. Its attempts
  file becomes the `attempts-file` membership digest of the walk-forward run that scores it.
* `GET /api/feeds/lighter/replay`, `scripts/replay-lighter.ts` and acceptance and drill scripts
  validate feed integrity. They score no strategy.
* Paper fleet bots, agent shadow decisions and `research/conformal_calibration.py` are prospective
  paper or journal outcomes, not backtest trials.
* Running `research/spa_verify.py` directly, ad-hoc scripts, notebooks, and work outside this
  checkout are not recorded.
* Pure functions (`replayKlines`, `replayStrategy`, `runResearch`, `ResearchLab.run`) and tests have
  no ledger side effects by design. A new caller that scores must admit a trial itself.

## Commands

```
bun run scripts/research-trials.ts summary [--limit 20]       # export-safe JSON: totals, per-lane counts, recent groups, unregistered history
bun run scripts/research-trials.ts list [--lane L] [--status S] [--limit 50]
bun run scripts/research-trials.ts show <trial-id>            # local only: candidates, inputs, host/pid, error preview, digest check
bun run scripts/research-trials.ts export [--out <new-file.json>]   # same content as summary; stdout unless --out
bun run scripts/research-trials.ts reconcile --dry-run        # list started groups and owner liveness
bun run scripts/research-trials.ts reconcile [--include-research-lab]
```

`export --out` only creates a new file. It writes with exclusive creation (`wx`) after
`assertSafePath` (`src/path-safety.ts`), so it refuses an existing file (including
`data/terminal.sqlite`), a symlink or junction target, and any symlink, junction or aliased ancestor.
A refused target stays byte-identical. It does not create parent directories.

`migrate --backup <new-file.sqlite> --confirm MIGRATE-V2` is the only way a v1 file becomes v2.
See [v1 to v2 migration](#v1-to-v2-migration).

All take `--db <path>`. `summary` and `export` also take `--research-db <terminal.sqlite>`
(read-only). Exported output omits host names, error previews and raw payloads. Errors appear only
as `kind` and `sha256`.

`unregisteredHistory` counts Research Lab attempts, saved `runs`, and `research/verdicts` reports
that no trial references. These are pre-registry or uncovered work. They are counted, never given
retroactive trial IDs, and never folded into the totals.

## v1 to v2 migration

Migration is explicit and one-way. It adds only the holdout tables and triggers; every existing
trial row is kept as it was.

1. Stop the server and every grader that could write to the registry.
2. Make an independent copy as well, for example
   `sqlite3 data/research-trials.sqlite ".backup data/research-trials-pre-v2.sqlite"`, and keep
   it with your other backups. The migration also writes its own backup.
3. Run `bun run scripts/research-trials.ts migrate --backup data/research-trials-v1-backup.sqlite --confirm MIGRATE-V2`.

The command:

- refuses unless the source is exact v1 and the backup path is new (an existing file, the source
  itself, or a leftover `-wal`/`-journal` is refused);
- writes the backup with `VACUUM INTO` to a uniquely named temporary file in the backup's
  directory (`.<name>.<uuid>.tmp`), and verifies it read-only as exact v1 with the same group,
  candidate and input row counts;
- publishes it with an exclusive hard link to the final path. If anything exists there by then,
  even an empty file created after the first check, publication fails and that file is left
  untouched. Only the migration's own temporary is removed. Hard links need a filesystem that
  supports them (NTFS, ext4, APFS); on FAT/exFAT the migration refuses and nothing is migrated;
- under `BEGIN IMMEDIATE`, re-checks exact v1 and that no other connection committed since the
  backup (`PRAGMA data_version`);
- then adds the holdout tables and triggers, sets the meta row to v2 and stamps the file.

Any refusal leaves the source unmigrated. A concurrent writer, or a concurrent second migration,
makes it refuse rather than lose rows. The result has exactly the same layout as a fresh v2
file. To undo, stop all writers and replace the file with the backup; holdouts registered after
migration are lost in that case.

## Prospective holdout book

The holdout book is the v2 tables `holdout_registrations` and `holdout_uses`, both append-only
by trigger. A **registration** freezes one future evaluation of a fixed BTC candidate set. A
**use** consumes it exactly once. The use is written in the same `BEGIN IMMEDIATE` transaction
as the normal trial group it admits. It references that trial and does not copy its terminal
seal, so the trial's own row stays the single record of how the evaluation ended.

### Protocol (`algory-holdout-protocol-v1`, `src/research-holdouts.ts`)

Every field is required. Missing, `null` or unknown fields are errors, and the canonical JSON is
at most 32 KiB.

| Field | Contract |
| --- | --- |
| `title`, `hypothesis` | Bounded text. |
| `frozenAt` | Proposal freeze time, `YYYY-MM-DDTHH:MM:SSZ`. At most 7 days before registration, never in the future. |
| `venue` | Exactly Lighter mainnet BTC perpetual, market 1, with the fixed public stream and `fundings` sources. |
| `window` | Closed UTC range `start/end`, half-open `[start, end)`, whole hours, 1 hour to 31 days. It must start strictly after `frozenAt` and after the registration time, and at most 366 days later. |
| `data.minimumCoverageFraction` | In (0, 1]: the share of the window the admitted captures must cover. |
| `candidates` | 1-50 `{strategyId, params, artifactHash}` with fully resolved params. |
| `config` | `capital`, positive `notionalPerOrderUsd` no larger than capital, integer `leverage` 1-20. |
| `engine` | `hash` plus `entries` (repo source files); the hash is the source closure of the entries. |
| `benchmarks` | Both required: `flat` (`flat-cash`) and `fundingInclusive` (`perp-hold-long` or `perp-hold-short` with a positive `notionalUsd`). |
| `costs` | Fee tier name, maker/taker bps, execution delay, depth levels, worst-price bps, `recorded-book-walk` fills. |
| `funding` | `lighter-hourly-public-history`, `complete-window` coverage, `onMissing: reject`. |
| `uncertainty` | `stationary-block-bootstrap`, alpha in (0, 0.5], replications, mean block seconds, minimum trades. |
| `rejection` | Minimum excess vs each benchmark, maximum drawdown, and `reject` for insufficient data, incomplete coverage and evaluation failure. No softer value exists. |
| `gates` | Exactly `sustained-feed`, `funding-semantics`, `fee-tier` and `evaluation-runner`, each either `{status: "open", reason}` or `{status: "satisfied", evidence: [{ref, sha256}]}`. |
| `btcEvaluatorPlanSha256` | Optional commitment for the BTC evaluator plan. When present, `validate` and `freeze` require `--binding <file>` and verify it against the committed settings, the fee artifact and the current engine. [BTC evaluator plan](BTC_PREFLIGHT_BINDING.md#commit-the-evaluator-plan-before-registration) |

**Drafts:** any `open` gate makes the protocol a draft. `validate` and `freeze` report it with
the remaining gate work, and the registry refuses to register it, so missing evidence is never
recorded as approved.

**One holdout per stretch of BTC data:** every registration is Lighter BTC market 1, so two
registrations whose windows overlap would evaluate the same data. Registration therefore refuses,
under the write lock, any window that overlaps an existing registration, whether or not that one
is consumed. Windows are half-open, so `[01:00, 03:00)` followed by `[03:00, 05:00)` is allowed.
Concurrent registrations of overlapping windows serialize; exactly one succeeds. The v2 layout is
unchanged; no index was added.

**Digests:** the registration stores the protocol digest plus separate candidate, config and
engine digests. They are computed exactly as a trial's identity computes them, so admission
compares like with like.

### Freeze (`scripts/research-holdouts.ts`)

```
bun run scripts/research-holdouts.ts validate --protocol <file.json>            # dry run, never writes
bun run scripts/research-holdouts.ts freeze --protocol <file.json> --confirm FREEZE
bun run scripts/research-holdouts.ts list [--limit 20]
bun run scripts/research-holdouts.ts show <registration-id>
```

Before registering, `freeze` runs material checks against actual bytes:

- each candidate's artifact hash and resolved params must match the current strategy source;
- `engine.hash` must equal the current source closure of `engine.entries`;
- `sustained-feed` evidence must be `acceptance:<run-uuid>`. The run must be re-inspected from
  disk as a verified-completed 24-hour run. `report.json` is then read again (bounded ordinary
  file, no links), and its SHA-256 must equal both the inspected report and the gate digest. The
  report must be BTC-only (`symbols` exactly `["BTC"]`, one metadata entry with `market_id` 1, one
  market with trades observed). Its observer source hashes must equal the current
  `acceptanceSourceFiles` hashes, so a run made on older observer code cannot be cited;
- `evaluation-runner` evidence must be one of `engine.entries`, with matching bytes;
- `funding-semantics` is reviewed settlement evidence with a matching file hash.
- `fee-tier` is a matching hash of structured BTC regular IOC fee evidence. The CLI checks the
  published schedule version, order path, market, tier and both fee rates against the frozen costs.
  The selected Standard profile is [recorded here](../research/lighter-btc-standard-fee.json).
  It is a research fee declaration. Verify account-specific configuration and actual settlement for venue-facing operation.

Local evidence paths must be under `docs/`, `research/`, `scripts/`, `src/` or
`data/{funding,funding-evidence,holdout-evidence}/`.

The CLI has no admit, consume, score or override command. The library functions
(`registerHoldout`, `admitHoldoutTrial`) are a code-level trust boundary like every other
registry write; only `freeze` performs the material checks.

### One-use admission (`ResearchTrials.admitHoldoutTrial`)

This is for a future frozen evaluation runner, which calls it before scoring. These checks run
before the transaction, and the time and use checks run again inside it:

- the window has ended;
- the candidates, config and engine produce the frozen digests;
- every capture is closed, Lighter mainnet BTC market 1 from the fixed stream, inside the window,
  and not overlapping another; together they cover at least the frozen fraction;
- the funding history is BTC market 1 and covers every hourly boundary of the window;
- the registration has not been used.

The trial is then admitted on lane `prospective-holdout` with `refs.holdoutRegistration`, its
inputs are the captures and the funding digest, and the use row is inserted in the same
transaction. Concurrent callers serialize on the write lock; exactly one succeeds and the
others get `already used`. A trial that later fails, or is interrupted (for example a hard kill
followed by `reconcile`), leaves the holdout consumed. A new hypothesis needs a new registration
with a later window. The ordinary `admit` refuses the `prospective-holdout` lane.

The caller must derive the provenance values (capture IDs, SHA-256, start/end, frames, funding
digest, coverage and funding `observedAt`) from the exact exports it scores, using `replayCapture` and
`validateFundingHistory`. The registry binds those values to the frozen window. It does not
re-read capture bytes. BTC scoring uses the half-open window `[start, end)`.
Funding must cover through `end - 1 hour`. Every supplied row must be at least
one hour old at observation, and admission refuses a future observation timestamp.
A history ending at the last scored boundary can qualify as early as `end`.
A history that includes the next window's boundary needs the additional hour.
Refusal leaves the holdout unused.

### Remaining gate work before any real registration

1. **sustained-feed:** Azure run `3a681b9a-ef3b-4c9f-b1cd-3525d9f0cb54` passed. The freeze verifier must be able to read and re-inspect the pinned report and its evidence. [Azure evidence](CLOUD_ACCEPTANCE.md#azure-student-subscription)
2. **funding-semantics:** obtain reviewed funding eligibility, ordering and rounding evidence. Public history and pool comparisons are available. [Funding evidence](LIGHTER_FUNDING_EVIDENCE.md)
3. **fee-tier:** bind the selected Standard regular-IOC fee artifact to the protocol costs and evaluator plan. [BTC evaluator plan](BTC_PREFLIGHT_BINDING.md#commit-the-evaluator-plan-before-registration)
4. **evaluation-runner:** connect material evidence verification, one-use admission, evaluation and terminal sealing in the reviewed production path. The isolated registered fixture verifies the frozen scenarios, benchmarks and rejection rule through the real worker. [Registered rehearsal](BTC_TRIAL_STATISTICS.md#mandatory-scenario-rehearsal)

The real prospective registration and holdout are still pending.

## Failure handling

| Situation | Behavior |
| --- | --- |
| Registry cannot open at server start | Server logs it. Paper, feed and UI keep working. Every new Research Lab, fleet-replay and legacy-backtest evaluation is refused (`Research trial registry unavailable; no evaluation started`). Cached results already in `research_jobs` stay readable. |
| Admission throws (locked past retries, disk full, invalid identity) | Server: request fails, nothing is scored, and no Research Lab job or attempt is created. CLI: exits with `Trial registry admission failed; no candidate was scored`. |
| ResearchJobs refuses after admission (capacity, integrity) | Group sealed `not-started`; error returned unchanged. |
| Job reference cannot be bound | Worker canceled, request fails; `sync` marks the group `interrupted` after 60 s. |
| Terminal seal cannot be written | Result is still returned or written, and the HTTP response says `terminalRecorded: false`. Research Lab: the next `sync` derives the terminal. HTTP replay lanes and CLI: the group stays `started` until its owner process is gone, then `reconcile` (or the next server start) marks it `interrupted`. A late completion can never overwrite that. |
| CLI uncaught error or exit without a terminal | `exit` hook seals `failed` (`uncaught-error` with the message digest, or `exit-without-terminal`). |
| CLI Ctrl+C / SIGTERM (POSIX) | Sealed `cancelled`. On Windows, or after a hard kill or power loss, the group stays `started`, and `reconcile` marks it `interrupted` once the PID is gone on this host. |
| Server crash with a Research Lab worker running | On restart `ResearchJobs` marks the job interrupted, and `sync` seals the group `interrupted`. If a job completed but its seal was lost, `sync` seals it from the job's result seal (`reconciled: true`). The two databases are never claimed to commit atomically. |
| Schema mismatch: partial or altered layout, removed trigger, or wrong meta version | Opening fails closed before any change (`not a research trials registry with the exact v1 schema (...)`). A layout weakened after open makes every later write fail the same way. Nothing is repaired automatically. Restore the file from a backup, or move it aside and start a new registry; past rows in the weakened file are no longer trustworthy. |
| Holdout registration overlaps an existing window | Refused with the conflicting registration ID; nothing is written. Choose a window that starts at or after the other's end, or ends at or before its start. |
| Holdout freeze refused | `validate`/`freeze` print errors, `remainingGateWork` (draft) or `materialFailures`, and nothing is written. Fix the protocol or produce the real evidence, then freeze a new protocol. |
| Holdout admission refused (early, mismatch, provenance, already used) | Nothing is written; no trial exists and the holdout stays as it was. `already used` is final. |
| Migration refused | Source unmigrated. A backup published before the refusal (writer-active case) is kept; pick a new backup path for the next attempt. A refusal before publication leaves no backup and no temporary file. A `.<name>.<uuid>.tmp` file left only by a hard crash can be deleted. |
| Registry path points at a non-registry file (for example `terminal.sqlite`) | Opening is refused (`existing database is not a research trials registry; nothing was changed`). The server refuses scored research, CLIs exit without scoring, and the file is unchanged. |

`reconcile` only acts on groups owned by a dead PID on the same host. It skips other hosts and
live PIDs, and skips `research-lab` groups unless `--include-research-lab` is passed, because the
server derives those from `research_jobs`. The server runs the same dead-owner reconciliation at
startup for non-Research-Lab lanes.

## Known gaps

* The Python interpreter and installed package versions behind `spa_verify.py` are not recorded
  (`pythonRuntime: "not-recorded"`). The verifier source and `requirements.txt` are hashed.
* The engine closure follows repo-relative imports only. Bun itself is identified by version, not
  hash. Server replay lanes hash their sources once per process, on first use, which approximates
  the loaded code; editing sources while the server runs is not detected.
* Hashes detect change. They do not authenticate against anyone able to rewrite local files, and
  they do not prove data authenticity or holdout independence.
* PID liveness can be fooled by PID reuse. A different hostname means another machine.
* The Research Lab cross-reference keys on the research DB path. If `data/terminal.sqlite` is moved,
  old started groups are no longer matched and fall to `reconcile --include-research-lab`.
* The registry is append-only with no retention or eviction. It is not part of `DbBackup`, which
  covers `data/terminal.sqlite` only. Back it up with the server and graders stopped, or with
  `sqlite3 data/research-trials.sqlite ".backup <dest>"`.

## Tests and isolation

`tests/research-trials.test.ts` covers persistence, immutability, idempotent retry, locked-DB retry
and fail-closed behavior, 4 concurrent writer processes, crash, signal and reconcile, the path
isolation guard, refusal and byte-for-byte preservation of foreign or non-SQLite files with handles
released, zero-byte and first-release registries, and concurrent first initialization by several
processes. It also covers the pinned v1 layout digest, byte-identical refusal of partial, altered,
wrong-version and look-alike registries (no WAL or stamp, CLI admission scores nothing), and
writes refused after a trigger is dropped under an open handle.
`tests/research-holdouts.test.ts` covers protocol completeness and bounds (UTC range syntax,
BTC market 1, positive size, both benchmarks, reject-only rules), drafts with remaining gate
work, immutable unique registrations, early, mismatched, out-of-window and thin-coverage
refusals that write nothing, one-transaction consume+admit, 6 concurrent admitting processes
(exactly one wins), crash and reconcile leaving the holdout consumed, failed trials staying
consumed, v1 compatibility and explicit migration (verified backup, exact v2 layout, a stale v1
handle refused), tampered-v1 and writer-during-migration refusals, backup publication that never replaces an
existing or racing empty sentinel and leaves no temporary, 4 concurrent migrating processes,
overlap refusal (including against a consumed holdout, with adjacent windows allowed) and 5
concurrent overlapping registrations (exactly one wins), freeze material checks including
BTC-only, market-1, current-source acceptance report bytes, and the CLI (drafts and unverifiable evidence never
registered; no scoring command). `tests/research-trials-lanes.test.ts` covers the Research Lab, fleet replay and
legacy backtest lanes: admission order, cache and rerun kinds, pre-registry history, restart
interruption, unrecorded completion, and no scoring behind a registry failure.
`tests/research-trials-cli.test.ts` runs the real walk-forward and own-captures scripts and the
inspection CLI inside a temporary project copy. That includes `export --out` refusing an existing
sentinel and `terminal.sqlite` (both stay byte-identical), refusing a junction or symlink ancestor,
and the CLIs refusing a `--db` or `ALGORY_RESEARCH_TRIALS_DB` that points at `terminal.sqlite`.

Every test uses a temporary registry. Under `bun test`, `trialsPath()` refuses the repository's
`data/research-trials.sqlite` unless `ALGORY_RESEARCH_TRIALS_DB` is set explicitly.
