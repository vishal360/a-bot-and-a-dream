"""Replay fixed displayed-book probes across three full Lighter development days."""
import argparse
import csv
from datetime import date, datetime, time, timezone
from fractions import Fraction
import gzip
import hashlib
import json
from pathlib import Path

from verify_btc_funding_coverage import pinned_json, require
from verify_tardis_btc_ioc_pilot import fill_oracle

MICROS = 1_000_000
STEP = 300 * MICROS
DAY = 86_400 * MICROS
AGE = 1_500_000
DEADLINE = 2_500_000
DELAYS = (300, 700, 1500)
SIZES = ("0.005", "0.015", "0.100")
SIDES = ("buy", "sell")
LIMITS = (2, 5, 10)
DATES = ("2026-06-01", "2026-07-01", "2026-08-01")
HEADER = ["exchange", "symbol", "timestamp", "local_timestamp"] + [
    f"{side}[{level}].{field}" for level in range(5) for side in ("asks", "bids") for field in ("price", "amount")]


def read_snapshots(path):
    with gzip.open(path, "rt", encoding="ascii", newline="") as stream:
        reader = csv.reader(stream)
        require(next(reader, None) == HEADER, "Unexpected normalized top-five header")
        for ordinal, fields in enumerate(reader, 1):
            require(ordinal <= 4_000_000 and len(fields) == len(HEADER) and fields[0:2] == ["lighter", "1"] and
                    all(0 < len(x) < 20 and x.isdigit() for x in fields[2:4]), "Invalid Lighter BTC snapshot identity or row limit")
            yield int(fields[2]), int(fields[3]), fields[4:]


def parse_book(fields):
    asks, bids = [], []
    empty_ask = empty_bid = False
    for i in range(0, len(fields), 4):
        a, amount_a, b, amount_b = fields[i:i + 4]
        for side, price, amount, empty, increasing in ((asks, a, amount_a, empty_ask, True), (bids, b, amount_b, empty_bid, False)):
            if not price and not amount:
                continue
            require(not empty and 0 < len(price) < 24 and 0 < len(amount) < 24 and
                    all(x.count(".") <= 1 and x.replace(".", "").isdigit() for x in (price, amount)), "Invalid top-five level")
            p, q = Fraction(price), Fraction(amount)
            require(p > 0 and q > 0 and (not side or (p > side[-1][0] if increasing else p < side[-1][0])), "Invalid top-five level order or quantity")
            side.append((p, q))
        empty_ask = empty_ask or not a
        empty_bid = empty_bid or not b
    if not asks or not bids:
        return None
    require(bids[0][0] < asks[0][0], "Crossed normalized top-five snapshot")
    return asks, bids


def schedule(rows, start, opens):
    decisions = {t: {"timeUs": t, "reference": None, "executions": {}} for t in range(start + STEP, start + DAY, STEP)}
    last_receipt, count, after_receipt = start, 0, 0
    for publication, local, levels in rows:
        count += 1
        require(start <= local < start + DAY and local >= last_receipt, "Snapshot receipts are outside their UTC day or regress")
        last_receipt = local
        if publication > local:
            after_receipt += 1
            continue
        if local - publication > AGE:
            continue
        anchor = start + (local - start) // STEP * STEP
        elapsed = local - anchor
        upcoming = anchor + STEP
        if upcoming in decisions and upcoming - publication <= AGE and local < upcoming:
            book = parse_book(levels)
            if book is not None:
                decisions[upcoming]["reference"] = (count, publication, local, book)
        if anchor in decisions and 0 <= elapsed < DEADLINE and publication > anchor:
            executions = decisions[anchor]["executions"]
            delays = [d for d in DELAYS if elapsed >= d * 1000 and d not in executions]
            if delays and decisions[anchor]["reference"] is not None:
                book = parse_book(levels)
                if book is not None:
                    for delay in delays:
                        executions[delay] = (count, publication, local, book)
    require(count > 0, "Empty snapshot day")
    results = []
    for t, decision in decisions.items():
        reference = decision["reference"]
        executions = decision["executions"]
        candle = opens.get(t)
        require(candle is not None and candle > 0, "Pinned candle open absent for a scheduled decision")
        mid = (reference[3][0][0][0] + reference[3][1][0][0]) / 2 if reference else None
        scenarios = []
        for delay in DELAYS:
            quote = executions.get(delay)
            fills = []
            if quote:
                asks, bids = quote[3]
                fills = [fill_oracle(side, qty, asks if side == "buy" else bids, mid, candle, 0) for side in SIDES for qty in SIZES]
            scenarios.append({"delayMs": delay, "quote": list(quote[:3]) if quote else None, "fills": fills})
        results.append({"timeUs": t, "reference": list(reference[:3]) if reference else None, "scenarios": scenarios})
    return {"snapshotRows": count, "publicationAfterReceiptExcluded": after_receipt, "decisions": results}


