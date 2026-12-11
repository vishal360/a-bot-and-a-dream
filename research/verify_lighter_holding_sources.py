"""Reconcile the fixed December 1 holding window across two raw Lighter tapes."""
import argparse
from pathlib import Path

from audit_lighter_exit_trades import NEAR_NS, plan_cases
from collect_lighter_free_depth import bind_file, canonical, retained
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, book_digest, parquet_events, replay
from verify_lighter_depth_range import HOUR, database_rows
from verify_lighter_exit_reconstructed_depth import reconstruct
from verify_lighter_recovery_matrix import DELAY_NS, exit_cutoff_keys, select_witnesses
from verify_tardis_lighter_exit_chain import DAY, END_MS, ENTRY_MS, EXIT_MS, START_MS, decision_keys, key, make_inventory, read_page, slice_paths, summarize


ENTRY, EXIT = ENTRY_MS*MILLISECOND_NS, EXIT_MS*MILLISECOND_NS
LOWER, UPPER = ENTRY-NEAR_NS, EXIT+NEAR_NS
BOUNDARY = EXIT//HOUR*HOUR


def clock_metrics(observations, start, stop):
    require(start < stop, "Expected a positive holding interval")
    rows = [(receipt, published) for receipt, published in observations if start <= receipt <= stop]
    stamps = [start, *(receipt for receipt, _ in rows), stop]
    gaps = [right-left for left, right in zip(stamps, stamps[1:])]
    require(all(gap >= 0 for gap in gaps), "Nonmonotonic holding receipts")
    ages = [receipt-published*MILLISECOND_NS for receipt, published in rows]
    return {"fromReceiptNs": str(start), "toReceiptNs": str(stop), "observations": len(rows),
            "maximumReceiptGapNs": max(gaps), "receiptGapsOverLimit": sum(gap > MAX_AGE_NS for gap in gaps),
            "publicationClocksOutsideTolerance": sum(not 0 <= age <= MAX_AGE_NS for age in ages),
            "maximumPublicationAgeNs": max(ages, default=None)}


def boundary_comparison(tail, head, full):
    receipt_same = head[0] == BOUNDARY
    gap = head[0]-tail[0]
    common = tail[1:] == head[1:]
    full_equality = full.get(tail) is not None and full.get(tail) == full.get(head)
    return {"receiptGapNs": gap, "openingAtHourBoundary": receipt_same, "samePublicationAndNonce": common,
            "tailHash": full.get(tail), "openingHash": full.get(head), "sameFullDepth": full_equality,
            "diagnosticBoundaryMatches": receipt_same and 0 < gap <= MAX_AGE_NS and common and full_equality}


