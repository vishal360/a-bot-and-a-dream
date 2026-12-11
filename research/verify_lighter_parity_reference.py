"""Reproduce the Tardis half of a state-parity report with the exact IOC oracle."""
import argparse
from decimal import Decimal, localcontext
import json
from pathlib import Path

from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import checked_bytes
from verify_lighter_book_state_parity import book_digest
from verify_tardis_btc_ioc_pilot import read_rows, selected_books


def verify(report_path, report_pin, raw_path):
    report, _ = pinned_json(report_path, report_pin, 8 * 1024 * 1024)
    require(report["schema"] == "algory-lighter-book-state-parity-v1" and report["market"] == 1, "Wrong state-parity report")
    rows = read_rows(checked_bytes(raw_path, report["inputSha256"]["tardisRaw"], 32 * 1024 * 1024))
    states = report["states"]
    require(0 < len(states) == report["sharedRootedStates"] == len({row["nonce"] for row in states}), "Missing or repeated parity states")
    by_source_key = {(ticks * 100, meta["publishedMs"], meta["nonce"]): i for i, (ticks, _, meta) in enumerate(rows)}
    requested = {by_source_key[(row["tardisReceiptNs"], row["tardisPublicationMs"], row["nonce"])]: row for row in states}
    books = selected_books(rows, set(requested), 5)
    with localcontext() as context:
        context.prec = 100
        for index, row in requested.items():
            book = [[(Decimal(p.numerator) / Decimal(p.denominator), Decimal(q.numerator) / Decimal(q.denominator))
                     for p, q in side] for side in books[index]]
            digest = book_digest(book)
            require(digest == row["tardisBookSha256"] and
                    (digest == row["alternateBookSha256"]) == row["topFiveMatch"], "Exact reference book differs from parity witness")
    return {"reportSha256": report_pin, "independentlyReplayedStates": len(requested)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("report_sha256")
    parser.add_argument("tardis_raw", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(args.report, args.report_sha256, args.tardis_raw)))
