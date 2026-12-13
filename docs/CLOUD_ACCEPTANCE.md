# Cloud acceptance run — runbook

The October 26 24h observation failed on the desktop host (97.64% healthy vs
99% required, 222s worst outage vs 30s policy, 2.4s feed-clock drift vs 2s, 456
disconnects vs 216 budget, with **zero sequence gaps and zero recording
failures**). A separate BTC-only investigation in November confirmed that
venue market-stats gaps can also fail an observation on a synchronized host.

## Why not assume

A disciplined clock and stable host network address two observed desktop
failure modes. Feed acceptance still requires a verified 24-hour observation.
Both documented BTC stats subscriptions showed eight-second publication gaps
in the same short probe, beyond the existing five-second limit.

## One-time VM setup (Oracle Cloud free tier, Ubuntu)

1. Create an Always-Free VM (A1 Flex, 1-2 OCPU, Ubuntu 22.04+). Open outbound only; **do not** open any inbound port — the observer is outbound-only.
2. SSH in, then:

```bash
curl -fsSL https://bun.sh/install | bash          # Bun 1.4+
sudo apt-get update && sudo apt-get install -y chrony   # disciplined clock
sudo timedatectl set-ntp true
chronyc tracking                                   # verify sync before the run
```

   These are operator setup steps. The repository tooling never runs them: it only reads
   chrony's state. Keep the provider's NTP source (Oracle Cloud configures
   `169.254.169.254`); there is no need to add public pool servers.

3. Clone the repository (private): `git clone git@github.com:vishal360/a-bot-and-a-dream.git && cd a-bot-and-a-dream`
4. `bun install --frozen-lockfile && bun run check` — the gate must be green on the VM too.

## Azure student subscription

On December 1, 2026 Azure validated and deployed `algory-btc-observer` in
India South Central on the Azure for Students subscription. The Ubuntu 24.04
LTS VM uses an on-demand B2ats v2 instance and a 64 GiB P6 OS disk. Azure
rejected Central India under the subscription's allowed-region policy. Public
inbound ports are closed. The VM uses its public IP for outbound connectivity,
and Azure Run Command provides an administrative path independent of SSH.

Use an ephemeral Azure Cloud Shell session to send the observer package to the
VM. The package contains the 18 paths in `acceptanceSourceFiles`, the independent
inspector, and the VM setup script. Preserve each source byte as it exists in the
checkout, including line endings. Validate the archive SHA-256 and the per-file
manifest before running the VM script. The [frozen December 1 package](../data/verified-evidence/packages/algory-observer.tgz)
has SHA-256 `10bd048a69ca5181fed84e617feb41d69acba6b01ef9ff9b55e5e716729d446e`.
It contains the guest script and `source.sha256`. Its generator also remains
in `scratch-acceptance-observer-nov30/azure` on the collecting PC.

Git attributes preserve the byte endings of observer and audit source files in
fresh Git checkouts. Use a Git checkout or the frozen package for historical
verification. A Git archive exports repository blobs without checkout
conversion. Actual source changes still require a matching observation before
the current-source holdout gate can pass.

The software review bundle includes the published catalog records and the two
frozen packages by exact path. It refuses unlisted runtime data and includes
the approved files in the same source fingerprint as the software.

The guest script can install and verify the pinned Bun runtime, configure chrony
to use an NTP network reference, run the 60-second BTC probe, and independently
verify that the probe captured market 1 before permitting the sustained run.
Azure's usual PTP reference may be healthy for the VM, but its reference-clock
format is outside this project's current policy. The sustained observer runs
as an unprivileged systemd service independent of either browser or the PC.
Use the existing clock and feed thresholds. A service restart starts a new
observation with a new UUID.

Deployment alone supplies no acceptance evidence. The first Azure short probe
`2b7be386-1828-4dfb-ba72-9527d25c1cd3` completed on December 1 at 17:47 IST
and failed the healthy-time criterion. It measured 96.6385% healthy time over
60.001 seconds, a 2.0169-second unhealthy interval, one stale-stats disconnect,
zero sequence gaps, and zero recording failures. The journal recorded
`Stale market stats: snapshot required`. The maximum sampling gap was 1,015.78 ms
and clock drift was 0.6363 ms. Both chrony checks passed, with uncertainties
of 130.06 ms and 122.89 ms. This establishes that moving to Azure alone does
not remove the intermittent market-stats failure observed on Windows.

