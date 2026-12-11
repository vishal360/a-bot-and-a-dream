"""Audit the entire causal Lighter trade-flow study before economic admission."""
import argparse
from collections import Counter
from datetime import date
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

from audit_lighter_raw_holds import DATES, MINUTE_MS, day_ms, plan, prefix_minutes, raw_frames, verify_raw_inventory
from collect_lighter_free_depth import bind_file, canonical
from probe_lighter_raw_holding_ioc import DEADLINE_NS, MILLISECOND_NS, decision_frames, probe_row
from screen_lighter_matched_trade_depth import HOLD_US
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import replay

MIN_CYCLES = 25
MIN_DAYS = 90
STEP_US = 300_000_000
DAY_US = 86_400_000_000
UNRESOLVED = {"entry-unverified", "exit-outside-archive", "exit-unverified", "exit-below-model-minimum",
              "holding-root-broken", "partial-cycle"}


def price_denominator(study, day):
    midnight = day_ms(day) * 1_000
    source = study["days"][day]["decisions"]
    require([row["timeUs"] for row in source] == list(range(midnight + STEP_US, midnight + DAY_US, STEP_US)),
            "The study changed or omitted a scheduled UTC decision")
    signals = []
    count = Counter()
    for row in source:
        price, flow = row["priceOpportunity"], row["filteredOpportunity"]
        require((price is None or type(price) is bool) and (flow is None or type(flow) is bool) and
                (flow is not True or price is True) and row["exitTimeUs"] == row["timeUs"] + HOLD_US,
                "Invalid frozen signal or holding schedule")
        if price is None:
            count["price-input-missing"] += 1
        elif not price:
            count["price-signal-absent"] += 1
        else:
            disposition = "kept" if flow is True else "removed" if flow is False else "trade-input-missing"
            count[disposition] += 1
            signals.append({"decisionUs": row["timeUs"], "exitUs": row["exitTimeUs"], "filterDisposition": disposition})
    return signals, dict(count)


def resolve_path(path, schedule, states, roots, opens, stop_ns, minimums=None):
    entry, exit = path["decisionUs"] * 1_000, path["exitUs"] * 1_000
    buy = probe_row(entry, "buy", schedule, states, roots, opens, minimums=minimums)
    result = {**path, "buy": buy, "sell": None, "bothWithinBaseCost": False}
    if buy["status"] == "no-rooted-quote":
        return {**result, "status": "entry-unverified"}
    if buy["status"] == "no-depth":
        return {**result, "status": "entry-no-fill"}
    if buy["status"] == "below-model-minimum":
        return {**result, "status": "entry-below-model-minimum"}
    partial_entry = buy["status"] == "partial"
    if partial_entry and minimums is None:
        return {**result, "status": "partial-cycle"}
    if exit + DEADLINE_NS > stop_ns:
        return {**result, "status": "exit-outside-archive"}
    if partial_entry:
        quantity = format(Decimal(buy["filledAtoms"]) / 100_000, ".5f")
        sell = probe_row(exit, "sell", schedule, states, roots, opens, quantity=quantity, minimums=minimums)
    else:
        sell = probe_row(exit, "sell", schedule, states, roots, opens, minimums=minimums)
    result["sell"] = sell
    if sell["status"] == "no-rooted-quote":
        return {**result, "status": "exit-unverified"}
    if sell["status"] == "below-model-minimum":
        return {**result, "status": "exit-below-model-minimum"}
    if buy["root"] != sell["root"]:
        return {**result, "status": "holding-root-broken"}
    if sell["status"] != "filled":
        return {**result, "status": "partial-cycle"}
    if partial_entry:
        require(sell["filledAtoms"] == buy["filledAtoms"], "A closed partial cycle must reconcile the exact inventory")
        return {**result, "status": "partial-closed"}
    return {**result, "status": "complete", "bothWithinBaseCost": buy["withinBaseCost"] and sell["withinBaseCost"]}


