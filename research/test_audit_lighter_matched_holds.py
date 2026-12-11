import unittest

from audit_lighter_matched_holds import audit_windows, summarize


class MatchedHoldReceiptTests(unittest.TestCase):
    def test_overlapping_windows_keep_separate_gap_and_clock_evidence(self):
        snapshots = [(0, 0, []), (800_000, 800_000, []), (1_700_000, 1_600_000, []),
                     (3_100_000, 3_100_000, []), (3_900_000, 3_900_000, [])]
        windows = [{"entryQuote": [1, 0, 0], "exitQuote": [4, 3_100_000, 3_100_000], "kept": False},
                   {"entryQuote": [4, 3_100_000, 3_100_000], "exitQuote": [5, 3_900_000, 3_900_000], "kept": True}]
        rows = audit_windows(windows, snapshots)
        self.assertEqual([r["proxyContinuous"] for r in rows], [False, True])
        self.assertEqual(rows[0]["maxReceiptGapUs"], 2_300_000)
        self.assertEqual(rows[0]["invalidPublicationRows"], 1)
        self.assertEqual(summarize(rows)["priceControl"]["proxyContinuous"], 1)

    def test_changed_endpoint_or_truncated_archive_refuses_a_holding_result(self):
        windows = [{"entryQuote": [1, 1, 1], "exitQuote": [2, 2, 2], "kept": True}]
        with self.assertRaisesRegex(ValueError, "start does not match"):
            audit_windows(windows, [(0, 0, [])])
        with self.assertRaisesRegex(ValueError, "ended before"):
            audit_windows(windows, [(1, 1, [])])
        with self.assertRaisesRegex(ValueError, "exit does not match"):
            audit_windows(windows, [(1, 1, []), (1, 2, [])])