The failed run is retained on the VM under
`/opt/algory-acceptance/source/data/acceptance/<uuid>`. A fresh short probe
was requested after reading its report and reconnect journal. That probe,
`d2e3f94e-db64-4764-9b88-be0d239f5d2d`, passed independent inspection with
100% healthy time, a 1,006.56 ms maximum sample gap, and BTC market 1.
The inspector returned `status: verified-completed`, no failures, and report
SHA-256 `39d9e1338e737e018502cb8b6d27a460b5da5fd22ef227533d4868ac423f899f`.
The systemd sustained observer
`3a681b9a-ef3b-4c9f-b1cd-3525d9f0cb54` started on December 1 at
17:51:30 IST (12:21:30 UTC). It completed on December 2 at 17:51:31 IST
and **passed sustained BTC feed acceptance**. A separate run-directory
inspection reproduced `verified-completed` with `sustainedFeedAccepted: true`,
BTC market 1, and zero failures.

| Measurement | Observed | Limit |
| --- | ---: | ---: |
| Recorded duration | 24h 0m 0.002s | At least 24h |
| Healthy time | 99.6531797% | At least 99% |
| Longest unhealthy stretch | 4,012.99 ms | At most 30,000 ms |
| Maximum sample gap | 1,686.91 ms | At most 2,500 ms |
| Maximum clock drift | 0.786 ms | At most 2,000 ms |
| Sequence gaps and recording failures | 0 and 0 | 0 and 0 |

The final counters include 98 disconnects and 94 stale events. The duration and
integrity rules passed. The final report SHA-256 is
`8055934415292ba63f54f98efd18dbaf3033c3dc1ba85616680b3016f5086c31`.
All 18 observer source hashes also match the files in the Windows checkout.
The dashboard snapshot and inspector summary are saved in ignored
`data/cloud-acceptance/verified-3a681b9a.json`. The VM run directory still holds
the complete 51 MiB record, including the SQLite evidence, exact report, metadata,
and snapshot-rooted witness. The VM has yet to be deallocated. This pass
qualifies the feed observation. A separate audit must establish execution
capture coverage for an admissible prospective trial.

After a cloud observation, retain its entire run directory, independently
inspect it with the same source hashes, and deallocate the VM once the evidence
has been safely retrieved.

The Windows Desktop shortcut **ALGORY BTC Acceptance** opens a live cloud
status dashboard at `http://127.0.0.1:38745/`. It reads a private status snapshot
published from the VM every minute and refreshes every 15 seconds. It shows
stale or stopped observers, feed counters, and the independently inspected final
verdict, with optional sound alerts while open. The local PC can shut down and
reopen the dashboard later. See the [dashboard runbook](CLOUD_ACCEPTANCE_DASHBOARD.md)
for operation, capability expiry, tests, and publisher recovery.

## Host-clock check on Linux (chrony)

The observer and the inspector support two read-only clock backends: Windows Time on
`win32` and chrony on `linux`. Other platforms fail closed. On Linux the check runs exactly:

```bash
LC_ALL=C LANG=C PATH=/usr/bin:/bin /usr/bin/chronyc -n -c tracking
```

The binary path, arguments and three-variable environment are fixed in
`scripts/lighter-acceptance-clock.ts`; no environment variable, flag or file can change
them. `-n` disables DNS and `-c` selects CSV. There is no `-h`, so chronyc talks only to the
local chronyd through its default socket or loopback. Nothing sets the clock, adds or removes
sources, or restarts a service. If `/usr/bin/chronyc` is missing, the check fails.

The check uses the 14 CSV fields in the order of chronyc's text tracking report: reference
ID, address, stratum, ref time (epoch seconds of the last reference update), system time
offset, last offset, RMS offset, frequency, residual frequency, skew, root delay, root
dispersion, update interval and leap status. The policy in `clockPolicy` is unchanged. A
check passes only if all of these hold:

- chronyc exits 0 and prints exactly one 14-field record with plain decimal numbers. Exponents,
  `nan`, localized decimals, CRLF, extra lines and output over 1 KiB are refused.
- Leap status is `Normal` and stratum is an integer from 1 to 15.
- The reference is an NTP server, given as a numeric address. For IPv4 the reference ID must
  equal the address in hex, as chrony reports it. Private and link-local provider servers
  such as `169.254.169.254` or `169.254.169.123` are accepted; no public-address rule applies.
  A zero reference ID, the local reference `7F7F0101`, loopback addresses and reference clocks
  (`PHC0`, `GPS`, ...) are refused.