def archive_day(archive, pages, day, signals, minutes, opens, minimums=None):
    start_ns = day_ms(day) * MILLISECOND_NS
    end_ns = start_ns + minutes * MINUTE_MS * MILLISECOND_NS
    schedule = {row[key] * 1_000: {"reference": None, "candidates": []}
                for row in signals for key in ("decisionUs", "exitUs")
                if row[key] * 1_000 + DEADLINE_NS <= end_ns}
    require(all(row["decisionUs"] * 1_000 in schedule for row in signals) and schedule.keys() <= opens.keys(),
            "Archive or candle benchmark ends before a scheduled entry")
    requested, provenance = set(), {}
    replay_input = decision_frames(raw_frames(archive, day, pages), schedule, requested)
    states, summary = replay(replay_input, requested, start_ns, end_ns, by_receipt=True, provenance=provenance)
    return [resolve_path(row, schedule, states, provenance, opens, end_ns, minimums) for row in signals], summary


def interval_ceiling(rows):
    start_after, result = 0, 0
    for row in sorted(rows, key=lambda row: row["exitUs"]):
        if row["decisionUs"] >= start_after:
            result += 1
            start_after = row["exitUs"] + DEADLINE_NS // 1_000
    return result


def lane_chronology(rows, candidate):
    """Count what a first-signal lane could know before any exposure is lost."""
    entries = []
    busy_until = 0
    frozen_by = None
    for row in rows:
        if candidate and row["filterDisposition"] == "removed":
            outcome = "filter-rejected"
        elif row["decisionUs"] < busy_until:
            outcome = "occupied-at-cutoff"
        elif frozen_by is not None:
            outcome = "unresolved-earlier-intent"
        elif candidate and row["filterDisposition"] == "trade-input-missing":
            outcome = "trade-input-unknown"
            frozen_by = row["decisionUs"]
        else:
            outcome = row["status"]
            if outcome in UNRESOLVED:
                frozen_by = row["decisionUs"]
                if outcome != "entry-unverified":
                    # A later exit failure cannot change a decision made while the lane is still holding.
                    busy_until = row["exitUs"] + DEADLINE_NS // 1_000
            elif outcome in ("complete", "partial-closed"):
                busy_until = row["exitUs"] + DEADLINE_NS // 1_000
        entries.append({"decisionUs": row["decisionUs"], "status": outcome})
    return {"counts": dict(Counter(row["status"] for row in entries)), "unresolvedFromUs": frozen_by, "decisions": entries}


def assessment(days):
    records = [row for day in days.values() for row in day["paths"]]
    dates = sorted(date.fromisoformat(day) for day in days)
    largest_contiguous_block = block = 1 if dates else 0
    for left, right in zip(dates, dates[1:]):
        block = block + 1 if (right - left).days == 1 else 1
        largest_contiguous_block = max(largest_contiguous_block, block)
    lanes = {}
    for label in ("priceControl", "candidate"):
        chosen = [row for row in records if row["bothWithinBaseCost"] and (label == "priceControl" or row["filterDisposition"] == "kept")]
        lanes[label] = {"isolatedCostBoundedPairs": len(chosen), "nonoverlapUpperBound": interval_ceiling(chosen)}
    reasons = []
    if largest_contiguous_block < MIN_DAYS:
        reasons.append("insufficient-contiguous-development-days")
    if any(value["nonoverlapUpperBound"] < MIN_CYCLES for value in lanes.values()):
        reasons.append("insufficient-cycle-ceiling")
    if any(day[lane]["unresolvedFromUs"] is not None for day in days.values() for lane in ("candidate", "priceControl")):
        reasons.append("unresolved-causal-intents")
    reasons.extend(("account-settlement-unverified", "representative-history-unverified"))
    return {"scheduledDates": len(dates), "largestContiguousDateBlock": largest_contiguous_block,
            "priceSignals": len(records), "resultCounts": dict(Counter(row["status"] for row in records)), "lanes": lanes,
            "planningFloors": {"minimumCompleteDailyBlocks": MIN_DAYS, "minimumClosedCyclesPerLane": MIN_CYCLES},
            "disposition": "park-before-scoring", "blockers": reasons}


def read_model_minimums(path, pin):
    payload, _ = pinned_json(path, pin, 1 * 1024 * 1024)
    books = [row for row in payload["order_books"] if row["market_id"] == 1]
    require(payload["code"] == 200 and len(books) == 1, "Expected one pinned Lighter book for BTC market 1")
    book = books[0]
    require(book["symbol"] == "BTC" and book["market_type"] == "perp" and book["status"] == "active" and
            (book["supported_price_decimals"], book["supported_size_decimals"], book["supported_quote_decimals"]) == (1, 5, 6),
            "Pinned BTC market precision or status differs")
    base, quote = Fraction(book["min_base_amount"]), Fraction(book["min_quote_amount"])
    require(0 < base <= Fraction("0.015") and quote >= 0 and (base * 100_000).denominator == 1 and
            (quote * 1_000_000).denominator == 1, "Invalid modeled market minimums")
    return base, quote


