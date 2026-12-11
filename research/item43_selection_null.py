"""Evaluate a predeclared synthetic screen on reused and independent BTC null paths."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import platform

import numpy as np
from scipy.stats import binomtest

from item43_campaign_funded import CAPITAL, _hourly_bars, _rule_passes
from verify_btc_funded_development import AUCTION, TREND, ledger, positions

HERE = Path(__file__).resolve().parent
PLAN_PIN = "b70d89f201455d662e334d6a992c5d0313805b64f8b7e1586bde4f213f6de5eb"
RULES = (TREND, AUCTION)
SOURCE_PINS = {
    "item43_campaign_funded.py": "1ff2933c6daae7a69db180b16e2f8c3e7dd839a49722bec93bb814be7e233af1",
    "verify_btc_funded_development.py": "f5f8174ccb1375a3a361e027adbabdd6a9a45e0561c8b1c301d2ae8c957d23a5",
}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def pinned(path, expected):
    raw = path.read_bytes()
    if digest(raw) != expected:
        raise ValueError(f"Source pin mismatch: {path.name}")
    return raw


def signs(seed, count):
    rng = np.random.Generator(np.random.PCG64(seed))
    return rng.integers(0, 2, count, dtype=np.int8).tolist()


def market(directions, step, initial):
    cents = [initial]
    for up in directions:
        last = cents[-1]
        delta = min(last - 1, (last * step + 5000) // 10000)
        cents.append(last + delta if up else last - delta)
    integer_prices = np.asarray(cents, dtype="<i8")
    prices = integer_prices.astype(np.float64) / 100
    return _hourly_bars(prices, prices[1:]), digest(integer_prices.tobytes())


def screen_score(rule, bars):
    targets, _ = positions(rule, bars)
    marks, *_ = ledger(bars, targets, 9000, CAPITAL, 5)
    return marks[-1] - CAPITAL


def compare(task):
    seed, independent_seed, steps, count, initial = task
    screen_directions = signs(seed, count)
    independent_directions = signs(independent_seed, count)
    rows = []
    for step in steps:
        bars, path_hash = market(screen_directions, step, initial)
        scores = [screen_score(rule, bars) for rule in RULES]
        selected = int(scores[1] > scores[0])
        rule = RULES[selected]
        reuse = _rule_passes(rule, bars)
        other, independent_hash = market(independent_directions, step, initial)
        rows.append(dict(seed=seed, stepBps=step, pathSha256=path_hash, screenScores=scores, selected=selected,
                         selectionScore=scores[selected], reusePass=reuse, independentSeed=independent_seed,
                         independentPathSha256=independent_hash, independentPass=_rule_passes(rule, other)))
    return rows


def summarize(rows, step):
    sample = [r for r in rows if r["stepBps"] == step]
    n = len(sample)
    reuse = sum(r["reusePass"] for r in sample)
    independent = sum(r["independentPass"] for r in sample)
    both = sum(r["reusePass"] and r["independentPass"] for r in sample)
    a, b = reuse - both, independent - both
    left, right = [binomtest(k, n).proportion_ci(confidence_level=.975, method="exact") for k in (a, b)]
    return dict(stepBps=step, total=n, reuseOnly=a, independentOnly=b, both=both,
                neither=n-a-b-both, reuseRate=reuse/n, independentRate=independent/n,
                pairedDifference=(a-b)/n, pairedDifference95=[left.low-right.high, left.high-right.low])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=6)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    plan = json.loads(pinned(HERE / "item43_selection_null_plan.json", PLAN_PIN))
    prior = json.loads(pinned(HERE / "item43_campaign_null_plan.json", plan["priorPlanSha256"]))
    for name, pin in SOURCE_PINS.items():
        pinned(HERE / name, pin)
    if list(RULES) != plan["rules"] or plan["independentSeedOffset"] < plan["families"]:
        raise ValueError("Invalid selection plan")
    seeds = range(plan["firstSeed"], plan["firstSeed"] + plan["families"])
    tasks = [(s, s + plan["independentSeedOffset"], plan["stepBps"], prior["fiveMinuteBars"],
              prior["initialCentsPerBtc"]) for s in seeds]
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        rows = [row for group in pool.map(compare, tasks, chunksize=4) for row in group]
    cells = [summarize(rows, step) for step in plan["stepBps"]]
    receipt = dict(study=plan["study"], planSha256=PLAN_PIN, sourceSha256={
        **SOURCE_PINS, Path(__file__).name: digest(Path(__file__).read_bytes())},
        runtime=dict(python=platform.python_version(), numpy=version("numpy"), scipy=version("scipy"),
                     arch=version("arch")), cells=cells, rows=rows)
    raw = (json.dumps(receipt, indent=2, allow_nan=False) + "\n").encode()
    with args.output.open("xb") as f:
        f.write(raw)
    print("Receipt SHA-256:", digest(raw))
    print(json.dumps(cells, indent=2))


if __name__ == "__main__":
    main()
