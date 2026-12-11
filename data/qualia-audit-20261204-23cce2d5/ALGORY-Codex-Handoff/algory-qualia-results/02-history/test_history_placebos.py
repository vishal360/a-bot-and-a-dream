import unittest
from collections import Counter
from history_placebos import SEEDS, long_runs, make_placebo, weak_composition


class PlaceboTests(unittest.TestCase):
    def test_preserves_exposure_entries_and_duration_multiset(self):
        original = [0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0]
        durations = Counter(b-a for a, b in long_runs(original))
        for seed in SEEDS:
            output = make_placebo(original, seed)
            self.assertEqual(len(output), len(original))
            self.assertEqual(sum(output), sum(original))
            self.assertEqual(len(long_runs(output)), len(long_runs(original)))
            self.assertEqual(Counter(b-a for a, b in long_runs(output)), durations)
            self.assertEqual((output[0], output[-1]), (0, 0))
            self.assertEqual(output, make_placebo(original, seed))
        self.assertGreater(len({tuple(make_placebo(original, seed)) for seed in SEEDS}), 1)

    def test_censored_boundary_run_lengths_are_preserved(self):
        original = [1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1, 1]
        for seed in SEEDS:
            runs = long_runs(make_placebo(original, seed))
            self.assertEqual(runs[0], (0, 2))
            self.assertEqual(runs[-1], (len(original) - 4, len(original)))
            self.assertEqual(sorted(b-a for a,b in runs), [2, 3, 4])

    def test_edge_cases_and_binary_validation(self):
        self.assertEqual(make_placebo([0]*10, 1), [0]*10)
        self.assertEqual(make_placebo([1]*10, 1), [1]*10)
        with self.assertRaisesRegex(ValueError, 'binary'):
            make_placebo([0, 2, 1], 1)


if __name__ == '__main__':
    unittest.main()
