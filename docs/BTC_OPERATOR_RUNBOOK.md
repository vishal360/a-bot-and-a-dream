# Close the ALGORY BTC roadmap

December 3, 2026. The target is Lighter BTC perpetual, market 1, on Standard regular IOC. The Azure 24-hour feed observation passed. Start with a simultaneous short diagnostic, then qualify an execution window and reconcile funding before a scored trial. The [roadmap](BTC_ROADMAP.md) tracks the gates and the [handoff](CONTINUE_ALGORY.md) records what is available in this checkout.

## P0 · Run the same five-minute diagnostic on Windows and Azure

Use the existing `algory-btc-observer` VM and its deployed Bun 1.4.4 clock probe. Start the VM in the portal if it is deallocated and you want to use paid runtime. The diagnostic itself uses public BTC market data. It opens no inbound ports and starts no orders.

1. In Windows PowerShell, set up Bun and check the clock. Continue when the clock output says `passed: true`.

   ```powershell
   Set-Location 'C:\Users\awperation\Documents\deepseek-harness\default-workspace\a-bot-and-a-dream'
   if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
       $bunDir = Join-Path (Split-Path $PWD.Path -Parent) '.tools/bun-1.4.4/bun-windows-x64'
       $env:Path = "$bunDir;$env:Path"
   }
   bun --version
   bun scripts/lighter-acceptance-clock.ts
   ```

