"""Fixed 700 ms Standard IOC buy and sell diagnostics on the December 6-8 development archive."""
import argparse
from collections import Counter
from pathlib import Path

from collect_lighter_free_depth import bind_file
from lighter_book_ioc_quote_projection import project
from replay_lighter_book_ioc_pairs import REQUESTED_ATOMS, leg
from verify_btc_funding_coverage import pinned_json, require

INVENTORY = "93fb08f7ea942daa0d92ce092d03b068003418f69a79336a21b7ab20f881fdf7"
DEPTH = "cd36d1e062c0f03fc2a493078884b8ceaf37a8c8730657a6a1074a183564dd04"
STEP_MS = 300_000


def run(root, destination, jobs):
    inventory, _ = pinned_json(root / "sources.json", INVENTORY, 1 << 20)
    rows, _ = pinned_json(root / "full-book-cutoffs-v1.json", DEPTH, 1 << 20)
    start, stop = rows[0][0] - STEP_MS, rows[-1][0]
    times = [t for t, _, _ in rows]
    require(len(times) == 864 and times == list(range(start + STEP_MS, stop + 1, STEP_MS)), "Incomplete denominator")
    plan = {"schema": "algory-december-6-8-cutoff-ioc-v1", "inventorySha256": INVENTORY, "depthSha256": DEPTH,
            "fromMs": start, "toMs": stop, "probeTimesMs": times, "requestBtc": "0.015", "delayMs": 700,
            "deadlineMs": 2500, "maxAgeMs": 1500, "levels": 5, "guardBps": 50, "adverseMidLimitBps": 5,
            "feeBps": 0, "sides": ["buy", "sell"], "developmentOnly": True}
    destination.mkdir(parents=True, exist_ok=True)
    plan_pin = bind_file(destination / "plan.json", plan)
    quotes = project(root, inventory, plan, plan_pin, destination / "checkpoints", jobs)
    quotes_pin = bind_file(destination / "quotes.json", quotes)
    hours = {hour["hourStartMs"]: hour for hour in quotes["hours"]}
    observations = []
    counts = {side: Counter() for side in plan["sides"]}
    failures = Counter()
    for t, reasons, hashes in rows:
        require(len(hashes) == (0 if reasons else 2), "Unexpected cutoff evidence")
        sides = {}
        for side in plan["sides"]:
            if reasons:
                probe = {"status": "unavailable", "reason": "depth-refused", "fill": None}
            else:
                # No candle benchmark supplied: only the strictly prior midpoint is tested.
                probe = leg(t, side, REQUESTED_ATOMS, 700, hours, {t: None}, (start, stop))
            status = probe["status"]
            within = probe.get("withinMidCostBps", {}).get("5")
            counts[side][status] += 1
            if status == "filled" and within:
                counts[side]["fullWithin5Bps"] += 1
            sides[side] = {"status": status, "reason": probe["reason"], "fill": probe["fill"], "within5Bps": within}
        if sides["buy"]["reason"]:
            failures[sides["buy"]["reason"]] += 1
        observations.append({"timeMs": t, "depthReasons": reasons, "sides": sides})
    summary = {"scheduledPerSide": len(times), "counts": counts, "unavailableByReason": failures}
    report = {"planSha256": plan_pin, "quotesSha256": quotes_pin, **summary, "observations": observations,
              "actualFillsObserved": False, "strategyScored": False}
    print("plan", plan_pin, "quotes", quotes_pin, "report", bind_file(destination / "report.json", report))
    print(summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    run(args.archive.resolve(), args.destination.resolve(), args.jobs)
