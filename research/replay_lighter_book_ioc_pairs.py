"""Test whether the fixed Lighter book signals support both modeled IOC legs."""
import argparse
from fractions import Fraction
import json
from pathlib import Path

from btc_execution_cost_envelope import DELAYS, LIMITS
from collect_lighter_free_depth import bind_file
from lighter_book_ioc_quote_projection import HOUR_MS, execution_hour, project, reference_hour
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS
from verify_lighter_depth_range import STEP
from verify_tardis_btc_ioc_pilot import BASE_ATOMS, MICROS, fill_oracle

HOLD_MS = 30 * 60_000
REQUESTED_ATOMS = 1500
POLICIES = ("price", "book-filter")


def reserve(opportunities, policy):
    slots, skipped = [], []
    reserved_until = 0
    for row in opportunities:
        t = row["timeMs"]
        require(row["bookOpportunity"] is not True or row["priceOpportunity"] is True, "Book filter cannot introduce a price signal")
        if row["bookOpportunity"] is None or not row["priceOpportunity"] or (policy == "book-filter" and not row["bookOpportunity"]):
            continue
        if t <= reserved_until:
            skipped.append(t)
            continue
        reserved_until = t + HOLD_MS
        slots.append({"entryMs": t, "exitMs": reserved_until})
    return {"slots": slots, "overlapSkippedMs": skipped, "signalsOnCommonInputs": len(slots) + len(skipped)}


def freeze(opportunities, opportunity_pin, fee_pin):
    require(opportunities["schema"] == "algory-lighter-depth-opportunities-v1" and opportunities["market"] == 1 and
            opportunities["authority"]["developmentOnly"] is True and opportunities["authority"]["strategyScored"] is False,
            "Expected the count-only Lighter BTC opportunity inventory")
    decisions = [row for h in opportunities["hours"] for row in h["decisions"]]
    step, day = STEP // MILLISECOND_NS, 24 * HOUR_MS
    require(bool(decisions), "Empty frozen decision calendar")
    start, end = decisions[0]["timeMs"] - step, decisions[-1]["timeMs"]
    require(start >= 0 and start % day == end % day == 0 and day <= end - start <= 31 * day and
            [row["timeMs"] for row in decisions] == list(range(start + step, end + 1, step)) and
            all((row["priceOpportunity"] is None or type(row["priceOpportunity"]) is bool) and
                (row["bookOpportunity"] is None or type(row["bookOpportunity"]) is bool)
                for row in decisions), "Unexpected frozen decision range")
    schedules = {policy: reserve(decisions, policy) for policy in POLICIES}
    times = sorted({t for p in schedules.values() for slot in p["slots"] for t in (slot["entryMs"], slot["exitMs"])})
    return {"schema": "algory-lighter-book-ioc-plan-v1", "market": 1, "fromMs": start, "toMs": end,
            "opportunitySha256": opportunity_pin, "archiveSha256": opportunities["inventorySha256"],
            "clockAuditSha256": opportunities["clockAuditSha256"], "candleSha256": opportunities["candleSha256"],
            "feeProfileSha256": fee_pin, "holdMs": HOLD_MS, "requestedAtoms": REQUESTED_ATOMS, "delayMs": list(DELAYS),
            "limitsBps": list(LIMITS), "deadlineMs": 2500, "quoteAgeMs": 1500, "feeBps": 0,
            "fullSizeRequiresContinuousHoldingPath": True, "policies": schedules, "probeTimesMs": times}


def same_root(left, right):
    return left is not None and right is not None and left["hourStartMs"] == right["hourStartMs"] and left["root"] == right["root"]


def witnessed_boundary(old, new, next_hour_ms):
    if not old or not new:
        return False
    gap = int(new["receiptNs"]) - int(old["receiptNs"])
    return (old["hourStartMs"] + HOUR_MS == new["hourStartMs"] == next_hour_ms and
            int(new["receiptNs"]) == next_hour_ms * MILLISECOND_NS and 0 < gap <= MAX_AGE_NS and
            old["nativeNonce"] == new["nativeNonce"] and old["publicationMs"] == new["publicationMs"] and
            bool(old.get("fullBookSha256")) and old["fullBookSha256"] == new.get("fullBookSha256"))


