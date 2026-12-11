"""Replay two pinned Lighter depth sources and compare state at shared native nonces."""
import argparse
from collections import Counter
from dataclasses import dataclass
from decimal import Decimal
import hashlib
from heapq import heapify, heappop, heappush
from itertools import groupby
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes, exact_levels
from verify_tardis_btc_ioc_pilot import receive_ticks

MILLISECOND_NS = 1_000_000
MAX_AGE_NS = 1_500 * MILLISECOND_NS
MARKET = 1


@dataclass(frozen=True)
class Event:
    receipt_ns: int
    publication_ms: int
    kind: str
    begin: int | None
    nonce: int
    levels: dict[tuple[str, Decimal], Decimal]


def tardis_events(raw):
    frames = []
    for line in raw.decode("ascii").splitlines():
        if not line:
            frames.append(None)
            continue
        stamp, _, message = line.partition(" ")
        row = json.loads(message)
        kind = {"subscribed/order_book": "snapshot", "update/order_book": "update"}.get(row["type"])
        require(stamp.endswith("Z") and row["channel"] == f"order_book:{MARKET}" and kind is not None,
                "Unexpected Tardis channel or clock")
        book = row["order_book"]
        levels = exact_levels((side, level["price"], level["size"]) for side in ("ask", "bid") for level in book[side + "s"])
        frames.append(Event(receive_ticks(stamp) * 100, row["timestamp"], kind, book.get("begin_nonce"), book["nonce"], levels))
    return frames


def parquet_events(query, file, end_ns):
    cursor = query.execute("""
        SELECT received_time, event_time, event_type, prev_final_update_id, final_update_id, side, price, quantity
        FROM read_parquet(?, file_row_number = true) WHERE received_time < ?
        ORDER BY file_row_number
    """, [str(file), end_ns])
    def rows():
        while batch := cursor.fetchmany(8192):
            yield from batch
    for fields, grouped in groupby(rows(), key=lambda row: row[:5]):
        parts = [row[5:] for row in grouped]
        require(not any(part[0] == "noop" for part in parts) or
                len(parts) == 1 and Decimal(parts[0][1]) == Decimal(parts[0][2]) == 0, "Malformed empty book message")
        levels = exact_levels(part for part in parts if part[0] != "noop")
        yield Event(*fields, levels)


class Ladder:
    """Exact depth with a bounded index for repeated best-price lookups."""
    def __init__(self, bids):
        self.bids = bids
        self.amounts = {}
        self._queued = set()
        self._prices = []

    def _ordered(self, price):
        return price.copy_negate() if self.bids else price

    def clear(self):
        self.amounts.clear()
        self._queued.clear()
        self._prices.clear()

    def set(self, price, quantity):
        if quantity:
            self.amounts[price] = quantity
            if price not in self._queued:
                self._queued.add(price)
                heappush(self._prices, self._ordered(price))
        else:
            self.amounts.pop(price, None)

    def _discard_removed(self):
        while self._prices and self._ordered(self._prices[0]) not in self.amounts:
            self._queued.remove(self._ordered(heappop(self._prices)))

    def best(self):
        if len(self._prices) > 2 * len(self.amounts) + 128:
            self._queued = set(self.amounts)
            self._prices = [self._ordered(price) for price in self._queued]
            heapify(self._prices)
        self._discard_removed()
        return self._ordered(self._prices[0]) if self._prices else None

    def top_five(self):
        shown = []
        for _ in range(5):
            self._discard_removed()
            shown.append(heappop(self._prices))
        for price in shown:
            heappush(self._prices, price)
        return tuple((self._ordered(price), self.amounts[self._ordered(price)]) for price in shown)

    def full_levels(self):
        return sorted(self.amounts.items(), reverse=self.bids)


def book_digest(book):
    def exact_text(value):
        text = format(value, "f")
        return text.rstrip("0").rstrip(".") if "." in text else text
    levels = [[(exact_text(price), exact_text(size)) for price, size in side] for side in book]
    return hashlib.sha256(json.dumps(levels, separators=(",", ":")).encode()).hexdigest()


