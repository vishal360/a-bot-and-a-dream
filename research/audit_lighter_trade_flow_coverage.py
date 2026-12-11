"""Count BTC trade-flow availability on the fixed five-minute development grid."""
import argparse
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from urllib.request import build_opener

from audit_lighter_exit_trades import (
    FLOW_LOOKBACK_US, PARQUET, collect, elapsed_ms, local_day, load_native,
    match_sample, plan_cases, sample_identity,
)
from collect_lighter_free_depth import NoRedirect, bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require


def scheduled_plan(dates):
    require(1 <= len(dates) <= 3 and dates == sorted(set(dates)), "Supply up to three unique ascending UTC dates")
    for day in dates:
        parsed = date.fromisoformat(day)
        require(parsed.isoformat() == day and parsed.day == 1 and parsed < datetime.now(timezone.utc).date(),
                "Scheduled samples require completed first-of-month UTC dates")
    return {"schema": "algory-lighter-btc-scheduled-trade-coverage-v1", "market": 1, "symbol": "BTC",
            "decisionIntervalMinutes": 5, "lookbackUs": FLOW_LOOKBACK_US, "cases": [{"date": day} for day in dates]}


def decision_grid(day):
    midnight = datetime.combine(date.fromisoformat(day), time(), timezone.utc)
    # Each included cutoff has its entire lookback in this same UTC archive.
    cutoffs = [midnight + timedelta(minutes=minute) for minute in range(5, 1440, 5)]
    return [{"exitMs": elapsed_ms(cutoff), "exitUtc": cutoff.isoformat()} for cutoff in cutoffs]


def summarize(cutoffs):
    outcomes = {"complete": 0, "onlyLate": 0, "onlyUnmatched": 0, "lateAndUnmatched": 0, "noNativeTrades": 0}
    receipt_ready = both_sides = 0
    for row in cutoffs:
        native, ready, late, unmatched, buy, sell = (row[key] for key in (
            "nativeRegularTrades", "corroboratedAndReceivedBefore", "corroboratedButReceivedAtOrAfter",
            "unmatchedOrInconsistent", "observedAggressorBuyCount", "observedAggressorSellCount",
        ))
        require(all(type(value) is int and value >= 0 for value in (native, ready, late, unmatched, buy, sell)) and
                native == ready + late + unmatched and ready == buy + sell, "Trade-flow counts do not reconcile")
        receipt_ready += ready > 0
        both_sides += buy > 0 and sell > 0
        if not native:
            outcomes["noNativeTrades"] += 1
        elif late and unmatched:
            outcomes["lateAndUnmatched"] += 1
        elif late:
            outcomes["onlyLate"] += 1
        elif unmatched:
            outcomes["onlyUnmatched"] += 1
        else:
            outcomes["complete"] += 1
    return {"decisions": len(cutoffs), "anyReceivedBefore": receipt_ready, "bothSidesReceivedBefore": both_sides, **outcomes}


def audit(root, plan, plan_pin, inventory_pin, sample_path, sample_pin):
    import duckdb

    retained, _ = pinned_json(root / "plan.json", plan_pin, 64 * 1024)
    require(retained == plan, "Trade-flow source plan differs from its frozen scope")
    inventory, _ = pinned_json(root / "sources.json", inventory_pin, 32 * 1024)
    dates = sorted({row["date"] for row in plan["cases"]})
    require(inventory["schema"] == "algory-lighter-exit-trade-sources-v1" and inventory["planSha256"] == plan_pin and
            [row["date"] for row in inventory["objects"]] == dates, "Trade-flow source inventory differs from its plan")
    day, sample_file, sample_receipt = sample_identity(sample_path, sample_pin, dates)
    native_receipt = next(row for row in inventory["objects"] if row["date"] == day)
    require(local_day(root, day) == native_receipt, "Native trade day differs from the pinned source inventory")
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "512MB"}) as db:
        load_native(db, root / day / PARQUET, day)
        comparison = match_sample(db, sample_file, sample_receipt, day, decision_grid(day))
    require(local_day(root, day) == native_receipt, "Native trade day changed during readback")
    cutoffs = comparison.pop("cutoffs")
    for row in cutoffs:
        row["decisionUtc"] = row.pop("exitUtc")
    hourly = [{"utcHour": hour, **summarize([row for row in cutoffs if int(row["decisionUtc"][11:13]) == hour])}
              for hour in range(24)]
    return {
        "schema": "algory-lighter-btc-trade-flow-coverage-v1", "market": 1, "symbol": "BTC", "utcDate": day,
        "decisionIntervalMinutes": 5, "lookbackUs": FLOW_LOOKBACK_US, "sourcePlanSha256": plan_pin,
        "sourceDiagnosticSha256": plan.get("sourceExitDiagnosticSha256"), "nativeInventorySha256": inventory_pin,
        "nativeDaySha256": native_receipt["sha256"], "sampleManifestSha256": sample_pin,
        "crosscheck": comparison, "totals": summarize(cutoffs), "hourly": hourly, "decisionCoverage": cutoffs,
        "authority": {"developmentOnly": True, "signalFrozen": False, "strategyScored": False,
                      "executionCoverageQualified": False, "ordersAuthorized": False},
    }


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    collection = commands.add_parser("collect", help="Seal a first-of-month sampling plan and collect public native files")
    collection.add_argument("root", type=Path)
    collection.add_argument("dates", nargs="+")
    for name in ("diagnostic", "scheduled"):
        audit_cli = commands.add_parser(name, help=f"Rebuild the {name} coverage report offline")
        audit_cli.add_argument("root", type=Path)
        if name == "diagnostic":
            audit_cli.add_argument("diagnostic", type=Path)
            audit_cli.add_argument("diagnostic_pin")
        audit_cli.add_argument("plan_pin")
        audit_cli.add_argument("inventory_pin")
        audit_cli.add_argument("sample", type=Path)
        audit_cli.add_argument("sample_pin")
        audit_cli.add_argument("output", type=Path)
    args = cli.parse_args()
    try:
        root = args.root.absolute()
        require(root.resolve() == root, "Redirected trade-flow evidence path")
        if args.command == "collect":
            result = collect(root, scheduled_plan(args.dates), build_opener(NoRedirect).open)
            print(canonical(result).decode(), end="")
            cli.exit()
        output = args.output.absolute()
        require(output.resolve() == output, "Redirected trade-flow output path")
        if args.command == "diagnostic":
            plan = plan_cases(args.diagnostic, args.diagnostic_pin)
        else:
            retained, _ = pinned_json(root / "plan.json", args.plan_pin, 64 * 1024)
            plan = scheduled_plan([row["date"] for row in retained["cases"]])
        report = audit(root, plan, args.plan_pin, args.inventory_pin, args.sample, args.sample_pin)
        digest = bind_file(output, report)
        print(canonical({"reportSha256": digest, "utcDate": report["utcDate"], **report["totals"]}).decode(), end="")
    except (ValueError, OSError, KeyError) as error:
        cli.exit(2, f"{error}\n")
