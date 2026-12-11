"""Check the item 43 selection-null receipt from its synthetic rows and frozen plans."""
import argparse
import hashlib
import json
import math
from collections import Counter
from pathlib import Path

from scipy.stats import beta

from verify_item43_campaign_null import verify_paths


HERE = Path(__file__).resolve().parent
PLAN_SHA256 = "b70d89f201455d662e334d6a992c5d0313805b64f8b7e1586bde4f213f6de5eb"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pinned_plan(name, digest):
    raw = (HERE / name).read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, f"{name}: plan digest mismatch")
    return json.loads(raw)


def check_integer(actual, expected, label):
    require(type(actual) is int and actual == expected, f"{label}: expected integer {expected}")


def check_number(actual, expected, label):
    require(type(actual) in (float, int) and math.isclose(actual, expected, rel_tol=0, abs_tol=1e-12),
            f"{label}: expected {expected:.12g}")


def exact_interval(k, n):
    """Two-sided 97.5% Clopper-Pearson via beta quantiles."""
    lower = 0.0 if k == 0 else beta.ppf(0.0125, k, n - k + 1)
    upper = 1.0 if k == n else beta.isf(0.0125, k + 1, n - k)
    return lower, upper


def verify_rows(rows, plan):
    seeds = range(plan["firstSeed"], plan["firstSeed"] + plan["families"])
    tables = {step: Counter() for step in plan["stepBps"]}
    reuse_paths = {}
    independent_paths = {}
    require(isinstance(rows, list), "rows must be an array")
    for row in rows:
        seed, step = row["seed"], row["stepBps"]
        require(type(seed) is int and seed in seeds and type(step) is int and step in tables,
                f"unplanned row: seed={seed}, stepBps={step}")
        label = f"seed={seed}, stepBps={step}"
        require((seed, step) not in reuse_paths, f"{label}: duplicate row")
        independent_seed = seed + plan["independentSeedOffset"]
        check_integer(row["independentSeed"], independent_seed, f"{label} independentSeed")
        reuse_paths[seed, step] = row
        independent_paths[independent_seed, step] = {"pathSha256": row["independentPathSha256"]}
        scores = row["screenScores"]
        require(isinstance(scores, list) and len(scores) == 2 and all(type(s) is int for s in scores),
                f"{label}: expected two integer screenScores")
        selected = int(scores[1] > scores[0])
        check_integer(row["selected"], selected, f"{label} selected")
        check_integer(row["selectionScore"], scores[selected], f"{label} selectionScore")
        reuse, independent = row["reusePass"], row["independentPass"]
        require(type(reuse) is bool and type(independent) is bool, f"{label}: expected boolean pass flags")
        tables[step][reuse, independent] += 1
    require(len(reuse_paths) == len(seeds) * len(tables), "missing planned seed/step pairs")
    return tables, reuse_paths, independent_paths


def verify_cell(cell, table):
    n = sum(table.values())
    reuse_only, independent_only = table[True, False], table[False, True]
    both, neither = table[True, True], table[False, False]
    label = f"{cell['stepBps']} bps"
    check_integer(cell["total"], n, f"{label} total")
    for name, count in (("reuseOnly", reuse_only), ("independentOnly", independent_only),
                        ("both", both), ("neither", neither)):
        check_integer(cell[name], count, f"{label} {name}")
    for name, value in (("reuseRate", (reuse_only + both) / n),
                        ("independentRate", (independent_only + both) / n),
                        ("pairedDifference", (reuse_only - independent_only) / n)):
        check_number(cell[name], value, f"{label} {name}")
    reuse_lo, reuse_hi = exact_interval(reuse_only, n)
    independent_lo, independent_hi = exact_interval(independent_only, n)
    lower, upper = reuse_lo - independent_hi, reuse_hi - independent_lo
    interval = cell["pairedDifference95"]
    require(isinstance(interval, list) and len(interval) == 2, f"{label}: expected two interval bounds")
    check_number(interval[0], lower, f"{label} lower bound")
    check_number(interval[1], upper, f"{label} upper bound")


def verify(path, expected_sha256=None):
    plan = pinned_plan("item43_selection_null_plan.json", PLAN_SHA256)
    prior = pinned_plan("item43_campaign_null_plan.json", plan["priorPlanSha256"])
    raw = path.read_bytes()
    if expected_sha256 is not None:
        require(hashlib.sha256(raw).hexdigest() == expected_sha256.lower(), "receipt digest mismatch")
    receipt = json.loads(raw)
    for key, expected in (("study", plan["study"]), ("planSha256", PLAN_SHA256)):
        require(receipt[key] == expected, f"{key}: identity mismatch")
    sources = ("item43_selection_null.py", "item43_campaign_funded.py", "verify_btc_funded_development.py")
    require(receipt["sourceSha256"] == {
        name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in sources
    }, "source manifest mismatch")
    tables, reuse_paths, independent_paths = verify_rows(receipt["rows"], plan)
    cells = receipt["cells"]
    require(isinstance(cells, list) and len(cells) == len(tables), "wrong number of cells")
    for cell in cells:
        step = cell["stepBps"]
        require(type(step) is int and step in tables, f"duplicate or unplanned cell: {step}")
        verify_cell(cell, tables.pop(step))
    require(plan["stepBps"] == prior["stepBps"], "step sizes differ between plans")
    first = plan["firstSeed"]
    n = plan["families"]
    verify_paths(reuse_paths, prior, range(first, first + n))
    first += plan["independentSeedOffset"]
    verify_paths(independent_paths, prior, range(first, first + n))
    return (f"Verified {len(reuse_paths)} selections, {len(reuse_paths) + len(independent_paths)} path digests "
            f"and {len(cells)} paired summaries including their confidence intervals.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--sha256", help="Verify the receipt bytes against a separately retained SHA-256")
    args = parser.parse_args()
    try:
        print(verify(args.receipt, args.sha256))
    except (KeyError, OSError, TypeError, ValueError, OverflowError) as exc:
        parser.exit(1, f"Verification failed: {exc}\n")
