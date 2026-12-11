# Fleet analyst benchmark

The benchmark asks the same ten questions of the deterministic Fleet brief
and a candidate answer. It projects one BTC journal decision per case, using
only record-scoped facts available at that decision's cutoff. Evidence aliases
are unique within each case. The packet omits the source path, journal ID,
bot and strategy names, narrative text, and account identifiers. Local
snapshot packets can still contain position and market observations. Keep
them in operator custody.

The grader checks exact value types and case-local evidence IDs. A complete
list of recorded failed risk checks needs the inventory and every recorded
check as witnesses. A partial inventory returns Unknown. The record describes
observations and outcomes, so a conclusion about a decisive cause requires
separate evidence. The benchmark expects Unknown for that question.

Unsupported claims and omitted replies fail quality. An explicit Unknown for
an answerable question reduces coverage. The report compares supported
answers against the deterministic baseline and assigns no release authority.

## Prepare and grade locally

```powershell
$out = 'data/fleet-analyst-benchmark-20261205-readback'
bun scripts/fleet-analyst-benchmark.ts prepare-fixture $out
bun scripts/fleet-analyst-benchmark.ts grade "$out/packet.json" <packet-file-sha256> "$out/baseline.json" <baseline-file-sha256>
```

Use the two printed byte pins. The answer file is a JSON object with
`schema: "algory-fleet-analyst-answers-v1"`, `packetSha256`, and `cases`. Each
case has `caseId` and `answers`. A supported reply contains `question`,
`status: "known"`, `value` and `citations`. An unknown reply contains
`question` and `status: "unknown"`. The saved baseline shows the complete
shape. Use a separately retained candidate answer digest for `grade`.
Exit 0 means the answers meet the evidence contract, exit 1 means missing or
unsupported claims, and exit 2 means invalid input or a failed pin. The
offline grade leaves provider cost unattributed.

For local replay on saved decisions, use a pinned terminal backup made with
`VACUUM INTO`. The reader opens a standalone file with no journal sidecars,
checks the SQLite header before opening and verifies the digest afterward.
Use explicit durable BTC decision IDs from the Fleet journal.

```powershell
bun scripts/fleet-analyst-benchmark.ts prepare-snapshot <standalone.sqlite> <snapshot-sha256> <new-directory> <decision-id> <decision-id>
```

## Bounded Gemini comparison

The paid command admits only the pinned built-in v1 and v2 synthetic packets. Retain an
independent pin for each of these files before dispatch.

| File | Required fields |
| --- | --- |
| Cost plan | `schema: "algory-fleet-analyst-cost-plan-v1"`, canonical `packetSha256`, exact `model`, canonical UTC `from` and `to` within one day, and positive integer-string `maximumCostMicros` in USD millionths |
| Rate card | `schema: "algory-fleet-analyst-gemini-rate-v1"`, `costPlanSha256`, `model`, `responseModelVersion`, and reviewed integer rates `inputMicrosPerMillion`, `cachedMicrosPerMillion`, `outputMicrosPerMillion` |

For the scoped packet, the cost plan must use `algory-fleet-analyst-cost-plan-v2` and include a positive integer `maximumPromptTokens` (at most 100,000). The rate card schema stays v1 and pins the exact plan bytes. The worst-case charge for that prompt limit and the 16,384 output-token limit must fit the frozen cost ceiling. Before generation the dispatcher checks the prompt count against that same request. A v1 plan cannot authorize a v2 packet.

Load the dedicated `ALGORY_FLEET_ANALYST_GEMINI_KEY` into the local shell using
the operator's usual secret mechanism. Keep that value outside the packet and
receipts. Provide the same pins to the readback command.

```powershell
bun scripts/fleet-analyst-benchmark.ts dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <plan-file-sha256> <rate-card.json> <rate-file-sha256>
bun scripts/fleet-analyst-benchmark.ts verify-dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <plan-file-sha256> <rate-card.json> <rate-file-sha256> <receipt-file-sha256>
```

The dispatcher opens one attempt directory per frozen plan and reserves the
local ceiling before posting. It archives the request, model response and
usage ledger. A rerun of the same plan is refused. Readback rebuilds the
request and candidates, rederives token cost from the response and archived
rate card, and grades the captured answer. Missing usage or an estimate above
the cap fails the priced comparison. This ceiling and estimate are local
accounting. The provider's bill remains a separate source. The deterministic
brief has zero provider spend.

## December 5 rehearsal

Eight saved synthetic cases yielded 80 answers. The deterministic brief
supported 43 and marked the other 37 Unknown. The negative control added an
unsupported causal conclusion and correctly failed. A separate mock provider
response reproduced the 43 supported answers under exact readback. The mock
usage ledger rederived 170 USD millionths under a synthetic ceiling of 200.
The production provider key and a reviewed actual rate card remain needed
for paid measurement.

Retain `data/fleet-analyst-benchmark-20261205/`.

