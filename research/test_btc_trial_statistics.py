import hashlib
from importlib.util import find_spec
import json
import subprocess
import sys
import unittest
from pathlib import Path

from btc_trial_statistics import SCHEMA, estimate


def fixture():
    capital = 1_000_000
    hourly = 3_600_000
    steps = (10, 25, -5, 11, -19, 2, 12, -8, 5, 7, -6, 22)
    balances = [capital]
    for step in steps:
        balances.append(balances[-1] + step)
    return {
        "schema": SCHEMA, "capitalMicros": capital, "periodMs": hourly, "closedRoundTrips": 3,
        "bootstrap": {"confidenceBps": 9500, "meanBlockPeriods": 3, "replications": 200,
                      "seed": 714, "minimumPeriods": 10, "minimumTrades": 2},
        "points": [{"timeMs": (100 + index) * hourly, "candidateMicros": balance,
                    "flatMicros": capital, "fundedHoldMicros": capital + 2 * index}
                   for index, balance in enumerate(balances)],
    }


class BtcTrialStatisticsTests(unittest.TestCase):
    def test_paired_bootstrap_and_exact_end_excess(self):
        request = fixture()
        result = estimate(request)
        self.assertEqual(result, estimate(request))
        self.assertEqual(result["status"], "estimated")
        self.assertEqual(result["periods"], 12)
        last = request["points"][-1]
        for name, key in (("flat", "flatMicros"), ("fundedHold", "fundedHoldMicros")):
            difference = last["candidateMicros"] - last[key]
            self.assertEqual(int(result["excessMicros"][name]), difference)
            interval = result["intervals"][name]
            self.assertAlmostEqual(interval["mean"], difference / (12 * request["capitalMicros"]))
            self.assertLess(interval["lower"], interval["upper"])
        # The funded benchmark has a constant incremental advantage over flat.
        for field in ("mean", "lower", "upper"):
            self.assertAlmostEqual(result["intervals"]["flat"][field] - result["intervals"]["fundedHold"][field], 2e-6)

    def test_insufficient_windows_make_no_statistical_claim(self):
        request = fixture()
        request["points"] = request["points"][:7]
        request["closedRoundTrips"] = 1
        result = estimate(request)
        self.assertEqual(result["status"], "inconclusive")
        self.assertEqual(result["reasons"], ["minimum-periods", "minimum-trades"])
        self.assertIsNone(result["intervals"])

    @unittest.skipUnless(find_spec("quantstats"), "install requirements-reporting.txt for QuantStats coverage")
    def test_quantstats_uses_the_same_samples_and_reconciles_compounding_and_drawdown(self):
        request = fixture()
        request["points"][1]["candidateMicros"] = 900_000
        estimate_result = estimate(request, with_quantstats=True)
        comparison = estimate_result["quantstats"]
        self.assertEqual(comparison["status"], "descriptive")
        self.assertEqual(comparison["version"], "0.0.86")
        candidate = comparison["lanes"]["candidate"]
        self.assertAlmostEqual(candidate["maxDrawdown"], -0.1)
        expected = request["points"][-1]["candidateMicros"] - request["capitalMicros"]
        self.assertEqual(candidate["changeMicros"], str(expected))
        self.assertAlmostEqual(candidate["compoundedReturn"], expected / request["capitalMicros"])
        self.assertEqual(comparison["lanes"]["flat"], {"compoundedReturn": 0.0, "maxDrawdown": 0.0, "changeMicros": "0"})
        request["points"][1]["candidateMicros"] = 0
        self.assertEqual(estimate(request, with_quantstats=True)["quantstats"]["status"], "inconclusive")

    def test_refuses_gaps_malformed_values_and_bad_bootstrap_bounds(self):
        for field, replacement, reason in (
            ("timeMs", 0, "chronological"),
            ("candidateMicros", True, "candidateMicros"),
            ("fundedHoldMicros", None, "fundedHoldMicros"),
            ("flatMicros", 1_000_001, "flat cash"),
        ):
            with self.subTest(field=field):
                request = fixture()
                request["points"][2][field] = replacement
                with self.assertRaisesRegex(ValueError, reason):
                    estimate(request)
        request = fixture()
        request["bootstrap"]["confidenceBps"] = 9990
        with self.assertRaisesRegex(ValueError, "confidence tails"):
            estimate(request)

    def test_cli_seals_input_bytes_and_refuses_duplicate_keys(self):
        script = Path(__file__).with_name("btc_trial_statistics.py")
        data = json.dumps(fixture()).encode("utf-8")
        process = subprocess.run([sys.executable, script], input=data, capture_output=True, check=True, timeout=30)
        self.assertEqual(json.loads(process.stdout)["inputSha256"], hashlib.sha256(data).hexdigest())
        bad = subprocess.run([sys.executable, script], input=b'{"schema":1,"schema":2}', capture_output=True, timeout=30)
        self.assertEqual(bad.returncode, 2)
        self.assertEqual(bad.stdout, b"")
        self.assertIn(b"Duplicate JSON field", bad.stderr)


if __name__ == "__main__":
    unittest.main()
