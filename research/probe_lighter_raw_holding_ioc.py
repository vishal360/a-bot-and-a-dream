"""Check separate IOC legs at the raw tape's first eligible post-delay book."""
import argparse
from fractions import Fraction
from pathlib import Path

from audit_lighter_raw_holds import DATES, MINUTE_MS, day_ms, plan, prefix_minutes, raw_frames, verify_raw_inventory
from btc_book_execution_coverage import SIZE
from btc_execution_cost_envelope import DEADLINE
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, book_digest, replay
from verify_tardis_btc_ioc_pilot import fill_oracle

DELAY_NS = 700 * MILLISECOND_NS
DEADLINE_NS = DEADLINE * 1_000
COST_LIMIT = 5_000


def frame_key(frame):
    return frame.receipt_ns, frame.publication_ms, frame.nonce


def decision_frames(frames, schedule, requested):
    cutoffs = sorted(schedule)
    references, active = 0, 0
    prior = None
    for frame in frames:
        if frame is None:
            if prior is not None:
                yield prior
            prior = None
            yield frame
            continue
        receipt = frame.receipt_ns
        publication = frame.publication_ms * MILLISECOND_NS
        while references < len(cutoffs) and cutoffs[references] <= receipt:
            time = cutoffs[references]
            if prior is not None and 0 <= time - prior.publication_ms * MILLISECOND_NS <= MAX_AGE_NS:
                key = frame_key(prior)
                schedule[time]["reference"] = key
                # Keep one frame pending until its role at the cutoff is known.
                requested.add(key)
            references += 1
        while active < len(cutoffs) and cutoffs[active] + DEADLINE_NS <= receipt:
            active += 1
        for index in range(active, references):
            time = cutoffs[index]
            if receipt >= time + DELAY_NS and publication > time:
                key = frame_key(frame)
                schedule[time]["candidates"].append(key)
                requested.add(key)
        if prior is not None:
            yield prior
        prior = frame
    if prior is not None:
        yield prior


def probe_row(time, side, schedule, states, origins, opens, quantity=SIZE, minimums=None):
    reference = schedule[time]["reference"]
    selected = next((key for key in schedule[time]["candidates"] if key in states), None)
    if reference not in states or selected is None or origins[reference]["root"] != origins[selected]["root"]:
        return {"status": "no-rooted-quote"}
    reference_book = states[reference][2]
    mid = (Fraction(reference_book[0][0][0]) + Fraction(reference_book[1][0][0])) / 2
    bids, asks = states[selected][2]
    depth = asks if side == "buy" else bids
    if minimums is not None:
        minimum_base, minimum_quote = minimums
        requested = Fraction(quantity)
        reference_side = reference_book[1 if side == "buy" else 0]
        if requested < minimum_base or any(requested * Fraction(price) < minimum_quote
                                           for price in (reference_side[0][0], depth[0][0])):
            return {"status": "below-model-minimum", "requested": quantity}
    fill = fill_oracle(side, quantity, [(Fraction(p), Fraction(q)) for p, q in depth], mid, opens[time], 0)
    return {**fill, "root": origins[selected]["root"], "receiptNs": str(selected[0]), "nonce": selected[2],
            "topFiveSha256": book_digest(states[selected][2]),
            "withinBaseCost": fill["status"] == "filled" and fill["costVsCandleMilliBps"] <= COST_LIMIT}


