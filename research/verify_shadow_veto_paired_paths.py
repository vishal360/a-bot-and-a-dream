"""Verify the frozen two-path shadow veto fixture and recompute its v2 report."""

import argparse
import json
from pathlib import Path
import re
import sys

if __package__:
    from . import verify_shadow_counterfactual_fixture as single
else:
    import verify_shadow_counterfactual_fixture as single


DEFAULT_RECEIPT = (Path(__file__).resolve().parents[1] / "data" /
                   "item66-shadow-veto-paired-paths" / "evidence.json")

# Committed separately from the receipt: protocol, loss tape, then winner tape.
FROZEN_PATHS_SHA256 = "c610d2332bb0d8672052bebf8811ccf11ba6e675708d600e3c55fa5bd6d7e57b"

digest, require, instant = single.digest, single.require, single.instant


def exact(actual, expected, label):
    require(single.canonical(actual) == single.canonical(expected), f"{label} mismatch")


def check_charge(usage, decision, protocol, charge_from):
    policy = protocol["modelCostPolicy"]
    body = {key: value for key, value in usage.items() if key != "sha256"}
    require(usage["sha256"] == digest(body), "usage receipt digest mismatch")
    single.match_fields(usage, {
        "schema": "algory-shadow-model-cost-receipt-v1", "currency": "USD",
        "unpriced": 0, "billedCostVerified": False,
    }, "usageReceipt")
    scope = usage["scope"]
    require(re.fullmatch(r"[0-9a-f]{64}", scope["snapshotSha256"]), "invalid ledger snapshot pin")
    exact(scope, {"role": policy["role"], "from": charge_from, "to": decision["decidedAt"],
                  "snapshotSha256": scope["snapshotSha256"]}, "usage scope")
    attempts = usage["attempts"]
    require(isinstance(attempts, list) and len(attempts) == 1, "expected one charged attempt")
    attempt = attempts[0]
    single.match_fields(attempt, {"id": decision["reservationId"], "createdAt": decision["reservedAt"],
                                  "outcome": "response"}, "charged attempt")
    tokens, rates = attempt["usage"], attempt["rate"]
    require(all(type(n) is int and n >= 0 for n in (*tokens.values(), *rates.values()))
            and tokens["cached"] <= tokens["prompt"], "invalid usage or rates")
    weighted = ((tokens["prompt"] - tokens["cached"]) * rates["inputMicrosPerMillion"]
                + tokens["cached"] * rates["cachedMicrosPerMillion"]
                + (tokens["output"] + tokens["thoughts"]) * rates["outputMicrosPerMillion"])
    estimate = (weighted + 999_999) // 1_000_000
    exact(attempt["estimatedMicros"], estimate, "token cost")
    require(usage["costMicros"] == str(estimate), "usage total differs from token cost")
    numerator, denominator = (single.unsigned(policy[key], key)
                              for key in ("quoteNumerator", "quoteDenominator"))
    require(numerator > 0 and denominator > 0, "invalid quote conversion")
    return (estimate * numerator + denominator - 1) // denominator


def check_path(path, policy, protocol, charge_from, previous_close, as_of):
    pair, tape, decision = path["pair"], path["tape"], path["decision"]
    pair_id, decided_at, closed_at = tape["pairId"], tape["decidedAt"], tape["closedAt"]
    identity = {"pairId": pair_id, "decidedAt": decided_at, "protocolSha256": digest(protocol)}
    exact(pair, {**identity, "schema": single.CONSUMER + "-pair-v1", "deterministic": "allow"}, "pair")
    identity["pairSha256"] = digest(pair)
    transport = path["transport"]
    exact(transport, {"schema": single.CONSUMER + "-transport-v1", "pairSha256": digest(pair),
                      "reservationId": decision["reservationId"], "reservedAt": decision["reservedAt"],
                      "delivery": {"delayMs": transport["delivery"]["delayMs"],
                                   "responseSha256": decision["consumedResponseSha256"]}}, "transport")
    exact(decision, {**identity, "schema": single.CONSUMER + "-record-v1",
                     "scope": "fixture-only", "deterministic": "allow", "effectiveAction": "block",
                     "model": "block", "reservationId": transport["reservationId"],
                     "reservedAt": transport["reservedAt"], "transportSha256": digest(transport),
                     "consumedResponseSha256": transport["delivery"]["responseSha256"],
                     "observedCompletedAt": decision["observedCompletedAt"]}, "decision")
    attempt_id = decision["reservationId"]
    require(re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", attempt_id),
            "invalid reservation id")
    reserved = instant(decision["reservedAt"])
    require(instant(previous_close) <= instant(decided_at) < instant(closed_at) <= as_of,
            "overlapping or out-of-scope price path")
    require(instant(protocol["frozenAt"]) < reserved and instant(charge_from) <= reserved < instant(decided_at)
            and reserved <= instant(decision["observedCompletedAt"]) <= instant(decided_at),
            "out-of-scope reservation or delivery")
    single.check_delivery(path, decision)
    replayed = single.replay(policy, tape, reserved)
    require(replayed["action"] == pair["deterministic"], "no-model signal mismatch")
    outcome = {**identity, **replayed, "schema": "btc-shadow-fixture-outcome-v1",
               "decisionSha256": digest(decision), "tapeSha256": digest(tape), "closedAt": closed_at}
    exact(path["outcome"], outcome, "replayed outcome")
    usage = path["usageReceipt"]
    cost = check_charge(usage, decision, protocol, charge_from)
    actions = {"deterministic": replayed["action"], "model": decision["model"],
               "modelRecordedAt": decision["observedCompletedAt"]}
    row = {**actions, "id": pair_id, "decidedAt": decided_at, "closedAt": closed_at,
           "counterfactualRecordedAt": closed_at, "afterCostPnlMicros": replayed["afterCostPnlMicros"],
           "counterfactualSha256": digest(outcome), "usageReceiptSha256": usage["sha256"],
           "modelCostMicros": str(cost)}
    link = {**actions, "pairId": pair_id, "decidedAt": decided_at, "attemptIds": [attempt_id]}
    return row, link


