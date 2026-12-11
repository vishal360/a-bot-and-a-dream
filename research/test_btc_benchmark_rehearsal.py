import unittest

from btc_benchmark_rehearsal import report


class BtcBenchmarkRehearsalTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.summary = report()
        cls.rows = {row["case"]: row for row in cls.summary["rows"]}

    def test_detects_a_positive_residual_without_requiring_full_beta(self):
        row = self.rows["rally-with-residual"]
        self.assertEqual(row["fixedMixExcessMicros"], "3600000")
        self.assertLess(int(row["fundedExcessMicros"]), 0)
        self.assertFalse(row["cashAndFundedLowerBoundsPositive"])
        self.assertTrue(row["cashAndFixedMixLowerBoundsPositive"])

    def test_rejects_beta_alone_at_equal_exposure_and_exposes_weight_mismatch(self):
        same = self.rows["rally-with-beta-only"]
        self.assertEqual(same["fixedMixExcessMicros"], "0")
        self.assertFalse(same["cashAndFixedMixLowerBoundsPositive"])
        drift = self.rows["rally-with-exposure-drift"]
        self.assertNotEqual(drift["fixtureExposureBps"], self.summary["fixedBenchmarkExposureBps"])
        self.assertTrue(drift["cashAndFixedMixLowerBoundsPositive"])

    def test_positive_residual_alone_cannot_override_cash_or_sample_floors(self):
        selloff = self.rows["selloff-with-residual"]
        self.assertEqual(selloff["fixedMixExcessMicros"], "3600000")
        self.assertLess(int(selloff["flatExcessMicros"]), 0)
        self.assertFalse(selloff["cashAndFixedMixLowerBoundsPositive"])
        low_cycles = self.rows["residual-with-insufficient-cycles"]
        self.assertEqual(low_cycles["sampleStatus"], "inconclusive")
        self.assertEqual(low_cycles["sampleReasons"], ["minimum-trades"])
        self.assertFalse(low_cycles["cashAndFixedMixLowerBoundsPositive"])
        self.assertFalse(self.summary["scoredTrial"])
        self.assertFalse(self.summary["executionAuthorized"])


if __name__ == "__main__":
    unittest.main()
