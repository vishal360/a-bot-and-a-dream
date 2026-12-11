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