def quantile(values, percentage):
    return sorted(values)[(len(values) * percentage + 99) // 100 - 1] if values else None


def summarize(decisions):
    rows = []
    for i, delay in enumerate(DELAYS):
        for side in SIDES:
            for quantity in SIZES:
                modeled = [fill for record in decisions for fill in record["scenarios"][i]["fills"]
                           if fill["side"] == side and fill["requested"] == quantity]
                filled = [fill for fill in modeled if fill["status"] == "filled"]
                mid = [fill["costVsMidMilliBps"] for fill in filled]
                opens = [fill["costVsCandleMilliBps"] for fill in filled]
                rows.append({"delayMs": delay, "side": side, "requested": quantity, "scheduled": len(decisions),
                             "unavailable": len(decisions) - len(modeled), "full": len(filled),
                             "partial": sum(x["status"] == "partial" for x in modeled), "noDepth": sum(x["status"] == "no-depth" for x in modeled),
                             "midMedianMilliBps": quantile(mid, 50), "midP95MilliBps": quantile(mid, 95),
                             "candleMedianMilliBps": quantile(opens, 50), "candleP95MilliBps": quantile(opens, 95),
                             "midExceedance": {str(level): sum(x > level * 1000 for x in mid) for level in LIMITS},
                             "candleExceedance": {str(level): sum(x > level * 1000 for x in opens) for level in LIMITS}})
    return rows


def file_sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def pinned_snapshot_days(inventory, inventory_pin):
    manifest, _ = pinned_json(inventory, inventory_pin, 64 * 1024)
    require(manifest["schema"] == "algory-lighter-btc-public-depth-snapshots-v1" and
            [item["file"] for item in manifest["receipts"]] == [day + ".csv.gz" for day in DATES], "Date sample or dataset changed")
    for label, item in zip(DATES, manifest["receipts"], strict=True):
        expected = f"https://datasets.tardis.dev/v1/lighter/book_snapshot_5/{label.replace('-', '/')}/1.csv.gz"
        path = inventory.parent / item["file"]
        require(item["status"] == 200 and item["url"] == expected and path.is_file() and
                0 < path.stat().st_size == item["bytes"] <= 64 * 1024 * 1024 and file_sha256(path) == item["sha256"], "Public depth snapshot differs from its pin")
        start = int(datetime.combine(date.fromisoformat(label), time(), timezone.utc).timestamp()) * MICROS
        yield label, start, path


def replay(inventory, inventory_pin, candles, candle_pin):
    all_candles, _ = pinned_json(candles, candle_pin, 8 * 1024 * 1024)
    opens = {row["openTime"] * 1000: Fraction(str(row["open"])) for row in all_candles if row["closeTime"] == row["openTime"] + 299_999}
    require(len(opens) == len(all_candles), "Unexpected candle duplication or duration")
    days = {label: schedule(read_snapshots(path), start, opens) for label, start, path in pinned_snapshot_days(inventory, inventory_pin)}
    all_decisions = [decision for day in days.values() for decision in day["decisions"]]
    require(len(all_decisions) == 861, "Fixed UTC decision population differs")
    exact_hours = [d for d in all_decisions if d["timeUs"] % (3600 * MICROS) == 0]
    buckets = {str(hour): summarize([d for d in all_decisions if hour <= (d["timeUs"] % DAY) // (3600 * MICROS) < hour + 4])
               for hour in range(0, 24, 4)}
    return {"schema": "algory-lighter-btc-execution-cost-envelope-v1", "snapshotInventorySha256": inventory_pin,
            "candleSha256": candle_pin, "days": days, "all": summarize(all_decisions), "exactHours": summarize(exact_hours),
            "daily": {label: summarize(day["decisions"]) for label, day in days.items()}, "fourHourUtc": buckets,
            "authority": {"developmentOnly": True, "actualFillsObserved": False, "executionCoverageQualified": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("run", "verify"))
    parser.add_argument("inventory", type=Path)
    parser.add_argument("inventory_sha256")
    parser.add_argument("candles", type=Path)
    parser.add_argument("candles_sha256")
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    replayed = replay(args.inventory, args.inventory_sha256, args.candles, args.candles_sha256)
    raw = (json.dumps(replayed, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if args.action == "run":
        with args.report.open("xb") as output:
            output.write(raw)
    else:
        require(args.report.stat().st_size == len(raw) and args.report.read_bytes() == raw, "Replayed envelope differs from retained result")
    print(json.dumps({"reportSha256": hashlib.sha256(raw).hexdigest(), "snapshotRows": sum(day["snapshotRows"] for day in replayed["days"].values()),
                      "decisions": replayed["all"][0]["scheduled"], "exactHours": replayed["exactHours"][0]["scheduled"]}))
