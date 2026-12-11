"""Replay the two pinned BTC development receipt spans, including their partial files."""
import argparse
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import duckdb

from audit_lighter_full_hour_windows import DATA, INPUTS
from audit_lighter_run_boundaries import event, join_events
from audit_lighter_run_endings import utc
from collect_lighter_free_depth import bind_file
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes
from verify_lighter_book_state_parity import book_digest
from verify_lighter_depth_range import database_rows

SOURCE = "lighter-longest-receipt-spans-20261209.json"
PIN = "377be4a60e023eaa1c1e7e1263a4930cdfcdf978f993ef4c50024425f71ccb93"


def ticks(stamp):
    whole, frac = stamp[:-1].split(".")
    return int(datetime.fromisoformat(whole + "+00:00").timestamp()) * 10**9 + int(frac)


def book(db, path, root, end):
    # Keep the last physical write; reconcile alternate decimal spellings in row order.
    rows = db.execute("""
        SELECT side, price, arg_max(quantity, file_row_number), max(file_row_number)
        FROM read_parquet(?, file_row_number=true)
        WHERE received_time BETWEEN ? AND ? AND side != 'noop'
        GROUP BY side, price ORDER BY max(file_row_number)
    """, [str(path), root, end]).fetchall()
    sides = {"bid": {}, "ask": {}}
    for side, price, quantity, _ in rows:
        price, quantity = Decimal(price), Decimal(quantity)
        if quantity:
            sides[side][price] = quantity
        else:
            sides[side].pop(price, None)
    return sides


def audit(db, span, limit):
    lo, hi = (ticks(span[key]) for key in ("firstReceiptUtc", "lastReceiptUtc"))
    require(hi - lo == span["durationNs"], "Duration differs")
    files, seams, roots = [], [], []
    previous = closing = None
    for hour, pin in sorted(span["sourcePins"].items()):
        path = DATA / INPUTS[0][0] / hour / "book.parquet"
        checked_bytes(path, pin, MAX_PARQUET)
        rows = database_rows(db, path)
        part = [r for r in rows if lo <= r[0] <= hi]
        first, last = part[0], part[-1]
        if first[0] == lo:
            before = rows[rows.index(first) - 1]
            require(before[0] < lo - limit, "No preceding break")
            start_gap = join_events(before, first, part[1], limit)
        if last[0] == hi:
            after = rows[rows.index(last) + 1]
            require(after[0] > hi + limit, "No following break")
            end_gap = join_events(last, after, None, limit)
        require(first[2] == "snapshot" and all(r[2] == "update" for r in part[1:]),
                "Unexpected internal snapshot arrangement")
        roots.append(event(first))
        if previous is not None:
            identity = join_events(previous, first, part[1], limit)
            opening = book(db, path, first[0], first[0])
            def digest(sides):
                return book_digest([sorted(sides["bid"].items(), reverse=True), sorted(sides["ask"].items())])
            identity.update(hour=hour, closingBookSha256=digest(closing), openingBookSha256=digest(opening),
                            closingLevels={s: len(v) for s, v in closing.items()},
                            differentLevels={s: sum(closing[s].get(p) != opening[s].get(p)
                                                   for p in closing[s].keys() | opening[s].keys()) for s in opening})
            seams.append(identity)
        if last[0] != hi:
            closing = book(db, path, first[0], last[0])
        ages = [r[0] - r[1] * 10**6 for r in part]
        gaps = [b[0] - a[0] for a, b in zip(part, part[1:])]
        files.append(dict(hour=hour, events=len(part), last=event(last), minAgeNs=min(ages), maxAgeNs=max(ages),
                          maxGapNs=max(gaps), ageFailures=sum(not 0 <= age <= limit for age in ages),
                          gapFailures=sum(not 0 <= gap <= limit for gap in gaps),
                          invalidFinalNonces=sum(r[4] is None or r[4] <= 0 for r in part),
                          updateLinkFailures=sum(b[3] != a[4] or b[4] < b[3] for a, b in zip(part, part[1:])),
                          publicationRegressions=sum(b[1] < a[1] for a, b in zip(part, part[1:])),
                          allPublicationsEqualReceiptFloor=all(r[1] == r[0] // 10**6 for r in part)))
        previous = last
        checked_bytes(path, pin, MAX_PARQUET)
    return dict(firstReceiptUtc=utc(lo), lastReceiptUtc=utc(hi), precedingGap=start_gap, followingGap=end_gap,
                files=files, snapshotRoots=roots, seams=seams)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    spec, _ = pinned_json(DATA / SOURCE, PIN, 1 << 16)
    require(spec["developmentOnly"] and spec["market"] == 1, "Scope differs")
    with duckdb.connect(":memory:", config={"threads": "2", "memory_limit": "512MB",
                                            "autoload_known_extensions": "false", "autoinstall_known_extensions": "false"}) as db:
        results = [audit(db, span, spec["maxGapNs"]) for span in spec["candidates"]]
    print(bind_file(args.output, dict(inputSha256=PIN, developmentOnly=True, continuousRecorderLineageVerified=False,
                                      executionQualified=False, candidates=results)))