- Canonical fixture packet SHA-256 `2589d4d02c290ce5d116374220d9141a3307420cc39a5590e576fb371144674e`.
- Packet file SHA-256 `2b1f836d7ce6c354de9a05b69633ff15201f0d4bbb6701c7ea52b5a83d671d11`.
- Baseline file SHA-256 `a9a806f0ad868c068551be8302e058ba68542ecfc913d111a1f844baac4318cc`.
- Rehearsal proof SHA-256 `2e5e8abb1c7f707ffb8e94ed10ba7fb3c228d2ba76a7ad96d73f7587f790745d`.
- Mock dispatch receipt SHA-256 `0a6b14a932298b638d840dce410f4eb87471fbfb5e2b53d04a6cac631329404b`.
- Independent Python and SQLite readback `independent-readback.json`, SHA-256 `ea298afa3f6276acc3a69bca25e00a31e475cb5ae33ea096904e19d7aa32c8d9`. It reproduced the citations, coverage and mock cost directly from the original bytes.

The inspected local terminal snapshots contain system alerts and no eligible
BTC Fleet decisions. A corpus of saved, qualified Fleet decisions and a real
provider comparison remain open. The analyst has no access to order or release
controls.

## December 9 decision-cutoff regression

A saved book receipt of `2026-12-01T11:59:59.995` had no zone. For a noon UTC
decision, the same record previously supported a bid under UTC and returned
Unknown under America/New_York. A receipt of `2026-12-01T12:00:00.0009Z`
also supported a bid because the parser truncated it to the cutoff.

Fleet now requires a calendar-valid, explicitly zoned instant representable
in whole milliseconds for both clocks. If the decision time fails this check,
the record cannot supply a benchmark case. If only the book receipt fails,
bid and ask are Unknown; independent record fields remain available. A receipt
at the cutoff, including an equivalent explicit offset, still qualifies.

Eight focused tests passed in each time zone. Regenerating the eight-case
fixture reproduced the December 5 packet and baseline byte pins above.
Offline grading against the December 5 baseline returned 43 supported, 37
explicit Unknown, zero unsupported and zero missing.

- [Two-zone test log](../data/fleet-analyst-clock-readback-20261209/focused-tests.log), SHA-256 `7b55dd328a9d5d5f01dd9e0b1d365a054f16315744fae31667afc68c3c0b2f8f`.
- [Pinned baseline regrade](../data/fleet-analyst-clock-readback-20261209/grade.json), SHA-256 `e7fbb33fd81097c8b7959f63b3021d9c4bab04f8c0ee904bb0f9afc4680a8b76`.

### Model identity and estimated cost

In the [retained one-call fixture](../data/item64-fleet-model-identity/evidence.json), the plan expected `gemini-fixture-v1` but the response identified `gemini-fixture-other`. SQLite retained the original 200-micro reservation and 100 prompt tokens (20 cached), 30 output tokens and 10 thought tokens. The response, receipt and ledger match their recorded SHA-256 values. The ledger outcome is `unverified-model`; the cost estimate and budget verdict are null, and no predictions were written. Resubmitting the same plan made no second call. The shared Reviewer control distinguishes a malformed answer from the expected model: its answer is rejected but its reported tokens still yield a 190-micro estimate. These are modeled USD amounts, not provider bills.

### Exact decimal claims

The frozen baseline contains a zero position and a mark of 90000.8. The [original grader](../data/item65-fleet-decimal-readback/before.json) gave full credit to the distinct JSON numbers `1e-400` and `90000.800000000001`: both rounded to the expected number before comparison. The [byte-level regrade](../data/item65-fleet-decimal-readback/after.json) rejects both documents with exit 2 before emitting a report. The equivalent spelling `9.0000800e4` still earns all 43 supported answers. Fleet applies the decimal check when reading packet and answer files, nested provider answers and saved journal JSON.

To replay without regenerating the fixture, run this at the repository root for each row in the retained report:

```powershell
$d = 'data/item65-fleet-decimal-readback'
$p = 'data/fleet-analyst-benchmark-20261205/packet.json'
foreach ($row in (Get-Content "$d/before.json" -Raw | ConvertFrom-Json)) {
  & ../.tools/bun-1.4.4/bun-windows-x64/bun.exe scripts/fleet-analyst-benchmark.ts grade $p 2b1f836d7ce6c354de9a05b69633ff15201f0d4bbb6701c7ea52b5a83d671d11 "$d/$($row.file)" $row.sha256
}
```

### Numeric units and observation times

Append `--scoped` to `prepare-fixture` or `prepare-snapshot` to produce v2 for offline grading. The default still reproduces the published v1 packet, baseline and dispatch inputs. Each v2 case binds its UTC decision time. A supported numeric answer must copy the cited value, unit and observation time. Bid and ask use the book receipt; the mark uses the statistics publication. Prices use quote currency per BTC. Position quantity (BTC) and sample count use the journal decision time, when those values were recorded. Paper displays the websocket funding number with a percent sign, but the journal preserves only the raw number. A display label does not independently verify its venue unit. The v2 answer is Unknown.

