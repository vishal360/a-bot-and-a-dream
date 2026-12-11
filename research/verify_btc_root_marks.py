"""Check each BTC root valuation sample with independent Decimal replay arithmetic."""

import argparse
import hashlib
import json
from decimal import Decimal, ROUND_FLOOR
from pathlib import Path


STALE_MS = 5000


def pinned(path, digest):
    data = path.read_bytes()
    if len(data) > 16 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Exact-byte pin mismatch or oversized input: {path.name}")
    return json.loads(data, parse_float=Decimal)


def observation(row, frame, price):
    return {"frame": row["sequence"], "receivedMs": row["clock"]["wall"],
            "publicationMs": frame["timestamp"], "price": Decimal(price)}


def fresh(price, received, boundary, mono):
    return price and 0 <= mono - received <= STALE_MS and -2000 <= boundary - price["publicationMs"] <= STALE_MS


def causal(price, boundary):
    return price and price["publicationMs"] <= price["receivedMs"] <= boundary and boundary - price["publicationMs"] <= STALE_MS


def micros(price, quantity):
    return int((price["price"] * quantity * 1_000_000).to_integral_value(rounding=ROUND_FLOOR)) if price else None


def compare(capture, report):
    manifest, frames = capture["manifest"], capture["frames"]
    market, = manifest["markets"]
    if (market["market_id"], market["symbol"], manifest["marketStats"], manifest["staleMs"]) != (1, "BTC", True, STALE_MS):
        raise ValueError("Wrong Lighter market or freshness")
    if report["captureId"] != manifest["id"] or report["retainedFrames"] != len(frames):
        raise ValueError("Wrong connection root")
    request = report["request"]
    quantity = Decimal(request["quantity"])
    samples = []
    bids, asks = {}, {}
    nonce = None
    book_price = stats_price = causal_bid = None
    book_mono = stats_mono = 0
    index = 0
    for boundary in range(request["fromMs"], request["toMs"], request["stepMs"]):
        while index < len(frames) and frames[index]["clock"]["wall"] <= boundary:
            row = frames[index]
            index += 1
            frame = json.loads(row["raw"])
            if index != row["sequence"]:
                raise ValueError("Bad frame sequence")
            if frame["channel"] == "order_book:1":
                data = frame["order_book"]
                if frame["type"] == "subscribed/order_book":
                    if nonce is not None:
                        raise ValueError("Repeated root")
                elif nonce is None or nonce != data["begin_nonce"] or data["nonce"] < nonce:
                    raise ValueError("Broken book nonce")
                nonce = data["nonce"]
                for label, side in (("bids", bids), ("asks", asks)):
                    for level in data[label]:
                        price = Decimal(level["price"])
                        if Decimal(level["size"]):
                            side[price] = level["size"]
                        else:
                            side.pop(price, None)
                if not bids or not asks or max(bids) >= min(asks):
                    raise ValueError("Invalid top of book")
                book_price = observation(row, frame, max(bids))
                book_mono = row["clock"]["mono"]
                if causal(book_price, row["clock"]["wall"]):
                    causal_bid = book_price
            elif frame["channel"] == "market_stats:1":
                stats_price = observation(row, frame, frame["market_stats"]["mark_price"])
                stats_mono = row["clock"]["mono"]
        last_clock = frames[index - 1]["clock"]
        mono = last_clock["mono"] + boundary - last_clock["wall"]
        paper = stats_price if fresh(book_price, book_mono, boundary, mono) and fresh(stats_price, stats_mono, boundary, mono) else None
        replay = causal_bid if causal(causal_bid, boundary) else None
        common = paper if causal(paper, boundary) else None
        paper_value, bid_value, common_value = (micros(price, quantity) for price in (paper, replay, common))
        samples.append({"t": boundary, "paper": paper, "replay": replay,
                        "paperValueMicros": None if paper_value is None else str(paper_value),
                        "replayBidValueMicros": None if bid_value is None else str(bid_value),
                        "researchCommonMarkMicros": None if common_value is None else str(common_value),
                        "paperMinusReplayMicros": None if None in (paper_value, bid_value) else str(paper_value - bid_value),
                        "paperMinusCommonMicros": None if None in (paper_value, common_value) else str(paper_value - common_value)})
    if len(samples) != len(report["samples"]) or index != report["replayedFrames"]:
        raise ValueError("Sample or frame count differs")
    for expected, actual in zip(samples, report["samples"]):
        if expected != actual:
            raise ValueError(f"Independent mark reconciliation mismatch at {expected['t']}")
    paired = [int(row["paperMinusReplayMicros"]) for row in samples if row["paperMinusReplayMicros"] is not None]
    common = [int(row["paperMinusCommonMicros"]) for row in samples if row["paperMinusCommonMicros"] is not None]
    summary = {"plannedSamples": len(samples), "pairedPaperAndBid": len(paired),
               "pairedDivergent": sum(value != 0 for value in paired), "commonMarkSamples": len(common),
               "commonMarkMismatches": sum(value != 0 for value in common),
               "nonCausalPaperSamples": sum(row["paper"] is not None and row["researchCommonMarkMicros"] is None for row in samples)}
    if summary != report["summary"]:
        raise ValueError("Summary differs from verified samples")
    return {"verified": True, "samples": len(samples), "deltaMinMicros": min(paired, default=None),
            "deltaMaxMicros": max(paired, default=None), "commonMarkMismatches": summary["commonMarkMismatches"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("capture_sha256")
    parser.add_argument("report", type=Path)
    parser.add_argument("report_sha256")
    args = parser.parse_args()
    capture = pinned(args.capture, args.capture_sha256)
    report = pinned(args.report, args.report_sha256)
    if report["captureSha256"] != args.capture_sha256 or report["schema"] != "algory-btc-mark-parity-v1":
        raise ValueError("Mark report identity mismatch")
    print(json.dumps(compare(capture, report)))
