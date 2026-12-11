"""Count paired Lighter BTC trade-flow opportunities and fixed-horizon depth proxies."""
import argparse
from bisect import bisect_left, bisect_right
from pathlib import Path

from audit_lighter_exit_trades import FLOW_LOOKBACK_US, PARQUET, local_day, load_native, match_sample, sample_identity
from audit_lighter_trade_flow_coverage import decision_grid, scheduled_plan
from btc_book_execution_coverage import FULL_ATOMS, IOC_SCHEMA, SIZE
from btc_book_opportunity import candle_closes, price_opportunity
from btc_execution_cost_envelope import DATES, DEADLINE, DELAYS, LIMITS, MICROS, STEP
from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require

HOLD_US = 30 * 60 * MICROS
MAX_GAP_US = 5 * MICROS


def receipt_gap(receipts, cutoff):
    first = bisect_right(receipts, cutoff - FLOW_LOOKBACK_US) - 1
    end = bisect_left(receipts, cutoff)
    if first < 0 or first >= end:
        return None
    prefix = receipts[first:end]
    return max(b - a for a, b in zip(prefix, [*prefix[1:], cutoff], strict=True))


def flow_rows(db, cutoffs):
    receipts = [row[0] for row in db.execute("SELECT DISTINCT receipt_us FROM sample ORDER BY 1").fetchall()]
    decisions = {}
    for cutoff in cutoffs:
        gap = receipt_gap(receipts, cutoff)
        buy, sell, ready, native = db.execute("""SELECT
            coalesce(sum(size) FILTER (WHERE exact AND receipt_us < ? AND is_maker_ask), 0),
            coalesce(sum(size) FILTER (WHERE exact AND receipt_us < ? AND NOT is_maker_ask), 0),
            count(*) FILTER (WHERE exact AND receipt_us < ?), count(*)
            FROM joined WHERE trade_type='trade' AND transaction_us >= ? AND transaction_us < ?""",
            [cutoff, cutoff, cutoff, cutoff - FLOW_LOOKBACK_US, cutoff]).fetchone()
        status = "unobserved-lookback" if gap is None else "receipt-gap" if gap > MAX_GAP_US else (
            "no-corroborated-trades" if not ready else "observed")
        decisions[cutoff] = {"status": status, "maximumGapUs": gap, "timelyCorroboratedTrades": ready,
                             "nativeTradesRetrospective": native,
                             "buyAtoms": str(buy) if status == "observed" else None,
                             "sellAtoms": str(sell) if status == "observed" else None}
    return decisions


def leg_cost(point, delay_index, side):
    scenario = point["scenarios"][delay_index]
    if scenario["quote"] is None:
        require(not scenario["fills"], "Absent quote has modeled fills")
        return None
    fills = [fill for fill in scenario["fills"] if fill["requested"] == SIZE and fill["side"] == side]
    require(len(fills) == 1 and fills[0]["status"] in {"filled", "partial", "no-depth"}, "Invalid sized IOC evidence")
    fill = fills[0]
    if fill["status"] != "filled":
        return None
    require(fill["filledAtoms"] == FULL_ATOMS and type(fill["costVsCandleMilliBps"]) is int, "Invalid full IOC evidence")
    return fill["costVsCandleMilliBps"]


def paired_day(grid, flow, closes):
    by_time = {row["timeUs"]: row for row in grid}
    require(len(by_time) == len(grid) and list(by_time) == list(flow), "Trade flow and IOC grids differ")
    decisions = []
    for cutoff, point in by_time.items():
        price = price_opportunity(closes, cutoff)
        observed = flow[cutoff]
        filtered = None
        if price is not None and observed["status"] == "observed":
            filtered = price and int(observed["buyAtoms"]) > int(observed["sellAtoms"])
        exit_at = cutoff + HOLD_US
        following = by_time.get(exit_at)
        costs = []
        for index, delay in enumerate(DELAYS):
            if following is None:
                costs.append({"delayMs": delay, "status": "exit-outside-sample", "worstLegCostMilliBps": None})
                continue
            entry_cost = leg_cost(point, index, "buy")
            exit_cost = leg_cost(following, index, "sell")
            costs.append({"delayMs": delay, "status": "both-modeled-full" if None not in (entry_cost, exit_cost) else "incomplete-depth",
                          "worstLegCostMilliBps": None if None in (entry_cost, exit_cost) else max(entry_cost, exit_cost)})
        decisions.append({"timeUs": cutoff, "exitTimeUs": exit_at, "priceOpportunity": price,
                          "filteredOpportunity": filtered, "tradeFlow": observed, "costProxies": costs})
    return decisions


def disjoint_count(rows):
    count = 0
    busy_until = 0
    for row in rows:
        if row["timeUs"] >= busy_until:
            count += 1
            busy_until = row["exitTimeUs"] + DEADLINE
    return count


