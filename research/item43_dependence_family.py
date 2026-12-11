"""Synthetic-only item 43 factorial stress study. Usage: pass a new receipt filename."""
import argparse
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
from random import Random

from btc_trial_statistics import SCHEMA, estimate
from item43_synthetic_power import HERE, load_plan, rate, sign, source_pin

PLAN = HERE / "item43_dependence_family_plan.json"
PIN = "906690487f68afc04e1bf863556a186b5dd40a9d2fc28a0b9f8323693cfb30c2"


def residuals(base, member, periods, taps, scale):
    rng = Random(base + member)
    signs = [sign(rng) for _ in range(periods + 2)]
    prior = Random(1_000_000 + base + member)
    signs = [sign(prior) for _ in range(taps - 3)] + signs
    return [scale * sum(signs[h:h+taps]) for h in range(periods)]


def grid(capital, exposure, noise, effect):
    candidate = matched = capital
    points = []
    def append(hour):
        points.append({"timeMs": hour * 3_600_000, "candidateMicros": candidate,
                       "flatMicros": capital, "fundedHoldMicros": matched})
    append(0)
    for h, delta in enumerate(exposure):
        matched += delta
        candidate += delta + (noise[h] + effect if h % 24 < 12 else 0)
        append(h + 1)
    return points


def family(args):
    index, old, plan, original = args
    base = original["firstSeed"] + original["seedStride"] * index
    rng = Random(base)
    exposure = []
    for hour in range(plan["hours"]):
        active = hour % 24 < 12
        market = (40_000 if active else -24_000) + 48_000 * sign(rng)
        exposure.append(market // 2 if active else 0)
    cells = {}
    for taps, scale in plan["kernels"]:
        for width in plan["widths"]:
            bounds = {}
            for member in range(1, width + 1):
                noise = residuals(base, member, len(exposure), taps, scale)
                for effect in plan["effectsActiveMicros"] if member == 1 else [0]:
                    key = f"{chr(64 + member)}:{effect}"
                    if taps == 3 and width == 2:
                        bounds[key] = old[key + ":conditional"]
                        continue
                    payload = {"schema": SCHEMA, "capitalMicros": original["capitalMicros"],
                               "points": grid(original["capitalMicros"], exposure, noise, effect),
                               "periodMs": 3_600_000, "closedRoundTrips": 30, "bootstrap": {
                                   **original["bootstrap"], "confidenceBps": 10_000 - 1000 // width,
                                   "seed": 1_429_675 + index}}
                    result = estimate(payload)
                    if result["status"] != "estimated":
                        raise ValueError("Paired worker did not estimate all intervals")
                    bounds[key] = {k: result["intervals"][k]["lower"] for k in ("flat", "fundedHold")}
            cells[f"{taps}:{width}"] = bounds
    return {"index": index, "cells": cells}


def report(plan, families):
    results = []
    for taps, _ in plan["kernels"]:
        for width in plan["widths"]:
            for effect in plan["effectsActiveMicros"]:
                count = 0
                for f in families:
                    cell = f["cells"][f"{taps}:{width}"]
                    keys = [f"A:{effect}"] if effect else [k for k in cell if k.endswith(":0")]
                    count += any(min(cell[k].values()) > 0 for k in keys)
                results.append({"taps": taps, "members": width, "activeEffectMicros": effect,
                                "event": "A detected" if effect else "any null member passed",
                                **rate(count, len(families))})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=6)
    args = parser.parse_args()
    if source_pin(PLAN) != PIN:
        raise ValueError("Stress plan changed")
    plan = json.loads(PLAN.read_bytes())
    original = load_plan()
    raw = (HERE.parent / "data/item43-synthetic-power-v1.json").read_bytes()
    if sha256(raw).hexdigest() != plan["baseReceiptSha256"]:
        raise ValueError("Original simulation receipt changed")
    old = json.loads(raw)
    if [f["family"] for f in old["families"]] != list(range(plan["families"])):
        raise ValueError("Incomplete baseline")
    tasks = [(f["family"], f["lowerBounds"], plan, original) for f in old["families"]]
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        families = list(pool.map(family, tasks))
    results = report(plan, families)
    receipt = {"planLfSha256": PIN, "runnerLfSha256": source_pin(Path(__file__)),
               "arch": version("arch"), "numpy": version("numpy"), "families": families, "results": results}
    payload = (json.dumps(receipt, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    with args.receipt.open("xb") as out:
        out.write(payload)
    print("SHA256:", sha256(payload).hexdigest())
    for row in results:
        print(row["taps"], row["members"], row["activeEffectMicros"], row["count"], row["wilson95"])


if __name__ == "__main__":
    main()
