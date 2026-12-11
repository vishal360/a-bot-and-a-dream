# Lighter depth replay pilot

This CPU-only pilot extends `../../qualia_lighter_starter.ipynb`. Open `lighter-depth-replay.ipynb` and run its cells, or run from the workspace root:

```sh
python -m unittest discover -s algory-qualia-results/01-depth -p 'test_*.py' -v
python algory-qualia-results/01-depth/run_depth_pilot.py
python algory-qualia-results/01-depth/verify_depth_exports.py
```

The replay uses the saved source bytes in `data/`, checks the verified starter hash and each recorded source hash, and does not need a network connection. `fetch_public.py` is a separate, bounded re-fetch of the three subsequent minute slices and public candles. A re-fetch can produce changed artifacts or fail if public access changes; do not use it to silently replace a pinned study.

## Files

- `depth-fills.csv`: one row per scheduled order, including refusals, fill quantities, VWAP and consumed price/quantity levels.
- `depth-costs.csv`: actual simulated IOC prices and side-signed costs relative to decision mid. Joined next-open prices and paired proxy differences are separate fields, with an explicit refusal reason when unavailable.
- `depth-cost-summary.csv`: side, size and network-delay groups. The all-minute actual mean and the paired actual/proxy means have different populations; use `observations` and `proxy_pairs` as denominators.
- `minute-coverage.json`: event coverage, chain validity, fill and refusal counts by minute.
- `ioc-known-answer.json` and `test_depth_replay.py`: a two-level partial IOC fixture and safety checks.
- `source-assumptions-manifest.json` and `fetch-results.json`: source addresses, content digests, schedule, clock and modeling assumptions, and public access results.

The next-open comparison is a candle-price diagnostic, not an additional simulated fill. The one-second freshness check uses receive time; upstream market-data age, actual exchange state and the trade time underlying the candle open are not established. Every hypothetical order is evaluated independently against observed depth, with no market impact, other competing flow, account validation or trading-strategy scoring. Historical fee, market mapping and instrument precision are not independently verified.
