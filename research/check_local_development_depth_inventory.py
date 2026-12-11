"""Read-only calendar upper bound for the retained public development depth inventories."""
from datetime import datetime, timezone
from pathlib import Path
import argparse

from audit_lighter_raw_holds import day_ms, folder, read_source
from btc_execution_cost_envelope import DATES, pinned_snapshot_days
from collect_lighter_free_depth import bind_file
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes

DATA = Path(__file__).resolve().parents[1] / "data"
HOUR = 3_600_000
BASE = day_ms("2026-11-28"), day_ms("2026-12-09")
RANGES = {
    "20261128": "7bb7cd9c20bfd6c8b294d6744f171e04981873e00057d3d26746b1ffc04061b3",
    "20261129-20261201": "db5cb0f551b330bfb3e6bc29d30f277660be0193057a26632b25a7c8f91191ee",
    "20261202-20261204": "7a32341f77ca12a48a769dc1ff98c35e505bcc2e3014d53cb82dea1b69e7b989",
    "week-20261128-20261204": "4eb1ac52daabb02694efabdde95891d7d8392d952c2b266aa142528d6b11da53",
    "20261205": "a32fc6269360ecaa497430c0f0a23df2e801b3f1ac0de6c3e977a5c59f480b05",
    "20261206-20261208": "93fb08f7ea942daa0d92ce092d03b068003418f69a79336a21b7ab20f881fdf7",
}
RAW = "db7f5253dcecfd03b97482a9d07a9cf14b3705d846ca2d6ff65252ea130827c0"
PROBE = "a532d5b2a18f30cc4259b6e1b8d6e93b5f13cf8e01972fd5e752588e857551df"
NORMALIZED = "75399f45581a53b4f2741ca94d342022abeff74abe12b40acf23c71329aeb3fa"
MAY = "ac5040936e3c4f7c20719f3faac68cb3dd617488f13a28b0a0122126b4c969ef"


def utc(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="seconds")


def merge(intervals):
    result = []
    for start, end in sorted(intervals):
        require(start < end, "Invalid nominal source interval")
        if result and start <= result[-1][1]:
            result[-1][1] = max(end, result[-1][1])
        else:
            result.append([start, end])
    return result


def verify():
    intervals, hours, counts = [], {}, {}
    manifests = sorted(DATA.glob("lighter-free-depth-*/sources.json"))
    require({p.parent.name.removeprefix("lighter-free-depth-") for p in manifests} == set(RANGES),
            "Depth range inventory changed; review scope and pins")
    for path in manifests:
        key = path.parent.name.removeprefix("lighter-free-depth-")
        manifest, _ = pinned_json(path, RANGES[key], 1 << 20)
        require(manifest["market"] == 1, "Wrong market")
        counts[key] = len(manifest["hours"])
        for row in manifest["hours"]:
            start = day_ms(row["date"]) + row["hour"] * HOUR
            require(row["status"] == "available" and row["market"] == 1 and BASE[0] <= start < BASE[1],
                    "Range status or date changed")
            require(hours.setdefault(start, row["sha256"]) == row["sha256"], "Conflicting copy of source hour")
    intervals.extend((start, start + HOUR) for start in hours)
    require(set(hours) == set(range(*BASE, HOUR)), "Audited inventory changed")

    # Only the named development inputs below are opened. Count a whole requested
    # interval even if its internal clocks or native sequence would later fail.
    raw_root = DATA / "btc-trade-flow-full-denominator-20261206"
    raw, _ = pinned_json(raw_root / "sources.json", RAW, 256 * 1024)
    pages = raw["pages"]
    require([(p["date"], p["offset"], p["minutes"]) for p in pages] ==
            [(day, offset, 10) for day in DATES for offset in range(0, 1440, 10)], "Unexpected raw slice grid")
    for p in pages:
        day, offset = p["date"], p["offset"]
        row, body = read_source(folder(raw_root, day, offset), day, offset, 10, p["receiptSha256"])
        require(row == p, "Slice differs from pinned inventory")
        del body
        start = day_ms(day) + offset * 60_000
        intervals.append((start, start + 600_000))

    normalized_root = DATA / "tardis-btc-depth-envelope-20261205"
    for _, start_us, _ in pinned_snapshot_days(normalized_root / "sources.json", NORMALIZED):
        start = start_us // 1000
        intervals.append((start, start + 24 * HOUR))

    probe_root = DATA / "lighter-free-depth-historical-clock-probe-20261206"
    probe, _ = pinned_json(probe_root / "report.json", PROBE, 32 * 1024)
    require([(p["day"], p["hour"]) for p in probe["rows"]] ==
            [(day, 12) for day in ("2026-06-01", "2026-07-16", "2026-08-29")], "Unexpected probe scope")
    for p in probe["rows"]:
        date, hour = p["day"], p["hour"]
        body = checked_bytes(probe_root / f"{date}T{hour:02}" / "book.parquet", p["parquetSha256"], MAX_PARQUET)
        require(len(body) == p["parquetBytes"], "Historical probe byte count differs")
        start = day_ms(date) + hour * HOUR
        intervals.append((start, start + HOUR))

    may, _ = read_source(DATA / "tardis-btc-pilot-20261205" / "2026-05-01", "2026-05-01", 0, 10)
    require(may["bodySha256"] == MAY, "May pilot differs from published pin")
    intervals.append((day_ms(may["date"]), day_ms(may["date"]) + 600_000))
    spans = merge(intervals)
    require(list(BASE) in spans, "Review possible extension across the audited calendar boundary")
    outside = [s for s in spans if s != list(BASE)]
    return {"schema": "algory-local-development-depth-calendar-check-v1", "marketId": 1,
            "rangeManifestRows": counts, "auditedUniqueHours": len(hours), "rangeInventoryPins": RANGES,
            "completeRawInventorySha256": RAW, "verifiedTenMinuteBodies": len(pages),
            "verifiedRawBodyBytes": sum(p["bytes"] for p in pages), "normalizedInventorySha256": NORMALIZED,
            "historicalProbeReportSha256": PROBE, "mayPilotBodySha256": MAY,
            "outsideNominalIntervalsUtc": [{"from": utc(s), "toExclusive": utc(e)} for s, e in outside],
            "longestOutsideNominalMinutes": max(e - s for s, e in outside) // 60_000,
            "additional25hSpansPossible": any(e - s >= 25 * HOUR for s, e in outside),
            "interpretation": "Requested time coverage only; overlapping representations are not independent continuity."}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    report = verify()
    print("Receipt SHA-256:", bind_file(args.output, report))
    for name in ("rangeManifestRows", "auditedUniqueHours", "verifiedTenMinuteBodies", "verifiedRawBodyBytes",
                 "outsideNominalIntervalsUtc", "longestOutsideNominalMinutes", "additional25hSpansPossible"):
        print(name, report[name])
