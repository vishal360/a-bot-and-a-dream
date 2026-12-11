from fractions import Fraction
import unittest

from screen_lighter_trade_flow_opportunities import STEP_MS, decision, merge_closes, summarize


class TradeFlowOpportunityTests(unittest.TestCase):
    def test_overlapping_warmup_candles_must_agree_exactly(self):
        closes = {1: Fraction("1.1")}
        merge_closes(closes, {1: Fraction("1.10"), 2: Fraction("2")})
        self.assertEqual(closes, {1: Fraction("1.1"), 2: Fraction(2)})
        with self.assertRaisesRegex(ValueError, "disagree"):
            merge_closes(closes, {1: Fraction("1.11")})

    def test_same_control_runs_when_trade_input_is_missing_and_filter_cannot_add_a_signal(self):
        instant = STEP_MS * 20
        closes = {instant - STEP_MS - 1 - i * STEP_MS: Fraction("104" if i == 0 else "100") for i in range(14)}
        row = {"decisionMs": instant, "status": "observed", "receiptAgeNs": "1000",
               "ordinaryTrades": 3, "buyAtoms": "6", "sellAtoms": "4"}
        long = decision(row, closes)
        self.assertEqual(long["tradeFilteredOpportunity"], True)
        missed = decision(dict(row, status="stale-receipt", ordinaryTrades=None, buyAtoms=None, sellAtoms=None), closes)
        self.assertIsNone(missed["tradeFilteredOpportunity"])
        self.assertTrue(missed["priceOpportunity"])
        balanced = decision(dict(row, buyAtoms="4"), closes)
        self.assertFalse(balanced["tradeFilteredOpportunity"])
        veto = decision(row, closes | {instant - STEP_MS - 1: Fraction("100")})
        self.assertFalse(veto["tradeFilteredOpportunity"])
        self.assertEqual(summarize([long, missed, balanced, veto]), {
            "scheduled": 4, "priceInputsMissing": 0, "commonInputs": 3, "priceOpportunities": 3,
            "priceOpportunitiesOnCommonInputs": 2, "priceOpportunitiesWithoutTradeInput": 1,
            "tradeFilteredOpportunities": 1,
        })

    def test_closes_after_the_fixed_lag_never_affect_the_control_and_forged_features_fail(self):
        instant = STEP_MS * 20
        closes = {instant - STEP_MS - 1 - i * STEP_MS: Fraction(100) for i in range(14)}
        row = {"decisionMs": instant, "status": "observed", "receiptAgeNs": "1000",
               "ordinaryTrades": 2, "buyAtoms": "17", "sellAtoms": "2"}
        self.assertEqual(decision(row, closes), decision(row, closes | {instant - 1: Fraction(10_000)}))
        self.assertIsNone(decision(row, {})["tradeFilteredOpportunity"])
        with self.assertRaisesRegex(ValueError, "Unavailable flow"):
            decision(dict(row, status="stale-receipt"), closes)
        with self.assertRaisesRegex(ValueError, "Invalid observed trade"):
            decision(dict(row, receiptAgeNs="5000000001"), closes)
