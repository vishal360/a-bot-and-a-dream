# Blind Workbench Reviewer benchmark

The benchmark compares an external review with fixed answers and required evidence witnesses. The corpus and grading run offline. A dedicated CLI command can send the blinded synthetic packet to a model and produces a measurement with no trial, paper or order authority.

## Corpus and evidence

The fixed corpus contains the 20 hash-pinned Qualia cases and eight additional boundary cases. The additions exercise exact timing, a one-millisecond early fill, signed funding and a funding amount one quantum off, trial ID substitution with unchanged counts, missing facts alongside a known failure, and multiple independent failures.

Only the provider packet and prompt go to the reviewer. The packet contains opaque case IDs and normalized case-local facts. The private key retains verdicts, issue codes and unknown fields. Artifact hashes are derived from pinned payload bytes when the packet is prepared. The reviewer must cite the complete witness for every finding and name missing facts explicitly. A known failure takes precedence over missing evidence, while the missing facts still belong in the response.

## Prepare and grade

```powershell
bun scripts/workbench-reviewer-benchmark.ts prepare <verified-Qualia-reviewer-directory> <new-output-directory>
bun scripts/workbench-reviewer-benchmark.ts baseline <packet.json> <packet-file-sha256>
bun scripts/workbench-reviewer-benchmark.ts grade <packet.json> <packet-file-sha256> <answer-key.json> <key-file-sha256> <predictions.json> <predictions-file-sha256>
```

Save the preparation output to retain the separate exact file hashes. The packet body hash identifies the logical case set and is echoed in the prediction envelope. The file hashes pin the actual bytes given to the CLI. Use `provider/packet.json` and `provider/prompt.txt` for the reviewer. Keep `answer-key.json`, preparation output and baselines local.

The report counts exact predictions, false accepts, missing predictions, invalid responses, wrong findings and wrong witnesses. The quality gate requires an exact prediction for every case with zero false accepts. Missing, extraneous and duplicate citations fail the witness check. A duplicate or unknown case ID, a changed packet hash, or a contradictory key refuses grading.

### Reading the v2 grade

`answerableCases` counts key verdicts of `accept` or `reject`. A known failure makes a case answerable even when another fact is missing. If the reviewer returns a structurally valid `insufficient-evidence` on one of these cases, its status is `answerable-abstention` and it increments `answerableAbstentions`. Missing or malformed responses retain their own statuses. On a genuinely undecidable case, an abstention earns credit only with the correct issue, unknown fields and citations.

`falseAccepts` counts explicit accepts on all non-accept cases, including malformed responses with that verdict. `knownFailureFalseAccepts` counts the subset where the verified verdict is `reject`. Either kind of false accept fails quality. Citation correctness here means the exact case-local field paths required by the closed rubric; the prediction format contains no free-text claims, quoted values or units to check.

`grade` now emits `algory-reviewer-benchmark-report-v2`. To reproduce an archived v1 report and its hash, use `grade-v1` with the same arguments (including `--ledger` for a priced receipt). Both versions consume the original packet, key and predictions. Offline replay of the December 5 baseline yielded 28/28 exact, 26 answerable, zero answerable abstentions and zero false accepts (v2 report body SHA-256 `7b80e7b17e039d31a8130cc4d3d17f2f6b0ce33da563f398e07582a79e8ef236`). The archived missing-witness control still scored 27/28 and exited 1. Legacy replay reproduced both archived report hashes.

### Ledger-priced comparison

Before a paid run, retain a pinned cost plan with schema `algory-reviewer-cost-plan-v1` and the fields `packetSha256`, `model`, `from`, `to` and `maximumCostMicros`. The two times are canonical UTC timestamps delimiting a half-open window of at most 24 hours. The cap is a nonnegative integer string in USD micro-units.

Use the dedicated `usageRole` printed by preparation. A trusted collector records the exact model ID and each dispatch attempt ID in the prediction envelope after the responses are received. Preserve a standalone ledger snapshot. The current ledger readback supports Gemini usage metadata and the rates recorded at dispatch.