def continuous(left, right, hours):
    if not left or not right or int(left["receiptNs"]) > int(right["receiptNs"]):
        return False
    a, b = left["hourStartMs"], right["hourStartMs"]
    if a == b:
        return same_root(left, right)
    if a + HOUR_MS != b or a not in hours or b not in hours:
        return False
    tail, head = hours[a]["tail"], hours[b]["openingCheckpoint"]
    return same_root(left, tail) and witnessed_boundary(tail, head, b) and same_root(head, right)


def leg(t, side, atoms, delay, hours, opens, bounds):
    result = {"timeMs": t, "side": side, "requestedAtoms": atoms, "status": "unavailable", "reason": None,
              "reference": None, "execution": None, "fill": None}
    if not bounds[0] <= t < bounds[1]:
        return {**result, "reason": "decision-outside-archive"}
    ref = hours.get(reference_hour(t), {}).get("references", {}).get(str(t))
    exe = hours.get(execution_hour(t), {}).get("executions", {}).get(f"{t}/{delay}")
    result.update(reference=ref, execution=exe)
    if not ref or not exe:
        return {**result, "reason": "missing-reference" if not ref else "missing-execution"}
    anchor = t * MILLISECOND_NS
    require(0 <= int(ref["receiptNs"]) - ref["publicationMs"] * MILLISECOND_NS and int(ref["receiptNs"]) < anchor and
            anchor - ref["publicationMs"] * MILLISECOND_NS <= MAX_AGE_NS and t < exe["publicationMs"] and
            delay * MILLISECOND_NS <= int(exe["receiptNs"]) - anchor < 2500 * MILLISECOND_NS and
            0 <= int(exe["receiptNs"]) - exe["publicationMs"] * MILLISECOND_NS <= MAX_AGE_NS, "IOC quote leaves its causal timing envelope")
    if not continuous(ref, exe, hours):
        return {**result, "reason": "unproven-execution-path"}
    book = [[(Fraction(p), Fraction(q)) for p, q in exe[name]] for name in ("bids", "asks")]
    require(all(len(side_levels) == 5 for side_levels in book) and all(
        (p * 10).denominator == (q * BASE_ATOMS).denominator == 1 and p > 0 and q > 0
        for side_levels in book for p, q in side_levels), "Execution quote violates Lighter wire precision")
    mid = (Fraction(ref["bids"][0][0]) + Fraction(ref["asks"][0][0])) / 2
    order = Fraction(atoms, BASE_ATOMS)
    fill = fill_oracle(side, order, book[1 if side == "buy" else 0], mid, opens[t], 0)
    filled = int(fill["filledAtoms"])
    require(0 <= filled <= atoms, "Matcher returned an impossible fill quantity")
    fill["requested"] = str(order)
    cost_pass = {}
    if filled:
        benchmark = mid * Fraction(filled, BASE_ATOMS) * MICROS
        adverse = (int(fill["quoteMicros"]) - benchmark) * (1 if side == "buy" else -1)
        cost_pass = {str(limit): adverse * 10000 <= benchmark * limit for limit in LIMITS}
    return {**result, "status": fill["status"], "fill": fill, "withinMidCostBps": cost_pass}


def outcome(slot, delay, hours, opens, bounds):
    entry = leg(slot["entryMs"], "buy", REQUESTED_ATOMS, delay, hours, opens, bounds)
    exit = None
    remaining = unknown_exit_atoms = None
    held = None
    if entry["fill"] is not None:
        entered = int(entry["fill"]["filledAtoms"])
        remaining = entered
        if entered:
            exit = leg(slot["exitMs"], "sell", entered, delay, hours, opens, bounds)
            if exit["fill"] is None:
                remaining = None
                unknown_exit_atoms = entered
            else:
                remaining = entered - int(exit["fill"]["filledAtoms"])
                held = continuous(entry["execution"], exit["execution"], hours)
    full = entry["status"] == "filled" and exit is not None and exit["status"] == "filled"
    clears = {str(limit): bool(full and held and entry["withinMidCostBps"].get(str(limit)) and exit["withinMidCostBps"].get(str(limit)))
              for limit in LIMITS}
    return {**slot, "entry": entry, "exit": exit, "modeledRemainingAtoms": remaining, "unverifiedExitAtoms": unknown_exit_atoms,
            "holdingPathProven": held, "bothFullSize": full, "continuousFullSizeWithinBps": clears}


