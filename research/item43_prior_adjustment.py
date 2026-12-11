"""Paired synthetic comparison of separate-family and predeclared campaign confidence."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import platform

from scipy.stats import binomtest

from item43_adjustment_gates import evaluate_path

HERE = Path(__file__).resolve().parent
PLAN = "9521897d64f81983d25d11ff1a54be3ecb8586b07e273a3edb66d9cf5c061a6d"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(evaluation):
    return sha(json.dumps(evaluation, sort_keys=True, separators=(",", ":")).encode())


def accounting(plan):
    seen = {}
    entries = []
    for entry in plan["admissions"]:
        key = entry["id"]
        evaluation = entry["evaluation"]
        pin = identity(evaluation)
        if key in seen:
            raise ValueError("Duplicate admission ID")
        if entry["kind"] == "execution" and "rerunOf" not in entry:
            configs = evaluation["configurations"]
            if not configs or len({identity(c) for c in configs}) != len(configs):
                raise ValueError("Invalid configuration list")
            added = len(configs)
        elif entry["kind"] == "rerun" and seen.get(entry.get("rerunOf")) == pin:
            added = 0
        else:
            raise ValueError("Unknown or nonidentical retry")
        seen[key] = pin
        entries.append(dict(id=key, kind=entry["kind"], addedChoices=added, evaluationSha256=pin))
    current = next(e["addedChoices"] for e in entries if e["id"] == "current")
    total = sum(e["addedChoices"] for e in entries)
    budget = plan["familyErrorBudgetBps"]
    return dict(familyCount=current, campaignCount=total, familyConfidenceBps=10000-budget//current,
                campaignConfidenceBps=10000-budget//total, byAdmission=entries)


def run(task):
    seed, step, levels = task
    return dict(seed=seed, stepBps=step, **evaluate_path(seed, step, levels))


def summarize(rows, step, account):
    low = str(account["familyConfidenceBps"])
    high = str(account["campaignConfidenceBps"])
    counts = dict(currentFamilyOnly=0, currentAdjusted=0, campaignFamilyOnly=0, campaignAdjusted=0,
                  earlierFixedCampaign=0, bothCampaign=0, removedCampaign=0)
    sample = [r for r in rows if r["stepBps"] == step]
    for row in sample:
        rules = row["rules"]
        if any(r["passed"][high] and not r["passed"][low] for r in rules):
            raise ValueError("Adjusted intervals are not nested")
        prior = rules[:-account["familyCount"]]
        current = rules[-account["familyCount"]:]
        old = any(r["passed"][low] for r in rules)
        new = any(r["passed"][high] for r in rules)
        selected = any(r["passed"][high] for r in current)
        counts["currentFamilyOnly"] += any(r["passed"][low] for r in current)
        counts["currentAdjusted"] += selected
        counts["campaignFamilyOnly"] += old
        counts["campaignAdjusted"] += new
        counts["earlierFixedCampaign"] += any(r["passed"][low] for r in prior) or selected
        counts["bothCampaign"] += old and new
        counts["removedCampaign"] += old and not new
    ci = binomtest(counts["removedCampaign"], len(sample)).proportion_ci(method="exact")
    return dict(stepBps=step, total=len(sample), **counts, removedCampaign95=[ci.low, ci.high])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=6)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    raw = (HERE / "item43_prior_adjustment_plan.json").read_bytes()
    if sha(raw) != PLAN:
        raise ValueError("Changed adjustment plan")
    plan = json.loads(raw)
    pins = {**plan["sourcePins"], "item43_campaign_null_plan.json": plan["pathPlanSha256"]}
    for name, expected in pins.items():
        if sha((HERE / name).read_bytes()) != expected:
            raise ValueError(f"Changed source: {name}")
    for name in ("item43_adjustment_gates.py", Path(__file__).name):
        pins[name] = sha((HERE / name).read_bytes())
    account = accounting(plan)
    levels = account["familyConfidenceBps"], account["campaignConfidenceBps"]
    tasks = [(plan["firstSeed"] + i, step, levels) for i in range(plan["families"]) for step in plan["stepBps"]]
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        rows = list(pool.map(run, tasks, chunksize=8))
    cells = [summarize(rows, step, account) for step in plan["stepBps"]]
    result = dict(study=plan["study"], planSha256=PLAN, sourceSha256=pins, accounting=account, cells=cells, rows=rows,
                  runtime=dict(python=platform.python_version(), **{p: version(p) for p in ("numpy", "scipy", "arch")}))
    raw = (json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n").encode()
    with args.output.open("xb") as f:
        f.write(raw)
    print("Receipt SHA-256:", sha(raw))
    print(json.dumps(cells, indent=2))


if __name__ == "__main__":
    main()