def replay(events, requested, start_ns, end_ns, *, by_receipt=False, provenance=None, full_book_keys=(), on_rooted=None):
    bids, asks = Ladder(bids=True), Ladder(bids=False)
    sides = {"bid": bids, "ask": asks}
    nonce = publication = None
    clock = start_ns
    states, reasons = {}, Counter()
    roots = rooted_updates = count = 0
    largest_gap = 0
    for frame in events:
        if frame is None:
            nonce = publication = None
            reasons["disconnect-marker"] += 1
            continue
        count += 1
        require(clock <= frame.receipt_ns < end_ns and frame.kind in {"snapshot", "update"} and
                type(frame.nonce) is int and frame.nonce > 0 and type(frame.publication_ms) is int and frame.publication_ms > 0,
                "Invalid order, clock or Lighter identity")
        gap = frame.receipt_ns - clock
        largest_gap = max(largest_gap, gap)
        clock = frame.receipt_ns
        if gap > MAX_AGE_NS:
            nonce = publication = None
            reasons["receipt-gap"] += 1
        if not 0 <= clock - frame.publication_ms * MILLISECOND_NS <= MAX_AGE_NS:
            nonce = publication = None
            reasons["publication-age"] += 1
            continue
        if frame.kind == "snapshot":
            bids.clear()
            asks.clear()
        elif nonce is None or frame.begin != nonce or frame.nonce < nonce or frame.publication_ms < publication:
            reasons["unrooted-update" if nonce is None else "chain-break"] += 1
            nonce = publication = None
            continue
        elif frame.nonce == nonce and any(sides[side].amounts.get(price, 0) != quantity for (side, price), quantity in frame.levels.items()):
            reasons["state-change-without-advance"] += 1
            nonce = publication = None
            continue
        for (side, price), quantity in frame.levels.items():
            sides[side].set(price, quantity)
        bid, ask = bids.best(), asks.best()
        if bid is None or ask is None or bid >= ask:
            nonce = publication = None
            reasons["empty-or-crossed-book"] += 1
            continue
        nonce, publication = frame.nonce, frame.publication_ms
        roots += frame.kind == "snapshot"
        rooted_updates += frame.kind == "update"
        if on_rooted is not None:
            on_rooted(roots, frame)
        key = (clock, publication, nonce) if by_receipt else nonce
        if key not in requested or len(bids.amounts) < 5 or len(asks.amounts) < 5:
            continue
        levels = bids.top_five(), asks.top_five()
        if key in states:
            require(states[key][2] == levels, "Same evidence identity produced two rooted books in one source")
        else:
            states[key] = clock, publication, levels
            if provenance is not None:
                witness = {"root": roots}
                if key in full_book_keys:
                    witness["fullBookSha256"] = book_digest((bids.full_levels(), asks.full_levels()))
                provenance[key] = witness
    require(count > 0, "Empty depth replay")
    result = {"messages": count, "snapshotRoots": roots, "rootedUpdates": rooted_updates, "statesAtSharedNonces": len(states),
              "excluded": dict(reasons), "largestReceiptGapNs": max(largest_gap, end_ns - clock)}
    return states, result


def compare(tardis, alternate, start_ns, end_ns):
    requested = {row.nonce for row in tardis if row is not None} & {row.nonce for row in alternate if row is not None}
    left, raw = replay(tardis, requested, start_ns, end_ns)
    right, parquet = replay(alternate, requested, start_ns, end_ns)
    rows = []
    for nonce in sorted(left.keys() & right.keys()):
        a, b = left[nonce], right[nonce]
        rows.append({"nonce": nonce, "tardisReceiptNs": a[0], "alternateReceiptNs": b[0],
                     "tardisPublicationMs": a[1], "alternatePublicationMs": b[1],
                     "tardisBookSha256": book_digest(a[2]), "alternateBookSha256": book_digest(b[2]),
                     "topFiveMatch": a[2] == b[2], "topOfBookMatch": all(x[0] == y[0] for x, y in zip(a[2], b[2], strict=True))})
    return {"sharedNativeNonces": len(requested), "sharedRootedStates": len(rows),
            "exactTopFive": sum(row["topFiveMatch"] for row in rows), "exactTopOfBook": sum(row["topOfBookMatch"] for row in rows),
            "matchingPublication": sum(row["tardisPublicationMs"] == row["alternatePublicationMs"] for row in rows),
            "largestPublicationDifferenceMs": max((abs(row["tardisPublicationMs"] - row["alternatePublicationMs"]) for row in rows), default=None),
            "largestReceiptDifferenceNs": max((abs(row["tardisReceiptNs"] - row["alternateReceiptNs"]) for row in rows), default=None),
            "tardis": raw, "alternate": parquet, "states": rows}