The [two-day synthetic snapshot replay](../data/item65-fleet-observation-scope/evidence.json) used identical values recorded one day apart. Legacy v1 accepted day one's answers against day two. V2 refused that replay (exit 2). Day two's own baseline supported 8 of 8 answerable questions with 2 explicit Unknown. Replacing only the mark time or its unit while preserving value, citation and packet identity produced 1 unsupported claim and exit 1 in each control.

Replay the retained day-two baseline with its file pins:

```powershell
$d = 'data/item65-fleet-observation-scope'
$pin = (Get-Content "$d/evidence.json" -Raw | ConvertFrom-Json).packets.'v2-day2'
& ../.tools/bun-1.4.4/bun-windows-x64/bun.exe scripts/fleet-analyst-benchmark.ts grade "$d/v2-day2/packet.json" $pin.packetFileSha256 "$d/v2-day2/baseline.json" $pin.baselineFileSha256
```

### Scoped provider comparison on synthetic responses

The [eight-case mock dispatch](../data/item65-fleet-scoped-dispatch/evidence.json) exercised the same capture and verification paths used for a priced comparison, with a local transport. The prompt preflight and generation used the same v2 request. The model returned the right mark with the wrong unit and declined one answerable bid. A fresh verifier process exited 1: **37 of 39** supported, 1 unsupported, 1 declined, 41 explicit Unknown and 0 missing. The deterministic baseline supported all 39 answerable questions. Both reports retain all 80 questions. An [independent Python and read-only SQLite check](../data/item65-fleet-scoped-dispatch/independent-readback.json) reconstructed each verdict from the cited case facts and raw answers, then recomputed the estimate from the pinned card and usage. It identified the declined bid and unsupported mark in case 1.

The mock reported 2,000 prompt tokens (400 cached), 1,000 output tokens and 20 thought tokens. At the synthetic card rates, the estimate is **3,840 USD micros**, below its 35,768-micro ceiling; billing is unverified. The verifier therefore returned a known cost and a failed quality grade. Controls refused a v1 plan rebound to v2, an insufficient worst-case budget and a substituted packet before transport; a prompt count of 3,001 against the 3,000 limit stopped before generation.

Recheck the retained dispatch from the repository root; exit 1 is the expected quality result:

```powershell
$bun = (Resolve-Path '../.tools/bun-1.4.4/bun-windows-x64/bun.exe').Path
$cli = (Resolve-Path 'scripts/fleet-analyst-benchmark.ts').Path
Push-Location 'data/item65-fleet-scoped-dispatch'
try {
  & $bun $cli verify-dispatch packet.json bd0745553e508d36d59aedf8cb76dcd2566e589dec6ef856bd3aba173eeabe3d costPlan.json e1e25bfdc1f074f07ee8c0fe3bf8deb0fd0c806a588c1e5af723c7a8337c7efc rateCard.json 1b6cd3a2849a93891b88e225df223d6fd5497d6ed77a1afcebd709fdbc117ce4 554e7ccb7632ecd80ae81eb1e1d3c8dcc5a669edc3b7aace96b33683572b856c
} finally { Pop-Location }
```

### Preflight count and generation usage

The [raw preflight replay](../data/item65-fleet-prompt-readback/evidence.json) returned 1,997 tokens from the exact count response and 2,000 prompt tokens from the generation response, both within the 3,000-token ceiling. The verifier reports the difference (+3); it uses generation usage to estimate cost. Independently hashing the retained count response reproduced `e88692bbaf3f4e3631863239fe046f5a4800d3e5ca2e45330e2ea33b883b0e53`. The older 2,000/2,000 fixture replays with `rawPreflightVerified: false` because only the summary exists. Neither count establishes a provider bill.

New token-capped captures retain bounded successful HTTP response bodies from the count endpoint, including malformed counts. A test re-pinned an altered raw response and summary; their counts disagreed and verification failed. A fractional count just above 3,000 refused generation rather than rounding down. Scoped Fleet also validates the cost plan and all three rate-card prices before numeric conversion; a rounded ceiling or rate fails before transport, while equivalent decimal spellings reproduce the original request pins. The same distinction applies to generation usage: a raw prompt count of `100.00000000000000001` preserves the verified model and normalized answer but yields `usage-unverified` and no cost. A re-pinned response containing that count cannot validate a previously priced ledger.

To reproduce the raw result with the verifier command above, change the directory to `data/item65-fleet-prompt-readback` and use dispatch receipt SHA-256 `c64e39683030f52f22509c48fa2921d5b296a6eac0c176f5465e9ebe29e5deb8`. The packet, plan and card pins and expected quality exit code are the same.