def verify(path, expected_frozen_paths_sha256=FROZEN_PATHS_SHA256):
    receipt = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=single.unique_keys)
    require(receipt["schema"] == "btc-shadow-paired-paths-fixture-v1", "unsupported receipt schema")
    protocol, policy, paths = receipt["protocol"], receipt["policy"], receipt["decisions"]
    protocol_pin = digest(protocol)
    require(isinstance(paths, list) and len(paths) == 2, "expected both frozen decisions")
    frozen = {"protocolSha256": protocol_pin, "tapeSha256": [digest(item["tape"]) for item in paths]}
    exact(receipt["frozenPaths"], frozen, "ordered frozen paths")
    require(digest(frozen) == receipt["frozenPathsSha256"] == expected_frozen_paths_sha256,
            "frozen paths differ from the independent pin")
    require(receipt["protocolSha256"] == protocol_pin, "protocol digest mismatch")
    exact(receipt["noModelRule"], single.NO_MODEL_RULE, "frozen no-model rule")
    single.match_fields(protocol, {"candidateSha256": digest(single.NO_MODEL_RULE),
                                   "evaluatorPlanSha256": digest(policy), "frozenAt": policy["frozenAt"]},
                        "protocol")
    require(protocol["modelCostPolicy"]["usageBinding"] == "pinned-pair-attempts-v1", "missing cost binding")
    for key in ("minimumPairs", "minimumDisagreements"):
        require(type(protocol[key]) is int and 1 <= protocol[key] <= 2, f"unexpected protocol.{key}")

    report = receipt["report"]
    as_of = instant(report["asOf"])
    rows, links = [], []
    charge_from = previous_close = protocol["frozenAt"]
    for item in paths:
        row, link = check_path(item, policy, protocol, charge_from, previous_close, as_of)
        rows.append(row)
        links.append(link)
        charge_from, previous_close = row["decidedAt"], row["closedAt"]
    require(len({row["id"] for row in rows}) == 2, "duplicate pair id")
    require(len({link["attemptIds"][0] for link in links}) == 2, "reused reservation")
    require(len({row["usageReceiptSha256"] for row in rows}) == 2, "reused usage receipt")
    require(len({item["usageReceipt"]["scope"]["snapshotSha256"] for item in paths}) == 1,
            "charges use different ledger snapshots")
    if expected_frozen_paths_sha256 == FROZEN_PATHS_SHA256:
        exact([row["modelCostMicros"] for row in rows], ["2", "5"], "fixture attempt charges")
    comparison = {"schema": "algory-btc-shadow-veto-v2", "protocol": protocol, "pairs": rows}
    link_body = {"schema": "algory-shadow-decision-links-v1", "protocolSha256": protocol_pin, "links": links}
    exact(receipt["comparison"], comparison, "comparison")
    exact(receipt["links"], link_body, "decision links")

    pnls = [int(row["afterCostPnlMicros"]) for row in rows]
    winners, losers = [p for p in pnls if p > 0], [p for p in pnls if p < 0]
    require(len(winners) == len(losers) == 1, "expected one foregone winner and one avoided loser")
    total_cost = sum(int(row["modelCostMicros"]) for row in rows)
    counts = {"pairs": len(rows), "disagreements": sum(r["model"] != r["deterministic"] for r in rows),
              "unavailable": 0, "missingOutcomes": 0, "missingCosts": 0,
              "foregoneWinners": len(winners), "avoidedLosers": len(losers)}
    economics = {"deterministicPnlMicros": str(sum(pnls)), "modelPnlBeforeProviderCostMicros": "0",
                 "modelCostMicros": str(total_cost), "incrementalNetPnlMicros": str(-sum(pnls) - total_cost),
                 "foregoneProfitMicros": str(sum(winners)), "avoidedLossMicros": str(-sum(losers))}
    body = {"schema": "algory-btc-shadow-veto-report-v2", "asOf": report["asOf"],
            "protocolSha256": protocol_pin, "normalizedInputSha256": digest(comparison),
            "decisionLinksSha256": digest(link_body), "graphCausalityVerified": False,
            "modelCostEvidence": "declared-pair-attempts-checked-against-sealed-ledger",
            "status": "descriptive-only", "reasons": [], "counts": counts, "economics": economics,
            "authority": {"paperActivation": False, "liveExecution": False, "promotion": False}}
    exact(report, {**body, "reportSha256": digest(body)}, "combined report")
    exact(receipt["refusals"], {
        "erasedWinner": "Shadow outcome differs from price replay",
        "omittedSecondCost": f"Shadow model cost differs from sealed ledger for {rows[1]['id']}",
        "substitutedTape": "Fixture tapes differ from the ordered frozen paths",
    }, "recorded refusal evidence")
    return {"verified": True, "counts": counts, "economics": economics}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", nargs="?", type=Path, default=DEFAULT_RECEIPT)
    parser.add_argument("--expected-frozen-paths-sha256", default=FROZEN_PATHS_SHA256,
                        help="independently known freeze digest (defaults to the published fixture pin)")
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.receipt, args.expected_frozen_paths_sha256), sort_keys=True))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        sys.exit(f"verification failed: {error}")
