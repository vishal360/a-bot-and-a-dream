"""Run item 43's frozen synthetic two-member families using the existing paired worker."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
from importlib.metadata import version
import json
from math import sqrt
from pathlib import Path
import platform
from random import Random
from statistics import NormalDist

from btc_trial_statistics import SCHEMA, estimate

HERE = Path(__file__).resolve().parent
PLAN_PIN = "dabab4ce8a129e53b8cc25522f227d4fcfa9bdc0e6b9b4c0c351dfcdaf87c45e"


def source_pin(path):
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def load_plan():
    path = HERE / "item43_synthetic_power_plan.json"
    if source_pin(path) != PLAN_PIN:
        raise ValueError("Frozen simulation plan changed")
    plan = json.loads(path.read_bytes())
    if source_pin(HERE / "btc_trial_statistics.py") != plan["workerSourceLfSha256"]:
        raise ValueError("Frozen paired worker changed")
    return plan


def sign(rng):
    return 1 if rng.getrandbits(1) else -1


def family(index):
    plan = load_plan()
    base = plan["firstSeed"] + index * plan["seedStride"]
    rng = Random(base + plan["streamOffsets"]["market"])
    active = [hour % 24 < 12 for hour in range(plan["hours"])]
    market = [(40_000 if on else -24_000) + 48_000 * sign(rng) for on in active]
    result = {}
    for member in plan["members"]:
        rng = Random(base + plan["streamOffsets"][member])
        older, previous = sign(rng), sign(rng)
        residual = []
        for on in active:
            current = sign(rng)
            residual.append(24_000 * (older + previous + current) if on else 0)
            older, previous = previous, current
        effects = plan["memberAEffectsActiveMicros"] if member == "A" else [plan["memberBEffectActiveMicros"]]
        for effect in effects:
            for control in plan["controls"]:
                capital = plan["capitalMicros"]
                candidate = benchmark = capital
                points = []
                for hour in range(len(active) + 1):
                    points.append({"timeMs": hour * 3_600_000, "flatMicros": capital,
                                   "candidateMicros": candidate, "fundedHoldMicros": benchmark})
                    if hour < len(active):
                        exposure = market[hour] // 2 if active[hour] else 0
                        candidate += exposure + residual[hour] + (effect if active[hour] else 0)
                        benchmark += exposure if control == "conditional" else market[hour] // 4
                payload = {"schema": SCHEMA, "capitalMicros": capital, "periodMs": 3_600_000,
                           "closedRoundTrips": len(active) // 24, "points": points,
                           "bootstrap": {**plan["bootstrap"], "seed": 1_429_675 + index}}
                stats = estimate(payload)
                if stats["status"] != "estimated":
                    raise ValueError(f"Unexpected worker status for family {index}")
                lower = {name: value["lower"] for name, value in stats["intervals"].items()}
                result[f"{member}:{effect}:{control}"] = lower
    return {"family": index, "lowerBounds": result}


def rate(count, total):
    z = NormalDist().inv_cdf(.975)
    p = count / total
    den = 1 + z*z/total
    center = (p + z*z/(2*total)) / den
    radius = z * sqrt(p*(1-p)/total + z*z/(4*total*total)) / den
    return {"count": count, "total": total, "rate": p,
            "wilson95": [max(0, center-radius), min(1, center+radius)]}


def summarize(plan, families):
    if [f["family"] for f in families] != list(range(plan["families"])):
        raise ValueError("Incomplete or reordered simulation")
    results = []
    for control in plan["controls"]:
        for effect in plan["memberAEffectsActiveMicros"]:
            a_count = b_count = any_count = 0
            for f in families:
                bounds = f["lowerBounds"]
                a = min(bounds[f"A:{effect}:{control}"].values()) > 0
                b = min(bounds[f"B:0:{control}"].values()) > 0
                a_count += a
                b_count += b
                any_count += a or b
            results.append({"control": control, "activeEffectMicrosA": effect,
                            "memberA": rate(a_count, len(families)), "memberB": rate(b_count, len(families)),
                            "anyMember": rate(any_count, len(families))})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--jobs", type=int, default=4, choices=range(1, 9))
    args = parser.parse_args()
    plan = load_plan()
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        families = list(pool.map(family, range(plan["families"])))
    receipt = {"schema": "algory-item43-synthetic-power-v1", "planSha256": PLAN_PIN,
               "runnerLfSha256": source_pin(Path(__file__)), "python": platform.python_version(),
               "arch": version("arch"), "numpy": version("numpy"), "results": summarize(plan, families),
               "families": families, "scope": "synthetic only"}
    raw = (json.dumps(receipt, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    with args.receipt.open("xb") as out:
        out.write(raw)
    print("receipt", args.receipt, hashlib.sha256(raw).hexdigest())
    for r in receipt["results"]:
        print(r["control"], r["activeEffectMicrosA"], "A / B / any:",
              *(r[k]["count"] for k in ("memberA", "memberB", "anyMember")), "/", len(families))


if __name__ == "__main__":
    main()
