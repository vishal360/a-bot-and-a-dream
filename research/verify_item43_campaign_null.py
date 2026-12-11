"""Verify an item 43 campaign receipt against a separately supplied SHA-256."""
import argparse
import hashlib
import json
import math
from pathlib import Path
from statistics import NormalDist

import numpy as np


HERE = Path(__file__).resolve().parent
PLAN_PIN = "b328d3730f5052c21ef0fb937514deb17102ff34a695969cd52ed0faedff2a85"
CHRONOLOGY = HERE.parent / "data/item43-development-attempt-scope/evidence.json"
SOURCES = (
    "item43_campaign_null.py", "item43_campaign_screen.py", "item43_campaign_funded.py",
    "verify_btc_funded_development.py", "item43_synthetic_power.py", "btc_trial_statistics.py",
)
FLAGS = ("screenPass", "trendPass", "auctionPass")
ROW_FIELDS = {"seed", "stepBps", "pathSha256", *FLAGS}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pinned_json(path, expected):
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected, f"{path}: SHA-256 mismatch")
    return json.loads(raw)


def verify_identity(receipt, plan):
    for key, expected in (("planSha256", PLAN_PIN), ("study", plan["study"]),
                          ("chronologySha256", plan["chronologySha256"])):
        require(receipt[key] == expected, f"{key}: identity mismatch")
    sources = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in SOURCES}
    require(receipt["sourceSha256"] == sources, "source manifest mismatch")
    for name in ("python", "numpy", "arch"):
        version = receipt["runtime"][name]
        require(isinstance(version, str) and version.strip(), f"missing runtime version: {name}")

    history = pinned_json(CHRONOLOGY, plan["chronologySha256"])
    groups = history["groups"]
    require([g["seq"] for g in groups] == [1, 2, 3, 4] and
            [g["seq"] for g in groups if g["sharesDevelopmentCandles"]] == [2, 3, 4],
            "unexpected shared-sample chronology")
    _, first, retry, funded = groups
    require(first["status"] == "failed" and retry["status"] == "completed" and
            retry["retryOf"] == first["trialId"] and retry["sample"] == first["sample"],
            "sequence 3 is not the sequence 2 retry")
    screen_grid = [(rule, {"costBps": bps})
                   for rule in ("btc-post-boundary-reclaim-v1", "btc-half-hour-reclaim-control-v1")
                   for bps in (2, 5, 10)]
    for group in (first, retry):
        require([(c["strategyId"], c["params"]) for c in group["candidates"]] == screen_grid,
                "screen/control configuration mismatch")
    require(history["planSha256"] == plan["fundedPlanSha256"] and
            [c["strategyId"] for c in funded["candidates"]] ==
            ["btc-hourly-trend-breadth-v1", "btc-hourly-failed-auction-v1"], "funded family mismatch")


def verify_paths(rows, plan, seeds):
    # Advance a batch of independent paths at each bar; hash each column in time order.
    bars = plan["fiveMinuteBars"]
    for start in range(0, len(seeds), 256):
        batch = seeds[start:start + 256]
        signs = np.empty((bars, len(batch)), dtype=np.int8)
        for col, seed in enumerate(batch):
            rng = np.random.Generator(np.random.PCG64(seed))
            signs[:, col] = 2 * rng.integers(0, 2, bars, dtype=np.int8) - 1
        prices = np.empty((bars + 1, len(batch)), dtype="<i8")
        prices[0] = plan["initialCentsPerBtc"]
        for step in plan["stepBps"]:
            for bar, direction in enumerate(signs):
                cents = prices[bar]
                delta = np.minimum(cents - 1, (cents * step + 5000) // 10000)
                prices[bar + 1] = cents + direction * delta
            for col, seed in enumerate(batch):
                digest = hashlib.sha256(prices[:, col].tobytes()).hexdigest()
                require(rows[seed, step]["pathSha256"] == digest, f"path mismatch: {seed=} {step=}")


def check_endpoint(endpoint, count, n, label):
    for key, value in (("count", count), ("total", n)):
        require(type(endpoint[key]) is int and endpoint[key] == value, f"{label}: wrong {key}")
    p = count / n
    z = NormalDist().inv_cdf(0.975)
    center = (count + z**2 / 2) / (n + z**2)
    width = z * math.sqrt(count * (1 - p) + z**2 / 4) / (n + z**2)
    interval = endpoint["wilson95"]
    require(isinstance(interval, list) and len(interval) == 2, f"{label}: invalid interval")
    for actual, expected in zip([endpoint["rate"], *interval], [p, center - width, center + width]):
        require(type(actual) in (int, float) and 0 <= actual <= 1 and
                math.isclose(actual, expected, abs_tol=1e-14, rel_tol=0), f"{label}: wrong rate or Wilson bound")


def verify(path, digest):
    receipt = pinned_json(path, digest)
    plan = pinned_json(HERE / "item43_campaign_null_plan.json", PLAN_PIN)
    verify_identity(receipt, plan)
    n = plan["families"]
    seeds = range(plan["firstSeed"], plan["firstSeed"] + n)
    steps = plan["stepBps"]
    rows = {}
    for row in receipt["rows"]:
        require(set(row) == ROW_FIELDS and all(type(row[f]) is bool for f in FLAGS),
                "expected a single screen decision and two funded decisions per row")
        seed, step = row["seed"], row["stepBps"]
        require(type(seed) is int and seed in seeds and type(step) is int and step in steps,
                f"unexpected row: {seed=} {step=}")
        require((seed, step) not in rows, f"duplicate row: {seed=} {step=}")
        rows[seed, step] = row
    require(len(rows) == n * len(steps), "missing paths")
    cells = receipt["cells"]
    require(all(type(c["stepBps"]) is int for c in cells) and
            sorted(c["stepBps"] for c in cells) == sorted(steps), "wrong volatility cells")
    for cell in cells:
        step = cell["stepBps"]
        screen = {s for s in seeds if rows[s, step]["screenPass"]}
        funded = {s for s in seeds if rows[s, step]["trendPass"] or rows[s, step]["auctionPass"]}
        campaign = screen | funded
        increment = screen - funded
        for key, value in (("neither", n - len(campaign)), ("screenOnly", len(increment)),
                           ("fundedOnly", len(funded - screen)), ("both", len(screen & funded))):
            require(type(cell[key]) is int and cell[key] == value, f"{step} bps: wrong {key}")
        for key, passes in (("screen", screen), ("funded", funded), ("campaign", campaign), ("increment", increment)):
            check_endpoint(cell[key], len(passes), n, f"{step} bps {key}")
    verify_paths(rows, plan, seeds)
    return f"Verified {len(rows)} path hashes, {len(cells)} paired tables and their rates/Wilson intervals; sequences 2/3 count once."


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("expected_sha256")
    args = parser.parse_args()
    try:
        print(verify(args.receipt, args.expected_sha256.lower()))
    except (KeyError, OSError, TypeError, ValueError) as exc:
        parser.exit(1, f"Verification failed: {exc}\n")
