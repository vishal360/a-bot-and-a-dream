from datetime import datetime, timedelta
import unittest

from audit_lighter_trade_flow_coverage import decision_grid, scheduled_plan, summarize


class TradeFlowCoverageTests(unittest.TestCase):
    def test_scheduled_sampling_has_a_bounded_completed_monthly_scope(self):
        expected = ["2026-09-01", "2026-11-01"]
        self.assertEqual(scheduled_plan(expected)["cases"], [{"date": day} for day in expected])
        for dates in ([], expected[::-1], [expected[0]] * 2, ["2026-09-02"], ["9999-01-01"], ["20260901"]):
            with self.assertRaises(ValueError):
                scheduled_plan(dates)

    def test_grid_covers_one_utc_day_without_importing_the_previous_day(self):
        day = "2026-12-01"
        grid = decision_grid(day)
        self.assertEqual(len(grid), 287)
        self.assertEqual(grid[0]["exitUtc"], day + "T00:05:00+00:00")
        self.assertEqual(grid[-1]["exitUtc"], day + "T23:55:00+00:00")
        self.assertTrue(all(b["exitMs"] - a["exitMs"] == 300_000 for a, b in zip(grid, grid[1:])))
        self.assertEqual(datetime.fromisoformat(grid[0]["exitUtc"]).utcoffset(), timedelta(0))
        self.assertEqual(len(decision_grid("2028-02-29")), 287)

    def test_all_coverage_outcomes_and_empty_history_are_distinguished(self):
        def counts(buy, sell, late, unmatched):
            return {"nativeRegularTrades": buy + sell + late + unmatched,
                    "corroboratedAndReceivedBefore": buy + sell, "corroboratedButReceivedAtOrAfter": late,
                    "unmatchedOrInconsistent": unmatched, "observedAggressorBuyCount": buy,
                    "observedAggressorSellCount": sell}

        cutoffs = [counts(2, 1, 0, 0), counts(1, 0, 2, 0), counts(0, 0, 0, 3), counts(0, 0, 1, 1), counts(0, 0, 0, 0)]
        self.assertEqual(summarize(cutoffs), {
            "decisions": 5, "anyReceivedBefore": 2, "bothSidesReceivedBefore": 1, "complete": 1,
            "onlyLate": 1, "onlyUnmatched": 1, "lateAndUnmatched": 1, "noNativeTrades": 1,
        })
        with self.assertRaisesRegex(ValueError, "do not reconcile"):
            summarize([dict(cutoffs[0], nativeRegularTrades=100)])
