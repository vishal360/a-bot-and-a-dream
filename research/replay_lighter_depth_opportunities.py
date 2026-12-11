"""Replay full depth on a pinned range and count the frozen book-filter opportunities."""
import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import date
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import sys

from btc_book_opportunity import MIN_DELTA, candle_closes, price_opportunity
from collect_lighter_free_depth import bind_file, canonical, retained, validate_range
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MILLISECOND_NS, parquet_events, replay
from verify_lighter_depth_range import HOUR, LOOKBACK, STEP


def identity(endpoint, cutoff_ns):
    receive, publication = int(endpoint["receivedNs"]), int(endpoint["publicationNs"])
    nonce = endpoint["nativeNonce"]
    require(type(nonce) is int and nonce > 0 and 0 < publication <= receive < cutoff_ns and
            publication % MILLISECOND_NS == 0, "Endpoint does not bind a strictly prior source event")
    return receive, publication // MILLISECOND_NS, nonce


def endpoints(decision):
    if not decision["usableClockAndNonce"]:
        return None
    start, end = decision["endpoints"]
    t = decision["timeMs"] * MILLISECOND_NS
    require(start["snapshotRoot"] == end["snapshotRoot"] and start["snapshotRoot"] is not None, "Different roots in a usable feature window")
    return identity(start, t - LOOKBACK), identity(end, t)


def imbalance(book):
    bid, ask = (sum(Fraction(qty) for _, qty in side) for side in book)
    return round(1_000_000 * (bid - ask) / (bid + ask))


def project_decisions(decisions, endpoint_states, closes):
    result = []
    for draft, selected in decisions:
        ts = draft["timeMs"]
        price = price_opportunity(closes, ts * 1000)
        book = filtered = None
        reasons = list(draft["reasons"])
        if selected:
            start, end = (endpoint_states.get(key) for key in selected)
            if start and end:
                earlier, later = imbalance(start[2]), imbalance(end[2])
                book = {"currentImbalancePpm": later, "deltaImbalancePpm": later - earlier}
                if price is not None:
                    filtered = price and later > 0 and later - earlier >= MIN_DELTA
            else:
                reasons.append("full-book-replay-refused-endpoint")
        result.append({"timeMs": ts, "priceOpportunity": price, "bookOpportunity": filtered,
                       "book": book, "bookUnavailableReasons": reasons})
    return result


def summary(rows):
    return {"scheduled": len(rows), "bookCoverage": sum(row["book"] is not None for row in rows),
            "commonInputs": sum(row["bookOpportunity"] is not None for row in rows),
            "priceOpportunities": sum(row["priceOpportunity"] is True for row in rows),
            "priceOpportunitiesOnCommonInputs": sum(row["priceOpportunity"] is True and row["bookOpportunity"] is not None for row in rows),
            "priceOpportunitiesWithoutFullBook": sum(row["priceOpportunity"] is True and row["bookOpportunity"] is None for row in rows),
            "bookFilteredOpportunities": sum(row["bookOpportunity"] is True for row in rows),
            "rawDepthRefusals": sum("full-book-replay-refused-endpoint" in row["bookUnavailableReasons"] for row in rows)}


def hour_projection(task):
    import duckdb

    root, clock, source, closes, checkpoint, scope = task
    day, hour = source["date"], source["hour"]
    require((day, hour, source["status"]) == (clock["date"], clock["hour"], clock["state"]), "Clock audit and archive identity differ")
    directory = root / f"{day}T{hour:02d}"
    require(retained(directory, day, hour) == source, "Retained hour differs from archive identity")
    decisions = clock["decisions"]
    t = decisions[-1]["timeMs"] * MILLISECOND_NS
    start = t - HOUR
    expected_times = list(range(start + STEP, t + 1, STEP))
    require(t % HOUR == 0 and [row["timeMs"] * MILLISECOND_NS for row in decisions] == expected_times,
            "Opportunity decision schedule differs")
    identity = {"scopeSha256": scope, "date": day, "hour": hour, "sourceSha256": source.get("sha256")}
    path = checkpoint / f"{day}T{hour:02d}.json"
    if path.exists():
        require(path.resolve() == path.absolute() and 0 < path.stat().st_size <= 64 * 1024, "Unexpected opportunity checkpoint")
        saved = json.loads(path.read_bytes())
        data = saved["result"]
        require(saved["identity"] == identity and (data["date"], data["hour"]) == (day, hour) and
                [row["timeMs"] * MILLISECOND_NS for row in data["decisions"]] == expected_times and
                saved["resultSha256"] == hashlib.sha256(canonical(data)).hexdigest(), "Retained opportunity checkpoint differs")
        return data
    pairs = [(row, endpoints(row)) for row in decisions]
    wanted = {key for _, pair in pairs if pair is not None for key in pair}
    if wanted:
        require(source["status"] == "available", "Clock decisions cannot use an unavailable archive")
        file = directory / source["file"]
        with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                                "threads": "1", "memory_limit": "256MB"}) as query:
            states, _ = replay(parquet_events(query, file, t), wanted, start, t, by_receipt=True)
        require(retained(directory, day, hour) == source, "Parquet changed during full-depth replay")
    else:
        states = {}
    result = {"date": day, "hour": hour, "decisions": project_decisions(pairs, states, closes)}
    bind_file(path, {"identity": identity, "result": result, "resultSha256": hashlib.sha256(canonical(result)).hexdigest()})
    return result