def alternate_holding(db, week, inventory_pin, exit_source_pin):
    inventory, _ = pinned_json(week / "sources.json", inventory_pin, 1024*1024)
    require(inventory["schema"] == "algory-lighter-free-depth-range-v1" and inventory["market"] == 1, "Expected a BTC depth inventory")
    hours = [row for row in inventory["hours"] if row["date"] == DAY and row["hour"] in (8, 9)]
    require([row["hour"] for row in hours] == [8, 9] and hours[1]["sha256"] == exit_source_pin,
            "The alternate source hours do not bind the disputed exit")
    all_states, book_hashes, observations, boundaries, decisions = {}, {}, [], [], []
    for row, cutoff in zip(hours, (ENTRY, EXIT), strict=True):
        directory = week / f"{DAY}T{row['hour']:02d}"
        require(retained(directory, DAY, row["hour"]) == row and row["status"] == "available", "Alternate holding hour differs from its pin")
        start = cutoff//HOUR*HOUR
        end = min(start+HOUR, UPPER)
        file = directory / row["file"]
        clocks = database_rows(db, file)
        reference, delayed = exit_cutoff_keys(clocks, cutoff)
        boundary_row = clocks[-1] if row["hour"] == 8 else clocks[0]
        require(row["hour"] == 8 or boundary_row[2] == "snapshot", "Alternate hour has no opening snapshot")
        witness = (boundary_row[0], boundary_row[1], boundary_row[4])
        boundaries.append(witness)
        book_hashes[witness] = None
        wanted = {(event[0], event[1], event[4]) for event in clocks if LOWER <= event[0] < UPPER}
        wanted.add(witness)
        states = reconstruct(parquet_events(db, file, end), wanted, start, end, by_receipt=True, full_books=book_hashes)
        require(not (all_states.keys() & states.keys()), "Alternate hourly captures overlap in receipt identity")
        all_states.update(states)
        observations.extend((event[0], event[1]) for event in clocks if LOWER <= event[0] < UPPER)
        decisions.append({"decisionMs": cutoff//MILLISECOND_NS, **select_witnesses(states, reference, delayed, cutoff)})
        require(retained(directory, DAY, row["hour"]) == row, "Alternate holding hour changed during reconstruction")
    candidates = [row["delayedQuote"] for row in decisions]
    clock = clock_metrics(observations, ENTRY+candidates[0]["receiptOffsetNs"], EXIT+candidates[1]["receiptOffsetNs"]) if all(candidates) else None
    return {"sourceHours": [{"hour": row["hour"], "sha256": row["sha256"]} for row in hours], "decisions": decisions,
            "hourBoundary": boundary_comparison(*boundaries, book_hashes), "holdingClocks": clock}, all_states


def independent_holding(week, midnight, inventory, pin, alternate_nonces):
    sealed, _ = pinned_json(inventory, pin, 64*1024)
    require(sealed == make_inventory(week, midnight), "Independent source receipts do not reproduce their inventory")
    slots = list(slice_paths(week, midnight))

    def page(index):
        offset, count, directory = slots[index]
        return read_page(directory, offset, count, sealed["sources"][index]["receiptSha256"])

    endpoint_pages = {len(slots)-4: page(len(slots)-4), len(slots)-1: page(len(slots)-1)}
    decisions = {at: decision_keys(rows, at) for at, rows in zip((ENTRY_MS, EXIT_MS), endpoint_pages.values(), strict=True)}
    wanted = {item for reference, others in decisions.values() for item in [reference, *others] if item is not None}
    clocks = []

    def stream():
        for index in range(len(slots)):
            for frame in endpoint_pages[index] if index in endpoint_pages else page(index):
                if frame is not None and LOWER <= frame.receipt_ns < UPPER:
                    clocks.append((frame.receipt_ns, frame.publication_ms))
                    if frame.nonce in alternate_nonces:
                        wanted.add(key(frame))
                yield frame

    roots = {}
    states, audit = replay(stream(), wanted, START_MS*MILLISECOND_NS, END_MS*MILLISECOND_NS, by_receipt=True, provenance=roots)
    points, same_root = summarize(decisions, states, roots)
    a, b = (item["execution"] for item in points)
    metrics = clock_metrics(clocks, int(a["receiptNs"]), int(b["receiptNs"])) if a and b else None
    return {"audit": audit, "decisions": points, "sameStrictRoot": bool(same_root), "holdingClocks": metrics}, states


def reconcile(alternate, independent):
    # Group by ending nonce while keeping distinct receipt witnesses in both lanes.
    def by_nonce(states):
        result = {}
        for (_, _, nonce), (receipt, publication, book) in states.items():
            if not LOWER <= receipt < UPPER:
                continue
            group = result.setdefault(nonce, [])
            digest = book_digest(book)
            require(not group or group[0][2] == digest, "A provider changed its book at an unchanged native nonce")
            group.append((receipt, publication, digest))
        return result

    left, right = by_nonce(alternate), by_nonce(independent)
    common = left.keys() & right.keys()
    exact = {nonce for nonce in common if left[nonce][0][2] == right[nonce][0][2]}
    def endpoint(left_quote, cutoff, kind):
        if not left_quote:
            return None
        nonce = left_quote["nonce"]
        same = nonce in exact and right[nonce][0][2] == left_quote["topFiveSha256"]
        def in_same_timing_window(receipt, publication):
            if kind == "reference":
                return receipt < cutoff and 0 <= cutoff-publication*MILLISECOND_NS <= MAX_AGE_NS
            return cutoff+DELAY_NS <= receipt < cutoff+NEAR_NS and publication*MILLISECOND_NS > cutoff
        return {"nonce": nonce, "exactStateOnIndependentTape": same,
                "exactStateInIndependentTimingWindow": same and any(in_same_timing_window(receipt, publication) for receipt, publication, _ in right[nonce])}
    return {"sharedEndingNonces": len(common), "exactTopFive": len(exact), "differentTopFive": len(common-exact)}, endpoint


def verify(week, diagnostic, diagnostic_pin, alternate_pin, midnight, independent_inventory, independent_pin):
    import duckdb

    case = next((row for row in plan_cases(diagnostic, diagnostic_pin)["cases"] if row["exitMs"] == EXIT_MS), None)
    require(case and case["date"] == DAY, "The pinned case does not contain the fixed December 1 exit")
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        alternate, raw_alternate = alternate_holding(db, week, alternate_pin, case["depthSourceSha256"])
    independent, raw_independent = independent_holding(week, midnight, independent_inventory, independent_pin, {item[2] for item in raw_alternate})
    comparison, verify_endpoint = reconcile(raw_alternate, raw_independent)
    named = [{"decisionMs": item["decisionMs"], **{kind: verify_endpoint(item[kind], item["decisionMs"]*MILLISECOND_NS, kind)
             for kind in ("reference", "delayedQuote")}} for item in alternate["decisions"]]
    return {"schema": "algory-lighter-holding-source-reconciliation-v1", "market": 1, "diagnosticSha256": diagnostic_pin,
            "alternateInventorySha256": alternate_pin, "independentInventorySha256": independent_pin, "alternate": alternate,
            "independent": independent, "comparison": {**comparison, "alternateSelectedQuotes": named},
            "authority": {"researchOnly": True, "productionPolicyChanged": False, "executionCoverageQualified": False,
                          "settlementVerified": False, "strategyScored": False, "fillsAdded": 0, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("week", "diagnostic", "diagnostic_sha256", "alternate_sha256", "midnight", "independent_inventory", "independent_sha256", "output"):
        cli.add_argument(name, type=str if name.endswith("sha256") else Path)
    args = cli.parse_args()
    result = verify(args.week, args.diagnostic, args.diagnostic_sha256, args.alternate_sha256, args.midnight,
                    args.independent_inventory, args.independent_sha256)
    print(canonical({"reportSha256": bind_file(args.output, result), **result}).decode(), end="")
