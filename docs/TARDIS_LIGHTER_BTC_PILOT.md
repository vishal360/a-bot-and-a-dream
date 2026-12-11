# Historical Lighter BTC depth pilot

The pilot reconstructed BTC perpetual market 1 from three fixed first-of-month Tardis raw windows. Each covers UTC midnight through 00:10, end exclusive. Tardis documents raw Lighter snapshots and updates, unauthenticated first-of-month slices and a provider-side collection location in Tokyo. The pilot retains that receipt clock and its original capture order. [Lighter feed details](https://docs.tardis.dev/historical-data-details/lighter) · [Raw feed reference](https://docs.tardis.dev/api/http-api-reference)

This supports local development and cost sensitivity. Current execution qualification still requires ALGORY's independently pinned recorder evidence and account settlement. Keep the raw provider tapes, projected facts and detailed reports in the local ignored data directory under the provider's use terms. [Tardis terms](https://docs.tardis.dev/legal/terms-of-service)

## Fixed probe design

- Reconstruct the full book with the existing ALGORY Lighter parser and require a snapshot root, a continuous nonce chain and a bounded receipt gap. Refuse a disconnect marker, unsupported channel, publication after receipt, extra snapshot or missing window tail.
- Schedule decisions every 15 seconds after midnight. Reference the last observable fresh book strictly before the decision. For each latency scenario, match the first fresh arrival after latency with publication strictly after the decision and before the exclusive 2.5-second deadline.
- Depth-walk buy and sell IOC requests of 0.005, 0.015 and 0.100 BTC independently. Use the first eight visible levels, the matcher's 50 bps price band and Standard regular IOC's published baseline of zero taker fees and 300 ms venue delay. The 700 and 1,500 ms delays are sensitivities. [Lighter fee and latency schedule](https://docs.lighter.xyz/trading/trading-fees)
- Measure signed costs against the decision mid. At five-minute boundaries also compare the hypothetical execution with the independently verified Lighter candle open. Probes use displayed depth independently. Account reservations, shared liquidity consumption, order routing, positions and settlement belong to later eligibility checks.

## Results

The three windows reproduced **31,248 messages**, 117 decision times and **2,106 hypothetical probes**. The largest boundary-inclusive receipt gap was 1.078 seconds. Every date had one starting snapshot. The independent Python oracle reconstructed the books with rational prices and matched the chosen receipt, round lot and cash amounts for every modeled result.

| Delay | 0.015 BTC side | Median cost vs mid | 95th percentile cost vs mid | Full matches / 117 |
| --- | --- | ---: | ---: | ---: |
| 300 ms | Buy | 0.244 bps | 0.950 bps | 113 |
| 300 ms | Sell | 0.177 bps | 0.904 bps | 112 |
| 700 ms | Buy | 0.271 bps | 1.236 bps | 113 |
| 700 ms | Sell | 0.151 bps | 1.095 bps | 112 |
| 1,500 ms | Buy | 0.269 bps | 1.469 bps | 113 |
| 1,500 ms | Sell | 0.140 bps | 1.580 bps | 108 |

At 300 ms, the 0.015 BTC probes had 225 full and 9 partial matches. The 0.100 BTC probes had 211 full and 23 partial matches. The matched amount determines the cost denominator. The three paired candle opens changed the reported cost relative to the decision mid by up to 0.185 bps. The signed values include short-horizon price movement. These closely spaced midnight probes support stress assumptions. Population fill rates and net strategy returns remain unknown.

## Reproduction and custody

```powershell
bun scripts/fetch-tardis-btc-depth.ts <completed-YYYY-MM-01> <new-directory>
bun scripts/verify-btc-candle-bundle.ts <local-Lighter-candle-bundle> <candle-manifest-sha256>
bun scripts/tardis-btc-ioc-pilot.ts <UTC-date> 10 <order-book.jsonl> <book-sha256> <verified-klines.json> <normalized-candle-sha256>
python -B research/verify_tardis_btc_ioc_pilot.py <report.json> <order-book.jsonl> <verified-klines.json> <report-sha256>
```

The fetcher uses the documented public endpoint, one fixed ten-minute slice and no credentials. Use its retained decoded-body hash and the normalized candle hash from the independent candle-bundle output. The pilot prints JSON and exits 2 when pins or replay disagree. Keep the original raw slices and their collection receipts under `data/tardis-btc-pilot-20261205`. The paired summary body SHA-256 is `ec1b856db264fb9d36257e78926d5cc95aa2aabefcb3f1a608b24a539912fab3`.

| UTC day | Raw depth SHA-256 | Pilot report body SHA-256 |
| --- | --- | --- |
| 2026-05-01 | `ac5040936e3c4f7c20719f3faac68cb3dd617488f13a28b0a0122126b4c969ef` | `aee77e6f46ecfa21c3a88fd78cee98da4a86ad676d219f8cf7d455d89f22aa93` |
| 2026-09-01 | `bfb3be96a33526f78107902f2b5c96da895aa635b395c8c06abac85959c7727a` | `fb0e459d94c113e3d17d4320f868e602951f4acd615a8c39c0017c60f6879403` |
| 2026-12-01 | `c46b675ca7fcf0cd9f11878683a191a4bba9217be4f30d67db7a57d449b20e9f` | `ef3f9b8ec327ea02b500603a350819ab534cd0df7692dcdc3ddb786dd8810b1f` |

The separate `engine-sources.zip` contains 42 byte-pinned sources plus the dependency files and independent verifier. All 45 members matched on readback. The extracted copy reproduced the September report digest. Archive SHA-256 `f21e38ed56b90efa58c3a18e0dfa3d6c86894e8a3863aa4e540e8980f02701d5`.
