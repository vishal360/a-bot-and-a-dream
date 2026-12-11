"""Independently verify the pinned synthetic item 43 prior-adjustment receipt."""
import argparse
import hashlib
import json
import math
from collections import Counter
from pathlib import Path

from scipy.stats import beta

from btc_trial_statistics import SCHEMA, estimate, reject_number, unique_object
from verify_item43_campaign_null import verify_paths


HERE = Path(__file__).resolve().parent
PLAN_PIN = "9521897d64f81983d25d11ff1a54be3ecb8586b07e273a3edb66d9cf5c061a6d"
LEVELS = ("9750", "9875")
BLOCKS = (7, 14)
CAPITAL = 10_000_000_000
DAYS = 90
DAY_MS = 86_400_000
FLOOR = 25 / 10_000 / DAYS
FAILURES = {f"{reason}:{cost}" for cost in (5, 10)
            for reason in ("cycles", "drawdown", "flat", "fundedHold")} | {"exposure:5"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_int(value, expected, label):
    require(type(value) is int and value == expected, f"{label}: expected integer {expected}")


def pinned_json(path, digest):
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, f"{path}: SHA-256 mismatch")
    return json.loads(raw, object_pairs_hook=unique_object, parse_constant=reject_number)


def check_sources(manifest, plan):
    names = {"item43_prior_adjustment.py", "item43_adjustment_gates.py",
             "item43_campaign_null_plan.json", *plan["sourcePins"]}
    require(set(manifest) == names, "unexpected source manifest")
    for name, digest in manifest.items():
        require(hashlib.sha256((HERE / name).read_bytes()).hexdigest() == digest,
                f"{name}: local source hash mismatch")
    frozen_sources = {**plan["sourcePins"], "item43_campaign_null_plan.json": plan["pathPlanSha256"]}
    for name, digest in frozen_sources.items():
        require(manifest[name] == digest, f"{name}: frozen source hash mismatch")


