"""Audit known Lighter BTC exits and a second-provider outage without scoring fills."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from audit_lighter_exit_trades import NEAR_NS, plan_cases
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_alternate_archive import checked_bytes, MAX_PARQUET
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, book_digest, parquet_events, replay, tardis_events
from verify_lighter_depth_range import HOUR, database_rows
from verify_lighter_exit_reconstructed_depth import reconstruct


DELAY_NS = 700 * MILLISECOND_NS
NOVEMBER_DAY = "2026-11-01"
NOVEMBER_PARQUET_SHA256 = "03e75c8b9a2a4b39b3baec2a036d6d59196b4c1c08ea2d55bd7c3afc9d67a969"
NOVEMBER_SLICES = (
    (720, 3, "1200", "c22601df0e3d1ecbf0b6cf55ba939ae8b029fe94d1edac0a3308f69d0246ba77"),
    (723, 8, "1203", "2e1b9c422d264f9eed2bae08f1e417dfc1b0a18f19b6523c4abc50aa4dd8b4a9"),
    (731, 5, "1211", "feae210c502c01ec218370d294955812c573252f55024e9e9bf336b3e34cc242"),
    (736, 8, "1216", "1d10d36a97ba3188087806aa864c3a7f6e5cbb9ca91eea9a2a68c92d670f29c0"),
)


def exit_cutoff_keys(rows, cutoff):
    prior = next((row for row in reversed(rows) if row[0] < cutoff), None)
    reference = ((prior[0], prior[1], prior[4]) if prior and
                 prior[1] * MILLISECOND_NS <= prior[0] and cutoff - prior[1] * MILLISECOND_NS <= MAX_AGE_NS else None)
    later = [(row[0], row[1], row[4]) for row in rows if cutoff + DELAY_NS <= row[0] < cutoff + NEAR_NS and
             row[1] * MILLISECOND_NS > cutoff and 0 <= row[0] - row[1] * MILLISECOND_NS <= MAX_AGE_NS]
    return reference, later


def select_witnesses(states, reference, candidates, cutoff):
    def witness(key):
        if key not in states:
            return None
        receipt, publication, book = states[key]
        return {"receiptOffsetNs": receipt-cutoff, "publicationOffsetNs": publication*MILLISECOND_NS-cutoff,
                "nonce": key[2], "topFiveSha256": book_digest(book)}

    executable_key = next((key for key in candidates if key in states), None)
    return {"reference": witness(reference), "delayedQuote": witness(executable_key)}


def verify_exits(db, week, diagnostic, diagnostic_pin):
    plan = plan_cases(diagnostic, diagnostic_pin)
    cases = []
    for case in plan["cases"]:
        cutoff = case["exitMs"] * MILLISECOND_NS
        start, end = cutoff // HOUR * HOUR, cutoff + NEAR_NS
        require(end <= start + HOUR, "An exit crosses the available pinned hour")
        path = week / f"{case['date']}T{case['exitUtc'][11:13]}" / "book.parquet"
        pin = case["depthSourceSha256"]
        checked_bytes(path, pin, MAX_PARQUET)
        rows = database_rows(db, path)
        reference, candidates = exit_cutoff_keys(rows, cutoff)
        wanted = set(candidates)
        if reference:
            wanted.add(reference)
        if wanted:
            recovered = reconstruct(parquet_events(db, path, end), wanted, start, end, by_receipt=True)
            strict, audit = replay(parquet_events(db, path, end), wanted, start, end, by_receipt=True)
            excluded = audit["excluded"]
        else:
            recovered, strict, excluded = {}, {}, None
        cases.append({"exitUtc": case["exitUtc"], "hourSha256": pin, "candidateDelayedReceipts": len(candidates),
                      "strict": select_witnesses(strict, reference, candidates, cutoff),
                      "strictReplayExcluded": excluded, "diagnostic": select_witnesses(recovered, reference, candidates, cutoff)})
        checked_bytes(path, pin, MAX_PARQUET)
    return cases


def november_tardis_slices(root, midnight_ms):
    events = []
    for offset, size, slug, pin in NOVEMBER_SLICES:
        folder = root / f"tardis-20261101-{slug}"
        receipt, _ = pinned_json(folder / "receipt.json", pin, 8192)
        start, stop = midnight_ms + offset * 60_000, midnight_ms + (offset + size) * 60_000
        url = urlsplit(receipt["url"])
        filters = json.dumps([{"channel": "order_book", "symbols": ["1"]}], separators=(",", ":"))
        require(receipt["schema"] == "algory-tardis-btc-development-slice-v1" and receipt["date"] == NOVEMBER_DAY and
                receipt["from"] == start and receipt["to"] == stop and receipt["file"] == "order-book.jsonl" and
                receipt["scope"] == "local-development-only" and
                url.scheme == "https" and url.netloc == "api.tardis.dev" and url.path == "/v1/data-feeds/lighter" and not url.fragment and
                parse_qs(url.query) == {"from": [NOVEMBER_DAY], "offset": [str(offset)], "sliceSize": [str(size)], "filters": [filters]},
                "November Tardis page scope differs")
        raw = checked_bytes(folder / receipt["file"], receipt["sha256"], 32 * 1024 * 1024)
        page = tardis_events(raw)
        require(len(raw) == receipt["bytes"] and all(row is None or start*MILLISECOND_NS <= row.receipt_ns < stop*MILLISECOND_NS for row in page),
                "November Tardis page clocks or bytes differ")
        events.extend(page)
    return events


def gap_witnesses(alternate, strict_tardis):
    witnesses = []
    for a, b in zip(alternate, alternate[1:]):
        if b.receipt_ns-a.receipt_ns > MAX_AGE_NS:
            inside = [state for state in strict_tardis.values() if a.receipt_ns < state[0] < b.receipt_ns]
            first = min((state[0] for state in inside), default=None)
            witnesses.append({"providerGapNs": b.receipt_ns-a.receipt_ns, "lastReceiptNs": str(a.receipt_ns),
                              "nextReceiptNs": str(b.receipt_ns), "nextMessage": b.kind, "nextNonce": b.nonce,
                              "independentStrictStatesInside": len(inside),
                              "firstIndependentStrictReceiptNs": None if first is None else str(first)})
    return witnesses


def verify_november(db, sources):
    midnight = int(datetime(2026, 11, 1, tzinfo=timezone.utc).timestamp()) * 1000
    start = (midnight + 720*60_000)*MILLISECOND_NS
    end = (midnight + 744*60_000)*MILLISECOND_NS
    path = sources / "recent.parquet"
    checked_bytes(path, NOVEMBER_PARQUET_SHA256, MAX_PARQUET)
    database_rows(db, path)
    alternate = list(parquet_events(db, path, end))
    tardis = november_tardis_slices(sources, midnight)
    wanted_tardis = {row.nonce for row in tardis if row is not None}
    shared = {row.nonce for row in alternate} & wanted_tardis
    alt_states, alt_audit = replay(alternate, shared, start, end)
    independent, ind_audit = replay(tardis, wanted_tardis, start, end)
    common = alt_states.keys() & independent.keys()
    checked_bytes(path, NOVEMBER_PARQUET_SHA256, MAX_PARQUET)
    return {"date": NOVEMBER_DAY, "fromMs": start//MILLISECOND_NS, "toMs": end//MILLISECOND_NS,
            "alternateSourceSha256": NOVEMBER_PARQUET_SHA256, "independentReceiptPins": [slot[3] for slot in NOVEMBER_SLICES],
            "alternateAudit": alt_audit, "independentAudit": ind_audit, "sharedEndNonces": len(shared),
            "sharedStrictStates": len(common), "exactTopFive": sum(alt_states[key][2] == independent[key][2] for key in common),
            "alternateGaps": gap_witnesses(alternate, independent)}


def verify(week, diagnostic, diagnostic_pin, sources):
    import duckdb

    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "256MB"}) as db:
        exits = verify_exits(db, week, diagnostic, diagnostic_pin)
        november = verify_november(db, sources)
    return {"schema": "algory-lighter-recovery-matrix-v1", "market": 1, "diagnosticSha256": diagnostic_pin,
            "delayNs": DELAY_NS, "deadlineNs": NEAR_NS, "exits": exits, "novemberIndependentOutage": november,
            "authority": {"researchOnly": True, "independentExecutionQualified": False, "holdingCoverageQualified": False,
                          "productionPolicyChanged": False, "fillsAdded": 0, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("week", "diagnostic", "diagnostic_sha256", "november_sources", "output"):
        cli.add_argument(name, type=str if name.endswith("sha256") else Path)
    args = cli.parse_args()
    report = verify(args.week, args.diagnostic, args.diagnostic_sha256, args.november_sources)
    print(canonical({"reportSha256": bind_file(args.output, report), **report}).decode(), end="")
