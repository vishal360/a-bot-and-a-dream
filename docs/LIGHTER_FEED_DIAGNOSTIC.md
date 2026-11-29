# BTC public feed diagnostic

`scripts/diagnose-lighter-feed.ts` measures what the public Lighter WebSocket delivers for BTC (market 1). It is a measurement tool only. It is not part of feed acceptance, does not change the 5 s staleness limit or the 99% healthy criterion, and is not a workaround for trading.

## Run

```
bun run scripts/diagnose-lighter-feed.ts --seconds 65 --out <new report.json>
bun test tests/lighter-feed-diagnostic.test.ts
```

- `--seconds` 10–900 (default 65). `--out` is optional and must be a new file under an existing directory; nothing is overwritten. The JSON report is always printed to stdout.
- Exit codes: `0` complete observation, `1` incomplete observation (report still printed), `2` usage or output-path error before connecting.

## What it does

- One connection to the fixed read-only stream `wss://mainnet.zklighter.elliot.ai/stream?readonly=true`. No authentication, database, orders or retries. The existing stream, acceptance code and evidence ring are not used or changed.
- Three fixed subscriptions, sent once on open, as documented in the [official WebSocket docs](https://docs.lighter.xyz/api/websocket.md):
  - `{"type":"subscribe","channel":"order_book/1"}`, replying on `order_book:1`;
  - `{"type":"subscribe","channel":"market_stats/1"}`, replying on `market_stats:1` with one `market_stats` object;
  - `{"type":"subscribe","channel":"market_stats","market_ids":[1]}`, replying on the bare `market_stats` channel with `market_stats` keyed by market ID.
- Each stats frame must identify BTC: `market_stats.market_id === 1` and `symbol === "BTC"` on `market_stats:1`, and the same on `market_stats["1"]` for the selected-market reply. Failures are counted as `identityMismatches`. If the venue rejects a subscription, the report shows it under `errors`.
- Answers venue pings and sends its own ping every 30 seconds. The measurement
  clock starts after the socket opens. A separate 10-second connect timeout
  applies. The probe stops at the frame limit or when the socket closes. It
  counts foreign-market frames separately and retains data for the three
  expected channels only.

## Report

Per channel, keyed by the channel string the venue returned:

- frame counts by type, first and last receipt;
- arrival gaps (monotonic clock): maximum and the count over 5 s;
- publication gaps from the frame `timestamp`: maximum, count over 5 s, regressions and repeats; maximum and minimum publication age against the local wall clock;
- `duplicatesExact` (identical bytes) and `sameContentNewerTimestamp` (payload unchanged apart from a newer timestamp, which is not evidence of a newer market observation);
- for the book, `bookSequenceBreaks` where an update's `begin_nonce` does not follow the previous nonce.

It also gives global counters (parse errors, oversize, unknown channels, venue error frames, pings), the stop reason and whether the planned duration completed.

`observationComplete` is true only when the planned duration ran, every expected channel (`order_book:1`, `market_stats:1`, `market_stats`) delivered frames, and no frame failed the BTC identity check. Otherwise the report lists `missingChannels` and `identityMismatches`, and the CLI exits 1. An incomplete probe is reported honestly rather than as a full one. It has no acceptance, health or trading verdict. The 5 s figure is reported only as a reference for counting long gaps.

## Caveats

- Publication age depends on the host clock; record the clock preflight alongside any run.
- One run is one sample of venue behaviour, not a guarantee.
