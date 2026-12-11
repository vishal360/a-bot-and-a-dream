# December 2 Qualia export intake

See the [original Carbon 4 playbook and full Qualia review archive](QUALIA_REVIEW_ARCHIVE.md) for the detailed P0-P8 execution guidance and companion evidence.

All three exports were downloaded and verified on Windows. The bundle contains descriptive research, a depth replay pilot and synthetic evaluation fixtures. The historical admission manifest arrived as a proposal. ALGORY's admitted development results are recorded below.

| Export | SHA-256 | Verified contents |
|---|---|---|
| `01-depth.zip` | `2b35eca75ae66011478ff3d3d4f7e4f0e29a6a7b2102244d38c08f86fdc9acb9` | Four contiguous Lighter market-1 minutes, one initial snapshot and 3,953 updates, 432 hypothetical IOC probes and 18 summary rows. The archived sample is a short development slice. |
| `02-history.zip` | `ada60370e043c0055591f48e61212aa16c0ee5d66c7c4bf13998bd93da1276a0` | 43,824 hourly prices, causal signals, 10 matched development schedules, 23 frozen artifact hashes. The 60 monthly ZIPs match ALGORY's independent archive byte for byte. |
| `03-checks.zip` | `ae14206d7b5cc37e5ed42ddb5e1517c7261d39c3662eafe8b130d06c9019b1d8` | 257 artifact digests, 5,478 Binance funding-rate rows from 60 checked archives, 8,368 unclassified Lighter funding rows, 24 synthetic cost scenarios and 20 Reviewer cases. |

The original ZIPs remain in Downloads. Staged copies are under the ignored `data/qualia-import-20261202` directory. Stage 3 is under `algory-qualia-results/03-checks` within that directory to match its exported manifest paths. Its verification script originally failed to find the paths when extracted directly under the intake directory. It passed in the expected layout with the exported bytes unchanged.

Ran 49 offline tests for depth, historical signals, placebos, execution fixtures, cost arithmetic and Reviewer fixtures. All passed. The separate export validators also passed. Cloud collector tests that import the Qualia runtime were outside this check.

The depth pilot reports all 432 orders filled in simulation, evaluated individually against the displayed book. Its 324 candle-price pairings reuse a short, overlapping source window. These observations can test replay mechanics and help plan wider sampling. They give no basis for a population fill-rate estimate or the prospective feed or trial gate.

Keep Reviewer labels and the evaluator bundle local. The model-facing archive was checked against the case and evidence hashes and excludes the gold labels. It is ready for a bounded benchmark when the model-facing Workbench contract is ready. No model was evaluated during intake.

## Historical development and remaining evidence

The Qualia bundle passed preflight. A synthetic rehearsal used the real registry to seal all nine scenarios with a matching report hash. A follow-up public Binance API probe returned exact settlement timestamps and rates for the sampled events. Its `markPrice` field was empty on the first two events of each year from 2021 to 2023 and populated on those sampled in 2024 and 2025. Full settlement mark coverage still needs verification. [Local scoring runbook](BTC_HISTORY_SCREEN.md)

December 4 follow-up. ALGORY separately froze and sealed a price-only development campaign using 2021–2023. All three rules trailed the exposure-matched comparison at each modeled cost. See the [results and evidence](BTC_HISTORY_SCREEN.md#frozen-20212023-development-campaign).

- The sealed development campaign binds its rules, cost scenarios, dataset and split before scoring. A separate funding-inclusive engine must book funding cash flows against eligible inventory.
- The exported Binance rates retain their original settlement-related timestamps, but the matching settlement mark prices are absent. A funding-inclusive evaluation requires a validated same-venue source and ordering policy. Alternatively, a separately declared price-only screen can answer a narrower question with a local scorer and explicit scope.
- Resolve how positions pay funding under the proposed 100% allocation. Exact full allocation including entry fees leaves no free cash for a later debit. Document and test the collateral convention and failure behavior before running the funded comparison. Do not silently borrow or resize a fixed quantity.
- Preserve 2024–2025 for the declared locked historical validation. The delivered placebo schedules are descriptive controls matched ex post on 2021–2023 exposure and holding patterns. Ten schedules provide a mechanics check and a small reference set. A false-pass study needs its own declared null and larger sample.
- Lighter candidate funding API rows need independent semantics and coverage checks before use. Prospective Lighter scoring continues to depend on the existing feed and execution gates.
