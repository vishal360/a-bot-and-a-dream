# ALGORY BTC P0–P2 adversarial fixture addendum (T2–T10 without a real holdout)

Notes only. No source changes, live scoring, real data, account, registry or deployment action.
Companion to `/projects/sandbox/algory-kiro-btc-implementation-notes.md`
(SHA-256 `9de347e64acfcdf977dd793bae3b1d10baa5e9181abe059b7ac2e3b05f2da9e3`). Ticket ids T1–T15 and
decision ids D1–D9 refer to that file.

Labels: **[PUB]** is read in published main `735b957387d4ca1d0fb3464ec83d8facda0cba6c`, cited
file:line. **[LOCAL]** is the operator's unpublished Windows checkout, unverified by Kiro.
**[PROP]** is a proposal.

## 0. What the code can and cannot prove

Code can prove four things: bytes are unchanged since a digest was recorded; values were derived
deterministically from those bytes; ordering and timing rules held on the host clock; and
append-only rows were not edited through SQLite while the triggers were intact.

Code cannot prove any of these:

- Who produced a file, or that it came from the venue.
- That no human or agent looked at embargoed data.
- That the registry file was not replaced wholesale.
- That the host clock was true.

These are attestations, and every result must list them. Hashes detect change, not authenticity
(`src/research-trials.ts:20` [PUB]).

### Trust root, smallest workable set

| Root | Anchors | Weakness |
| --- | --- | --- |
| R1. Git commit of the published source | Engine closure, rule, evaluator, verifier code | A local uncommitted edit changes the closure hash, which is detected at admission. |
| R2. The registry SQLite file on one host (`holdout_registrations`, `holdout_uses`, `trial_*`, with append-only triggers `src/research-trials.ts:206-233`) | Freeze time, window, one-use | It can be replaced wholesale. [PROP] At freeze, the operator copies `{registrationId, protocolSha256, registeredAt, window}` to an out-of-band record (a signed git tag in a separate notes repo, or email to self). The reviewer compares against it. |
| R3. The observer's capture files at capture time, plus the archive audit | Book frames | Producer trust only. Authenticity is external. |
| R4. Public funding history at its `observedAt` | Funding rows | Simulator finality policy, not settlement. |
| R5. Host clock preflight evidence for the observer and the admitting host | Time claims | Attested by clock evidence, not proved. |

---

## 1. Minimal dry-run fixture artifact set

All values are SYNTHETIC. Time moves with `setSystemTime` in tests, as published registry tests already
do (`tests/research-holdouts.test.ts:14-15` [PUB]). The admitting code uses `Date.now()`
(`src/research-trials.ts:504,532,546` [PUB]), so tests must move the system clock; an injected `now`
alone is not enough.

### 1.1 Timeline (UTC; ms since epoch derived from these)

| Symbol | Instant | Rule it exercises |
| --- | --- | --- |
| `F` frozenAt | 2026-06-01T00:00:00Z | `frozenAt <= registration`, age ≤ 7 d (`src/research-trials.ts:505-506`) |
| `R` registration (system clock) | 2026-06-01T01:00:00Z | `R < S` (`:507`) |
| `S` window start | 2026-06-01T02:00:00Z | whole hour (`src/research-holdouts.ts:91`) |
| `N` | 30 hours | ≥ 26 so at least one decision can fill (§6) |
| `E` window end | 2026-06-02T08:00:00Z | half-open `[S,E)` |
| `Ofund` funding `observedAt` | `E + 300 s` (2026-06-02T08:05:00Z) | [LOCAL] `lastRow + 3600 = E ≤ observedAt ≤ admission` |
| `Ccandle` candle bundle `collectedAtUtc` | `E + 10 min` | `≥ E + FINALITY_MARGIN_MS (60 s)` (`src/lighter-candles.ts:33,68`) |
| `Seal0` evidence seal written | `E + 30 min` | §3 |
| `P` preflight (system clock) | `E + 2 h` | after the seal |
| `A` admission (system clock) | `E + 2 h + 5 min` | `A ≥ E` (`src/research-trials.ts:532`); `Ofund ≤ A` |

