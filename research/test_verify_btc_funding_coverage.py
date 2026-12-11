from unittest import TestCase
from decimal import Decimal

from verify_btc_funding_coverage import HOUR, compare_implied_index, project_hourly


class FundingCoverageTest(TestCase):
    def test_reconciles_unsorted_and_rejects_duplicate_or_missing_boundaries(self):
        row = {"timestamp": HOUR, "value": "0.13", "rate": "0.001", "direction": "long"}
        later = {**row, "timestamp": 2 * HOUR, "direction": "short"}
        body = {"code": 200, "resolution": "1h", "fundings": [later, row]}
        self.assertEqual([r["timestamp"] for r in project_hourly(body, HOUR, 2 * HOUR)], [HOUR, 2 * HOUR])
        self.assertNotIn("rate", project_hourly(body, HOUR, HOUR)[0])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            project_hourly({**body, "fundings": [later, row, row]}, HOUR, 2 * HOUR)
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            project_hourly({**body, "fundings": [row]}, HOUR, 2 * HOUR)
        with self.assertRaisesRegex(ValueError, "Invalid"):
            project_hourly({**body, "fundings": [later, {**row, "rate": "NaN"}]}, HOUR, 2 * HOUR)

    def test_diagnostic_excludes_zero_rates_and_keeps_market_basis(self):
        rows = [{"value": "1.01", "rate": Decimal("1")}, {"value": "0", "rate": Decimal("0")}]
        result = compare_implied_index(rows, [100, 100])
        self.assertEqual((result["nonzeroRateHours"], result["zeroRateHours"], result["maxAbsoluteBps"]), (1, 1, "100.000"))
