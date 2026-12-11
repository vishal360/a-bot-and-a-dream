from decimal import Decimal
from unittest import TestCase

from verify_lighter_funding_mark_samples import compare_latest


class FundingMarkSampleTest(TestCase):
    def setUp(self):
        self.boundary = 1795996800
        self.row = (1795996799942366092, 1795996799817, "BTC", "59985.8", "60011.8", "0.000012", 1795996800000)
        self.public = {"value": "0.72014160", "rate": Decimal("0.0012"), "direction": "long"}

    def with_field(self, index, value):
        return self.row[:index] + (value,) + self.row[index + 1:]

    def test_matches_public_amount_at_index_with_exact_rate_and_payer_direction(self):
        result = compare_latest([self.row], self.boundary, self.public)
        self.assertEqual(Decimal(result["signedPublicValuePerBtc"]), Decimal("-0.72014160"))
        self.assertEqual(Decimal(result["markAbsoluteDifferencePerBtc"]), Decimal("0.000312"))
        short = compare_latest([self.with_field(5, "-0.000012")], self.boundary, {**self.public, "direction": "short"})
        self.assertEqual(Decimal(short["signedPublicValuePerBtc"]), Decimal("0.72014160"))
        with self.assertRaisesRegex(ValueError, "unit or rate"):
            compare_latest([self.with_field(4, "59985.8")], self.boundary, self.public)
        with self.assertRaisesRegex(ValueError, "decimal funding rate"):
            compare_latest([self.with_field(5, "0.00001200000000001")], self.boundary, self.public)

    def test_rejects_missing_tied_noncausal_stale_wrong_period_and_wrong_market_marks(self):
        for rows in ([], [self.row, self.row]):
            with self.assertRaisesRegex(ValueError, "ambiguous"):
                compare_latest(rows, self.boundary, self.public)
        for index, wrong in ((0, self.boundary * 1_000_000_000), (1, self.boundary * 1000),
                             (1, self.boundary * 1000 - 5001), (2, "ETH"), (6, 1796000400000)):
            with self.subTest(index=index, wrong=wrong), self.assertRaisesRegex(ValueError, "timing or market"):
                compare_latest([self.with_field(index, wrong)], self.boundary, self.public)