2. Open **Azure Cloud Shell → Bash → Upload**, and upload `data/roadmap-operator-kit/algory-btc-feed-azure.sh` from this checkout. In Cloud Shell run the block below. It prints a Unix start time four minutes in the future, then queues the Azure side of the probe. Copy the number immediately for step 3.

   ```bash
   cd "$HOME"
   start=$(( $(date -u +%s) + 240 ))
   printf 'Start epoch for Windows: %s\n' "$start"
   sed "s/__START_EPOCH__/$start/" algory-btc-feed-azure.sh > "algory-feed-$start.sh"
   az vm run-command invoke -g algory-btc-observer_group -n algory-btc-observer \
     --command-id RunShellScript --scripts "@algory-feed-$start.sh" \
     --query 'value[].message' -o tsv | tee "algory-feed-$start.txt"
   ```

   [Microsoft Azure Run Command](https://learn.microsoft.com/en-us/azure/virtual-machines/linux/run-command)

3. In the same Windows PowerShell window, run this block and paste the number when it prompts.

   ```powershell
   $startEpoch = [long](Read-Host 'Paste the start epoch from Azure')
   $wait = $startEpoch - [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
   if ($wait -lt 1 -or $wait -gt 600) { throw 'Choose a new shared start time.' }
   Start-Sleep -Seconds $wait
   bun scripts/diagnose-lighter-feed.ts --seconds 300 --out "data/btc-feed-windows-$startEpoch.json"
   ```

4. In Cloud Shell, recover the full Azure JSON after both commands finish. Use **Download** to copy it to the Windows evidence folder. The VM keeps its report even if Cloud Shell closes. The run output includes its full path and SHA-256.

   ```bash
   (set -o pipefail
    sed -n 's/^REPORT_GZ_BASE64=//p' "algory-feed-$start.txt" \
      | base64 -d | gzip -d > "btc-feed-azure-$start.json")
   sha256sum "btc-feed-azure-$start.json"
   ```

5. Check that both reports have `observationComplete: true`, no identity mismatches and overlapping UTC times. Compare `channels` for `order_book:1`, `market_stats:1`, and `market_stats`, looking at `publication.gapsOverReference`, `publication.maxGapMs`, `arrival.gapsOverReference`, and `bookSequenceBreaks`. Gaps on both hosts suggest a shared feed issue. Gaps confined to one host warrant checking its network, clock and recorder. These reports aggregate gaps. Use simultaneous raw tapes to establish whether specific gaps coincide. A quiet five minutes is enough to proceed to a longer diagnostic capture, with the staleness rule still in force. [Diagnostic report fields](LIGHTER_FEED_DIAGNOSTIC.md#report)

## P0 · Record and verify continuous execution depth

Use the better-performing host for a one-hour qualification check. A successful one-hour result is a prerequisite to spending time on a long run. The current candidate needs 24 prior complete hours plus a complete decision hour, then the additional evaluation window frozen in P1.

On Windows, from the same PowerShell session:

```powershell
bun scripts/record-btc-archive.ts --utc-hours 1 --max-mib 512
```

The recorder prints its run directory immediately. In another terminal, the optional watcher follows a new output directory and writes `current.json` and `events.jsonl`:

```powershell
bun scripts/watch-btc-archive.ts 'data/btc-archive-probes/<run-id>' --follow 'data/btc-watch-<run-id>' 180
```

After it finishes, retain the entire directory and the final `status.json` SHA-256 separately. When rechecking, use that retained hash rather than recalculating the expected value from the copy being inspected.

```powershell
$run = 'data/btc-archive-probes/<run-id>'
Get-FileHash "$run/status.json" -Algorithm SHA256
bun scripts/inspect-btc-archive-probe.ts $run --expect-status-sha256 '<retained-status-sha256>'
```

Confirm `recordedState: verified`, `replayVerified: true`, and `frameCountMatches: true`. An honest failed verdict can still have a perfect frame-count match. Once a real one-hour recorder pass is reproduced, repeat with `--utc-hours 25 --max-mib 8192` to test warmup coverage. Reserve disk above the archive cap for the recorder's SQLite ring, raw sidecars and verification. The latest Windows attempt wrote 210 MiB of archive files in about 99 minutes. Throughput varies. The funding and point-in-time data requirements continue through the entire evaluation window. [Recorder and inspector](DATA_ENGINE.md#isolated-live-btc-recorder-and-disk-verification)

### Run the recorder on Azure with the PC off

Upload the [frozen Azure source package](../data/verified-evidence/packages/algory-btc-archive-source.tgz) to Cloud Shell Bash. The package contains the unbundled recorder, watcher, inspector and their exact source dependencies. This preserves the audit's source-hash checks and keeps the existing 24-hour acceptance directory separate. The checked-in recorder and watchdog have newer finalization handling.

```bash
cd "$HOME"
(
  set -euo pipefail
  archive=algory-btc-archive-source.tgz
  sha=52265b6009985b5b0706276d0a6968fc55cebda211d77a82e2abd7c05e1a5c7f
  printf '%s  %s\n' "$sha" "$archive" | sha256sum -c
  stamp=$(date -u +%Y%m%d%H%M%S)
  remote="/opt/algory-btc-research-$stamp"
  staging=$(mktemp -d)
  base64 -w0 "$archive" | split -b 12000 - "$staging/part-"
  run_vm() {
    az vm run-command invoke -g algory-btc-observer_group -n algory-btc-observer \
      --command-id RunShellScript --scripts "$1" --query 'value[].message' -o tsv
  }
  run_vm "mkdir -m 0755 '$remote' && mkdir -m 0700 '$remote/parts'"
  for part in "$staging"/part-*; do
    run_vm "printf '%s' '$(cat "$part")' > '$remote/parts/$(basename "$part")'"
  done
  result=$(run_vm "set -eu
    cat '$remote'/parts/part-* | base64 -d > '$remote/source.tgz'
    printf '%s  %s\n' '$sha' '$remote/source.tgz' | sha256sum -c
    install -d -m 0755 '$remote/source'
    tar -xzf '$remote/source.tgz' --no-same-owner -C '$remote/source'
    install -d -m 0700 -o algoryobserver -g algoryobserver '$remote/source/data'
    /opt/algory-acceptance/runtime/bin/bun '$remote/source/scripts/record-btc-archive.ts' --help
    df -h '$remote'
    printf 'SOURCE_READY\\n'")
  printf '%s\n' "$result"
  if [[ "$result" != *SOURCE_READY* ]]; then exit 1; fi
  printf 'Recorder source directory: %s/source\n' "$remote"
)
```

Start the one-hour run by pasting the directory printed above when prompted. The service can start up to 60 minutes before the next whole UTC hour and continues a few seconds past the target's end. After verifying the one-hour pass, repeat the launch with `hours=25` and `mib=8192` to check the warmup window.

```bash
read -rp 'Recorder source directory: ' source
if [[ "$source" =~ ^/opt/algory-btc-research-[0-9]{14}/source$ ]]; then
  hours=1
  mib=512
  unit="algory-btc-archive-$(date -u +%Y%m%d%H%M%S)"
  result=$(az vm run-command invoke -g algory-btc-observer_group -n algory-btc-observer \
    --command-id RunShellScript --query 'value[].message' -o tsv --scripts "set -eu
      bun=/opt/algory-acceptance/runtime/bin/bun
      runuser -u algoryobserver -- \"\$bun\" '$source/scripts/lighter-acceptance-clock.ts'
      systemd-run --unit='$unit' --uid=algoryobserver --gid=algoryobserver \
        --working-directory='$source' --property=Restart=no --property=UMask=0077 \
        --property=RuntimeMaxSec=$(( (hours + 2) * 3600 )) \
        \"\$bun\" '$source/scripts/record-btc-archive.ts' --utc-hours '$hours' --max-mib '$mib'
      printf 'ARCHIVE_QUEUED\\n'")
  printf '%s\n' "$result"
  if [[ "$result" == *ARCHIVE_QUEUED* ]]; then
    printf 'Service: %s\n' "$unit"
  fi
else
  printf '%s\n' 'Use the exact source directory printed by the staging step.' >&2
fi
```

Save the source directory and service name. To check it later, use the VM's portal **Run command → RunShellScript** with `journalctl -u <service-name> -n 25 --no-pager`. The first recorder log includes the full run path. Pin the finalized status hash in a separate operator record or obtain it from the finalized watchdog receipt. Then run `/opt/algory-acceptance/runtime/bin/bun <source-directory>/scripts/inspect-btc-archive-probe.ts <run-directory> --expect-status-sha256 <retained-sha256>`. Keep the complete run directory on the VM disk and transfer it through private storage before relying on an off-machine copy. Verify its hashes from the receiving machine. Azure Action Run Command returns a bounded log and is suitable for summaries and small receipts. [Azure limits](https://learn.microsoft.com/en-us/azure/virtual-machines/linux/run-command#restrictions)

#### December 4 Azure deployment

The package SHA-256 `52265b6009985b5b0706276d0a6968fc55cebda211d77a82e2abd7c05e1a5c7f` matched in Cloud Shell and on the VM. All 24 packaged source files also matched the local checkout. Chrony preflight passed with 117.11 ms reported uncertainty. The archive began startup at 14:25:31 IST.

The exact target is December 4, 09:00–10:00 UTC (14:30–15:30 IST). At the 14:26:23 IST warmup check the two services were active. The watchdog reported 1,189 accepted frames, zero stale disconnects, zero sequence gaps and zero recording failures. Recorder clock divergence had peaked at 0.58 ms.

The exact hour passed. The recorder finalized at 15:30:21 IST. The watchdog pinned the final status, and a fresh inspector replay against that pin exited 0. It matched all 96,260 accepted frames across 49 captures. There were zero disconnects, stale events, sequence gaps, recording failures and book-plus-stats coverage gaps. Peak wall/monotonic divergence was 0.584 ms. The archive occupied 221,158,160 bytes.

- Recorder service `algory-btc-archive-20261204085003.service`
- Watchdog service `algory-btc-watch-20261204085003.service`
- Run directory `/opt/algory-btc-research-20261204085003/source/data/btc-archive-probes/ad59441a-4fab-43c9-81e6-ca766b05b109`
- Watchdog status `/opt/algory-btc-research-20261204085003/source/data/watch/current.json`
- Final status SHA-256 `2a4495e9e293ad3713542054a9afb61af1e6cd3a7b96f142ca8f2f6067b926ec`
- Replay audit identifier `83d94ec354119800e46ad900dac2c11168e6a5272d3f909c8606291f4e586ee3`. Audit file SHA-256 `4d0238cb13f5e50046988cf74e57b82f778e59647ca0d1b342c5170f14dbd449`.
- Verified copies of the final status, watchdog receipt and disk audit are in [the published evidence directory](../data/verified-evidence/roadmap-operator-kit/azure-hour-ad59441a). The watchdog copy has SHA-256 `62777a3aadbefa3803914efc5dd8ae979b38a08f867030448f68bfe3d6d38d61`. Research Lab reads the pinned status and audit. Full raw replay evidence remains on the VM.

#### December 4–5 extended capture

After the hourly pass, a fresh copy of the same SHA-verified package launched detached recorder and watchdog services on the same VM. Its exact 25-hour target is **December 4 at 16:30 through December 5 at 17:30 IST** (December 4 11:00 through December 5 12:00 UTC). The 8192 MiB archive cap and unchanged clock and continuity guards apply. At the 15:39:43 IST warmup check, both units were active and the recorder reported a peak divergence of 0.537 ms. The 15:53:09 IST warmup check was healthy with both units active, 23,377 accepted frames, and zero disconnects, stale events, sequence gaps or recording failures.

- Recorder service `algory-btc-archive-20261204100807.service`
- Watchdog service `algory-btc-watch-20261204100807.service`
- Run directory `/opt/algory-btc-research-20261204100807/source/data/btc-archive-probes/0a55e221-a07b-4881-94c4-ebb573c8e4e8`
- Watchdog status `/opt/algory-btc-research-20261204100807/source/data/watch/current.json`

The VM can continue while Cloud Shell and Windows are closed. Leave the VM running through finalization. The watchdog's live health only measures the latest sample. Verify the completed run using its final `sourceSha256` and the inspector, which independently recomputes the extended continuity proof. The deployed package predates the local `verifying` heartbeat. During final replay it may show a stale recording heartbeat. Check the recorder's service state before diagnosing a stall.

## P0 · Match funding and costs to the capture

Run commands from the repo root. Enter the first and last eligible funding settlements for the frozen evaluation window as **Unix seconds**, inclusive. The export allows up to 30 days per bundle. Record its printed manifest hash independently and paste it into the verification prompt.

```powershell
$from = [long](Read-Host 'First funding settlement in Unix seconds')
$to = [long](Read-Host 'Last funding settlement in Unix seconds')
$bundle = 'data/btc-public-funding-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
bun scripts/fetch-replay-funding.ts --market-id 1 --symbol BTC --from $from --to $to --bundle $bundle
if ($LASTEXITCODE -ne 0) { throw 'Funding export failed.' }
$sha = Read-Host 'Paste the retained manifest SHA-256'
bun scripts/fetch-replay-funding.ts --verify-bundle $bundle --expect-manifest-sha256 $sha
bun scripts/corroborate-lighter-funding.ts --symbol BTC
```

- Public history and the public-pool corroborator cover the market input. For the account gate, gather existing Lighter BTC position funding records, the nearby fills or position changes, and the account tier through a read-only workflow. Include UTC timestamps, market ID, the funding ID, direction, size, signed amount, rate and any discount. Retain source records privately. No new mainnet position is needed to collect existing records. If there are no qualifying records, the gate stays open until suitable venue evidence is available.
- Reconcile matched events to the public hour and the position immediately before settlement, including fills near the hour, zero and nonzero rounding, and revisions. ALGORY still needs a production evidence intake for this reconciliation.
- Use `scripts/extract-btc-depth.ts` on the verified archive. Its `--from-ms` and `--to-ms` take **Unix milliseconds**. Use price and size decimals from the archived market metadata. Set `--displayed-cost-sizes` to a preregistered size grid and use the result to bound spread and visible liquidity. Include latency sensitivity in the frozen evaluator plan. Standard regular orders use the published fee schedule, and actual routing and execution still need reconciliation. [Depth example](BTC_DATA_VERDICT.md#displayed-spread-and-depth-at-size) · [Funding gate](LIGHTER_FUNDING_EVIDENCE.md#still-required-before-promotion) · [Lighter fees](https://docs.lighter.xyz/trading/trading-fees)

## P1 · Freeze and score the first holdout

1. Complete the [preregistration](BTC_PREREGISTRATION_DRAFT.md). Fix the candidate and size, the qualified inputs and custodial proof, costs and stress scenarios, flat and funded-hold benchmarks, drawdown and minimum observations, confidence settings and verdict rules. Use a fresh prospective window when prior access cannot be ruled out.
2. Exercise the offline worker with `bun scripts/btc-evaluator-smoke.ts --stress-rehearsal`. It is a fixture and can run now. If `data/btc-statistics-test-env/Scripts/python.exe` exists, set `$env:ALGORY_RESEARCH_PYTHON = (Resolve-Path 'data/btc-statistics-test-env/Scripts/python.exe').Path` first. Otherwise use a Python environment with `research/requirements.txt` installed. [Statistics worker](BTC_TRIAL_STATISTICS.md)
3. When the actual protocol and binding exist, run `bun scripts/research-holdouts.ts validate --protocol <protocol.json> --binding <binding.json>`. Require `valid: true` and empty `materialFailures`. Record the exact file hash. Then run `bun scripts/research-holdouts.ts freeze --protocol <protocol.json> --binding <binding.json> --confirm FREEZE` and keep the registry receipt.
4. Complete production admission and one-use scoring in ALGORY. The current CLI validates and freezes only. The production runner must match the frozen input hashes, admit exactly once, run the committed scenarios and seal the result. A failed or inconclusive result keeps the candidate flat. Change the hypothesis only with a new window. [Registry workflow](RESEARCH_TRIALS.md#one-use-admission-researchtrialsadmitholdouttrial)

## P2 · Run forward paper

Run `bun scripts/paper-parity.ts fixture --profile persistent-liquidity --restart` now to verify the restart path with the existing synthetic fixture. After P1 passes, ALGORY needs the real-candidate adapter and Fleet session controls. Pin the passing version and configure the same risk, cost, exposure, fill and funding policies. Start the authorized paper session through `Paper.submit`. Collect trade and no-trade periods, reconcile the fills and ledger across restarts and gaps, and review against the frozen band. Collect at least 30 days and 30 effective observations for the current release policy. [Parity fixture](PAPER_PARITY.md) · [Forward gate](BTC_ROADMAP.md#p2--strict-forward-paper)

## P3 and P4 · Workbench, shadow and challengers

Open ALGORY → **AI Agents → Agent Workbench** to submit and run a named synthetic job now. Inspect the job attempts, evidence hashes and reviewer verdict. The existing [dashboard guide](AGENT_WORKBENCH_DASHBOARD.md#operator-use) walks through cancellation and retry.

For real evidence, implement versioned provider transcript replay and connect the Researcher and Reviewer to the registry-backed job. Then wire the Designer and Adviser, validate citations and known unknowns, set approved model budgets, and compare against Fleet's deterministic brief. Once real scored and paper evidence exists, run the model veto in shadow on paired windows and count costs and foregone winners. Once an eligible champion exists, freeze each challenger before its new window and keep the champion until a challenger passes review. No production challenger action is currently exposed. [Workbench evidence](AGENT_WORKBENCH_EVIDENCE.md) · [Shadow and challenger gates](BTC_ROADMAP.md#p4--shadow-veto-then-challenger)

## P5 and P6 · Release, restore and testnet

- **Release rehearsal now.** Run `bun scripts/paper-release-manifest.ts rehearse-rollback`. It stages a fixture failure, then verifies that retry parks the temporary slot and writes exactly one receipt. For a future reviewed candidate use the manifest verifier with exact source and evidence pins. Production work is still needed for authenticated operator approval, the single candidate slot, and audited activation, expiry and parking. [Release and rollback commands](PAPER_RELEASE_MANIFEST.md#rollback-planning-and-recovery-rehearsal)
- **Separate-host restore.** Transfer a sealed SQLite snapshot and its sidecar through a private destination. Retain trusted snapshot and ledger SHA-256 values separately. On the other host, run `bun scripts/verify-terminal-restore.ts restore <snapshot.sqlite> <snapshot-sha256> <ledger-sha256> <new-directory>`. Keep the receipt, compare the restored ledger and halt state, and verify captured evidence separately. Drill the watchdog and alert in the dashboard. Record how the independent host detects a stale collector. [Restore procedure](NEXT_STAGES.md#sealed-terminal-ledger-restore)
- **Testnet after approval.** Prepare isolated scoped testnet credentials once authorized. Implement and verify the official signer path and order, fill and position reconciliation. Drill partial fills, duplicate and unknown submissions, restarts, limits, stale data, rejected protection, outages, halt and failed flatten. Each drill needs retained evidence of the expected state and actual recovery. No production route currently completes this checkpoint. [Operations gates](BTC_ROADMAP.md#p6--operations-and-testnet)

## P7 and P8 · Bounded live pilot and scaling

After economics, paper and testnet pass, review the complete evidence and approve a written, bounded pilot. Specify the release hash, purpose, maximum size and loss, end time, monitoring owner, and automatic halt and reconciliation conditions. Run only through ALGORY's approved risk and order path. Compare actual fees, funding, slippage, fills and account balances to paper. Keep the gate closed if evidence is missing or an incident is unresolved. Increase size only after repeated prospective results at the current size support a reviewed limit. [Pilot and scaling gates](BTC_ROADMAP.md#p7--gated-funded-canary)

## Optional roadmap items

- Send the frozen preregistration draft to a plan-only reviewer before opening any results.
- To compare Nautilus mechanics, pin one sealed tape, one fixed IOC schedule and an engine version. Register the comparison before scoring, then document the first disagreement against ALGORY's matching and replay paths.
- Add a funding, flow, liquidity or forecast skill only when there is a specific gap to test. Register the proposal and charge its cost to a prospective comparison. Preserve rejected attempts in the registry.
