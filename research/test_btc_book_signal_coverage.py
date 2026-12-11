from unittest import TestCase

from btc_book_signal_coverage import LOOKBACK, MAX_RECEIPT_GAP, MOVE_BANDS, audit_day, coverage, prior_moves, quote_at
from btc_execution_cost_envelope import AGE, DAY, MICROS, STEP


def levels(ask="1", bid="3"):
    return [value for i in range(5) for value in (str(101 + i), ask, str(99 - i), bid)]


def flat_moves():
    return dict.fromkeys(range(STEP, DAY, STEP), MOVE_BANDS[0])


class BookSignalCoverageTest(TestCase):
    def test_pair_is_causal_and_preserves_missed_decisions(self):
        anchor = STEP - LOOKBACK
        rows = [(anchor - AGE, anchor - 1, levels())]
        # The exact anchor receipt contributes to the gap measurement but cannot set the earlier quote.
        rows.extend((t, t, levels()) for t in range(anchor, STEP, MICROS))
        rows.extend([(STEP - 1, STEP - 1, levels("3", "1")), (STEP, STEP, levels("99", "1"))])
        day = audit_day(rows, 0, flat_moves())
        first, second = day["decisions"][:2]
        self.assertEqual((first["earlier"]["row"], first["decision"]["row"]), (1, 32))
        self.assertEqual((first["earlier"]["imbalancePpm"], first["decision"]["imbalancePpm"], first["imbalanceDeltaPpm"]),
                         (500_000, -500_000, -1_000_000))
        self.assertEqual(first["freshReceiptInstants"], 31)
        self.assertEqual(first["largestFreshReceiptGapUs"], MICROS)
        self.assertEqual(first["unavailableReasons"], [])
        self.assertEqual(second["unavailableReasons"], ["earlier:stale", "decision:stale", "receipt-gap"])
        self.assertEqual(coverage(day["decisions"])["available"], 1)
        self.assertEqual(len(day["decisions"]), 287)

    def test_fresh_endpoints_do_not_mask_an_internal_gap(self):
        anchor = STEP - LOOKBACK
        rows = [(anchor - 1, anchor - 1, levels()), (STEP - 1, STEP - 1, levels())]
        decision = audit_day(rows, 0, flat_moves())["decisions"][0]
        self.assertEqual(decision["unavailableReasons"], ["receipt-gap"])
        self.assertGreater(decision["largestFreshReceiptGapUs"], MAX_RECEIPT_GAP)
        self.assertIsNone(decision["imbalanceDeltaPpm"])

    def test_latest_invalid_observation_never_falls_back_to_an_older_valid_one(self):
        anchor = STEP - LOOKBACK
        before = (anchor - 2, anchor - 2, levels())
        decision = audit_day([before, (anchor - 1, anchor - 1, levels()), (anchor - 1, anchor - 1, levels("2"))],
                             0, flat_moves())["decisions"][0]
        self.assertEqual(decision["earlier"]["status"], "ambiguous-receipt")
        rows = [before, (anchor + 1, anchor - 1, levels())]
        day = audit_day(rows, 0, flat_moves())
        self.assertEqual(day["publicationAfterReceiptRows"], 1)
        self.assertEqual(day["decisions"][0]["earlier"]["status"], "publication-after-receipt")
        self.assertEqual(quote_at(anchor, (1, anchor - 1, anchor - 1, levels()[:-4] + [""] * 4), False)["status"],
                         "incomplete-ladder")
        crossed = levels()
        crossed[0] = crossed[2]
        self.assertEqual(quote_at(anchor, (1, anchor - 1, anchor - 1, crossed), False)["status"], "invalid-ladder")
        with self.assertRaisesRegex(ValueError, "receipts"):
            audit_day(list(reversed(rows)), 0, flat_moves())

    def test_prior_move_classification_uses_only_the_exact_prior_bar(self):
        rows = [{"openTime": i * 300_000, "closeTime": (i + 1) * 300_000 - 1, "open": "100", "close": end}
                for i, end in enumerate(("99.951", "100.05", "99.75"))]
        self.assertEqual(prior_moves(rows), dict(zip((STEP, 2 * STEP, 3 * STEP), MOVE_BANDS)))
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            prior_moves(rows + rows)
        with self.assertRaisesRegex(ValueError, "absent"):
            audit_day([(STEP - 1, STEP - 1, levels())], 0, prior_moves(rows[:1]))
