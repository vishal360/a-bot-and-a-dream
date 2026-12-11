# Funding evidence gate — reviewed 2026-10-13

This records authoritative statements separately from simulator policy. It does not
authorize autonomous paper orders or live signing.

## Official source findings

1. [Funding](https://docs.lighter.xyz/trading/funding.md):
   “Funding payments occur at each hour mark.” Positive rates mean longs pay shorts;
   negative rates mean shorts pay longs. The formula is `-position * index * fundingRate`;
   positive payment is credited and negative payment is charged. The `/8` in rate
   calculation does **not** make settlement eight-hourly. These claims support the
   simulator's hourly cadence and signed economics.
2. [fundings OpenAPI](https://docs.lighter.xyz/api/funding/fundings.md): maximum
   750 records; resolutions `1h`/`1d`; timestamp int64 (example `1640995200`), strings
   `value`, `rate`, `direction`. The schema has no descriptions establishing exact
   value units, direction meaning, accrual-window labeling, revision/finality or
   position eligibility. Examples are not a settlement-order specification.
3. [positionFunding](https://docs.lighter.xyz/api/account/positionfunding.md):
   account funding records expose timestamp, funding ID, change, discount, rate,
   position size and side. Authorization is required for main/sub-account indexes;
   public pools may omit it. This is a possible **read-only** corroboration source,
   not permission to request credentials or create venue positions.
4. [Timestamps](https://docs.lighter.xyz/developers/reference/timestamps.md): WebSocket envelope
   timestamps are API-server publication time in ms; trade block time is ms and
   transaction execution time is microseconds. Ordering counters have explicit
   scopes, and cross-clock subtraction is not a latency proof. These rules do not
   establish a common funding/fill ordering at an hour boundary.
5. [Liquidations & LLP](https://docs.lighter.xyz/trading/liquidations-and-llp-insurance-fund.md):
   partial liquidation uses full-position IOC **limit** orders at zero prices,
   with up to 1% fee when execution improves on zero price. Full liquidation may
   transfer positions to LLP, otherwise ADL. Our visible-depth IOC and fixed 1%
   executed-notional surcharge remain explicitly approximate, not those venue rules.

## Evidence gathered and limits

The isolated 60-second BTC/ETH mainnet feed run reports `samplePassed=true`, rooted
replay, 2,036 accepted frames and 255 trade frames, with zero faults. The local report
is `data/acceptance/c7e35fa9-f5ea-4bb2-9e71-ee2d0418bc2e/report.json`.
It reports `sustainedFeedAccepted=false`, `automationAuthorized=false` and
`executionEnabled=false`. Its local start/end timestamps are 2026-10-12
21:40:36–21:41:37 UTC; the machine's clock is not certified by this sample.

`bun run scripts/observe-lighter-funding.ts` is a bounded public-only observation
tool. It discovers active BTC/ETH identities, saves source URLs, metadata, observed
times, parsed response JSON and SHA-256 hashes under ignored
`data/funding-evidence/<uuid>/`, and compares two recent-history responses two seconds
apart. Unchanged rows mean only **unchanged during that sample**, never “final”.
The tool has no Paper/Store, credentials, account requests, fills or readiness writes.

The first run completed successfully: both BTC/ETH recent hourly-history responses
were unchanged across the two-second comparison. Evidence is saved locally at
`data/funding-evidence/a2499ca7-4fbc-4519-b928-624dd8a31ff4/report.json`.
Eligibility, ordering and finality flags remain false. A two-second unchanged
comparison does not satisfy any of those unresolved requirements.

## Public-pool corroboration increment

The [publicPoolsMetadata](https://docs.lighter.xyz/api/account/publicpoolsmetadata.md)
endpoint allows public discovery without an account filter/authentication. The
[positionFunding](https://docs.lighter.xyz/api/account/positionfunding.md) and
[trades](https://docs.lighter.xyz/api/orders/trades.md) references explicitly
permit public-pool reads without main/sub-account authorization. The canonical
funding Markdown source is now `https://docs.lighter.xyz/trading/funding.md`.

From `C:/Users/Awperation/.cline/data/workspaces/chat/trading-terminal`:

```powershell
bun run scripts/corroborate-lighter-funding.ts
bun run scripts/corroborate-lighter-funding.ts --symbol BTC
```

This collector discovers a public protocol pool and unique active BTC/ETH perpetual
identities, captures at most two 50-row account-funding pages over a 24-hour window,
two public history responses, a **current** account snapshot and one bounded recent
trade page. It saves exact response bytes, URLs, local request/receive times and
SHA-256 hashes, plus official document snapshots, under ignored
`data/funding-evidence/<uuid>/`. Redirects, malformed/unsafe identities, overlapping
funding pages and responses larger than 4 MiB fail closed. No account/auth flags,
credentials, operator database, Paper imports, venue submissions or readiness writes.

The comparison is explicitly a hypothesis: equal timestamp labels, `value` treated
as quote per base unit, `direction` treated as the paying side, and signed account
`rate * 100` compared with the signed public rate magnitude. Exact integer arithmetic
uses a predeclared tolerance of one micro quote unit plus position size times `1e-8`.
That accommodates public-value precision; it is **not** a venue rounding contract.
Nonzero discounts remain unmodeled; a missing public hour is not shifted to another
timestamp. A matching amount does not prove timestamp semantics, boundary eligibility,
execution ordering, fee-tier conformance, amendment/finality or overnight marks.
All verification/authorization flags remain false regardless of comparison results.

The account snapshot is not historical boundary evidence. Recent trades may be
truncated and do not prove complete holdings. Funding IDs are retained, but their
scope and relation to fill transaction sequences are not inferred.

### BTC public-pool observation on 2026-11-29

The old API documentation domain redirects endpoint paths to a generic index.
The collector now uses the current direct official Markdown URLs and continues
to reject redirects. The BTC-only run returned 25 public-pool funding events for
market 1. All 25 matched the stated amount and rate interpretation within the
declared tolerance, with zero missing matched public hours. All 12 retained source
artifacts were rehashed and checked against their recorded sizes. The local report
`data/funding-evidence/23c7682f-5297-4028-b5cd-802ed694f257/report.json` has
SHA-256 `b5c664db49234e7f72ec3f0304b25c8e64f22112754da845c0d654dc4b5e151a`.
The recent-trade page was truncated. Operator-account fees and settlement,
timestamp-boundary eligibility, rounding and finality remain unverified.

### BTC public-pool follow-up on 2026-12-02

The same read-only BTC collector returned 25 candidate-consistent events and
zero missing matched public hours. All 12 source artifacts were checked again
against their exact sizes and hashes. The recent-trade page was still truncated,
so account position eligibility at a funding boundary remains unresolved.
Report `data/funding-evidence/c7b5e44b-6d29-4e20-9943-32fb23a4ab37/report.json`
has SHA-256 `303fae5f70b330f97ccb1c0ff57ae324d732d11f32504ba74e372437df746dcf`.

Use `bun scripts/inspect-lighter-funding-evidence.ts <BTC-bundle-directory>` to
check retained files and recompute the candidate comparison without network
access. Pass `--expect-report-sha256` with a separately pinned digest when one
is available. The inspector checks market and pool identity, request windows,
cursor continuity, duplicate funding IDs, exact artifact sizes and hashes, and
the recomputed comparison rows. It cannot authenticate how the inputs were
originally obtained or establish venue settlement semantics.

The venue's published regular-order taker schedule gives a starting point for
future scenario costs. Standard lists 0 bps and 300 ms, Plus lists 0.5 bps and
300 ms, and Premium/Advanced with zero staked LIT lists 2.8 bps and 140 ms.
These are published tier parameters as checked on 2026-11-29. The operator tier,
effective fees and end-to-end order latency still need evidence. Spread, depth
and slippage must be measured at the size in the preregistration.
[Lighter trading fees](https://docs.lighter.xyz/trading/trading-fees.md)

## Still required before promotion

- Official clarification or transaction/account-level evidence connecting a public
  history timestamp to its settlement boundary, not just the accrual interval.
- Boundary eligibility and ordering: before/at/after fills for both sides, reductions
  and close/reopen, with funding IDs, sequence/execution times and position snapshots.
- Finality/amendment contract or a declared revision policy. Repeated public samples
  across boundaries and longer windows can detect changes, not prove immutability.
- Account funding amount reconciliation, including discount/rounding policy and the
  public `value` units/direction interpretation. No guessed account data.
- Verified overnight UTC marks, durable transfer provenance if transfers are offered,
  24-hour healthy observation and disconnect/restart/storage-failure drills.

Until these are resolved, keep the one-hour delay and strict pre-timestamp holdings
as disclosed **simulator assumptions**, keep liquidation approximate and keep agents
and live execution disabled. No gate was automatically promoted by this review.

## Sealed public history for BTC input lineage

Use `--bundle` instead of `--out` to retain the exact public response, the normalized replay history, and their manifest in a new directory. `--out` still writes the original standalone replay file. The bundle manifest is published last. An incomplete directory cannot pass offline verification.

```powershell
bun scripts/fetch-replay-funding.ts --market-id 1 --symbol BTC --from 1796220000 --to 1796230800 --bundle data/funding-evidence/my-public-history-bundle
bun scripts/fetch-replay-funding.ts --verify-bundle data/funding-evidence/my-public-history-bundle --expect-manifest-sha256 <sha256-from-collection>
```

The verifier reads three bounded files, checks the independently pinned manifest and raw response digests, reconstructs the requested inclusive hourly range and compares the replay bytes exactly. It rejects substituted response bytes, changed normalized bytes and partial bundles. For the December 3 Windows verification, `data/funding-evidence/verified-public-history-20261203-002600` reproduced four consecutive public BTC records from December 2 14:00 through 17:00 UTC. Manifest SHA-256 `46611a1ed3158ec257cfcd079bd13fd262ce4e8e285dad9e5f7f824f932c7304`. The check establishes public input lineage. The account funding eligibility, settlement order, rounding and finality gates remain open.

The December 3 22:07 IST refresh reproduced 25 candidate-consistent public-pool comparisons from 12 artifacts, with zero missing matched hours. Report SHA-256 `2a0ca5407d332c532327c0d04ca517012422b0a4b37b7c5439a72db72d364955`. The initial history export refused the latest hour under the one-hour observation policy. A second export sealed the 24 mature hours from December 2 16:00 to December 3 15:00 UTC inclusive. Its manifest `1aac0c98e597b790df03afd2cee4ec199af5db7c4575a57ce2b92bdb92945e71` independently rebuilt the normalized bytes. The recent-trades page was truncated, and venue account settlement remains unverified.

### December 4 exact-hour funding evidence

The next sealed public BTC market 1 export covers **December 3 16:00 through December 4 09:00 UTC**, inclusive. All 18 rows independently rebuilt from the retained raw response. This extends the previous bundle without a missing hour and includes the opening boundary of the passed Azure exact-hour capture. The export uses the existing one-hour observation policy.

- History bundle `data/funding-evidence/btc-public-history-20261203T1600Z-20261204T0900Z`, manifest SHA-256 `02adc7bf3f4b93c2d24d5da9aab5d0efd6b45afe5bb357269cdd2f59f88d25ff`.
- Public-pool comparison `data/funding-evidence/d5ebca81-2dbc-4997-af5c-7c5543fd74eb`, report SHA-256 `0fa24d8f1481b83e81e8f7ffb2f81af62b5d6f6967c605aaa39cf086896722c9`. The inspector verified all 12 source artifacts and 25 candidate-consistent comparisons, with zero missing matched hours. The recent-trades page was truncated.

All 18 exported values and directions exactly matched the corresponding history rows retained by the separate public-pool collection. The two requests read the same public history endpoint, so their agreement verifies repeatability. Account settlement and funding semantics still require separate evidence. [Azure capture](BTC_OPERATOR_RUNBOOK.md#december-4-azure-deployment)

On December 4 the final hour cleared the observation interval. `data/funding-evidence/verified-public-history-20261204-135739` now holds all 25 consecutive public hours through December 3 16:00 UTC inclusive. An independent process matched the exact response and history bytes under manifest SHA-256 `08d7061772271ec00fe5a99ab2e26b3b1f16abe42142e685a1599de4c54a532b`. Account settlement and continuous execution coverage still require their own evidence.

#### Item 24: match the passed hour to its funding boundaries

The [exact-hour join receipt](../data/item24-exact-hour-join/receipt.json) binds the retained Azure status, replay audit and watchdog to four pinned public funding bundles. The tape covered December 4, 09:00–10:00 UTC on one run (96,260 frames). Only the opening boundary is in the half-open event window; include the 10:00 row separately for valuation through the close.

| Boundary (UTC) | Published USDC per BTC | Payer | Matching mature observations | First observation (UTC) |
|---|---:|---|---:|---|
| Dec 4 09:00 | 0.46070190 | Long | 4 | Dec 4 10:12:29 |
| Dec 4 10:00 | 0.60595680 | Long | 3 | Dec 5 08:43:21 |

Neither rate was observed by these collectors before the window ended. Neither boundary has a qualified witness for prior candidate inventory or same-time fill ordering. No payment, in-window rate availability or finality follows from this join. The [offline verifier](../research/verify_item24_exact_hour_join.py) also refuses a failed recorder interval, a shifted window, an endpoint swap and normalized data presented as a raw response. From the repository root run `python -B research/verify_item24_exact_hour_join.py` to reproduce the receipt.

### December 5 extended-window public funding continuity

The follow-up export retained 28 hourly rows from December 4 09:00 through
December 5 12:00 UTC. That includes all 26 inclusive hourly boundaries of the
25-hour Azure capture. The new bundle is
`data/funding-evidence/btc-public-history-20261204T0900Z-20261205T1200Z`,
manifest SHA-256 `730289071b264859b7aa3f597aa32d898976fab8e58b139ecd22560719647f57`.
The standalone verifier rebuilt all 28 normalized rows from the original response.

The offline continuity command verifies every supplied bundle against its
manifest pin and reports the source and collection time for each hour. It
refuses gaps, different amounts or payer directions on any overlap, duplicate
sources, and bundles observed after the declared cutoff. Amounts are compared
in exact 8-decimal USDC-per-BTC units. Trailing zeros alone do not change the
amount. The command publishes a new receipt exclusively and prints its SHA-256.

```powershell
$root = 'data/funding-evidence'
bun scripts/verify-lighter-funding-continuity.ts 1795824000 1796472000 1796476016 `
  "$root/btc-public-continuity-readback.json" `
  "$root/lighter-btc-week-20261128-20261205" '0dc1dcedd1bfa39c58be532d5566407a0714163375214f2f9c2fdf36de6b7779' `
  "$root/btc-public-history-20261203T1600Z-20261204T0900Z" '02adc7bf3f4b93c2d24d5da9aab5d0efd6b45afe5bb357269cdd2f59f88d25ff' `
  "$root/btc-public-history-20261204T0900Z-20261205T1200Z" '730289071b264859b7aa3f597aa32d898976fab8e58b139ecd22560719647f57'
```

The preserved `btc-public-continuity-20261128T0000Z-20261205T1200Z.json`
has SHA-256 `533f6daa8da6065b1a9c05a5530488be88a2d5cffd47330b56778c1b300c7730`.
It covers 181 consecutive hours starting November 28 at 00:00 UTC, with 33
distinct hours observed in multiple bundles and no amount or direction
disagreements. The requests share Lighter’s public endpoint. The archive's
final disk replay, authenticated settlement, and venue finality remain open.

### December 9 public funding continuity

A fresh public export for market 1 yielded 90 hourly rows from December 5 12:00 through December 9 05:00 UTC inclusive. A separate Windows process rebuilt the normalized history from the response under manifest SHA-256 `f9a5172105afe1993048ebc63903189f3f473141d0c74ba2a1083d0f5d393179` in `data/funding-evidence/btc-public-history-20261205T1200Z-20261209T0500Z/`. Together with the three bundles above, this verifies **270 consecutive public hours** since November 28 00:00 UTC; 34 hours were observed in multiple bundles and none disagreed on amount or payer direction. Continuity receipt: `data/funding-evidence/btc-public-continuity-20261128T0000Z-20261209T0500Z.json`, SHA-256 `c76c50c8059e6f6abbf5358bc310e4aa7b235c5ed08e49f727f88829690272fb`. These market rates cover the December 6-8 archive collection window. Actual debits, account inventory, and venue finality still need independent evidence.

The [December 9 20:00 UTC continuity receipt](../data/funding-evidence/btc-public-continuity-20261128T0000Z-20261209T2000Z.json) extends public market 1 funding to 285 consecutive hours with 59 matching overlaps. An independent Python readback matched every amount, payer and contributing manifest to the raw responses. Account settlement remains unverified. The latest 40-row bundle spans December 8 05:00 through December 9 20:00 UTC inclusive; 25 rows repeat the prior read and 15 are new. Manifest SHA-256: `9aeb153d77fed70fc0381381ebcf5c67d754c39cc445dd9aeb17d3fe0e5b8df5`. Continuity receipt SHA-256: `c17ca9543bf2329a6e4c206476a71f89cc1457ed5068fca3a52ff03ac42dcc41`.

#### Item 24 — offline revision and maturity readback

The [21:00 UTC continuity receipt](../data/funding-evidence/btc-public-continuity-20261128T0000Z-20261209T2100Z.json) includes a fresh read of the entire interval: 286 consecutive hours and 631 observations from six public bundles. All 285 previously covered hours matched on raw rate, exact amount and payer; 181 had reads at least 72 hours apart. The final hour has one observation. Every prior observation and its manifest pin was retained. New bundle SHA-256: `7cbc57a66148913d7c902ef1c265291ab876dff0ebe9063b781e85533b4e0d69`; continuity receipt: `7055dbfc20ca8b7e381f24942a39dd7f232e16373628b0be6cf842daa732779b`. Repeated reads from the same endpoint do not establish independent settlement or finality.

The five pinned responses through 20:00 UTC contain **345 observations of 285 consecutive BTC market 1 hours**. Of those hours, 226 were seen once, 58 twice, and one (December 4 09:00 UTC) three times. Across the 59 repeated hours, **zero changed the raw `rate` string, zero changed the exact USDC-per-BTC value, and zero changed payer direction**. The continuity receipt omits `rate`; the rate comparison uses `response.json` from each contributing read.

Maturity here means the manifest's `observedAt` minus the public row timestamp, in seconds. Across all hours the first observation age ranged from **4,016 to 636,201 s** and the last from **5,954 to 636,201 s**. All cleared the 3,600 s collection threshold. Among repeated hours, first ages were 4,016–90,445 s, last ages 47,216–324,445 s, and first-to-last gaps 15,815–320,429 s. Only two hours had reads at least 24 hours apart. All five manifests identify the same Lighter mainnet hourly funding endpoint; their distinct request windows and source digests identify separate captures, not independent venues. This measures observed stability only; it establishes neither a venue revision deadline nor account settlement.

The three pinned receipts are successive strict supersets by hour **and by contributing observation**: 181 hours / 215 observations → 270 / 305 → 285 / 345. The extensions added one and then 25 observations to already-covered hours, preserving every earlier manifest, observation time, amount and payer.

<details>
<summary>Repeat the readback (repository root, PowerShell and Python 3; local reads only)</summary>

```powershell
@'
from collections import Counter, defaultdict
from decimal import Decimal
from hashlib import sha256
from datetime import datetime, timezone
import json
from pathlib import Path

root = Path("data/funding-evidence")
def pinned(path, digest):
    data = path.read_bytes()
    assert sha256(data).hexdigest() == digest, path
    return json.loads(data)

def stamp(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y%m%dT%H%MZ")

receipts = []
for end, pin in [
    ("20261205T1200Z", "533f6daa8da6065b1a9c05a5530488be88a2d5cffd47330b56778c1b300c7730"),
    ("20261209T0500Z", "c76c50c8059e6f6abbf5358bc310e4aa7b235c5ed08e49f727f88829690272fb"),
    ("20261209T2000Z", "c17ca9543bf2329a6e4c206476a71f89cc1457ed5068fca3a52ff03ac42dcc41"),
    ("20261209T2100Z", "7055dbfc20ca8b7e381f24942a39dd7f232e16373628b0be6cf842daa732779b"),
]:
    receipts.append(pinned(root / f"btc-public-continuity-20261128T0000Z-{end}.json", pin))
latest = receipts[-1]
samples = defaultdict(list)
for s in latest["sources"]:
    a, b, seen, pin = (s[k] for k in ("from", "to", "observedAt", "manifestSha256"))
    name = ("btc-public-full-reread-20261209T2202Z" if pin == "7cbc57a66148913d7c902ef1c265291ab876dff0ebe9063b781e85533b4e0d69"
            else "lighter-btc-week-20261128-20261205" if a == latest["from"]
            else f"btc-public-history-{stamp(a)}-{stamp(b)}")
    d = root / name
    m = pinned(d / "manifest.json", pin)
    raw = pinned(d / "response.json", m["responseSha256"])
    h = pinned(d / "history.json", m["historySha256"])
    url = (f"https://mainnet.zklighter.elliot.ai/api/v1/fundings?market_id=1&resolution=1h"
           f"&start_timestamp={a-3600}&end_timestamp={b+3600}&count_back=0")
    assert m["source"] == h["source"] == url and m["observedAt"] == h["observedAt"] == seen
    assert m["request"] == dict(marketId=1, symbol="BTC", **{"from": a, "to": b})
    assert m["sourceDigest"] == h["sourceDigest"] == s["sourceDigest"]
    canonical = {k: h[k] for k in ("version","market","resolution","from","to","observedAt","source","rows")}
    assert sha256(json.dumps(canonical, separators=(",", ":")).encode()).hexdigest() == s["sourceDigest"]
    assert raw["code"] == 200 and raw["resolution"] == "1h"
    rows = sorted(raw["fundings"], key=lambda r: r["timestamp"])
    assert [r["timestamp"] for r in rows] == list(range(a, b+1, 3600))
    assert len(rows) == s["coveredHours"] == m["rows"]
    assert h["rows"] == [{k: r[k] for k in ("timestamp","value","direction")} for r in rows]
    for r in rows:
        t = r["timestamp"]
        assert t + 3600 <= seen <= latest["asOf"]
        samples[t].append((seen, pin, r["rate"], Decimal(r["value"])*10**8, r["direction"]))

for old, new in zip(receipts, receipts[1:]):
    assert all(s in new["sources"] for s in old["sources"])
    assert old["from"] == new["from"] and old["to"] < new["to"]
for receipt in receipts:
    pins = {s["manifestSha256"] for s in receipt["sources"]}
    assert [r["timestamp"] for r in receipt["rows"]] == list(range(receipt["from"], receipt["to"]+1, 3600))
    for r in receipt["rows"]:
        v = sorted(x for x in samples[r["timestamp"]] if x[1] in pins)
        assert v and all(x[3:] == (Decimal(r["valueE8"]), r["direction"]) for x in v)
        assert r["observations"] == [dict(observedAt=x[0], manifestSha256=x[1]) for x in v]

assert sorted(samples) == [r["timestamp"] for r in latest["rows"]]
print("observations/hour:", sorted(Counter(map(len, samples.values())).items()))
for i, key in enumerate(("rate", "valueE8", "direction"), 2):
    print(key, "changed hours:", sum(len({x[i] for x in v}) > 1 for v in samples.values()))
for func in (min, max):
    ages = [func(x[0] for x in v)-t for t,v in samples.items()]
    print(func.__name__, "observation age range (s):", min(ages), max(ages))
'@ | python -
```

</details>


### Public liquidity pool: exact comparison with Paper

All four pinned public-pool reports passed their original tolerance check. The [exact arithmetic readback](../data/funding-evidence/public-pool-paper-arithmetic-20261209.json) compares the same signed quantities and public per-BTC amounts with the actual Paper ledger's `fundingPayment`. The 100 observations cover 93 distinct pool hours, including seven repeat observations. All seven matched on the reported cash flow, Paper amount and funding ID.

| Signed product from public inputs | Distinct hours | Reported cash flow minus Paper |
| --- | ---: | ---: |
| Credit | 60 | +1 USDC micro in each hour |
| Debit | 30 | +1 USDC micro in each hour (smaller debit) |
| Zero | 3 | 0 |

An independent Python Decimal readback of the pinned raw position and public history responses reproduced every row. Rounding the signed public product toward positive infinity matched 93/93; rounding down as Paper does matched only the three zero payments. The sample is a single public protocol liquidity pool. Neither the precision of the internal venue inputs nor the rounding applied to a regular operator account is identified. Keep Paper's declared convention and the settlement gate open.

The official prover's [funding calculation](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/circuit/src/liquidation.rs#L27-L58) multiplies signed position by the market quote multiplier and the difference between position and market funding prefixes. Its [unit definitions](https://github.com/elliottech/lighter-prover/blob/f323a76b95004f6aa41b2a28af525036393c3537/circuit/src/types/constants.rs#L224-L243) give 10^12 internal collateral units per USDC. The calculation has no division to six decimal places. This commit does not establish how the API converts its internal result to a reported `change` for Standard accounts. Source file SHA-256s, respectively: `41fb9e6d70bfb73a80ec6b82cb55e20f4e44220649501ddc89fc03c98ebc493c` and `f440b0eafe8fa42d730a674f2663632719f05b165a3de83a929b21735e033d6b`.

The [settlement qualification check](BTC_HOLDOUT_RUNNER.md#funding-rounding-evidence) requires account-linked fractional credit and debit examples that separate floor from nearest rounding away from ties. Whole-micro agreements alone cannot pass. Qualification also rejects an account rate inconsistent with the public signed payer convention after converting the public percent. All 93 distinct pool hours agreed on this rate convention, including eight nonzero short-payer hours. This does not resolve the separate cash-flow difference.

Reproduce offline: `bun research/compare_lighter_pool_funding_to_paper.ts`. The retained output SHA-256 is `50204de6d9edd9729372e843490baa64a7ef449575ef20eccf949abca7e9f249`.

#### One-tick sensitivity of the public per-BTC value (development only)

Allowing each hour's published value to move by up to **one 0.00000001 USDC/BTC tick** makes signed floor compatible with **4/93 hours**: the three zero payments and one of 60 credits. It cannot explain the other 59 credits or any of the 30 debits. Signed ceiling matches all 93 at the published value; 89 still match for **every** value in the interval.

| Signed rounding to USDC micros | Lower endpoint | Published | Upper endpoint | Some value in interval | Every value in interval |
| --- | ---: | ---: | ---: | ---: | ---: |
| Floor | 3 | 3 | 2 | 4 | 1 |
| Ceiling | 91 | 93 | 91 | 93 | 89 |

The endpoints vary the **per-BTC magnitude**, holding the reported payer, position and observed cash flow fixed. The lower endpoint is clipped at zero for the three zero values. For a literal symmetric interval allowing negative magnitudes there, the five counts are respectively `2, 3, 2, 4, 0` and `89, 93, 91, 93, 87`; the “some value” conclusion is unchanged. The interval is closed and is tested separately per hour. Because signed floor and ceiling are monotone in the signed product, their endpoint integers bound every attainable rounded result.

The one additional floor match is the **2026-12-01 21:00 UTC** short position receiving funding: 1.76334 BTC at 0.18144600 USDC/BTC gives 319950.98964 micros; adding one tick gives 319951.0072734 micros, crossing the observed 319951. This bounds what a one-tick publication discrepancy can explain in this pool. It does not identify internal precision or establish a venue settlement rule.

<details>
<summary>Offline receipt: reproduce the table from the four pinned public reports</summary>

Run from the repository root (PowerShell, Python 3). Each report contributes 25 rows; repeated pool/market/hours must agree on the funding ID and every arithmetic input before counting once. For the literal symmetric variant, replace `max(0, value + offset*tick)` with `(value + offset*tick)`.

```powershell
@'
from collections import Counter
from fractions import Fraction as F
from hashlib import sha256
from math import ceil, floor
from pathlib import Path
import json

pins = {
    "23c7682f-5297-4028-b5cd-802ed694f257": "b5c664db49234e7f72ec3f0304b25c8e64f22112754da845c0d654dc4b5e151a",
    "c7b5e44b-6d29-4e20-9943-32fb23a4ab37": "303fae5f70b330f97ccb1c0ff57ae324d732d11f32504ba74e372437df746dcf",
    "b26a3343-6977-4c81-b207-d8d6fff040c7": "2a0ca5407d332c532327c0d04ca517012422b0a4b37b7c5439a72db72d364955",
    "d5ebca81-2dbc-4997-af5c-7c5543fd74eb": "0fa24d8f1481b83e81e8f7ffb2f81af62b5d6f6967c605aaa39cf086896722c9",
}
tick = F(1, 10**8)
hours = {}
for directory, pin in pins.items():
    raw = (Path("data/funding-evidence") / directory / "report.json").read_bytes()
    assert sha256(raw).hexdigest() == pin
    report = json.loads(raw)
    assert len(report["comparisons"]) == 25
    for r in report["comparisons"]:
        key = (report["pool"]["accountIndex"], r["marketId"], r["timestamp"])
        size, value, observed = map(F, (r["positionSize"], r["publicValue"], r["accountChange"]))
        row = (r["fundingId"], r["positionSide"], r["publicDirection"], size, value, observed * 10**6)
        assert hours.setdefault(key, row) == row
assert len(hours) == 93
assert {key[:2] for key in hours} == {(281474976710654, 1)}

counts = Counter()
for _, side, payer, size, value, micros in hours.values():
    assert size >= 0 and value >= 0 and micros.denominator == 1
    assert {side, payer} <= {"long", "short"}
    signed_size = -size if side == payer else size
    products = [signed_size * max(0, value + offset*tick) * 10**6 for offset in (-1, 0, 1)]
    lo, hi = min(products), max(products)
    for name, rounding in (("floor", floor), ("ceiling", ceil)):
        for label, product in zip(("minus", "published", "plus"), products):
            counts[name, label] += rounding(product) == micros
        counts[name, "interval"] += rounding(lo) <= micros <= rounding(hi)
        counts[name, "all"] += rounding(lo) == micros == rounding(hi)
for name in ("floor", "ceiling"):
    print(name, *(counts[name, label] for label in ("minus", "published", "plus", "interval", "all")))
'@ | python -
```

</details>

### Private BTC account funding capture and comparison

The read-only collector uses Lighter mainnet's `GET /api/v1/positionFunding` for one existing account and BTC market 1. It sends the operator-issued read-only token in the `authorization` header and refuses redirects. Lighter describes hourly debit and credit direction, and the official SDK defines the account history endpoint and its pagination fields. [Lighter funding](https://docs.lighter.xyz/trading/funding) · [Lighter Account API](https://github.com/elliottech/lighter-python/blob/main/docs/AccountApi.md#position_funding)

Run from the repository root. Populate `ALGORY_LIGHTER_FUNDING_READ_TOKEN` privately in the shell from an existing read-only credential. Use an account and historical window the operator has explicitly authorized. Choose inclusive UTC hour boundaries in Unix seconds and end at least one hour before capture. The maximum span is 30 days. Production corroboration needs at least 48 contiguous hours and additional inventory evidence.

```powershell
bun scripts/btc-account-funding.ts collect btc-read-a $accountIndex $from $to --authorize-account-read
bun scripts/btc-account-funding.ts verify data/lighter-account-funding/btc-read-a $firstSha256

# After at least one hour has elapsed since the first observation finished.
bun scripts/btc-account-funding.ts collect btc-read-b $accountIndex $from $to --authorize-account-read
bun scripts/btc-account-funding.ts verify data/lighter-account-funding/btc-read-b $secondSha256
Remove-Item Env:ALGORY_LIGHTER_FUNDING_READ_TOKEN

bun scripts/btc-account-funding.ts assess data/lighter-account-funding/btc-read-a $firstSha256 data/lighter-account-funding/btc-read-b $secondSha256 $publicBundle $publicSha256
```

Retain each printed manifest SHA-256 independently. Keep the raw pages, the manifests and any assessment under private operator custody. They belong in ignored local storage. On Windows, apply the operator’s access controls to that storage. The CLI summary omits the account index, credential, cursors and account rows. The manifest is written only after pagination terminates successfully. A failed request can leave earlier pages in an incomplete directory. Start a retry under a new name and retain the incomplete directory separately if needed for diagnosis.

The assessment rebuilds both account captures from exact pinned bytes, verifies the public BTC bundle and compares each requested hour. It separates stable rows, additions, removals, edits and hours with no account row. For stable rows it counts agreement with ALGORY's floor-to-micro model only after checking the public rate and discount. Two matching reads establish repeatability over the observation interval. An absent account row leaves position eligibility unknown.

Closing the gate requires independent venue or transaction evidence for account provenance, inventory immediately before the hour, same-timestamp ordering, rounding and finality. The production verifier requires the witnessed boundary matrix and independent reviewer approval. The Windows fixture tests used simulated account responses.