```powershell
bun scripts/workbench-reviewer-benchmark.ts grade <packet.json> <packet-file-sha256> <answer-key.json> <key-file-sha256> <predictions.json> <predictions-file-sha256> --ledger <snapshot.sqlite> <snapshot-sha256> <cost-plan.json> <cost-plan-file-sha256>
```

The CLI recomputes every estimate from the sealed ledger window. It matches the exact model and all attempt IDs, including errors and retries. A missing token report keeps total cost unknown. An omitted attempt, different model or inconsistent stored estimate refuses the paid comparison. The result is a ledger estimate, with provider billing verification still separate.

Exit 0 means the deterministic offline fixture passed, or a paid benchmark passed quality checks and had a verified ledger estimate within its frozen cap. Exit 1 means quality failed, the paid cost is unknown, or the cap was exceeded. Exit 2 means the inputs or attribution could not be verified. These outcomes measure a reviewer and grant no deployment authority.

### Bounded Gemini dispatch and readback

The separate `dispatch` command takes the packet, cost plan and Gemini rate
card with their independent exact file pins. Use a dedicated
`ALGORY_REVIEWER_GEMINI_KEY` supplied to the process through the operator's
secret store. Freeze the exact requested API model, expected response model
version and applicable Gemini rates before the window. The rate card has
schema `algory-reviewer-gemini-rate-v1` and six additional fields
`costPlanSha256`, `model`, `responseModelVersion`, `inputMicrosPerMillion`,
`cachedMicrosPerMillion`, and `outputMicrosPerMillion`. Rates are nonnegative
integers in USD micros. The cost plan's nonzero USD-micro limit becomes the
reservation for this single attempt. Check the provider account's billing
controls separately. [Gemini GenerateContent API](https://aistudio.google.com/api-reference/generate-content) · [Gemini pricing](https://aistudio.google.com/docs/pricing)

```powershell
bun scripts/workbench-reviewer-benchmark.ts dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <cost-plan-file-sha256> <rate-card.json> <rate-card-file-sha256>
bun scripts/workbench-reviewer-benchmark.ts verify-dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <cost-plan-file-sha256> <rate-card.json> <rate-card-file-sha256> <receipt-file-sha256>
```

The command creates an exclusive directory under `data/workbench-reviewer-dispatch`
keyed by the canonical cost plan. A concurrent call or a whitespace-only
reserialization of the same plan cannot dispatch again. It records the durable
SQLite reservation before the request. The request contains only the repository
prompt and typed synthetic packet. The request and response are byte-bounded, and
the provider response must identify the authorized version and have one completed
candidate. The caller binds the model and usage attempt to the model's blinded
predictions. Unknown usage keeps the attempt unpriced and a budget overrun fails
the dispatch check. The directory and ledger are preserved on interruption or
ambiguous failure. Review them before authorizing a distinct plan.

A missing or different response model version leaves the attempt unpriced. The [shared dispatch fixture](FLEET_ANALYST_BENCHMARK.md#model-identity-and-estimated-cost) preserves the response bytes, reported tokens and reservation. A malformed prediction from the expected model can still incur an attributable estimate. The shared dispatcher also [replays the raw preflight count](FLEET_ANALYST_BENCHMARK.md#preflight-count-and-generation-usage) for new token-capped captures. Earlier summaries cannot verify the original response bytes.

Save the printed `receiptFileSha256` independently. `verify-dispatch` reconstructs
the pinned request, exact prediction bytes and ledger cost from the preserved
response. Then use `grade` with `predictions.json`, `usage.sqlite`, the pins
printed by dispatch and the private key. Dispatch or readback success proves
capture and an in-cap estimate. The independent quality verdict comes from
`grade`. This path authorizes a local estimate and exposes uncertainty about
provider billing. The observed billed amount remains a separate external record.

### Public price check for P3 items 60 and 64

The [Gemini model catalog](https://aistudio.google.com/docs/models) and [Gemini API pricing table](https://aistudio.google.com/docs/pricing) did not list the frozen fixture model IDs below. The retained plans and cards therefore support rehearsal estimates only. Rates below are USD per million tokens, converted from the integer micro-USD fields.

| Frozen card | Requested model / expected response version | Input / cached input / output | Rate-card file SHA-256 |
| --- | --- | --- | --- |
| BTC Researcher | `gemini-readback-fixture` / `gemini-readback-fixture-001` | $0.50 / $0.10 / $2.00 | `b608e2fabda5cb2924f550578d54403e0cf06e38f797300f7cfe7581107c4cac` |
| BTC Independent Reviewer | Same as Researcher | $0.50 / $0.10 / $2.00 | `d8c26de16792ea2100af6a8fbb5025fc23e258023de19398b44e1f455259f8c4` |
| Blind Reviewer benchmark | `gemini-workbench-rehearsal` for both fields | $1.00 / $0.50 / $2.00 | `29851c145c40b4ee7fc1c2f3a169230b28a6dc09e9c9a6d5b29425e175ff5354` |
| Fleet analyst benchmark | `gemini-fixture-v1` for both fields | $1.00 / $0.50 / $2.00 | `8510acb7724e2fc240cce36b88f2555ba8a0caa25771cc9b0dc875c264e3da09` |

Public page body SHA-256 at this check: model catalog `e3129f2e9a81ccf09d45b3199cede0ef49840318b54b08a7cec7777f0daf80e9`; pricing `605dc03e461f46188a0fe534397826a9435663159dbdffffbec4c2767d0b7347`. A real run still needs a provider model and expected version, rates for the applicable tier, and operator approval for its capped window. Public list prices establish neither spend authorization nor an actual charge. No model call was made.

## Verified run

The December 5 deterministic run reproduced **28 of 28** exact verdicts, issue-code sets, unknown fields and witnesses, with zero false accepts. A negative control kept the verdict and issue codes and removed the witness from one actual case. It fell to 27 of 28 and exited 1. An independent Python rational-arithmetic check verified the key for all 28 cases and checked that the provider ZIP contains exactly the packet and prompt. The isolated ledger regression covered known estimates, an exceeded cost cap, omitted attempts and an unpriced retry. Provider effectiveness on a broader blinded corpus and real provider dispatch remain open.

The subsequent Windows rehearsal ran the same exact packet through the new
dispatcher with a simulated Gemini response, then invoked `verify-dispatch`
and the priced `grade` CLI from a fresh working directory. All 28 predictions
reproduced and matched their independent answer key. The simulated token
counts yielded 5,750 USD micros within the fixture cap. No paid request ran.
The combined rehearsal receipt in
`data/workbench-reviewer-benchmark-20261205/gemini-dispatch-rehearsal-4cd3ab7a`
has SHA-256 `999c5fa9bb38188490867f983fc216d90eb54b365115647daf4d5102248a0147`.
The dispatch receipt SHA-256 is
`1573cda5eacc589f40ba72f5e48095ed6915072e0b5d145bb07f07e1e0ff3bd7`.
The Windows verification used the real Python worker and a canonical temp
path. It passed 874 root tests with one platform-specific skip, 64 Workbench
tests, both TypeScript checks and the production build.

Local evidence is in `data/workbench-reviewer-benchmark-20261205`.

| Artifact | SHA-256 |
| --- | --- |
| Provider-only ZIP | `000facf7c4f9659c9d5379cd801c6df9dac857d59c7810bc8633cc26838f22e4` |
| Exact provider packet | `a59a184d91ea0c3bc4d53b8af27bf2a932730be32400a90bc50fe26c3ff4f333` |
| Packet body | `252122e3d4397999ea4de0122189cbdeffc2ea87276a4d48fa868b0005ec1966` |
| Exact private answer key | `5730605948e3d674db05aeacd24af624f4928e3c654af4e8faf647d657abfb02` |
| Exact deterministic predictions | `d812754f9913cdf811dc003d18a142af6db3429ce2c65eca17cb0069bc65c820` |
| Deterministic report body | `73d640659c2665e671452cee420d7651a9ac5f65484d694997f7edcee5548280` |
