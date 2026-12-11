# Local BTC history screen

The history screen has read-only input preflight and a synthetic registry rehearsal. The separate development runner uses ALGORY's history registry lane.

```powershell
bun scripts/btc-history-screen.ts --preflight
bun scripts/btc-history-screen.ts --fixture
```

`--preflight` checks the imported Qualia proposal and all 23 referenced artifact hashes. It independently reproduces each breakout, daily trend and pullback position from exact historical OHLC prices and checks every decision and entry or exit marker against the export. A daily close enters the rule only after its complete UTC day. A change first applies at the next hour's open. The bundle path defaults to `data/qualia-import-20261202/02-history`. Pass a different extracted bundle path after `--preflight` to relocate the same pinned export. Its 26,280 development hours and 17,544 reserved validation hours are reported separately. This step does not evaluate returns.

`--fixture` admits nine synthetic combinations in a fresh registry under `data/btc-history-fixtures/<id>`. It evaluates three fixture schedules with 2, 5 and 10 bps one-way costs and attaches the report SHA-256 to the terminal receipt. The report also includes cash and buy-and-hold comparisons. Neither this fixture nor the underlying next-open model uses funding or simulates Lighter depth. Price-only quantity uses the available capital inclusive of entry costs, stays fixed through the position, and is marked at the last close when still open. Drawdown is measured on open, post-fill and close events. Costs and turnover are applied once per fill. There is no forced terminal exit.

Windows verification reproduced the preflight and nine scenarios. The reopened registry receipt matched the report hash. The focused tests and registry regression suite passed with 17 tests and the POSIX-only signal test skipped. To target the current checkout without including archived workspaces, run:

```powershell
bun test ./tests/btc-history-screen.test.ts ./tests/research-trials.test.ts
bun run typecheck
```

## Frozen 2021–2023 development campaign

```powershell
bun scripts/btc-history-development.ts freeze <new-directory> [bundle-folder]
bun scripts/btc-history-development.ts run <directory> <plan-sha256>
bun scripts/btc-history-development.ts inspect <directory> <plan-sha256>
python -B research/verify_btc_history_development.py <directory> <plan-sha256> <report-sha256>
```

The freeze copies only the 26,280 development hours, three independently verified causal schedules and ten fixed breakout placebo schedules into the scoring input. It pins the exact dataset, policy and source closure before returns can be computed. Retain the printed plan SHA-256 independently. The run admits all nine rule and cost combinations in one registry transaction before scoring and binds the three evidence references. The fixed campaign ID gives the campaign one claim in ALGORY's local registry even if someone copies the plan to another folder. If a process is interrupted, retain both its registry row and any unsealed report. The inspection command reads an already sealed report without scoring.

Report rows include cash, buy-and-hold, and an initial cash and hold portfolio weighted by each rule's realized development exposure. The ten breakout placebos also preserve the original run-length distribution and boundary exposure. The exposure and placebo comparisons are descriptive and conditional on the realized schedule, with no inferential p-values. Annual returns use continuous accounting across UTC year boundaries. Funding is explicitly excluded while matching historical settlement marks are being qualified. [Binance funding history](https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-History)

ALGORY sealed the campaign on December 4 under trial `11dd5e42-fc2e-4eee-a1ee-4fe11dff9bb5`. The report is in `data/btc-history-development-v1`. The independently retained plan hash is `e1eb1c44632291c2046ee89d1df646a564b49fde66beda7d62a5fd86b5d88989`. The report hash is `aa96beb0a8787e1e7a6502c4717d112367f371bcb3a1b587c2d6a6becf7e6b65`. The Decimal verifier reproduced all 42 candidate and comparator portfolios.

`engine-sources.zip` in the campaign directory preserves the exact 27 engine files, dependency lock and manifest, and independent verifier. Its readback matched all 30 files. Archive SHA-256 `2da163bf76c058afa099fb59645e69812b2142502aa9147bdc8cdffd04ce1086`.

| Rule | Net price return at 5 bps | Excess vs exposure-matched mix | Max drawdown | Closed trades |
| --- | ---: | ---: | ---: | ---: |
| 24h/12h breakout | −48.42% | −65.75 pp | 66.62% | 304 |
| Daily 20/100 SMA | −0.07% | −19.05 pp | 45.45% | 5 |
| Trend-filtered pullback | −15.36% | −21.04 pp | 33.02% | 204 |

All three also trailed the matched exposure comparison at 2 bps. Keep the 2024–2025 return results unopened for this batch. The 2021–2023 evidence gives no reason to advance these rules to Lighter execution or forward paper. The result is specific to this price-only campaign. A funding-inclusive screen requires qualified settlement marks and explicit settlement and collateral policies.

The December 4 Windows check passed typecheck, 819 tests and the production build, with one POSIX-only test skipped. A second copy of the campaign could not claim another run in the registry. Inspection refused changes to either the saved inputs or the report.
