"""Independent Decimal readback of a sealed, price-only BTC development report."""

import argparse
import hashlib
import json
from datetime import datetime, timezone
from decimal import Decimal, localcontext
from pathlib import Path


def pinned_read(path, digest, maximum):
    with path.open("rb") as source:
        content = source.read(maximum + 1)
    if len(content) > maximum or hashlib.sha256(content).hexdigest() != digest:
        raise ValueError(f"{path.name} does not match its expected SHA-256 or size bound")
    return json.loads(content, parse_float=Decimal)


def portfolio(bars, positions, capital, cost):
    cash, size, fees, volume = capital, Decimal(0), Decimal(0), Decimal(0)
    peak, drawdown, equity = capital, Decimal(0), capital
    opened = closed = 0
    year, initial = 2021, capital
    year_boundary = int(datetime(2022, 1, 1, tzinfo=timezone.utc).timestamp()) * 1000
    years = []
    for bar, long in zip(bars, positions, strict=True):
        if bar["time"] >= year_boundary:
            years.append({"year": year, "netReturn": equity / initial - 1})
            initial, year = equity, year + 1
            year_boundary = int(datetime(year + 1, 1, 1, tzinfo=timezone.utc).timestamp()) * 1000
        entry, close = Decimal(bar["open"]), Decimal(bar["close"])
        previous = cash + size * entry
        if long and not size:
            size = cash / (entry * (1 + cost))
            notional = size * entry
            cash = Decimal(0)
            opened += 1
        elif size and not long:
            notional = size * entry
            cash = notional * (1 - cost)
            size = Decimal(0)
            closed += 1
        else:
            notional = Decimal(0)
        fees += cost * notional
        volume += notional
        equity = cash + size * close
        for value in (previous, cash + size * entry, equity):
            peak = max(peak, value)
            drawdown = max(drawdown, 1 - value / peak)
    years.append({"year": year, "netReturn": equity / initial - 1})
    return {
        "equity": equity, "netReturn": equity / capital - 1, "maxDrawdown": drawdown,
        "entries": opened, "closedTrades": closed, "openAtEnd": bool(size),
        "exposure": Decimal(sum(positions)) / len(bars), "turnover": volume / capital,
        "executionCost": fees, "calendarYears": years,
    }


def require_equal(actual, expected, path):
    if isinstance(expected, Decimal):
        # The TypeScript scorer uses IEEE 754. This tolerates accumulated rounding
        # while requiring the independently calculated economic quantities to match.
        allowed = Decimal("2e-11") * max(Decimal(1), abs(expected))
        if type(actual) not in (Decimal, int) or abs(Decimal(actual) - expected) > allowed:
            raise ValueError(f"{path}: independently recomputed value differs")
    elif isinstance(expected, dict):
        if not isinstance(actual, dict) or actual.keys() != expected.keys():
            raise ValueError(f"{path}: unexpected fields")
        for key in expected:
            require_equal(actual[key], expected[key], f"{path}.{key}")
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            raise ValueError(f"{path}: unexpected length")
        for index, (actual_item, expected_item) in enumerate(zip(actual, expected)):
            require_equal(actual_item, expected_item, f"{path}[{index}]")
    elif type(actual) is not type(expected) or actual != expected:
        raise ValueError(f"{path}: unexpected value")


def verify(directory, plan_sha, report_sha):
    plan = pinned_read(directory / "plan.json", plan_sha, 128 * 1024)
    data = pinned_read(directory / "development-inputs.json", plan["input"]["sha256"], 8 * 1024 * 1024)
    report = pinned_read(directory / "report.json", report_sha, 256 * 1024)
    if report["planSha256"] != plan_sha or report["inputSha256"] != plan["input"]["sha256"]:
        raise ValueError("Report inputs differ from plan")
    bars = data["bars"]
    start, end, hour = 1609459200000, 1704067200000, 3600000
    if [bar["time"] for bar in bars] != list(range(start, end, hour)):
        raise ValueError("The report must use only the complete 2021–2023 development hours")
    expected = []
    with localcontext() as context:
        context.prec = 40
        for bps in (2, 5, 10):
            cost = Decimal(bps) / 10000
            capital = Decimal(100000)
            hold = portfolio(bars, [1] * len(bars), capital, cost)
            placebos = [{"seed": row["seed"], "result": portfolio(bars, row["positions"], capital, cost)} for row in data["placebos"]]
            candidates = []
            for rule in ("breakout", "daily-sma", "pullback"):
                result = portfolio(bars, data["schedules"][rule], capital, cost)
                net = result["netReturn"]
                matched = result["exposure"] * hold["netReturn"]
                candidates.append({
                    "rule": rule, "result": result, "exposureMatchedMixReturn": matched,
                    "excessVsCash": net, "excessVsHold": net - hold["netReturn"],
                    "excessVsExposureMatchedMix": net - matched,
                    "breakoutPlaceboExcess": [
                        {"seed": row["seed"], "excess": net - row["result"]["netReturn"]} for row in placebos
                    ] if rule == "breakout" else None,
                })
            expected.append({"costBps": bps, "hold": hold, "placebos": placebos, "candidates": candidates})
    require_equal(report["scenarios"], expected, "scenarios")
    return {"verified": True, "hours": len(bars), "portfolios": 42, "planSha256": plan_sha, "resultSha256": report_sha}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("report_sha256")
    args = parser.parse_args()
    print(json.dumps(verify(args.directory, args.plan_sha256, args.report_sha256)))
