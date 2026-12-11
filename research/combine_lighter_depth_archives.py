"""Assemble pinned archive blocks into one portable, contiguous development bundle."""
import argparse
from datetime import date
import json
from pathlib import Path

from collect_lighter_free_depth import bind_file, collect, retained, validate_range
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes


def combine(destination, manifests):
    output = destination.absolute()
    require(output.resolve() == output, "Destination resolves through an alias")
    rows, sources = {}, []
    for path, pin in manifests:
        root = path.absolute().parent
        require(root.resolve() == root and path.resolve() == path.absolute() and output != root and
                root not in output.parents and output not in root.parents,
                "Unsafe or overlapping input and output directories")
        inventory, _ = pinned_json(path, pin, 1024 * 1024)
        require(inventory["schema"] == "algory-lighter-free-depth-range-v1" and inventory["market"] == 1 and
                0 < len(inventory["hours"]) <= 744, "Unexpected depth archive input")
        sources.append(pin)
        for item in inventory["hours"]:
            day, hour = item["date"], item["hour"]
            require(date.fromisoformat(day).isoformat() == day and type(hour) is int and 0 <= hour < 24, "Invalid source hour")
            key = (day, hour)
            require(key not in rows, "Source blocks overlap")
            directory = root / f"{day}T{hour:02d}"
            require(retained(directory, day, hour) == item, "Source hour differs from the pinned inventory")
            rows[key] = directory, item
    ordered = sorted(rows)
    require(bool(ordered) and len(ordered) % 24 == 0, "Expected whole UTC days")
    first, count = date.fromisoformat(ordered[0][0]), len(ordered) // 24
    require(ordered == validate_range(first, count), "Source blocks do not form one contiguous UTC calendar")
    output.mkdir(parents=True, exist_ok=True)
    origin = {"schema": "algory-lighter-free-depth-combined-origins-v1", "sourceInventorySha256s": sorted(sources),
              "from": first.isoformat(), "days": count, "market": 1}
    receipt_pin = bind_file(output / "source-inventories.json", origin)

    def fetch(day, hour):
        directory, item = rows[(day, hour)]
        if item["status"] == "unavailable":
            return None, item["reason"]
        return checked_bytes(directory / item["file"], item["sha256"], MAX_PARQUET), None

    result = collect(output, first, count, fetch)
    actual, _ = pinned_json(output / "sources.json", result["inventorySha256"], 1024 * 1024)
    require(actual["hours"] == [rows[key][1] for key in ordered], "Repacked archive differs from the original source receipts")
    return {**result, "sourceInventoriesSha256": receipt_pin}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("source_and_pin", nargs="+")
    args = parser.parse_args()
    require(len(args.source_and_pin) >= 4 and len(args.source_and_pin) % 2 == 0, "Provide at least two inventory path and SHA-256 pairs")
    arguments = args.source_and_pin
    print(json.dumps(combine(args.destination, [(Path(file), pin) for file, pin in zip(arguments[::2], arguments[1::2], strict=True)])))
