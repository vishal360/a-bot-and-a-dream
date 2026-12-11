"""Inspect only the internal file seams of the two longest strict development-hour runs."""
import json

import duckdb

from audit_lighter_full_hour_windows import DATA, INPUTS
from audit_lighter_run_endings import utc
from collect_lighter_free_depth import retained
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_depth_range import database_rows


def event(row):
    receipt, publication, kind, begin, end = row
    return {"receiptUtc": utc(receipt), "publicationUtc": utc(publication * 1_000_000),
            "kind": kind, "previousFinalNonce": begin, "finalNonce": end}


def join_events(left, right, following, limit):
    gap = right[0] - left[0]
    snapshot = right[2] == "snapshot"
    direct = right[2] == "update" and right[3] == left[4] and right[4] >= right[3]
    result = {"left": event(left), "right": event(right), "receiptGapNs": gap,
              "receiptWithinLimit": 0 <= gap <= limit, "publicationDeltaMs": right[1] - left[1],
              "finalNonceEqual": left[4] == right[4], "directUpdateLink": direct,
              "nonceWitness": "snapshot-new-root" if snapshot else "linked-update" if direct else "unlinked-update"}
    if snapshot and following:
        result.update(firstPostSnapshotEvent=event(following), gapToPostSnapshotNs=following[0] - left[0],
                      postSnapshotUpdateLinksToSnapshot=following[2] == "update" and following[3] == right[4])
    return result


def main():
    directory, audit_pin, _ = INPUTS[0]
    root = DATA / directory
    audit, _ = pinned_json(root / "clock-and-nonce-audit-v2.json", audit_pin, 1 << 20)
    inventory, _ = pinned_json(root / "sources.json", audit["inventorySha256"], 1 << 20)
    require(audit["authority"]["developmentOnly"] and audit["market"] == inventory["market"] == 1, "Wrong scope")
    limit = audit["policy"]["maxReceiptGapNs"]
    sources, joins = {}, []
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        for day, start in [("2026-12-02", 3), ("2026-12-03", 10)]:
            previous = None
            for hour in range(start, start + 12):
                name = f"{day}T{hour:02}"
                folder = root / name
                [source] = [r for r in inventory["hours"] if (r["date"], r["hour"]) == (day, hour)]
                require(retained(folder, day, hour) == source and source["status"] == "available", "Unverified source")
                rows = database_rows(db, folder / "book.parquet")
                require(len(rows) >= 2 and retained(folder, day, hour) == source, "Missing or changed source")
                if previous is not None:
                    joins.append({"boundaryUtc": name + ":00:00Z", **join_events(previous, rows[0], rows[1], limit)})
                previous = rows[-1]
                sources[name] = source["sha256"]
    print(json.dumps({"schema": "algory-development-hour-boundaries-v1", "market": 1, "auditSha256": audit_pin,
                      "inventorySha256": audit["inventorySha256"], "receiptLimitNs": limit,
                      "sourcePins": sources, "boundaries": joins}, indent=2))


if __name__ == "__main__":
    main()