def check_accounting(accounting, plan):
    configurations = []
    originals = {}
    actual = accounting["byAdmission"]
    require(isinstance(actual, list) and len(actual) == len(plan["admissions"]),
            "wrong number of admission records")
    for admission, record in zip(plan["admissions"], actual):
        evaluation = admission["evaluation"]
        canonical = json.dumps(evaluation, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(canonical).hexdigest()
        identity, kind = admission["id"], admission["kind"]
        require((record["id"], record["kind"], record["evaluationSha256"]) ==
                (identity, kind, digest), f"{identity}: admission identity mismatch")
        choices = evaluation["configurations"]
        if kind == "execution":
            originals[identity] = digest
            configurations.extend(choices)
            added = len(choices)
        else:
            require(kind == "rerun" and originals.get(admission["rerunOf"]) == digest,
                    f"{identity}: invalid retry")
            added = 0
        check_int(record["addedChoices"], added, f"{identity} addedChoices")
    family = len(plan["admissions"][-1]["evaluation"]["configurations"])
    campaign = len(configurations)
    for prefix, count in (("family", family), ("campaign", campaign)):
        check_int(accounting[prefix + "Count"], count, prefix + "Count")
        confidence = 10000 - plan["familyErrorBudgetBps"] // count
        check_int(accounting[prefix + "ConfidenceBps"], confidence, prefix + "ConfidenceBps")
    return configurations


def check_rule(rule, config, label):
    require(rule["name"] == config["rule"], f"{label}: wrong rule name/order")
    check_int(rule["allocationBps"], config["allocationBps"], f"{label} allocationBps")
    passed = rule["passed"]
    require(isinstance(passed, dict) and set(passed) == set(LEVELS) and
            all(type(bit) is bool for bit in passed.values()), f"{label}: invalid pass flags")
    require(not passed["9875"] or passed["9750"], f"{label}: adjusted-only pass")
    if rule["gate"] != "estimated":
        require(rule["gate"] in FAILURES and not any(passed.values()), f"{label}: invalid gate or pass")
        return
    for field in ("candidateMarks", "matchedMarks"):
        marks = rule[field]
        require(isinstance(marks, list) and len(marks) == DAYS + 1 and marks[0] == CAPITAL and
                all(type(v) is int and abs(v) < 2**53 for v in marks), f"{label}: invalid {field}")
    require(type(rule["closedRoundTrips"]) is int and rule["closedRoundTrips"] >= 25,
            f"{label}: too few closed round trips")
    for level in LEVELS:
        lowers = [rule["lowerBounds"][str(block)][level][lane] for block in BLOCKS
                  for lane in ("flat", "fundedHold")]
        require(all(type(v) in (float, int) and math.isfinite(v) for v in lowers),
                f"{label}: invalid lower bounds")
        require(passed[level] == all(v > FLOOR for v in lowers), f"{label}: bounds disagree with pass")


def worker_spot(rule, label, seed):
    points = [dict(timeMs=i * DAY_MS, candidateMicros=c, flatMicros=CAPITAL, fundedHoldMicros=m)
              for i, (c, m) in enumerate(zip(rule["candidateMarks"], rule["matchedMarks"]))]
    for level in LEVELS:
        passed = True
        for block in BLOCKS:
            bootstrap = dict(confidenceBps=int(level), meanBlockPeriods=block, replications=5000,
                             seed=seed, minimumPeriods=DAYS, minimumTrades=25)
            result = estimate(dict(schema=SCHEMA, capitalMicros=CAPITAL, periodMs=DAY_MS, points=points,
                                   closedRoundTrips=rule["closedRoundTrips"], bootstrap=bootstrap))
            require(result["status"] == "estimated", f"{label}: worker did not estimate")
            for lane in ("flat", "fundedHold"):
                lower = result["intervals"][lane]["lower"]
                recorded = rule["lowerBounds"][str(block)][level][lane]
                require(math.isclose(lower, recorded, rel_tol=1e-11, abs_tol=1e-14),
                        f"{label}: {level}/{block}/{lane} worker lower bound differs")
                passed = passed and lower > FLOOR
        require(rule["passed"][level] == passed, f"{label}: {level} worker pass differs")


def summarize_row(rules):
    prior = any(r["passed"]["9750"] for r in rules[:2])
    current = any(r["passed"]["9750"] for r in rules[2:])
    current_adj = any(r["passed"]["9875"] for r in rules[2:])
    campaign = prior or current
    adjusted = any(r["passed"]["9875"] for r in rules)
    return dict(total=1, currentFamilyOnly=current, currentAdjusted=current_adj,
                campaignFamilyOnly=campaign, campaignAdjusted=adjusted,
                earlierFixedCampaign=prior or current_adj, bothCampaign=campaign and adjusted,
                removedCampaign=campaign and not adjusted)


def check_cell(cell, counts):
    for key, n in counts.items():
        check_int(cell[key], n, f"{cell['stepBps']} bps {key}")
    k, n = counts["removedCampaign"], counts["total"]
    lo = beta.ppf(.025, k, n-k+1) if k else 0.
    hi = beta.isf(.025, k+1, n-k) if k < n else 1.
    interval = cell["removedCampaign95"]
    require(isinstance(interval, list) and len(interval) == 2 and
            all(type(v) in (float, int) and math.isclose(v, bound, rel_tol=0, abs_tol=1e-12)
                for v, bound in zip(interval, (lo, hi))), "removedCampaign95: incorrect exact interval")


def verify(path, digest):
    receipt = pinned_json(path, digest.lower())
    plan = pinned_json(HERE / "item43_prior_adjustment_plan.json", PLAN_PIN)
    prior = pinned_json(HERE / "item43_campaign_null_plan.json", plan["pathPlanSha256"])
    require(receipt["planSha256"] == PLAN_PIN and receipt["study"] == plan["study"], "study identity mismatch")
    check_sources(receipt["sourceSha256"], plan)
    configs = check_accounting(receipt["accounting"], plan)
    seeds = range(plan["firstSeed"], plan["firstSeed"] + plan["families"])
    steps = plan["stepBps"]
    require(steps == prior["stepBps"], "path plan steps differ")
    rows = {}
    totals = {step: Counter() for step in steps}
    for row in receipt["rows"]:
        seed, step = row["seed"], row["stepBps"]
        require(type(seed) is int and seed in seeds and type(step) is int and step in totals,
                f"unexpected path {seed}/{step}")
        require((seed, step) not in rows, f"duplicate path {seed}/{step}")
        rows[seed, step] = row
        rules = row["rules"]
        require(isinstance(rules, list) and len(rules) == len(configs), f"{seed}/{step}: wrong rule count")
        for index, (rule, config) in enumerate(zip(rules, configs)):
            check_rule(rule, config, f"{seed}/{step}/rule {index}")
        totals[step].update(summarize_row(rules))
    require(len(rows) == len(seeds) * len(steps), "missing paths")
    for cell in receipt["cells"]:
        step = cell["stepBps"]
        require(type(step) is int and step in totals, f"duplicate or unplanned cell {step}")
        check_cell(cell, totals.pop(step))
    require(not totals, "missing summaries")
    verify_paths(rows, prior, seeds)

    # Predeclared lexicographic (seed, stepBps, rule index) order, independent of receipt ordering.
    spots = {}
    for key in sorted(rows):
        for index, rule in enumerate(rows[key]["rules"]):
            if rule["gate"] == "estimated":
                spot = (*key, index)
                spots.setdefault("estimated", spot)
                if rule["passed"]["9750"] != rule["passed"]["9875"]:
                    spots.setdefault("discordant", spot)
    for seed, step, index in dict.fromkeys(spots.values()):
        worker_spot(rows[seed, step]["rules"][index], f"{seed}/{step}/rule {index}", prior["bootstrapSeed"])
    return f"Verified accounting, {len(rows)} path hashes and {len(steps)} cell summaries; worker cases: {spots}."


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("expected_sha256")
    args = parser.parse_args()
    try:
        print(verify(args.receipt, args.expected_sha256))
    except (ValueError, KeyError, TypeError, OSError, OverflowError) as exc:
        parser.exit(1, f"Verification failed: {exc}\n")
