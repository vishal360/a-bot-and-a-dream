# BTC research calendar preflight

Stage A needs at least 90 whole UTC days per phase. Its shared registry blocks
reuse of an admitted calendar interval across BTC venues, including parked
and interrupted attempts. The calendar command reads Stage A admissions, active
confirmation reservations and Stage B holdout registrations in one read-only
SQLite snapshot. It opens no strategy returns or holdout tapes. Any protected
portion of a UTC day blocks that whole day in the report. [Stage A rules](BTC_STAGE_A.md)

## December 5 result

The registry records an admitted development window of August 30
through November 27, 2026 inclusive. There were zero active confirmation
reservations and zero prospective holdouts in the calendar snapshot.

| Route | Calendar finding |
| --- | --- |
| Full Tardis L2 catalogue | June 1 through August 29 fits the 90-day rule using unused dates. The repository already has aligned development candles and public funding coverage for that range. Full L2 access and exact clock and sequence checks remain prerequisites. |
| Tardis key-free samples | The dated samples are isolated first days of the month. |
| 0xArchive free | The published rolling limit is 30 days. The current unused segment after the prior Stage A campaign is seven complete UTC days. |
| Free newer-clock Parquet archive | If coverage continues from November 28, the first 90-day unused period ends exclusively at February 26, 2027 UTC, or 05:30 IST that day. On December 5, 83 calendar days remained in that scenario. |