def totals(attempts):
    return {"scheduledPairs": len(attempts),
            "unknownEntries": sum(a["entry"]["status"] == "unavailable" for a in attempts),
            "partialEntries": sum(a["entry"]["status"] == "partial" for a in attempts),
            "unknownExitsAfterFill": sum(a["unverifiedExitAtoms"] is not None for a in attempts),
            "knownResidualExposures": sum((a["modeledRemainingAtoms"] or 0) > 0 for a in attempts),
            "fullSizeAtBothEndpoints": sum(a["bothFullSize"] for a in attempts),
            "continuousFullSize": sum(a["bothFullSize"] and a["holdingPathProven"] is True for a in attempts),
            "continuousFullSizeWithinBps": {str(limit): sum(a["continuousFullSizeWithinBps"][str(limit)] for a in attempts) for limit in LIMITS}}


def analyze(plan, plan_pin, quotes, quote_pin, opens):
    require(quotes["schema"] == "algory-lighter-book-ioc-quotes-v1" and quotes["planSha256"] == plan_pin, "Quotes do not bind the IOC plan")
    hours = {h["hourStartMs"]: h for h in quotes["hours"]}
    results = {}
    bounds = plan["fromMs"], plan["toMs"]
    for policy, selection in plan["policies"].items():
        scenarios = []
        for delay in DELAYS:
            pairs = [outcome(slot, delay, hours, opens, bounds) for slot in selection["slots"]]
            scenarios.append({"delayMs": delay, **totals(pairs), "pairs": pairs})
        results[policy] = {"signalsOnCommonInputs": selection["signalsOnCommonInputs"],
                           "overlapSkipped": len(selection["overlapSkippedMs"]), "scenarios": scenarios}
    return {"schema": "algory-lighter-book-ioc-feasibility-v1", "planSha256": plan_pin, "quotesSha256": quote_pin,
            "policies": results, "authority": {"developmentOnly": True, "strategyScored": False, "actualFillsObserved": False,
                                               "executionCoverageQualified": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("opportunity_sha256")
    parser.add_argument("candles", type=Path)
    parser.add_argument("fee_profile", type=Path)
    parser.add_argument("fee_profile_sha256")
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    fee, _ = pinned_json(args.fee_profile, args.fee_profile_sha256, 8192)
    require((fee["schema"], fee["marketId"], fee["orderPath"], fee["feeTier"], fee["takerFeeBps"]) ==
            ("algory-lighter-btc-research-fee-v1", 1, "regular-ioc", "standard", 0), "Unexpected Standard regular IOC fee profile")
    opportunities, _ = pinned_json(args.archive / "full-book-opportunities.json", args.opportunity_sha256, 2 * 1024 * 1024)
    plan = freeze(opportunities, args.opportunity_sha256, args.fee_profile_sha256)
    inventory, _ = pinned_json(args.archive / "sources.json", plan["archiveSha256"], 1024 * 1024)
    require(inventory["schema"] == "algory-lighter-free-depth-range-v1" and inventory["market"] == 1, "Wrong historical archive")
    candles, _ = pinned_json(args.candles, plan["candleSha256"], 8 * 1024 * 1024)
    opens = {row["openTime"]: Fraction(row["open"]) for row in candles}
    require(len(opens) == len(candles) and all(opens.get(t, 0) > 0 for t in plan["probeTimesMs"] if plan["fromMs"] <= t < plan["toMs"]),
            "Missing pinned candle reference for scheduled IOC")
    destination = args.output.absolute()
    require(destination.resolve() == destination, "IOC output resolves through an alias")
    destination.mkdir(parents=True, exist_ok=True)
    plan_pin = bind_file(destination / "plan.json", plan)
    quotes = project(args.archive, inventory, plan, plan_pin, destination / "checkpoints", args.jobs)
    quotes_pin = bind_file(destination / "quotes.json", quotes)
    report = analyze(plan, plan_pin, quotes, quotes_pin, opens)
    report_pin = bind_file(destination / "report.json", report)
    print(json.dumps({"planSha256": plan_pin, "quotesSha256": quotes_pin, "reportSha256": report_pin,
                      "summary": {policy: [{k: v for k, v in s.items() if k != "pairs"} for s in block["scenarios"]]
                                  for policy, block in report["policies"].items()}}))
