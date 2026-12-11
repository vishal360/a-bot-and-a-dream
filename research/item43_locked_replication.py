"""Lock winners from two retained synthetic studies, then score independent synthetic windows."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import hashlib
from importlib.metadata import version
import json
import math
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile

from verify_btc_funded_development import TREND, ledger, positions
from verify_item43_after_cost_power import price_path, trend_funding
from verify_item43_prior_adjustment import pinned_json, require

ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT / "research/item43_locked_replication_plan.json"
PLAN_SHA = "34afcf071172b9e3a98d9e9f1d7cf2a61bee0f348d8ab74d13ec5fba208a63cb"
ENTRY = ROOT / "scripts/replay-btc-synthetic-replication.ts"
LEVELS = ("9750", "9875")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def protocol():
    plan = pinned_json(PLAN, PLAN_SHA)
    for name, expected in plan["sourcePins"].items():
        require(digest(ROOT / name) == expected, f"Changed protocol dependency: {name}")
    return plan


def publish(path, value):
    """Publish complete bytes exactly once; do not replace a previous study artifact."""
    raw = (json.dumps(value, allow_nan=False, separators=(",", ":")) + "\n").encode()
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temp = Path(file.name)
    try:
        with temp.open("wb") as file:
            file.write(raw)
            file.flush()
            os.fsync(file.fileno())
        os.link(temp, path)
    finally:
        temp.unlink()
    return hashlib.sha256(raw).hexdigest()


def winner(rules, level):
    # Python max retains the first member on ties, as does the stable Stage A ranking.
    passing = [r for r in rules if r["passed"][level]]
    return max(passing, key=lambda r: r["candidateMarks"][-1] - r["matchedMarks"][-1], default=None)


def benchmark_locks(plan, cell, row):
    rules = row["rules"]
    family = plan["currentFamily"]
    require([(r["allocationBps"], r["name"]) for r in rules] ==
            [(a, rule) for a in (8000, 9000) for rule in family], "Unexpected candidate identity/order")
    current = [r for r in rules if r["allocationBps"] == 9000]
    choices = {level: winner(current, level) for level in LEVELS}
    arms = dict.fromkeys(LEVELS)
    if not any(choices.values()):
        return arms

    # Only recover the quantity missing from the retained report: the winner's 5-bps
    # benchmark allocation. The pass flags are already sealed; no bootstrap is rerun.
    prices = price_path(plan, row["seed"])
    require(hashlib.sha256(prices.tobytes()).hexdigest() == row["pathSha256"], "Development price hash differs")
    _, credits = trend_funding(prices, plan["cells"][cell]["creditBps"])
    if cell == "edge":
        require(hashlib.sha256(credits.tobytes()).hexdigest() == row["fundingSha256"], "Development funding hash differs")
    bars = []
    for hour, credit in enumerate(credits.tolist()):
        ticks = prices[hour * 12:hour * 12 + 13].tolist()
        bars.append(tuple(p * 10000 for p in (ticks[0], max(ticks), min(ticks), ticks[-1])) + (credit, credit))
    capital = plan["policy"]["capitalMicros"]
    for rule in current:
        if not any(rule is selected for selected in choices.values()):
            continue
        targets, first = positions(rule["name"], bars)
        marks, cycles, _, exposure, _ = ledger(bars, targets, 9000, capital, 5)
        matched, *_ = ledger(bars, [h >= first for h in range(len(bars))], exposure, capital, 5)
        require(1 <= exposure <= 9500 and cycles == rule["closedRoundTrips"] and
                (marks, matched) == (rule["candidateMarks"], rule["matchedMarks"]),
                "Selected development ledger does not reproduce retained marks")
        for level in LEVELS:
            if choices[level] is rule:
                arms[level] = {"rule": rule["name"], "exposureBps": exposure}
    return arms


def build_locks(plan):
    rows = []
    for cell, spec in plan["cells"].items():
        source = pinned_json(ROOT / spec["receipt"], spec["sha256"])
        sample = [r for r in source["rows"] if r.get("stepBps", plan["stepBps"]) == plan["stepBps"]]
        seeds = range(spec["firstSeed"], spec["firstSeed"] + spec["paths"])
        require([r["seed"] for r in sample] == list(seeds), "Unexpected first-stage path census")
        for row in sample:
            rows.append(dict(cell=cell, seed=row["seed"], developmentPriceSha256=row["pathSha256"],
                             arms=benchmark_locks(plan, cell, row)))
    return dict(study=plan["study"], planSha256=PLAN_SHA, rows=rows)


def score(row, bun, env):
    request = {key: row[key] for key in ("cell", "seed", "arms")}
    call = subprocess.run([bun, str(ENTRY)], input=json.dumps(request).encode(), env=env, cwd=ROOT,
                          capture_output=True, timeout=180)
    if call.returncode:
        raise RuntimeError(f"Follow-up {row['cell']}/{row['seed']} failed: {call.stderr.decode(errors='replace')}")
    result = json.loads(call.stdout)
    require((result["cell"], result["seed"]) == (row["cell"], row["seed"]), "Follow-up identity mismatch")
    for level, lock in row["arms"].items():
        trial = result["arms"][level]
        if lock is None:
            require(trial is None, "Parked arm was scored")
        else:
            require(trial is not None and all(trial[k] == v for k, v in lock.items()), "Follow-up changed the lock")
    return result


def endpoint(rows, opened, target=None):
    eligible_counts = dict.fromkeys(LEVELS, 0)
    both = loose_only = tight_only = neither = 0
    lower_sum = upper_sum = squared_widths = 0
    for row in rows:
        followup = opened.get((row["cell"], row["seed"]))
        require((followup is not None) == any(row["arms"].values()), "Missing or extra follow-up")
        eligible, passed = {}, {}
        for level, lock in row["arms"].items():
            eligible[level] = lock is not None and (target is None or target == lock["rule"])
            eligible_counts[level] += eligible[level]
            passed[level] = eligible[level] and followup["arms"][level]["passed"]

        # Bound the range of each paired difference given its already locked selections.
        # Different winners can reverse which arm succeeds. Common winners cannot.
        lo = -int(eligible["9875"])
        hi = int(eligible["9750"])
        if row["arms"]["9750"] == row["arms"]["9875"]:
            lo = 0
        difference = int(passed["9750"]) - int(passed["9875"])
        require(lo <= difference <= hi, "Non-nested result with identical locks")
        lower_sum += lo
        upper_sum += hi
        squared_widths += (hi - lo) ** 2
        both += passed["9750"] and passed["9875"]
        loose_only += difference == 1
        tight_only += difference == -1
        neither += not passed["9750"] and not passed["9875"]

    n = len(rows)
    delta = (loose_only - tight_only) / n
    radius = math.sqrt(math.log(40) * squared_widths / 2) / n
    arms = {}
    for level, repeated in zip(LEVELS, (both + loose_only, both + tight_only)):
        eligible = eligible_counts[level]
        arms[level] = dict(eligibleLocks=eligible, repeated=repeated, rateAllPaths=repeated / n,
                           rateAmongEligible=repeated / eligible if eligible else None)
    return dict(total=n, arms=arms, both=both, looserOnly=loose_only, tighterOnly=tight_only, neither=neither,
                pairedLoss=delta, pairedLoss95=[max(lower_sum / n, delta-radius), min(upper_sum / n, delta+radius)])


def summarize(locks, followups):
    opened = {(r["cell"], r["seed"]): r for r in followups}
    expected = {(r["cell"], r["seed"]) for r in locks["rows"] if any(r["arms"].values())}
    require(len(followups) == len(opened) and set(opened) == expected, "Incorrect follow-up census")
    null = [r for r in locks["rows"] if r["cell"] == "null"]
    edge = [r for r in locks["rows"] if r["cell"] == "edge"]
    return dict(nullAny=endpoint(null, opened), edgeTrend=endpoint(edge, opened, TREND),
                edgeAny=endpoint(edge, opened))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("lock").add_argument("output", type=Path)
    run = modes.add_parser("run")
    run.add_argument("locks", type=Path)
    run.add_argument("locks_sha256")
    run.add_argument("output", type=Path)
    run.add_argument("--jobs", type=int, choices=range(1, 9), default=4)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    plan = protocol()
    if args.mode == "lock":
        locks = build_locks(plan)
        print("Locks SHA-256:", publish(args.output, locks))
        for cell in plan["cells"]:
            sample = [r for r in locks["rows"] if r["cell"] == cell]
            print(cell, len(sample), "development paths; locks:",
                  {k: sum(r["arms"][k] is not None for r in sample) for k in LEVELS})
        return

    locks = pinned_json(args.locks, args.locks_sha256)
    require(locks == build_locks(plan), "Lock manifest differs from its pinned development receipts")
    eligible = [r for r in locks["rows"] if any(r["arms"].values())]
    bun = shutil.which("bun")
    if not bun:
        raise ValueError("Pinned Bun must be on PATH")
    env = dict(os.environ, ALGORY_RESEARCH_PYTHON=sys.executable, PYTHONDONTWRITEBYTECODE="1",
               OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    implementations = [Path(__file__), ENTRY]
    pins = {p.relative_to(ROOT).as_posix(): digest(p) for p in implementations}
    print("Scoring", len(eligible), "synthetic follow-up windows from verified locks", flush=True)
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        followups = list(pool.map(partial(score, bun=bun, env=env), eligible))
    require(protocol() == plan and all(digest(ROOT / name) == pin for name, pin in pins.items()),
            "An input implementation changed during scoring")
    summary = summarize(locks, followups)
    runtime = {"python": platform.python_version(), "bun": subprocess.check_output([bun, "--version"], text=True).strip(),
               **{name: version(name) for name in ("arch", "numpy", "scipy")}}
    receipt = dict(study=plan["study"], planSha256=PLAN_SHA, locksSha256=args.locks_sha256,
                   implementationSha256=pins, runtime=runtime, followups=followups, summary=summary)
    print("Receipt SHA-256:", publish(args.output, receipt))
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