### 1.2 Captures and monotonic time

- `C1`: `captureId 00000000-0000-4000-8000-0000000000c1`, `startedMs = S`, `endedMs = S + 15 h`.
  Clock `mono = 5000 + (wall − S)` ms.
- `C2`: `captureId 00000000-0000-4000-8000-0000000000c2`, `startedMs = S + 15 h`, `endedMs = E`.
  The process restarted, so `mono = 2000 + (wall − (S+15h))`. Mono **decreases** across captures.
- Rules:
  - Within a capture, `sequence` is consecutive and `mono` does not decrease
    (`src/lighter-evidence.ts:117` [PUB]).
  - Across captures, only `wall`/`receivedMs` must not regress (`src/archive-audit.ts:245-247` [PUB]).
    A mono decrease at the capture boundary is legal and must be in a test.
  - Captures lie inside `[S,E]`, do not overlap, and cover 100 % (`src/research-holdouts.ts:181-197` [PUB]).
  - Canonical path is `<UTC day of startedMs>/<startedMs>-<captureId>.json` (`src/archive-audit.ts:83-85` [PUB]).
  - Each capture manifest `markets[]` carries `{market_id: 1, symbol: 'BTC', supported_price_decimals: 1, supported_size_decimals: 5}`,
    and both captures must agree.
- Book frames per hour `h = 0..29`, boundary `B_h = S + h·1h`. All books have one level per side:
  bid `close_{h−1}`, ask `bid + 5.0`, size `0.25`.

  | Frame | `receivedMs` | `publicationMs` | Purpose |
  | --- | --- | --- | --- |
  | a | `B_h + 410` | `B_h + 330` | First fill attempt: `pub > d`, `recv ≥ d + 300`, age 80 ms |
  | b | `B_h + 850` | `B_h + 770` | Retry |
  | c | `B_h + 3 600 000 − 250` | `B_h + 3 600 000 − 330` | Mark for boundary `B_{h+1}`: age 330 ms ≤ `maxQuoteAgeMs 1500` |

  That gives 90 observations. Frame c of hour 29 (received at `E − 250`) is the last observation and
  marks `E`.
- Depth extraction request (`src/archive-audit.ts:198-223` [PUB]): `fromMs S`, `toMs E`, `priceDecimals 1`,
  `sizeDecimals 5`, `levels 5`, `maxObservations 1000`,
  `hourlyWindows { markLookbackMs 1500, attemptWindowMs 5000 }`. The extraction windows must contain the
  evaluator's `maxQuoteAgeMs` and `attemptWindowMs` (`markLookbackMs ≥ maxQuoteAgeMs`,
  `attemptWindowMs ≥ binding.attemptWindowMs`), or fill-relevant frames are silently excluded. The verifier
  must check this. [PROP T2]

### 1.3 Candles, funding, metadata, fee, binding

- **Candles:** 360 five-minute rows, `t = S + k·300 000` for `k = 0..359`, using the same per-hour close
  pattern as `scripts/btc-evaluator-smoke.ts:14`, shortened:
  - hours 0–23 at 100 000 (warmup);
  - hours 24–27 at 103 000 (long signal at hour 24, decided at `S+25h`);
  - hours 28–29 at 96 000 (flat signal at hour 28, decided at `S+29h`).

  The decision at hour 29 lands on `E` and is a no-op. This is one round trip with entry and exit.
  Bundle per `src/lighter-candles.ts:195-212`: pages, `klines.json`, `bundleSha256` (`collectedAtUtc`
  excluded).
- **Funding:** 30 rows, `timestamp = S/1000 + i·3600` for `i = 0..29`, value `0.10`, direction `long`.
  Envelope `from = S/1000`, `to = E/1000 − 3600` [LOCAL alignment] (published evaluator needs
  `to ≥ E/1000 − 1`, `src/btc-execution-evaluator.ts:134`). `observedAt = E/1000 + 300`.
  `sourceDigest = replayFundingDigest(...)`.