Catalogue dates describe possible acquisition. A named date can still lack an
eligible snapshot, continuous sequence, representative executions or
settlement evidence. Costs and access decisions remain separate from the
calendar result. The three-day and seven-day free acquisitions support
execution diagnostics while the eligible economic sample is being assembled.
[Tardis sample rules](https://docs.tardis.dev/downloadable-csv-files) · [0xArchive free coverage](https://0xarchive.io/rest-api) · [CryptoHFTData clock corrections](https://www.cryptohftdata.com/docs/data-gaps-and-corrections)

## December 6 registry readback

At 04:34:04.195 UTC the operational registry still showed one protected Stage A development interval and zero prospective holdout reservations. The pinned local November 28 to December 4 archive inventory supplies seven unused calendar days. The retained Tardis L2 catalogue still has a 90-day date fit from June 1 through August 29. The custody and coverage checks for that interval remain open. The readback is retained at `data/btc-trade-flow-full-denominator-20261206/calendar-readback.json`, SHA-256 `edf28f88d876c4bdbe4a7a91d8892c6513f7931856a4b5afd61f158bd10ec315`. The key-free raw feeds provide isolated monthly sample days. The rolling public alternative still needs additional dated evidence and clock verification to supply the full window. [Tardis raw access](https://docs.tardis.dev/api/http-api-reference) · [CryptoHFTData clock corrections](https://www.cryptohftdata.com/docs/data-gaps-and-corrections)

The December 6 readback uses the same catalogue as the command below. Pass `2026-12-06T04:34:04.195Z`, the inventory `data/lighter-free-depth-week-20261128-20261204/sources.json` with SHA-256 `4eb1ac52daabb02694efabdde95891d7d8392d952c2b266aa142528d6b11da53`, and `2026-11-28` for the public clock coverage start. That route estimated 82 calendar days until the first possible 90-day window closes, conditional on archive continuity.

### December 5 source-day extension

Retained all 24 hourly BTC order-book files for December 5 UTC, totaling 352,314,441 bytes. The exact clock and native sequence audit found 287 of 288 covered five-minute cutoffs and 23 fully covered hours. The 09:50 UTC cutoff failed for stale data and a receipt gap. This audit checks time and nonce continuity through each decision's lookback. Full depth replay and scored execution qualification remain separate.

The source directory is `data/lighter-free-depth-20261205`. The inventory SHA-256 is `a32fc6269360ecaa497430c0f0a23df2e801b3f1ac0de6c3e977a5c59f480b05`. The clock and nonce report SHA-256 is `984a01c625e22a5a3bb71a0e980cf284ec91e8e956f933aa91dbee190a70671d`. At `2026-12-06T05:00:14.492Z`, the read-only calendar combined the prior week with this inventory and found eight contiguous, unused local archive dates through December 5. The registry still showed the same protected Stage A period. The report SHA-256 is `259b7281c736492b4a1bcee3630479bec868742a639e1d642d660cd6091d4e70`. [Lighter archive coverage](https://www.cryptohftdata.com/exchanges/lighter)

```powershell
$day = 'data/lighter-free-depth-20261205'
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
$plan = '151f5bd41c683bc2b58addc1183d58fb2f507194e6b183b3e9823780b5a1d3e7'
$dayPin = 'a32fc6269360ecaa497430c0f0a23df2e801b3f1ac0de6c3e977a5c59f480b05'
python -B research/verify_lighter_depth_range.py $day $plan $dayPin "$day/clock-and-nonce-audit-v2.json" --verify
```

### December 5, 09 UTC: full-book replay on retained development bytes

**11 of 12 scheduled cutoffs had verified book depth.** This probe fixes one source hour, 09:00–10:00 UTC, because it contains the known gap. The schedule uses right-edge cutoffs: the first is 09:05 and the last is 10:00. Every five-minute cutoff stays in the denominator.

For each cutoff `t`, the clock audit selects the last receipt strictly before `t − 30 s` and the last strictly before `t`. Both endpoints must have fresh publication times and a continuous snapshot-rooted window under the existing 1.5 s limit. For eligible pairs, the Python replay applies snapshots and native updates in file order, matches the receipt, publication time and nonce at both endpoints, and requires the same replay root and at least five levels per side. The fingerprints below hash **all** surviving levels on both sides, sorted by price.

| Cutoff UTC | Depth outcome | Anchor SHA-256 prefix | Decision SHA-256 prefix |
| --- | --- | --- | --- |
| 09:05 | Covered | `126afd9f6396` | `0943b6686624` |
| 09:10 | Covered | `f515d889bac9` | `1369332138fb` |
| 09:15 | Covered | `d57b2fedcada` | `49943d948a0a` |
| 09:20 | Covered | `0516a00dc7f3` | `4be9160c0229` |
| 09:25 | Covered | `3ab81838d9c2` | `f6de62a13695` |
| 09:30 | Covered | `c3853b3336f5` | `64a715a84a43` |
| 09:35 | Covered | `a53c1b14e76f` | `e361cf388224` |
| 09:40 | Covered | `1040ad28819d` | `a2ebd79620d2` |
| 09:45 | Covered | `7cb1983851e1` | `8ca84affef6e` |
| 09:50 | Refused: `decision:stale`, `receipt-gap` | — | — |
| 09:55 | Covered | `75a254f8007e` | `bda50c0d5958` |
| 10:00 | Covered | `9694caa1bd7b` | `d687261af617` |

SHA-256 of the ordered cutoff times, reason lists and unabridged hash pairs (canonical JSON): `30d5cad2d641c3ba747f38682a35389bc1a1ef581b2d18e9c2ac4260a4efc5d7`.

The hour contained 70,887 messages: 3 accepted snapshots and 70,884 rooted updates. At 09:50 the last publication was 15.487 s old and the longest receipt-free interval inside its lookback was 15.361791671 s. No depth pair was credited there. The two later cutoffs used the third snapshot root. This adds full-depth evidence for **12 of 288 cutoffs (one of 24 hours)** to the day's clock-only audit. The full-day replay below extends this check to the other 276 cutoffs. A gap-selected hour does not establish a representative daily coverage rate, executable fills or strategy performance.

**Windows readback.** The single-hour probe used `2026-12-05T09/book.parquet` (13,159,263 bytes; SHA-256 `cf1a3e90f47cf8da7d9f0048192b5e74a2bc62cabe8495ba381808bf044de2b5`) from the inventory above. In a separate Windows Python 3.11.9 process with DuckDB 2.0.1, a second check grouped raw Parquet rows in file order, applied changes to ordinary price/quantity dictionaries, selected endpoints directly by receipt time, and sorted the surviving levels for hashing. It reproduced the message counts, all 12 outcomes and the aggregate digest using the same digest encoding. Both checks use the same public development source.

### December 5 full development day: full-book replay

**The replay verified full book depth at 287 of 288 scheduled cutoffs.** All 24 source hours were replayed. Each contributes 12 right-edge cutoffs, from December 5 at 00:05 through December 6 at 00:00 UTC. All 12 passed in 23 hours; hour 09 passed 11 of 12. Its 09:50 refusal retained both reasons (`decision:stale`, `receipt-gap`) and no endpoint hashes. No other cutoff was refused.

The 24 pinned Parquet files yielded 1,705,244 messages: 34 accepted snapshots and 1,705,210 rooted updates. The 287 passing pairs supplied 574 full-book endpoint hashes. The ordered 288-row evidence SHA-256 is `2fafe5d98bb8219ae5336562c152d76282bfd263b6c085d949d2d27404323daf`; the hour 09 subset reproduced the earlier pin. This measures book availability at the scheduled development cutoffs. It does not establish fills or strategy performance.

**Independent Windows readback.** A separate Python 3.11.9 process using DuckDB 2.0.1 checked each Parquet SHA-256 before and after reading, rebuilt bids and asks from file-order events using decimal price/quantity dictionaries, and selected endpoints directly by receipt time. It independently checked nonce continuity, publication age and receipt gaps without reading the clock audit or calling the primary replay. Its 288 ordered rows matched the primary evidence byte for byte (44,539 bytes), including all 574 endpoint hashes and the 09:50 refusal.

Run from the repository root in PowerShell. This stdout-only version uses the same pinned inputs and replay functions, in UTC hour order. Each hourly digest and the day digest use the single-hour encoding above: SHA-256 of compact UTF-8 JSON plus a final LF. Each row contains the cutoff in epoch milliseconds, the ordered reasons, and either the full anchor and decision hashes or an empty list.

```powershell
$env:PYTHONPATH = (Resolve-Path research).Path + ';' + (Resolve-Path data/btc-book-audit-duckdb).Path
@'
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import duckdb

from collect_lighter_free_depth import canonical, retained
from replay_lighter_depth_opportunities import endpoints
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MILLISECOND_NS, parquet_events, replay
from verify_lighter_depth_range import HOUR, STEP, database_rows, interval_decisions

day = Path("data/lighter-free-depth-20261205")
midnight = int(datetime(2026, 12, 5, tzinfo=timezone.utc).timestamp()) * 10**9
audit, _ = pinned_json(day / "clock-and-nonce-audit-v2.json",
    "984a01c625e22a5a3bb71a0e980cf284ec91e8e956f933aa91dbee190a70671d", 4 << 20)
inventory, _ = pinned_json(day / "sources.json", audit["inventorySha256"], 1 << 20)
plan, _ = pinned_json(day / "plan.json", audit["planSha256"], 8192)
require(plan["scope"] == "development-only-calendar-coverage", "Unexpected scope")
require(plan["from"] == "2026-12-05" and plan["days"] == 1 and
        plan["market"] == inventory["market"] == audit["market"] == 1 and
        len(inventory["hours"]) == len(audit["hours"]) == 24, "Unexpected day")
all_rows = []
for h in range(24):
    hour = day / f"2026-12-05T{h:02d}"
    start = midnight + h * HOUR
    source = inventory["hours"][h]
    def check_hour():
        require(retained(hour, "2026-12-05", h) == source, "Hour differs from inventory")
    check_hour()
    file = hour / source["file"]
    config = {"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
              "threads": "1", "memory_limit": "256MB"}
    with duckdb.connect(":memory:", config=config) as db:
        clock = interval_decisions(database_rows(db, file), start)
        rows = clock["decisions"]
        require(rows == audit["hours"][h]["decisions"], "Clock readback differs")
        require([r["timeMs"] * MILLISECOND_NS for r in rows] ==
                list(range(start + STEP, start + HOUR + 1, STEP)), "Incomplete schedule")
        pairs = [endpoints(r) for r in rows]
        wanted = {k for pair in pairs if pair for k in pair}
        witnesses = {}
        states, stats = replay(parquet_events(db, file, start + HOUR), wanted, start,
                               start + HOUR, by_receipt=True, provenance=witnesses,
                               full_book_keys=wanted)
    check_hour()
    print(f"source hour {h:02d}", stats)
    evidence = []
    for row, pair in zip(rows, pairs, strict=True):
        reasons = list(row["reasons"])
        if pair and any(k not in states for k in pair):
            reasons.append("missing-replayed-endpoint")
        elif pair and witnesses[pair[0]]["root"] != witnesses[pair[1]]["root"]:
            reasons.append("different-replayed-roots")
        books = [witnesses[k]["fullBookSha256"] for k in pair] if not reasons else []
        evidence.append([row["timeMs"], reasons, books])
    pin = sha256(canonical(evidence)).hexdigest()
    print(f"{h:02d}: {sum(not r[1] for r in evidence)}/12; {pin}")
    if h == 9:
        require(pin == "30d5cad2d641c3ba747f38682a35389bc1a1ef581b2d18e9c2ac4260a4efc5d7",
                "Known hour differs")
    all_rows.extend(evidence)
print("refused:", [r for r in all_rows if r[1]])
day_pin = sha256(canonical(all_rows)).hexdigest()
require(day_pin == "2fafe5d98bb8219ae5336562c152d76282bfd263b6c085d949d2d27404323daf",
        "Full-day evidence differs")
print("full-day cutoff evidence SHA-256:", day_pin)
'@ | python -B -
```

### June–August public archive spot check

Before requesting a full backfill, inspect the 12:00 UTC hours fixed on June 1, July 16 and August 29. The provider served the first two as an outer Zstandard frame and the last as ordinary Parquet. Both compressed objects were retained with their original SHA-256 digests and decoded under the 64 MiB Parquet limit. All three decoded files were checked against their exact receipts.

| UTC day | Clocked events | Publication times equal to rounded receipt times | Verified cutoffs |
| --- | ---: | ---: | ---: |
| June 1 | 66,838 | 66,838 | 0 / 12 |
| July 16 | 64,823 | 64,823 | 0 / 12 |
| August 29 | 51,642 | 51,642 | 0 / 12 |

The 183,301 update events in these hours all lacked native begin nonces. An independent SQL grouping reproduced the clock and sequence field counts from the pinned Parquet bytes. The three samples disqualify this public source as the sole input for the proposed June 1–August 29 contiguous period under the current clock policy. The calendar fit for a separate raw L2 archive still needs verified access and replay coverage. The positive December 5 result demonstrates a newer source format on that date. The provider documents historical replacements under the same keys, so recheck corrected files independently before admitting them. [Lighter dataset](https://www.cryptohftdata.com/datasets/lighter-orderbook-data) · [Published clock and correction notes](https://www.cryptohftdata.com/docs/data-gaps-and-corrections)

Keep the sample and report under `data/lighter-free-depth-historical-clock-probe-20261206`. The frozen plan SHA-256 is `56cb4eae22f58721510bf0b532ffb32ed3c5b0e53716212a6e17bd0678d607e7`. The report SHA-256 is `a532d5b2a18f30cc4259b6e1b8d6e93b5f13cf8e01972fd5e752588e857551df`. The plan sampled one hour on each of three dates, so the result does not estimate a daily failure rate or date the provider's format change.

### December 9 archive extension

All 72 hourly BTC Parquet files for December 6-8 UTC were retained under `data/lighter-free-depth-20261206-20261208/`. An independent Windows replay regenerated the clock and nonce report byte for byte. Each hour has twelve scheduled five-minute cutoffs. A passing cutoff has rooted endpoints and no disqualifying gap across its thirty-second lookback; it does not establish continuous depth between cutoffs or fills at size.

| UTC date | Passing cutoffs / scheduled | Hours with all twelve passing |
| --- | ---: | ---: |
| December 6 | 280 / 288 | 16 / 24 |
| December 7 | 285 / 288 | 23 / 24 |
| December 8 | 278 / 288 | 19 / 24 |
| Total | 843 / 864 | 58 / 72 |

The failures include stale endpoints, missing snapshot lineage, and receipt gaps. All 21 failed cutoffs remain in the report. A separate Windows reconstruction from decimal price levels verified full book states at 843 cutoffs (280, 285 and 278 by UTC source day). The retained independent evidence is `independent-full-book-cutoffs-v1.json` in the same archive directory: 864 ordered rows, 1,686 endpoint hashes, SHA-256 `cd36d1e062c0f03fc2a493078884b8ceaf37a8c8730657a6a1074a183564dd04`. Each passing row contains the full-book hashes at the anchor and decision; refused rows have no hashes. The primary replay wrote `full-book-cutoffs-v1.json`; direct comparison matched the independent file byte for byte (131,827 bytes), including every refusal reason. The registry-aware calendar now finds **11 consecutive unused dates** (November 28 through December 8 inclusive), with no 90-day local fit. Public funding covers the interval; account payments and representative execution remain unverified.

| File | SHA-256 |
| --- | --- |
| `plan.json` | `f12513f8c1f0f1d886a6a6bbc0dc169a38cd9b6c5768fb987d1c830ebef1a967` |
| `sources.json` | `93fb08f7ea942daa0d92ce092d03b068003418f69a79336a21b7ab20f881fdf7` |
| `clock-and-nonce-audit-v2.json` | `9155d10bcf29c94a338c91bceea9eb9e6e1f4ae06644414f94895f8bfac67c0f` |
| `calendar-readback.json` | `7e4c2afffef34c48d53ff6da07df923b8497ec4d6b29b6e083d67650af59dc92` |

#### Consecutive cutoff coverage, December 6-8 UTC

Across the **full 11-day development calendar** (November 28 through December 8), 229/264 UTC hours passed all twelve scheduled clock/nonce cutoffs. Just one of 241 hour-aligned 24-hour windows passed: December 2 03:00 to December 3 03:00 UTC. None of 240 hour-aligned 25-hour windows passed. Requiring each hour also to have no reported event-level issues and no receipt gap above 1.5 seconds leaves 169/264 hours. The longest runs were 12 hours: December 2 03:00-15:00 and December 3 10:00-22:00 UTC. These are upper bounds, before checking cross-file event continuity, book depth or fill eligibility.

Reproduce with `python -B research/audit_lighter_full_hour_windows.py`. It checks the three audit pins and timestamp grids before counting. Independent SQLite window counts reproduced 1/241 and 0/240 for the scheduled checks and zero passing windows at either length under the stricter check.

#### Five-minute starts across all 11 days

Shifting the start by five minutes gives 2,869 complete 25-hour windows. Seven passed all 300 scheduled cutoffs: starts at 02:20, 02:25, 02:30, 02:35, 02:40, 02:45 and 02:50 UTC on December 2. Each included the [21.785856965-second gap](#why-both-12-hour-development-runs-ended) ending in a fresh snapshot at 15:32:26 UTC on December 2. Thus **0/2,869** survived the event checks, before any strategy or fill test. For 24 hours, 19/2,881 passed scheduled checks; those windows contain the same gap. No failure in a partially covered edge hour was needed for either conclusion.

An arbitrary start between cutoffs cannot recover a 24- or 25-hour window either. Of 264 complete source hours, 92 contained a receipt gap over 1.5 seconds. None of the 252 consecutive blocks of 13 whole hours passed that limit. Every interval of 14 hours or more contains at least 13 whole UTC hours; therefore every such interval in this block contains a receipt gap that disqualifies it. This bound makes no claim about the maximum achievable duration below 14 hours.

The [raw receipt span calculation](../data/lighter-longest-receipt-spans-20261209.json) tightens that bound. It measured elapsed time from one recorded receipt to another, requiring every adjacent receipt gap to be at most 1.5 seconds. The only runs of 11 or more complete gap-free hours were the two 12-hour blocks. Any elapsed span of at least 12 hours contains at least 11 complete hours, so only those blocks and their adjacent source hours could provide the maximum. All 28 raw files matched the source inventory before and after replay.

| First recorded receipt (UTC) | Last recorded receipt (UTC) | Elapsed |
| --- | --- | ---: |
| Dec 2 02:19:31.425425218 | Dec 2 15:32:04.948569561 | 13:12:33.523144343 |
| Dec 3 09:38:04.611395318 | Dec 3 22:12:16.452985565 | 12:34:11.841590247 |

**13h 12m 33.523144343s is the longest receipt-to-receipt span under this constraint in the retained block.** Receipts include fresh hourly snapshots. This does not establish a single recorder lineage, publication freshness throughout, or executable depth at size. With the retained DuckDB package on `PYTHONPATH`, reproduce with `python -B research/measure_lighter_receipt_spans.py data/lighter-longest-receipt-spans-20261209.json`. Receipt SHA-256: `377be4a60e023eaa1c1e7e1263a4930cdfcdf978f993ef4c50024425f71ccb93`.

The [native event audit](../data/lighter-receipt-span-native-roots-20261209.json) checked 922,074 and 885,831 events in the two spans. No in-file update lost its predecessor, and every publication met the 1.5-second age limit. All 26 file joins matched on nonce, publication time and every book level (85,377 levels compared). Each opening snapshot omitted the predecessor nonce, so this does not prove uninterrupted recorder lineage. An independent DuckDB window query agreed on the endpoints and maximum internal gaps of 0.486880501 and 1.357008787 seconds.

The [eleven-day counter and independent SQL readback](../data/lighter-development-five-minute-windows-dec09.txt) used the same three pinned audit files. Reproduce the run-length count with `python -B research/audit_lighter_full_hour_windows.py`. The 0/240 figure above is specifically for hour-aligned 25-hour starts; the separate December 6-8 results below use only those three days.

#### Internal boundaries of the two 12-hour development runs

The [boundary receipt](../data/lighter-depth-tied-run-boundaries-dec09.json) records the last event of the left file, the opening snapshot and the following update, with exact receipt/publication timestamps, native nonces and all 24 input file hashes. Both sets of 11 internal boundaries are listed below; the hours identify the start of the right file. This excludes the separate failed hours after each run.

| UTC source day | Internal boundaries with a fresh snapshot (UTC, every hour inclusive) | Range of last receipt to opening snapshot |
| --- | --- | --- |
| December 2 | 04:00 through 14:00 | 2.458567 to 52.603205 ms |
| December 3 | 11:00 through 21:00 | 37.670229 to 46.533124 ms |

All 22 opening snapshots repeated the preceding final nonce and publication timestamp. No receipt gap exceeded 1.5 seconds and no publication time regressed. Each snapshot omitted the previous-final nonce, and the first subsequent update named its snapshot's final nonce. Thus the observable native IDs on either side agree, but there is no predecessor link in the opening record itself. Neither uninterrupted recorder lineage nor equivalence of depth levels is established by matching IDs. The two intervals remain upper bounds on execution coverage.

An independent Windows DuckDB check ordered physical Parquet rows by file_row_number (18,172,608 rows on December 2 and 57,766,697 on December 3). It found zero receipt-time regressions within files or at the 22 joins. Each file opened with a snapshot stamped exactly at the UTC hour; the first update in all 24 files referenced the opening snapshot nonce. All 24 byte counts and SHA-256 hashes matched the pinned inventory.

Reproduce with the local DuckDB on PYTHONPATH and `python -B research/audit_lighter_run_boundaries.py`. The Windows receipt SHA-256 is `f4cbe9666173d031db7d460b1f79fb3ca13e00586cf871ea461c15b7a4db9fb0`.

#### Closing books versus opening snapshots

Using only the 24 pinned development Parquets, replay began at each preceding file's opening snapshot and applied every price/quantity update in physical row order. A nonzero quantity replaced the resting quantity at that side and price; zero removed it. The next file's opening snapshot was read separately. The comparison used exact decimal values at **all** prices, including levels far from the best bid or ask. The 22 pairs were checked at the native nonces and timestamps in the boundary receipt.

| Internal hourly joins (UTC, inclusive) | Matching books | Bid levels compared | Ask levels compared | Missing, extra or size-changed levels |
| --- | ---: | ---: | ---: | ---: |
| Dec 2, 04:00 through 14:00 | 11/11 | 16,738 | 21,227 | 0 |
| Dec 3, 11:00 through 21:00 | 11/11 | 12,726 | 21,589 | 0 |

An independent Windows DuckDB calculation took the last write per side and price and reproduced all 72,280 level matches. Both checks verified the source hashes before and after reading. The [full-book receipt](../data/lighter-depth-tied-run-boundary-books-dec09.json) records bid and ask difference lists, level counts and both book digests at every join. SHA-256: `7190edf40a0fb54d5fac299742250e00b19328e9cdcaf065aaab7ae1232b6441`.

These results establish equality of the **recorded endpoint books**. Each opening snapshot still lacks a predecessor link. Matching state does not prove every intervening message was recorded and does not qualify an execution window.

```powershell
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
python -B research/compare_lighter_boundary_books.py data/lighter-depth-tied-run-boundary-books-dec09.json
```

#### Why both 12-hour development runs ended

The first failing source hours were December 2 15:00 UTC and December 3 22:00 UTC. Raw replay matched every recorded metric and scheduled decision for both hours. The Parquet files matched their inventory SHA-256 before and after replay; the inventory digest came from the pinned weekly audit. All three gaps exceeded the 1.5-second limit and ended at a snapshot with no previous nonce. A snapshot starts a new root; its higher final nonce does not prove continuity across the gap or count missing messages.

| UTC date | Previous receipt to snapshot receipt (UTC) | Gap (s) | Previous final nonce to snapshot final nonce |
| --- | --- | ---: | --- |
| Dec 2 | 15:32:04.948569561 to 15:32:26.734426526 | 21.785856965 | 29665114679 to 29665148133 |
| Dec 3 | 22:12:16.452985565 to 22:12:35.150222394 | 18.697236829 | 29829116300 to 29829146579 |
| Dec 3 | 22:19:48.380625081 to 22:20:07.757895975 | 19.377270894 | 29829844411 to 29829869918 |

December 2 still passed 12/12 scheduled lookbacks; none covered its gap. December 3 passed 11/12. At 22:20 the last publication was 22:19:48.243 UTC (11.757 s old), and the receipt gap already visible at the decision was 11.619374919 s. The later snapshot was not available at that cutoff. This identifies the archive evidence failure, not its upstream cause.

[Windows readback with exact publication timestamps and file pins](../data/lighter-depth-tied-run-endings-dec09-windows.log). Reproduce with the local DuckDB on PYTHONPATH and `python -B research/audit_lighter_run_endings.py`. No confirmation input is used.

**No contiguous 25-hour window passes even the scheduled cutoff checks.** The longest run is **265 consecutive passing cutoffs**, December 7 02:40 through December 8 00:40 UTC inclusive (22 hours between the first and last decision). Its longest whole-hour block is 21 source hours, December 7 03:00 to midnight. A source hour owns the decisions at :05 through the next :00, so the midnight cutoff belongs to the preceding source day.

| Source date | Complete source-hour runs, in order (inclusive hours) | Passing cutoff run lengths, clipped to source date |
| --- | --- | --- |
| Dec 6 | 00, 03, 07-10, 12-19, 22-23 | 22, 7, 18, 21, 9, 52, 109, 11, 31 |
| Dec 7 | 00-01, 03-23 | 28, 257 |
| Dec 8 | 01-09, 12-17, 19, 21-23 | 8, 118, 4, 87, 20, 41 |

For each fully retained window, count decisions in (start, end], preserving runs across midnight. Shifting the start in five-minute steps enumerates every distinct block of scheduled decisions for these durations.

| Duration | All-pass windows / whole-hour starts | All-pass windows / five-minute starts | Best passing cutoffs in one window |
| --- | ---: | ---: | ---: |
| 24 hours | 0 / 49 | 0 / 577 | 287 / 288 |
| 25 hours | 0 / 48 | 0 / 565 | 299 / 300 |

The 21 refusals form 14 clusters of adjacent failed checks. Times below are decision times; a cluster does not measure the duration of a feed outage.

| UTC date | Refused decisions (inclusive, five-minute cadence) |
| --- | --- |
| Dec 6 | 01:55, 02:35, 04:10, 06:00, 06:50, 11:15, 20:25, 21:25 (receipt gaps at all eight) |
| Dec 7 | 02:25-02:35 (three unrooted anchor/decision pairs) |
| Dec 8 | 00:45 (stale endpoints and receipt gap); 10:40-11:00 (five unrooted pairs); 11:25 (unrooted decision and receipt gap); 18:45 and 20:30-20:35 (stale decisions and receipt gaps) |

Zero is an **upper bound on eligible 24- and 25-hour windows under these required checks**. Even in the 265-pass run, each check covers only its 30-second lookback; the intervening 4 minutes 30 seconds are outside that check. Matching endpoint hashes do not establish uninterrupted event-by-event depth or execution coverage.

Reproduce offline from the repository root with `python -B research/count_lighter_development_spans.py`. The standalone counter verifies both evidence pins, the complete time grid and agreement with the independent full-book cutoff rows. It prints counts for each source hour and for each consecutive length (1-25 whole hours) by start date.

### Local depth outside the audited 11 days

**No additional 25-hour development span was available in the retained local inventory.** The six pinned hourly range manifests have 432 available rows, but 168 repeat the same UTC hour and SHA-256 in the combined weekly inventory. That leaves exactly the original 264 source hours, from November 28 00:00 through December 9 00:00 UTC (end exclusive). The Stage A interval August 30 through November 27 remains excluded from fresh development selection.

| Other local depth source | Nominal UTC coverage | Effect on the 25-hour check |
| --- | --- | --- |
| Tardis raw order book, market 1 | June 1, July 1 and August 1, midnight to midnight on each date | All 432 ten-minute receipts and body hashes matched the complete inventory (3,830,581,056 bytes). Each isolated day supplies at most 24 hours; neither neighboring hour was retained. |
| Tardis normalized top-five snapshots | Same three dates | All three gzip pins matched. Another representation of the same days adds no time or native nonce evidence. Shorter raw holdings inventories are also on those dates. |
| Historical hourly Parquets | June 1, July 16 and August 29 at 12:00 | All three decoded body pins matched. June 1 overlaps the raw day; the other two are isolated hours. The [prior clock audit](#juneaugust-public-archive-spot-check) found 0/12 valid cutoffs in each. |
| May 1 raw pilot | 00:00-00:10 | Isolated; the retained minute slices lie inside the same pilot. |
| Other local samples and diagnostics | September/November samples fall inside the used Stage A interval; December 1 samples overlap audited hours | No additional eligible interval. The public recorder's interrupted November 11 capture ended that day in its actual frames, despite a November 28 index end. December 9 native captures contain candles; the [separate five-minute feed summary](../data/roadmap-operator-kit/btc-feed-azure-1796817521.json) starts at 11:58:41.943 UTC and does not extend depth through midnight. |

The [inventory receipt](../data/local-development-depth-inventory-dec09.json) records the six nominal intervals outside the audited block for the eligible pinned sources, before applying any within-file quality checks. Even their union never exceeds 1,440 consecutive minutes. No new 25-hour interval reached the receipt-gap, publication-time or nonce replay gate; no new failed replay was added to the 0/240 denominator. The catalogue is not a local archive. No downloads, holdout reads or strategy scoring were performed.

Reproduce the pinned inventory and raw-body checks with `python -B research/check_local_development_depth_inventory.py data/local-development-depth-inventory-dec09.json`. Receipt SHA-256: `4fe3ac61801b53d032f17b7e9c7b749a93bb223bdabc0c98f6d77f8437c48b10`.

The [Goldmine July 18-19 midnight metadata check](../data/goldmine-btc-midnight-20260719-metadata-receipt.json) examined two Parquet footers and the public recorder source without reading observation rows. The archive lists eleven consecutive BTC-PERP delta files (July 17-27). The adapter maps sequence to the native end nonce and checks the begin nonce separately. Neither footer pins the recorder build or identifies the native market-1 snapshot root and begin/end nonce pair at the join. No raw sidecar was listed. Treat the join as unknown; this adds no qualified window or failed replay.

A bounded December 9 catalogue search found no second independent source of native market-1 frames for two consecutive eligible days. The [Arcus release index](https://api.github.com/repos/gaivinsstudio-cloud/arcus-lighter-orderbooks-20261119/releases) listed one November 19 sample, inside the excluded Stage A period. The [Lighter order-book recorder](https://github.com/trung2891/lighter-orderbook-snapshot) documents a subscription but publishes no GitHub releases. The [public wallet dataset](https://huggingface.co/datasets/ProbioticFarmer/lighter-zk-augmented-copytrading) describes account positions, not depth snapshots. None changes the replay denominator.

The [0xArchive REST schema](https://0xarchive.io/openapi.json) describes a checkpoint and tick-level deltas with a timestamp, side, price, size and sequence. Its [export dictionary](https://docs.0xarchive.io/exports/file-columns.md) calls sequence a per-symbol ordering index. Neither identifies a second receipt clock, the native message boundaries, or the original `begin_nonce` and `nonce` pair. Its [live top-20 book](https://docs.0xarchive.io/websocket/lighter.md) publishes the newest book per interval; replay delivery time cannot recover the original receipt time. The free rolling calendar is an access limit, not native continuity evidence. No authenticated query was made.

### December 9 extension: two measured gaps

A 25-hour window cannot cross into December 9 and end that day on this source. The latest gap above 1.5 seconds in the December 8 21:00 UTC file ended at 21:42:19.124738048. The December 9 21:00 UTC file contains a 12.688315302-second gap starting at 21:21:16.913117134. Even if every other receipt and join between those two gaps passed, the interval between them is at most **23:38:57.788379086**.

A new window starting at the first post-gap receipt could end no earlier than **December 10 22:21:29.601432436 UTC**, or **22:25 UTC** on the five-minute grid. That is the earliest possible end, not a prediction of qualification. The one added file is an isolated development diagnostic; no hour or start was added to the eleven-day replay denominator.

The [hour-level receipt](../data/p0-dec09-hour21-gap/gap-receipt.json) binds the December 9 file. An [independent two-file calculation](../data/p0-dec09-hour21-gap/extension-bound.json) rechecks both byte pins and finds the last oversized gap directly from distinct raw receipt times. Reproduce offline with `python -B research/bound_lighter_dec09_extension.py` and the retained DuckDB package on `PYTHONPATH`. Bound receipt SHA-256: `c085bd96311b139ee443ee3f8baca9dd190b11ef719ecc45031694748d73fc64`.

### Native receipt spans on the three Tardis sample days

The [strict full-depth replay](../data/btc-trade-flow-full-denominator-20261206/native-snapshot-receipt-spans.json) measured the time from each accepted native snapshot receipt to its last accepted update on that root. Both the receipt gap and publication age were bounded at 1,500 ms. The original daily counters matched for all 432 pinned slices (4,518,906 messages).

| UTC day | Accepted roots | Longest span on one root | Decoded book bytes |
| --- | ---: | ---: | ---: |
| June 1 | 3 | 08:22:03.378855700 | 1,419,530,909 |
| July 1 | 4 | 15:40:48.213191400 | 1,672,995,048 |
| August 1 | 6 | 16:29:27.070192500 | 738,055,099 |

Reproduce with `python -B research/measure_tardis_native_snapshot_spans.py`. Receipt SHA-256: `4eb03396ec45827d393f89717732cad1d9cefa08dcce9920937f9a7c0f323cba`. These isolated days are a separate source from the November-December 264-hour series. They neither extend it nor contribute another 25-hour start.

The [funding-filtered dip preview](BTC_FUNDED_DEVELOPMENT.md#hourly-dip-with-a-funding-filter-parked-before-scoring) read the June 1–August 29 development tape for signal counts only. It admitted no trial and reserved no window. Count it as a prior look when this tape is reused. The [shallow dip with funding relief](BTC_FUNDED_DEVELOPMENT.md#shallow-dip-with-funding-relief-parked-after-development-scoring) preview is the second count-only look and records the first in its plan. Its development trial (registry sequence 6) then admitted and parked this window; it is now a protected Stage A development interval.

### March–May public inputs: retained, but no Stage A tape

The public venue candles and hourly funding for `[2026-03-01, 2026-05-30)` UTC were fetched on December 10. This window is 90 days and overlaps no registered admission, window or confirmation reservation. It ends two days before the protected June–August interval.

| Material | Location | SHA-256 | Check |
| --- | --- | --- | --- |
| Candle manifest | `data/btc-roadmap/btc-5m-20260301-20260530-development/manifest.json` | `c742b5e911e35a1df76432bd96249ef15a2e0d1d2b9dd814dff4f8c37253c601` | Sealed; 52 pages; 25,920 of 25,920 buckets, none missing. `verify-btc-candle-bundle` re-verified all pages. |
| Funding coverage | `data/funding-evidence/stage-a-development-20260301-20260530/coverage.json` | `45e1eb80ed2a4bade20ea15b0368def78410b77983065f99f6caa8b4b7957a64` | Three 720-row public bundles. `verify_btc_funding_coverage.py` matched all 2,160 boundaries to the candle clock. |

As a diagnostic, implied index prices from the 1,982 nonzero-rate hours differed from the trade open by a median of 5.485 bps, a p95 of 7.508 bps and a maximum of 14.280 bps. The other 178 hours had a zero rate.

**The Stage A tape could not be built.** The normalizer requires three independent first-of-month Tardis index samples inside the tape. For Lighter market 1, Tardis returned HTTP 400 for February 1, March 1 and April 1, 2026: "available since 2026-04-17". Only May 1 is retrievable. The failed fetch left `data/funding-evidence/lighter-btc-index-samples-20260301-20260530/2026-05-01.csv.gz` without a receipt; it is not an inventory. All other unused 90-day windows from April 17 onward intersect a protected Stage A interval. A tape for March–May therefore needs either a different independent index source or a reviewed decision to accept one corroborated day instead of three. A Stage A tape was later built under an explicitly reduced standard. `prepare_btc_stage_a_development.py --index-days 1` accepts exactly one ticker day. The source manifest then records `indexCorroboration: {days: 1, policyDays: 3}`, and the funding claim begins "single-day sample-corroborated". The default three-day path is unchanged: the June–August and August–November tapes still rebuild byte for byte, and a single sample without the flag is refused. All 23 within-day May 1 boundaries matched the public funding amount exactly, with the oldest observation 6.1 s before its boundary. The single-sample inventory is `data/funding-evidence/lighter-btc-index-samples-20260501-single/sources.json`, SHA-256 `c7a81ade959a858ff47dee9721e82d8162a5dc78ebaaaebc16de060d06321107`. The tape in `data/funding-evidence/btc-stage-a-development-tape-20260301-20260530/` has tape SHA-256 `e8d24e9c26d36fff566345772b347466a0367d1b5f75c277cc3e32de8ffdd35b` and source SHA-256 `1dd6c7bcc9c6f1df94b71732bfd004c1779a9de57bd2ebce6300cd2dd0957c04`. The Python verifier rebuilt both byte for byte, and Stage A `check-development` passed. Funding bounds outside May 1 rest on the same unit relationship established in the other windows, not on March or April corroboration. The [six-hour breakout preview](BTC_FUNDED_DEVELOPMENT.md#six-hour-breakout-with-funding-relief-parked-before-scoring-marchmay-tape) is this tape's first count-only look. The [three-hour breakout with funding relief](BTC_FUNDED_DEVELOPMENT.md#three-hour-breakout-with-funding-relief-positive-at-5-bps-parked-on-uncertainty-and-stress-marchmay-tape) was the second; its development trial (registry sequence 7) then admitted and parked this window, so March 1–May 30 is now a protected Stage A development interval. The breakout [rerun on November 26–February 24](BTC_FUNDED_DEVELOPMENT.md#three-hour-breakout-rerun-on-an-earlier-window-did-not-replicate) admitted `[2025-11-26, 2026-02-24)` as the next protected development interval (registry sequence 8). That tape carries zero independent index days, explicitly labeled. The [range squeeze with funding relief](BTC_FUNDED_DEVELOPMENT.md#range-squeeze-with-funding-relief-parked-after-development-scoring-augustnovember-2025-tape) trial (registry sequence 9) then protected `[2025-08-28, 2025-11-26)`, also with zero labeled index days. The [strong close with funding relief](BTC_FUNDED_DEVELOPMENT.md#strong-close-with-funding-relief-parked-after-development-scoring-mayaugust-2025-tape) trial (sequence 10) then protected `[2025-05-30, 2025-08-28)` in the same way.

### March–May 2025 public inputs: available and unused

Public Lighter candles and funding exist before 2025-05-30. For `[2025-03-01, 2025-05-30)` UTC:

- The candle bundle was sealed with all 25,920 buckets, and the verifier re-read all 52 pages.
- Three 720-row public funding bundles cover all 2,160 hours. The coverage verifier matched every boundary to the candle clock. Funding-implied index prices differed from the trade open by a median of 2.384 bps, a p95 of 8.123 bps and a maximum of 40.382 bps.
- Tardis returned HTTP 400 for March 1, April 1 and May 1, 2025. Those responses are pinned in the [probe inventory](../data/funding-evidence/lighter-btc-index-probe-20250301-20250530/sources.json).
- The tape was built with the labeled `--index-days 0` mode. It rebuilt byte for byte and passed `check-development`.
- The window overlaps no registered admission or reservation.

No hypothesis has been frozen and no count has been read on this tape. A plan on it must declare `campaignTrials`: today that is 8 trials and 24 choices, so a two-rule family would test at 9,981 bps.

| Material | Location | SHA-256 |
| --- | --- | --- |
| Candle manifest | `data/btc-roadmap/btc-5m-20250301-20250530-development/manifest.json` | `954f0624f990fe13654f0ec56a6a7eb159816671a2acc3f3118338cde6bbdc33` |
| Funding coverage | `data/funding-evidence/stage-a-development-20250301-20250530/coverage.json` | `0abd0e5c29994a24a8aad1334620ee30d668ecda84b7967d8a3d4b7aeec5e865` |
| Tape / source | `data/funding-evidence/btc-stage-a-development-tape-20250301-20250530/` | `c1288e669939aeec77d73b3f3bf0a07e7e2c07685e86db95b66e2c3b616bb28f` / `16df4562425b5d182e3f50c420bfb625d551a77e6ba5e2f8419a6b7b77abd9c4` |

### Cost of the June-August calendar route

The [Tardis pricing page](https://tardis.dev/#pricing) includes the raw replay API in Professional Perpetuals, but not Solo. The [retained December 9 price table and billing logic](../data/tardis-perpetual-pricing-review-20261209.html) lists USD 1,000 per month, with four months of history for monthly billing and twelve for quarterly billing. At the review date, monthly access would miss June 1. The published quarterly price is USD 3,000 before any applicable tax. The pinned [venue catalogue](../data/tardis-btc-depth-envelope-20261205/lighter-archive-metadata.json) lists a partial collection interruption on August 13, 14:33-14:36 UTC, inside the proposed window. It does not identify affected symbols, so BTC coverage at that time remains unknown. No subscription was purchased.

For storage planning, repeating the three-day mean for 90 days would require 114.9 GB (decimal) for the decoded raw order-book bodies alone. The basis is 3,830,581,056 bytes across three dates; trades, auxiliary feeds, indices, working space and backup copies are additional. This extrapolation is neither a measured 90-day size nor a cap.

## Reproduce

```powershell
$catalogue = 'data/tardis-btc-depth-envelope-20261205/lighter-archive-metadata.json'
$cataloguePin = 'ff6aeba9b7f9549d5eb8979b8c0f3be8de8b615781245e6b74a17d35b8717619'
$inventory = 'data/lighter-free-depth-20261129-20261201/sources.json'
$inventoryPin = 'db5cb0f551b330bfb3e6bc29d30f277660be0193057a26632b25a7c8f91191ee'
bun scripts/plan-btc-research-calendar.ts 2026-12-05T08:41:41.940Z 90 $catalogue $cataloguePin $inventory $inventoryPin 2026-11-01
```

Additional inventory path and SHA-256 pairs follow the last argument.
Identical hour copies are counted once and contradictory receipts refuse
the report. The calendar uses the current operational registry, so a
subsequent admission can change the result for the same catalogue snapshot.