- The last reference update happened at most 3600 s before the observation. The age is
  computed from the record's own `observedAt`, stamped when chronyc returns. A ref time of 0,
  or one in the future by more than |system offset| + 1 ms, is refused.
- `|system time offset| + root delay / 2 + root dispersion` is at most 2000 ms, the same
  formula and limit as on Windows.

Linux clock records are `version: 2` with `backend: "chronyc-tracking-csv"`. They keep the
raw `command` output, `argv` and `observedAt`. The inspector re-evaluates every record from
that raw output and its `observedAt`, and requires every stored field to match, so an edited
age, source or uncertainty fails. Windows records stay `version: 1` and are re-verified exactly
as before; legacy Windows reports inspect unchanged. A report must use a single clock platform
that matches its recorded `runtime.platform`, which Linux reports must carry. Mixed records
fail inspection.

Before the run, compare the human and CSV views once and run the preflight:

```bash
chronyc -n tracking
LC_ALL=C /usr/bin/chronyc -n -c tracking
bun run scripts/lighter-acceptance-clock.ts      # must print "passed": true and exit 0
```

If it fails, read `failures`, fix chrony with administrator approval, and rerun the preflight.
Never edit the evidence or the policy. The observer re-checks the clock about every 15 minutes
and at the end; a failed check ends the run as diagnostic evidence.

The field order and uncertainty calculation were verified against upstream chrony
4.3. The patched preflight also passed on the locally installed Ubuntu
environment with real chrony 4.8 output from an external NTP reference. The
preflight reported 159 ms of uncertainty. A later cold start reported no
eligible reference and failed closed. Verify the actual host at launch.
[chrony 4.3 source](https://github.com/mlichvar/chrony/blob/4.3/client.c)
[chronyc tracking manual](https://chrony-project.org/doc/4.3/chronyc.html#tracking)

- A completed Linux BTC short sample passed both clock checks and recorded no
  storage faults. Three stale market-stats reconnects reduced feed health to
  84.97%, below the 99% threshold. The sustained observation is still pending.
- The parser verifies IPv4 reference IDs against the address and IPv6 reference
  IDs against chrony's documented address digest. It rejects scoped address
  strings and multicast references. [chrony reference-ID source](https://github.com/mlichvar/chrony/blob/4.3/util.c)
- Reference clocks (including Azure-style PTP/PHC setups) are not accepted. They would need a
  separately reviewed policy.
- Like the Windows check, this reports OS-level synchronization. It is not UTC certification.

## The run

```bash
bun run scripts/accept-lighter.ts --seconds 86400 --symbols BTC
```

- Run it inside `tmux`/`screen` or with `nohup` so SSH drops do not abort it.
- The run is read-only public market data: no keys, no account access.
- Note the VM's timezone/UTC drift in your head, not in the evidence: the report
  measures publication-vs-host offsets itself.

`bun run scripts/accept-lighter.ts --seconds 60 --symbols BTC` first gives the separate
short observation that the foundation gate also requires.

## After 24 hours

1. `bun run scripts/inspect-lighter-acceptance.ts <run-uuid>` and read `report.json`:
   `samplePassed`, `sustainedFeedAccepted`, `healthyFraction`, `longestUnhealthyMs`,
   `maximumClockDriftMs`, disconnect counts.
2. Copy `data/acceptance/<uuid>/report.json` back to the desktop and record the
   result in `docs/AUTOMATION_ROADMAP.md`. For historical context, run `git show 74e02c0^:uptill.txt`.
3. A PASS satisfies the sustained-feed gate for the current criteria. A FAIL is
   diagnostic evidence, never silently retried with changed thresholds.

## What a Linux run does and does not establish

A Linux run plus `inspect-lighter-acceptance.ts` is complete **standalone feed evidence**: a
bound report, hashed captures, replay checks, and chrony clock records re-verified from raw
output.

The composite foundation gate (`scripts/lighter-foundation-gate.ts`, see
[LIGHTER_FOUNDATION_GATE.md](LIGHTER_FOUNDATION_GATE.md)) cannot pass on Linux today. It
re-verifies a Linux clock preflight and requires the short and sustained runs and the current
preflight to share one platform. However, its required software review package is
Windows-specific: it records a `W32Time` service snapshot and Windows process snapshots, and
`lighter-review-bundle.ts` refuses a non-Windows preflight with an explicit message. A Linux
review package format is not implemented.

The observer sources changed with this backend (`scripts/lighter-acceptance-clock.ts`,
`scripts/accept-lighter.ts`). Runs made on earlier sources remain inspectable historical
evidence, but they do not count as current-source observations for the gate.
