# Funding and reviewer checks

This CPU-only package covers Binance USD-M BTCUSDT and Lighter BTC perpetual market 1 over the requested 2021–2025 historical window. No historical strategy P&L or reviewer-model evaluation was performed. The separate 02-history registry-admission gate remains in force.

## Funding inventory

- `funding-inventory.csv`: venue-level source availability, observed counts and original timestamp range. Unknown is not zero.
- `binance/data/btcusdt-funding.csv` and `binance/coverage-report.json`: exchange-checksummed monthly Binance `calc_time`, signed `last_funding_rate`, declared interval and coverage. Missing mark prices are blank. The completeness statement means expected archive cadence under the explicitly documented 60-second jitter tolerance, not independently verified settlement/account cashflows. The funding-history API returned a location restriction.
- `binance/raw/`: public monthly ZIPs, official SHA-256 files and API probe; `verify_funding.py` verifies the export from those bytes. `check_timestamp_offsets.py` documents millisecond offsets.
- `lighter/candidate-raw-history.csv`: raw API `timestamp`, `rate`, `direction` and `value` with response hash and exact source file. It is explicitly **unverified candidate history**, not settlement records or signed funding cashflows. `lighter/empty-query-windows.csv` lists source queries returning no rows; those windows do not prove missing settlements or market absence. `lighter/coverage-manifest.json` lists every requested window and response digest; `lighter/raw/` preserves each response.

The Lighter source documentation does not establish the rate units, direction interpretation, value units, or whether API timestamps are settlement events. Do not normalize its sign or join it as realized funding before an authoritative definition and coverage check. Binance `calc_time` values can occur milliseconds after the nominal boundary; do not snap them to an hourly bar. Resolve settlement-versus-next-open ordering and obtain same-venue settlement marks before any funded scoring.

## Synthetic break-even examples

`cost-stress-fixtures.json` contains only synthetic assumptions. `synthetic-cost-stresses.csv` shows 2, 5 and 10 bps per-side stresses; none is an empirical cost estimate. `cost_threshold.py` and `test_cost_threshold.py` implement the signed-funding and differential-turnover arithmetic. `cost-model-assumptions.md` states formulas, edge cases, admission requirements and the fixed-path limitation. The earlier historical candidates remain unscored.

## Reviewer benchmark

- `reviewer-input.tar.gz` is the model-facing package: 20 reports, cited evidence, the pinned evidence manifest and rubric. It omits the gold labels, generator, evaluator and tests.
- `reviewer-gold.tar.gz` is the **withheld evaluator** package: labels, evaluator, tests and generator. Do not expose it or the case/label evidence table to the reviewer being evaluated.
- `reviewer/` contains the full local set, including `cases.jsonl`, `gold.jsonl`, and `README.md` with the verdict/issue and required-citation rubric. All reports and underlying evidence are synthetic. The SHA-256 evidence manifest detects changes relative to a separately pinned digest; it is not a digital signature.

These small templated cases check a closed set of failure modes and include clean and insufficient-evidence controls. They do not establish reviewer generalization, production venue mechanics or resistance to memorization.

## Reproduce

From the workspace root:

```sh
python -B algory-qualia-results/03-checks/build_funding_inventory.py
python -B algory-qualia-results/03-checks/build_cost_stresses.py
python -B -m unittest discover -s algory-qualia-results/03-checks -p test_cost_threshold.py
python -B -m unittest discover -s algory-qualia-results/03-checks/binance -p test_*.py
python -B -m unittest discover -s algory-qualia-results/03-checks/reviewer -p test_*.py
```

The scripts above read saved source bytes, not live endpoints. Re-fetching can change the source history and must be treated as a new documented collection. The notebook is a separately delivered view of the saved outputs; the portable archive excludes it.
