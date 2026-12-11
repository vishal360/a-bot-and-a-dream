"""Verify the synthetic item 43 after-cost power receipt against an external SHA-256."""
import argparse
from collections import Counter
import hashlib
import math
from pathlib import Path

import numpy as np
from scipy.stats import beta

from verify_btc_funded_development import AUCTION, TREND, ledger
from verify_item43_prior_adjustment import CAPITAL, check_int, check_rule, pinned_json, require, worker_spot


HERE = Path(__file__).resolve().parent
PLAN_PIN = "bf90b2bc26ce27feed419c19ccec1f2abe998238e05f1cadfb2c5cf36daea49b"
BOOTSTRAP_SEED = 20261205
ENDPOINTS = {"plantedTrend": (0, 2), "currentTrend": (2,), "anyCampaign": (0, 1, 2, 3)}


def price_path(plan, seed):
    rng = np.random.Generator(np.random.PCG64(seed))
    bits = rng.integers(0, 2, size=plan["days"] * 288, dtype=np.int8)
    cents = plan["initialCents"]
    prices = [cents]
    step = plan["stepBps"]
    for up in bits.tolist():
        move = min(cents - 1, (cents * step + 5000) // 10000)
        cents += move if up else -move
        prices.append(cents)
    return np.array(prices, dtype="<i8")


def trend_funding(prices, credit_bps):
    opens = prices[:-1:12].tolist()
    closes = prices[12::12].tolist()
    hours = len(closes)
    targets = [False] * hours
    credits = np.zeros(hours, dtype="<i8")
    entry = None
    # At the opening of hour h we have closes only through h-1.
    for h in range(9, hours):
        recent = closes[h-9:h]
        if entry is None:
            rises = sum(a < b for a, b in zip(recent, recent[1:]))
            if rises >= 6 and recent[-1] * 10000 >= recent[0] * 10035:
                entry = h
                if h + 1 < hours:
                    credits[h + 1] = opens[h] * 10000 * credit_bps // 10000
        elif h - entry == 4 or recent[-3] >= recent[-2] >= recent[-1]:
            entry = None
        targets[h] = entry is not None
    return targets, credits


def spot_check(row, indices, prices, credits, targets):
    bars = []
    for hour, credit in enumerate(credits.tolist()):
        window = prices[12*hour:12*hour+13].tolist()
        ohlc = (window[0], max(window), min(window), window[-1])
        bars.append(tuple(v * 10000 for v in ohlc) + (credit, credit))
    for index in indices:
        rule = row["rules"][index]
        label = f"seed {row['seed']}, trend allocation {rule['allocationBps']}"
        candidate, cycles, _, exposure, _ = ledger(bars, targets, rule["allocationBps"], CAPITAL, 5)
        matched, *_ = ledger(bars, [h >= 9 for h in range(len(bars))], exposure, CAPITAL, 5)
        require(candidate == rule["candidateMarks"] and matched == rule["matchedMarks"],
                f"{label}: daily marks do not match reconstructed ledgers")
        check_int(rule["closedRoundTrips"], cycles, label + " cycles")
        worker_spot(rule, label, BOOTSTRAP_SEED)


def check_summary(summary, table, label):
    both, neither = table[True, True], table[False, False]
    lost, gained = table[True, False], table[False, True]
    n = sum(table.values())
    require(gained == 0, f"{label}: tighter-only detections")
    counts = dict(total=n, familyOnlyDetections=both+lost, adjustedDetections=both+gained,
                  both=both, neither=neither, looserOnly=lost, tighterOnly=gained)
    for name, count in counts.items():
        check_int(summary[name], count, f"{label}: {name}")
    rate = summary["pairedLoss"]
    require(type(rate) in (int, float) and rate == (lost-gained)/n, f"{label}: incorrect paired loss")
    lower = beta.ppf(.025, lost, n-lost+1) if lost else 0.
    upper = beta.isf(.025, lost+1, n-lost) if lost < n else 1.
    interval = summary["pairedLoss95"]
    require(isinstance(interval, list) and len(interval) == 2 and
            all(type(v) in (int, float) and 0 <= v <= 1 and math.isclose(v, b, abs_tol=1e-12, rel_tol=0)
                for v, b in zip(interval, (lower, upper))), f"{label}: incorrect exact interval")


def verify(path, digest):
    plan = pinned_json(HERE / "item43_after_cost_power_plan.json", PLAN_PIN)
    receipt = pinned_json(path, digest.lower())
    require(receipt["study"] == plan["study"] and receipt["planSha256"] == PLAN_PIN, "study identity mismatch")
    manifest = receipt["sourceSha256"]
    require(set(manifest) == set(plan["sourcePins"]) | {"item43_after_cost_power.py"}, "wrong source manifest")
    for name, pin in manifest.items():
        require(hashlib.sha256((HERE / name).read_bytes()).hexdigest() == pin and
                plan["sourcePins"].get(name, pin) == pin, f"{name}: source hash mismatch")
    for name in ("python", "numpy", "arch", "scipy"):
        value = receipt["runtime"][name]
        require(isinstance(value, str) and value.strip(), f"missing {name} version")

    seeds = range(plan["firstSeed"], plan["firstSeed"] + plan["paths"])
    rows = {}
    for row in receipt["rows"]:
        seed = row["seed"]
        require(type(seed) is int and seed in seeds and seed not in rows, f"unexpected or duplicate seed {seed}")
        rows[seed] = row
    require(len(rows) == len(seeds), "missing planned paths")
    configs = [dict(rule=name, allocationBps=a) for a in plan["allocations"] for name in (TREND, AUCTION)]
    tables = {key: Counter() for key in ENDPOINTS}
    spots = {}
    for seed in seeds:
        row = rows[seed]
        prices = price_path(plan, seed)
        targets, credits = trend_funding(prices, plan["grossCreditBps"])
        for field, values in (("pathSha256", prices), ("fundingSha256", credits)):
            require(hashlib.sha256(values.tobytes()).hexdigest() == row[field], f"{seed}: {field} mismatch")
        check_int(row["creditEvents"], int(np.count_nonzero(credits)), f"{seed}: credit events")
        rules = row["rules"]
        require(isinstance(rules, list) and len(rules) == len(configs), f"{seed}: wrong rule count")
        for index, (rule, config) in enumerate(zip(rules, configs)):
            check_rule(rule, config, f"{seed}: rule {index}")
        for name, indices in ENDPOINTS.items():
            loose, tight = (any(rules[i]["passed"][str(level)] for i in indices) for level in plan["confidenceBps"])
            tables[name][loose, tight] += 1
            if name == "plantedTrend" and loose and not tight and "firstPrimaryLoss" not in spots:
                index = next(i for i in indices if rules[i]["passed"]["9750"] and not rules[i]["passed"]["9875"])
                spots["firstPrimaryLoss"] = seed, index
        for i in ENDPOINTS["plantedTrend"]:
            if rules[i]["gate"] == "estimated":
                spots.setdefault("firstEstimatedTrend", (seed, i))
        spot_indices = sorted({i for s, i in spots.values() if s == seed})
        if spot_indices:
            spot_check(row, spot_indices, prices, credits, targets)
    require(set(receipt["summary"]) == set(ENDPOINTS), "wrong summary endpoints")
    for name, table in tables.items():
        check_summary(receipt["summary"][name], table, name)
    return f"Verified {len(rows)} price and funding paths, credit counts and three paired endpoints; worker cases (seed, rule index): {spots}."


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("expected_sha256")
    args = parser.parse_args()
    try:
        print(verify(args.receipt, args.expected_sha256))
    except (KeyError, OSError, TypeError, ValueError, OverflowError) as exc:
        parser.exit(1, f"Verification failed: {exc}\n")
