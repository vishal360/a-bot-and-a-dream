from fractions import Fraction
from unittest import TestCase

from btc_book_opportunity import CLOSES, MIN_DELTA, STEP_MS, candle_closes, decision, price_opportunity, summary


class BookOpportunityTest(TestCase):
    def test_lagged_control_ignores_last_completed_and_future_bars(self):
        t = 20 * STEP_MS
        last = t - STEP_MS - 1
        closes = {last - i * STEP_MS: Fraction(100) for i in range(CLOSES)}
        closes[last] = Fraction(101)
        closes[last + STEP_MS] = Fraction(1)
        closes[last + 2 * STEP_MS] = Fraction(1000)
        self.assertIs(price_opportunity(closes, t * 1000), True)
        closes[last] = Fraction(99)
        self.assertIs(price_opportunity(closes, t * 1000), False)
        del closes[last - 2 * STEP_MS]
        self.assertIsNone(price_opportunity(closes, t * 1000))

    def test_book_variant_is_a_filter_with_a_common_denominator(self):
        t = 20 * STEP_MS
        last = t - STEP_MS - 1
        closes = {last - i * STEP_MS: Fraction(100) for i in range(CLOSES)}
        closes[last] = Fraction(101)
        feature = {"timeUs": t * 1000, "decision": {"imbalancePpm": 300_000}, "imbalanceDeltaPpm": MIN_DELTA}
        probes = (t * 1000, "below-5-bps", True, [0, 5000, None])
        passes = decision(closes, feature, probes)
        unavailable = decision(closes, feature, (*probes[:2], False, probes[3]))
        short = decision(closes, {**feature, "imbalanceDeltaPpm": MIN_DELTA - 1}, probes)
        self.assertEqual(summary([passes, unavailable, short]), {
            "scheduled": 3, "priceHistoryMissing": 0, "priceOpportunities": 3, "commonInputs": 2,
            "priceOpportunitiesOnCommonInputs": 2, "priceOpportunitiesWithoutBook": 1,
            "bookFilteredOpportunities": 1, "bookFilteredWithIsolatedCostProbes": 1,
        })

    def test_exact_prior_close_schedule_and_unique_identity(self):
        candle = {"openTime": 0, "closeTime": STEP_MS - 1, "close": "100.05"}
        self.assertEqual(candle_closes([candle]), {STEP_MS - 1: Fraction("100.05")})
        with self.assertRaisesRegex(ValueError, "duplicated"):
            candle_closes([candle, candle])
