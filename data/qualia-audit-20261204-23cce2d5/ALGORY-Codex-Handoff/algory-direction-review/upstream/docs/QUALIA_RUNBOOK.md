# Run ALGORY research in Qualia Cloud

Start while Azure observes the live feed. The public archives and synthetic fixtures have their own inputs. Azure's independently verified report is one prerequisite for the prospective Lighter trial. That trial also needs qualified capture coverage, funding and execution evidence, a frozen candidate and protocol, and registry admission. Keep the Azure observer on its own VM.

## Open the workspace and verify the starter

1. In [Qualia Cloud](https://app.quadrillion.ai/), create **New workspace** and name it **ALGORY BTC Research**. Check the remaining balance and expiry in **My usage**. Close **Add extra Compute** if it is open.
2. Upload [qualia_lighter_starter.ipynb](../research/qualia_lighter_starter.ipynb) through the **Files** sidebar. Open it and select a **Python CPU** kernel from the notebook toolbar. Use an available CPU kernel first. If a machine is required, use **Compute / GPUs → Add → CPU Only** and accept the displayed rate only if it fits your remaining credits.
3. Run all notebook cells. Expect one snapshot and 1,006 updates in Lighter BTC perpetual market 1 with zero sequence breaks. Download `algory-qualia-results/sample_report.json` from **Files** to check export early. If the public endpoint is unreachable from Qualia, put the [verified public sample](../data/qualia-btc-history/tardis-lighter-market1-2026-05-01-minute0.jsonl) in the workspace root and rerun. Only upload that copy if your data-use terms allow it. The starter needs no Python packages beyond the standard library.
4. Open Qualia chat with **Ctrl+K** on Windows and paste **Prompt 1** below into the chat with the notebook open. Submit the next prompt after downloading the preceding results. Use public or synthetic inputs. The private ALGORY checkout, Azure evidence, prospective holdouts, credentials and registry stay local.

[Qualia setup](https://docs.quadrillion.ai/getting-started) · [Files](https://docs.quadrillion.ai/file-explorer) · [Kernel and compute selection](https://docs.quadrillion.ai/kernel-toolbar)

## Prompt 1 — Lighter depth and execution

```text
Use the open ALGORY Lighter starter notebook. Build a CPU-only exploratory replay under /project/algory-qualia-results/01-depth. Reconstruct the order book from the first snapshot and apply the deltas in receive order, deleting zero-sized levels. Reject crossed books, broken nonce chains, missing snapshots and stale observations. Save one known-answer fixture with a two-price-level IOC and a partial fill. First test the verified minute from May 1, 2026. If it works, check whether a few other public development minutes are available. Report coverage and refusals per minute and never fill across gaps.

Use a fixed hypothetical order schedule and size/delay grid for this pilot. Compare the simulated side-specific price and quantity at arrival with decision-time mid. Use Lighter Standard regular IOC as the reference scenario, including 300 ms venue delay and zero regular taker fee. Keep any extra network delay explicit. Join a public candle next-open proxy only where both sources genuinely overlap and the required quote timestamps are available. Report the proxy difference separately from the actual simulated price. Export a notebook, a test, cost and fill CSVs, and a source and assumptions manifest. Stop the stage after the first verified results or if the pilot projects above the earlier of four hours and three credits. Do not score a trading strategy in this stage.
```

## Prompt 2 — Historical strategy and placebo design

```text
Use CPU and write under /project/algory-qualia-results/02-history. Fetch and checksum Binance public BTCUSDT USD-M perpetual hourly files for January 2021 through December 2025. Expect 43,824 completed hours. Use 2021–2023 for development and reserve 2024–2025 return comparisons for the locked historical validation. Prepare three fixed long/flat rules: completed hourly close above the prior 24 highs with exit below the prior 12 lows; completed daily 20/100 SMA trend; and an hourly two-standard-deviation pullback around the previous 24-hour mean while the last completed daily close is above its 100-day SMA. Follow the uploaded strategy brief for the exact exit and timing. No extra variants in this batch.

Produce descriptive signal counts, exposure and turnover proxies. Prepare seeded random long/flat schedules on the development dates that match the breakout's exposure, number of trades and holding-time profile. Produce synthetic fixtures for look-ahead, next-open pricing, signed funding at the actual settlement time, and gross minus costs reconciliation. Prepare a paired comparison of the locked candidates with cash, holding the perpetual and the placebos. Export the code, data hashes, seed list, tests and scoring manifest to ALGORY for registry admission before evaluating strategy P&L. Cap the pilot at three compute credits.
```

## Prompt 3 — Cost map and Reviewer fixtures

```text
Use CPU and write under /project/algory-qualia-results/03-checks. Inventory public BTC perpetual funding by venue and original settlement timestamp. Preserve the sign, cadence, available range and missing periods. Use synthetic examples to show how signed funding and turnover drive the cost level that erases gross excess over the benchmark. Export cost stresses based on actual coverage or clearly labeled assumptions. Prepare the calculation for admitted historical results when available.

Create 20 small synthetic reports with deterministic gold labels and cited fixture evidence. Include future-bar usage, phantom fills, reversed funding, cherry-picked trials and mismatched hashes. Include clean controls. Export the cases, labels and an evaluation rubric for ALGORY's Reviewer. Keep generation within the agent allowance and cap extra compute for this stage at one credit.
```

## Optional later tasks

- **Trial calibration.** Upload [qualia_power_reference.ipynb](../research/qualia_power_reference.ipynb) and use the [calibration assignment](QUALIA_EXPERIMENT.md). Run the known-answer notebook, then measure the false-pass rate with synthetic at-floor inputs before estimating power.
- **L4 pilot.** For TimesFM, choose **Compute / GPUs → Add → L4 → Add Compute** when the qualifying data, primary metric and simple baseline are ready. In that notebook's kernel menu, select the new compute. Switching compute restarts the kernel. Pin a TimesFM 2.5 checkpoint. Compare predictions of BTC realized volatility on post-checkpoint development data with trailing volatility and EWMA. Time the CPU baseline first and cap the L4 pilot at an hour or the available budget, whichever comes first. Download forecasts, metrics and timings. [Checkpoint](https://huggingface.co/google/timesfm-2.5-200m-pytorch)
- **Engine comparison.** Qualia can make the independent reference and synthetic replay fixtures. Compare them against ALGORY locally, where both engines can receive the exact same fixture and one fixed IOC schedule.

Use [QUALIA_STRATEGY_RESEARCH.md](QUALIA_STRATEGY_RESEARCH.md) for the exact rule definitions. Upload it before Prompt 2. Keep the first three stages under eight total compute credits using the actual rates, and reserve the last two hours before expiry for export when practical. Download each finished notebook, script, CSV, test log and manifest from **Files**. If individual downloads are impractical, zip just the results folder in the workspace terminal and download that file. Check that the results open locally and stop any extra machines in **Compute / GPUs** when their work is done.
