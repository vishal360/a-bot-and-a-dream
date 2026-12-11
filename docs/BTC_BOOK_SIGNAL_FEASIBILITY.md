# Lighter BTC book signal feasibility

The December 5 audit addresses whether displayed liquidity can supply a causal
input for a new development hypothesis on Lighter BTC market 1. It preserves
all scheduled decisions and does not open an untouched window. The source
days were fixed by public first-of-month availability. [Source and execution inputs](BTC_EXECUTION_COST_ENVELOPE.md)

## Frozen diagnostic

Use June 1, July 1 and August 1, 2026 UTC. Probe every interior five-minute
boundary. Compare the latest available top-five book strictly before the
decision with the latest book strictly before its 30-second anchor. At each
cutoff, require publication at or before receipt and age at most 1,500 ms.
A conflicting last receipt or an invalid, crossed, or incomplete ladder
blocks the endpoint. Check the maximum gap between clock-admissible receipt
instants within the 30-second interval, including its edges. Block the
feature when that gap exceeds 1,500 ms. This is a research rule for the
provider clock.

Use `(bid quantity − ask quantity) / (bid quantity + ask quantity)` over the
five displayed levels on each side. Quantize both endpoint values to one
part per million with ties to even, then take their difference. Preserve
reason codes, endpoint row ordinals and clocks, and the scheduled denominator.
Group missing decisions by date, four-hour UTC band and absolute move in the
immediately preceding five-minute candle. The archived candle close supplies
an offline grouping key. Its live arrival time is unknown.

Join the coverage report with the independently verified existing execution
envelope at identical UTC decisions. Freeze the 0.015 BTC probe quantity,
300, 700 and 1,500 ms delays, and 2, 5 and 10 bps adverse-cost bands against
the pinned candle open. Each side's hypothetical IOC must fill completely
for the paired probe to count. These are two isolated same-instant probes
and do not estimate round-trip completion.

## Count-only opportunity proposal

Freeze one baseline and one book-filtered variant before examining their
event counts. This proposal is a coverage and opportunity inventory.

- At time `t`, use the latest 14 five-minute candle closes with the last
  close strictly before `t − five minutes`. The one-bar lag is fixed.
  A live deployment would also require proof of actual receipt before `t`.
- The price control counts a positive latest close-to-close change as an
  opportunity when it is at least twice the median absolute value of the
  preceding 12 close-to-close changes. Compare the control and variant on
  the same rows with valid book coverage. Also count price opportunities on
  rows with missing book input to expose coverage-driven exclusions.
- The filtered variant additionally requires a positive endpoint imbalance
  and an increase of at least 100,000 parts per million from the earlier
  endpoint. These are fixed design assumptions. There is no parameter search.
- Count how many eligible variant signals coincide with both 0.015 BTC IOC
  probes finishing at or below 5 bps at 700 ms. The counts measure individual
  scheduled dates and do not estimate turnover, returns, or the number of
  independent opportunities.

The initial disposition can reject a mechanism with no usable observations.
Three disjoint days cannot demonstrate a credible weakest month, clustered
sample power or settlement-backed profitability. An admitted development
comparison needs additional causal book coverage and an exact longer-window
execution, exposure and cost protocol.

## Measured results

The replay read 3,385,387 snapshots across 861 scheduled decisions. The book
feature was usable on 814 decisions (94.54%). Forty-six of the 47 unavailable
decisions breached the receipt-gap threshold. Other reasons sometimes occurred
on the same decision. The weakest four-hour cohort was 20:00–24:00 UTC, with
128 of 144 usable decisions. The below-5-bps prior-move cohort had 419 of 451
usable decisions, compared with 364 of 378 at 5–25 bps and 31 of 32 above or at
25 bps. The small high-move cohort and the day selection limit comparisons.

| UTC date | Scheduled | Book coverage | Price control on common inputs | Book-filtered opportunities | Book-filtered with IOC proxy at 700 ms and 5 bps |
| --- | ---: | ---: | ---: | ---: | ---: |
| June 1 | 287 | 268 | 23 | 8 | 6 |
| July 1 | 287 | 282 | 32 | 5 | 4 |
| August 1 | 287 | 264 | 32 | 9 | 7 |
| Total | 861 | 814 | 87 | 22 | 17 |

There were 93 price-control opportunities in all, of which six lacked a usable
book. Fourteen decisions lacked the full prior price history at the first
source boundary, leaving 800 decisions with both inputs. At 700 ms, 742 of
all scheduled decisions had two full isolated IOC probes. Of those, 707 had
the book feature available, and 706 also met the 5 bps bound on each side.
The 5 bps joint count was 727 at 300 ms and 715 at 1,500 ms. Each delay
selects a different subsequent book and the counts need not be monotone.

