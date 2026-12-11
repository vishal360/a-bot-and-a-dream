# Additional Knowledge records resolved by claim ID

Selected claim text is summarized below. Source excerpts already present in the pinned source, report outputs, or logs are referenced by relative path instead of duplicated. Paths in this file are relative to the handoff and `upstream/` is under `algory-direction-review/`. Where the original command log is not packaged, the useful claim excerpt is retained here. See `FINDINGS.md` for the other findings, `tables/index.json` for table snapshots, and `claim-coverage.json` for reconciliation. This is not a serialized Knowledge graph.

| Claim | Evidence or supported finding | Source pointer |
| --- | --- | --- |
| C-048b8b83738f | Verified BTCUSDT funding-rate series covers 2021–2025 at declared eight-hour cadence; no exact marks or independent API cross-check. | C-f3e7c3f25004, C-39bdf4eb4e8a |
| C-07b0e1b66f8d | Raw lineage and input tracker are proven on fixtures; bind production coverage and settlement before scoring. | `upstream/docs/CONTINUE_ALGORY.md:230` |
| C-159ab203dd3c | Scoring still requires a frozen candidate protocol, qualified continuous history, and verified funding. | `upstream/docs/BTC_ROADMAP.md:20` |
| C-1f2ff64d1676 | Funded hold starts at the window start; the statistics worker permits a minimum of one trade. | `upstream/src/btc-execution-evaluator.ts:320–322`; `upstream/research/btc_trial_statistics.py:91` |
| C-263d6270dfc7 | The pinned checkout resolved to `1429675713a9afb08bd8ed291252715b0875d5ca`. | Offline excerpt from checkout log; root README and manifest pin the same revision. |
| C-27bc4a95279f | Non-accepted submissions become unresolved, and product notional is multiplied before safe-integer validation. | `upstream/src/testnet-execution-bridge.ts:36–39`; `upstream/src/execution-coordinator.ts:144–145` |
| C-2b2a4ba9152c | Clean original holdout regression: 14 pass, 0 fail, 219 assertions. | `algory-direction-review/experiments/plan/clean.log:19–21` |
| C-34a078613c6b | Ideal half-open-window ceiling is floor of executable decision hours divided by two. | `upstream/src/btc-preflight-binding.ts:35–38` |
| C-365706e4cb8f | Pinned frozen evaluator routes non-ready statistics input to invalid-data. | `upstream/src/btc-frozen-evaluation.ts:14–20` |
| C-37dc64b296d7 | Exact one-sided fair-coin probability at 55 out of 100 was 0.184101. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-394fd68887cc | Shadow cost export refuses a window wider than 24 hours. | `upstream/src/agent-usage.ts:57–61`; `upstream/src/btc-shadow-veto.ts:75` |
| C-3ae4fc5a3dc4 | Sub-second funding archive offsets can change event ordering relative to the nominal boundary. | C-54a3bf48b884, C-74df034092d8 |
| C-4333e8bb6267 | Straight-line sizing from the published hour reaches the bytes cap before the duration cap. | C-203f0900fa4e |
| C-49a07282e4d4 | A stale stats event can tear down the whole stream. | `upstream/src/lighter-stream.ts:209` |
| C-4e4fd3896adb | Both evaluators subtract persistent consumption at each side and price. | `upstream/src/btc-execution-evaluator.ts:246–247`; `upstream/src/paper.ts:537–541` |
| C-524754f5defc | The testnet adapter passes literal integer flags to the signer. | `upstream/src/lighter-testnet-adapter.ts:161–163` |
| C-56979ef0ba13 | In the three valid 0.1 BTC buy joins without extra delay, IOC averaged 0.66 bp and the next-open proxy 1.15 bp. | C-b1116020012a |
| C-592afe316c4e | The Workbench checks the registry file identity and rejects mismatches. | `upstream/research/workbench/src/workspace.ts:199` |
| C-5d6356f15fa1 | Simulator settles funding against prior inventory before a same-timestamp decision or fill. | `upstream/src/btc-execution-evaluator.ts:36` |
| C-5e2176afdb18 | Open-notional tracking subtracts exit proceeds, not proportional opening basis. | `upstream/src/paper.ts:454–455`; `upstream/src/fleet.ts:85–86` |
| C-60e28b6c7420 | Synthetic single-trade path with negative warmup drift cleared both bounds. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-64677058ab85 | Carbon 4 patch verification: 58 pass, 0 fail, 827 assertions across five files. | `algory-direction-review/experiments/carbon4/patch-verification.log:71–74` |
| C-6b5ae5fbd11d | Usage-ledger validation is hardcoded to Gemini. | `upstream/src/agent-usage.ts:70–72` |
| C-709e344eee38 | No scored BTC trial at the pinned roadmap state. | `upstream/docs/BTC_ROADMAP.md:200` |
| C-723582ef6459 | The registry admits and consumes a one-use registration atomically before scoring. | `upstream/src/research-trials.ts:523–527` |
| C-75f77da9f076 | Worker accepts one versioned JSON request on standard input and emits JSON. | `upstream/research/btc_trial_statistics.py:164` |
| C-7ec04ba467f3 | Usage is provider-restricted, and the short release cap interacts with a longer forward-paper gate. | C-6b5ae5fbd11d, C-c1119a505fd2 |
| C-88c27af51cc6 | The accepted states include `unknown-answerable`. | `upstream/research/workbench/src/evidence-reader.ts:216` |
| C-8a6054852986 | The freeze CLI uses the StrategyRegistry lookup while BTC preflight separately locks the rule ID. | `upstream/scripts/research-holdouts.ts:70–74`; `upstream/src/btc-preflight-binding.ts:187–188` |
| C-8e5f46adafa7 | Synthetic observer redundancy handles isolated faults; shared missing intervals cannot be recovered by reconnect. | C-042ef8389b77 |
| C-98769bf3637a | Native replay and ledger suite: 39 pass, 0 fail, 248 assertions across four files. | Offline excerpt from native test log. |
| C-a50b9a6c3ae9 | Release limits are capped by realized maxima in the qualifying window. | `upstream/src/paper-release-manifest.ts:517–520` |
| C-a70baefa72c9 | Review manifest indexes the patch, blind review and master playbook hashes. | `algory-direction-review/experiment-manifest.json:21–32` |
| C-a7c5ea8f703b | Modeled backend parity does not establish venue-level coverage or settlement. | C-723582ef6459, C-5d6356f15fa1, C-07b0e1b66f8d |
| C-a9a15029dec0 | At the observed frame rate, 34,654 2,000-frame chunks are estimated for 720 hours. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-aab14ec33bf2 | Published feed acceptance and a valid exact-hour tape existed; qualified prospective execution coverage and account settlement were unproven. | `upstream/docs/BTC_DATA_VERDICT.md:3` |
| C-ab0cbab6235f | Original provenance validator requires UUIDs, caps chunks at 1,000, and rejects boundary overlaps. | `upstream/src/research-holdouts.ts:188–196` |
| C-ad720ce9d251 | Hourly archive checks passed for all 60 months and 43,824 source-faithful rows. | C-ffa707c39033, C-c108f37bdd47 |
| C-ae3be97947a0 | ExecutionCoordinator explicitly denies unsupported environments including mainnet. | `upstream/src/execution-coordinator.ts:65–66` |
| C-b8a494577c1f | Synthetic high-precision product example hit 1.1102 times the safe integer bound. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-bc3ce9804c63 | Expected, not 80%-probability, collection duration at the observed cadence: about 104.6 days for 30 trades with warmup. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-bf53e4254844 | Pinned evaluator permits funding cash debits on held inventory but blocks buys without adequate cash. | `upstream/src/btc-execution-evaluator.ts:209–210,261` |
| C-c1119a505fd2 | The policy sets 14-day release validity and 30-day minimum forward paper. | `upstream/src/paper-release-manifest.ts:19–20` |
| C-c715127d0146 | Synthetic 10-bp drag versus credit shifts the erasing one-way cost from 10 to 20 bps at 30 bps gross edge. | C-5b5bdf8a2353 |
| C-c903c8206ca4 | Historical descriptive mean entry spacing is about 82.84 hours. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-c9816ff90f70 | Published exact-hour observation: 96,260 frames, 49 captures, 221,158,160 bytes; not a guarantee for longer windows. | `upstream/docs/BTC_OPERATOR_RUNBOOK.md:154` |
| C-cf859b0d7859 | Prior draft breakout inventory reports 529 entries. | `QUALIA_STRATEGY_RESEARCH.md:17` |
| C-d071a7a04d2a | The simulator’s funding timing and inventory conventions remain assumptions until resolved. | `upstream/docs/LIGHTER_FUNDING_EVIDENCE.md:147–149` |
| C-d29ccd0941ac | At 48.13 captures/hour, the former 1,000-capture cap permits about 20.78 hours. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-d2c7cd60c86e | Public observed BTC order metadata lists 0.00007 minimum base, 10.000000 minimum quote and size/price/quote decimals 5/1/6. | Offline excerpt from the public metadata observation; not current venue verification. |
| C-de2c0cc8559a | Documented snapshot hashing reads files in memory. | `upstream/docs/NEXT_STAGES.md:42` |
| C-e17125f4541a | Archive depth projection refuses a product of levels and observations above 500,000. | `upstream/src/archive-audit.ts:215–221` |
| C-e2d85f1e9257 | Funding fixture parity proves modeled accounting only, not venue settlement. | C-042ef8389b77, C-d071a7a04d2a, C-5d6356f15fa1 |
| C-f271efd84240 | Code exhibits default SPA block sizing, the 55/100 promotion threshold and in-sample conformal coverage. | `upstream/research/spa_verify.py:98–101`; `upstream/src/agent-promotion.ts:10–15`; `upstream/research/conformal_calibration.py:132–133` |
| C-f82d029b1f0b | Under the modeled non-overlap/age rule, minimum mandatory disarm gap is nine days. | `algory-direction-review/experiments/carbon4/record_carbon4_evidence.py` |
| C-fd9a7f1f1eda | `Paper.submit` is the sole paper ledger writer. | `upstream/docs/BTC_ROADMAP.md:45` |
