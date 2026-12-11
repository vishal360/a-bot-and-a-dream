# BTC IOC comparison with NautilusTrader

The comparison used one sealed 1,087-frame Lighter BTC market 1 capture from the November 29 Windows short observer. The pinned observer report binds the capture bytes and snapshot-rooted replay state. ALGORY admitted the fixed comparison in the shared registry before matching orders. The experiment measures simulator mechanics. Qualified execution, account settlement, routing, and a profitable strategy require their own evidence.

## Fixed design and result

At 5, 10, 20, 30, 40, and 50 seconds from capture start, the schedule selects the first eligible book receipt at or after 300 ms. The deadline is 2.5 seconds, exclusive. Eligible publications must occur after the decision and at or before local receipt, with publication age at most 1.5 seconds. The six slots each test buys and sells at 0.005, 0.015, and 0.100 BTC. The policy uses eight displayed levels, a 50 bps collar from the executable best quote, the recorded one price decimal and five size decimals, and the pinned Standard regular IOC fee.

ALGORY directly reconstructs book updates for `matchIOC` and separately reconstructs each selected prefix through its public capture replay. NautilusTrader 2.0.0rc9 runs one isolated L2 backtest for each selected observation. It submits a true limit IOC with the same integer price collar at the observed capture receipt, captures the native terminal state and fill events, and reads the simulated position. All three paths use the same displayed depth and no shared inventory between probes. The Nautilus venue is an in-process simulation. [Nautilus fill and matching reference](https://nautilustrader.io/docs/latest/concepts/backtesting/fill-prices-and-matching/) · [Pinned wheel release](https://pypi.org/project/nautilus-trader/2.0.0rc9/)

All **36 orders and 77 fill legs** agreed across the three paths. The comparison checks the terminal state, receipt time, filled and cancelled lots, price levels, quote and fee in USD millionths, and signed position. The original capture produced 36 full fills. A separate synthetic fixture verified 24 partial IOC cancellations across both sides and refused liquidity outside the collar. In the retained high-liquidity sample there was no difference in the modeled execution amounts. The comparison leaves shared liquidity consumption, actual account funding and venue latency outside its scope.

An independent Python reconstruction read the original snapshot and deltas, reproduced each of the 36 scheduled receipts and all 77 fills with exact decimal and integer arithmetic, and checked the consolidated outcome against the registry-sealed report. A fresh pinned Nautilus process reproduced the exact retained worker output. The reconciliation and repeat did not add a second trial.

| Retained item | ID or SHA-256 |
| --- | --- |
| Shared mechanics trial | `83b23168-a6b6-4e24-a148-f29e333c154d` |
| Short observer run | `f49d4456-b08d-480b-9e12-1694b420fa7c` |
| Observer report | `121ac18b7c31e9fef7c6ea402a94ba859fc91d982663da6bbf7a76a2b2d148fb` |
| Raw capture export | `73563a0b6626144ddf8aabd915787df8446b01d590962a7109c4dfec33320b54` |
| Frozen schedule and runtime plan | `5126779be98a56081d159d0a9e532ae92a5c4088dc15b55072ed6b73abe740d8` |
| Projected worker input | `cdb584e7eb14edfad676bb9ee9c94ac2f2b2f5eba42a293dc9038c9171e5ded5` |
| Exact Nautilus worker output | `ae6ea4b9aabcb011424513d644ee9c121df6e94971cbe158067d7a9ca9b663dc` |
| Comparison report | `03b604d6de9c5fc54b08ffc87fd38a487bf07930f7d2f80bcc12ee24d3622ea5` |

## Windows runtime and readback

The experiment uses the official portable CPython 3.13.17 Windows x64 archive and the exact NautilusTrader 2.0.0rc9 CPython 3.13 Windows x64 wheel. Each was checked against the publisher's SHA-256 before extraction. Keep both packages under `data/nautilus-ioc-runtime-20261206`. Python's executable, runtime DLL, stdlib archive, and Nautilus's native module and Python wrapper files are pinned individually by the runner. [Portable CPython release and checksum](https://www.python.org/downloads/release/python-31317/) · [Nautilus release and wheel checksum](https://pypi.org/project/nautilus-trader/2.0.0rc9/#files)

On another Windows checkout, expand `python-3.13.17-embed-amd64.zip` under the runtime directory's `python` folder and extract the checked wheel under its `site-packages` subfolder. Configure the embedded import path using the exact Windows line endings below. The packages and extracted binaries stay local and leave the system Python installation alone.

```powershell
$runtime = 'data/nautilus-ioc-runtime-20261206'
$pythonDir = Join-Path $runtime 'python'
[IO.File]::WriteAllText((Join-Path (Resolve-Path $pythonDir).Path 'python313._pth'), "python313.zip`r`n.`r`nsite-packages`r`n", [Text.Encoding]::ASCII)
```

Verify the retained comparison from the repository root with its exact registry. The verifier replays the pinned capture, rebuilds the worker input, verifies both derived artifact hashes and checks the canonical registry seal.

```powershell
$capture = 'data/acceptance/f49d4456-b08d-480b-9e12-1694b420fa7c'
$study = 'data/btc-nautilus-ioc-mechanics-20261206'
$plan = Join-Path $study 'plan.json'
$planSha = '5126779be98a56081d159d0a9e532ae92a5c4088dc15b55072ed6b73abe740d8'
$reportSha = '03b604d6de9c5fc54b08ffc87fd38a487bf07930f7d2f80bcc12ee24d3622ea5'
bun scripts/btc-nautilus-ioc-mechanics.ts verify $capture $plan $planSha (Join-Path $study 'run-verified') $reportSha
```

For a separate deliberately registered replication, use `freeze <capture-directory> <runtime-directory> <new-plan.json>` and `run <capture-directory> <runtime-directory> <plan.json> <plan-sha> <new-output-directory>`. A changed plan, missing capture pin, or changed runtime fails preflight. The runner seals an eligible result before printing the verdict. A material discrepancy or incomplete capture schedule exits 1 and remains in the registry. An invalid input or missing seal exits 2. Keep the original plan, verified run, repeat worker output, and `independent-readback.log` together. The earlier `run/` directory contains only the request from a pre-admission source-inventory refusal.
