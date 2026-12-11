"""Rebuild the matched study's first-four-hour holding paths from raw book messages."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from btc_execution_cost_envelope import DATES, file_sha256, parse_book, pinned_snapshot_days, read_snapshots
from collect_lighter_free_depth import bind_file, canonical, write_new
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import checked_bytes
from verify_lighter_book_state_parity import MAX_AGE_NS, book_digest, replay, tardis_events

MINUTE_MS = 60_000
MINUTE_US = MINUTE_MS * 1_000
MAX_EXIT_MINUTE = 240
PREFIX_MINUTES = MAX_EXIT_MINUTE + 1
SLICE_MINUTES = 10
SCHEMA = "algory-lighter-raw-holding-prefix-v1"


def day_ms(day):
    return int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp()) * 1000


def study_paths(scope, day, max_exit_minute=MAX_EXIT_MINUTE):
    midnight = day_ms(day) * 1_000
    paths = [row for row in scope["days"][day]["paths"] if row["exitUs"] <= midnight + max_exit_minute * MINUTE_US]
    require(all(midnight <= row["decisionUs"] < row["exitUs"] and row["exitUs"] - row["decisionUs"] == 30 * MINUTE_US
                and row["exitUs"] % MINUTE_US == 0
                and type(row["kept"]) is bool and type(row["proxyContinuous"]) is bool for row in paths),
            "Unexpected holding paths in the selected prefix")
    require(len({row["decisionUs"] for row in paths}) == len(paths), "Duplicate selected holding path")
    return sorted(paths, key=lambda row: row["decisionUs"])


def plan(holding, holding_pin, all_retained_holds=False, *, complete_sample_days=False):
    scope, _ = pinned_json(holding, holding_pin, 256 * 1024)
    require(scope["schema"] == "algory-lighter-btc-matched-holding-receipts-v1" and scope["marketId"] == 1 and
            set(scope["days"]) == set(DATES) and scope["policy"]["holdMinutes"] == 30 and
            scope["policy"]["delayMs"] == 700 and scope["authority"]["strategyScored"] is False,
            "Expected the pinned unscored matched holding study")
    all_retained_holds = all_retained_holds or complete_sample_days
    limit = 1439 if all_retained_holds else MAX_EXIT_MINUTE
    paths = {day: study_paths(scope, day, limit) for day in DATES}
    if all_retained_holds:
        require(all(len(paths[day]) == len(scope["days"][day]["paths"]) and paths[day] for day in DATES),
                "Full audit must include every retained path within each UTC day")
    if complete_sample_days:
        prefix = {day: 1440 for day in DATES}
    elif all_retained_holds:
        prefix = {day: (max(r["exitUs"] for r in paths[day]) - day_ms(day) * 1_000) // MINUTE_US + 1 for day in DATES}
    else:
        prefix = PREFIX_MINUTES
    return {"schema": SCHEMA, "holdingStudySha256": holding_pin, "normalizedInventorySha256": scope["snapshotInventorySha256"],
            "marketId": 1, "dates": list(DATES), "prefixMinutes": prefix, "maximumExitMinute": limit,
            "sliceMinutes": SLICE_MINUTES, "paths": paths}


def prefix_minutes(proposal, day):
    prefix = proposal["prefixMinutes"]
    return prefix[day] if isinstance(prefix, dict) else prefix


def slot_list(proposal=None):
    lengths = {day: prefix_minutes(proposal, day) if proposal is not None else PREFIX_MINUTES for day in DATES}
    return [(day, start, min(SLICE_MINUTES, lengths[day] - start)) for day in DATES
            for start in range(0, lengths[day], SLICE_MINUTES)]


def folder(root, day, offset):
    return root / day / f"{offset:04d}"


def read_source(path, day, offset, minutes, receipt_pin=None):
    receipt = path / "receipt.json"
    require(path.resolve() == path.absolute() and receipt.resolve() == receipt.absolute() and receipt.is_file() and
            receipt.stat().st_nlink == 1 and 0 < receipt.stat().st_size <= 8192, "Invalid raw book receipt path")
    if receipt_pin is None:
        receipt_pin = sha256(receipt.read_bytes()).hexdigest()
    info, _ = pinned_json(receipt, receipt_pin, 8192)
    start = day_ms(day) + offset * MINUTE_MS
    stop = start + minutes * MINUTE_MS
    url = urlsplit(info["url"])
    expected = {"from": [day], "offset": [str(offset)], "sliceSize": [str(minutes)],
                "filters": ['[{"channel":"order_book","symbols":["1"]}]']}
    require(info["schema"] == "algory-tardis-btc-development-slice-v1" and info["scope"] == "local-development-only" and
            (info["date"], info["from"], info["to"], info["file"]) == (day, start, stop, "order-book.jsonl") and
            url.scheme == "https" and url.netloc == "api.tardis.dev" and url.path == "/v1/data-feeds/lighter" and
            not url.fragment and parse_qs(url.query, keep_blank_values=True) == expected, "Raw slice source differs")
    file = path / info["file"]
    require(file.resolve() == file.absolute() and file.is_file() and file.stat().st_nlink == 1,
            "Invalid raw book archive path")
    body = checked_bytes(file, info["sha256"], 32 * 1024 * 1024)
    require(len(body) == info["bytes"], "Raw slice byte count differs")
    return {"date": day, "offset": offset, "minutes": minutes, "receiptSha256": receipt_pin,
            "bodySha256": info["sha256"], "bytes": len(body)}, body


def collect(root, proposal, bun, reuse_root=None, reuse_pin=None):
    root.mkdir(parents=True, exist_ok=True)
    plan_pin = bind_file(root / "plan.json", proposal)
    collector = Path(__file__).resolve().parents[1] / "scripts" / "fetch-tardis-btc-depth.ts"
    reusable = {}
    expected = slot_list(proposal)
    if reuse_root is not None:
        source, _ = pinned_json(reuse_root / "sources.json", reuse_pin, 256 * 1024)
        require(source["schema"] == SCHEMA and reuse_root.resolve() == reuse_root.absolute(),
                "Invalid pinned raw book reuse inventory")
        reusable = {(row["date"], row["offset"], row["minutes"]): row for row in source["pages"]}
        require(len(reusable) == len(source["pages"]), "Repeated raw reuse slices")

    def retain(slot):
        day, offset, minutes = slot
        path = folder(root, day, offset)
        path.parent.mkdir(exist_ok=True)
        if not path.exists():
            with TemporaryDirectory(prefix=".raw-hold-", dir=path.parent) as staging:
                new_path = Path(staging) / "slice"
                if slot in reusable:
                    previous = folder(reuse_root, day, offset)
                    item = reusable[slot]
                    retained, _ = read_source(previous, day, offset, minutes, item["receiptSha256"])
                    require(retained == item, "Pinned reusable raw slice differs")
                    new_path.mkdir()
                    for name in ("receipt.json", "order-book.jsonl"):
                        # Copy only the two validated files from the pinned archive.
                        write_new(new_path / name, (previous / name).read_bytes())
                    require(read_source(new_path, day, offset, minutes, item["receiptSha256"])[0] == item,
                            "Copied raw slice differs from its input")
                else:
                    result = subprocess.run([bun, str(collector), day, str(new_path), str(offset), str(minutes)],
                                            capture_output=True, text=True, timeout=75)
                    require(result.returncode == 0, f"Public raw collection failed for {day} minute {offset}: {result.stderr.strip()}")
                read_source(new_path, day, offset, minutes)
                try:
                    new_path.rename(path)
                except FileExistsError:
                    pass
        return read_source(path, day, offset, minutes)[0]

    with ThreadPoolExecutor(max_workers=3) as workers:
        pages = list(workers.map(retain, expected))
    inventory = {"schema": SCHEMA, "planSha256": plan_pin, "pages": pages}
    pin = bind_file(root / "sources.json", inventory)
    return {"planSha256": plan_pin, "inventorySha256": pin, "slices": len(pages), "bytes": sum(p["bytes"] for p in pages)}


def verify_normalized_endpoints(paths, snapshots):
    quotes = {tuple(row[leg]) for row in paths for leg in ("entryQuote", "exitQuote")}
    if not quotes:
        return {}
    expected = {row[0]: row for row in quotes}
    require(len(expected) == len(quotes), "Conflicting normalized snapshot ordinals")
    found = {}
    for ordinal, (publication, receipt, fields) in enumerate(snapshots, 1):
        expected_quote = expected.get(ordinal)
        if expected_quote:
            require(expected_quote == (ordinal, publication, receipt), "Normalized endpoint changed from its pin")
            book = parse_book(fields)
            require(book and min(map(len, book)) == 5, "Incomplete normalized depth endpoint")
            asks, bids = book
            found[expected_quote] = (tuple(bids), tuple(asks))
        if len(found) == len(quotes):
            break
    require(len(found) == len(quotes), "Normalized input ended before a pinned endpoint")
    return found


def match_holding_paths(paths, matches, states, provenance):
    def endpoint(quote):
        candidates = [key for key in matches.get(tuple(quote), ()) if key in states]
        if len(candidates) != 1:
            return {"matches": len(candidates), "root": None}
        key = candidates[0]
        return {"matches": 1, "root": provenance[key]["root"], "receiptNs": str(key[0]), "publicationMs": key[1],
                "nonce": key[2], "topFiveSha256": book_digest(states[key][2])}

    results = []
    for row in paths:
        entry, exit = (endpoint(row[key]) for key in ("entryQuote", "exitQuote"))
        continuous = entry["root"] is not None and entry["root"] == exit["root"]
        results.append({**row, "entryRaw": entry, "exitRaw": exit, "sameStrictRawRoot": continuous})
    return results


def raw_frames(root, day, receipts):
    start_ns = day_ms(day) * 1_000_000
    for row in receipts:
        offset, minutes = row["offset"], row["minutes"]
        page, body = read_source(folder(root, day, offset), day, offset, minutes, row["receiptSha256"])
        require(page == row, "Raw source inventory changed")
        lower = start_ns + offset * MINUTE_MS * 1_000_000
        upper = lower + minutes * MINUTE_MS * 1_000_000
        for frame in tardis_events(body):
            require(frame is None or lower <= frame.receipt_ns < upper, "Raw frame escaped its slice")
            yield frame


def replay_day(root, day, receipts, paths, normalized, minutes=PREFIX_MINUTES):
    start_ns = day_ms(day) * 1_000_000
    end_ns = start_ns + minutes * MINUTE_MS * 1_000_000
    endpoint_by_clock = {(row[1], row[2]): row for row in normalized}
    require(len(endpoint_by_clock) == len(normalized), "Conflicting normalized endpoint clocks")
    requested, observed = set(), {}

    def stream():
        for frame in raw_frames(root, day, receipts):
            if frame is not None:
                quote = endpoint_by_clock.get((frame.publication_ms * 1_000, frame.receipt_ns // 1_000))
                if quote:
                    key = (frame.receipt_ns, frame.publication_ms, frame.nonce)
                    requested.add(key)
                    observed.setdefault(quote, set()).add(key)
            yield frame

    provenance = {}
    states, statistics = replay(stream(), requested, start_ns, end_ns, by_receipt=True, provenance=provenance)
    matches = {quote: [key for key in keys if key in states and states[key][2] == normalized[quote]]
               for quote, keys in observed.items()}
    return {"paths": match_holding_paths(paths, matches, states, provenance), "rawReplay": statistics}


def verify_raw_inventory(root, proposal, plan_pin, inventory_pin):
    retained, _ = pinned_json(root / "plan.json", plan_pin, 64 * 1024)
    source, _ = pinned_json(root / "sources.json", inventory_pin, 256 * 1024)
    require(retained == proposal and source["schema"] == SCHEMA and source["planSha256"] == plan_pin and
            [(row["date"], row["offset"], row["minutes"]) for row in source["pages"]] == slot_list(proposal),
            "Raw book inventory does not match the complete fixed prefix")
    return source["pages"]


def verify(root, proposal, plan_pin, inventory_pin, normalized_inventory):
    source = verify_raw_inventory(root, proposal, plan_pin, inventory_pin)
    normalized_pin = proposal["normalizedInventorySha256"]
    hashes = {row["file"]: row["sha256"] for row in pinned_json(normalized_inventory, normalized_pin, 64 * 1024)[0]["receipts"]}
    days = {}
    for day, _, snapshot in pinned_snapshot_days(normalized_inventory, normalized_pin):
        paths = proposal["paths"][day]
        normalized = verify_normalized_endpoints(paths, read_snapshots(snapshot))
        require(file_sha256(snapshot) == hashes[snapshot.name], "Normalized snapshot bytes changed during readback")
        days[day] = replay_day(root, day, [row for row in source if row["date"] == day], paths, normalized,
                               prefix_minutes(proposal, day))
    rows = [path for value in days.values() for path in value["paths"]]
    return {"schema": "algory-lighter-raw-holding-audit-v1", "marketId": 1, "planSha256": plan_pin,
            "rawInventorySha256": inventory_pin, "holdingStudySha256": proposal["holdingStudySha256"],
            "totals": {"paths": len(rows), "sameStrictRawRoot": sum(row["sameStrictRawRoot"] for row in rows),
                       "normalizedPass": sum(row["proxyContinuous"] for row in rows),
                       "rawPassAfterNormalizedGap": sum(row["sameStrictRawRoot"] and not row["proxyContinuous"] for row in rows)},
            "days": days, "authority": {"developmentOnly": True, "executionCoverageQualified": False,
                                         "strategyScored": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("collect", "verify"):
        command = commands.add_parser(name)
        command.add_argument("root", type=Path)
        command.add_argument("holding", type=Path)
        command.add_argument("holding_pin")
        scope = command.add_mutually_exclusive_group()
        scope.add_argument("--all-retained-holds", action="store_true")
        scope.add_argument("--complete-sample-days", action="store_true")
        if name == "collect":
            command.add_argument("--bun", default="bun")
            command.add_argument("--reuse", nargs=2, metavar=("DIRECTORY", "INVENTORY_SHA256"))
        else:
            command.add_argument("plan_pin")
            command.add_argument("inventory_pin")
            command.add_argument("normalized_inventory", type=Path)
            command.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        root = args.root.absolute()
        require(root.resolve() == root, "Raw holding source root resolves through an alias")
        proposal = plan(args.holding, args.holding_pin, args.all_retained_holds, complete_sample_days=args.complete_sample_days)
        if args.command == "collect":
            reuse_root, reuse_pin = (Path(args.reuse[0]).absolute(), args.reuse[1]) if args.reuse else (None, None)
            print(canonical(collect(root, proposal, args.bun, reuse_root, reuse_pin)).decode(), end="")
        else:
            output = args.output.absolute()
            require(output.resolve() == output, "Raw holding report path resolves through an alias")
            result = verify(root, proposal, args.plan_pin, args.inventory_pin, args.normalized_inventory)
            print(canonical({"reportSha256": bind_file(output, result), **result["totals"]}).decode(), end="")
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(2, f"{error}\n")
