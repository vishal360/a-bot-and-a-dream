"""Compare diagnostic depth reconstruction with independent strict Lighter BTC replay."""
import argparse
from pathlib import Path

from audit_lighter_exit_trades import NEAR_NS, plan_cases
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes
from verify_lighter_book_state_parity import Ladder, MAX_AGE_NS, MILLISECOND_NS, book_digest, parquet_events, replay
from verify_lighter_depth_range import HOUR, database_rows
from verify_tardis_lighter_exit_chain import DAY, END_MS, EXIT_MS, START_MS, make_inventory, read_page, slice_paths


def reconstruct(events, wanted, start_ns, end_ns, *, by_receipt=False, roots=None, full_books=None):
    """Apply causal contiguous depth for comparison only. Keep the strict evaluator separate."""
    bids, asks = Ladder(True), Ladder(False)
    sides = {"bid": bids, "ask": asks}
    clock = start_ns
    nonce = published = root = None
    states = {}
    for frame in events:
        require(clock <= frame.receipt_ns < end_ns, "Reconstruction is not in receipt order")
        clock = frame.receipt_ns
        if (type(frame.publication_ms) is not int or frame.publication_ms <= 0 or frame.publication_ms * MILLISECOND_NS > clock or
                type(frame.nonce) is not int or frame.nonce <= 0):
            nonce = published = None
            continue
        if frame.kind == "snapshot":
            bids.clear()
            asks.clear()
            root = (clock, frame.nonce)
        elif (frame.kind != "update" or nonce is None or type(frame.begin) is not int or frame.begin != nonce or
              frame.nonce < nonce or frame.publication_ms < published or
              (frame.nonce == nonce and any(sides[side].amounts.get(price, 0) != qty for (side, price), qty in frame.levels.items()))):
            nonce = published = None
            continue
        for (side, price), qty in frame.levels.items():
            sides[side].set(price, qty)
        bid, ask = bids.best(), asks.best()
        if bid is None or ask is None or bid >= ask:
            nonce = published = None
            continue
        nonce, published = frame.nonce, frame.publication_ms
        fresh = clock - published * MILLISECOND_NS <= MAX_AGE_NS
        key = (clock, published, nonce) if by_receipt else nonce
        if fresh and key in wanted and len(bids.amounts) >= 5 and len(asks.amounts) >= 5:
            levels = bids.top_five(), asks.top_five()
            require(key not in states or states[key][2] == levels, "Ambiguous repeated state at a comparison nonce")
            if key not in states:
                states[key] = clock, published, levels
                if roots is not None:
                    roots[key] = root
                if full_books is not None and key in full_books:
                    full_books[key] = book_digest((bids.full_levels(), asks.full_levels()))
    return states


def verify(week, diagnostic, diagnostic_pin, midnight, independent_inventory, independent_pin):
    import duckdb

    plan = plan_cases(diagnostic, diagnostic_pin)
    case = next((row for row in plan["cases"] if row["date"] == DAY and row["exitMs"] == EXIT_MS), None)
    require(case is not None, "The pinned diagnostic lacks the independently rooted December 1 exit")
    retained, _ = pinned_json(independent_inventory, independent_pin, 64 * 1024)
    require(retained == make_inventory(week, midnight), "Independent Tardis inventory is incomplete or changed")
    slots = list(slice_paths(week, midnight))

    def page(index):
        offset, minutes, folder = slots[index]
        return read_page(folder, offset, minutes, retained["sources"][index]["receiptSha256"])

    cutoff = EXIT_MS * MILLISECOND_NS
    lower, upper = cutoff - NEAR_NS, cutoff + NEAR_NS
    last = page(len(slots) - 1)
    expected = {row.nonce for row in last if row is not None and lower <= row.receipt_ns < upper}
    start = cutoff // HOUR * HOUR
    path = week / f"{DAY}T{case['exitUtc'][11:13]}" / "book.parquet"
    pin = case["depthSourceSha256"]
    checked_bytes(path, pin, MAX_PARQUET)
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        clocks = database_rows(db, path)
        wanted = expected & {row[4] for row in clocks if lower <= row[0] < upper}
        latest_pre = next((row[4] for row in reversed(clocks) if row[0] < cutoff), None)
        alternate = reconstruct(parquet_events(db, path, upper), wanted, start, upper)
        strict_alternate, _ = replay(parquet_events(db, path, upper), wanted, start, upper)
    checked_bytes(path, pin, MAX_PARQUET)
    frames = (row for index in range(len(slots)) for row in (last if index == len(slots) - 1 else page(index)))
    independent, audit = replay(frames, wanted, START_MS * MILLISECOND_NS, END_MS * MILLISECOND_NS)
    shared = {nonce for nonce in alternate.keys() & independent.keys()
              if lower <= alternate[nonce][0] < upper and lower <= independent[nonce][0] < upper}
    checks = [{"nonce": nonce, "alternateReceiptOffsetNs": alternate[nonce][0] - cutoff,
               "independentReceiptOffsetNs": independent[nonce][0] - cutoff,
               "alternateBookSha256": book_digest(alternate[nonce][2]), "independentBookSha256": book_digest(independent[nonce][2]),
               "exactTopFive": alternate[nonce][2] == independent[nonce][2]} for nonce in sorted(shared)]
    both_before = [row for row in checks if row["alternateReceiptOffsetNs"] < 0 and row["independentReceiptOffsetNs"] < 0]
    latest_match = any(row["nonce"] == latest_pre and row["exactTopFive"] and
                       0 <= cutoff - alternate[latest_pre][1] * MILLISECOND_NS <= MAX_AGE_NS and
                       0 <= cutoff - independent[latest_pre][1] * MILLISECOND_NS <= MAX_AGE_NS for row in both_before)
    return {"schema": "algory-lighter-exit-reconstructed-depth-v1", "market": 1, "exitUtc": case["exitUtc"],
            "missingExitDiagnosticSha256": diagnostic_pin, "alternateHourSha256": pin, "independentInventorySha256": independent_pin,
            "comparisonHalfWindowNs": NEAR_NS, "independentAudit": audit, "sharedNonces": len(wanted), "sharedStates": len(checks),
            "strictAlternateStates": len(strict_alternate), "exactTopFive": sum(row["exactTopFive"] for row in checks),
            "exactTopFiveReceivedBeforeBoth": sum(row["exactTopFive"] for row in both_before),
            "latestAlternatePreExitNonce": latest_pre, "latestAlternatePreExitCorroborated": latest_match,
            "rows": checks, "authority": {"researchOnly": True, "strictClockPolicyChanged": False, "holdingCoverageQualified": False,
                                          "fillsAdded": 0, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for arg in ("week", "diagnostic", "diagnostic_sha256", "midnight", "independent_inventory", "independent_sha256", "output"):
        cli.add_argument(arg, type=str if arg.endswith("sha256") else Path)
    args = cli.parse_args()
    report = verify(args.week, args.diagnostic, args.diagnostic_sha256, args.midnight, args.independent_inventory, args.independent_sha256)
    print(canonical({"reportSha256": bind_file(args.output, report), **{key: value for key, value in report.items() if key != "rows"}}).decode(), end="")
