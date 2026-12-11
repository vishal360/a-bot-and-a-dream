# P6: detecting a stopped fixture collector

The independent archive reader reports **`recorder-stale`** when publication and watchdog checks are current but the recorder misses its heartbeat deadline. This observation localizes the loss to the recorder status path. A crashed process, a hung process, and a failure to replace the status file can look identical to the reader.

## What distinguishes the layers

Compare consecutive receipts for the same run. The publisher sets `publishedAt` on each publication. The watchdog sets `watch.checkedAt` on each check; it reads `watch.heartbeatAt` and counters from the collector's status and hashes the status bytes into `watch.sourceSha256`.

| Observation in a nonterminal run | Reader result |
| --- | --- |
| No publication for more than 45 seconds | `publisher-stale`; collector state unknown |
| Publication continues, but the last watchdog check is more than 45 seconds old | `watchdog-stale`; collector state unknown |
| Publication and watchdog checks advance; the recording heartbeat, source digest and counters freeze past the recording deadline | `recorder-stale` |

A flat frame count alone does not establish heartbeat loss. The recorder deadline is **strictly over** 45 seconds in recording, 60 seconds in startup, or 1,800 seconds in verification. Between checks, the reader can already see the last sample age past its deadline. On the next check, the watchdog itself changes `watch.state` to `stale`. Both paths now produce the same reader state. A watchdog-reported stale sample must retain a nonterminal recorder phase, valid status digest, and a heartbeat already overdue at `checkedAt`; recording also requires valid counters. A missing or inconsistent sample cannot establish collector loss.

## Reproduce locally

With Python 3.11+ and Bun on PATH, run from the repository root:

```sh
python -B -m unittest discover -s scripts/azure -p test_btc_archive_monitor.py -v
```

The process test starts a synthetic status writer and the repository's Bun watchdog in follow mode. After the reader sees healthy, the test kills only the writer and keeps calling the normal publish and inspect functions against an in-memory blob. It allows 60 seconds for a fresh watchdog-reported stale observation using the actual 45-second recording deadline. It compares the reader's heartbeat, counters and digest with the stopped writer's last file, checks that publication and watchdog timestamps advanced, and requires healthy recovery with a newer heartbeat and count after restarting the fixture. If Bun is absent the process test is skipped.

This is single-host detection evidence. The only process death known directly is the fixture writer killed by the test. The [separate-host collector drill](WATCHDOG_COLLECTOR_DELIVERY.md) subsequently verified Windows delivery. Human acknowledgement was recorded only for the earlier publisher outage.

The [separate-host collector-loss drill](WATCHDOG_COLLECTOR_DELIVERY.md) subsequently verified delivery to a Windows reader through Azure Portal Run Command. Human acknowledgement remains untested.
