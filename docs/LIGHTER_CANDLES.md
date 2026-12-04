# Lighter BTC 5-minute candles (screening lane)

`scripts/fetch-lighter-btc-candles.ts` collects public venue candles for the BTC perpetual (market ID 1) at 5-minute resolution. It is screening input only. It is not order-book depth, observed fills, funding or settlement evidence, and it does not qualify a strategy for research or trading.

## Run

```
bun run scripts/fetch-lighter-btc-candles.ts --from 2026-08-31 --to 2026-11-29 --out <new directory>
bun test tests/lighter-candles.test.ts
```

- `--from` / `--to` are UTC (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SSZ`), form the interval `[from, to)`, must be 5-minute aligned, span at most 90 days and end at least one minute before now. Only completed buckets are requested.
- `--out` must be a new directory under an existing parent that is not a link. Nothing is overwritten.
- Exit codes: `0` sealed bundle, `1` incomplete bundle written, `2` input error with nothing written or requested.

## Behaviour

- One fixed endpoint: `GET https://mainnet.zklighter.elliot.ai/api/v1/candles` with `market_id=1`, `resolution=5m`, `count_back=0`, `set_timestamp_to_end=false`, `merge_mark_price=false` and Unix-second bounds. No credentials. Redirects are refused.
- Sequential pages of at most 500 buckets, about one request per second, a 20 s timeout, a 1 MiB body limit and at most 60 requests. The first failure stops collection; there are no retries.
- Rows must have the case-sensitive required fields `t, o, h, l, c, v, V, i`. The only other fields accepted are the optional raw prices `O, H, L, C` defined by the official model (`lighter/models/candle.py`); any other field stops collection. Optional raw prices must be positive numbers, with a consistent range when all four are present. They stay in the raw page bytes and are never substituted into `klines.json`, which uses lowercase `o, h, l, c` and base volume `v` under the fixed unmerged query. `t` is a 5-minute-aligned millisecond open time, prices are positive with a consistent OHLC range, `v` (base volume) is nonnegative, and `V` (quote volume) must be explainable by `v` within `[l, h]`, which catches swapped volumes.
- Each page keeps only rows inside its own window, plus at most one boundary row at the page end. That boundary row must match the next page's row exactly. Identical duplicates are counted once; a conflicting duplicate stops collection. Duplicate identity includes the optional raw fields, so the same bucket returned with and without them counts as a conflict rather than being silently merged.
- Missing buckets are counted and listed as ranges, never filled. A missing bucket may mean no trades or missing data; the bundle cannot tell which.

## Bundle

- `pages/page-NNNN.json`: exact response bytes, with SHA-256, byte counts, URLs and windows recorded in the manifest.
- `manifest.json`: status (`sealed` or `incomplete`), fixed query provenance, limits, per-page records, expected/returned/missing counts, missing ranges, errors, caveats and `bundleSha256`. `collectedAtUtc` is excluded from the digest.
- `klines.json`: only for a sealed bundle. Research Lab `Kline[]` with `openTime`, `closeTime` = bucket end − 1 ms, OHLC, and `volume` = base volume `v`.

An incomplete bundle has no `klines.json` and must not be used as a dataset.

## Venue terms

Checked on December 2, 2026 against the published terms dated December 29,
2025. The introduction explicitly covers the API. Access and Restrictions sets
eligibility and location restrictions, and §5 covers API availability and
prohibited uses, including harm to service availability. The published terms
contain no express grant to redistribute the downloaded candle bundles. ALGORY
keeps the raw market data in local ignored storage. Sharing a dataset or hosting
an external data service requires a separate rights determination.
[Lighter Terms of Service](https://lighter.xyz/terms)
