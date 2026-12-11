"""Check two CryptoHFTData hours and compare a pinned Lighter slice across providers."""
import argparse
from decimal import Decimal
from functools import lru_cache
import hashlib
from itertools import groupby
import json
from pathlib import Path
import re

from verify_btc_book_gap import utc_micros
from verify_btc_funding_coverage import SHA, pinned_json, require

MAX_PARQUET = 64 * 1024 * 1024
LEVEL_NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?")


@lru_cache(maxsize=32_768)
def exact_number(value):
    require(isinstance(value, str) and len(value) <= 40 and LEVEL_NUMBER.fullmatch(value), "Invalid fixed-point archive level")
    return Decimal(value)


def checked_bytes(path, pin, maximum):
    require(isinstance(pin, str) and SHA.fullmatch(pin) and path.is_file() and
            0 < path.stat().st_size <= maximum, "Missing or oversized archive evidence")
    body = path.read_bytes()
    require(0 < len(body) <= maximum and hashlib.sha256(body).hexdigest() == pin, "Archive evidence digest differs")
    return body


def exact_levels(rows):
    levels = {}
    for side, raw_price, raw_quantity in rows:
        price, quantity = exact_number(raw_price), exact_number(raw_quantity)
        require(side in {"ask", "bid"} and price.is_finite() and quantity.is_finite() and
                price > 0 and quantity >= 0 and (side, price) not in levels, "Invalid or repeated level")
        levels[(side, price)] = quantity
    return levels


def raw_updates(body, start_ms, end_ms):
    events = {}
    previous = start_ms * 1000
    for line in body.decode("ascii").splitlines():
        if not line:
            continue
        stamp, _, message = line.partition(" ")
        clock = utc_micros(stamp)
        event = json.loads(message)
        require(previous <= clock < end_ms * 1000 and event["channel"] == "order_book:1" and
                event["type"] in {"update/order_book", "subscribed/order_book"}, "Unexpected raw cross-check row")
        previous = clock
        if event["type"] == "subscribed/order_book":
            continue
        book = event["order_book"]
        key = (event["timestamp"], book["begin_nonce"], book["nonce"])
        require(all(type(value) is int and value > 0 for value in key) and key not in events and
                key[0] * 1000 <= clock and key[1] < key[2], "Invalid raw update identity")
        events[key] = exact_levels((side, row["price"], row["size"]) for side in ("ask", "bid") for row in book[side + "s"])
    return events


def compare_updates(raw, alternate):
    overlaps = raw.keys() & alternate.keys()
    mismatched = sum(raw[key] != alternate[key] for key in overlaps)
    return {"rawUpdates": len(raw), "alternateUpdatesInPublicationRange": len(alternate),
            "sharedEndingNonces": len({key[2] for key in raw} & {key[2] for key in alternate}),
            "sharedNonceRanges": len({key[1:] for key in raw} & {key[1:] for key in alternate}),
            "sharedNativeUpdates": len(overlaps), "exactLevelMatches": len(overlaps) - mismatched,
            "mismatchedLevelUpdates": mismatched}


def hour_summary(query, source):
    return query.execute("""
        WITH events AS (
            SELECT received_time, event_time, event_type, final_update_id, prev_final_update_id, transaction_time,
                   min(file_row_number) AS ordinal, count(*) AS levels
            FROM read_parquet(?, file_row_number = true)
            WHERE symbol = 'BTC'
            GROUP BY ALL
        ), ordered AS (
            SELECT *, lag(final_update_id) OVER (ORDER BY ordinal) AS previous_nonce,
                      lag(received_time) OVER (ORDER BY ordinal) AS last_receipt
            FROM events
        )
        SELECT count(*) AS messages, sum(levels) AS levels,
           count(*) FILTER (WHERE event_type = 'snapshot') AS snapshot_messages,
           count(*) FILTER (WHERE event_type = 'update' AND prev_final_update_id IS NULL) AS updatesWithoutBeginNonce,
           count(*) FILTER (WHERE event_type = 'update' AND prev_final_update_id IS NOT NULL AND
                             (previous_nonce IS NULL OR previous_nonce IS DISTINCT FROM prev_final_update_id)) AS updateChainBreaks,
           count(*) FILTER (WHERE event_time = received_time // 1000000) AS publicationEqualsReceiptFloor,
           count(*) FILTER (WHERE event_time * 1000000 > received_time) AS publicationAfterReceipt,
           count(*) FILTER (WHERE received_time < last_receipt) AS receiptRegressions,
           max(received_time - last_receipt) AS largestInternalReceiptGapNs
        FROM ordered
    """, [str(source)])


def verify(older, older_pin, recent, recent_pin, receipt_path, receipt_pin):
    import duckdb

    for file, pin in ((older, older_pin), (recent, recent_pin)):
        data = checked_bytes(file, pin, MAX_PARQUET)
        require(data[:4] == data[-4:] == b"PAR1", "Expected Parquet evidence")
    receipt, _ = pinned_json(receipt_path, receipt_pin, 8192)
    require(receipt["schema"] == "algory-tardis-btc-development-slice-v1" and receipt["date"] == "2026-11-01" and
            receipt["file"] == "order-book.jsonl" and (receipt["from"], receipt["to"]) == (1793535540000, 1793535780000),
            "Unexpected cross-provider sample scope")
    raw = checked_bytes(receipt_path.parent / receipt["file"], receipt["sha256"], 4 * 1024 * 1024)
    require(len(raw) == receipt["bytes"], "Cross-provider source size differs")
    source = raw_updates(raw, receipt["from"], receipt["to"])
    require(bool(source), "Cross-provider raw sample has no comparable updates")

    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as query:
        hours = {}
        for label, path in (("older", older), ("recent", recent)):
            outcome = hour_summary(query, path)
            hours[label] = dict(zip((item[0] for item in outcome.description), outcome.fetchone(), strict=True))
            require(hours[label]["messages"] > 0, "No BTC messages in the Parquet hour")
        window = query.execute("""
            SELECT event_time, prev_final_update_id, final_update_id, side, price, quantity
            FROM read_parquet(?, file_row_number = true)
            WHERE symbol = 'BTC' AND event_type = 'update' AND event_time BETWEEN ? AND ?
            ORDER BY event_time, prev_final_update_id, final_update_id, file_row_number
        """, [str(recent), min(x[0] for x in source), max(x[0] for x in source)]).fetchall()
    normalized = {key: exact_levels(row[3:] for row in rows if row[3] != "noop")
                  for key, rows in groupby(window, key=lambda row: row[:3])}
    overlap = compare_updates(source, normalized)
    require(overlap["sharedNativeUpdates"] > 0, "Archive samples have no shared native updates")
    return {"schema": "algory-lighter-alternate-archive-check-v1",
            "inputSha256": {"olderParquet": older_pin, "recentParquet": recent_pin, "rawReceipt": receipt_pin, "rawBody": receipt["sha256"]},
            "hours": hours, "overlap": overlap, "authority": {"developmentOnly": True, "strategyScored": False, "executionCoverageQualified": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("older", type=Path)
    parser.add_argument("older_sha256")
    parser.add_argument("recent", type=Path)
    parser.add_argument("recent_sha256")
    parser.add_argument("raw_receipt", type=Path)
    parser.add_argument("raw_receipt_sha256")
    args = parser.parse_args()
    result = verify(args.older, args.older_sha256, args.recent, args.recent_sha256, args.raw_receipt, args.raw_receipt_sha256)
    print(json.dumps(result, sort_keys=True, separators=(",", ":")))
