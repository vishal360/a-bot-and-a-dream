"""Measure observed quote receipt continuity across the study's fixed holding paths."""
import argparse
from pathlib import Path

from btc_execution_cost_envelope import AGE, DATES, file_sha256, pinned_snapshot_days, read_snapshots
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require

BASE_DELAY = 700
BASE_LIMIT_MILLI_BPS = 5_000


def hold_windows(study, envelope):
    eligible = [row for row in study if row["priceOpportunity"] is True and row["filteredOpportunity"] is not None and
                any(cost["delayMs"] == BASE_DELAY and cost["worstLegCostMilliBps"] is not None and
                    cost["worstLegCostMilliBps"] <= BASE_LIMIT_MILLI_BPS for cost in row["costProxies"])]
    by_time = {row["timeUs"]: row for row in envelope}

    def quote(at):
        selected = [row["quote"] for row in by_time[at]["scenarios"] if row["delayMs"] == BASE_DELAY]
        require(len(selected) == 1 and isinstance(selected[0], list) and len(selected[0]) == 3 and
                all(type(value) is int for value in selected[0]) and selected[0][0] > 0 and
                0 <= selected[0][2] - selected[0][1] <= AGE and selected[0][2] >= at + 700_000, "Missing or invalid holding endpoint")
        return selected[0]

    return [{"decisionUs": row["timeUs"], "exitUs": row["exitTimeUs"], "kept": row["filteredOpportunity"],
             "entryQuote": quote(row["timeUs"]), "exitQuote": quote(row["exitTimeUs"])} for row in eligible]


def audit_windows(windows, snapshots):
    windows = sorted(windows, key=lambda r: r["entryQuote"][0])
    require(all(r["entryQuote"][0] < r["exitQuote"][0] and r["entryQuote"][2] < r["exitQuote"][2] for r in windows),
            "Nonpositive holding path")
    active, final, start = [], [], 0
    last_receipt = -1
    for ordinal, (publication, receipt, _) in enumerate(snapshots, start=1):
        require(receipt >= last_receipt, "Regressing receipt clock in holding input")
        last_receipt = receipt
        while start < len(windows) and windows[start]["entryQuote"][0] <= ordinal:
            row = windows[start]
            require(row["entryQuote"] == [ordinal, publication, receipt], "Holding start does not match the pinned snapshot")
            active.append({**row, "admissibleRows": 0, "invalidPublicationRows": 0, "lastGood": receipt,
                           "maxReceiptGapUs": 0, "firstLongGapEndingUs": None})
            start += 1
        if not active:
            if start == len(windows):
                return final
            continue
        for row in active:
            if 0 <= receipt - publication <= AGE:
                gap = receipt - row["lastGood"]
                row["maxReceiptGapUs"] = max(row["maxReceiptGapUs"], gap)
                if gap > AGE and row["firstLongGapEndingUs"] is None:
                    row["firstLongGapEndingUs"] = receipt
                row["lastGood"] = receipt
                row["admissibleRows"] += 1
            else:
                row["invalidPublicationRows"] += 1
            if ordinal == row["exitQuote"][0]:
                require(row["exitQuote"] == [ordinal, publication, receipt] and 0 <= receipt - publication <= AGE,
                        "Holding exit does not match the pinned admissible snapshot")
                result = {key: value for key, value in row.items() if key != "lastGood"}
                result["proxyContinuous"] = row["maxReceiptGapUs"] <= AGE and row["invalidPublicationRows"] == 0
                final.append(result)
        active = [row for row in active if row["exitQuote"][0] > ordinal]
    require(start == len(windows) and not active, "Snapshot archive ended before a pinned holding endpoint")
    return final


def summarize(rows):
    return {name: {"holdPaths": len(group), "proxyContinuous": sum(row["proxyContinuous"] for row in group),
                   "maxReceiptGapUs": max((row["maxReceiptGapUs"] for row in group), default=None),
                   "pathsWithClockInvalidRows": sum(row["invalidPublicationRows"] > 0 for row in group),
                   "pathsWithLongGap": sum(row["firstLongGapEndingUs"] is not None for row in group)}
            for name, group in (("priceControl", rows), ("kept", [r for r in rows if r["kept"]]),
                                ("removed", [r for r in rows if not r["kept"]]))}


def audit(study_file, study_pin, envelope_file, envelope_pin, inventory, inventory_pin):
    study, _ = pinned_json(study_file, study_pin, 2 * 1024 * 1024)
    envelope, _ = pinned_json(envelope_file, envelope_pin, 8 * 1024 * 1024)
    require(study["schema"] == "algory-lighter-btc-trade-depth-opportunities-v1" and
            study["executionEnvelopeSha256"] == envelope_pin and study["policy"]["holdMinutes"] == 30 and
            envelope["snapshotInventorySha256"] == inventory_pin and set(study["days"]) == set(envelope["days"]) == set(DATES),
            "Holding study inputs differ from the pinned 30-minute comparison")
    hashes = {row["file"]: row["sha256"] for row in pinned_json(inventory, inventory_pin, 64 * 1024)[0]["receipts"]}
    days = {}
    for day, _, path in pinned_snapshot_days(inventory, inventory_pin):
        windows = hold_windows(study["days"][day]["decisions"], envelope["days"][day]["decisions"])
        paths = audit_windows(windows, read_snapshots(path))
        require(file_sha256(path) == hashes[path.name], "Snapshot archive changed during holding readback")
        days[day] = {"summary": summarize(paths), "paths": paths}
    return {"schema": "algory-lighter-btc-matched-holding-receipts-v1", "marketId": 1, "matchedStudySha256": study_pin,
            "executionEnvelopeSha256": envelope_pin, "snapshotInventorySha256": inventory_pin,
            "policy": {"delayMs": BASE_DELAY, "costLimitBpsPerSide": 5, "maximumReceiptGapUs": AGE, "holdMinutes": 30},
            "summary": summarize([path for day in days.values() for path in day["paths"]]), "days": days,
            "authority": {"developmentOnly": True, "normalizedReceiptProxy": True, "strategyScored": False,
                          "executionCoverageQualified": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for key in ("study_file", "study_pin", "envelope_file", "envelope_pin", "inventory", "inventory_pin", "output"):
        cli.add_argument(key, type=str if key.endswith("_pin") else Path)
    args = cli.parse_args()
    output = args.output.absolute()
    require(output.resolve() == output, "Holding evidence output resolves through an alias")
    result = audit(args.study_file, args.study_pin, args.envelope_file, args.envelope_pin, args.inventory, args.inventory_pin)
    digest = bind_file(output, result)
    print(canonical({"reportSha256": digest, **result["summary"]}).decode(), end="")
