"""Corroborate one normalized book gap with the provider's pinned raw feed."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

from btc_book_signal_coverage import LOOKBACK
from verify_btc_funding_coverage import pinned_json, require

EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
MAX_BYTES = 32 * 1024 * 1024


def utc_micros(value):
    stamp = datetime.fromisoformat(value)
    require(value.endswith("Z"), "UTC timestamp required")
    delta = stamp - EPOCH
    return (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds


def find_raw_gap(raw, start, end, decision):
    previous = None
    markers = rows = 0
    found = None
    for line in raw.decode("ascii").splitlines():
        if not line:
            markers += 1
            continue
        stamp, _, body = line.partition(" ")
        row = json.loads(body)
        current = (utc_micros(stamp), row["timestamp"] * 1000, row["type"])
        require(start <= current[0] < end and (previous is None or previous[0] <= current[0]) and
                row["channel"] == "order_book:1" and type(row["timestamp"]) is int, "Unexpected raw BTC receipt")
        if previous and markers and previous[0] < decision - LOOKBACK and current[0] >= decision:
            require(found is None, "Multiple raw gaps match the decision")
            found = {"lastReceiptUs": previous[0], "lastPublicationUs": previous[1], "nextReceiptUs": current[0],
                     "receiptGapUs": current[0] - previous[0], "markersBetween": markers, "nextMessageKind": current[2]}
        previous, markers = current, 0
        rows += 1
    require(found is not None, "No raw disconnect markers spanning the full feature interval")
    require(found["nextMessageKind"] == "subscribed/order_book", "Raw book did not restart at a snapshot")
    return {**found, "rawRows": rows}


def verify(coverage_path, coverage_pin, receipt_path, receipt_pin, decision_utc):
    coverage, _ = pinned_json(coverage_path, coverage_pin, 2 * 1024 * 1024)
    receipt, _ = pinned_json(receipt_path, receipt_pin, 8192)
    require(coverage["schema"] == "algory-lighter-btc-book-signal-coverage-v1" and
            receipt["schema"] == "algory-tardis-btc-development-slice-v1" and receipt["file"] == "order-book.jsonl" and
            receipt["date"] == decision_utc[:10], "Incompatible source scopes")
    source = receipt_path.parent / receipt["file"]
    require(source.is_file() and 0 < source.stat().st_size == receipt["bytes"] <= MAX_BYTES, "Unexpected raw feed size")
    raw = source.read_bytes()
    require(len(raw) == receipt["bytes"] and hashlib.sha256(raw).hexdigest() == receipt["sha256"], "Raw feed digest mismatch")
    decision = utc_micros(decision_utc)
    start, end = receipt["from"] * 1000, receipt["to"] * 1000
    require(start < decision - LOOKBACK < decision < end, "Raw slice does not enclose both cutoffs")
    matching = [row for row in coverage["days"][receipt["date"]]["decisions"] if row["timeUs"] == decision]
    require(len(matching) == 1, "The requested decision is absent from the pinned audit")
    sample = matching[0]
    result = find_raw_gap(raw, start, end, decision)
    for endpoint in (sample["earlier"], sample["decision"]):
        require(endpoint["receiptUs"] == result["lastReceiptUs"] and endpoint["publicationUs"] == result["lastPublicationUs"],
                "Raw and normalized clock pointers differ")
    require(sample["freshReceiptInstants"] == 0 and sample["largestFreshReceiptGapUs"] == LOOKBACK and
            "receipt-gap" in sample["unavailableReasons"] and sample["imbalanceDeltaPpm"] is None, "Coverage did not refuse the raw gap")
    return {"decisionUtc": decision_utc, "bookCoverageSha256": coverage_pin, "rawSourceSha256": receipt["sha256"], **result}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("coverage", type=Path)
    parser.add_argument("coverage_sha256")
    parser.add_argument("raw_receipt", type=Path)
    parser.add_argument("receipt_sha256")
    parser.add_argument("decision_utc")
    args = parser.parse_args()
    print(json.dumps(verify(args.coverage, args.coverage_sha256, args.raw_receipt, args.receipt_sha256, args.decision_utc), sort_keys=True))
