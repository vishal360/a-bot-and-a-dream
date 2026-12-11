"""Check one missing Lighter BTC exit against a separate, rooted Tardis tape."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from collect_lighter_free_depth import bind_file
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import checked_bytes
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, book_digest, replay, tardis_events

DAY = "2026-12-01"
START_MS = 1796083200000
END_MS = START_MS + 558 * 60_000
ENTRY_MS, EXIT_MS = START_MS + 520 * 60_000, START_MS + 550 * 60_000
DELAY_MS, DEADLINE_MS = 700, 2500
SCHEMA = "algory-tardis-lighter-exit-source-v1"
ROOT_SHA256 = "c46b675ca7fcf0cd9f11878683a191a4bba9217be4f30d67db7a57d449b20e9f"


def slice_paths(week, midnight):
    yield 0, 10, midnight
    yield 10, 8, week / "tardis-dec1-backfill/0010"
    for minute in range(18, 518, 10):
        yield minute, 10, week / "tardis-dec1-backfill" / f"{minute:04d}"
    for minute in range(518, 558, 10):
        yield minute, 10, week / f"tardis-dec1-{minute // 60:02d}{minute % 60:02d}"


def make_inventory(week, midnight):
    sources = []
    for offset, minutes, folder in slice_paths(week, midnight):
        raw = (folder / "receipt.json").read_bytes()
        require(0 < len(raw) <= 8192, "Invalid receipt size")
        sources.append({"minute": offset, "minutes": minutes, "receiptSha256": hashlib.sha256(raw).hexdigest()})
    return {"schema": SCHEMA, "date": DAY, "market": 1, "fromMs": START_MS, "toMs": END_MS, "sources": sources}


def read_page(folder, offset, minutes, receipt_pin):
    source, _ = pinned_json(folder / "receipt.json", receipt_pin, 8192)
    start = START_MS + offset * 60_000
    stop = start + minutes * 60_000
    require(source["schema"] == "algory-tardis-btc-development-slice-v1" and source["date"] == DAY and
            source["from"] == start and source["to"] == stop and source["file"] == "order-book.jsonl" and
            source["scope"] == "local-development-only", "Wrong independent raw source scope")
    if offset == 0:
        require(source["sha256"] == ROOT_SHA256, "Midnight root differs from the preexisting independent pin")
    url = urlsplit(source["url"])
    params = {"from": [DAY], "offset": [str(offset)], "sliceSize": [str(minutes)],
              "filters": ['[{"channel":"order_book","symbols":["1"]}]']}
    require(url.scheme == "https" and url.netloc == "api.tardis.dev" and url.path == "/v1/data-feeds/lighter" and
            parse_qs(url.query) == params and not url.fragment, "Wrong independent raw source URL")
    raw = checked_bytes(folder / source["file"], source["sha256"], 32 * 1024 * 1024)
    require(len(raw) == source["bytes"], "Independent source size differs")
    events = tardis_events(raw)
    require(any(event is not None for event in events) and all(event is None or
            start * MILLISECOND_NS <= event.receipt_ns < stop * MILLISECOND_NS for event in events),
            "Independent source has no events or leaves its receipt window")
    return events


def key(event):
    return event.receipt_ns, event.publication_ms, event.nonce


def decision_keys(events, decision_ms):
    decision = decision_ms * MILLISECOND_NS
    earlier, later = None, []
    for event in events:
        if event is None:
            continue
        if event.receipt_ns < decision:
            earlier = event
        elif ((decision_ms + DELAY_MS) * MILLISECOND_NS <= event.receipt_ns < (decision_ms + DEADLINE_MS) * MILLISECOND_NS
              and event.publication_ms > decision_ms):
            later.append(key(event))
    reference = key(earlier) if earlier and decision - earlier.publication_ms * MILLISECOND_NS <= MAX_AGE_NS else None
    return reference, later


def summarize(decisions, states, provenance):
    def point(identity):
        if identity not in states:
            return None
        receipt, published, book = states[identity]
        return {"receiptNs": str(receipt), "publicationMs": published, "nonce": identity[2],
                "snapshotRoot": provenance[identity]["root"], "topFiveSha256": book_digest(book)}

    paired = []
    for decision, (reference, candidates) in decisions.items():
        execution = next((point(candidate) for candidate in candidates if candidate in states), None)
        paired.append({"decisionMs": decision, "reference": point(reference), "execution": execution})
    points = [pair[slot] for pair in paired for slot in ("reference", "execution")]
    same_root = all(points) and len({observation["snapshotRoot"] for observation in points}) == 1
    return paired, same_root


def verify(inventory_path, inventory_pin, week, midnight):
    inventory, _ = pinned_json(inventory_path, inventory_pin, 64 * 1024)
    slots = list(slice_paths(week, midnight))
    require(inventory["schema"] == SCHEMA and inventory["date"] == DAY and inventory["market"] == 1 and
            inventory["fromMs"] == START_MS and inventory["toMs"] == END_MS and
            [(source["minute"], source["minutes"]) for source in inventory["sources"]] == [slot[:2] for slot in slots],
            "Wrong or interrupted independent source inventory")

    def page(index):
        offset, minutes, folder = slots[index]
        return read_page(folder, offset, minutes, inventory["sources"][index]["receiptSha256"])

    decisions = {ENTRY_MS: decision_keys(page(len(slots) - 4), ENTRY_MS),
                 EXIT_MS: decision_keys(page(len(slots) - 1), EXIT_MS)}
    requested = {candidate for reference, candidates in decisions.values() for candidate in [reference, *candidates] if candidate}
    frames = (event for index in range(len(slots)) for event in page(index))
    provenance = {}
    states, audit = replay(frames, requested, START_MS * MILLISECOND_NS, END_MS * MILLISECOND_NS,
                           by_receipt=True, provenance=provenance)
    paired, same_root = summarize(decisions, states, provenance)
    return {"schema": "algory-tardis-lighter-exit-replay-v1", "market": 1, "sourceSha256": inventory_pin,
            "fromMs": START_MS, "toMs": END_MS, "sourceSlices": len(slots), "decisionPairs": paired,
            "sameRootThroughHoldingWindow": bool(same_root), "audit": audit, "developmentOnly": True,
            "modeledFillsAdded": 0, "settlementVerified": False, "ordersAuthorized": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("week", type=Path)
    parser.add_argument("midnight", type=Path)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--inventory-sha256")
    args = parser.parse_args()
    if args.report and args.inventory_sha256:
        report = verify(args.inventory, args.inventory_sha256, args.week, args.midnight)
        print(json.dumps({"reportSha256": bind_file(args.report, report), **report}, sort_keys=True))
    elif not args.report and not args.inventory_sha256:
        print(bind_file(args.inventory, make_inventory(args.week, args.midnight)))
    else:
        parser.error("Supply both --report and --inventory-sha256 for the pinned replay")
