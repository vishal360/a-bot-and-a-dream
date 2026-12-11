"""Locate the strict root loss between the Dec 4 entry and exit on one pinned development hour."""
from bisect import bisect_left
from datetime import datetime, timezone
from pathlib import Path

import duckdb

from verify_btc_funding_coverage import require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, parquet_events, replay
from verify_lighter_depth_range import HOUR, SECOND, clock_rows, database_rows
from verify_lighter_recovery_matrix import NEAR_NS, exit_cutoff_keys, select_witnesses

SOURCE = (Path(__file__).resolve().parents[1] / "data/lighter-free-depth-week-20261128-20261204"
          / "2026-12-04T18/book.parquet")
PIN = "4c1d6a79ea788e6d5ff338d9b1da6672de20da3ee1f8da041418ded93f822adc"
START = int(datetime(2026, 12, 4, 18, tzinfo=timezone.utc).timestamp()) * SECOND
ENTRY, EXIT = START + 900 * SECOND, START + 2700 * SECOND


def utc(ns):
    seconds, nanos = divmod(ns, SECOND)
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%H:%M:%S") + f".{nanos:09d}Z"


def main():
    checked_bytes(SOURCE, PIN, MAX_PARQUET)
    with duckdb.connect(config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false"}) as db:
        rows = database_rows(db, SOURCE)
        clocks, lineage, _ = clock_rows(rows, START, START + HOUR)
        left, right = bisect_left(clocks, ENTRY), bisect_left(clocks, EXIT)
        first = next(i for i in range(left, right) if lineage[i][1] is None)
        previous, failed = rows[first - 1], rows[first]
        require(lineage[left - 1][1] == lineage[first - 1][1] == 1, "Missing original entry root")
        endpoints = [exit_cutoff_keys(rows, cutoff) for cutoff in (ENTRY, EXIT)]
        keys = {(r[0], r[1], r[4]) for r in (previous, failed)}
        for reference, candidates in endpoints:
            keys.add(reference)
            keys.update(candidates)
        stop = EXIT + NEAR_NS
        states, audit = replay(parquet_events(db, SOURCE, stop), keys, START, stop, by_receipt=True)
    checked_bytes(SOURCE, PIN, MAX_PARQUET)
    require((previous[0], previous[1], previous[4]) in states and
            (failed[0], failed[1], failed[4]) not in states and audit["snapshotRoots"] == 1,
            "Clock transition differs from strict book replay")
    print("source sha256", PIN)
    for name, cutoff, (reference, candidates) in zip(("entry", "exit"), (ENTRY, EXIT), endpoints, strict=True):
        witness = select_witnesses(states, reference, candidates, cutoff)
        print(name, "latest prior receipt", utc(reference[0]), "strict", witness)
    print("last rooted", utc(previous[0]), "publication", utc(previous[1] * MILLISECOND_NS), "nonce", previous[4])
    print("first unrooted", utc(failed[0]), "publication", utc(failed[1] * MILLISECOND_NS),
          "begin/end nonces", failed[3:], "gap ns", failed[0] - previous[0],
          "publication age ns", failed[0] - failed[1] * MILLISECOND_NS)
    hold_clocks = [ENTRY, *clocks[left:right], EXIT]
    gaps = [b - a for a, b in zip(hold_clocks, hold_clocks[1:])]
    print("hold max gap ns", max(gaps), "gap breaches", sum(gap > MAX_AGE_NS for gap in gaps),
          "publication-age breaches", sum(not 0 <= clocks[i] - lineage[i][0] <= MAX_AGE_NS for i in range(left, right)))
    print("hold messages", right - left, "rooted", sum(root is not None for _, root, _ in lineage[left:right]),
          "strict replay roots through exit deadline", audit["snapshotRoots"])


if __name__ == "__main__":
    main()
