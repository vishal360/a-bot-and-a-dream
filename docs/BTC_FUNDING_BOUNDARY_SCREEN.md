# Lighter BTC hourly-boundary development screen

The December 5 registered screen parked the hourly-boundary reclaim rule. The signal beat the shifted timing control on the pooled net mean, but failed the opportunity and after-cost gates. Its 90 days were all previously used development data from Lighter BTC perpetual, market 1.

## Frozen hypothesis

Lighter documents funding at the UTC hour. We tested a narrow hypothesis that price recovery following pre-boundary downside pressure can persist briefly after that hour. Candles reveal the price path. The cause of the price move remains unknown. [Lighter funding documentation](https://docs.lighter.xyz/trading/funding)

- At `hh:05`, observe the last two five-minute bars before `hh:00` and the first completed bar after it. Require a decline of at least 10 bps from `hh−1:50` through `hh:00`, then a reclaim of at least one-third of that decline by `hh:05`.
- Proxy the long entry at the following five-minute candle's open and exit three bars later at `hh:20`. The shifted control applies the identical rule 30 minutes later, with entry at `hh:35` and exit at `hh:50`. Neither modeled position spans a nominal hourly settlement.
- In each 30-day block reset to cash. Compound fully cash-collateralized cycle factors with no borrowing and charge 2, 5 and 10 bps one way. Both sides pay friction. The report includes cash-relative return, marked buy-and-hold, a cash and hold mix weighted by realized exposure, mean trade returns and open/close-mark drawdown. The control and exposure comparisons are descriptive.
- Require 25 completed cycles in each block after the predeclared illustrative 75% completion assumption. At both 2 and 5 bps per side require positive returns and positive excess over the matched mix in every block. The pooled 2 bps net mean must beat the timing control.

The next-open prices and deterministic friction are proxies. Real order latency, slippage, partial fills and account settlement remain unqualified. All positions are hypothetical and the result cannot open validation, start forward paper or authorize orders.

## Sealed results

| UTC block start | Candidate cycles | Timing control cycles | Candidate cycles at 75% | Candidate return, 2 bps per side | Candidate return, 5 bps per side |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-08-30 | 30 | 30 | 22 | −0.38% | −2.16% |
| 2026-09-29 | 22 | 36 | 16 | +0.12% | −1.20% |
| 2026-10-29 | 52 | 47 | 39 | −1.44% | −4.46% |

At 2 bps per side, candidate cycles averaged −1.62 bps net versus −5.43 bps for the shifted control. Two blocks lagged cash and the matched mix. All three did so at 5 bps per side. These results reject the frozen candidate for promotion. The same candles have now informed this candidate choice and should stay in the development lane.

## Registry and reproduction

The first attempt `c8a7fadd-3f20-44e2-b656-b7670d8971a8` admitted six cost/role rows and recorded a terminal publication failure when Windows denied the final hard link. It has no sealed result. Its plan and original engine are retained locally. The retry checked the prior failed registry row and verified identical research policy, candle pins and authority against the exact old plan. It used exclusive file creation and a registry seal. The registry retains both attempts. The shifted control and cost stresses share the same tape.

Retry `d8ede268-3afc-43f6-8cca-0e2696593393` sealed report SHA-256 `920c8f19b473954ccaee0e28609e4bece0c98dfb2b2950d33e08a482ab14508a`. The candle verifier regenerated all 25,920 normalized candles from 52 retained API bodies. The independent Decimal implementation matched the 217 candidate and control cycles and every reported economic scenario. A second score invocation refused the existing report. The portable local reproduction ZIP is `data/btc-funding-boundary-screen-20261205/retry/reproduction.zip`, with 42 verified files and SHA-256 `97a2c4265471a25bafb76720d265c7b4bd435882865a989b81a9c79f57e51ff6`. Its extracted copy independently reproduced the result.

The Windows verification passed typecheck, the production build, and 838 tests with the real Python statistics worker. One POSIX-only signal test was skipped and zero failed. All 18 preserved Azure acceptance source hashes match. The full check log is `data/algory-btc-funding-boundary-check.log`.

```powershell
$data = 'data/btc-roadmap/btc-5m-20260830-20261128-sealed-034918/klines.json'
$folder = 'data/btc-funding-boundary-screen-20261205/retry'
$pin = 'f8a7ebff3cb09c56ca678c2025626de8093dce15b5a35627faac1bafbc63f182'
$resultPin = '920c8f19b473954ccaee0e28609e4bece0c98dfb2b2950d33e08a482ab14508a'
bun scripts/btc-funding-boundary-screen.ts inspect "$folder/plan.json" $pin $data
python -B research/verify_btc_funding_boundary_screen.py $data "$folder/plan.json" "$folder/report.json" $pin $resultPin
bun test ./tests/btc-funding-boundary-screen.test.ts
```
