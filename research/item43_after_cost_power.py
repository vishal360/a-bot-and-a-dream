"""Measure paired detection power for a predeclared synthetic funding edge."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import platform

import numpy as np
from scipy.stats import binomtest

from item43_adjustment_gates import _evaluate_rule
from item43_selection_null import RULES, market, signs

from verify_btc_funded_development import BPS, positions

HERE = Path(__file__).resolve().parent
PLAN_SHA = "bf90b2bc26ce27feed419c19ccec1f2abe998238e05f1cadfb2c5cf36daea49b"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def evaluate(seed, plan):
    bars, path_hash = market(signs(seed, plan["days"] * 288), plan["stepBps"], plan["initialCents"])
    schedules = {rule: positions(rule, bars) for rule in RULES}
    trend, _ = schedules[RULES[0]]
    credits = [0] * len(bars)
    for hour in range(1, len(bars) - 1):
        if trend[hour] and not trend[hour - 1]:
            credits[hour + 1] = bars[hour][0] * plan["grossCreditBps"] // BPS
    funded = [(*bar[:4], credit, credit) for bar, credit in zip(bars, credits, strict=True)]
    rules = []
    for allocation in plan["allocations"]:
        for rule, (targets, first) in schedules.items():
            hold = [hour >= first for hour in range(len(bars))]
            rules.append(_evaluate_rule(rule, allocation, funded, targets, hold, plan["confidenceBps"]))
    return dict(seed=seed, pathSha256=path_hash, fundingSha256=sha(np.asarray(credits, dtype="<i8").tobytes()),
                creditEvents=sum(value != 0 for value in credits), rules=rules)


def endpoint(rows, indices):
    both = looser = neither = 0
    for row in rows:
        selected = [row["rules"][i]["passed"] for i in indices]
        if any(r["9875"] and not r["9750"] for r in selected):
            raise ValueError("Non-nested confidence verdicts")
        if any(r["9875"] for r in selected):
            both += 1
        elif any(r["9750"] for r in selected):
            looser += 1
        else:
            neither += 1
    total = len(rows)
    ci = binomtest(looser, total).proportion_ci(confidence_level=0.95, method="exact")
    return dict(total=total, familyOnlyDetections=both + looser, adjustedDetections=both, both=both,
                looserOnly=looser, tighterOnly=0, neither=neither, pairedLoss=looser / total, pairedLoss95=[ci.low, ci.high])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=6)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    raw = (HERE / "item43_after_cost_power_plan.json").read_bytes()
    if sha(raw) != PLAN_SHA:
        raise ValueError("Changed power plan")
    plan = json.loads(raw)
    pins = dict(plan["sourcePins"])
    for name, expected in pins.items():
        if sha((HERE / name).read_bytes()) != expected:
            raise ValueError(f"Changed source: {name}")
    pins[Path(__file__).name] = sha(Path(__file__).read_bytes())
    seeds = range(plan["firstSeed"], plan["firstSeed"] + plan["paths"])
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        rows = list(pool.map(evaluate, seeds, [plan] * len(seeds), chunksize=4))
    summary = {key: endpoint(rows, indices) for key, indices in
               (("plantedTrend", (0, 2)), ("currentTrend", (2,)), ("anyCampaign", range(4)))}
    result = dict(study=plan["study"], planSha256=PLAN_SHA, sourceSha256=pins, rows=rows, summary=summary,
                  runtime=dict(python=platform.python_version(), **{p: version(p) for p in ("numpy", "scipy", "arch")}))
    raw = (json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n").encode()
    with args.output.open("xb") as output:
        output.write(raw)
    print("Receipt SHA-256:", sha(raw))
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