def verify(tardis_receipt, tardis_pin, alternate_receipt, alternate_pin):
    import duckdb

    tardis, _ = pinned_json(tardis_receipt, tardis_pin, 8192)
    alternate, _ = pinned_json(alternate_receipt, alternate_pin, 8192)
    date = tardis["date"]
    require(date in {"2026-11-01", "2026-12-01"} and
            tardis["schema"] == "algory-tardis-btc-development-slice-v1" and tardis["file"] == "order-book.jsonl" and
            alternate["schema"] == "algory-cryptohft-lighter-btc-parquet-v1" and alternate["date"] == date and
            alternate["hour"] == 0 and alternate["market"] == MARKET and alternate["file"] == f"{date}-00.parquet",
            "Unexpected or mismatched source scope")
    start = receive_ticks(date + "T00:00:00.0000000Z") // 10_000
    require(tardis["from"] == start and tardis["to"] == start + 600_000, "Unexpected observation window")
    raw_url = urlsplit(tardis["url"])
    filters = json.dumps([{"channel": "order_book", "symbols": ["1"]}], separators=(",", ":"))
    require(raw_url.scheme == "https" and raw_url.netloc == "api.tardis.dev" and raw_url.path == "/v1/data-feeds/lighter" and
            parse_qs(raw_url.query) == {"from": [date], "offset": ["0"], "sliceSize": ["10"], "filters": [filters]} and
            not raw_url.fragment, "Unexpected Tardis source URL")
    source_url = urlsplit(alternate["url"])
    require(source_url.scheme == "https" and source_url.netloc == "api.cryptohftdata.com" and source_url.path == "/v1/download" and
            parse_qs(source_url.query) == {"file": [f"lighter/{date}/00/BTC_orderbook.parquet"]} and not source_url.fragment,
            "Unexpected alternate source URL")
    raw = checked_bytes(tardis_receipt.parent / tardis["file"], tardis["sha256"], 32 * 1024 * 1024)
    parquet_file = alternate_receipt.parent / alternate["file"]
    parquet = checked_bytes(parquet_file, alternate["sha256"], MAX_PARQUET)
    require(len(raw) == tardis["bytes"] and len(parquet) == alternate["bytes"] and parquet[:4] == parquet[-4:] == b"PAR1",
            "Unexpected archive sizes or Parquet bytes")
    bindings = [start * MILLISECOND_NS, tardis["to"] * MILLISECOND_NS]
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as query:
        identity = query.execute("SELECT DISTINCT symbol FROM read_parquet(?)", [str(parquet_file)]).fetchall()
        require(identity == [("BTC",)], "Alternate Parquet includes incompatible symbols")
        records = list(parquet_events(query, parquet_file, bindings[1]))
    require(checked_bytes(parquet_file, alternate["sha256"], MAX_PARQUET) == parquet, "Parquet changed during research readback")
    result = compare(tardis_events(raw), records, *bindings)
    return {
        "schema": "algory-lighter-book-state-parity-v1", "date": date, "market": MARKET,
        "inputSha256": {"tardisReceipt": tardis_pin, "tardisRaw": tardis["sha256"],
                        "alternateReceipt": alternate_pin, "alternateParquet": alternate["sha256"]},
        "policy": {"fromMs": start, "toMs": tardis["to"], "maximumPublicationAgeNs": MAX_AGE_NS,
                   "maximumReceiptGapNs": MAX_AGE_NS, "levelsPerSide": 5, "comparisonKey": "native-ending-nonce"},
        **result, "authority": {"developmentOnly": True, "executionCoverageQualified": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tardis_receipt", type=Path)
    parser.add_argument("tardis_receipt_sha256")
    parser.add_argument("alternate_receipt", type=Path)
    parser.add_argument("alternate_receipt_sha256")
    parser.add_argument("output", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    report = verify(args.tardis_receipt, args.tardis_receipt_sha256, args.alternate_receipt, args.alternate_receipt_sha256)
    payload = (json.dumps(report, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if args.verify:
        require(args.output.is_file() and args.output.stat().st_size == len(payload) and args.output.read_bytes() == payload,
                "Alternate state parity report differs")
    else:
        with args.output.open("xb") as stream:
            stream.write(payload)
    print(json.dumps({"reportSha256": hashlib.sha256(payload).hexdigest(), **{k: v for k, v in report.items() if k != "states"}}))