def audit(archive, holding, holding_pin, plan_pin, inventory_pin, matched, matched_pin, candles, candle_pin, prior, prior_pin,
          market=None):
    proposal = plan(holding, holding_pin, complete_sample_days=True)
    pages = verify_raw_inventory(archive, proposal, plan_pin, inventory_pin)
    study, _ = pinned_json(matched, matched_pin, 2 * 1024 * 1024)
    scope, _ = pinned_json(holding, holding_pin, 256 * 1024)
    prior_book, _ = pinned_json(prior, prior_pin, 512 * 1024)
    require(study["schema"] == "algory-lighter-btc-trade-depth-opportunities-v1" and study["marketId"] == 1 and
            study["candleSha256"] == candle_pin and set(study["days"]) == set(DATES) and
            scope["matchedStudySha256"] == matched_pin and study["authority"]["strategyScored"] is False and
            prior_book["schema"] == "algory-lighter-raw-holding-ioc-witness-v1" and prior_book["marketId"] == 1 and
            prior_book["candleSha256"] == candle_pin and prior_book["authority"]["strategyScored"] is False,
            "Raw admission inputs differ from the frozen unscored study")
    candle_rows, _ = pinned_json(candles, candle_pin, 8 * 1024 * 1024)
    opens = {row["openTime"] * MILLISECOND_NS: Fraction(row["open"]) for row in candle_rows}
    minimums = read_model_minimums(Path(market[0]), market[1]) if market is not None else None
    days = {}
    for day in DATES:
        signals, count = price_denominator(study, day)
        records, summary = archive_day(archive, [p for p in pages if p["date"] == day], day, signals,
                                       prefix_minutes(proposal, day), opens, minimums)
        by_time = {row["decisionUs"]: row for row in records}
        for retained in prior_book["days"][day]["paths"]:
            if retained["status"] == "isolated-raw-costs-within-bound":
                row = by_time[retained["decisionUs"]]
                require(row["bothWithinBaseCost"] and row["buy"] == retained["buy"] and row["sell"] == retained["sell"],
                        "Causal denominator replay differs from a pinned full raw IOC pair")
        days[day] = {"decisionCounts": count, "paths": records, "rawReplay": summary,
                     "candidate": lane_chronology(records, True), "priceControl": lane_chronology(records, False)}
    result = {"schema": "algory-lighter-trade-flow-admission-audit-v1", "marketId": 1, "studySha256": matched_pin,
            "holdingSha256": holding_pin, "rawInventorySha256": inventory_pin, "earlierIocSha256": prior_pin,
            "candleSha256": candle_pin, "decision": assessment(days), "days": days,
            "authority": {"developmentOnly": True, "admissionAuthorized": False, "strategyScored": False,
                          "ordersAuthorized": False}}
    if market is not None:
        result["partialPolicy"] = {"marketMetadataSha256": market[1], "modeledHistoricalMinimums": True,
                                   "exitSize": "exact-modeled-entry-fill"}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("archive", "holding", "holding_pin", "plan_pin", "inventory_pin", "matched", "matched_pin",
                "candles", "candle_pin", "prior", "prior_pin", "output"):
        parser.add_argument(key, type=str if key.endswith("_pin") else Path)
    parser.add_argument("--market-metadata", nargs=2, metavar=("FILE", "SHA256"))
    args = parser.parse_args()
    try:
        archive, output = args.archive.absolute(), args.output.absolute()
        require(archive.resolve() == archive and output.resolve() == output, "Redirected raw admission path")
        result = audit(archive, args.holding, args.holding_pin, args.plan_pin, args.inventory_pin, args.matched, args.matched_pin,
                       args.candles, args.candle_pin, args.prior, args.prior_pin, args.market_metadata)
        digest = bind_file(output, result)
        print(canonical({"reportSha256": digest, **result["decision"]}).decode(), end="")
    except (KeyError, ValueError, OSError) as error:
        parser.exit(2, f"{error}\n")