The largest normalized gap affected August 1 at 20:10 UTC. A separate raw,
retained provider slice contained 1,798 market-1 messages. The last raw and
normalized receipt and publication pointers matched exactly at the microsecond
resolution used in the audit. The next raw book message arrived 75.070153
seconds later and was a subscription snapshot. Four blank markers occurred
between them. The entire 30-second interval had no fresh projected receipt.
This corroborates the provider's interruption at the worst audited decision.
Normalized snapshots only emit on top-five changes and omit disconnect
markers. The other long intervals therefore remain unclassified. [Normalized schema](https://docs.tardis.dev/downloadable-csv-files/data-types#book_snapshot_5) · [Raw feed reference](https://docs.tardis.dev/api/http-api-reference)

The sample justifies preparing representative development coverage for the same
frozen rule. It supplies neither proof of edge nor a rate of completed trades.
Before spending on history, freeze a dated development-only inventory, a
completeness threshold, a size budget, and a causal way to distinguish unchanged
book state from disconnection. The compressed samples averaged about 29 MB per
day, implying about 2.61 GB for 90 days at the observed average, before raw-feed
corroboration and derived outputs. Tardis's key-free daily CSV coverage applies
to first-of-month samples. The retained Tardis catalog identifies market 1 as a
perpetual and lists `book_snapshot_5` and `incremental_book_L2` from April 17,
2026. The pinned catalog is `lighter-archive-metadata.json`, SHA-256
`ff6aeba9b7f9549d5eb8979b8c0f3be8de8b615781245e6b74a17d35b8717619`. A
multi-day study needs qualified archive access or a forward collection path.
Confirmation remains closed.
[Dataset API](https://docs.tardis.dev/downloadable-csv-files/api) · [Lighter source details](https://docs.tardis.dev/historical-data-details/lighter)

## Verify locally

Keep the gzip sources and all output JSONs under
`data/tardis-btc-depth-envelope-20261205`. The two-argument raw collector form
still retrieves the 00:00–00:10 UTC baseline.

```powershell
$d = 'data/tardis-btc-depth-envelope-20261205'
$c = 'data/btc-roadmap/btc-5m-20260601-20260830-development/klines.json'
$sources = '75399f45581a53b4f2741ca94d342022abeff74abe12b40acf23c71329aeb3fa'
$candle = '7790f0133a9a481604083956d88c540c7f7180bdbc8cf22912857990ed122286'
$book = '536085fc159e131b2fcc9744acd9b542a5cebdf59a5a16fa116b167ae2e1db8a'
$ioc = '19c4c269f97bba3ff2cdb76d7a3d6184c2875fe71307249fa95ab3cac768ed8e'
$rawReceipt = 'e2816ca9dc4e65f56edfef8ce16410765ca53f8730873eebe1cab1a91e5074fd'
python -B research/btc_book_signal_coverage.py verify "$d/sources.json" $sources $c $candle "$d/book-signal-coverage.json"
python -B research/btc_book_execution_coverage.py verify "$d/book-signal-coverage.json" $book "$d/report-pinned.json" $ioc "$d/book-execution-coverage.json"
python -B research/btc_book_opportunity.py verify "$d/book-signal-coverage.json" $book "$d/report-pinned.json" $ioc $c "$d/book-opportunities.json"
python -B research/verify_btc_book_gap.py "$d/book-signal-coverage.json" $book "$d/raw-gap-20260801-2009/receipt.json" $rawReceipt 2026-08-01T20:10:00Z
```

The paired coverage SHA-256 is `08d9de2977cf1bfab6737e9409c27193b33c95f647a964c851dec1562f343252`.
The count-only opportunity report SHA-256 is `deffa0259e3079533669e7b0145c5a583f62f5272d3221e020a4105d6d212a37`.
The raw body SHA-256 is `863e9f84cbfac83af18ace8d76e427fee84225a48f8b27ddf34d830e949be148`.
To recollect the gap slice, use
`bun scripts/fetch-tardis-btc-depth.ts 2026-08-01 <new-directory> 1209 3`.
Recollection generates a fresh receipt, so retain and verify its own digest.

## Free alternate source check

CryptoHFTData documents free hourly Lighter L2 downloads and internal research
use. Keep provider source bytes in local evidence storage. Its historical
documentation distinguishes old files with synthetic publication times from
newer files with venue publication, matching-engine time and native nonces.
[Archive documentation](https://www.cryptohftdata.com/datasets/lighter-orderbook-data) · [Corrections and clock changes](https://www.cryptohftdata.com/docs/data-gaps-and-corrections) · [Access and licensing](https://www.cryptohftdata.com/pricing)

- **September 2, 12:00 UTC.** Every observed publication time equals the
  receipt time truncated to milliseconds across 49,259 messages. None of the
  49,258 updates has a begin nonce. Refuse this hour for the two-clock,
  nonce-qualified research path.
- **November 1, 12:00 UTC.** The 40,029 messages include three snapshots,
  distinct clock fields, and zero broken branches among updates with a begin
  nonce. The largest internal receipt gap is 1,082.194481715 seconds. The
  clock and sequence fields are usable for further diagnostics. The hour is
  incomplete for continuous coverage.
- **November 1, 12:19–12:23 UTC overlap.** The two providers share 179 ending
  nonces and 13 exact begin/end nonce pairs. Only one exact update identity
  also shared the same venue publication timestamp. That update's price levels
  and quantities matched. The granularity and timestamp differences require a
  snapshot-rooted book-state comparison at shared native sequence points before
  the free archive can substitute for Tardis.

The alternate source is a candidate cross-check for recent development data.
Keep the older window and normalized inputs under their existing clock
requirements. The same-state check and 72-hour audit below extend the recent
coverage evidence. The conditions for scored trial admission still apply.

```powershell
$alt = "$d/alternate-source-samples"
python -m pip --isolated install --no-deps --only-binary=:all: --index-url https://pypi.org/simple --target data/btc-book-audit-duckdb duckdb==2.0.1
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
$older = '2281e3cd5632d905f79f2b8cc80a2d7abcff705c842fc27d88f8766407d5fb33'
$recent = '03e75c8b9a2a4b39b3baec2a036d6d59196b4c1c08ea2d55bd7c3afc9d67a969'
$receipt = 'b748441de79915eecc3e6dde63d98d7a9e65e1f85bc55270ec0ad23e3babea92'
python -B research/verify_lighter_alternate_archive.py "$alt/documented.parquet" $older "$alt/recent.parquet" $recent "$alt/tardis-20261101-1219/receipt.json" $receipt
```

The saved Windows `audit.json` SHA-256 is
`a29370da111e96c876e565841ea6e87e24998a06a05dfb723740d771c1d18dd6`.
The raw overlap feed SHA-256 is
`2f7e5c28a208e9f821cfdb348e5942214d776548f33f5fd4009051aac7f71051`.

## Snapshot-rooted parity

The December 5 follow-up chose the first ten UTC minutes of November 1 and
December 1. Both providers had a valid snapshot root and complete sampled
receipt coverage under a 1,500 ms limit. Replay each provider in its own
arrival order. Require a new snapshot after any invalid sequence, receipt gap
or disconnect. Compare exact prices and sizes at every common rooted ending
nonce regardless of update batching. Preserve each provider's own clocks.

| UTC date | Tardis messages | Alternate messages | Exact top-five matches / shared rooted states | Same publication time | Largest publication difference |
| --- | ---: | ---: | ---: | ---: | ---: |
| November 1 | 8,701 | 8,691 | 60 / 60 | 1 | 154 ms |
| December 1 | 11,618 | 11,635 | 3,013 / 3,013 | 326 | 153 ms |

Receive time differed by up to 277.014 ms at the shared states. The earlier
November 1 afternoon interruption remains part of the archive record. These
two midnight samples support using the recent archive for further development
audits and using same-nonce checks to investigate discrepancies. Keep latency,
availability and freshness bound to the actual provider and time window.

Replay from the independently pinned source receipts using the isolated DuckDB
environment above.

```powershell
$novRaw = 'c95aaa44087a1cddbf53ac8e617f96b24da2c6676dc8606c72925a12232bd8d1'
$novAlt = 'ba368baea2fe21b3e3d0f23c20fefc8323d6fe993578f27e3efa8cc37351092b'
$decRaw = '607f8e201d09f90fe3acfbf41106a0e139bbd8802661516a8054d776fb763f0e'
$decAlt = '7661c1ba95a73627dba94f2f9540296d5a03e7bb4091e36fb8db0c49bfbde621'
python -B research/verify_lighter_book_state_parity.py "$alt/tardis-20261101-0000/receipt.json" $novRaw "$alt/2026-11-01-00-receipt.json" $novAlt "$alt/state-parity-2026-11-01-v1.json" --verify
python -B research/verify_lighter_book_state_parity.py 'data/tardis-btc-pilot-20261205/2026-12-01/receipt.json' $decRaw "$alt/2026-12-01-00-receipt.json" $decAlt "$alt/state-parity-2026-12-01-v1.json" --verify
```

The two report SHA-256 pins are
`25923737e4b2934009e9eff46adac4b0031aee5a4d725ec2cce096113406e305` and
`885f45651b9fe6ce6e49738085c06f2cd0e1b37933d9802c994a3b7afd5ac9e5`.
The independent rational-price IOC oracle reproduced all 3,073 Tardis-side
state digests. Use `research/verify_lighter_parity_reference.py` with a pinned
parity report, its SHA-256 and the corresponding Tardis `order-book.jsonl`.

## Three consecutive development days

The frozen calendar test covers `[2026-11-29 00:00, 2026-12-02 00:00)` UTC, a
Sunday through Tuesday after the previous 90-day funded development campaign.
It exercises every one of 72 archive requests and measures usable clock and
native-nonce coverage at 864 five-minute decisions. The collector keeps the
fixed request inventory, verifies stored hour hashes when resumed and records
unavailable files. It uses anonymous public access and waits at least 1.25
seconds between archive requests. Provider archive terms apply. [Free archive access](https://www.cryptohftdata.com/pricing)

The 72 files totaled 558,619,017 bytes. There were 825 covered decisions of
864, and 63 hours in which all twelve decisions passed. Clock and sequence
coverage by day was 279, 277, and 269 decisions out of 288, respectively.
Thirty-five missed decisions had unrooted anchors and final quotes. The audit
keeps independent hourly roots. Bridging across files would require proving an
unchanged clock and exact continuity through the boundary.

```powershell
$range = 'data/lighter-free-depth-20261129-20261201'
$plan = '82b2889db94d525520ccf9ece9cb8e181117ba5db707ba87f58f4e6e932075d3'
$inventory = 'db5cb0f551b330bfb3e6bc29d30f277660be0193057a26632b25a7c8f91191ee'
python -B research/collect_lighter_free_depth.py $range 2026-11-29 3
python -B research/verify_lighter_depth_range.py $range $plan $inventory "$range/clock-and-nonce-audit-v2.json" --verify
```

The clock-audit SHA-256 is
`6bffe050b33cf4384efb5b7e31766bd96b20bacfcf1d7a31b3816e7ce0d2221d`.
Keep the plan, inventory, raw files and receipts together. The three days have
hourly archive gaps and are development inputs. The comparison uses the
unchanged price and imbalance filters from the count-only proposal above.

The full-book replay uses the audit's exact source receipt, publication and
native nonce at each endpoint. It rebuilds the five levels from the hourly
Parquet snapshot and deltas. It excludes unusable books even when timestamps
pass. The per-hour checkpoints bind the archive, clock report, candle report,
software versions and evaluator source hashes. Repeating the command checks
each raw file and checkpoint and reproduces the published bytes. Windows uses
exclusive atomic rename for the report. The checkpoints remain available if
final publication is interrupted.

```powershell
$clock = '6bffe050b33cf4384efb5b7e31766bd96b20bacfcf1d7a31b3816e7ce0d2221d'
$recentCandles = 'data/btc-roadmap/btc-5m-20261128-20261204-development/klines.json'
$recentCandlePin = '0e5bc7269e1755e9d9d0adb4a469323694b93b47e3c316c7e7c56a291657b6f9'
python -B research/replay_lighter_depth_opportunities.py $range "$range/clock-and-nonce-audit-v2.json" $clock $recentCandles $recentCandlePin "$range/full-book-opportunities.json" --jobs 4
```

The full replay confirmed all 825 usable clock and nonce decisions at the book
level. The lagged price control found 92 opportunities, including 86 with
common book inputs. The frozen book filter kept 36 of the 86, with 13, 14 and 9
on the consecutive UTC days. Six price-control opportunities lacked usable
book data. These are entry-signal counts. An economic experiment also needs a
fixed exit, non-overlapping exposure, entry and exit IOC probes, and a credible
sample across changing market conditions.

Keep `full-book-opportunities.json`, SHA-256
`b72775e4654d2cb5ea5a55f8a93a6257f000173428238bde69b23fb6ac2ad927`. A
four-worker replay and publication took 93.7 seconds on the current Windows
checkout. At the measured compressed average, 90 days would occupy about
16.76 GB for these Parquet files. Clock-native coverage would still need to be
verified across any larger calendar range before actual scoring.
