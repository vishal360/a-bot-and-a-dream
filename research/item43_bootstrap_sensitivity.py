"""Run the frozen Item 43 bootstrap sensitivity study on synthetic paths only."""
import argparse
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from hashlib import sha256
from importlib.metadata import version
from itertools import product
import json
from pathlib import Path
import platform
from random import Random

from btc_trial_statistics import SCHEMA, estimate
from item43_dependence_family import grid, residuals
from item43_synthetic_power import HERE, load_plan, rate, sign, source_pin

PLAN_PIN = "5cacf16eac5efb30da57507e43e657cec9c675ef2d6725aa431c773d9a978834"


def sensitivity_plan():
    path = HERE / "item43_bootstrap_sensitivity_plan.json"
    if source_pin(path) != PLAN_PIN:
        raise ValueError("Sensitivity plan changed")
    plan = json.loads(path.read_bytes())
    for name, expected in plan["pins"].items():
        if source_pin(HERE / name) != expected:
            raise ValueError(f"Frozen dependency changed: {name}")
    return plan


def run_family(index, plan, original):
    base = plan["firstSeed"] + plan["stride"] * index
    rng = Random(base)
    exposure = []
    for hour in range(plan["hours"]):
        active = hour % 24 < 12
        delta = (40_000 if active else -24_000) + 48_000 * sign(rng)
        exposure.append(delta // 2 if active else 0)

    cells = {}
    for offset, member in enumerate(plan["members"], start=1):
        noise = residuals(base, offset, len(exposure), plan["taps"], plan["scale"])
        for effect in plan["activeEffects"] if member == "A" else [0]:
            capital = original["capitalMicros"]
            points = grid(capital, exposure, noise, effect)
            for block, reps in product(plan["meanBlockHours"], plan["replications"]):
                bootstrap = {**original["bootstrap"], "seed": plan["bootstrapStart"] + index,
                             "meanBlockPeriods": block, "replications": reps, "confidenceBps": plan["confidenceBps"]}
                result = estimate({"schema": SCHEMA, "capitalMicros": capital, "periodMs": 3_600_000,
                                   "closedRoundTrips": 30, "points": points, "bootstrap": bootstrap})
                if result["status"] != "estimated":
                    raise ValueError(f"Missing worker estimate in family {index}")
                bounds = {k: result["intervals"][k]["lower"] for k in ("flat", "fundedHold")}
                cells.setdefault(f"{block}:{reps}", {})[f"{member}:{effect}"] = bounds
    return {"index": index, "cells": cells}


def summarize(families, plan):
    n = plan["families"]
    if [f["index"] for f in families] != list(range(n)):
        raise ValueError("Incomplete or reordered family records")
    rates, contrasts = [], []
    blocks, replications = plan["meanBlockHours"], plan["replications"]
    pairs = [((block, replications[0]), (block, replications[1])) for block in blocks]
    pairs += [((blocks[0], reps), (blocks[1], reps)) for reps in replications]
    for effect in plan["activeEffects"]:
        keys = [f"A:{effect}"] if effect else [f"{member}:0" for member in plan["members"]]
        passed = {}
        for block, reps in product(blocks, replications):
            cell = f"{block}:{reps}"
            flags = []
            for family in families:
                bounds = family["cells"][cell]
                flags.append(any(bounds[k]["flat"] > 0 and bounds[k]["fundedHold"] > 0 for k in keys))
            passed[cell] = flags
            rates.append({"cell": cell, "effect": effect, **rate(sum(flags), n)})
        for (b0, r0), (b1, r1) in pairs:
            before, after = f"{b0}:{r0}", f"{b1}:{r1}"
            transitions = list(zip(passed[before], passed[after]))
            gains, losses = transitions.count((False, True)), transitions.count((True, False))
            contrasts.append({"before": before, "after": after, "effect": effect, "gains": gains,
                              "losses": losses, "deltaPp": 100 * (gains - losses) / n})
    return rates, contrasts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--jobs", type=int, default=6, choices=range(1, 9))
    args = parser.parse_args()
    plan = sensitivity_plan()
    original = load_plan()
    if args.receipt.exists():
        parser.error("Choose a new receipt filename")
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        families = list(pool.map(partial(run_family, plan=plan, original=original), range(plan["families"])))
    rates, contrasts = summarize(families, plan)
    receipt = {"schema": plan["study"], "planLfSha256": PLAN_PIN, "runnerLfSha256": source_pin(Path(__file__)),
               "versions": {"python": platform.python_version(), "arch": version("arch"), "numpy": version("numpy")},
               "families": families, "rates": rates, "contrasts": contrasts}
    payload = (json.dumps(receipt, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    with args.receipt.open("xb") as f:
        f.write(payload)
    print("SHA-256", sha256(payload).hexdigest())
    for row in rates:
        print(row["cell"], row["effect"], row["count"], "/", row["total"], row["wilson95"])
    for row in contrasts:
        print(row["before"], "->", row["after"], row["effect"], "+", row["gains"], "-", row["losses"], row["deltaPp"], "pp")


if __name__ == "__main__":
    main()
