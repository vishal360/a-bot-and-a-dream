"""End-to-end checks of paired shadow PnL using the file comparator and real worker."""
from copy import deepcopy
import unittest

import numpy as np
from arch.bootstrap import StationaryBootstrap

from item66_shadow_uncertainty import assess, comparator, fixture


PLAN = {
    "schema": "btc-shadow-uncertainty-fixture-v1",
    "synthetic": True,
    "capitalMicros": 1048576,
    "periodMs": 3600000,
    "frozenAt": "2026-01-01T00:00:00.000Z",
    "minimumPairs": 16,
    "minimumDisagreements": 4,
    "bootstrap": {
        "confidenceBps": 9500, "meanBlockPeriods": 3, "replications": 1000,
        "seed": 6601, "minimumPeriods": 16, "minimumTrades": 4,
    },
}
DIFFERENCES = [8, 8, -4, -4] * 4


class ShadowUncertaintyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.plan, pairs = fixture()
        cls.pairs = pairs[:16]
        cls.report = comparator(cls.plan, cls.pairs)
        cls.result = assess(cls.plan, cls.pairs, cls.report)

    def test_frozen_series_and_independent_stationary_interval(self):
        self.assertEqual(self.plan, PLAN)
        self.assertEqual(self.report["schema"], "algory-btc-shadow-veto-report-v1")
        self.assertEqual(self.report["economics"]["incrementalNetPnlMicros"], "32")
        self.assertEqual(self.result["status"], "estimated")
        self.assertEqual(self.result["reasons"], [])
        self.assertEqual(self.result["totalDifferenceMicros"], "32")
        series = self.result["series"]
        self.assertEqual([row["pairId"] for row in series], [pair["id"] for pair in self.pairs])
        self.assertEqual([row["differenceMicros"] for row in series], list(map(str, DIFFERENCES)))
        for row, pair in zip(series, self.pairs):
            with self.subTest(pair=pair["id"]):
                pnl = int(pair["afterCostPnlMicros"])
                model = pair["deterministic"] if pair["model"] == "unavailable" else pair["model"]
                deterministic = pnl if pair["deterministic"] == "allow" else 0
                shadow = (pnl if model == "allow" else 0) - int(pair["modelCostMicros"])
                self.assertEqual(row["deterministicMicros"], str(deterministic))
                self.assertEqual(row["shadowNetMicros"], str(shadow))
                self.assertEqual(row["differenceMicros"], str(shadow - deterministic))

        # Resample the raw differences directly, independently of equity path construction.
        bootstrap = StationaryBootstrap(3, np.array(DIFFERENCES), seed=6601)
        means = [sample.mean() for (sample,), _ in bootstrap.bootstrap(1000)]
        lower, upper = np.percentile(means, [2.5, 97.5])
        self.assertLess(lower, upper)
        interval = self.result["intervalMicrosPerPair"]
        self.assertEqual({key: float(interval[key]) for key in ("mean", "lower", "upper")},
                         {"mean": 2.0, "lower": lower, "upper": upper})

    def test_unpairing_changes_interval_even_with_identical_marginals_and_mean(self):
        # Deliberately assign each model result to the next baseline decision.
        # No lane totals or marginal observations change. Only the pairing is wrong.
        series = self.result["series"]
        baseline = np.array([int(row["deterministicMicros"]) for row in series])
        shadow = np.array([int(row["shadowNetMicros"]) for row in series])
        mispaired = np.roll(shadow, 1) - baseline
        self.assertEqual(mispaired.sum(), sum(DIFFERENCES))
        bootstrap = StationaryBootstrap(3, mispaired, seed=6601)
        means = [sample.mean() for (sample,), _ in bootstrap.bootstrap(1000)]
        lower, upper = np.percentile(means, [2.5, 97.5])
        interval = self.result["intervalMicrosPerPair"]
        self.assertLess(lower, interval["lower"])
        self.assertGreater(upper, interval["upper"])

    def test_missing_hour_is_not_compressed_into_adjacent_pairs(self):
        pairs = self.pairs[:5] + self.pairs[6:]
        report = comparator(self.plan, pairs)
        with self.assertRaisesRegex(ValueError, "grid period"):
            assess(self.plan, pairs, report)

    def test_repeatable(self):
        plan, pairs = fixture()
        report = comparator(plan, pairs[:16])
        self.assertEqual(report, self.report)
        self.assertEqual(assess(plan, pairs[:16], report), self.result)

    def test_common_shocks_cancel_in_paired_interval(self):
        pairs = deepcopy(self.pairs)
        for index, row in enumerate(pairs):
            if row["deterministic"] == "allow" and row["model"] in ("allow", "unavailable"):
                row["afterCostPnlMicros"] = str(int(row["afterCostPnlMicros"]) + 997 * (index + 1))
        report = comparator(self.plan, pairs)
        before, after = self.report["economics"], report["economics"]
        shift = int(after["deterministicPnlMicros"]) - int(before["deterministicPnlMicros"])
        self.assertGreater(shift, 0)
        self.assertEqual(int(after["modelPnlBeforeProviderCostMicros"]) -
                         int(before["modelPnlBeforeProviderCostMicros"]), shift)
        result = assess(self.plan, pairs, report)
        self.assertEqual(result["status"], "estimated")
        self.assertEqual([row["differenceMicros"] for row in result["series"]], list(map(str, DIFFERENCES)))
        self.assertEqual(result["totalDifferenceMicros"], "32")
        self.assertEqual(result["intervalMicrosPerPair"], self.result["intervalMicrosPerPair"])

    def test_identity_swap_cannot_reuse_report_with_equal_totals(self):
        pairs = deepcopy(self.pairs)
        pairs[0]["id"], pairs[2]["id"] = pairs[2]["id"], pairs[0]["id"]
        fresh = comparator(self.plan, pairs)
        self.assertEqual(fresh["counts"], self.report["counts"])
        self.assertEqual(fresh["economics"], self.report["economics"])
        self.assertNotEqual(fresh["normalizedInputSha256"], self.report["normalizedInputSha256"])
        with self.assertRaisesRegex(ValueError, "pin mismatch"):
            assess(self.plan, pairs, self.report)

    def test_fifteen_pair_prefix(self):
        pairs = self.pairs[:15]
        result = assess(self.plan, pairs, comparator(self.plan, pairs))
        self.assertEqual(result["status"], "insufficient-evidence")
        self.assertTrue(result["reasons"])
        self.assertIsNone(result["intervalMicrosPerPair"])

    def test_missing_cost_or_counterfactual(self):
        cases = [
            ("missing-model-costs", ("modelCostMicros", "usageReceiptSha256")),
            ("missing-counterfactuals", ("afterCostPnlMicros", "counterfactualRecordedAt",
                                         "counterfactualSha256")),
        ]
        for reason, fields in cases:
            with self.subTest(reason=reason):
                pairs = deepcopy(self.pairs)
                for field in fields:
                    pairs[0][field] = None
                report = comparator(self.plan, pairs)
                self.assertIn(reason, report["reasons"])
                self.assertIsNone(report["economics"])
                result = assess(self.plan, pairs, report)
                self.assertEqual(result["status"], "unmeasurable")
                self.assertTrue(result["reasons"])
                self.assertIsNone(result["totalDifferenceMicros"])
                self.assertIsNone(result["intervalMicrosPerPair"])
                row = result["series"][0]
                self.assertEqual(row["pairId"], pairs[0]["id"])
                self.assertIsNone(row["shadowNetMicros"])
                self.assertIsNone(row["differenceMicros"])
                self.assertEqual(row["deterministicMicros"], pairs[0]["afterCostPnlMicros"])


if __name__ == "__main__":
    unittest.main()
