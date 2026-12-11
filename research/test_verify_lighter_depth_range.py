from unittest import TestCase

from verify_lighter_depth_range import HOUR, LOOKBACK, MILLISECOND_NS, SECOND, STEP, interval_decisions, totals


class ClockCoverageTest(TestCase):
    def test_strictly_earlier_receipts_and_full_hour_denominator(self):
        start = 2 * HOUR
        rows = [(t, t // MILLISECOND_NS - 25, "snapshot" if i == 1 else "update", i - 1, i)
                for i, t in enumerate(range(start, start + HOUR, SECOND), 1)]
        result = interval_decisions(rows, start)
        first = result["decisions"][0]
        self.assertTrue(first["usableClockAndNonce"])
        self.assertEqual(first["endpoints"][0]["receivedNs"], str(start + STEP - LOOKBACK - SECOND))
        self.assertEqual(first["endpoints"][1]["receivedNs"], str(start + STEP - SECOND))
        self.assertEqual(totals([{"state": "available", **result}])["coveredDecisions"], 12)
        self.assertEqual(result["decisions"][-1]["timeMs"], (start + HOUR) // MILLISECOND_NS)

    def test_cannot_connect_feature_endpoints_across_a_snapshot_or_receipt_gap(self):
        start = HOUR
        reset_at = STEP // SECOND - 15
        rows = [(t, t // MILLISECOND_NS - 25, "snapshot" if i in (0, reset_at) else "update", i, i + 1)
                for i, t in enumerate(range(start, start + HOUR, SECOND))]
        decision = interval_decisions(rows, start)["decisions"][0]
        self.assertEqual(decision["reasons"], ["different-snapshot-roots"])
        del rows[reset_at - 3:reset_at + 1]
        broken = interval_decisions(rows, start)["decisions"][0]
        self.assertFalse(broken["usableClockAndNonce"])
        self.assertIn("receipt-gap", broken["reasons"])

    def test_receipt_derived_publication_cannot_create_usable_points(self):
        start = HOUR
        rows = [(t, t // MILLISECOND_NS, "snapshot" if i == 0 else "update", i, i + 1)
                for i, t in enumerate(range(start, start + HOUR, SECOND))]
        result = interval_decisions(rows, start)
        self.assertIn("publication-clock-equals-receipt-throughout", result["issues"])
        self.assertEqual(totals([{"state": "available", **result}])["coveredDecisions"], 0)
