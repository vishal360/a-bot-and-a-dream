"""Read back the locked synthetic two-window experiment, without invoking Stage A or reading a trial DB."""
import argparse
from collections import Counter
import hashlib
import math
from pathlib import Path

import numpy as np

from item43_campaign_funded import _bootstrap_indices
from item43_selection_null import market, signs
from verify_btc_funded_development import AUCTION, TREND, DAY_MS, digest, ledger, positions
from verify_item43_prior_adjustment import pinned_json, require

ROOT = Path(__file__).resolve().parents[1]
PLAN_SHA = "34afcf071172b9e3a98d9e9f1d7cf2a61bee0f348d8ab74d13ec5fba208a63cb"
LEVELS = ("9750", "9875")


def generated_market(plan, cell, seed, *, development):
    count = plan["days"] * 288
    if development:
        directions = signs(seed, count)
    else:
        blocks = [hashlib.sha256(f"{plan['study']}|{cell}|{seed}|{i}".encode()).digest()
                  for i in range((count + 255) // 256)]
        directions = np.unpackbits(np.frombuffer(b"".join(blocks), dtype=np.uint8), bitorder="little")[:count].tolist()
    bars, price_hash = market(directions, plan["stepBps"], plan["initialCents"])
    targets, _ = positions(TREND, bars)
    credits = [0] * len(bars)
    for h, (previous, current) in enumerate(zip(targets, targets[1:]), start=1):
        if not previous and current and h + 1 < len(bars):
            credits[h+1] = bars[h][0] * plan["cells"][cell]["creditBps"] // 10000
    funded = [(*b[:4], c, c) for b, c in zip(bars, credits, strict=True)]
    return funded, price_hash, hashlib.sha256(np.array(credits, dtype="<i8").tobytes()).hexdigest()


def index_unique(rows):
    keyed = {(r["cell"], r["seed"]): r for r in rows}
    require(len(keyed) == len(rows), "Duplicate cell/seed")
    return keyed


def check_locks(plan, locks):
    count = 0
    capital = plan["policy"]["capitalMicros"]
    for cell, spec in plan["cells"].items():
        receipt = pinned_json(ROOT / spec["receipt"], spec["sha256"])
        paths = [row for row in receipt["rows"] if row.get("stepBps", plan["stepBps"]) == plan["stepBps"]]
        require([row["seed"] for row in paths] == list(range(spec["firstSeed"], spec["firstSeed"]+spec["paths"])),
                "Missing or duplicate development seed")
        for row in paths:
            key = cell, row["seed"]
            lock = locks[key]
            require(lock["developmentPriceSha256"] == row["pathSha256"] and set(lock["arms"]) == set(LEVELS),
                    "Changed development reference")
            candidates = row["rules"][2:]
            require([(r["name"], r["allocationBps"]) for r in candidates] == [(TREND, 9000), (AUCTION, 9000)],
                    "Unexpected current family")
            bars = None
            for level in LEVELS:
                # Sort by descending matched excess, then ascending frozen family index.
                ranked = sorted((r["matchedMarks"][-1] - r["candidateMarks"][-1], i)
                                for i, r in enumerate(candidates) if r["passed"][level])
                if not ranked:
                    require(lock["arms"][level] is None, "Development rejection was replaced by a selection")
                    continue
                winner = candidates[ranked[0][1]]
                if bars is None:
                    bars, prices, credits = generated_market(plan, *key, development=True)
                    require(prices == row["pathSha256"] and (cell == "null" or credits == row["fundingSha256"]),
                            "Selected development path differs")
                targets, first = positions(winner["name"], bars)
                candidate, trips, _, exposure, _ = ledger(bars, targets, 9000, capital, 5)
                matched, *_ = ledger(bars, [i >= first for i in range(len(bars))], exposure, capital, 5)
                require(lock["arms"][level] == dict(rule=winner["name"], exposureBps=exposure)
                        and (trips, candidate, matched) ==
                        (winner["closedRoundTrips"], winner["candidateMarks"], winner["matchedMarks"]),
                        "Selected rule, exposure, or retained development account differs")
            count += 1
    require(len(locks) == count, "Additional development rows")


def check_worker(intervals, points, trips, level, plan):
    policy = plan["policy"]
    capital, n = policy["capitalMicros"], plan["days"]
    cash = [p["candidateMicros"] for p in points]
    hold = [p["fundedHoldMicros"] for p in points]
    changes = np.diff(cash)
    pairs = np.column_stack((changes, changes - np.diff(hold))) / capital
    daily_drawdown = max(np.maximum.accumulate(cash) - cash)
    floor = policy["minimumExcessBps"] / 10000 / n
    max_drawdown = capital * policy["maximumDrawdownBps"] // 10000
    both_passed = True
    require(len(intervals) == 2, "Missing base-cost block")
    for record, block in zip(intervals, (7, 14), strict=True):
        bootstrap = dict(confidenceBps=int(level), meanBlockPeriods=block, replications=5000, seed=policy["seed"],
                         minimumPeriods=90, minimumTrades=25)
        request = dict(schema="algory-btc-trial-statistics-v1", capitalMicros=capital, periodMs=DAY_MS,
                       closedRoundTrips=trips, points=points, bootstrap=bootstrap)
        worker = record["worker"]
        require(digest(request) == worker["inputSha256"] == record["inputSha256"] and
                worker["bootstrap"] == bootstrap and worker["periods"] == n and worker["closedRoundTrips"] == trips and
                worker["excessMicros"] == {"flat": str(cash[-1]-capital), "fundedHold": str(cash[-1]-hold[-1])},
                "Worker request or accounts differ from independent locked replay")
        if trips < 25:
            require(worker["status"] == "inconclusive" and worker["intervals"] is None and
                    worker["reasons"] == ["minimum-trades"], "Wrong sample decision")
            expected = "inconclusive"
        else:
            require(worker["status"] == "estimated" and worker["reasons"] == [], "Expected estimated interval")
            # Same stationary draws, independent vectorized percentile and verdict calculation.
            means = pairs[_bootstrap_indices(block)].mean(axis=1)
            q = (1 - int(level)/10000) * 50
            low, high = np.percentile(means, [q, 100-q], axis=0)
            for j, lane in enumerate(("flat", "fundedHold")):
                measured = worker["intervals"][lane]
                require(np.allclose((measured["mean"], measured["lower"], measured["upper"]),
                                    (pairs[:, j].mean(), low[j], high[j]), rtol=1e-11, atol=1e-14),
                        "Worker interval differs")
            if daily_drawdown > max_drawdown or any(high < floor):
                expected = "not-promoted"
            elif all(low > floor):
                expected = "passed-criteria"
            else:
                expected = "inconclusive"
        require(record["verdict"]["verdict"] == expected, "Worker decision differs")
        both_passed = both_passed and expected == "passed-criteria"
    return both_passed


def check_trial(plan, bars, trial, lock, level):
    policy = plan["policy"]
    capital, exposure = policy["capitalMicros"], lock["exposureBps"]
    require((trial["rule"], trial["exposureBps"]) == (lock["rule"], exposure), "Did not keep original lock")
    targets, first = positions(lock["rule"], bars)
    hold = [i >= first for i in range(len(bars))]
    required_pass = True
    point_gates_pass = True
    for s, cost in zip(trial["scenarios"], (2, 5, 10), strict=True):
        candidate, trips, drawdown, fit, open_at_end = ledger(bars, targets, 9000, capital, cost)
        matched, *_ = ledger(bars, hold, exposure, capital, cost, high_funding=True)
        excess = (candidate[-1] - capital, candidate[-1] - matched[-1])
        require(s["cost"] == cost and s["exposureBps"] == exposure and s["failure"] is None and
                s["closedCycles"] == trips and s["drawdownMicros"] == str(drawdown) and s["openAtEnd"] is open_at_end and
                (s["excessCashMicros"], s["excessMatchedMicros"]) == tuple(map(str, excess)),
                "Follow-up account differs (including locked benchmark)")
        economics = (trips >= 25 and min(excess)*10000 > capital*policy["minimumExcessBps"]
                     and drawdown*10000 <= capital*policy["maximumDrawdownBps"])
        if cost in (5, 10):
            point_gates_pass = point_gates_pass and economics
        if cost == 5:
            points = [dict(timeMs=plan["fromMs"]+i*DAY_MS, candidateMicros=a, flatMicros=capital, fundedHoldMicros=b)
                      for i, (a, b) in enumerate(zip(candidate, matched, strict=True))]
            # Always check requests even for a loss at an economic gate.
            intervals_pass = check_worker(s["intervals"], points, trips, level, plan)
            economics = economics and intervals_pass
            second_fit = fit
        else:
            require(s["intervals"] == [], "Unexpected worker at diagnostic or stress cost")
        require(s["passed"] is economics, "Scenario verdict differs")
        if cost != 2:
            required_pass = required_pass and economics
    require(trial["passed"] is required_pass, "Joint cost decision differs")
    return second_fit, point_gates_pass


def check_endpoint(cell, target, locks, followups, summary):
    eligible_count = Counter()
    table = Counter()
    support_min, support_max, width_squares = 0, 0, 0
    for key, row in locks.items():
        if key[0] != cell:
            continue
        eligible = [bool(arm and (not target or arm["rule"] == target)) for arm in (row["arms"][k] for k in LEVELS)]
        outcome = tuple(ok and followups[key]["arms"][k]["passed"] for k, ok in zip(LEVELS, eligible))
        table[outcome] += 1
        eligible_count.update(k for k, ok in zip(LEVELS, eligible) if ok)
        common = row["arms"]["9750"] == row["arms"]["9875"]
        possible = [a-b for a in range(1+eligible[0]) for b in range(1+eligible[1]) if not (common and b > a)]
        require(int(outcome[0])-int(outcome[1]) in possible, "Outcome outside paired support")
        support_min += min(possible)
        support_max += max(possible)
        width_squares += (max(possible)-min(possible))**2
    n = sum(table.values())
    both, lost, gained, neither = (table[t] for t in ((True, True), (True, False), (False, True), (False, False)))
    require([summary[k] for k in ("total", "both", "looserOnly", "tighterOnly", "neither")] ==
            [n, both, lost, gained, neither], "Paired census differs")
    for k, passed in zip(LEVELS, (both+lost, both+gained)):
        eligible = eligible_count[k]
        require(summary["arms"][k] == dict(eligibleLocks=eligible, repeated=passed, rateAllPaths=passed/n,
                                            rateAmongEligible=passed/eligible if eligible else None), "Detection rates differ")
    delta_count = lost-gained
    bound = math.sqrt(-math.log(.05/2)*width_squares/2)
    expected = [max(support_min, delta_count-bound)/n, min(support_max, delta_count+bound)/n]
    require(summary["pairedLoss"] == delta_count/n and np.allclose(summary["pairedLoss95"], expected, rtol=0, atol=1e-13),
            "Conditional paired interval differs")


def verify(lockfile, lock_pin, receipt_path, receipt_pin):
    plan = pinned_json(ROOT/"research/item43_locked_replication_plan.json", PLAN_SHA)
    manifest = pinned_json(lockfile, lock_pin)
    receipt = pinned_json(receipt_path, receipt_pin)
    require(receipt["planSha256"] == manifest["planSha256"] == PLAN_SHA and receipt["locksSha256"] == lock_pin and
            receipt["study"] == manifest["study"] == plan["study"], "Study/lock pin differs")
    require(set(receipt["implementationSha256"]) ==
            {"research/item43_locked_replication.py", "scripts/replay-btc-synthetic-replication.ts"}, "Wrong driver manifest")
    # A later engine edit may replace a working-tree file; then require its retained pinned bytes.
    retained = []
    for name, pin in {**plan["sourcePins"], **receipt["implementationSha256"]}.items():
        if hashlib.sha256((ROOT/name).read_bytes()).hexdigest() != pin:
            copy = ROOT/"data/item43-locked-replication/pinned-sources"/name
            require(copy.is_file() and hashlib.sha256(copy.read_bytes()).hexdigest() == pin, f"Source mismatch: {name}")
            retained.append(name)
    locks, followups = index_unique(manifest["rows"]), index_unique(receipt["followups"])
    check_locks(plan, locks)
    require(set(followups) == {key for key, r in locks.items() if any(r["arms"].values())},
            "Missing eligible or additional synthetic follow-up")
    requests = 0
    fits = {}
    strict_edge = Counter()
    lost_edges = Counter()
    price_hashes = set()
    for key, result in followups.items():
        bars, price_hash, credit_hash = generated_market(plan, *key, development=False)
        require((price_hash, credit_hash) == (result["priceSha256"], result["fundingSha256"]) and
                price_hash != locks[key]["developmentPriceSha256"] and price_hash not in price_hashes,
                "Fresh synthetic market or funding path mismatch")
        price_hashes.add(price_hash)
        require(set(result["arms"]) == set(LEVELS), "Wrong evaluated confidence arms")
        for level in LEVELS:
            lock, trial = locks[key]["arms"][level], result["arms"][level]
            if lock is None:
                require(trial is None, "Opened an unselected arm")
            else:
                second_fit, point_pass = check_trial(plan, bars, trial, lock, level)
                fits[(*key, lock["rule"])] = (lock["exposureBps"], second_fit)
                requests += 2
                if key[0] == "edge" and level == "9875" and lock["rule"] == TREND:
                    if not point_pass:
                        strict_edge["failed economic, drawdown or sample gate"] += 1
                    elif not trial["passed"]:
                        strict_edge["cleared point gates; missed interval floor"] += 1
                    else:
                        strict_edge["repeated"] += 1
        if key[0] == "edge":
            loose, tight = (result["arms"][level] for level in LEVELS)
            if loose and loose["rule"] == TREND and loose["passed"]:
                if not tight or tight["rule"] != TREND:
                    lost_edges["no strict trend lock"] += 1
                elif not tight["passed"]:
                    lost_edges["strict follow-up failed"] += 1
    endpoints = (("nullAny", "null", None), ("edgeTrend", "edge", TREND), ("edgeAny", "edge", None))
    require(set(receipt["summary"]) == {name for name, _, _ in endpoints}, "Wrong reported endpoints")
    for name, cell, target in endpoints:
        check_endpoint(cell, target, locks, followups, receipt["summary"][name])
    primary = receipt["summary"]["edgeTrend"]
    require(sum(strict_edge.values()) == primary["arms"]["9875"]["eligibleLocks"] and
            sum(lost_edges.values()) == primary["looserOnly"], "Attrition does not reconcile")
    different = sum(locked != fit for locked, fit in fits.values())
    print(f"Verified {len(locks)} development decisions per arm, {len(followups)} fresh price/funding pairs, "
          f"{requests} worker input hashes and intervals, all three paired tables and conditional bounds.")
    print(f"Development exposure differed from the second-window fit in {different}/{len(fits)} selected rule/path pairs.")
    print("Pinned sources read from the retained snapshot:", retained or "none")
    print("Stricter trend locks:", dict(strict_edge), "Looser-only repetitions:", dict(lost_edges))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("locks", type=Path)
    parser.add_argument("locks_sha256")
    parser.add_argument("receipt", type=Path)
    parser.add_argument("receipt_sha256")
    args = parser.parse_args()
    verify(args.locks, args.locks_sha256, args.receipt, args.receipt_sha256)
