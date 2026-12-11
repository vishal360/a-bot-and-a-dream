"""Bound a 25-hour extension across December 9 midnight using two pinned receipt gaps."""
from pathlib import Path

import duckdb

from audit_lighter_run_endings import utc
from collect_lighter_free_depth import bind_file, retained
from verify_btc_funding_coverage import require
from verify_lighter_depth_range import HOUR, MAX_AGE_NS

DATA = Path(__file__).resolve().parents[1] / "data"
SOURCES = (
    ("lighter-free-depth-20261206-20261208", "2026-12-08", "7afffb9742a61486b18737e3859b6db951cb09ec4d37c12fa5d079a701de103d"),
    ("p0-dec09-hour21-gap", "2026-12-09", "1a1014d59bc8f775c6b1e027a75402def4371b7863b80b42e7e53a06a6281d10"),
)


def main():
    gaps = []
    with duckdb.connect(":memory:", config={"threads": "2", "memory_limit": "256MB"}) as db:
        for name, day, pin in SOURCES:
            folder = DATA / name / (day + "T21")
            receipt = retained(folder, day, 21)
            require(receipt["sha256"] == pin, "Source no longer matches the pinned BTC hour")
            pair = db.execute("""
                WITH times AS (SELECT DISTINCT received_time FROM read_parquet(?)),
                edges AS (SELECT lag(received_time) OVER (ORDER BY received_time) AS prior, received_time FROM times)
                SELECT prior, received_time FROM edges
                WHERE received_time - prior > ? ORDER BY received_time DESC LIMIT 1
            """, [str(folder / receipt["file"]), MAX_AGE_NS]).fetchone()
            require(pair and all(utc(ns).startswith(day + "T21:") for ns in pair), "Missing expected within-hour gap")
            require(retained(folder, day, 21) == receipt, "Source changed during readback")
            gaps.append({"sourceSha256": pin, "beforeNs": pair[0], "afterNs": pair[1],
                         "beforeUtc": utc(pair[0]), "afterUtc": utc(pair[1]), "gapNs": pair[1] - pair[0]})
    duration = 25 * HOUR
    between = gaps[1]["beforeNs"] - gaps[0]["afterNs"]
    require(0 < between < duration, "Two gaps do not rule out a 25-hour interval between them")
    grid = 300 * 10**9
    post_gap = gaps[1]["afterNs"]
    report = {"scope": "December 9 development extension, receipt-time upper bounds only", "market": 1,
              "gaps": gaps, "maximumGapNs": MAX_AGE_NS, "targetNs": duration, "betweenGapsUpperBoundNs": between,
              "earliestPostGapEndUtc": utc(post_gap + duration),
              "earliestGridEndUtc": utc(((post_gap + grid - 1) // grid) * grid + duration),
              "replayedWindows": 0, "executionQualified": False}
    print(bind_file(DATA / "p0-dec09-hour21-gap" / "extension-bound.json", report))


if __name__ == "__main__":
    main()