- **Market metadata artifact [PROP T3]:** one `orderBookDetails` row `{market_id: 1, symbol: 'BTC', status: 'active', market_type: 'perp',
  supported_size_decimals: 5, supported_price_decimals: 1, min_base_amount: '0.001', min_quote_amount: '10'}`, observed at or before `S`.
  It must agree with both capture manifests.
- **Fee artifact:** `research/lighter-btc-standard-fee.json` [PUB] (0/0 bps, Standard).
- **Binding [PROP T5]:** `orderQuantity 0.015` at reference price 100 000.0 for notional 1500;
  `latencyMs 300`; `maxQuoteAgeMs 1500`; `attemptWindowMs 5000`; `maxAttemptsPerIntent 2`; seed;
  `minimumPeriods 24`. **No `protocolSha256` field** (§4).
- **Protocol v2 [PROP T5]:** the window above; `costs.executionDelayMs 300`; `evaluation.bindingSha256`,
  `metadataSha256`, the fee evidence digest and `lanes[]` (§7).

### 1.4 Expected dry-run results (assert in tests)

- Strategy lane: two decisions with intents (`S+25h` buy and `S+29h` sell), each filled at frame a; one
  closed round trip; 31 grid points, no null equity.
- Funding: 30 settlements (mostly flat position).
- Funded-long lane: buys at `S + 410`.
- The registry ends with one `prospective-holdout` group, `holdout_uses` count 1, and outcome sealed from the
  pure rejection function (T11). Every artifact carries `synthetic: true`.

---

## 2. Producer and independent-verifier responsibilities

| Artifact | Producer (writes once, `wx`) | Independent verifier (recomputes from bytes) | When verified |
| --- | --- | --- | --- |
| Capture files | Observer (`src/lighter-evidence.ts`) | Archive audit: file sha, embedded sha, sequence/mono, market | Seal; again at preflight |
| Archive audit report | `scripts/audit-archive.ts` | Recompute `reportDigest` | Seal |
| Depth report | `scripts/extract-btc-depth.ts` | Recompute `canonicalJson` body sha; re-extract from the same archive root and compare | Seal; preflight |
| Candle bundle | `scripts/fetch-lighter-btc-candles.ts` | Recompute page shas, `klines.json` sha, `bundleSha256`; second independent collection (§5, candle ambiguity) | Seal |
| Funding export | `scripts/fetch-replay-funding.ts` | `validateFundingHistory` + `replayFundingDigest` | Seal; preflight |
| Market metadata | Observer at capture begin [PROP] | Field equality with capture manifests | Seal |
| Inputs manifest `algory-btc-trial-inputs-v1` [PROP T2] | Seal tool [PROP] | Every file byte sha and canonical digest recomputed | Preflight; inside admission tx (file shas only) |
| Preflight result | Preflight (pure) | Re-run on the same bytes must give identical bytes | Before admission |
| Evaluator report | Runner after admission | Reviewer recomputes `resultSha256` from inputs (no new holdout use) | Post-seal |
| Statistics result | Python worker | Echoed `inputSha256` = sha of the exact stdin payload (`scripts/btc-evaluator-smoke.ts:55-56` pattern) | Runner, before seal |
| Seal (trial terminal) | Runner | Reviewer bundle (T12) | Post-seal |

Separation rule: the producer of a file never verifies it in the same process run. The verifier reads
the sealed copy, not the producer's in-memory value.

---

## 3. Exact versus normalized commitments

Two digest kinds are always recorded, and they never substitute for each other.

| Kind | Definition | Purpose |
| --- | --- | --- |
| **File-byte digest** | `sha256(exact bytes as stored)` | Proves what was read. Pretty-printing changes it. |
| **Normalized digest** | Hash of a canonical serialization of the parsed value: evaluator `canonical` (`src/btc-execution-evaluator.ts:301-302`), `archive-audit` `canonicalJson`, `researchHash`, `replayFundingDigest` | Proves what was computed on. Must be reproducible from the bytes. |

