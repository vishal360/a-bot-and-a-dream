# Lighter BTC book signal IOC feasibility

This development diagnostic fixes the rules before looking at the execution
outcomes in the November 29 through December 1, 2026 archive. It uses the
previously pinned full-book opportunity inventory. It measures whether the
candidate has executable entry and exit opportunities under declared latency
and friction assumptions. [Source and fixed signal](BTC_BOOK_SIGNAL_FEASIBILITY.md#three-consecutive-development-days)

## Frozen comparison

- Compare the lagged price control and its fixed imbalance-filtered variant on
  common input rows. Keep each policy's own causal chronological schedule.
  At a signal, reserve the next 30 minutes regardless of the modeled fill.
  Skip new entries at or before the scheduled exit, including same-decision
  re-entry. Retain skipped signals and scheduled exits beyond the archive as
  explicit counts. The design gives each policy a single exposure slot.
- Model a 0.015 BTC Standard regular IOC buy at the entry decision and a
  scheduled IOC sell for exactly the filled entry quantity 30 minutes later.
  Run the same schedule at 300, 700 and 1,500 ms. Use the pinned zero-fee
  profile and the terminal's five-level, 50 bps pricing guard.
- For each leg use the last rooted quote strictly before the decision to
  establish its own midpoint. Require a first eligible post-decision quote
  with publication strictly after the decision, observed at or after the
  delay and before the exclusive 2,500 ms deadline. Both quotes use the
  provider's original clocks and a 1,500 ms age and inter-receipt limit.
- Across an hourly file boundary, require the next file's opening snapshot
  to occur exactly at the boundary. Check full depth state, native nonce,
  publication and bounded receipt gap against the independently replayed
  preceding tail. Match both endpoint roots to the corresponding state
  witnesses. Count holding-path coverage separately from individually
  observable execution legs.
- Report full and partial legs, unknown legs, explicitly residual or unknown
  exposure, and how many fully covered round trips satisfy the 2, 5 and 10 bps
  adverse-cost limits against each leg's own midpoint. Keep modeled fills and
  candle-open slippage for diagnostic comparison. A partial entry may have a
  measurable exit, and only full-sized entries and exits count toward the
  full-size gate. The separate attempts do not roll residual exposure into
  later portfolio state. Returns, leverage, routing, funding, account fills,
  and promotion remain outside this diagnostic.

The holding period and order size are fixed research assumptions. A later
economic test needs power, benchmark and funding qualification. A separate
confirmation window stays reserved.

## December 6-8 fixed-cutoff IOC probe

At each of the 864 five-minute cutoffs, probe an isolated buy and an isolated sell of 0.015 BTC. The 700 ms Standard regular IOC policy uses five displayed levels, the existing 50 bps guard against the best price, and zero modeled fees. The separate 5 bps test compares each side's execution cost to the midpoint strictly before that cutoff. The first eligible update must be published after the cutoff and received before the exclusive 2,500 ms deadline. Cross-hour execution uses the full-book/nonce boundary witness described above.

| Side | Scheduled | Full within 5 bps | Full outside 5 bps | Partial | No fill on a usable book | Unavailable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Buy | 864 | 818 | 3 | 21 | 0 | 22 |
| Sell | 864 | 811 | 11 | 20 | 0 | 22 |

Every partial fill was inside 5 bps for the quantity filled. A separate Bun process reran the terminal matcher on every usable side probe: all 1,684 matched on fill status, quantity, quote micros, fee micros and the 5 bps comparison. The remaining 44 side probes had no modeled fill. An independent raw-file replay agreed on all counts and matched all 1,686 depth endpoint hashes. Of the 72 hour-end cutoffs, 69 had a verified cross-file execution path, two were original depth refusals, and one was the archive end. The 22 unavailable on each side consist of the 21 original [depth refusals](BTC_RESEARCH_CALENDAR.md#december-9-archive-extension) and the final December 9 00:00 UTC cutoff: its reference was covered but the archive stopped before any eligible execution quote. Buys and sells are independent alternatives; the results do not represent transactions, round trips, account routing, or returns.

To reproduce on Windows, set `$env:PYTHONPATH=(Resolve-Path data/btc-book-audit-duckdb).Path` and run:

```powershell
$root = 'data/lighter-free-depth-20261206-20261208'
python -B research/probe_lighter_development_cutoffs.py $root "$root/cutoff-ioc-700ms" --jobs 6
```

Retained SHA-256: plan `f4def314e76607eb8aad0b44fcc8fd92d4ba7e1f5916900dd519e86f32940604`, quotes `4ccb642a6ac1373799bdecdf534ac88a75ed73c64985ae09b4f54ed899af5a34`, report `fe0928aa3f88957196683238747231b211d6a1547d547e2ee9f88c15582e58d6`. The report retains every side and cutoff, its depth refusal reasons, exact fill atoms and quote micros when measurable, and its independent 5 bps verdict.

### Time of day: missing books versus expensive fills

The 12:00-18:00 UTC block had a usable book at **216 of 216 cutoffs**, yet accounted for **9 of the 14** full-size probes outside 5 bps. Seven of those nine were sells: three on December 6, two on December 7 and two on December 8. This separates two different execution constraints: missing evidence explained none of the midday misses, while eight books each were unavailable in the two earlier blocks.

Each block below contains 72 scheduled five-minute bars per day for three days. Assign each probe to the bar ending at its decision: the 12:00-18:00 block includes decisions from 12:05 through 18:00 UTC. The last block retains the unavailable December 9 00:00 decision in the December 8 denominator. Counts are pooled across days; paired columns show **buy / sell**, two independent alternatives at the same cutoff.

| UTC block | Usable cutoffs / scheduled | Full within 5 bps | Full outside 5 bps | Partial | Full-fill p95 cost, bps |
| --- | ---: | ---: | ---: | ---: | ---: |
| 00:00-06:00 | 208 / 216 | 203 / 199 | 0 / 3 | 5 / 6 | 2.705 / 2.688 |
| 06:00-12:00 | 208 / 216 | 202 / 205 | 1 / 0 | 5 / 3 | 2.746 / 2.561 |
| 12:00-18:00 | 216 / 216 | 206 / 205 | 2 / 7 | 8 / 4 | 3.230 / 3.810 |
| 18:00-24:00 | 210 / 216 | 207 / 202 | 0 / 1 | 3 / 7 | 2.570 / 2.807 |

The p95 is the nearest-rank 95th percentile of signed adverse cost versus the strictly prior midpoint, using the report's milli-bps values for **all full fills** on that side, including fills over the cap. Cap counts use the report's original verdict. Partial fills and missing books remain in coverage counts but have no full-size cost observation. Three dates describe these modeled probes only; they do not establish a recurring time-of-day effect.

Run `python -B research/attribute_lighter_cutoff_ioc.py` for all twelve day/block rows and the four pooled rows. It reads only the SHA-256-pinned December 6-8 report above and verifies the entire decision clock. A separate SQLite readback grouped by UTC timestamp and used cumulative cost ranks; all 32 day/block or pooled side summaries matched.

### Paired latency sensitivity on the same 864 cutoffs

All three delays below use the original projected books, the same strictly prior midpoint, 0.015 BTC per probe, five levels, Standard zero fees, 50 bps collar and the same exclusive 2,500 ms deadline. Each cell lists **buy / sell**. The two sides are independent alternatives. A gain or loss is a change in the full-size, within-5-bps verdict at the *same* cutoff versus 700 ms.

| Delay | Full within 5 bps | Full outside 5 bps | Partial | Unavailable | Gained vs 700 ms | Lost vs 700 ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 ms | 806 / 807 | 1 / 0 | 35 / 35 | 22 / 22 | 20 / 26 | 32 / 30 |
| 700 ms | 818 / 811 | 3 / 11 | 21 / 20 | 22 / 22 | 0 / 0 | 0 / 0 |
| 1,500 ms | 790 / 792 | 24 / 24 | 28 / 26 | 22 / 22 | 18 / 20 | 46 / 39 |

At 300 ms, adverse-price failures were rarer but more probes filled only partially. At 1,500 ms, 48 full probes exceeded 5 bps versus 14 at 700 ms. Earlier receipt does not guarantee more displayed quantity; this three-day sensitivity does not select a production delay. No strategy or holdout was evaluated.

Run `python -B research/compare_lighter_cutoff_latencies.py` from the repository root. It verifies the pinned plan, projected quotes and original report, retains all depth refusals and the archive-end cutoff, and checks every 700 ms fill, refusal reason and cost verdict against its retained row. Independently run `bun scripts/check-btc-cutoff-ioc-latencies.ts` to replay the same projections through the terminal matcher. All three delay summaries and paired gains/losses agreed, including all 1,728 side outcomes in the pinned 700 ms baseline.

## Three-day execution result

The price control scheduled 49 non-overlapping pairs from its 86 comparable
signals. The book filter scheduled 29 from 36. The schedules pick different
times once a position slot is reserved. Rates here describe the individual
policies and serve as input to research capacity planning.

| Policy | Delay | Scheduled pairs | Both endpoints full-size | Continuous full-size | Continuous full-size within 5 bps per leg |
| --- | ---: | ---: | ---: | ---: | ---: |
| Price | 300 ms | 49 | 47 | 39 | 39 |
| Price | 700 ms | 49 | 47 | 39 | 39 |
| Price | 1,500 ms | 49 | 45 | 37 | 36 |
| Book filter | 300 ms | 29 | 27 | 21 | 21 |
| Book filter | 700 ms | 29 | 28 | 22 | 22 |
| Book filter | 1,500 ms | 29 | 27 | 21 | 20 |

The book filter cleared 6, 9, and 7 pairs on the three successive days at
700 ms and 5 bps. At that setting two price-control exits and one book-filter
exit had no usable reference quote after a full modeled entry. The common
December 1 case scheduled a buy at 08:40 UTC and a sell at 09:10 UTC. Both
policies preserved the unverified exit exposure. Across every delay there
were no positive residuals among modeled fills whose exits were verifiable.

ALGORY's TypeScript matcher independently verified all 234 scenario pairs and
459 modeled fills. It also checked each modeled request against the retained
Qualia market-1 metadata showing 0.00007 BTC and 10 USDC minimums. The
metadata supplies a fixed comparison for this diagnostic. The research
qualification path still needs time-aligned market rules and verified
settlement evidence.

## Replay commands

```powershell
$range = 'data/lighter-free-depth-20261129-20261201'
$output = "$range/ioc-feasibility"
$candles = 'data/btc-roadmap/btc-5m-20261128-20261204-development/klines.json'
$market = 'data/qualia-import-20261202/01-depth/data/lighter-market-1-metadata.json'
$opportunities = 'b72775e4654d2cb5ea5a55f8a93a6257f000173428238bde69b23fb6ac2ad927'
$fee = '09d0abb373584d89817900efebad83f7e5a22341cb58ae1e3049e9c52566e3b7'
$plan = '912c551ded17102cfe979b9e061f095232dc2ee713e4e21b77d78fa5ba253b34'
$quotes = 'a10c2174222a8e882f6379e34f35e99c5b8304864457c365b183a49375b864d8'
$report = '6ec3cd5f9afb5d24082923e536232645e839cfbdf8723e625d2e5aff799ff788'
$marketPin = 'de2c25545a4bbf1cdda0d3c4801ffc710de943d9ae24d60a1caa904b4f337167'
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
python -B research/replay_lighter_book_ioc_pairs.py $range $opportunities $candles research/lighter-btc-standard-fee.json $fee $output --jobs 4
bun scripts/verify-lighter-book-ioc-pairs.ts $output $plan $quotes $report $candles $market $marketPin
```

Preserve `plan.json`, `quotes.json`, `report.json` and the hour checkpoint
directory together. The quote projector resumes from checkpoints bound to the
plan, source hashes and interpreter versions. The verifier checks exact
settlement arithmetic and the selected source witnesses. Replaying the raw
archive rebuilds those witnesses.

## Seven consecutive development days

The extension covers November 28 through December 4 UTC and includes the
original three days. All 168 hourly source files and projection checkpoints
were verified. Common book and candle inputs covered 1,947 of 2,016 scheduled
decisions. The price rule found 198 opportunities on those common inputs and
the unchanged book filter retained 81. Non-overlapping 30-minute schedules
admitted 117 price-control pairs and 68 book-filter pairs. At 700 ms the two
schedules shared 51 entries and produced identical evidence for those pairs.

| Policy | Delay | Scheduled | Both endpoints full-size | Continuous full-size | Continuous full-size within 5 bps per leg |
| --- | ---: | ---: | ---: | ---: | ---: |
| Price | 300 ms | 117 | 112 | 98 | 97 |
| Price | 700 ms | 117 | 111 | 96 | 94 |
| Price | 1,500 ms | 117 | 108 | 93 | 87 |
| Book filter | 300 ms | 68 | 64 | 55 | 54 |
| Book filter | 700 ms | 68 | 64 | 55 | 53 |
| Book filter | 1,500 ms | 68 | 62 | 53 | 48 |

At 700 ms and 5 bps the book filter cleared 53 of 68 scheduled pairs (77.9%)
and the price control cleared 94 of 117 (80.3%). The book filter's daily
counts were 4, 6, 9, 7, 12, 8, and 7. The data show that this filter cuts
opportunity count without improving the observed execution rate under the
fixed schedule. The week supports an execution diagnostic with overlapping
development evidence. An after-cost test remains unqualified.

Three book-filter exits lacked a usable reference quote at 21:25 UTC on
November 28, 09:10 UTC on December 1, and 18:45 UTC on December 4. The price
control shares all three, has one additional missing reference, and retained
0.00770 BTC after a partial exit. The independent terminal matcher checked all
555 pairs and 1,089 modeled fills, including the pinned base and notional
minimums. The weekly funding bundle covers all 169 inclusive boundaries and
the join matched all 167 distinct hours requested by modeled exposure or
unresolved exposure across scenarios. At 700 ms the join retained uncertainty
for three book-filter and five price-control pairs. Those public rows cannot
resolve the exposure. The economics kernel consequently has no verified
weekly cash or equity result to pass to the statistics worker.

### Missing exit receipts

The four distinct 700 ms missing-reference times were traced back to their
SHA-verified source hours. One fell inside a 175.064-second absence of receipts.
The other three had updates close to the exit cutoff, but the prior snapshot
lineage was already invalid and no new rooted state arrived in the rest of
those hours. The 1.5-second causality and freshness limit stayed in force.

| Scheduled exit UTC | Receipt immediately before exit | Last rooted receipt before exit | Rooted recovery in hour |
| --- | ---: | ---: | --- |
| Nov 28 21:25 | 69.803 s before | 69.803 s before | Snapshot 105.261 s after |
| Nov 30 13:30 | 3.752 ms before | 1,160.875 s before | None |
| Dec 1 09:10 | 13.102 ms before | 597.315 s before | None |
| Dec 4 18:45 | 38.851 ms before | 504.497 s before | None |

The retained `ioc-feasibility/missing-exit-diagnostic.json` pins the IOC report,
inventory, and four source hours. Its SHA-256 is
`de7115820f61e37c2aff79473410c99c8c3da8aca073ee4af5cf6ae77c00e99a`.
To reproduce the classification, use `database_rows` and `clock_rows` from
`research/verify_lighter_depth_range.py` on each pinned Parquet and select the
last receipt strictly before the scheduled exit. A qualifying second-source
check needs same-window rooted depth, publication and receipt clocks, and
overlapping nonces. The current report adds zero fills.

#### December 4 holding interval: first strict break

The 18:15 UTC entry had a verified snapshot-based reference at 18:14:59.961577965 and a first qualifying delayed quote at 18:15:00.703123795. The strict book lost its root **during the hold**. The last rooted update arrived at 18:36:35.503467842. The next one arrived at 18:36:38.170003407, after a 2.666535565-second receipt gap, with publication age 2.740003407 seconds. The native nonces joined at 29943855044, but both clock checks exceeded 1.5 seconds.

Of 35,502 messages in the half-open holding interval, 25,539 were rooted and 9,963 were unrooted. There was one excessive inter-receipt gap and 59 excessive or negative publication-age observations. The last receipt before 18:45 arrived at 18:44:59.961148783. Neither that reference nor any delayed quote before the exclusive 18:45:02.500 deadline qualified. No exit or P&L was inferred.

Reproduce with `$env:PYTHONPATH=(Resolve-Path data/btc-book-audit-duckdb).Path` then `python -B research/read_lighter_dec4_hold_break.py`. The verifier pins the development Parquet before and after both clock and full-book replay (SHA-256 `4c1d6a79ea788e6d5ff338d9b1da6672de20da3ee1f8da041418ded93f822adc`). The [Azure coverage check](BTC_OPERATOR_RUNBOOK.md#read-the-existing-extended-audit-without-replaying-the-archive) uses a different source; the Parquet receipt times cannot identify the VM's outages.

#### Independent December 1 replay

Four free Tardis slices covered 08:38–09:18 UTC, including the 08:40 entry
and 09:10 exit. They contained 47,200 updates, zero disconnect markers and
zero native nonce breaks. They contained no snapshot, so the four slices
alone could not establish the book. A same-source backfill carried the
separately pinned midnight snapshot through all 56 slices. Replay accepted
all 655,679 messages, with one root, no rejected messages and a maximum
receipt gap of 1.078 seconds. The entry and exit references and executable
quotes at 700 ms all shared that root.

| December 1 decision UTC | Reference received before cutoff | First qualifying quote after cutoff | Reference ending nonce |
| --- | ---: | ---: | ---: |
| 08:40 | 2.929 ms | 744.443 ms | 29500491468 |
| 09:10 | 49.193 ms | 702.050 ms | 29503150025 |

The independent source establishes usable displayed quotes for this one
missing-exit case. The original weekly report keeps its source and verdict.
The other three missing-reference times still lack independently replayed
depth. This check adds zero modeled fills and provides no account settlement
evidence. [Tardis raw feed reference](https://docs.tardis.dev/api/http-api-reference)

```powershell
$week = 'data/lighter-free-depth-week-20261128-20261204'
$midnight = 'data/tardis-btc-pilot-20261205/2026-12-01'
$inventory = "$week/ioc-feasibility/tardis-dec1-rooted-sources.json"
$pin = 'cd381202ffb6c3af24b1c475adf4c80b83fcb8d00d98ac4b9cd5a7826bad6785'
python -B research/verify_tardis_lighter_exit_chain.py $week $midnight $inventory --inventory-sha256 $pin --report "$week/ioc-feasibility/tardis-dec1-rooted-report.json"
```

The local rooted report SHA-256 is
`9722b85c54148a1a5cf2148964066a0a7b985d9b10c360fb402e1692dbc723c7`.
Retain all receipt and raw source pairs in `tardis-dec1-backfill` and the four
`tardis-dec1-*` windows with the previously pinned midnight source. The four
unrooted-window diagnostic is `ioc-feasibility/tardis-dec1-exit-coverage.json`,
SHA-256 `b7903ee8f3bb6f1191c3db6953e99971156c160089555ecb91c5bc901aac7bbc`.

#### Local Windows archive replay

A separate readback verified the Windows capture bytes and sidecars for 32
captures under four selected epochs against their index and selection digests.
The November 28 entry and exit each had a fresh two-sided reference and an
execution quote at the fixed 700 ms setting. The exit quote arrived 1,059 ms
after the cutoff. The two legs came from different WebSocket connections.
Replay verified 11,662 observations across the window and classified the pair
as `different-root`. The November 30 and December 4 windows had zero verified
projection observations in this Windows selection. December 4's 18:45 UTC
exit is inside the separate 25-hour Azure capture's requested window. The separate [on-VM segment check](BTC_OPERATOR_RUNBOOK.md#read-the-existing-extended-audit-without-replaying-the-archive) found no qualified segment enclosing the 18:15-18:45 hold. Azure cannot supply the required continuous second source for this pair. No exit price, fill or after-cost result was added.

```powershell
$week = 'data/lighter-free-depth-week-20261128-20261204'
$local = "$week/windows-exit-evidence-v1"
$selection = '0a39a50873f504fe77f59a166f659286b0f8ed76a5c6b3485b3af188ea22e8e3'
$weekly = '01bd15dc5d744357841aedc2157177c2c2ec133214e5977b84cbb65b8ca2cddb'
bun scripts/verify-btc-archive-exit-evidence.ts $local $selection "$week/ioc-feasibility/report.json" $weekly "$local/readback-copy.json"
```

The retained `verified-readback.json` SHA-256 is
`0395f8e1157ede3b2170f9efc3973ef49d6dd8e28c2e1c5a13555d13f7485427`.
The original weekly replay and its unresolved-exposure verdict remain in force.

#### Venue trade activity and independent arrivals

The Lighter Core trade archive contained 2,568,095 unique market-1 rows
across the four fixed dates. Compare its `transaction_time` clock with the
original exit time and the neighboring depth receipts. Each comparison keeps
the two clock sources explicit. The trade tape records matched activity and
does not supply the order-book state or its arrival clock.

| Scheduled exit UTC | Trades within ±2.5 s | Trades in the first 2.5 s after cutoff |
| --- | ---: | ---: |
| November 28 21:25 | 2 | 0 |
| November 30 13:30 | 16 | 16 |
| December 1 09:10 | 15 | 8 |
| December 4 18:45 | 113 | 68 |

On November 28 there were **397 trades** between the two depth receipt
timestamps, a gap of approximately 175 seconds. The exchange continued
matching BTC during the missing book observations. The weekly replay still
requires an independent rooted book across the specified exit window.
[Lighter Core source on AWS Open Data](https://registry.opendata.aws/aws-public-blockchain/)

The December 1 Tardis sample matched all 523,303 shared trade IDs in price,
size, aggressor side, and the venue's millisecond `timestamp` field. Its
normalized `timestamp` exactly matched that field scaled to microseconds.
The separately stored native `transaction_time` differed on all shared IDs.
The native archive had 88 additional ordinary trades that day. Tardis's
independent receipt arrived 5.168 ms after the native transaction at the median,
27.077 ms at p95, 182.460 ms at p99, and 757.287 ms at the maximum. These
measure this provider and date. [Tardis Lighter source](https://docs.tardis.dev/historical-data-details/lighter) · [Trade fields](https://docs.tardis.dev/downloadable-csv-files/data-types#trades)

At the December 1 exit, all **199 ordinary trades** in the strictly preceding
30-second transaction window matched and were received before the cutoff.
The receipt-qualified counts were 131 aggressive buys and 68 aggressive sells.
Use each capture's own receipt time for causal trade-flow input. The one-day
comparison establishes field meaning and observed arrival for one diagnostic
cutoff. The exit audit adds zero simulated fills and leaves strategy scoring
gated.

Keep all four content-pinned AWS Parquet files and the Tardis gzip sample under
`data/lighter-exit-trade-activity-20261205`. The AWS files total 926,850,416
bytes. The offline commands below verify the exact source artifacts and rebuild
the receipt. Use a fresh directory for any new public collection and retain its
printed pins.

```powershell
$root = 'data/lighter-exit-trade-activity-20261205'
$diag = 'data/lighter-free-depth-week-20261128-20261204/ioc-feasibility/missing-exit-diagnostic.json'
$diagPin = 'de7115820f61e37c2aff79473410c99c8c3da8aca073ee4af5cf6ae77c00e99a'
$plan = 'aecff2e1aaa53875901f494f38c85db65ce8ecb23937061be775e4abe2de47a0'
$inventory = 'ff6977f0d495232c8ba52761a3c330895020e3a81d9de67ff34f932876df3879'
$sample = '5a112f95713ce99153f5e895d298f3f2f01784f9e4cecdc51959c6925f59d0fd'
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
python -B research/audit_lighter_exit_trades.py $root $diag $diagPin --verify $plan $inventory
python -B research/audit_lighter_exit_trades.py $root $diag $diagPin --verify $plan $inventory --sample "$root/tardis-dec1-r2/sources.json" $sample
```

For collection, omit `--verify` to request only the four diagnostic dates from
AWS. The public Tardis collector is `bun scripts/fetch-lighter-trade-sample.ts
<new-directory> 2026-12-01`. Source URLs are public and raw bytes stay local.

- `activity-report.json` SHA-256 `e9d9c4a50801eb9c8d348a175124a48218e399f74a0fb093409e68a5fb061338`.
- `activity-with-arrival-report.json` SHA-256 `18d93dfb12093f90823908a6a3af784895a3a0559a412ba5a6d7e32219b6d3fa`.
- `independent-activity-readback.json` SHA-256 `1c1f2c7b253d65cf00db0268f4ddba323831b00bf48addf298ad0ef7c22794ed`. The standard-library CSV and decimal readback reproduced all 12 time-window counts and all shared events.

### Trade-flow coverage across the five-minute grid

The December 1 development audit used the same independently pinned AWS and Tardis trade files. It checked all 287 scheduled cutoffs from 00:05 through 23:55 UTC. Each lookback includes ordinary BTC trades with native transaction times in the preceding 30 seconds. A corroborated trade counted toward availability only if the independent receipt arrived strictly before the decision.

The lookbacks contained 44,039 ordinary trades. All matched the independent tape on ID, venue timestamp, price, size and aggressor side. There were 44,016 timely receipts and 23 late arrivals spread across eight decision times. Both sides were available at all 287 cutoffs, and all native trades were known in time at 279 cutoffs. The per-hour coverage in the report shows where arrivals clipped a lookback. A separate Python CSV and Parquet readback reproduced all six counts at every cutoff.

```powershell
python -B research/audit_lighter_trade_flow_coverage.py diagnostic $root $diag $diagPin $plan $inventory "$root/tardis-dec1-r2/sources.json" $sample "$root/dec1-trade-flow-coverage-5m.json"
python -B -m unittest discover -s research -p 'test_audit_lighter*'
```

The exact December report SHA-256 is `e8c05e302d53c1911dd6f273928adf4ef286f9c097e1f8ba0aadbd8fb1ee2c9e`.

The follow-up fixed September 1 and November 1 before comparing trades. Both dates overlap earlier independent depth diagnostics. AWS publishes the Lighter Core Parquet archive by date, and Tardis makes first-of-month files available without a key. [AWS Open Data registry](https://registry.opendata.aws/aws-public-blockchain/) · [Tardis sample access](https://docs.tardis.dev/downloadable-csv-files/api)

| UTC date | Both sides arrived before decision | All native lookback trades arrived before decision | Native lookback trades | Late | Unmatched or inconsistent |
| --- | ---: | ---: | ---: | ---: | ---: |
| September 1 | 287 / 287 | 286 / 287 | 59,539 | 1 | 0 |
| November 1 | 284 / 287 | 279 / 287 | 49,881 | 5 | 101 |
| December 1 | 287 / 287 | 279 / 287 | 44,039 | 23 | 0 |
| Total | 858 / 861 | 844 / 861 | 153,459 | 29 | 101 |

On November 1, the native lookback at 12:05 UTC had zero trades. The next two missing decision windows contained five and 90 native trades, respectively, with no timely corroborated receipts. An independent raw-file readback reproduced all six counts at all 861 cutoffs. The data gap gives a negative control for the next causal availability test. A live feature needs its own receipt and continuity evidence because the native comparison becomes available retrospectively. Returns remain unevaluated.

```powershell
$study = 'data/lighter-trade-flow-scheduled-20261206'
$planPin = '78eef0e5b3b60cbfe6ff6ad3327a5c6f1d925e855b66c20c0c86700f5b241e98'
$inventoryPin = '6fc8803a5d25735f2ada507c99451cadc1ce04112b69cebdea8454805b50c0c8'
python -B research/audit_lighter_trade_flow_coverage.py scheduled $study $planPin $inventoryPin 'data/lighter-trade-flow-tardis-20260901/sources.json' '5b37e7ffcf9af7341bb7d086274503056d1e2502d5c69b7c3febb59ea3fae022' "$study/2026-09-01-5m.json"
python -B research/audit_lighter_trade_flow_coverage.py scheduled $study $planPin $inventoryPin 'data/lighter-trade-flow-tardis-20261101/sources.json' '305c7855b26ff459e31df850af5dded5ee54f2cf89fdcc8d5eab6d2137c63ec6' "$study/2026-11-01-5m.json"
```

September report SHA-256 `1d335f82c5b293409e7323192ea99ebec1415230de4d96b4d955a39f30dcf1c0`. November report SHA-256 `3c44029df058e187bdaf8f115ad4f44cf400e357cd5d45004c53908bd2e914dd`. All eleven trade-audit tests passed on Windows with the pinned DuckDB dependency.

#### Raw trade continuity and price-only comparison

Six Tardis raw trade slices cover September 1 00:00–00:10 UTC, November 1 11:55–12:25 UTC and December 1 09:00–09:15 UTC. Eleven scheduled cutoffs include the previously identified November negative controls and their neighboring positive controls. Tardis returns exchange-native messages with local receipt timestamps and uses blank lines for disconnects. [Tardis raw API](https://docs.tardis.dev/api/http-api-reference) · [Lighter capture format](https://docs.tardis.dev/historical-data-details/lighter)

Process raw updates in receipt order using Lighter's existing public trade parser. Require observed updates throughout the previous 30 seconds and a maximum five-second silence within the interval and at its end. Discard snapshot history, deduplicate trade IDs and use exact base volume from ordinary trades with execution times no later than their receipts. A decision sees only receipts strictly before its cutoff. Apply an untimed disconnect marker when the next observed frame becomes available, and use the stale-receipt rule during silence. After a disconnect, resubscription, unsupported execution clock or a receipt gap, require a fresh full lookback. This gives a causal availability check. A short interruption with no timestamped marker can still escape the five-second silence rule. Full live stream completeness remains unproven.

The rule retained eight cutoffs and withheld the feature at 12:05, 12:10 and 12:15 UTC on November 1. The last raw receipts at those cutoffs were about 299, 599 and 899 seconds old, respectively. Coverage resumed by 12:20 UTC. The eight retained decisions counted 1,276 trades. All eight counts matched the independently pinned native and normalized trade comparison. A separate Python readback of the raw frames reproduced the exact buy and sell volume, all 11 continuity outcomes and both opportunity counts.

The price-only control reuses the existing 14-close rule with a fixed one-bar lag. The trade-flow variant keeps that decision only when the timely aggressive buy volume exceeds sell volume. Both use the same eight cutoffs when counting the comparison, and the control is also recorded for the three exclusions. Eighteen overlapping candle closes agreed exactly. Each rule counted one opportunity, at December 1 09:10 UTC. The targeted sample cannot establish incremental information, adequate trade count or after-cost performance. Before scoring, require representative development inputs, executable depth, frozen horizon and costs, and evidence against both the price and exposure-matched controls.

The previously pinned December 1 book replay supplied the same opportunity's reference state and the delayed state received 702.050 ms after the cutoff. Rational arithmetic and ALGORY's terminal matcher independently filled each isolated 0.015 BTC Standard IOC probe from the displayed book. Against the strictly prior midpoint of 60,979.8 USDC, the buy was 1.2627 bps adverse and the sell was 1.0331 bps favorable. Each was within 5 bps. The two isolated probes share a decision time and give no holding-period or round-trip evidence for this opportunity. The local `single-ioc-observation.json` receipt has SHA-256 `42291a6c4f5747e682fa9963ea8551d3647ab3aa423089a0cfc34363e6c5d1e2`.

```powershell
$root = 'data/btc-trade-continuity-20261206'
$rawPin = '11f18a3515411ea5a5c9070d68cb0795b49ad2e4d78df38d17ec5bb8367828b2'
$continuityPin = '75cef9274b5da634e45479b5c0083f82d00378ee765041db03289d37dd9b0bd7'
$early = 'data/btc-roadmap/btc-5m-20260830-20261128-sealed-034918/klines.json'
$late = 'data/btc-roadmap/btc-5m-20261128-20261205-week-development/klines.json'
bun scripts/btc-trade-continuity.ts verify $root $rawPin "$root/reproduced-continuity.json"
python -B research/screen_lighter_trade_flow_opportunities.py "$root/reproduced-continuity.json" $continuityPin $early '2ec8ff3ba133a22c4f66ed586df6daeff63228839d0e82d4c99ffed762c13b9a' $late '47861590e08cdd855f24d52bcc4e4e72fe8aaa4ef13c7e8028add58c6d53d593' "$root/reproduced-opportunities.json"
```

The paired count report SHA-256 is `f61e74665d35087e25301a05ba9c5f79306710da3dcb6ead3b54d80f620855e1`. Keep the byte-pinned raw slices and detailed outputs in ignored development storage.

#### Matched June–August trade and depth comparison

This follow-up uses June 1, July 1 and August 1, 2026 UTC, the same fixed dates as the earlier 861-decision execution envelope. It keeps the same lagged price rule and the 30-second buy-volume filter. Compare both rules on the same input rows. For liquidity, pair the 0.015 BTC buy probe at the decision with a separate sell probe 30 minutes later. Require each leg to fill at its own fixed delay and stay inside the declared adverse-cost band against that leg's candle open. Test 300, 700 and 1,500 ms, each at 2, 5 and 10 bps per leg. Keep missing inputs and exits outside the source day in the denominator.

The archived June–August AWS partitions have a null `public_market_index`. The study verifies the exact date and source file, selects `market_id=1`, and cross-checks the Tardis market-1 rows by trade ID, price, size, aggressor side and venue timestamp. The default rule for newer partitions still requires public market index 1. For each cutoff, count only corroborated ordinary trades executed during the lookback and received strictly before the cutoff. A five-second receipt-gap proxy uses the timestamps available before the cutoff. Tardis normalized files omit disconnect markers, so the proxy measures receipt coverage. [AWS Lighter Core data](https://registry.opendata.aws/aws-public-blockchain/) · [Tardis CSV semantics](https://docs.tardis.dev/downloadable-csv-files/api)

| UTC date | Price signals with common inputs | Filter kept | Filter removed | Kept with both endpoint probes inside the limit | Removed with both endpoint probes inside the limit |
| --- | ---: | ---: | ---: | ---: | ---: |
| June 1 | 26 | 10 | 16 | 7 | 9 |
| July 1 | 31 | 15 | 16 | 14 | 15 |
| August 1 | 35 | 19 | 16 | 13 | 12 |
| Total | 92 | 44 | 48 | 34 | 36 |

The last two columns use 700 ms and 5 bps. In all, 845 of 861 cutoffs had usable trade input and 831 had both price and trade inputs. The 34 kept endpoint pairs produce an upper bound of 26 nonoverlapping cycles, reserving each interval through its exit deadline. The price control's 70 pairs produce an upper bound of 47. The bounds for kept and removed cases can overlap. Continuous holding coverage, funding and realized fills remain open. The exercise did not evaluate returns or use a protected window.

A separate raw audit took each day's earliest kept and earliest removed case with both endpoint probes inside the base limit. Six one-minute websocket slices reproduced the exact counts, buy/sell quantities and filter decisions for all 1,745 trades in those lookbacks. Some June frames encode an empty liquidation list as null. Only the explicit legacy research replay normalizes that observed representation. The normal stream parser retains its original contract. A separate CSV and Parquet readback rebuilt all 861 decisions and checked all 2,583 endpoint scenarios against the pinned envelope.

```powershell
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
$root = 'data/btc-trade-flow-matched-202606-202608'
$candles = 'data/btc-roadmap/btc-5m-20260601-20260830-development/klines.json'
$envelope = 'data/tardis-btc-depth-envelope-20261205/report-pinned.json'
$plan = 'e4fd973f71e90876de268d6355e2278cc07a82d50c9d8e22d938e462e318ba98'
$native = 'e854fd82246a574aa2d13b1a94c8afb0ccab1e9e7bc997c6d684e8753b844a64'
$candle = '7790f0133a9a481604083956d88c540c7f7180bdbc8cf22912857990ed122286'
$execution = '19c4c269f97bba3ff2cdb76d7a3d6184c2875fe71307249fa95ab3cac768ed8e'
python -B research/screen_lighter_matched_trade_depth.py $root $plan $native $candles $candle $envelope $execution "$root/matched-opportunities.json" `
  --sample data/btc-trade-flow-tardis-20260601/sources.json c8f29070d86800785a07be77a94710cb42ea865f31c40e8c52a7405fb4c1c333 `
  --sample data/btc-trade-flow-tardis-20260701/sources.json d66fe61b164b0304bb600cf7091b800dc6146b08c08adf07f7833c2ad8dee842 `
  --sample data/btc-trade-flow-tardis-20260801/sources.json 47285b9d4306a39713b2b10a0f5e1481fca70124c44f3246ff159bf92bc3b6c1
$study = '9cb39a8e9124604c9bfef2fab100982364d0dfc22294335b5688ece7280df037'
$raw = 'data/btc-matched-trade-raw-20261206'
$slices = '2f1fc316e11b5fe3edfc31ec4fef7362745a0b41508916b98d7c9d37449cb05d'
bun scripts/btc-matched-trade-raw-check.ts verify $raw "$root/matched-opportunities.json" $study $slices "$raw/reproduced-report.json"
```

The raw audit report SHA-256 is `a9329903876e8479d490d7e242f87c8b750ce5ebe03f3f317c88b9f51f842dc4`. Retain the inventories, raw files and reports in their ignored directories.

The holding audit then scanned every normalized book receipt from the actual selected entry snapshot through the selected exit snapshot for all 70 base-case pairs. It verifies both endpoint ordinals and clocks, requires a publication age no greater than 1,500 ms, and measures the largest gap between admissible receipts. Only 35 paths met the proxy throughout the interval. That includes 17 of 34 kept paths and 18 of 36 removed paths. The longest kept gap was 4.240 seconds, and the longest removed gap was 12.332 seconds. Thirty-five paths had at least one long gap, and two of those also had publication clock violations. An independent SQL readback verified all 70 paths. Reserving each retained interval through its exit deadline leaves an upper bound of 13 nonoverlapping kept paths across the three dates. Normalized top-five rows update when displayed depth changes, so a long gap can reflect unchanged display or an interruption. The result warrants raw same-window replay before admitting any of these paths for scoring.

```powershell
python -B research/audit_lighter_matched_holds.py "$root/matched-opportunities.json" $study $envelope $execution 'data/tardis-btc-depth-envelope-20261205/sources.json' '75399f45581a53b4f2741ca94d342022abeff74abe12b40acf23c71329aeb3fa' "$root/holding-receipts.json"
```

The holding receipt report SHA-256 is `85597dd417c894f4bbaef2b3cf1dd11ad4ac0c49de08837c785283e7e33542c7`.

#### Rooted raw replay of the matched holds

Use the complete midnight through 04:01 UTC raw prefix of each of the three fixed dates. Include every base-case path with an exit decision no later than 04:00 UTC. The extra minute covers the final IOC deadline. This selects ten of the 70 paths by clock alone, including six kept and four discarded signals. The 75 slices retain 650,734,313 decoded bytes and 756,898 book messages.

Replay the complete raw prefix from its first subscription snapshot. At the frozen normalized endpoints, require a unique raw event with the same publication time, receipt time at microsecond resolution, and all five bid and ask levels. The two matching endpoints must belong to a single unbroken snapshot root under the existing 1,500 ms policy. All ten paths met those checks. Three had failed the normalized receipt proxy, two kept paths and one discarded path. The raw feed supplies the intermediate events needed to recover these paths. The August prefix also contains a disconnect and fresh snapshot. No path in this subset crosses that break. [Tardis raw feed format and disconnect markers](https://docs.tardis.dev/api/http-api-reference)

A second replay selected the first rooted raw quote at or after 700 ms and strictly before the 2,500 ms deadline, with publication strictly after each decision. At both legs it also required a fresh, strictly prior reference on the selected snapshot root. All 20 isolated Standard IOC probes filled the modeled 0.015 BTC within 5 bps of the respective candle open. One raw entry on June 1 arrived 51.865 ms before the normalized choice. The largest adverse leg cost was 1.368 bps. An independent integer-price replay reproduced all 20 matching holding endpoints and all 20 selected IOC legs, including exact quote micros and adverse costs. The exercise measures modeled execution at two isolated snapshots and raw continuity for these ten elapsed intervals.

```powershell
$rawHolds = 'data/btc-matched-raw-holdings-20261206'
$prior = 'data/btc-trade-flow-matched-202606-202608/holding-receipts.json'
$priorPin = '85597dd417c894f4bbaef2b3cf1dd11ad4ac0c49de08837c785283e7e33542c7'
$planPin = '94d636f05bf322d2aca6ae0bbe054188ce6da5faf95fcf499561dd57fa728728'
$inventoryPin = '2c6bee019133710d22a5d5c87fa80546d233fafd6bd859c478f26a187bb7cf3d'
$rawPin = '4a354a771ebad5c716c93c86e64c37e1b3e6aee3e8050717568ef7c90e6c78fb'
python -B research/audit_lighter_raw_holds.py verify $rawHolds $prior $priorPin $planPin $inventoryPin 'data/tardis-btc-depth-envelope-20261205/sources.json' "$rawHolds/report.json"
python -B research/probe_lighter_raw_holding_ioc.py $rawHolds $prior $priorPin $planPin $inventoryPin "$rawHolds/report.json" $rawPin $candles $candle $envelope $execution "$rawHolds/raw-ioc-witness.json"
```

The raw IOC report SHA-256 is `ef79de771de2a82ed0f7a504e9debf28efa568642e9c369e8390569c0893f081`. Both commands can verify and republish the exact bytes at the original local path. Keep the raw slices and manifests in ignored local storage.

#### Raw replay of all 70 holding paths

The larger audit keeps all 70 base-case paths and includes each dated raw prefix from midnight through the minute after its last exit. It retained 428 slices and 3,793,102,858 decoded bytes. Seventy-two exact slices were reusable from the early study. The original source receipts remain pinned and the two runs have separate plans and inventories.

The complete replay processed 4,464,634 raw book messages. Fifty-eight paths had both exact endpoint states on one unbroken raw root. This includes 28 kept and 30 discarded paths. Twenty-four paths rejected by the normalized proxy passed raw replay. One path that the normalized proxy accepted, July 1 from 17:25 to 17:55 UTC, had neither endpoint rooted on the raw tape.

Twelve paths remained unresolved, six kept and six discarded. Eight had neither exact endpoint on a valid root. Two had a rooted entry with no verified exit. Two had both endpoints on different snapshot roots. Retain all twelve in the denominator. The earlier normalized proxy is evidence about its own receipt cadence. The full raw check adds snapshot, sequence and clock evidence from the same provider's original messages.

```powershell
$full = 'data/btc-matched-full-raw-holdings-20261206'
$fullPlan = '7202f493399da40ea9c29a0b2c6b2780ff541946fc13c5bcb3ae100eabb3c743'
$fullInventory = '1591451eccbcd5e1421720f87198b928d0c2937901b3873b5430c3f72697a368'
$fullRaw = '4f7c636aa3c898a663c1f957a0e78f13f63a48e90d40321101c231ddd8779076'
python -B research/audit_lighter_raw_holds.py verify $full $prior $priorPin $fullPlan $fullInventory 'data/tardis-btc-depth-envelope-20261205/sources.json' "$full/report.json" --all-retained-holds
python -B research/probe_lighter_raw_holding_ioc.py $full $prior $priorPin $fullPlan $fullInventory "$full/report.json" $fullRaw $candles $candle $envelope $execution "$full/raw-ioc-witness.json" --all-retained-holds
```

The first eligible raw quotes at the frozen delay left 58 modeled pairs inside the 5 bps cap on both legs. The largest adverse leg cost among the 116 legs was 4.000 bps. Twelve selected raw quotes arrived 47.455–195.573 ms earlier than their normalized counterparts. Enforcing one occupied interval at a time through the exit deadline gives a ceiling of 21 kept opportunities and 37 price-control opportunities across the three dates. These are modeled feasibility ceilings. The 12 unresolved paths stay visible in both research and later admission.

The public funding join rebuilt the three sealed June–August funding bundles and five-minute candle inventory. Using actual modeled IOC receipt times and 0.015 BTC of long inventory, 26 of the 58 paths crossed a funding boundary. All 26 modeled cash flows were debits, with a largest debit of 13,123 quote micros. The terminal ledger independently reproduced each amount exactly. The join withholds cash flows for unresolved paths and rejects equal-time fills and funding. The published hourly schedule supplies the boundary clock. Account settlement, discount, ordering and finality evidence still require independent verification. [Lighter funding mechanism](https://docs.lighter.xyz/trading/funding)

```powershell
$rawIoc = '5cb500ae92a6217dd355627be1ba745e897adc56a9db2163bf814c6f1208e1c4'
$public = 'data/funding-evidence/stage-a-development-20260601-20260830/coverage.json'
$publicPin = '53963b51501e25d9bf5dc02ed6620719f51327cb0dd2c19fb398a908176e779e'
python -B research/audit_lighter_holding_funding.py "$full/raw-ioc-witness.json" $rawIoc $public $publicPin $candles "$full/funding-witness.json"
```

The complete funding witness SHA-256 is `9a2663da0fb8fecb0746a0b90d886f925ecf45ef31cd571ca0c0fabf170ab60b`. The early study report rebuilt byte for byte after separating the raw and normalized inventory pins. The full Python discovery run executed 105 tests, with 103 passing and two skipped. Retain the full raw inventory, partial early inventory and all witness reports in their ignored directories.

#### Complete signal denominator and pre-score decision

The 70-path replay started with modeled endpoint cost and liquidity filters. Those outcomes occur after the candidate's entry decision. An economic run cannot use them to select its starting set. The pre-score audit starts with all 861 frozen five-minute ticks, all 93 price signals, and the filter disposition for each signal. The disposition includes the one price signal with an unknown trade input. Late exits remain in the denominator across the sample's UTC boundaries.

Complete the three UTC source days from the existing raw inventory and seven additional public tail slices. The complete inventory retains 432 raw slices and 3,830,581,056 decoded bytes. For every original price signal, select the first eligible rooted quotes at the same 700 ms delay. The audit rechecks all 58 previously confirmed full raw pairs byte for byte at the leg level. It then schedules one modeled position at a time by original signal time. An unresolved entry or remaining inventory blocks later intents. An exit failure first preserves occupancy through the scheduled exit deadline, so that failure never frees an earlier cutoff. The price control and candidate follow fixed signal rules. The cost cap is a diagnostic applied after modeled execution. The three dates are separate observation blocks, each starting flat for this audit.

The first pass counted 58 complete full-size pairs, 15 unverified entries, two unverified exits, five broken holding roots, 12 partial cycles and one filled entry whose exit lies beyond the captured day. It reproduced the existing upper bounds of 21 nonoverlapping full-size opportunities for the candidate and 37 for the price control. The calendar and count checks use the established 90 UTC days and 25 closed cycles as planning floors for a later trial. The current three isolated days supply only one contiguous day and the candidate ceiling is below the cycle floor. Both requirements remain open, alongside unresolved intents, representative history and authenticated settlement.

```powershell
$denominator = 'data/btc-trade-flow-full-denominator-20261206'
$denominatorPlan = '705b08bd7fb6184592dbd22358f4996e8edaa23dfe25e9f3e91f0d26771df45b'
$denominatorSource = 'db7f5253dcecfd03b97482a9d07a9cf14b3705d846ca2d6ff65252ea130827c0'
$matched = 'data/btc-trade-flow-matched-202606-202608/matched-opportunities.json'
python -B research/audit_lighter_trade_flow_admission.py $denominator $prior $priorPin $denominatorPlan $denominatorSource $matched '9cb39a8e9124604c9bfef2fab100982364d0dfc22294335b5688ece7280df037' $candles $candle "$full/raw-ioc-witness.json" $rawIoc "$denominator/admission-audit.json"
```

The first-pass audit SHA-256 is `a83059f884dfbd1d3ccae1788d05345c7bfd780e0c121e07e0cee4feac5b7dec`. The decision is `park-before-scoring`. No holdout was reserved or opened.

The partial-fill replay uses the pinned market 1 precision and applies the captured 0.00007 BTC and 10 USDC order minimums as modeling assumptions. The sell requests only the BTC inventory actually acquired. Seven partial entries fully closed at their smaller size. Four partial exits left residual inventory, and one further partial entry lacked a verified exit. The 58 complete full-size pairs and the candidate ceiling of 21 still hold. Counting all statuses, 65 of 93 hypothetical paths closed at their modeled size. In chronological execution with this audit's occupancy and unresolved-intent rules, the candidate completed 13 full-size cost-bounded cycles and the price control completed 17.

**How many fit on one native root?** Of the 28 candidate and 58 control paths
with complete full-size fills inside the cost cap on both legs, at most **8
candidate** or **13 control** cycles fit on any one root. The table gives counts
as candidate/control; the two lanes are scheduled independently.

| UTC day | Nonoverlap ceilings by native root, in root-number order | Sum | Causal full-size closes |
| --- | --- | ---: | ---: |
| 2026-06-01 | 2/2, 1/2, 0/1 | 3/5 | 2/4 |
| 2026-07-01 | 8/10, 0/1, 0/0, 1/4 | 9/15 | 8/10 |
| 2026-08-01 | 1/2, 8/13, 0/0, 0/0, 0/0, 0/2 | 9/17 | 3/3 |
| **Across the three dates** | | **21/37** | **13/17** |

The 21/37 sums count separate roots and dates. Neither lane reaches the
25-cycle planning floor on one root. July root 1 and August root 2 tie for
the candidate maximum; August root 2 alone reaches the control maximum.
On that August root, the chronological audit completed only **2/1**: it
honors earlier intents, including partial fills, rather than selecting paths
after their exit costs are known. Causal counts use the original day-level
decision records without resetting inventory at a root change.

[Per-root receipt](../data/btc-trade-flow-full-denominator-20261206/native-root-opportunities.csv):
reproduce offline with
`python -B data/btc-trade-flow-full-denominator-20261206/native-root-opportunities.py`.
It checks both source hashes and both leg receipts against their shared native
root span. Within each root and lane, choosing the earliest scheduled exit
maximizes the number of intervals; a new decision must be strictly later than
the prior exit cutoff.

##### Same Tardis paths, cost measured against the strictly prior midpoint

Changing only the benchmark from each leg's candle open to its last fresh
midpoint strictly before that leg's cutoff changes **all 116 rounded leg costs
but none of the 58 complete-pair verdicts**. The 5 bps limit applies to signed
adverse cost on each leg separately. The candidate and price control still
have **21/37** nonoverlapping full-size cycles at most across the three dates;
only **13/17** completed in chronological order before unresolved intent.

| UTC day | Midpoint ceilings by native root (candidate/control) | Daily ceiling | Causal full-size closes | First unresolved intent, UTC (candidate / control) |
| --- | --- | ---: | ---: | --- |
| 2026-06-01 | 2/2, 1/2, 0/1 | 3/5 | 2/4 | 17:05 entry unverified / 16:35 exit unverified |
| 2026-07-01 | 8/10, 0/1, 0/0, 1/4 | 9/15 | 8/10 | 15:30 exit unverified / 15:30 exit unverified |
| 2026-08-01 | 1/2, 8/13, 0/0, 0/0, 0/0, 0/2 | 9/17 | 3/3 | 04:55 partial cycle / 03:25 partial cycle |

The stop time is the original **entry decision** for the unresolved intent,
including when the failure became known only at exit. Each lane starts flat
once per sampled day; a new snapshot root does not clear inventory. Partial
closes keep their place in that chronology but contribute no full-size cycle.
The ceiling instead schedules the 28/58 individually qualifying candidate/control
pairs by earliest exit, reserving the slot through its 2,500 ms exit window.
Neither lane reaches 25 on a single root (maxima **8/13**).

**Rounding and latency.** The historical fill oracle sums the displayed
fills before rounding buy cost up or sell proceeds down to a USDC micro,
with zero modeled fees. At the modeled precision, one 0.1 USDC price tick
times one 0.00001 BTC lot is exactly one micro. Both benchmark fields use
the same settled quote and filled size; this check does not rematch or
round a VWAP. Each signed cost is rounded to the nearest 0.001 bps. Only
a reported 5.000 bps could conceal an exact value on either side of the
inclusive limit. The nearest of the 116 complete-path legs was **4.125 bps**
against midpoint and **4.000 bps** against candle open. Both classifications
are unambiguous.

The receipt keeps the first eligible rooted book published after the cutoff
and received at least 700 ms later, strictly before 2,500 ms. Actual modeled
receipt offsets for these legs ranged from **700.0577 to 843.6981 ms**; the
benchmark change moved no fill or timestamp. These are capture-clock
offsets, not measured account latency. All 93 original signals remain in
the admission record; this comparison adds no execution or scoring evidence.

[Side-by-side per-root receipt](../data/btc-trade-flow-full-denominator-20261206/prior-midpoint-cycles.csv)
(SHA-256 `b23499caad587033947969267177fe0291c949cf30ecf54861297e1a343ae773`).
Reproduce offline with
`python -B data/btc-trade-flow-full-denominator-20261206/prior-midpoint-cycles.py`.
It verifies the pinned admission and native-root-span receipts, emits the CSV
on stdout and reports the stop times, rounding and latency checks on stderr.

The expanded public funding join reproduced 29 debits for those 65 paths, including three debits on smaller positions. The largest debit was 13,123 USDC micros. The terminal ledger reproduced all 29 amounts exactly. This checks published funding arithmetic on modeled fills. Historical market minimums and account-level fills and cash settlement remain open evidence requirements.

```powershell
$market = 'data/qualia-import-20261202/01-depth/data/lighter-market-1-metadata.json'
$marketPin = 'de2c25545a4bbf1cdda0d3c4801ffc710de943d9ae24d60a1caa904b4f337167'
$partialPin = '0f7e3ad7d2ef5d4b337a482425d21353d81adfeef768e672dccbf8aac1fd4070'
python -B research/audit_lighter_trade_flow_admission.py $denominator $prior $priorPin $denominatorPlan $denominatorSource $matched '9cb39a8e9124604c9bfef2fab100982364d0dfc22294335b5688ece7280df037' $candles $candle "$full/raw-ioc-witness.json" $rawIoc "$denominator/admission-with-partials.json" --market-metadata $market $marketPin
python -B research/audit_lighter_holding_funding.py "$denominator/admission-with-partials.json" $partialPin $public $publicPin $candles "$denominator/funding-witness.json"
```

The expanded funding witness SHA-256 is `11c5c51fc19b030e0238c424e6934d79a430429c3098ebfb6c80c3f468423634`. Keep both denominator reports, the raw inventory and the public funding witness together. Python discovery ran 112 tests and reported 110 passes and two skips. The calendar preflight lists routes for acquiring eligible evidence before revisiting admission. [Research calendar](BTC_RESEARCH_CALENDAR.md#december-6-registry-readback)

##### Inspect the pre-score audit in Research Lab

Open **Research Lab → BTC trade-flow feasibility**. The panel compares the chronological full-size closes and the retrospective ceiling for the trade-flow rule and price-only control. Select an original price signal by its sampled date and UTC time to inspect each policy's decision, the isolated modeled entry and exit sizes, and the modeled public funding amount. A missing or unresolved funding amount shows as Unknown.

The read-only `GET /api/research/btc-trade-flow` checks both retained JSON files against their independently pinned SHA-256 digests. It matches funding rows to the corresponding modeled path and actual replay receipt times, verifies the funding size and hourly boundary, and recomputes the signed amount using the terminal ledger. It also rederives the visible opportunity counts and sample limits. The response excludes raw book and account data. Missing or modified artifacts get a distinct state and a retry action. The evidence supplies a development feasibility decision and carries no scoring, order or release authority.

#### Native sequence and freshness diagnosis

The independent metadata check followed each provider's native sequence from
the retained hourly snapshot to the fixed exit. The input stays in observed
receipt order. The check preserves a separate record of observed nonce
adjacency when a gap or excess age invalidates the strict replay. Regressing
publication clocks, future publication and missing or contradictory nonces
still invalidate that sequence record.

| Scheduled exit UTC | Age breaches before exit | Receipt gaps before exit | Latest publication age at cutoff | Observed nonce chain reaches a fresh event |
| --- | ---: | ---: | ---: | --- |
| November 28 21:25 | 0 | 0 | 69.927 s | No |
| November 30 13:30 | 294 | 0 | 129 ms | Yes |
| December 1 09:10 | 112 | 1 | 151 ms | Yes |
| December 4 18:45 | 59 | 1 | 165 ms | Yes |

November 28's last prior event was already stale and the next receipt missed
the deadline. The other three exits had fresh prior updates with adjacent
native nonces. Earlier timing breaches had left them unrooted under the
strict replay. The diagnosis checks event metadata. Exact reconstructed
levels, independent same-nonce agreement and continuous qualification still
need their own checks. Any recovery rule needs validation against those
checks before it can change the original verdict.

```powershell
python -B research/audit_lighter_exit_nonces.py 'data/lighter-free-depth-week-20261128-20261204' $diag $diagPin "$root/nonce-clock-diagnostic.json"
```

The report SHA-256 is `e21ba89d0fcabb289a56635d93f2f09be97b1c655baeadc63647a49ea0cffebd`.

#### December 1 reconstructed depth compared with a strict independent tape

The diagnostic replay applied adjacent native deltas from the provider's
hourly snapshot while tracking freshness separately. It refused a future
publication, nonce discontinuity, invalid clock order, price-level change
without a nonce advance, and empty or crossed ladders. The independent Tardis
lane retained the original strict gates and reproduced all 655,679 messages
through one root.

Across the fixed ±2.5-second exit window, all 20 shared end nonces produced
the same exact top five prices and sizes. Both collectors had received 11 of
those states before the cutoff. The alternate provider's latest prior nonce
`29503149901` was among the matches and was fresh at the cutoff on both
clocks. The original strict alternate replay exposed zero states at the 20
shared nonces because its earlier time cutoff still applied.

This is exact quote-state corroboration at one excluded exit. The source
choice for the original weekly replay remains frozen. A prospective recovery
policy still needs representative independent corroboration, continuity
through the hold, and a fresh forward observation before use.

```powershell
$week = 'data/lighter-free-depth-week-20261128-20261204'
$independent = 'cd381202ffb6c3af24b1c475adf4c80b83fcb8d00d98ac4b9cd5a7826bad6785'
python -B research/verify_lighter_exit_reconstructed_depth.py $week $diag $diagPin 'data/tardis-btc-pilot-20261205/2026-12-01' "$week/ioc-feasibility/tardis-dec1-rooted-sources.json" $independent "$root/dec1-reconstructed-depth.json"
```

The result SHA-256 is `8691a359c6a8cfb20b9a4a7545f9b114e24b66e10d39ad7bd6bdb142054c773c`.

#### All four exit quotes and a second historical outage

The next diagnostic retains the original exit times. Select the last reference
received before the cutoff and the first freshly published quote received from
700 ms through the exclusive 2,500 ms deadline. Bind each rebuilt level set to
the exact native nonce, publication clock and receipt. Apply the same selection
to the strict replay and the diagnostic lane.

| Exit UTC | Strict reference and delayed quote | Reconstructed reference age at cutoff | Reconstructed delayed receipt after cutoff |
| --- | --- | ---: | ---: |
| November 28 21:25 | Unavailable | Unknown | Unknown |
| November 30 13:30 | Unavailable | 129 ms | 751.194 ms |
| December 1 09:10 | Unavailable | 151 ms | 739.235 ms |
| December 4 18:45 | Unavailable | 165 ms | 740.933 ms |

The December 1 reconstructed reference matches the independently retained
book at exactly the same nonce. The earliest delayed quote has a different
ending nonce from the independent tape's comparable states. Eight later
matched states were already inside both tapes' delayed windows. Keep the
first eligible receipt and its provenance as defined in the original policy.
The November 30 and December 4 rebuilt quote pairs still need independent
state evidence.

The separate November 1 comparison spans 12:00–12:24 UTC and keeps both
sources' clocks. During the alternate provider's longer 1,082.194-second
gap, Tardis obtained a fresh snapshot and replayed 3,290 strictly rooted
states before the alternate provider restarted. During the alternate
provider's next 33.195-second gap, Tardis replayed 636 strictly rooted
states. After both books had a valid root, all 243 shared strict states
matched exactly across the top five levels. These receipts show why an
independent capture can corroborate the book after a source-specific gap.
Use a new source-specific proof when the sources recover at different times.
[Tardis raw sample specification](https://docs.tardis.dev/api/http-api-reference)

```powershell
$nov = 'data/tardis-btc-depth-envelope-20261205/alternate-source-samples'
python -B research/verify_lighter_recovery_matrix.py $week $diag $diagPin $nov "$root/recovery-matrix.json"
```

The result SHA-256 is `a5a20871114aca92554d48ef34b1dfd8730a11dd16833d9facb98563c8f86785`.
Keep the two new `tardis-20261101-1203` and `tardis-20261101-1211` folders
alongside the original 12:00 and 12:16 source slices. The matrix records the
exact input pins, and the verifier checks them before replay. The 12:03 slice
contains provider absence markers and no market messages.

#### Recovery coverage across the full recorded week

The weekly diagnostic replayed all 69 strict clock and nonce exclusions from
the pinned 2,016-decision grid. It checked the raw bytes of each of the 20
affected hours. The original clock report supplies the frozen grid and
excluded cases. The verifier reproduces each receipt and cutoff from the
retained raw hour before rebuilding state.

| UTC date | Fresh on one rebuilt snapshot throughout the lookback | Both endpoints only | One or both endpoints still missing |
| --- | ---: | ---: | ---: |
| November 28 | 0 | 0 | 3 |
| November 29 | 6 | 1 | 2 |
| November 30 | 10 | 0 | 1 |
| December 1 | 19 | 0 | 0 |
| December 2 | 0 | 0 | 1 |
| December 3 | 1 | 2 | 1 |
| December 4 | 22 | 0 | 0 |
| Total | 58 | 3 | 8 |

All three endpoint-only decisions crossed a snapshot change and a receipt gap
of more than 17 seconds inside the 30-second lookback. Their rebuilt endpoints
cannot establish continuous observations. For the 58 cases, independently
corroborate the recovered snapshot state before changing any capture or scoring
rule. The original measured coverage remains 1,947 of 2,016 decisions. The
weekly diagnostic makes no claim about executions or the 30-minute holding path.

```powershell
$clock = '9c79af410d21cb92acc310401d59a3132b1dd2fb38770b96bb5f24531beb59da'
python -B research/verify_lighter_week_recovery.py $week "$week/clock-and-nonce-audit-v2.json" $clock "$root/weekly-recovery-coverage.json"
```

The result SHA-256 is `ba1fe456a587aad4741472ca25832bc9761d5d1d2cba02cc3416dacc7c8fd026`.
An independent readback checked the full inventory of missing decisions, the
causal endpoint times, and all seven daily category counts.

#### Full December 1 holding path across both archives

The fixed **08:40–09:10 UTC** comparison replays both providers in their own
receipt order. It checks the full book at the 09:00 hour boundary and retains
each provider's first qualifying reference and delayed quotes. It checks
whether the alternate provider's selected quote exists at the same nonce
on the independent tape and within the independent tape's own timing window.

- **State parity.** All 5,396 common ending nonces had identical top-five
  prices and sizes. The 08:00 file's rebuilt tail matched the 09:00 opening
  snapshot across the full book, publication time, and nonce. The boundary
  receipts were 16.958 ms apart.
- **Clock continuity.** Between the alternate provider's delayed entry and
  exit receipts, 204 of 35,509 observations exceeded the publication-age
  tolerance. There were two receipt gaps, 3.653 and 4.414 seconds. The
  independent tape carried the entire holding interval on one strict root.
  Its 35,380 observations had zero age breaches and zero receipt gaps over
  the limit. Its longest gap within the interval was 573.230 ms.
- **Selected quotes.** The alternate exit reference matched at the exact
  nonce and was independently available before the cutoff. The other three
  selected alternate quote nonces were absent from the independent tape.
  Preserve that tape's own selected quotes. Same-nonce matches elsewhere in
  the interval do not supply a changed selection or continuous alternate
  observations.

The execution evidence gate remains open. A subsequent development run must
qualify the chosen tape for the complete interval and keep its entry, exit and
mark provenance within that tape.

```powershell
$bookInventory = '4eb1ac52daabb02694efabdde95891d7d8392d952c2b266aa142528d6b11da53'
$independent = 'cd381202ffb6c3af24b1c475adf4c80b83fcb8d00d98ac4b9cd5a7826bad6785'
python -B research/verify_lighter_holding_sources.py $week $diag $diagPin $bookInventory 'data/tardis-btc-pilot-20261205/2026-12-01' "$week/ioc-feasibility/tardis-dec1-rooted-sources.json" $independent "$root/dec1-holding-source-reconciliation.json"
```

The reconciliation's SHA-256 is `31ab9909174cc0ced8e8c146766825f8e9f569a69496e70405e411d044afc106`.
`dec1-holding-independent-readback.json` has SHA-256
`be705ff895b12d2bf8c6d076c99c25c1962e7f0254b91285b1d0df12ed510a9a`.
The independent direct readback matched both full-book boundary states and
the raw receipt gaps, and reproduced the prior strict tape's selected endpoints.

Retain the source and checkpoints under
`data/lighter-free-depth-week-20261128-20261204`. The clock and nonce audit is
`clock-and-nonce-audit-v2.json` with SHA-256
`9c79af410d21cb92acc310401d59a3132b1dd2fb38770b96bb5f24531beb59da`.
The following commands reproduce the full-book replay, terminal verification,
and funding join. Independently compare each generated file to its pin before
reusing it. Set `PYTHONPATH` as in the three-day commands.

```powershell
$range = 'data/lighter-free-depth-week-20261128-20261204'
$output = "$range/ioc-feasibility"
$candles = 'data/btc-roadmap/btc-5m-20261128-20261205-week-development/klines.json'
$market = 'data/qualia-import-20261202/01-depth/data/lighter-market-1-metadata.json'
$clock = '9c79af410d21cb92acc310401d59a3132b1dd2fb38770b96bb5f24531beb59da'
$candlePin = '47861590e08cdd855f24d52bcc4e4e72fe8aaa4ef13c7e8028add58c6d53d593'
$opportunities = 'cf0d4d8ebf96e8d178d03e86c03d45b4fbcfaf7507218cc9a8fef07db00490ab'
$fee = '09d0abb373584d89817900efebad83f7e5a22341cb58ae1e3049e9c52566e3b7'
$plan = '6604f1180fa75532f8247d061626a1c1f15bba4af6870a4353bf332d4a5c3921'
$quotes = 'b1da291ab61a5e427aad1351057df9759cd7a0bdf230be1945a0be7aac0640c6'
$report = '01bd15dc5d744357841aedc2157177c2c2ec133214e5977b84cbb65b8ca2cddb'
$marketPin = 'de2c25545a4bbf1cdda0d3c4801ffc710de943d9ae24d60a1caa904b4f337167'
$funding = 'data/funding-evidence/lighter-btc-week-20261128-20261205'
$fundingPin = '0dc1dcedd1bfa39c58be532d5566407a0714163375214f2f9c2fdf36de6b7779'
$env:PYTHONPATH = (Resolve-Path 'data/btc-book-audit-duckdb').Path
python -B research/replay_lighter_depth_opportunities.py $range "$range/clock-and-nonce-audit-v2.json" $clock $candles $candlePin "$range/full-book-opportunities.json"
python -B research/replay_lighter_book_ioc_pairs.py $range $opportunities $candles research/lighter-btc-standard-fee.json $fee $output
bun scripts/verify-lighter-book-ioc-pairs.ts $output $plan $quotes $report $candles $market $marketPin
bun scripts/verify-lighter-ioc-funding-coverage.ts $output $plan $report $funding $fundingPin
```

The saved `funding-coverage.json` SHA-256 is
`3bdf7f9959ce60469c57fba648c0c273b08defae86ad917b60f76342939da81e`.
The separate public mark check corroborates three sampled amounts.
[Funding sample verification](BTC_STAGE_A.md#independent-weekly-funding-mark-samples)

The [native snapshot replay of the three full Tardis days](BTC_RESEARCH_CALENDAR.md#native-receipt-spans-on-the-three-tardis-sample-days) reproduced all daily raw replay counters. The longest single root lasted 16:29:27.070192500 on August 1. None of these isolated dates supplies the required 25-hour interval.

## Economic accounting rehearsal

The separate accounting kernel converts admitted modeled fills into cash,
held inventory and daily equity points. It accounts for exact gross quote,
fees and both externally bounded funding scenarios. Funding is applied to
the position present at each hourly boundary. When a position spans a daily
boundary, the daily mark must have arrived strictly before that boundary and
meet the archive freshness limit. Unresolved entries, missing exits, residual
inventory, broken holding continuity and missing marks withhold the entire
statistics payload. A deficient leg can never be silently dropped from a
cash or price-control comparison.
Known partial cycles still change the cash and equity series. Only a fully
closed 0.015 BTC cycle counts against the diagnostic's full-size sample floor.

The current supported command runs a fixed synthetic fixture with 90 days
and 30 modeled round trips per policy. It exercises the real paired
statistics worker and its exact result binding. The wire field named
`fundedHold` carries the lagged price-control equity series in this
rehearsal. A real study must register its exact benchmark and exposure policy
before scoring. The fixture supplies no authority to admit a real trial.

```powershell
$env:ALGORY_RESEARCH_PYTHON = (Resolve-Path 'data/btc-statistics-test-env/Scripts/python.exe').Path
bun scripts/rehearse-btc-book-ioc-economics.ts
```

The verified synthetic statistics request SHA-256 is
`ab0a660c618596bdb0ac9eb01285fa08319a189061c00cc1c383b459e61bd823`.
