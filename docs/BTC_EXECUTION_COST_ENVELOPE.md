# Lighter BTC execution-cost envelope

This development diagnostic extends the three midnight raw-depth pilots to full UTC days in the earlier June–August development window. It uses predeclared dates June 1, July 1, and August 1, 2026, on Lighter BTC perpetual market 1. The dates are the public first-of-month datasets. They select availability and UTC times before any costs are examined. [Earlier raw pilot](TARDIS_LIGHTER_BTC_PILOT.md) · [Provider snapshot schema](https://docs.tardis.dev/downloadable-csv-files/data-types#book_snapshot_5)

## Fixed study

- Probe every five-minute boundary strictly inside each UTC day. Require a fresh, usable provider snapshot received strictly before the decision. The reference snapshot must have been published no more than 1,500 ms earlier, with publication at or before receipt. Preserve each of the 861 scheduled decisions, including unavailable ones.
- Model Standard IOC with zero fee in the research scenario, two sides, quantities of 0.005, 0.015 and 0.100 BTC, and delays of 300, 700 and 1,500 ms. Use the first fresh published book after the decision received at or after the delay and before the exclusive 2,500 ms deadline. Apply the existing IOC 50 bps price-distance guard and walk the five visible levels. The probes are isolated and all use the same timing eligibility rules. [Pinned fee profile](../research/lighter-btc-standard-fee.json)
- Measure signed cost from the pre-decision mid and the independently pinned Lighter five-minute candle open. Report full, partial, unavailable and zero-depth counts, full-fill p95 cost, and counts beyond the 2, 5 and 10 bps Stage A friction levels. Include pooled observations, each date, four-hour UTC blocks and exact UTC hour boundaries. These cohorts expose tail behavior and differences between the historical bar proxy and the observable book.

The provider reconstructs the displayed top five prices and normalizes its clock. This experiment measures isolated displayed opportunities with synthetic order timing. It grants no evidence of a real fill, account latency, exchange continuity, account settlement or candidate profitability. Keep the current production gates and Stage A cost policy pending independent representative evidence.

## Verified results

The three files contained **3,385,387 snapshots**, with 861 scheduled five-minute decisions and 69 exact hourly decisions. The Python replay sealed every chosen source row and its two clocks. The terminal's IOC matcher independently read 3,423 selected snapshots and matched all **15,408** modeled fill records and their exact quote amounts and costs. The Python replay reproduced the retained report byte for byte.

| Delay and decision cohort | Size | Side | Full fills | Partial | Unavailable | Full-fill p95 vs mid | Full-fill p95 vs candle open |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 300 ms, all 861 | 0.015 BTC | Buy | 806 | 50 | 5 | 0.995 bps | 1.212 bps |
| 300 ms, all 861 | 0.015 BTC | Sell | 807 | 49 | 5 | 0.849 bps | 1.015 bps |
| 300 ms, all 861 | 0.100 BTC | Buy | 752 | 104 | 5 | 1.038 bps | 1.223 bps |
| 300 ms, all 861 | 0.100 BTC | Sell | 765 | 91 | 5 | 0.896 bps | 1.090 bps |
| 300 ms, 69 UTC hours | 0.015 BTC | Buy | 66 | 3 | 0 | 1.276 bps | 1.283 bps |
| 300 ms, 69 UTC hours | 0.015 BTC | Sell | 61 | 8 | 0 | 1.240 bps | 1.260 bps |
| 1,500 ms, 69 UTC hours | 0.015 BTC | Buy | 64 | 5 | 0 | 3.756 bps | 3.741 bps |
| 1,500 ms, 69 UTC hours | 0.015 BTC | Sell | 64 | 5 | 0 | 3.003 bps | 3.149 bps |

The 300 ms, 0.015 BTC case had 109 partial or unavailable orders across 1,722 scheduled probes. At the same size and delay, the 16:00–20:00 UTC sell cohort had 123 full fills from 144 probes. Among 1,617 full 0.015 BTC fills at 1,500 ms, 12 exceeded 5 bps against the candle open. Execution feasibility therefore needs both cost and completion evidence. A uniform lower friction assumption would leave the observed delay tail and incomplete orders unmodelled. The experiment uses three monthly sample days. Keep the data collection and Stage A policy at their current gates.

## Reproduction

The input inventory SHA-256 is `75399f45581a53b4f2741ca94d342022abeff74abe12b40acf23c71329aeb3fa`. The independently verified candle digest is `7790f0133a9a481604083956d88c540c7f7180bdbc8cf22912857990ed122286`. The final report SHA-256 is `19c4c269f97bba3ff2cdb76d7a3d6184c2875fe71307249fa95ab3cac768ed8e`. Preserve the original three gzip files, inventory and final `report-pinned.json` in `data/tardis-btc-depth-envelope-20261205`.

```powershell
$dir = 'data/tardis-btc-depth-envelope-20261205'
$candles = 'data/btc-roadmap/btc-5m-20260601-20260830-development/klines.json'
$sourcesPin = '75399f45581a53b4f2741ca94d342022abeff74abe12b40acf23c71329aeb3fa'
$candlePin = '7790f0133a9a481604083956d88c540c7f7180bdbc8cf22912857990ed122286'
$reportPin = '19c4c269f97bba3ff2cdb76d7a3d6184c2875fe71307249fa95ab3cac768ed8e'
python -B research/btc_execution_cost_envelope.py verify "$dir/sources.json" $sourcesPin $candles $candlePin "$dir/report-pinned.json"
bun scripts/verify-btc-execution-envelope.ts "$dir/report-pinned.json" $reportPin "$dir/sources.json" $candles
```

Use `run` and a new report path to regenerate the result. `bun scripts/fetch-tardis-btc-snapshots.ts <new-dir> 2026-06-01 2026-07-01 2026-08-01` retrieves the public archive again. Recollected bytes receive a new inventory pin if the provider revises a file.
