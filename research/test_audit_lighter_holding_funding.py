import unittest
from unittest.mock import patch

from audit_lighter_holding_funding import HOUR, HOUR_NS, audit, crossing_cash_flows


class HoldingFundingTests(unittest.TestCase):
    def test_a_complete_full_denominator_pair_gets_funding_even_above_the_cost_cap(self):
        entry, exit = HOUR_NS - 10_000, HOUR_NS + 10_000
        def leg(receipt):
            return {"status": "filled", "receiptNs": str(receipt), "filledAtoms": "1500"}
        path = {"decisionUs": entry // 1000 - 1, "exitUs": exit // 1000 - 1, "filterDisposition": "removed",
                "status": "complete", "bothWithinBaseCost": False, "buy": leg(entry), "sell": leg(exit)}
        result = {"schema": "algory-lighter-trade-flow-admission-audit-v1", "marketId": 1, "candleSha256": "a",
                  "authority": {"developmentOnly": True, "strategyScored": False}, "decision": {"priceSignals": 1},
                  "days": {"day": {"paths": [path]}}}
        coverage = {"candles": {"sha256": "a"}, "window": {"fromMs": 0, "toMs": 8_000_000}}
        with (patch("audit_lighter_holding_funding.pinned_json", return_value=(result, 100)),
              patch("audit_lighter_holding_funding.read_coverage", return_value=(
                  coverage, [], [{"timestamp": HOUR, "value": "0.01001", "direction": "long"}]))):
            witness = audit(None, None, None, None, None)
        self.assertEqual(witness["summary"]["pathsCrossingFunding"], 1)
        self.assertEqual(witness["paths"][0]["cashFlows"][0]["modeledPaymentMicros"], "-151")

    def test_crossings_follow_receipts_and_floor_signed_micros(self):
        funding = {HOUR: {"value": "0.01001", "direction": "long"}}
        self.assertEqual(crossing_cash_flows(HOUR_NS - 2, HOUR_NS - 1, funding), [])
        debit = crossing_cash_flows(HOUR_NS - 1, HOUR_NS + 1, funding)
        self.assertEqual(debit[0]["modeledPaymentMicros"], "-151")
        funding[HOUR]["direction"] = "short"
        credit = crossing_cash_flows(HOUR_NS - 1, HOUR_NS + 1, funding)
        self.assertEqual(credit[0]["modeledPaymentMicros"], "150")
        funding[HOUR]["direction"] = "long"
        part = crossing_cash_flows(HOUR_NS - 1, HOUR_NS + 1, funding, position_atoms=500)
        self.assertEqual(part[0]["modeledPaymentMicros"], "-51")

    def test_missing_boundary_and_equal_receipt_times_are_not_guessed(self):
        with self.assertRaisesRegex(ValueError, "Missing public funding"):
            crossing_cash_flows(HOUR_NS - 1, HOUR_NS + 1, {})
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            crossing_cash_flows(HOUR_NS, HOUR_NS + 1, {})
