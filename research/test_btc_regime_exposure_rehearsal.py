import unittest

from btc_regime_exposure_rehearsal import report, schedule


class BtcRegimeExposureTest(unittest.TestCase):
    def test_exposure_is_set_by_interval_start_even_when_the_return_sign_flips(self):
        rows = list(schedule())
        self.assertEqual(len(rows), 720)
        for hour, (regime, candidate, control, change) in enumerate(rows):
            first_half = hour % 24 < 12
            self.assertEqual(regime, "first-half" if first_half else "second-half")
            self.assertEqual(candidate, 5000 if first_half else 0)
            self.assertEqual(control, candidate)
            self.assertEqual(change % 4, 0)  # all scaled increments are exact
        for label in ("first-half", "second-half"):
            changes = [change for regime, _, _, change in rows if regime == label]
            self.assertLess(min(changes), 0)
            self.assertGreater(max(changes), 0)

    def test_fixed_benchmark_passes_on_conditional_exposure_alone(self):
        summary = report()
        self.assertEqual(summary["meanExposureBps"], {"candidate": 2500, "fixed": 2500, "conditional": 2500})
        fixed = summary["comparisons"]["fixed"]
        conditional = summary["comparisons"]["conditional"]
        for row in (fixed, conditional):
            self.assertEqual((row["status"], row["periods"], row["closedRoundTrips"]), ("estimated", 720, 30))
            self.assertEqual(row["excessMicros"]["flat"], "7200000")
        self.assertEqual(fixed["bootstrap"], conditional["bootstrap"])
        self.assertEqual(fixed["intervals"]["flat"], conditional["intervals"]["flat"])
        self.assertEqual(fixed["inputSha256"], "b81228208bd49b954459da58d539ff1badd882fff0c9d58b257c6800c9ab5134")
        self.assertEqual(conditional["inputSha256"], "c37ac2d9854f9529de2571b8324654088252bc64c4ee056c9d87108c17d00710")
        self.assertEqual(fixed["excessMicros"]["fundedHold"], "5760000")
        self.assertTrue(fixed["bothLowerBoundsPositive"])
        self.assertEqual(conditional["excessMicros"]["fundedHold"], "0")
        self.assertEqual(conditional["intervals"]["fundedHold"], {"mean": 0, "lower": 0, "upper": 0})
        self.assertFalse(conditional["bothLowerBoundsPositive"])


if __name__ == "__main__":
    unittest.main()
