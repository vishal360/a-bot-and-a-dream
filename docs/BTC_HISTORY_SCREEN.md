# Local BTC history screen

The local CLI has two entry points. Neither reads or writes prospective holdout or trading state.

```powershell
bun scripts/btc-history-screen.ts --preflight
bun scripts/btc-history-screen.ts --fixture
```

`--preflight` checks the imported Qualia proposal and all 23 referenced artifact hashes. It validates hourly prices, file alignment and that every position uses the previous completed hour's decision. The bundle path defaults to `data/qualia-import-20261202/02-history`. Pass a different extracted bundle path after `--preflight` to relocate the same pinned export. Its 26,280 development hours and 17,544 reserved validation hours are reported separately. This step does not evaluate returns.

`--fixture` admits nine synthetic combinations in a fresh registry under `data/btc-history-fixtures/<id>`. It evaluates three fixture schedules with 2, 5 and 10 bps one-way costs and attaches the report SHA-256 to the terminal receipt. The report also includes cash and buy-and-hold comparisons. Neither this fixture nor the underlying next-open model uses funding or simulates Lighter depth. Price-only quantity uses the available capital inclusive of entry costs, stays fixed through the position, and is marked at the last close when still open. Drawdown is measured on open, post-fill and close events. Costs and turnover are applied once per fill. There is no forced terminal exit.

Windows verification reproduced the preflight and nine scenarios. The reopened registry receipt matched the report hash. The focused tests and registry regression suite passed with 17 tests and the POSIX-only signal test skipped. To target the current checkout without including archived workspaces, run:

```powershell
bun test ./tests/btc-history-screen.test.ts ./tests/research-trials.test.ts
bun run typecheck
```

The Qualia proposal remains unadmitted for historical scoring. The January opening probes to the public Binance funding history API returned blank marks on the first two entries of 2021, 2022 and 2023. The equivalent 2024 and 2025 probes returned prices. A funded run needs a validated mark source across its whole window and a rule for funding debits under fully allocated positions. A separately scoped price-only development run can answer a narrower question if authorized within the research plan. Preserve the 2024–2025 validation returns and prospective Lighter holdout until their respective protocols are ready. [Binance funding history](https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-History)
