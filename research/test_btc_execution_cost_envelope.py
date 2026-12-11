from fractions import Fraction
from unittest import TestCase

from btc_execution_cost_envelope import AGE, DAY, DEADLINE, STEP, parse_book, schedule, summarize


def levels(ask="101", bid="99", amount="0.03"):
    return [ask, amount, bid, amount] + [""] * 16


class ExecutionCostEnvelopeTest(TestCase):
    def test_policy_keeps_ties_noncausal_receipts_partial_depth_and_missing_probes_separate(self):
        opens = {t: Fraction(98) for t in range(STEP, DAY, STEP)}
        snapshots = [
            (STEP - AGE, STEP - AGE, levels()),
            (STEP, STEP, levels()),  # The decision cannot observe this simultaneous receipt.
            (STEP + 250_000, STEP + 299_999, levels()),
            (STEP + 300_001, STEP + 300_000, levels()),  # Future publication excluded.
            (STEP + 300_000, STEP + 300_000, levels()),
            (STEP + 700_000, STEP + 700_000, levels()),
            (STEP + DEADLINE, STEP + DEADLINE, levels()),
        ]
        result = schedule(snapshots, 0, opens)
        self.assertEqual(result["publicationAfterReceiptExcluded"], 1)
        decision = result["decisions"][0]
        self.assertEqual(decision["reference"], [1, STEP - AGE, STEP - AGE])
        self.assertEqual([d["quote"] for d in decision["scenarios"]], [[5, STEP + 300_000, STEP + 300_000], [6, STEP + 700_000, STEP + 700_000], None])
        row = next(r for r in summarize(result["decisions"]) if r["side"] == "buy" and r["requested"] == "0.100" and r["delayMs"] == 300)
        self.assertEqual((row["scheduled"], row["partial"], row["unavailable"], row["candleP95MilliBps"]), (287, 1, 286, None))
        self.assertTrue(all(r["reference"] is None for r in result["decisions"][1:]))

    def test_crossed_and_noncontiguous_levels_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "Crossed"):
            parse_book(levels("100", "100"))
        data = ["101", "0.03", "99", "0.03", "", "", "", "", "103", "0.01", "98", "0.01"] + [""] * 8
        with self.assertRaisesRegex(ValueError, "Invalid top-five"):
            parse_book(data)
