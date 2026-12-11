# BTC historical preparation: admission handoff

**Status: proposed, not admitted. No strategy returns or P&L have been evaluated.** This directory is a local handoff for ALGORY. No private repository, registry, acceptance record or prospective Lighter holdout has been uploaded.

## Reproduce on CPU

From the workspace root:

```sh
python -B -m unittest discover -s algory-qualia-results/02-history -p 'test_*.py' -v
python algory-qualia-results/02-history/verify_export.py
python algory-qualia-results/02-history/verify_admission_bundle.py
```

The notebook `btc-history-preparation.ipynb` shows the same descriptive checks and reads saved inputs. It is delivered separately from the admission archive, which contains the code, public source data, hashes, seeds, fixtures, tests, and manifest. `prepare_history.py` rebuilds signal and development-placebo artifacts; it does not compute returns. Rebuilding the scoring manifest with `build_admission_manifest.py` changes the proposed hash bindings and must not be treated as an admission. Re-running the network collector may change source archives or hashes and should be performed as a separate documented collection.

## Contents

- `raw/`: public monthly Binance BTCUSDT USD-M 1h ZIPs and exchange checksums.
- `data/btcusdt-1h.csv` and `source-manifest.json`: canonical UTC history and per-month verification details.
- `candidate-specifications.json`, `history_signals.py`, and `signal-positions.csv`: the three fixed causal rules, hourly decisions and next-open positions.
- `yearly-signal-summary.csv`: entry and exit signals, executed position changes, long hours, exposure fraction, and one-way turnover counts. A signal is attributed to the year of its completed hourly bar; position changes are attributed to the next-open year. Cross-year positions are not reset.
- `seed-list.json`, `history_placebos.py`, `dev-placebo-positions.csv`, `dev-placebo-trades.csv` and `dev-placebo-matching.csv`: ten deterministic 2021–2023 schedules. They exactly preserve breakout exposure, run count, run-length multiset and boundary state. They condition on the complete development breakout path and are **ex-post matched controls**, not deployable causal signals.
- `fixtures/`, `execution_fixture.py` and `test_*.py`: synthetic warmup, future mutation, next-open timing, funding settlement, no-gap, terminal mark and accounting fixtures. The accounting reference accepts synthetic fixtures only; it is not a registered production scoring engine.
- `scoring-admission-manifest.json`: proposed paired comparison, split boundaries, full input and code hashes, sizing, all-in cost assumptions and future scoring gates.

## Admission and funding gates

The proposed cost is 5 bps per side, with 2 and 10 bps sensitivity cases, all applied to traded notional and inclusive of fee, spread and slippage. Funding is separate. The proposed fixed-quantity fully funded entry may conflict with strict no-leverage or solvency requirements after funding; this must be resolved before scoring rather than silently borrowing or changing quantity.

Historical funding rates and settlement marks have not been acquired or verified. A funding-inclusive scorer must bind them to their actual settlement instants; missing funding must never be silently set to zero. A separately admitted price-only result must be labeled as such. The actual scoring engine, registry binding, funding policy, and the separately referenced trial-calibration brief remain outstanding. Placebos are defined on development dates only; validation-period placebo comparisons require a separately preregistered protocol.

The 2024–2025 period is reserved for locked historical validation. Using that period to select a strategy spends it for that choice; the prospective Lighter holdout remains separate.