| Input | File-byte commitment | Normalized commitment | Bound into |
| --- | --- | --- | --- |
| Captures | capture file sha (`fileSha256`) | `embeddedSha256` | depth report fragments; admission `capture:<id>` (published records `c.sha256`, `src/research-trials.ts:537`) |
| Depth report | report file sha | report `sha256` (canonical body) | inputs manifest |
| Observations | none separately (they live inside the depth report bytes) | evaluator `observationsSha256` | inputs manifest; evaluator report |
| Candles | each page sha; `klines.json` sha | `bundleSha256`; evaluator `hoursSha256` (derived hour bars) | inputs manifest; evaluator report |
| Funding | export file sha | `sourceDigest` | admission `funding-history` input; evaluator report |
| Metadata, fee, binding | file sha | (n/a; exact-shape check) | protocol v2 |

Normalization traps:

- Two different byte files can share a normalized digest; both are acceptable only if the inputs manifest
  names the exact file sha that was consumed.
- Duplicate JSON keys must be refused before normalization. Published `JSON.parse` keeps the last one
  (the release verifier's `strictJsonParse` refuses them).
- Number formatting: depth levels are decimal strings, so `"100000.0"` and `"100000"` are different
  values at the evaluator and both must be at exact precision.

---

## 4. Digest DAG without a cycle

Wrong (fixed point; cannot be produced):

```
binding = { ..., protocolSha256: H(protocol) }
protocol = { ..., evaluation: { bindingSha256: H(binding) } }   // H(protocol) depends on H(binding) depends on H(protocol)
```

Right (each arrow means "contains the digest of"):

```
engine closure E0 = engineIdentity(root, entries, extra)        [R1]
fee artifact   Hf, metadata artifact Hm                         (files)
binding B      ⟶ E0.hash, runtime, platform, arch               (no protocol digest)
protocol v2 P  ⟶ E0.hash, H(B), Hf (fee gate), Hm, lanes, window
registration   ⟶ protocolSha256 = researchHash(P)               [R2], out-of-band copy
--- window ends; evidence produced ---
inputs manifest I ⟶ registrationId, protocolSha256, file and normalized digests of every input
admission      ⟶ trial_inputs rows: capture:<id> shas, funding digest, AND inputs:manifest H(I) [PROP T9]
evaluator report  ⟶ hoursSha256, observationsSha256, funding sourceDigest, config (from B)
statistics result ⟶ inputSha256 of its exact payload
seal (terminal)   ⟶ resultSha256 = H(report ⊕ statistics ⊕ outcome), metrics
```

Rules:

- `B` and `P` are not engine entries (entries are `.ts`/`.py` only, `src/research-holdouts.ts:46` [PUB]),
  so `E0` cannot depend on them.
- `I` is created after registration, so it may name the registration; the registration cannot name `I`.
- The binding cannot name the protocol. The reviewer proves the pairing from `P → H(B)`.

---

## 5. Failure matrix

"Burned" means a `holdout_uses` row exists (`src/research-trials.ts:553` [PUB]). The guiding rule:
detect everything possible **before** the admission commit.

| # | Scenario | Detection point and check | Status / words | Holdout |
| --- | --- | --- | --- | --- |
| F1 | **Swapped capture**: C1 file replaced by another capture's bytes, or C1/C2 ids swapped | Seal: file sha ≠ manifest; canonical path `day/startedMs-captureId` mismatch; manifest `markets` ≠ BTC 1; depth fragments' `captureId` ⊄ admitted captures; wall start ≠ declared `startedMs` | Preflight `blocked`; admission not attempted | Untouched (`available-once`) |
| F2 | Swap discovered only after commit (should be impossible if F1 runs on the same in-memory bytes) | Runner re-verifies in-memory digests before evaluating | Seal `failed` (`errorKind input-mismatch`) | Burned; record cause; new registration needed |
| F3 | **Provider-stamped candle ambiguity**: `t` is the provider's bucket stamp; whether late trades revise a closed bucket is unknown; `set_timestamp_to_end: false` is fixed (`src/lighter-candles.ts:195`) | (a) two independent collections ≥ 60 s and ≥ 1 h after `E` must give the identical `klines.json` sha; (b) each hourly close must lie within [min bid, max ask] of recorded books in that hour's last 5 minutes (tolerance declared in the protocol); (c) the bundle must report `allExpectedPresent: true` | Disagreement means preflight `blocked: candle-instability`. **D1** decides whether candles are admissible at all. | Untouched; if unresolvable, abandon (§9) |
| F4 | **Capture continuity, stale marks**: coverage fraction 1.0, but a stall leaves boundary B with newest `pub` older than `maxQuoteAgeMs`, or publication lags receipt | Boundary-mark scan [PROP T4] over the depth report: for each `B ∈ (S, E]`, the latest frame with `pub ≤ recv ≤ B` has `B − pub ≤ maxQuoteAgeMs`. Independent of positions. | `blocked: unmarkable-boundary` before admission (**D2** recommends 100 %) | Untouched; the window can never improve, so it is abandoned |
| F5 | **Window data used in another lane** (Research Lab replay or walk-forward on a capture inside `W` before admission) | [PROP T9] embargo: (a) every other lane's admission refuses inputs whose time span intersects an unconsumed registered window; (b) holdout admission refuses if any earlier `trial_inputs` row references the same capture id, file sha or a span inside `W` | `blocked: holdout-contaminated` | Must not be admitted; record contamination (§9) |
| F6 | **Bytes change between preflight and admission commit** | The runner loads every file once into memory, preflights the buffers, then inside the BEGIN IMMEDIATE admission tx re-hashes each on-disk file and compares to the in-memory digests | Admission refused (`inputs changed since preflight`); nothing written | Untouched; investigate, re-seal, re-preflight |
| F7 | **Crash immediately before consume** (any point before COMMIT) | SQLite atomicity | No rows | Untouched; rerun the runner |
| F8 | **Crash immediately after consume**, before evaluation | Group `started`; `reconcile` or server start marks it `interrupted` (`src/research-trials.ts:672-686`, `src/server.ts:56`) | `interrupted` | Burned. No rerun: `already used` (`:549-550`) |
| F9 | Crash after evaluation, before seal | Same as F8. Any report file written is **not sealed** (`:681`). | `interrupted` | Burned. The report may be inspected for engineering but carries no outcome. |
| F10 | Seal write fails (disk full) | `seal` logs and leaves `started` (`:748`) | `interrupted` after reconcile | Burned |
| F11 | **Evidence broker (Workbench P3) reads embargoed data** before admission | [PROP] the broker's data tools enforce the same embargo spans as F5; every read is journaled with `{ref, span}`; reads intersecting an unconsumed window are refused. A manual file open is not detectable. | Broker refusal is an `embargo` denial. A detected bypass means `holdout-contaminated`. | Contaminated, so abandoned |
| F12 | **Scorer obtains new bytes after admission** (network, disk re-read, worker fetching data) | Post-admission code receives only the verified buffers; `globalThis.fetch` is stubbed to throw (pattern: `src/paper-parity-fixture.ts`); the statistics worker gets stdin only and must echo the input sha; a purity test forbids `readFile`/`fetch` in the post-admission module | Seal `failed` (`errorKind purity`) | Burned |
| F13 | Funding revised by the venue after `observedAt` | Admission records `sourceDigest`; a later revision does not change the trial | Post-seal note only | Unaffected |
| F14 | Engine or runtime drift (Bun upgrade, uncommitted edit) | Admission engine digest compare (`src/research-trials.ts:543-544`) plus the recomputed closure hash [LOCAL] | Admission refused, nothing written | Untouched; restore the pinned runtime (D4) |
| F15 | Admission host clock wrong | Not provable; the clock preflight evidence is attached | Attested | — |

---

## 6. Sealing immutable inputs, verifying at consumption, amendments and new attempts

### 6.1 Seal [PROP T2]

1. After `E` plus the finality margins, write every input to
   `data/holdout-evidence/<registrationId>/` with `flag: 'wx'`, then make it read-only. This path family is
   already accepted as an evidence root (`scripts/research-holdouts.ts:28` [PUB]).
2. Write `inputs.manifest.json` (`algory-btc-trial-inputs-v1`) last, listing:
   - `{role, file, bytes, sha256, normalizedDigest}` per input;
   - `registrationId` and `protocolSha256`;
   - `producedAt` per producer;
   - `supersedes: null | <previous manifest sha>`.
3. Copy the manifest sha to the out-of-band record (R2 weakness).

### 6.2 Consumption (runner)

1. Read the manifest and all files exactly once into memory, bounded and refusing symlinks
   (`assertSafePath`).
2. Verify every sha, run the preflight on the buffers, then run the statistics dry-run on a synthetic
   payload.
3. Admission tx: re-hash the files on disk (F6), check embargo and prior use (F5), insert the trial and use
   rows. Trial inputs include `inputs:manifest` sha.
4. Evaluate from the buffers only, once per enumerated lane (§7), in one process.
5. Seal with `resultSha256` and metrics.

### 6.3 Amendments and new attempts

- **Before admission:** a defective input may be re-sealed only as a new manifest with `supersedes` set
  and an `amendmentReason`. Every superseded manifest sha stays listed, so the reviewer sees all of them.
  No economics were computed, so this is not a scoring attempt. The preflight may not compute economics;
  it is a structural gate only.
- **After admission:** no amendment can affect the trial. A correction is a post-seal note.
- **A new attempt is always a new registration** with a later, non-overlapping window and a new protocol
  digest. The holdout lane has no `rerun` or `cache-hit` kind: `admitHoldoutTrial` hardcodes `execution`
  (`src/research-trials.ts:539`). Never reuse a window: overlap is refused (`:512-517`).
- **Abandonment [PROP]:** registrations are immutable and stay `available-once` forever. Add an append-only
  `holdout_events` table with `{registrationId, kind: 'abandoned' | 'contaminated', reason, at}`. Admission
  refuses any registration with such an event. This is a registry schema change, a v3 layout and a reviewed
  migration, so it is a decision for the T9 owner.

---

## 7. Prior-use check and its ordering

At freeze the capture bytes do not exist, so the check cannot be byte-based at freeze.

1. **Freeze:** the registration reserves the time interval `W` (`[S,E)`). This is the only thing knowable.
   Published code already refuses overlapping holdout windows.
2. **From registration to admission (embargo):** every other scoring lane's admission
   (`ResearchTrials.admit`, `src/research-trials.ts:392`) must refuse inputs whose declared data span
   intersects an unconsumed, unabandoned registered `W` [PROP T9].
   - Requires each lane to declare `{spanFromMs, spanToMs}` per input. A lane that cannot declare spans
     cannot run during the embargo. Ad hoc scripts outside the registry are not covered (attestation).
   - After consumption the embargo lifts; data in `W` becomes development data.
3. **Holdout admission:** inside the write tx, refuse if any existing `trial_inputs` row in any lane, admitted
   at any time:
   - references a capture id in this admission;
   - has a sha equal to any holdout input; or
   - declares a span intersecting `W`.

   This also catches pre-registration misuse of mislabelled data.
4. **Before registration** the data does not exist (prospective window starts after registration), so no
   earlier use is possible. A capture with a misdated `startedMs` is caught by audit clock checks
   (`CLOCK_TOLERANCE_MS 1000`, `src/archive-audit.ts:37`) and by step 3.

Ordering summary: freeze → registration (embargo on) → `S` → `E` → seal → preflight → admission tx
(prior-use + F6 + consume) → evaluate → seal.

---

## 8. One primary lane and adverse downside tests: preregistered policy

### 8.1 Lanes (protocol v2 `lanes[]`) [PROP]

All lanes use the same frozen candidate artifact and the same sealed inputs, and differ only in
evaluator-supported cost parameters. Observation transforms (widened quotes as in
`scripts/btc-evaluator-smoke.ts:70-72`) are **excluded from the first policy**, because they turn inputs
into new inputs. A later reviewed version may add a hashed deterministic transform.

| Lane | Role | Parameters (example; operator decides) |
| --- | --- | --- |
| L0 | primary | Standard: `feeBps 0`, `latencyMs = max(300, measured p50 end-to-end)`, `maxDepthLevels 5` |
| L1 | stress-latency | `latencyMs = max(700, measured p99)` |
| L2 | stress-fee | `feeBps` = Plus taker 0.5 (`src/lighter-fee-schedule.ts:14`) |
| L3 | stress-depth | `maxDepthLevels 1` |

### 8.2 Registry representation (one holdout, enumerated candidates)

- One `admitHoldoutTrial` call with **four candidate rows**. Candidates with identical `params` produce
  duplicate default `configId`s and are refused (`src/research-trials.ts:410-411`). Therefore encode the
  lane in `params` as finite numbers, for example
  `{lane: 0, feePpm: 0, latencyMs: 300, maxDepthLevels: 5}`, or set an explicit `configId`
  `btc-hourly-breakout-draft:L0`.
- The frozen candidate digest covers all four, so lanes cannot be added or dropped after freeze
  (`:543-544`).
- One group consumes the one use. `independentCandidateEvaluations` counts four (`:690-717`), which is
  honest: four evaluations happened.
- Terminal `metrics` (bounded scalars) carry per-lane keys, for example `L0_excessFlatMicros`,
  `L2_ciLowVsFundedMicros`, `L3_maxDrawdownMicros`, `L1_status`. Encode statuses numerically:
  0 estimated, 1 inconclusive, 2 failed.
- Bar-rule material checks [PROP T7] must accept these lane params, validated against a frozen lane schema.

### 8.3 Decision function (pure, in the engine closure, frozen with the protocol)

Evaluate in this order; the first match wins:

1. Any lane's evaluation threw → **NO-PROMOTION** (`rejected`, per `onEvaluationFailure: reject`).
2. L0 statistics `inconclusive`, or L0 has any null equity point → **INCONCLUSIVE**.
3. L0 fails any primary criterion → **NO-PROMOTION** (`rejected`). The primary criteria are excess vs flat
   CI lower bound ≥ `minimumExcessVsFlatUsd`, excess vs funded long CI lower bound ≥
   `minimumExcessVsFundingBenchmarkUsd`, and max drawdown ≤ `maximumDrawdownUsd` (exact definitions D6).
4. Any stress lane `inconclusive` → **INCONCLUSIVE**. No promotion: a passing primary without its
   downside evidence is not enough.
5. Any stress lane fails its preregistered downside floor → **NO-PROMOTION** (`rejected-stress`). The floor
   is, for example, excess vs flat CI lower bound ≥ `stressFloorUsd` (may be negative) and drawdown ≤
   `stressMaxDrawdownUsd`.
6. Otherwise → **PASS** (`passed-criteria`). This is still not approval; it only allows the next gate.

Properties:

- No lane can be chosen after the fact: lanes, order, thresholds and the function's source are frozen and
  digested.
- Stress lanes can only veto. The procedure is "L0 passes AND every Lk passes its floor", so adding lanes
  can only lower the false-pass rate and no multiplicity correction is needed for the PASS claim. Lanes
  share inputs, so they are **not independent evidence**, and any report must say so.
- "Best lane wins" and "average of lanes" are forbidden.

---

## 9. Window cap and warmup

| Item | Current [PUB] | Reviewed alternative [PROP] | Evidence needed before changing |
| --- | --- | --- | --- |
| Evaluator window cap | `EVALUATOR_LIMITS.maxWindowHours 750` (`src/btc-execution-evaluator.ts:25`) | Keep | — |
| Protocol window cap | 1 h–31 d, i.e. ≤ 744 h (`src/research-holdouts.ts:26,90`), the binding cap | Several adjacent holdouts (half-open adjacency allowed, `src/research-trials.ts:512-517`), each with its own warmup | Each window is separately preregistered; a pooled verdict needs its own preregistered rule |
| Observation cap | `maxObservations 200 000`; extraction `levels × observations ≤ 500 000` (`src/archive-audit.ts:218-219`) | Use `hourlyWindows` extraction, about 10–40 frames per hour around boundaries | Proof that every frame the evaluator could use (mark lookback ≥ `maxQuoteAgeMs`, attempt window ≥ binding) is retained: a synthetic test comparing full and windowed extraction results |
| Raising any cap | — | Evaluator version bump | Measured wall/CPU/memory on synthetic maximal inputs (evaluator + Python worker), reviewed; new version id in the engine closure |
| Warmup | In-window, 24 h (`max(entry 24, exit 12)`, `src/btc-hourly-breakout.ts:24-29`); first fillable decision `S+25h`; decision at `E` is a no-op; fillable decisions = N − 25 | **A:** score cutoff at the first evaluable decision for all lanes (evaluator v4 `scoreFromMs`), or **B:** separately hashed pre-window warmup input `[S−24h, S)` used for signals only | v4 tests showing zero trades, exposure, marks, bootstrap points and funding before the cutoff in every lane; benchmark lane starts at the cutoff; reviewer sign-off. A changed warmup is a changed hypothesis, so it needs a new protocol. |

The dry-run fixture (N = 30) exercises the current default. With in-window warmup the paired statistics
include 24 warmup hours in which only the benchmark trades (D5). The dry run must report usable periods
(`N − 24` grid points after the cutoff) and must not present the full-grid comparison as qualification.

---

## 10. Executing T2–T10 without a real holdout

All steps use the §1 fixture, a temp registry (`ALGORY_RESEARCH_TRIALS_DB`), `setSystemTime`, a stubbed
`fetch`, and `synthetic: true` everywhere. None calls `scripts/research-holdouts.ts freeze` against a
non-temp database.

| Ticket | Dry-run steps | Must pass before merge |
| --- | --- | --- |
| T2 inputs manifest | Build the §1 artifacts, seal, verify | F1, F6, duplicate keys, normalized vs exact both recorded, `hourlyWindows` containment |
| T3 metadata | Metadata vs capture `markets[]` vs binding | Precision mismatch; `min_quote_amount` violation |
| T4 coverage | Boundary scan over the depth report | F4 variants: stall at one boundary; publication-after-receipt; last mark at `E − 1501` |
| T5 protocol v2 | Build `B` then `P`; register at `R` | Cycle test (§4); lane set frozen; v1 still validates; layout digests unchanged |
| T6 engine lock | Recompute closure with `extra`; flip one byte | F14; material checks use the same `extra` (`scripts/research-holdouts.ts:76` currently omits it) |
| T7 bar-rule candidate | Register four lane rows | Duplicate `configId` refused; lane params validated |
| T8 warmup | v3 default plus v4 option | §9 cutoff assertions; v3 output reproducible |
| T9 embargo / prior use | Admit a research-lab trial on C1 between `R` and `A` | F5 refusal at the other lane (embargo) and at holdout admission; abandonment record if adopted |
| T10 runner | Full chain at `A` | F7–F12 injected crashes (throw before commit, after commit, after evaluate); one use only; post-admission purity spy; statistics echo check; §8 decision function on fixtures that hit each of the six branches |

---

## 11. Residual attestations (listed in every result, never satisfied by code)

1. Evidence authenticity: captures, funding and candles came from the stated public sources.
2. No human or agent inspected window data between registration and admission outside the journaled
   broker.
3. The registry file was not replaced. The out-of-band registration record matches.
4. The host clocks (observer and admitting host) were synchronized: clock preflight evidence attached.
5. The pinned runtime was not altered between freeze and seal.
6. The reviewer is independent and did not tune the protocol after seeing window data.