def run(root, clock_path, clock_pin, candle_path, candle_pin, checkpoint, jobs):
    import duckdb

    root = root.absolute()
    require(root.resolve() == root, "Archive range resolves through an alias")
    audit, _ = pinned_json(clock_path, clock_pin, 4 * 1024 * 1024)
    inventory, _ = pinned_json(root / "sources.json", audit["inventorySha256"], 1024 * 1024)
    plan, _ = pinned_json(root / "plan.json", audit["planSha256"], 8192)
    require(audit["schema"] == "algory-lighter-depth-range-clock-audit-v2" and audit["market"] == inventory["market"] == plan["market"] == 1 and
            audit["planSha256"] == inventory["planSha256"] and plan["scope"] == "development-only-calendar-coverage",
            "Unexpected opportunity study scope")
    expected_hours = validate_range(date.fromisoformat(plan["from"]), plan["days"])
    require([(h["date"], h["hour"]) for h in inventory["hours"]] == expected_hours and
            [(h["date"], h["hour"]) for h in audit["hours"]] == expected_hours, "Opportunity archive calendar differs")
    candles, _ = pinned_json(candle_path, candle_pin, 8 * 1024 * 1024)
    closes = candle_closes(candles)
    module = Path(__file__)
    dependencies = (module.name, "verify_lighter_book_state_parity.py", "verify_lighter_alternate_archive.py",
                    "btc_book_opportunity.py", "verify_lighter_depth_range.py", "verify_tardis_btc_ioc_pilot.py",
                    "collect_lighter_free_depth.py", "verify_btc_funding_coverage.py", "btc_execution_cost_envelope.py",
                    "btc_book_execution_coverage.py", "btc_book_signal_coverage.py", "verify_btc_book_gap.py")
    scope = {"clockAuditSha256": clock_pin, "inventorySha256": audit["inventorySha256"], "candleSha256": candle_pin,
             "duckdb": duckdb.__version__, "python": list(sys.version_info[:3]),
             "sources": {name: hashlib.sha256((module.parent / name).read_bytes()).hexdigest() for name in dependencies}}
    scope_sha256 = hashlib.sha256(canonical(scope)).hexdigest()
    checkpoint = (checkpoint / scope_sha256).absolute()
    require(checkpoint.resolve() == checkpoint and 1 <= jobs <= 8, "Unsafe checkpoint path or worker count")
    checkpoint.mkdir(parents=True, exist_ok=True)
    require(bind_file(checkpoint / "plan.json", scope) == scope_sha256, "Opportunity checkpoint scope differs")
    tasks = [(root, clock, source, closes, checkpoint, scope_sha256)
             for clock, source in zip(audit["hours"], inventory["hours"], strict=True)]
    hours = []
    with ProcessPoolExecutor(max_workers=jobs) as workers:
        for hour in workers.map(hour_projection, tasks):
            hours.append(hour)
            if hour["hour"] == 23:
                print(f"Replayed the archived Lighter day {hour['date']}", file=sys.stderr, flush=True)
    all_decisions = [d for hour in hours for d in hour["decisions"]]
    start = (date.fromisoformat(plan["from"]) - date(1970, 1, 1)).days * 24 * HOUR
    end = start + plan["days"] * 24 * HOUR
    require([d["timeMs"] for d in all_decisions] == [ns // MILLISECOND_NS for ns in range(start + STEP, end + 1, STEP)],
            "Expected all planned consecutive decision times")
    return {
        "schema": "algory-lighter-depth-opportunities-v1", "market": 1, "clockAuditSha256": clock_pin,
        "inventorySha256": audit["inventorySha256"], "candleSha256": candle_pin,
        "policy": {"lookbackNs": LOOKBACK, "minimumImbalanceChangePpm": MIN_DELTA, "levelsPerSide": 5},
        "overall": summary(all_decisions),
        "daily": {d: summary([row for hour in hours if hour["date"] == d for row in hour["decisions"]])
                  for d in sorted({hour["date"] for hour in hours})},
        "hours": hours, "authority": {"developmentOnly": True, "actualFillsObserved": False, "roundTripsEstimated": False,
                                     "strategyScored": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("clock_audit", type=Path)
    parser.add_argument("clock_audit_sha256")
    parser.add_argument("candles", type=Path)
    parser.add_argument("candle_sha256")
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    checkpoint = args.output.parent / "opportunity-checkpoints"
    report = run(args.directory, args.clock_audit, args.clock_audit_sha256, args.candles, args.candle_sha256, checkpoint, args.jobs)
    pin = bind_file(args.output, report)
    print(json.dumps({"reportSha256": pin, **report["overall"], "daily": report["daily"]}))
