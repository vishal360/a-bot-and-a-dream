"""Audit clock and nonce coverage for every scheduled Lighter development decision."""
import argparse
from bisect import bisect_left
from collections import Counter
from datetime import date
import hashlib
import json
from pathlib import Path

from collect_lighter_free_depth import canonical, retained, validate_range
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS

SECOND = 1000 * MILLISECOND_NS
HOUR = 3600 * SECOND
STEP = 300 * SECOND
LOOKBACK = 30 * SECOND


def clock_rows(rows, start, end):
    clocks, lineage, issues = [], [], Counter()
    root, nonce, previous_publication = 0, None, None
    prior = start
    max_gap = 0
    legacy_clock = 0
    for receive, publish_ms, kind, begin, final in rows:
        require(type(receive) is int and type(publish_ms) is int and publish_ms > 0 and
                start <= receive < end and prior <= receive and kind in {"snapshot", "update"}, "Wrong hour, order or clock fields")
        published = publish_ms * MILLISECOND_NS
        gap = receive - prior
        prior = receive
        max_gap = max(max_gap, gap)
        if gap > MAX_AGE_NS:
            nonce = previous_publication = None
            issues["receipt-gap"] += 1
        legacy_clock += published == (receive // MILLISECOND_NS * MILLISECOND_NS)
        if not 0 <= receive - published <= MAX_AGE_NS:
            nonce = previous_publication = None
            issues["publication-age"] += 1
        elif type(final) is not int or final <= 0:
            nonce = previous_publication = None
            issues["missing-native-nonce"] += 1
        elif kind == "snapshot":
            root += 1
            nonce, previous_publication = final, published
        elif type(begin) is not int:
            nonce = previous_publication = None
            issues["missing-native-begin-nonce"] += 1
        elif nonce is None or nonce != begin or final < begin or published < previous_publication:
            issues["unrooted-update" if nonce is None else "chain-break"] += 1
            nonce = previous_publication = None
        else:
            nonce, previous_publication = final, published
        clocks.append(receive)
        lineage.append((published, root if nonce is not None else None, nonce))
    require(bool(clocks), "No clocked events in the hour")
    if legacy_clock == len(clocks):
        issues["publication-clock-equals-receipt-throughout"] += 1
        lineage = [(published, None, None) for published, _, _ in lineage]
    return clocks, lineage, {"events": len(clocks), "snapshotRoots": root, "issues": dict(issues),
                             "maxReceiptGapNs": max(max_gap, end - prior), "publicationEqualsReceiptFloor": legacy_clock}


def interval_decisions(rows, start):
    end = start + HOUR
    clocks, lineage, receipt = clock_rows(rows, start, end)
    decisions = []
    for t in range(start + STEP, end + 1, STEP):
        anchor = t - LOOKBACK
        left, right = bisect_left(clocks, anchor), bisect_left(clocks, t)
        endpoints = []
        reasons = []
        for name, index, cutoff in (("anchor", left - 1, anchor), ("decision", right - 1, t)):
            if index < 0:
                reasons.append(name + ":no-earlier-receipt")
                endpoints.append(None)
                continue
            clock, (publication, root, nonce) = clocks[index], lineage[index]
            if root is None:
                reasons.append(name + ":unrooted")
            elif cutoff - publication > MAX_AGE_NS:
                reasons.append(name + ":stale")
            endpoints.append({"receivedNs": str(clock), "publicationNs": str(publication), "snapshotRoot": root, "nativeNonce": nonce})
        stamps = [anchor, *clocks[left:right], t]
        worst = max(b - a for a, b in zip(stamps[:-1], stamps[1:], strict=True))
        if worst > MAX_AGE_NS:
            reasons.append("receipt-gap")
        if not reasons and endpoints[0]["snapshotRoot"] != endpoints[1]["snapshotRoot"]:
            reasons.append("different-snapshot-roots")
        decisions.append({"timeMs": t // MILLISECOND_NS, "usableClockAndNonce": not reasons,
                          "reasons": reasons, "maxInternalReceiptGapNs": worst, "endpoints": endpoints})
    return {**receipt, "decisions": decisions}


def database_rows(query, path, cap=250_000):
    identity = query.execute("SELECT DISTINCT symbol FROM read_parquet(?)", [str(path)]).fetchall()
    if not identity:
        return []
    require(identity == [("BTC",)], "Archive instrument scope differs")
    rows = query.execute("""
        SELECT received_time, event_time, event_type, prev_final_update_id, final_update_id,
               max(file_row_number) - min(file_row_number) + 1 = count(*) AS contiguous
        FROM read_parquet(?, file_row_number = true)
        GROUP BY ALL
        ORDER BY min(file_row_number)
        LIMIT ?
    """, [str(path), cap + 1]).fetchall()
    require(len(rows) <= cap and all(row[5] for row in rows), "Archive event order is fragmented or exceeds the audit bound")
    return [row[:5] for row in rows]


def totals(hours):
    decisions = [d for hour in hours for d in hour["decisions"]]
    return {"scheduledHours": len(hours), "availableHours": sum(hour["state"] == "available" for hour in hours),
            "fullyCoveredHours": sum(all(d["usableClockAndNonce"] for d in hour["decisions"]) for hour in hours),
            "scheduledDecisions": len(decisions), "coveredDecisions": sum(d["usableClockAndNonce"] for d in decisions),
            "unavailableReasons": dict(Counter(reason for decision in decisions for reason in decision["reasons"]))}


def verify(root, plan_pin, inventory_pin):
    import duckdb

    root = root.absolute()
    require(root.resolve() == root, "Archive range path resolves through an alias")
    plan, _ = pinned_json(root / "plan.json", plan_pin, 8192)
    inventory, _ = pinned_json(root / "sources.json", inventory_pin, 1024 * 1024)
    require(plan["schema"] == "algory-lighter-free-depth-plan-v1" and plan["scope"] == "development-only-calendar-coverage" and
            inventory["schema"] == "algory-lighter-free-depth-range-v1" and inventory["planSha256"] == plan_pin and
            plan["market"] == inventory["market"] == 1, "Archive range identity differs")
    slots = validate_range(date.fromisoformat(plan["from"]), plan["days"])
    require([(row["date"], row["hour"]) for row in inventory["hours"]] == slots, "Frozen UTC hour inventory differs")
    hours = []
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as query:
        for (day, hour), pinned in zip(slots, inventory["hours"], strict=True):
            directory = root / f"{day}T{hour:02d}"
            require(retained(directory, day, hour) == pinned, "Retained hour no longer matches the inventory")
            start = (date.fromisoformat(day) - date(1970, 1, 1)).days * 24 * HOUR + hour * HOUR
            row = {"date": day, "hour": hour, "state": pinned["status"]}
            if pinned["status"] == "available":
                records = database_rows(query, directory / pinned["file"])
                if records:
                    row.update(interval_decisions(records, start))
                require(retained(directory, day, hour) == pinned, "Archive hour changed during the audit")
            if "decisions" not in row:
                row["decisions"] = [{"timeMs": t // MILLISECOND_NS, "usableClockAndNonce": False,
                                     "reasons": [pinned.get("reason", "no-archived-messages")]}
                                    for t in range(start + STEP, start + HOUR + 1, STEP)]
            hours.append(row)
    return {
        "schema": "algory-lighter-depth-range-clock-audit-v2", "market": 1, "planSha256": plan_pin, "inventorySha256": inventory_pin,
        "policy": {"decisionCadenceNs": STEP, "earlierEndpointNs": LOOKBACK, "maxReceiptGapNs": MAX_AGE_NS, "maxPublicationAgeNs": MAX_AGE_NS},
        "overall": totals(hours), "daily": {day: totals([row for row in hours if row["date"] == day]) for day, _ in slots[::24]},
        "hours": hours, "authority": {"developmentOnly": True, "depthLevelsVerified": False, "strategyScored": False,
                                     "executionCoverageQualified": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("inventory_sha256")
    parser.add_argument("report", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    report = verify(args.directory, args.plan_sha256, args.inventory_sha256)
    payload = canonical(report)
    if args.verify:
        require(args.report.is_file() and args.report.stat().st_size == len(payload) and args.report.read_bytes() == payload,
                "Clock and nonce range audit differs from retained report")
    else:
        with args.report.open("xb") as stream:
            stream.write(payload)
    print(json.dumps({"reportSha256": hashlib.sha256(payload).hexdigest(), **report["overall"], "daily": report["daily"]}))
