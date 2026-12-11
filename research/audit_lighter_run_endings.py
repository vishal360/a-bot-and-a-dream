"""Recheck the two tied December 12-hour development run endings against their native event rows."""
from datetime import datetime, timezone

import duckdb

from audit_lighter_full_hour_windows import DATA, INPUTS
from collect_lighter_free_depth import retained
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_depth_range import HOUR, database_rows, interval_decisions


def utc(ns):
    seconds, fraction = divmod(ns, 1_000_000_000)
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S") + f".{fraction:09d}Z"


def describe(row):
    received, published_ms, kind, begin, end = row
    return f"{kind} receipt={utc(received)} publication={utc(published_ms * 1_000_000)} nonce={begin}->{end}"


def main():
    directory, audit_pin, _ = INPUTS[0]
    root = DATA / directory
    audit, _ = pinned_json(root / "clock-and-nonce-audit-v2.json", audit_pin, 1 << 20)
    inventory, _ = pinned_json(root / "sources.json", audit["inventorySha256"], 1 << 20)
    require(audit["authority"]["developmentOnly"] and audit["market"] == inventory["market"] == 1, "Wrong scope")
    limit = audit["policy"]["maxReceiptGapNs"]
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        for day, hour in [("2026-12-02", 15), ("2026-12-03", 22)]:
            folder = root / f"{day}T{hour:02}"
            [source] = [r for r in inventory["hours"] if (r["date"], r["hour"]) == (day, hour)]
            [expected] = [r for r in audit["hours"] if (r["date"], r["hour"]) == (day, hour)]
            require(retained(folder, day, hour) == source, "Source differs from pinned inventory")
            rows = database_rows(db, folder / "book.parquet")
            start = int(datetime.fromisoformat(f"{day}T{hour:02}:00:00+00:00").timestamp()) * 1_000_000_000
            replay = interval_decisions(rows, start)
            require(all(expected[k] == v for k, v in replay.items()), "Raw replay differs from pinned hour")
            print(day, hour, source["sha256"], "events", len(rows), "issues", replay["issues"])
            # Opening and trailing gaps can have no event on one side.
            previous = None
            for row in [*rows, None]:
                left = start if previous is None else previous[0]
                right = start + HOUR if row is None else row[0]
                if right - left > limit:
                    print("  gapNs", right - left, "from", describe(previous) if previous else utc(start),
                          "to", describe(row) if row else utc(start + HOUR))
                previous = row
            failures = [r for r in replay["decisions"] if r["reasons"]]
            print("  scheduled", 12 - len(failures), "/ 12")
            for r in failures:
                print("  cutoff", utc(r["timeMs"] * 1_000_000), r["reasons"], "maxInternalReceiptGapNs", r["maxInternalReceiptGapNs"])
            require(retained(folder, day, hour) == source, "Source changed during replay")


if __name__ == "__main__":
    main()
