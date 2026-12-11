import unittest
from fractions import Fraction
from unittest.mock import patch

from audit_lighter_trade_flow_admission import DAY_US, HOLD_US, STEP_US, assessment, day_ms, interval_ceiling, lane_chronology, price_denominator, resolve_path


def path(at, status="complete", filter_disposition="kept", bounded=True):
    return {"decisionUs": at, "exitUs": at + HOLD_US, "status": status, "filterDisposition": filter_disposition,
            "bothWithinBaseCost": bounded}


class TradeFlowAdmissionTests(unittest.TestCase):
    def test_price_denominator_retains_all_signals_even_when_flow_is_unknown(self):
        day = "2026-06-01"
        start = day_ms(day) * 1000
        rows = [{"timeUs": at, "exitTimeUs": at + HOLD_US, "priceOpportunity": False, "filteredOpportunity": False}
                for at in range(start + STEP_US, start + DAY_US, STEP_US)]
        rows[1].update(priceOpportunity=None, filteredOpportunity=None)
        rows[2].update(priceOpportunity=True, filteredOpportunity=None)
        rows[3].update(priceOpportunity=True, filteredOpportunity=False)
        rows[4].update(priceOpportunity=True, filteredOpportunity=True)
        study = {"days": {day: {"decisions": rows}}}
        signals, count = price_denominator(study, day)
        self.assertEqual(sum(count.values()), 287)
        self.assertEqual([row["filterDisposition"] for row in signals], ["trade-input-missing", "removed", "kept"])
        rows.pop(0)
        with self.assertRaisesRegex(ValueError, "omitted"):
            price_denominator(study, day)

    def test_future_exit_failure_does_not_create_space_before_the_exit_deadline(self):
        start = STEP_US
        rows = [path(start, "exit-unverified", bounded=False), path(start + STEP_US),
                path(start + HOLD_US), path(start + HOLD_US + STEP_US)]
        states = [row["status"] for row in lane_chronology(rows, candidate=True)["decisions"]]
        self.assertEqual(states, ["exit-unverified", "occupied-at-cutoff", "occupied-at-cutoff", "unresolved-earlier-intent"])
        self.assertEqual(interval_ceiling([row for row in rows if row["bothWithinBaseCost"]]), 1)

    def test_cost_cap_is_posthoc_and_an_unknown_feature_does_not_disappear(self):
        rows = [path(STEP_US, bounded=False), path(2 * STEP_US), path(8 * STEP_US, filter_disposition="trade-input-missing"),
                path(9 * STEP_US)]
        candidate = lane_chronology(rows, candidate=True)
        price = lane_chronology(rows, candidate=False)
        self.assertEqual(candidate["counts"], {"complete": 1, "occupied-at-cutoff": 1, "trade-input-unknown": 1,
                                             "unresolved-earlier-intent": 1})
        self.assertEqual(price["counts"], {"complete": 2, "occupied-at-cutoff": 2})
        result = assessment({"2026-06-01": {"paths": rows, "candidate": candidate, "priceControl": price}})
        self.assertEqual(result["disposition"], "park-before-scoring")
        self.assertIn("unresolved-causal-intents", result["blockers"])

    def test_unavailable_cross_day_exit_and_split_root_retain_the_modeled_buy(self):
        row = path(STEP_US)
        buy = {"status": "filled", "root": 1, "withinBaseCost": True}
        with patch("audit_lighter_trade_flow_admission.probe_row", return_value=buy) as call:
            outcome = resolve_path(row, {}, {}, {}, {}, row["exitUs"] * 1_000)
        self.assertEqual(outcome["status"], "exit-outside-archive")
        self.assertEqual(outcome["buy"], buy)
        self.assertEqual(call.call_count, 1)
        with patch("audit_lighter_trade_flow_admission.probe_row", side_effect=[buy, dict(buy, root=2)]):
            split = resolve_path(row, {}, {}, {}, {}, row["exitUs"] * 1_000 + 5_000_000_000)
        self.assertEqual(split["status"], "holding-root-broken")
        self.assertFalse(split["bothWithinBaseCost"])

    def test_partial_exit_requests_the_observed_inventory_and_does_not_count_as_a_full_cycle(self):
        row = path(STEP_US)
        hold_stop_ns = (row["exitUs"] + 3_000_000) * 1_000
        buy = {"status": "partial", "root": 1, "filledAtoms": "101"}
        sell = {"status": "filled", "root": 1, "filledAtoms": "101"}
        minimums = (Fraction("0.00007"), Fraction(10))
        with patch("audit_lighter_trade_flow_admission.probe_row", side_effect=[buy, sell]) as call:
            result = resolve_path(row, {}, {}, {}, {}, hold_stop_ns, minimums)
        self.assertEqual(call.call_args.kwargs["quantity"], "0.00101")
        self.assertEqual(result["status"], "partial-closed")
        self.assertFalse(result["bothWithinBaseCost"])
        self.assertEqual(lane_chronology([result, path(2 * STEP_US)], True)["counts"],
                         {"partial-closed": 1, "occupied-at-cutoff": 1})
        with patch("audit_lighter_trade_flow_admission.probe_row", side_effect=[buy, {"status": "below-model-minimum"}]):
            failed = resolve_path(row, {}, {}, {}, {}, hold_stop_ns, minimums)
        self.assertEqual(failed["status"], "exit-below-model-minimum")
        self.assertEqual(lane_chronology([failed], True)["unresolvedFromUs"], row["decisionUs"])
