"""Measure the possible reach of depth recovery on every pinned weekly exclusion."""
import argparse
from bisect import bisect_left
from collections import Counter
from datetime import date
from pathlib import Path

from collect_lighter_free_depth import bind_file, canonical, retained, validate_range
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, book_digest, parquet_events
from verify_lighter_depth_range import HOUR, LOOKBACK, STEP, database_rows
from verify_lighter_exit_reconstructed_depth import reconstruct


def missed_decisions(hour, rows, start):
    stamps = [row[0] for row in rows]
    failures = []
    for expected, row in zip(range(start+STEP, start+HOUR+1, STEP), hour["decisions"], strict=True):
        require(expected == row["timeMs"]*MILLISECOND_NS and type(row["usableClockAndNonce"]) is bool,
                "Unexpected weekly decision grid")
        if row["usableClockAndNonce"]:
            continue
        anchor, decision = expected-LOOKBACK, expected
        left, right = bisect_left(stamps, anchor), bisect_left(stamps, decision)
        endpoints = []
        for index, cutoff, pinned in zip((left-1, right-1), (anchor, decision), row["endpoints"], strict=True):
            if index < 0:
                require(pinned is None, "Pinned missing endpoint was different in the source hour")
                endpoints.append(None)
                continue
            receipt, publication, _, _, nonce = rows[index]
            require(pinned is not None and int(pinned["receivedNs"]) == receipt and int(pinned["publicationNs"]) == publication*MILLISECOND_NS,
                    "Weekly endpoint receipt differs from the pinned source")
            endpoints.append((receipt, publication, nonce) if publication*MILLISECOND_NS <= receipt and
                             cutoff-publication*MILLISECOND_NS <= MAX_AGE_NS else None)
        interior = [anchor, *stamps[left:right], decision]
        largest_gap = max(new-old for old, new in zip(interior, interior[1:]))
        old_clock = sum(not 0 <= receipt-publication*MILLISECOND_NS <= MAX_AGE_NS
                        for receipt, publication, _, _, _ in rows[left:right])
        failures.append({"decision": row, "endpoints": endpoints, "largestGapNs": largest_gap, "invalidInteriorPublicationClocks": old_clock})
    return failures


def outcome(row, states, roots):
    left, right = row["endpoints"]
    def evidence(key):
        if key not in states:
            return None
        receipt, publication, levels = states[key]
        return {"receiptNs": str(receipt), "publicationMs": publication, "nonce": key[2], "topFiveSha256": book_digest(levels)}

    recovered = left in states and right in states
    same_root = recovered and roots[left] == roots[right]
    local_clock = row["largestGapNs"] <= MAX_AGE_NS and not row["invalidInteriorPublicationClocks"]
    return {"timeMs": row["decision"]["timeMs"], "originalReasons": row["decision"]["reasons"],
            "anchor": evidence(left), "decision": evidence(right), "bothEndpointsReconstructed": recovered,
            "sameObservedSnapshot": same_root, "freshSameRootThroughoutLookback": bool(same_root and local_clock),
            "largestGapNs": row["largestGapNs"], "invalidInteriorPublicationClocks": row["invalidInteriorPublicationClocks"]}


def verify(root, clock_path, clock_pin):
    import duckdb

    clock, _ = pinned_json(clock_path, clock_pin, 4*1024*1024)
    inventory, _ = pinned_json(root / "sources.json", clock["inventorySha256"], 1024*1024)
    plan, _ = pinned_json(root / "plan.json", clock["planSha256"], 8192)
    expected = validate_range(date.fromisoformat(plan["from"]), plan["days"])
    require(clock["schema"] == "algory-lighter-depth-range-clock-audit-v2" and inventory["schema"] == "algory-lighter-free-depth-range-v1" and
            plan["schema"] == "algory-lighter-free-depth-plan-v1" and plan["days"] == 7 and plan["market"] == inventory["market"] == clock["market"] == 1 and
            plan["scope"] == "development-only-calendar-coverage" and inventory["planSha256"] == clock["planSha256"] and
            [(row["date"], row["hour"]) for row in clock["hours"]] == [(row["date"], row["hour"]) for row in inventory["hours"]] == expected,
            "Expected the pinned seven-day clock coverage inventory")
    epoch = date(1970, 1, 1)
    outcomes = []
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        for hour, source in zip(clock["hours"], inventory["hours"], strict=True):
            require(len(hour["decisions"]) == HOUR//STEP, "Incomplete pinned hourly decision grid")
            if all(row["usableClockAndNonce"] is True for row in hour["decisions"]):
                continue
            day, clock_hour = hour["date"], hour["hour"]
            directory = root / f"{day}T{clock_hour:02d}"
            require(retained(directory, day, clock_hour) == source and source["status"] == "available", "Failed hour source is missing or changed")
            start = ((date.fromisoformat(day)-epoch).days*24 + clock_hour)*HOUR
            path = directory / source["file"]
            failures = missed_decisions(hour, database_rows(db, path), start)
            keys = {key for row in failures for key in row["endpoints"] if key is not None}
            provenance = {}
            states = reconstruct(parquet_events(db, path, start+HOUR), keys, start, start+HOUR, by_receipt=True, roots=provenance) if keys else {}
            outcomes.extend({"date": day, "hour": clock_hour, **outcome(row, states, provenance)} for row in failures)
            require(retained(directory, day, clock_hour) == source, "Failed hour changed during replay")
    require(len(outcomes) == clock["overall"]["scheduledDecisions"]-clock["overall"]["coveredDecisions"], "Original exclusions were dropped")
    by_day = {day: dict(Counter("same-root-fresh" if row["freshSameRootThroughoutLookback"] else
                               "endpoints-only" if row["bothEndpointsReconstructed"] else "still-missing"
                               for row in outcomes if row["date"] == day)) for day, _ in expected[::24]}
    return {"schema": "algory-lighter-week-recovery-diagnostic-v1", "market": 1, "clockSha256": clock_pin,
            "sourceInventorySha256": clock["inventorySha256"], "originalCovered": clock["overall"]["coveredDecisions"],
            "scheduledDecisions": clock["overall"]["scheduledDecisions"], "originalExclusions": len(outcomes),
            "excludedHoursRead": len({(row["date"], row["hour"]) for row in outcomes}),
            "bothEndpointsReconstructed": sum(row["bothEndpointsReconstructed"] for row in outcomes),
            "freshSameRootThroughoutLookback": sum(row["freshSameRootThroughoutLookback"] for row in outcomes),
            "daily": by_day, "decisions": outcomes, "authority": {"developmentOnly": True, "independentlyCorroborated": False,
            "originalCoverageRevised": False, "strategyScored": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("clock", type=Path)
    cli.add_argument("clock_sha256")
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    report = verify(args.root.absolute(), args.clock, args.clock_sha256)
    print(canonical({"reportSha256": bind_file(args.output, report), **{key: value for key, value in report.items() if key != "decisions"}}).decode(), end="")