def summarize(rows):
    common = [row for row in rows if row["priceOpportunity"] is True and row["filteredOpportunity"] is not None]
    kept = [row for row in common if row["filteredOpportunity"]]
    removed = [row for row in common if not row["filteredOpportunity"]]
    cohorts = {"priceOnCommonInputs": common, "tradeFilterKept": kept, "tradeFilterRemoved": removed}
    scenarios = []
    for index, delay in enumerate(DELAYS):
        for cost in LIMITS:
            counts = {}
            for name, group in cohorts.items():
                passers = [row for row in group if (worst := row["costProxies"][index]["worstLegCostMilliBps"]) is not None and worst <= cost * 1000]
                counts[name] = {"individualPairs": len(passers), "nonoverlappingUpperBound": disjoint_count(passers)}
            scenarios.append({"delayMs": delay, "costLimitBpsPerSide": cost, **counts})
    return {"scheduled": len(rows), "receiptProxyAvailable": sum(row["tradeFlow"]["status"] == "observed" for row in rows),
            "commonInputs": sum(row["filteredOpportunity"] is not None for row in rows),
            "priceOpportunities": sum(row["priceOpportunity"] is True for row in rows), **{name: len(group) for name, group in cohorts.items()},
            "priceOpportunitiesWithoutFlow": sum(row["priceOpportunity"] is True and row["filteredOpportunity"] is None for row in rows),
            "scenarios": scenarios}


def screen(root, plan_pin, inventory_pin, samples, candles, candle_pin, ioc_file, ioc_pin):
    import duckdb

    dates = list(DATES)
    plan, _ = pinned_json(root / "plan.json", plan_pin, 8192)
    inventory, _ = pinned_json(root / "sources.json", inventory_pin, 32 * 1024)
    require(plan == scheduled_plan(dates) and inventory["schema"] == "algory-lighter-exit-trade-sources-v1" and
            inventory["planSha256"] == plan_pin and [row["date"] for row in inventory["objects"]] == dates,
            "Native archive differs from the fixed June–August plan")
    ioc, _ = pinned_json(ioc_file, ioc_pin, 8 * 1024 * 1024)
    require(ioc["schema"] == IOC_SCHEMA and ioc["candleSha256"] == candle_pin and set(ioc["days"]) == set(dates) and
            ioc["authority"] == {"actualFillsObserved": False, "developmentOnly": True,
                                 "executionCoverageQualified": False, "ordersAuthorized": False},
            "Execution envelope does not bind the same dates and candles")
    candle_rows, _ = pinned_json(candles, candle_pin, 8 * 1024 * 1024)
    closes = candle_closes(candle_rows)
    output = {}
    for label, native, (path, pin) in zip(dates, inventory["objects"], samples, strict=True):
        day, file, receipt = sample_identity(Path(path), pin, dates)
        require(day == label and local_day(root, day) == native, "Trade sources differ from the paired date")
        cutoffs = [row["exitMs"] * 1000 for row in decision_grid(day)]
        tape = ioc["days"][day]["decisions"]
        require([row["timeUs"] for row in tape] == cutoffs and all(tuple(s["delayMs"] for s in row["scenarios"]) == DELAYS for row in tape),
                "Execution scenarios differ from the frozen UTC grid or delays")
        with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                                "threads": "2", "memory_limit": "512MB"}) as db:
            # These three pinned historical partitions predate populated public_market_index.
            # market_id=1 and the independently matched market-1 rows still bind the data.
            load_native(db, root / day / PARQUET, day, expected_public_market_index=None)
            crosscheck = match_sample(db, file, receipt, day, [])
            flow = flow_rows(db, cutoffs)
        require(local_day(root, day) == native, "Native trade file changed during comparison")
        rows = paired_day(tape, flow, closes)
        output[day] = {"sampleManifestSha256": pin, "nativeDaySha256": native["sha256"], "nativePublicMarketIndex": None,
                       "crosscheck": crosscheck, "totals": summarize(rows), "decisions": rows}
    return {"schema": "algory-lighter-btc-trade-depth-opportunities-v1", "marketId": 1,
            "nativePlanSha256": plan_pin, "nativeInventorySha256": inventory_pin, "candleSha256": candle_pin,
            "executionEnvelopeSha256": ioc_pin, "policy": {"holdMinutes": HOLD_US // (60 * MICROS),
            "decisionStepMinutes": STEP // (60 * MICROS), "maxReceiptGapUs": MAX_GAP_US, "flowLookbackUs": FLOW_LOOKBACK_US,
            "quantityBtc": SIZE, "delayMs": list(DELAYS), "costLimitsBpsPerSide": list(LIMITS),
            "costReference": "each-leg-candle-open", "feature": "timely-corroborated-buy-volume-greater-than-sell",
            "priceControl": "lagged-14-close-positive-move-at-least-twice-prior-median"},
            "totals": summarize([row for value in output.values() for row in value["decisions"]]), "days": output,
            "authority": {"developmentOnly": True, "normalizedReceiptProxy": True, "executionCoverageQualified": False,
                          "strategyScored": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("plan_pin")
    cli.add_argument("inventory_pin")
    cli.add_argument("candles", type=Path)
    cli.add_argument("candle_pin")
    cli.add_argument("envelope", type=Path)
    cli.add_argument("envelope_pin")
    cli.add_argument("output", type=Path)
    cli.add_argument("--sample", nargs=2, metavar=("MANIFEST", "SHA256"), action="append", required=True)
    args = cli.parse_args()
    try:
        root, output = args.root.absolute(), args.output.absolute()
        require(len(args.sample) == len(DATES) and root.resolve() == root and output.resolve() == output,
                "Expected three ordered sample manifests and regular evidence paths")
        result = screen(root, args.plan_pin, args.inventory_pin, args.sample, args.candles, args.candle_pin, args.envelope, args.envelope_pin)
        pin = bind_file(output, result)
        print(canonical({"reportSha256": pin, **result["totals"]}).decode(), end="")
    except (KeyError, OSError, ValueError) as error:
        cli.exit(2, f"{error}\n")
