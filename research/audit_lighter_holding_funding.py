"""Bind modeled long inventory to the pinned public funding hours it crosses."""
import argparse
from fractions import Fraction
from pathlib import Path
import re

from collect_lighter_free_depth import bind_file, canonical
from verify_btc_funding_coverage import HOUR, pinned_json, read_coverage, require

NS = 1_000_000_000
HOUR_NS = HOUR * NS
FULL_SIZE_ATOMS = 1500
DIGITS = re.compile(r"[1-9][0-9]{0,19}", re.ASCII)


def crossing_cash_flows(entry, exit, by_second, position_atoms=FULL_SIZE_ATOMS):
    require(type(entry) is int and type(exit) is int and 0 < entry < exit and exit - entry < HOUR_NS,
            "Invalid modeled holding receipt interval")
    require(entry % HOUR_NS != 0 and exit % HOUR_NS != 0, "Ambiguous modeled fill at the settlement timestamp")
    require(type(position_atoms) is int and 0 < position_atoms <= FULL_SIZE_ATOMS, "Invalid modeled position atoms")
    results = []
    for boundary in range((entry // HOUR_NS + 1) * HOUR, (exit // HOUR_NS + 1) * HOUR, HOUR):
        raw = by_second.get(boundary)
        require(raw is not None, "Missing public funding evidence for modeled exposure")
        value = Fraction(raw["value"])
        direction = raw["direction"]
        require(value >= 0 and direction in ("long", "short"), "Invalid public funding value or payer")
        signed = value if direction == "short" else -value
        micros = signed * position_atoms * 10
        results.append({"boundaryS": boundary, "payer": direction, "valuePerBtc": raw["value"],
                        "modeledPaymentMicros": str(micros.numerator // micros.denominator)})
    return results


def audit(raw_ioc, raw_pin, coverage, coverage_pin, candles):
    result, _ = pinned_json(raw_ioc, raw_pin, 512 * 1024)
    complete_denominator = result["schema"] == "algory-lighter-trade-flow-admission-audit-v1"
    require((complete_denominator or result["schema"] == "algory-lighter-raw-holding-ioc-witness-v1") and result["marketId"] == 1 and
            result["authority"]["developmentOnly"] is True and result["authority"]["strategyScored"] is False,
            "Expected the pinned raw IOC development witness")
    info, _, funding = read_coverage(coverage, coverage_pin, candles)
    require(result["candleSha256"] == info["candles"]["sha256"], "Raw IOC and funding evidence use different candles")
    by_second = {row["timestamp"]: row for row in funding}
    rows = []
    paths = [path for day in result["days"].values() for path in day["paths"]]
    declared = result["decision"]["priceSignals"] if complete_denominator else result["paths"]
    require(len(paths) == declared and len({p["decisionUs"] for p in paths}) == len(paths), "Invalid raw holding decision inventory")
    resolved = {"complete", "partial-closed"} if complete_denominator else {"isolated-raw-costs-within-bound"}
    for path in paths:
        outcome = {"decisionUs": path["decisionUs"], "exitUs": path["exitUs"], "rawStatus": path["status"], "cashFlows": None}
        if complete_denominator:
            outcome["filterDisposition"] = path["filterDisposition"]
        else:
            outcome["kept"] = path["kept"]
        if path["status"] in resolved:
            buy, sell = path["buy"], path["sell"]
            partial = path["status"] == "partial-closed"
            atoms = buy["filledAtoms"]
            require(isinstance(atoms, str) and DIGITS.fullmatch(atoms) and atoms == sell["filledAtoms"] and
                    buy["status"] == ("partial" if partial else "filled") and sell["status"] == "filled" and
                    (0 < int(atoms) < FULL_SIZE_ATOMS if partial else int(atoms) == FULL_SIZE_ATOMS) and
                    all(DIGITS.fullmatch(leg["receiptNs"]) for leg in (buy, sell)), "Modeled IOC size or receipt differs")
            entry, exit = int(buy["receiptNs"]), int(sell["receiptNs"])
            require(path["decisionUs"] * 1_000 < entry < path["decisionUs"] * 1_000 + 2_500_000_000 and
                    path["exitUs"] * 1_000 < exit < path["exitUs"] * 1_000 + 2_500_000_000,
                    "Modeled fill receipts escape their decision windows")
            require(info["window"]["fromMs"] * 1_000_000 <= entry < exit < info["window"]["toMs"] * 1_000_000,
                    "Public funding evidence does not cover the modeled exposure")
            outcome["cashFlows"] = crossing_cash_flows(entry, exit, by_second, int(atoms))
            if complete_denominator:
                outcome["heldAtoms"] = atoms
        rows.append(outcome)
    payments = [int(flow["modeledPaymentMicros"]) for path in rows for flow in path["cashFlows"] or []]
    return {"schema": "algory-lighter-btc-modeled-holding-funding-v1", "marketId": 1,
            "rawIocSha256": raw_pin, "publicFundingSha256": coverage_pin,
            ("maximumPositionBtc" if complete_denominator else "positionBtc"): "0.015", "paths": rows,
            "summary": {"scheduledPaths": len(rows), "pathsWithResolvedModeledSize": sum(row["cashFlows"] is not None for row in rows),
                        "pathsCrossingFunding": sum(bool(row["cashFlows"]) for row in rows), "credits": sum(n > 0 for n in payments),
                        "debits": sum(n < 0 for n in payments), "zeroMicros": sum(n == 0 for n in payments),
                        "largestDebitMicros": -min([0, *payments]), "largestCreditMicros": max([0, *payments])},
            "authority": {"developmentOnly": True, "accountSettlementVerified": False, "strategyScored": False, "ordersAuthorized": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("raw_ioc", "raw_pin", "coverage", "coverage_pin", "candles", "output"):
        parser.add_argument(key, type=str if key.endswith("_pin") else Path)
    args = parser.parse_args()
    try:
        output = args.output.absolute()
        require(output.resolve() == output, "Redirected public funding study path")
        report = audit(args.raw_ioc, args.raw_pin, args.coverage, args.coverage_pin, args.candles)
        print(canonical({"reportSha256": bind_file(output, report), **report["summary"]}).decode(), end="")
    except (KeyError, OSError, ValueError) as error:
        parser.exit(2, f"{error}\n")