def probe(archive, holding, holding_pin, plan_pin, inventory_pin, raw_report, raw_pin, candles, candle_pin, envelope, envelope_pin,
          all_retained_holds=False):
    proposal = plan(holding, holding_pin, all_retained_holds)
    pages = verify_raw_inventory(archive, proposal, plan_pin, inventory_pin)
    report, _ = pinned_json(raw_report, raw_pin, 256 * 1024)
    ioc, _ = pinned_json(envelope, envelope_pin, 8 * 1024 * 1024)
    scope, _ = pinned_json(holding, holding_pin, 256 * 1024)
    require(report["schema"] == "algory-lighter-raw-holding-audit-v1" and report["planSha256"] == plan_pin and
            report["holdingStudySha256"] == holding_pin and report["rawInventorySha256"] == inventory_pin and
            scope["executionEnvelopeSha256"] == envelope_pin and ioc["candleSha256"] == candle_pin and
            ioc["snapshotInventorySha256"] == proposal["normalizedInventorySha256"], "Raw IOC inputs do not bind the holding study")
    rows, _ = pinned_json(candles, candle_pin, 8 * 1024 * 1024)
    opens = {row["openTime"] * MILLISECOND_NS: Fraction(row["open"]) for row in rows}
    days = {}
    for day in DATES:
        paths = report["days"][day]["paths"]
        require([row["decisionUs"] for row in paths] == [row["decisionUs"] for row in proposal["paths"][day]],
                "Raw recovery reporting differs from the fixed path schedule")
        schedule = {row[key] * 1_000: {"reference": None, "candidates": []}
                    for row in paths for key in ("decisionUs", "exitUs")}
        require(opens.keys() >= schedule.keys(), "Absent candle benchmark at a scheduled cutoff")
        start_ns = day_ms(day) * MILLISECOND_NS
        stop_ns = start_ns + prefix_minutes(proposal, day) * MINUTE_MS * MILLISECOND_NS
        needed, origins = set(), {}
        frames = raw_frames(archive, day, [row for row in pages if row["date"] == day])
        states, support = replay(decision_frames(frames, schedule, needed), needed, start_ns, stop_ns, by_receipt=True, provenance=origins)
        outcomes = []
        for row in paths:
            buy = probe_row(row["decisionUs"] * 1_000, "buy", schedule, states, origins, opens)
            sell = probe_row(row["exitUs"] * 1_000, "sell", schedule, states, origins, opens)
            aggregate = "bound-endpoints-unverified"
            if row["sameStrictRawRoot"]:
                if not buy.get("root") or buy.get("root") != sell.get("root"):
                    aggregate = "raw-legs-not-on-one-root"
                elif not buy.get("withinBaseCost") or not sell.get("withinBaseCost"):
                    aggregate = "raw-cost-or-size-failed"
                else:
                    aggregate = "isolated-raw-costs-within-bound"
            outcomes.append({"decisionUs": row["decisionUs"], "exitUs": row["exitUs"], "kept": row["kept"],
                             "normalizedPass": row["proxyContinuous"], "status": aggregate, "buy": buy, "sell": sell})
        days[day] = {"paths": outcomes, "replay": support}
    all_paths = [row for value in days.values() for row in value["paths"]]
    return {"schema": "algory-lighter-raw-holding-ioc-witness-v1", "marketId": 1, "holdingAuditSha256": raw_pin,
            "candleSha256": candle_pin, "paths": len(all_paths), "pairsWithinBaseCost": sum(
                row["status"] == "isolated-raw-costs-within-bound" for row in all_paths),
            "days": days, "authority": {"developmentOnly": True, "strategyScored": False,
                                         "executionCoverageQualified": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("archive", "holding", "holding_pin", "plan_pin", "inventory_pin", "raw_report", "raw_pin",
                "candles", "candle_pin", "envelope", "envelope_pin", "output"):
        parser.add_argument(arg, type=str if arg.endswith("_pin") else Path)
    parser.add_argument("--all-retained-holds", action="store_true")
    args = parser.parse_args()
    try:
        archive, output = args.archive.absolute(), args.output.absolute()
        require(archive.resolve() == archive and output.resolve() == output, "Redirected IOC evidence path")
        result = probe(archive, args.holding, args.holding_pin, args.plan_pin, args.inventory_pin, args.raw_report,
                       args.raw_pin, args.candles, args.candle_pin, args.envelope, args.envelope_pin, args.all_retained_holds)
        pin = bind_file(output, result)
        print(canonical({"reportSha256": pin, "paths": result["paths"], "pairsWithinBaseCost": result["pairsWithinBaseCost"]}).decode(), end="")
    except (KeyError, OSError, ValueError) as error:
        parser.exit(2, f"{error}\n")
