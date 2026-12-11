"""Shared-path null for the earlier Lighter screen and funded development family."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import platform

import numpy as np

from item43_campaign_screen import evaluate as screen_pass
from item43_campaign_funded import evaluate as funded_pass
from item43_synthetic_power import rate

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data"
PLAN_PIN = "b328d3730f5052c21ef0fb937514deb17102ff34a695969cd52ed0faedff2a85"


def pinned(path, expected):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError(f"Unexpected bytes: {path.name}")
    return json.loads(raw)


def inputs():
    plan = pinned(HERE / "item43_campaign_null_plan.json", PLAN_PIN)
    history = pinned(DATA / "item43-development-attempt-scope/evidence.json", plan["chronologySha256"])
    earlier = pinned(DATA / "btc-funding-boundary-screen-20261205/retry/plan.json", plan["screenPlanSha256"])
    funded = pinned(DATA / "funding-evidence/btc-stage-a-funded-candidate-family-20261205/plan.json", plan["fundedPlanSha256"])
    original, retry, final = [g for g in history["groups"] if g["sharesDevelopmentCandles"]]
    def configs(group):
        return [(c["strategyId"], c["params"]) for c in group["candidates"]]
    if not (retry["retryOf"] == earlier["retryOf"] == original["trialId"]
            and configs(retry) == configs(original) and len(configs(retry)) == 6
            and [c["strategyId"] for c in final["candidates"]] == funded["family"]
            and funded["policy"]["seed"] == plan["bootstrapSeed"] and final["inBootstrapFamily"]):
        raise ValueError("Frozen simulation does not match registered chronology")
    return plan


def run_path(args):
    seed, steps, count, initial, bootstrap_seed = args
    signs = np.random.Generator(np.random.PCG64(seed)).integers(0, 2, size=count, dtype=np.int8).tolist()
    rows = []
    for step in steps:
        current = initial
        cents = [current]
        for up in signs:
            move = min(current - 1, (current * step + 5000) // 10000)
            current += move if up else -move
            cents.append(current)
        integer_prices = np.array(cents, dtype="<i8")
        prices = integer_prices.astype(np.float64) / 100
        screen = screen_pass(prices, prices[1:])
        trend, auction = funded_pass(prices, prices[1:], bootstrap_seed)
        rows.append(dict(seed=seed, stepBps=step, pathSha256=hashlib.sha256(integer_prices.tobytes()).hexdigest(),
                         screenPass=bool(screen), trendPass=bool(trend), auctionPass=bool(auction)))
    return rows


def summarize(rows, step, plan):
    cell = [r for r in rows if r["stepBps"] == step]
    n = plan["families"]
    if [r["seed"] for r in cell] != list(range(plan["firstSeed"], plan["firstSeed"] + n)):
        raise ValueError("Incomplete or reordered cell")
    counts = dict(neither=0, screenOnly=0, fundedOnly=0, both=0)
    for r in cell:
        funded = r["trendPass"] or r["auctionPass"]
        key = ("neither", "fundedOnly", "screenOnly", "both")[2 * r["screenPass"] + funded]
        counts[key] += 1
    return dict(stepBps=step, **counts, screen=rate(counts["screenOnly"] + counts["both"], n),
                funded=rate(counts["fundedOnly"] + counts["both"], n), campaign=rate(n - counts["neither"], n),
                increment=rate(counts["screenOnly"], n))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, default=4, choices=range(1, 9))
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    plan = inputs()
    tasks = [(plan["firstSeed"] + i, plan["stepBps"], plan["fiveMinuteBars"], plan["initialCentsPerBtc"],
              plan["bootstrapSeed"]) for i in range(plan["families"])]
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        rows = [r for group in pool.map(run_path, tasks, chunksize=4) for r in group]
    cells = [summarize(rows, step, plan) for step in plan["stepBps"]]
    sources = [Path(__file__).name, "item43_campaign_screen.py", "item43_campaign_funded.py",
               "verify_btc_funded_development.py", "item43_synthetic_power.py", "btc_trial_statistics.py"]
    receipt = dict(study=plan["study"], planSha256=PLAN_PIN, chronologySha256=plan["chronologySha256"],
                   sourceSha256={name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in sources},
                   runtime=dict(python=platform.python_version(), numpy=version("numpy"), arch=version("arch")),
                   cells=cells, rows=rows)
    raw = (json.dumps(receipt, indent=2, allow_nan=False) + "\n").encode()
    with args.output.open("xb") as f:
        f.write(raw)
    print("Receipt SHA-256:", hashlib.sha256(raw).hexdigest())
    print(json.dumps(cells, indent=2))


if __name__ == "__main__":
    main()
