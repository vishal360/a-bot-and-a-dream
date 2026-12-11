"""Distinguish native sequence loss from clock qualification at fixed Lighter BTC exits."""
import argparse
from bisect import bisect_left
from pathlib import Path

from audit_lighter_exit_trades import NEAR_NS, plan_cases
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes
from verify_lighter_depth_range import HOUR, clock_rows, database_rows
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS


def compare(rows, start_ns, exit_ns):
    end_ns = start_ns + HOUR
    require(start_ns < exit_ns < end_ns, "Expected an interior exit cutoff")
    prefix = [row for row in rows if row[0] < exit_ns]
    require(prefix, "No preceding depth event at exit")
    stamps, strict, metrics = clock_rows(prefix, start_ns, end_ns)
    require(stamps[-1] == prefix[-1][0], "Strict audit disagreed with input order")
    nonce, publication, root, sequence_breaks = None, None, None, 0
    for received, published_ms, kind, begin, end in prefix:
        timestamp_valid = published_ms * MILLISECOND_NS <= received
        if kind == "snapshot" and type(end) is int and end > 0 and timestamp_valid:
            nonce, publication, root = end, published_ms, received
        elif (kind == "update" and nonce is not None and type(begin) is int and begin == nonce and
              type(end) is int and end >= begin and timestamp_valid and published_ms >= publication):
            nonce, publication = end, published_ms
        else:
            sequence_breaks += nonce is not None
            nonce, publication, root = None, None, None
    received, published_ms, kind, _, recorded_nonce = prefix[-1]
    age = exit_ns - published_ms * MILLISECOND_NS
    strict_root = strict[-1][1]
    legacy = metrics["publicationEqualsReceiptFloor"] == len(stamps)
    observed_transport = 0 <= age <= MAX_AGE_NS and nonce == recorded_nonce and root is not None and not legacy
    following = bisect_left(rows, exit_ns, key=lambda row: row[0])
    before_deadline = following < len(rows) and rows[following][0] < exit_ns + NEAR_NS
    return {"lastReceiptOffsetNs": received - exit_ns, "lastPublicationOffsetNs": -age, "lastNativeEndNonce": recorded_nonce,
            "lastEventType": kind, "sequenceRootReceiptNs": None if root is None or legacy else str(root),
            "sequenceBreaksOnPreviouslyRootedChain": sequence_breaks, "strictRootAtReference": strict_root,
            "ageViolationsBeforeExit": metrics["issues"].get("publication-age", 0),
            "receiptGapViolationsBeforeExit": metrics["issues"].get("receipt-gap", 0),
            "freshLastEventOnObservedNativeChain": observed_transport, "firstFollowingReceiptWithinDeadline": before_deadline}


def verify(archive, diagnostic, diagnostic_pin):
    import duckdb

    plan = plan_cases(diagnostic, diagnostic_pin)
    cases = []
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        for case in plan["cases"]:
            hour = case["exitUtc"][11:13]
            path = archive / f"{case['date']}T{hour}" / "book.parquet"
            archive_pin = case["depthSourceSha256"]
            checked_bytes(path, archive_pin, MAX_PARQUET)
            rows = database_rows(db, path)
            exit_ns = case["exitMs"] * MILLISECOND_NS
            root = compare(rows, exit_ns // HOUR * HOUR, exit_ns)
            checked_bytes(path, archive_pin, MAX_PARQUET)
            cases.append({"exitUtc": case["exitUtc"], "sourceSha256": archive_pin, **root})
    return {"schema": "algory-lighter-exit-nonce-diagnostic-v1", "market": 1, "missingExitReportSha256": diagnostic_pin,
            "cases": cases, "authority": {"clockGateChanged": False, "depthStateVerified": False, "executionCoverageQualified": False,
                                           "fillsAdded": 0, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", type=Path)
    cli.add_argument("diagnostic", type=Path)
    cli.add_argument("diagnostic_sha256")
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    report = verify(args.archive, args.diagnostic, args.diagnostic_sha256)
    print(canonical({"reportSha256": bind_file(args.output, report), **report}).decode(), end="")
