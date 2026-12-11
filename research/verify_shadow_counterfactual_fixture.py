"""Independently replay one synthetic shadow counterfactual receipt offline."""

import argparse
from datetime import datetime, timedelta
import hashlib
import json
from pathlib import Path
import re
import sys


DEFAULT_RECEIPT = (Path(__file__).resolve().parents[1] / "data" /
                   "item66-shadow-counterfactual" / "evidence.json")
CONSUMER = "algory-btc-shadow-veto-consumption-fixture"
NO_MODEL_RULE = {
    "schema": "btc-shadow-fixture-rule-v1",
    "signal": "allow-if-last-two-prices-rise",
    "entry": "first-price-strictly-after-decision",
    "exit": "price-at-frozen-close",
    "rounding": "exact-notional-ceil-cost-per-leg",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def canonical(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"),
                      sort_keys=True).encode("utf-8")


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate JSON field: {key}")
        result[key] = value
    return result


def unsigned(value, field):
    require(isinstance(value, str) and re.fullmatch(r"0|[1-9][0-9]*", value),
            f"{field} must be a canonical unsigned integer string")
    return int(value)


def instant(value):
    require(isinstance(value, str) and re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", value),
        "expected a UTC millisecond timestamp")
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ")


def replay(policy, tape, reserved_at):
    require(policy["schema"] == "btc-shadow-fixture-plan-v1" and tape["schema"] == "btc-shadow-fixture-tape-v1",
            "unsupported fixture policy or tape schema")
    require(policy["synthetic"] is True and tape["synthetic"] is True,
            "policy and price tape must be synthetic")
    decided, closed = instant(tape["decidedAt"]), instant(tape["closedAt"])
    require(instant(policy["frozenAt"]) < decided < closed, "invalid counterfactual window")
    require(type(policy["closeAfterMs"]) is int and policy["closeAfterMs"] == 1000 and
            closed - decided == timedelta(milliseconds=policy["closeAfterMs"]),
            "tape does not end at the frozen close")
    quantity = unsigned(policy["quantityBtcE8"], "quantityBtcE8")
    bps = policy["oneWayCostBps"]
    require(quantity > 0 and type(bps) is int and 0 <= bps <= 10_000,
            "invalid frozen quantity or one-way cost")
    prices = tape["prices"]
    require(isinstance(prices, list) and 4 <= len(prices) <= 512, "empty or invalid price tape")
    previous = entry = entry_at = None
    signal_ticks = []
    for row in prices:
        at = instant(row["at"])
        require(previous is None or previous < at, "price tape is not strictly chronological")
        price = unsigned(row["priceMicros"], "priceMicros")
        require(price > 0, "nonpositive price")
        if at <= decided:
            signal_ticks.append((at, price))
        elif entry is None:
            entry, entry_at = price, row["at"]
        previous = at
    require(entry is not None and entry_at != tape["closedAt"] and previous == closed, "price tape lacks entry or close")
    require(len(signal_ticks) >= 2, "missing signal ticks")
    older, newer = signal_ticks[-2:]
    require(newer[0] < reserved_at, "signal ticks must predate reservation")
    action = "allow" if newer[1] > older[1] else "block"
    notionals = []
    for price_micros in (entry, price):
        notional, remainder = divmod(quantity * price_micros, 100_000_000)
        require(remainder == 0, "notional is not an exact number of quote micros")
        notionals.append(notional)
    buy, sell = notionals
    buy_cost, sell_cost = ((amount * bps + 9_999) // 10_000 for amount in notionals)
    return {
        "entryAt": entry_at, "action": action,
        "entryNotionalMicros": str(buy), "exitNotionalMicros": str(sell),
        "entryCostMicros": str(buy_cost), "exitCostMicros": str(sell_cost),
        "afterCostPnlMicros": str(sell - buy - buy_cost - sell_cost),
    }


def check_report(report, protocol, row, pnl):
    require(report["schema"] == "algory-btc-shadow-veto-report-v2" and
            report["protocolSha256"] == digest(protocol), "wrong comparator protocol")
    require(instant(row["closedAt"]) <= instant(row["counterfactualRecordedAt"]) <= instant(report["asOf"]),
            "invalid counterfactual recording time")
    require(report["graphCausalityVerified"] is False and
            report["modelCostEvidence"] == "declared-pair-attempts-checked-against-sealed-ledger",
            "unexpected comparator evidence claims")
    require(report["status"] == "descriptive-only" and report["reasons"] == [],
            "expected a completed descriptive comparison")
    counts = {"pairs": 1, "disagreements": 1, "unavailable": 0, "missingOutcomes": 0,
              "missingCosts": 0, "foregoneWinners": int(pnl > 0), "avoidedLosers": int(pnl < 0)}
    require(canonical(report["counts"]) == canonical(counts),
            "comparator counts differ from signed replay")
    cost = unsigned(row["modelCostMicros"], "modelCostMicros")
    require(report["economics"] == {
        "deterministicPnlMicros": str(pnl), "modelPnlBeforeProviderCostMicros": "0",
        "modelCostMicros": str(cost), "incrementalNetPnlMicros": str(-pnl - cost),
        "foregoneProfitMicros": str(max(pnl, 0)), "avoidedLossMicros": str(max(-pnl, 0)),
    }, "comparator economics differ from replay")
    require(canonical(report["authority"]) == canonical(
        {"paperActivation": False, "liveExecution": False, "promotion": False}),
        "unexpected comparator authority")
    require(report["reportSha256"] == digest({k: v for k, v in report.items() if k != "reportSha256"}),
            "comparator report digest mismatch")


def match_fields(actual, expected, label):
    for key, value in expected.items():
        require(canonical(actual[key]) == canonical(value), f"{label}.{key} mismatch")


def check_delivery(receipt, decision):
    transport = receipt["transport"]
    wire = receipt["responseWire"]
    response_pin = hashlib.sha256(wire.encode("utf-8")).hexdigest()
    require(json.loads(wire, object_pairs_hook=unique_keys) == {"action": decision["model"]},
            "decision does not match the consumed response")
    match_fields(transport, {"schema": CONSUMER + "-transport-v1", "pairSha256": decision["pairSha256"],
                             "reservationId": decision["reservationId"], "reservedAt": decision["reservedAt"]},
                 "transport")
    require(response_pin == transport["delivery"]["responseSha256"] == decision["consumedResponseSha256"]
            and digest(transport) == decision["transportSha256"], "consumer evidence digest mismatch")
    delay = transport["delivery"]["delayMs"]
    observed = instant(decision["observedCompletedAt"]) - instant(decision["reservedAt"])
    require(type(delay) is int and delay == observed // timedelta(milliseconds=1), "delivery delay mismatch")


def check_charge(receipt, protocol, decision, row):
    usage = receipt["usageReceipt"]
    usage_pin = digest({k: v for k, v in usage.items() if k != "sha256"})
    require(row["usageReceiptSha256"] == usage["sha256"] == usage_pin, "usage receipt digest mismatch")
    match_fields(usage, {"schema": "algory-shadow-model-cost-receipt-v1", "currency": "USD",
                         "unpriced": 0, "billedCostVerified": False}, "usageReceipt")
    model_policy = protocol["modelCostPolicy"]
    match_fields(usage["scope"], {"role": model_policy["role"], "from": protocol["frozenAt"],
                                  "to": decision["decidedAt"]}, "usageReceipt.scope")
    require(re.fullmatch(r"[0-9a-f]{64}", usage["scope"]["snapshotSha256"]), "invalid ledger snapshot pin")
    require(isinstance(usage["attempts"], list) and len(usage["attempts"]) == 1, "expected one charged attempt")
    attempt = usage["attempts"][0]
    match_fields(attempt, {"id": decision["reservationId"], "createdAt": decision["reservedAt"],
                           "outcome": "response"}, "usageReceipt.attempts[0]")
    tokens, rates = attempt["usage"], attempt["rate"]
    require(all(type(n) is int and n >= 0 for n in (*tokens.values(), *rates.values())) and
            tokens["cached"] <= tokens["prompt"], "invalid token usage or rates")
    weighted = ((tokens["prompt"] - tokens["cached"]) * rates["inputMicrosPerMillion"]
                + tokens["cached"] * rates["cachedMicrosPerMillion"]
                + (tokens["output"] + tokens["thoughts"]) * rates["outputMicrosPerMillion"])
    estimated = (weighted + 999_999) // 1_000_000
    require(attempt["estimatedMicros"] == estimated and usage["costMicros"] == str(estimated),
            "provider estimate differs from token usage")
    numerator = unsigned(model_policy["quoteNumerator"], "quoteNumerator")
    denominator = unsigned(model_policy["quoteDenominator"], "quoteDenominator")
    require(numerator > 0 and denominator > 0, "invalid quote conversion")
    require(row["modelCostMicros"] == str((estimated * numerator + denominator - 1) // denominator),
            "provider cost differs from comparison")
    expected_link = {"pairId": decision["pairId"], "decidedAt": decision["decidedAt"],
                     "deterministic": row["deterministic"], "model": row["model"],
                     "modelRecordedAt": row["modelRecordedAt"], "attemptIds": [attempt["id"]]}
    require(receipt["links"] == {"schema": "algory-shadow-decision-links-v1",
                                 "protocolSha256": digest(protocol), "links": [expected_link]},
            "decision links differ from the charged attempt")
    require(digest(receipt["links"]) == receipt["report"]["decisionLinksSha256"], "decision links digest mismatch")


def verify(path):
    receipt = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
    protocol, policy, pair = receipt["protocol"], receipt["policy"], receipt["pair"]
    decision, tape, outcome = receipt["decision"], receipt["tape"], receipt["outcome"]
    report, comparison = receipt["report"], receipt["comparison"]
    protocol_pin = digest(protocol)

    require(receipt["fixtureOnly"] is True and receipt["noModelRule"] == NO_MODEL_RULE and
            receipt["protocolSha256"] == protocol_pin, "fixture rule or protocol mismatch")
    match_fields(protocol, {
        "candidateSha256": digest(NO_MODEL_RULE), "evaluatorPlanSha256": digest(policy),
        "frozenAt": policy["frozenAt"],
    }, "protocol")
    require(protocol["modelCostPolicy"]["usageBinding"] == "pinned-pair-attempts-v1",
            "missing v2 model-cost binding")
    for field in ("minimumPairs", "minimumDisagreements"):
        require(type(protocol[field]) is int and protocol[field] == 1, f"unexpected protocol.{field}")

    match_fields(pair, {"schema": CONSUMER + "-pair-v1", "protocolSha256": protocol_pin,
                        "decidedAt": tape["decidedAt"], "pairId": tape["pairId"]}, "pair")
    identity = {"protocolSha256": protocol_pin, "pairId": pair["pairId"], "decidedAt": pair["decidedAt"],
                "pairSha256": digest(pair)}
    match_fields(decision, {**identity, "schema": CONSUMER + "-record-v1", "scope": "fixture-only",
                            "deterministic": pair["deterministic"], "effectiveAction": "block",
                            "model": "block"}, "decision")
    reserved_at = instant(decision["reservedAt"])
    require(instant(policy["frozenAt"]) < reserved_at <= instant(decision["observedCompletedAt"])
            <= instant(decision["decidedAt"]), "consumer decision timing mismatch")
    check_delivery(receipt, decision)

    replayed = replay(policy, tape, reserved_at)
    require(replayed["action"] == pair["deterministic"] == "allow", "no-model signal mismatch")
    match_fields(outcome, {**identity, **replayed, "schema": "btc-shadow-fixture-outcome-v1",
                           "decisionSha256": digest(decision), "tapeSha256": digest(tape),
                           "closedAt": tape["closedAt"]}, "outcome")

    match_fields(comparison, {"schema": "algory-btc-shadow-veto-v2", "protocol": protocol}, "comparison")
    require(isinstance(comparison["pairs"], list) and len(comparison["pairs"]) == 1,
            "expected one comparator pair")
    row = comparison["pairs"][0]
    match_fields(row, {"id": pair["pairId"], "decidedAt": pair["decidedAt"], "closedAt": tape["closedAt"],
                       "counterfactualRecordedAt": tape["closedAt"],
                       "modelRecordedAt": decision["observedCompletedAt"], "model": decision["model"],
                       "deterministic": pair["deterministic"], "counterfactualSha256": digest(outcome),
                       "afterCostPnlMicros": replayed["afterCostPnlMicros"]}, "comparison.pairs[0]")
    check_charge(receipt, protocol, decision, row)
    require(report["normalizedInputSha256"] == digest(comparison), "report input digest mismatch")
    check_report(report, protocol, row, int(replayed["afterCostPnlMicros"]))
    substituted = str(int(replayed["afterCostPnlMicros"]) + 1)
    changed = {**outcome, "afterCostPnlMicros": substituted}
    changed_row = {**row, "afterCostPnlMicros": substituted, "counterfactualSha256": digest(changed)}
    require(receipt["tamperedOutcome"] == changed and
            receipt["tamperedComparison"] == {**comparison, "pairs": [changed_row]} and
            receipt["refusal"] == "Shadow outcome differs from price replay",
            "missing or inconsistent one-micro substitution evidence")
    return {"verified": True, "pairId": pair["pairId"], "afterCostPnlMicros": replayed["afterCostPnlMicros"],
            "foregoneWinners": report["counts"]["foregoneWinners"], "avoidedLosers": report["counts"]["avoidedLosers"],
            "modelCostMicros": row["modelCostMicros"], "incrementalNetPnlMicros": report["economics"]["incrementalNetPnlMicros"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", nargs="?", type=Path, default=DEFAULT_RECEIPT)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.receipt), sort_keys=True))
    except (OSError, ValueError, TypeError, KeyError) as error:
        sys.exit(f"verification failed: {error}")
