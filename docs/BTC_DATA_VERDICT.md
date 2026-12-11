# BTC data verdict

December 4, 2026. Lighter BTC perpetual market 1 has verified screening data, a passing 24-hour feed observation and an independently verified exact hour of book and stats coverage. The qualified execution-evidence span for a prospective trial is **none**. Account-level funding settlement remains uncorroborated. [BTC roadmap](BTC_ROADMAP.md)

| Evidence | Observed window and integrity | Permitted use |
| --- | --- | --- |
| Lighter 5-minute candles | `[2026-08-30 00:00, 2026-11-28 00:00)` UTC. 52 raw pages rechecked, 25,920 contiguous candles, zero missing buckets. Bundle `f85e19440c20fde31e565b33811b3e7ed3eb9e50350cdbf79655097d726ef2e1`. | Historical screening. |
| Local archive re-audit | November 11 13:09:54.560 through December 1 10:27:10.991 UTC. 65.92 covered hours across disjoint periods, 865 book-and-stats gaps, two complete UTC hours, 108 longest continuous minutes. Audit `3bff80256cfe3e0711b27f3aba8ab451324a0f84440e5c0331d863a527c623a4`. | Tape inventory and offline execution checks. |
| Azure feed observation | December 1–2, 24 hours, 99.6532% healthy, zero sequence gaps and recording failures. Independent inspection passed. | Feed acceptance. [Report](CLOUD_ACCEPTANCE.md#azure-student-subscription) |
| Azure December 4 exact-hour probe | 09:00–10:00 UTC. Independent disk replay matched 96,260 accepted frames across 49 captures. Zero disconnects, stale events, sequence gaps, recording failures and book-plus-stats coverage gaps. Peak clock divergence 0.584 ms. | Continuous depth for this hour. The separate 25-hour attempt failed continuity despite replaying all 2,531,196 accepted frames. [Pinned replay](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment) |
| Windows exact-hour probe | Target December 2 15:00–16:00 UTC. The process ended at 14:31:38 UTC, before the target. Independent disk replay matched all 31,414 accepted frames from 17 captures. Two stats gaps were retained and the longest continuous run held 18 complete minutes. Audit `38498feee55a759ef89db3afa37532549047b67c549643c917df58f320821418`. | Recorder and clock diagnostics. |
| Windows exact-hour continuity retry | Target December 2 19:00–20:00 UTC. Ran through the entire target. Replay matched 151,179 accepted frames across 78 captures. One reconnect split the target window near 00:56:31 IST on December 3. Eight book-and-stats gaps across the whole run totaled 47.127 seconds. No complete UTC hour qualified. Audit `95dbc4b248a04963580d339568f90092e5f4e093a803398450b53e93cda27240`. | Feed continuity diagnostics. |
| Windows December 3 exact-hour retry | Target December 3 00:00–01:00 UTC. Ran through the entire target and ended at 06:30:19 IST with a failed continuity verdict. The watchdog independently replayed all 142,785 accepted frames. Twelve stale disconnects, zero sequence gaps and zero recording failures across the full run. Eleven book-and-stats coverage gaps totaled 81.763 seconds, with a maximum of 13.911 seconds. No complete UTC hour qualified. Audit `6828f4a68af6c5794f483ed422e4bef5c994978e7e71a97b4a271683095e31ff`. | Feed continuity diagnostics. |
| Public funding | December 2 refresh reproduced 25 matched public-pool events from 12 hash-verified files. The venue trade page was truncated. | Candidate public funding arithmetic. [Funding evidence](LIGHTER_FUNDING_EVIDENCE.md#btc-public-pool-follow-up-on-2026-12-02) |

### December 9 evidence update

The [local archive inventory](BTC_RESEARCH_CALENDAR.md#december-9-archive-extension) spans 11 consecutive unused dates. Of 864 fixed cutoffs on December 6-8, 843 passed the clock and native sequence checks. Separately, [December 5 full-book replay](BTC_RESEARCH_CALENDAR.md#december-5-full-development-day-full-book-replay) covered 287/288 scheduled cutoffs; the sole refusal was at 09:50 UTC. The [funding receipt](LIGHTER_FUNDING_EVIDENCE.md#december-9-public-funding-continuity) covers 285 consecutive public hourly boundaries. The [06:00 UTC native candle run](PAPER_PARITY.md#december-9-pending-rollover-readback) ended before obtaining a target hour. No prospective execution span qualifies on these results.

## Clock diagnosis

The failed probe persisted raw wall and monotonic timestamps. The relative offset decreased gradually from zero to approximately −999 ms at the last frame over 20 minutes and 13 seconds. The recorder observed its 1,000 ms cutoff immediately afterwards. No clock step is apparent in those retained frames. The two market-stats reconnects produced 15.601 seconds of book-and-stats gaps, including a 7.836-second maximum. The clock guard remains in force. New captures record the exact cutoff sample alongside the latest and largest observed divergence. Evidence for the previous failure remains in `data/btc-archive-probes/3e2978df-10f9-4290-87f5-aff490c9deb3`.

A follow-up live smoke on December 2 independently replayed 1,391 of 1,391 accepted frames and measured 4.44 ms peak wall/monotonic divergence over 60 seconds. The overnight retry `1babc9cf-9ed6-4994-937e-95202ecba838` ended at 01:30:18 IST on December 3. Peak divergence was 550.02 ms, below the 1,000 ms cutoff. Its failed verdict came from feed continuity. The December 3 follow-up `fdc80627-4162-4bc0-9ff7-2dfd005a9f33` also failed continuity, with 290.06 ms peak divergence and no clock cutoff. [Recorder checks](DATA_ENGINE.md#isolated-live-btc-recorder-and-disk-verification)

The retained target window contains 3,246 market-stats frames. Around the reconnect, the adjacent stats frames arrived 7,662 ms apart and their venue publication timestamps were 7,666 ms apart. The capture close reason was `Stale market stats: snapshot required`. The elapsed publication gap was already above the recorder's five-second freshness limit. These records show where continuity broke without establishing how many intermediate stats updates, if any, the venue published.

For the December 3 follow-up, the raw capture manifests record 12 `Stale market stats: snapshot required` closes, nine within the target hour. At each close, the last accepted stats publication timestamp was 5.019–5.776 seconds old. In five cases, the elapsed local wall time since the last stats frame was still below five seconds. There were 88–111 accepted order-book frames between the last stats frame and each close. The local process was still recording book updates during every stats lapse. An independent, simultaneous capture is needed to tell whether intermediate stats reached another client.

To reproduce those counts, inspect `archive/*/*.json` in the pinned retry directory and exclude `*.manifest.json` sidecars. For each matching capture close, locate the last `market_stats:1` frame at or before `manifest.endedMs` by `clock.wall`. Compare the close time with the raw frame's `timestamp` and its `clock.wall`, then count `order_book:1` frames received between that observation and the close.

During the overnight retry, the recorder's wall/monotonic difference decreased from −220.1 to −241.2 ms over 80.4 seconds around midnight IST, about −263 ppm. A read-only Windows rate check in that interval independently reported a programmed adjustment of 156,208 ticks per normal 156,250, or −268.8 ppm. Windows later reported −224 ppm. The measured Windows rate accounts for the observed drift during that interval. The retained frames from the earlier failed probe show a different rate and have no contemporaneous OS adjustment samples. A separate five-sample NTP comparison at 23:53 IST measured offsets with absolute values of 23–30 ms. That comparison is short and cannot establish UTC accuracy throughout either run. [Windows time adjustment API](https://learn.microsoft.com/en-us/windows/win32/api/sysinfoapi/nf-sysinfoapi-getsystemtimeadjustment)

The packaged `scripts/inspect-windows-clock-slew.ps1` reproduced the native observation without changing Windows time settings. Its December 3 diagnostic is `data/windows-clock-slew-20261203-000221.json`, SHA-256 `468f2c85357d8da694bfcdf3cb5277bcaef9b7de9d39335e40ccb1e41afe917e`. The recorder still evaluates the original 1,000 ms cutoff and all continuity checks.

## December 3 paired Windows and Azure diagnostic

Both hosts ran the same public BTC diagnostic for five minutes from approximately 22:06:58 IST. Their report start timestamps were 314 ms apart. Each received all three expected channels with zero identity mismatches, zero book sequence breaks and zero arrival or publication gaps above five seconds. The longest market-specific stats publication gap was 4.037 seconds on Windows and 3.009 seconds on Azure. This sample does not establish the cause of the earlier stale disconnects or qualify a full hour.

The exact reports are retained in `data/roadmap-operator-kit`. Windows `btc-feed-windows-1796315818.json` has SHA-256 `0a3fa5a0a521d69156a327a3bf3b83ad8f59cf732cbd2a24fdf7dfa09348d1a5`. Azure `btc-feed-azure-1796315818.json` has SHA-256 `e2a88fbdcfd0439a6cfd1e30b397b363ee8d706e74a45deaa69183266b55aff5`, reproduced after transfer. A separate preflight smoke replayed all 1,553 accepted frames and recorded one stale reconnect. It is not a continuity pass.

The Windows exact-hour retry `c361bbca-c31f-46b5-8551-db9d3c2acd2d` targeted 22:30–23:30 IST and finalized at 22:45:54 IST with a failed verdict. The clock guard observed +1,000.766 ms against its 1,000 ms limit. Fresh replay matched all 47,585 accepted frames and the captured audit digest. There were three stale disconnects, three coverage gaps totaling 22.829 seconds, zero sequence gaps, and zero recording failures. The [watchdog procedure](DATA_ENGINE.md#local-archive-watchdog) reads the final retained state in `data/btc-archive-watch-c361bbca/current.json`.

The December 4 raw inspection sorted the retained frames by monotonic receipt. Relative wall-minus-monotonic differences at five-minute increments were 0, −322, −439, −316, +8, +472 and +945 ms. The largest adjacent change was 2.76 ms. This shows a gradual, changing drift during the retained run. There is no contemporaneous native clock adjustment record that identifies its cause. A separate December 4 readback reported a programmed −537.6 ppm adjustment, so an externally synchronized Windows clock can still be slewing. Preserve the cutoff and use the Linux Chrony host for the next exact-hour capture.

The existing Ubuntu WSL clock selected `PHC0`, a host-provided reference whose format the current clock verifier refuses. Moving the run to that environment would need fresh compatible clock evidence. The approved Azure guest already has the network Chrony setup used for the feed pass.

## Displayed spread and depth at size

The independently replayed December 2 tape contained 1,211 complete UTC seconds with book observations and two complete seconds without one inside the measured range. Use the last received book in each sampled second, with no carry across missing seconds. The best bid–ask spread was 0.572 bps at the median, 1.043 bps at p95 and 1.296 bps at p99. Using five levels per side and the existing IOC price guard, the following describes visible depth and one-way cost from midpoint, conditional on sufficient displayed size.

| Hypothetical order | Buy with sufficient depth | Sell with sufficient depth | Buy p95 | Sell p95 |
| --- | ---: | ---: | ---: | ---: |
| 0.01 BTC | 1,203 / 1,211 | 1,203 / 1,211 | 0.632 bps | 0.632 bps |
| 0.015 BTC | 1,203 / 1,211 | 1,203 / 1,211 | 0.640 bps | 0.644 bps |
| 0.05 BTC | 1,189 / 1,211 | 1,180 / 1,211 | 0.657 bps | 0.689 bps |

The sizing grid is diagnostic. The capture metadata records five size decimals and one price decimal. The calculation is a static snapshot walk before fees, network and venue delay, competition for liquidity, price impact, and funding. It produces no orders, fills, strategy results, or qualification. A second containing a book update can still overlap a stats gap. The failed hour verdict and both stats gaps stand.

To reproduce after the probe inspector confirms its pinned status hash and matches its tape, run the depth projection using the observed interval `[2026-12-02T14:11:20.993Z, 2026-12-02T14:31:34.144Z)`:

```powershell
bun run scripts/extract-btc-depth.ts --archive data/btc-archive-probes/3e2978df-10f9-4290-87f5-aff490c9deb3/archive --from-ms 1796220680993 --to-ms 1796221894144 --price-decimals 1 --size-decimals 5 --levels 5 --max-observations 50000 --displayed-cost-sizes '0.01,0.015,0.05'
```

The projection digest is `fe709886daadb934c725679e7ac47b77c424c64a7212aff17188fa6857fa1840`. Its source audit has no target-window filter and has digest `2778421377aa4a227ccf98f4cf4cae43db115d61c4b68107058992c8b84a0171`.

The evening retry adds a diagnostic of 1,840 observed book seconds and three unsampled seconds. The median spread was 0.516 bps and p95 was 1.148 bps. At 0.015 BTC, the full displayed quantity was available on each side in 1,823 of 1,840 samples. At 0.05 BTC that fell to 1,758 buy samples and 1,744 sell samples, with conditional p95 costs of 0.904 and 0.852 bps. The clock-cutoff verdict still limits these figures to displayed depth. Preserve `data/roadmap-operator-kit/dec3-evening-replay-displayed-cost.json`, projection SHA-256 `a55f64b4452d4adf1cf21ee7c8bd076f9fd364ff1079ad029a881c20031c4ff9`.

Three full public Tardis days added 3,385,387 normalized snapshots and 861 fixed probes, with the terminal matcher verifying 15,408 modeled fills. The 0.015 BTC full-fill p95 was 1.212 bps for buys and 1.015 bps for sells against the candle open at 300 ms. That case still had 109 scheduled orders with partial size or unavailable evidence. At 1,500 ms twelve full fills exceeded 5 bps. These are development measurements. Continuous qualification, account routing and reconciled fills remain separate gates. [Execution-cost envelope](BTC_EXECUTION_COST_ENVELOPE.md)

## Research Lab catalog

Open **BTC dataset evidence** in Research Lab. Its read-only endpoint displays source, market, cadence, observed span, gaps, target bounds where applicable, qualification, and digest. It checks the catalog's fixed SHA-256 anchors against retained manifests and reports. Probe rows independently pin the final status and disk audit, then reconcile their audit identifiers. Missing files and changed bytes have separate states. The catalog itself reads no raw candles or market frames. Run the linked CLI verifiers when qualifying those sources. The endpoint exposes summaries and hashes without local paths, uploads, scoring, or order authority.

The **BTC December 4 Azure exact-hour pass** row reads the verified local copies of the status and audit. It records one complete UTC hour, 64 continuous minutes including warmup, and zero book-plus-stats gaps. The narrower exact target is displayed separately. [Evidence custody](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)

The recorded screening span and lack of a qualified execution span satisfy the written-verdict milestone. A real prospective trial still requires a preregistered window with qualified depth, independently corroborated account settlement, and the frozen protocol and risk limits. [Capture continuity and replay](DATA_ENGINE.md#capture-continuity-check) · [Holdout protocol](RESEARCH_TRIALS.md)

The long-window verifier reproduced the overnight failed verdict under pinned index `0b0d65ec25185af9f8b25416da42e2654796eb568ea70de98f91e09d69cdcb70`. Its result digest is `41cc043a2b266c659a7c6a52d130282cb2c400b57e14e74688c952a3bf4cb220`. A separate 25-hour rolled fixture passed the same verifier. [Extended recorder verification](DATA_ENGINE.md#extended-btc-continuity)

### BTC evidence replay

Open **Research Lab → BTC evidence replay** and choose a UTC date from November 28 through December 4, 2026. Select a chart marker or its decision-list entry for the original exclusion and reconstructed quote details. **Inspect Dec 1 hold** opens the two-source comparison at 09:10 UTC. The dashboard shows the official 1,947 covered decisions out of 2,016, the 69 original exclusions, 58 recovery candidates, and four missing exits. The Dec 1 view shows 5,396 matched book states, two alternate-tape receipt gaps, and 204 publication-age breaches. The independent tape kept one snapshot root throughout the hold. These are development diagnostics. Execution qualification still requires independent point-in-time evidence and settlement. [Weekly coverage and holding comparison](BTC_BOOK_IOC_FEASIBILITY.md#full-december-1-holding-path-across-both-archives)

The read-only `GET /api/research/btc-replay` verifies these four local inputs before displaying figures. Copy the retained files under the same `data/` paths when moving to another checkout. The panel distinguishes missing files from failed verification and can retry either state. With the crosshair off the chart, the price readout shows the latest retained candle on the selected date. Over an empty five-minute bucket it shows that bucket's UTC time and `No retained candle`, without prices. Candle gaps remain blank, and the decision list preserves exclusions without a matching bar, including a UTC midnight decision at the end of the preceding day's coverage window.

| Retained input under `data/` | SHA-256 |
| --- | --- |
| `btc-roadmap/btc-5m-20261128-20261205-week-development/klines.json` | `47861590e08cdd855f24d52bcc4e4e72fe8aaa4ef13c7e8028add58c6d53d593` |
| `lighter-exit-trade-activity-20261205/weekly-recovery-coverage.json` | `ba1fe456a587aad4741472ca25832bc9761d5d1d2cba02cc3416dacc7c8fd026` |
| `lighter-exit-trade-activity-20261205/recovery-matrix.json` | `a5a20871114aca92554d48ef34b1dfd8730a11dd16833d9facb98563c8f86785` |
| `lighter-exit-trade-activity-20261205/dec1-holding-source-reconciliation.json` | `31ab9909174cc0ced8e8c146766825f8e9f569a69496e70405e411d044afc106` |

The production chart loads TradingView Lightweight Charts 5.2.1 from the local build on demand. The standalone upstream ESM has SHA-256 `1bb1ee79f9d4dd17261b53d930f7a8995748276f80e7ba0e24412b5068062f5f`. It came from the npm tarball with integrity `sha512-IVwoK1RLFiLPubaKIjNbtjWLnpPMqiABSrTay6whmNa8L1+19292VtHJ+BWyPUuLCwF0tcQlhEWd1CLB2a1nsQ==`. The build carries the attribution, the Apache license, and the bundled fancy-canvas MIT license. The acceptance observer's dependency lock retains its published bytes. [Lightweight Charts 5.2 documentation](https://tradingview.github.io/lightweight-charts/docs/5.2) · [Tagged canvas license](https://raw.githubusercontent.com/tradingview/fancy-canvas/2.1.0/LICENSE)

## Publication and evidence custody

A fresh checkout contains the exact-byte status records, audit reports and manifest needed by the eight Research Lab dataset entries, including the failed Windows probes and the passed Azure hour. The catalog checks the pinned SHA-256 values as it reads each record. Git preserves the original line endings. These derived records report verification and coverage. The raw market streams and complete replay inputs remain on their collecting hosts.

- [Azure exact-hour status and replay audit](../data/verified-evidence/roadmap-operator-kit/azure-hour-ad59441a)
- [Frozen Azure recorder and inspector source package](../data/verified-evidence/packages/algory-btc-archive-source.tgz)
- [Azure 24-hour feed acceptance observation](../data/verified-evidence/observations/azure-feed-acceptance-3a681b9a.json)
- [December 4 funding history manifest](../data/verified-evidence/observations/funding-history-20261204-manifest.json) and [public-pool verification receipt](../data/verified-evidence/observations/funding-public-pool-20261204-verification.json)
