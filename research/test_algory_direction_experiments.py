import math
import unittest

from algory_direction_experiments import continuity_sensitivity, false_discovery, poisson_tail, sample_sensitivity


class DirectionExperimentsTest(unittest.TestCase):
    def test_calibration_and_ordering(self):
        self.assertAlmostEqual(poisson_tail(2.0, 1), 1 - math.exp(-2))
        self.assertGreater(poisson_tail(1.0, 30), 0)
        self.assertLess(poisson_tail(2.0, 10), poisson_tail(3.0, 10))
        self.assertLess(poisson_tail(3.0, 10), poisson_tail(3.0, 4))
        for row in continuity_sensitivity():
            self.assertLess(row["zero_break_probability_85h"], row["zero_break_probability_25h"])
        for row in sample_sensitivity():
            self.assertLessEqual(row["idealized_probability_at_least_30"], row["idealized_probability_at_least_10"])

    def test_multiplicity_reference_and_determinism(self):
        independent = false_discovery(12, 0, runs=4_000)
        self.assertEqual(independent, false_discovery(12, 0, runs=4_000))
        self.assertAlmostEqual(independent["any_nominal_pass"], independent["independent_nominal_reference"], delta=0.035)
        self.assertLess(independent["any_bonferroni_pass"], 0.07)
        self.assertLess(independent["development_winner_also_passes_fresh_validation"], 0.05)
        shared = false_discovery(12, 0.6, runs=4_000)
        self.assertLess(shared["any_nominal_pass"], independent["any_nominal_pass"])


if __name__ == "__main__":
    unittest.main()
