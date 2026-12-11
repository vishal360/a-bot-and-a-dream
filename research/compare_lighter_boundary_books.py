"""Compare full resting price/quantity maps at the 22 pinned development file boundaries."""
import argparse
from datetime import datetime, timezone
from pathlib import Path

import duckdb

from audit_lighter_full_hour_windows import DATA, INPUTS
from audit_lighter_run_endings import utc
from collect_lighter_free_depth import bind_file
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes
from verify_lighter_book_state_parity import book_digest, parquet_events

SEAMS = "f4cbe9666173d031db7d460b1f79fb3ca13e00586cf871ea461c15b7a4db9fb0"
SIDES = ("bid", "ask")


def endpoint(frame):
    return {"receiptUtc": utc(frame.receipt_ns), "publicationUtc": utc(frame.publication_ms * 1_000_000),
            "kind": frame.kind, "previousFinalNonce": frame.begin, "finalNonce": frame.nonce}


def replay(db, path, start, opening_only):
    book = {side: {} for side in SIDES}
    first = previous = None
    # On the last hour of each run only its boundary snapshot is needed.
    end = start + (1 if opening_only else 3_600_000_000_000)
    for frame in parquet_events(db, path, end):
        if previous is None:
            require(frame.kind == "snapshot" and frame.receipt_ns == start, "Expected opening snapshot")
        else:
            require(frame.receipt_ns >= previous.receipt_ns and frame.publication_ms >= previous.publication_ms,
                    "Regressing event clock")
            require(frame.kind == "update" and frame.begin == previous.nonce and frame.nonce >= frame.begin,
                    "Unexpected reset or broken in-file update chain")
        for (side, price), size in frame.levels.items():
            if size:
                book[side][price] = size
            else:
                book[side].pop(price, None)
        if first is None:
            first = (endpoint(frame), {side: dict(levels) for side, levels in book.items()})
        previous = frame
    require(first is not None and all(book.values()), "Incomplete source book")
    return first, (endpoint(previous), book)


def compare(left, right, boundary):
    require(left[0] == boundary["left"] and right[0] == boundary["right"], "Endpoint differs from pinned boundary")
    require(left[0]["finalNonce"] == right[0]["finalNonce"], "Endpoints not at same nonce")
    def digest(book):
        return book_digest([sorted(book[side].items(), reverse=side == "bid") for side in SIDES])
    sides = {}
    for side in SIDES:
        old, new = left[1][side], right[1][side]
        differences = []
        for price in sorted(old.keys() | new.keys(), reverse=side == "bid"):
            if old.get(price) != new.get(price):
                differences.append({"price": format(price, "f"), "closingSize": format(old[price], "f") if price in old else None,
                                    "openingSize": format(new[price], "f") if price in new else None})
        sides[side] = {"closingLevels": len(old), "openingLevels": len(new), "differences": differences}
    return {"boundaryUtc": boundary["boundaryUtc"], "nativeNonce": left[0]["finalNonce"], "sides": sides,
            "closingBookSha256": digest(left[1]), "openingBookSha256": digest(right[1])}


def main(output):
    evidence, _ = pinned_json(DATA / "lighter-depth-tied-run-boundaries-dec09.json", SEAMS, 128 * 1024)
    lookup = {row["boundaryUtc"]: row for row in evidence["boundaries"]}
    root = DATA / INPUTS[0][0]
    joins = []
    with duckdb.connect(":memory:", config={"threads": "2", "memory_limit": "512MB",
                                            "autoload_known_extensions": "false", "autoinstall_known_extensions": "false"}) as db:
        for day, first_hour in [("2026-12-02", 3), ("2026-12-03", 10)]:
            closing = None
            for hour in range(first_hour, first_hour + 12):
                name = f"{day}T{hour:02}"
                file = root / name / "book.parquet"
                pin = evidence["sourcePins"][name]
                checked_bytes(file, pin, MAX_PARQUET)
                start = int(datetime.fromisoformat(name).replace(tzinfo=timezone.utc).timestamp()) * 1_000_000_000
                opening, final = replay(db, file, start, hour == first_hour + 11)
                checked_bytes(file, pin, MAX_PARQUET)
                if closing is not None:
                    joins.append(compare(closing, opening, lookup[name + ":00:00Z"]))
                closing = final
    require(len(joins) == len(lookup) == 22, "Expected all internal boundaries")
    report = {"schema": "algory-development-boundary-book-comparison-v1", "market": 1, "boundaryReceiptSha256": SEAMS,
              "sourcePins": evidence["sourcePins"], "boundaries": joins, "recorderContinuityEstablished": False}
    pin = bind_file(output, report)
    print(output, pin)
    for row in joins:
        print(row["boundaryUtc"], *(f"{side}: {s['closingLevels']}/{s['openingLevels']} levels, {len(s['differences'])} differences"
                                    for side, s in row["sides"].items()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    main(parser.parse_args().output)
