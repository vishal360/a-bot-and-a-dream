import tempfile
import unittest
from pathlib import Path

from btc_trial_budget import RECEIPT_SCOPE, assess, illustrative_cycle_floor, pinned_json
from verify_btc_signal_feasibility import HOUR, body_digest, digest


ASSUMPTIONS = {
    "schema": "algory-btc-trial-budget-assumptions-v1", "candidateId": "fixture", "windowHours": 720,
    "nonScoringHours": 25, "depthWarmupHours": 25, "minimumCycles": 25, "cycleCompletionBps": 7500,
    "rawArchiveBytesPerHour": 221_158_160, "maxContinuousCaptureHours": 72,
    "maxRawArchiveBytes": 8 * 1024**3, "powerScenario": None,
}
POWER = {"netMarginMilliBps": 250, "pairedStddevMilliBps": 1000, "effectiveSampleBps": 10000,
         "familyOneSidedAlphaBps": 250, "attempts": 1, "targetPowerBps": 8000}


def fixture_receipt(counts):
    blocks = []
    for block, cycles in enumerate(counts):
        start = block * 720 * HOUR
        entries = [start + (25 + 5 * cycle) * HOUR for cycle in range(cycles)]
        blocks.append({"fromMs": start, "toMs": start + 720 * HOUR, "candidates": [
            {"id": "fixture", "completedSignalCycles": cycles, "entries": entries,
             "exits": [entry + 4 * HOUR for entry in entries]},
        ]})
    return seal({"schema": "algory-btc-signal-feasibility-report-v1", "scope": RECEIPT_SCOPE, "blocks": blocks})


def seal(receipt):
    body = {k: v for k, v in receipt.items() if k != "reportSha256"}
    return {**body, "reportSha256": body_digest(body)}


class BtcTrialBudgetTest(unittest.TestCase):
    def test_weakest_block_and_archive_ceiling_determine_horizon(self):
        receipt = fixture_receipt([16, 17, 14])
        report = assess(receipt, ASSUMPTIONS, "receipt-pin", "assumptions-pin")
        self.assertEqual(report["projectedCyclesAtPlannedWindow"], 10)
        self.assertEqual(report["maximumProjectedCyclesWithinCaptureBudget"], 0)
        self.assertEqual(report["minimumRequirementsByCount"], {
            "cycles": 25, "windowHours": 1740, "captureHours": 1740, "rawArchiveBytes": "384815198400",
        })
        self.assertEqual(report["reasons"], ["projected-cycles-below-minimum", "continuous-capture-ceiling",
                                            "raw-archive-budget"])
        self.assertIsNone(report["minimumRequirementsByPower"])
        self.assertEqual(report, assess(receipt, ASSUMPTIONS, "receipt-pin", "assumptions-pin"))

    def test_inferential_scenario_detects_larger_sample_and_loss_of_independence(self):
        self.assertEqual(illustrative_cycle_floor(POWER), 126)
        self.assertEqual(illustrative_cycle_floor({**POWER, "effectiveSampleBps": 5000}), 252)
        self.assertGreater(illustrative_cycle_floor({**POWER, "attempts": 3}), 126)
        report = assess(fixture_receipt([16, 17, 14]), {**ASSUMPTIONS, "powerScenario": POWER}, "x", "y")
        self.assertEqual(report["minimumRequirementsByPower"]["windowHours"], 8665)
        self.assertIn("projected-cycles-below-illustrative-power-target", report["reasons"])

    def test_zero_block_is_unbounded_and_viable_count_is_unresolved_without_power(self):
        report = assess(fixture_receipt([0, 1, 90]), ASSUMPTIONS, "x", "y")
        self.assertIsNone(report["minimumRequirementsByCount"])
        assumptions = {**ASSUMPTIONS, "depthWarmupHours": 0, "rawArchiveBytesPerHour": 1,
                       "maxContinuousCaptureHours": 695, "maxRawArchiveBytes": 695}
        receipt = fixture_receipt([120, 120, 120])
        report = assess(receipt, assumptions, "x", "y")
        self.assertEqual(report["status"], "unknown-power")
        self.assertEqual(report["reasons"], [])
        report = assess(receipt, {**assumptions, "powerScenario": {**POWER, "netMarginMilliBps": 500}}, "x", "y")
        self.assertEqual(report["status"], "within-assumptions")
        self.assertEqual(report["plannedCaptureHours"], 695)
        self.assertFalse(report["scoringAuthorized"])
        self.assertFalse(report["executionAuthorized"])

    def test_refuses_changed_bytes_duplicate_keys_and_malformed_opportunity_provenance(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "input.json"
            raw = b'{"x":1}'
            path.write_bytes(raw)
            self.assertEqual(pinned_json(path, digest(raw)), {"x": 1})
            with self.assertRaisesRegex(ValueError, "pin"):
                pinned_json(path, digest(b'{"x":2}'))
            raw = b'{"x":1,"x":2}'
            path.write_bytes(raw)
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                pinned_json(path, digest(raw))

        receipt = fixture_receipt([16, 17, 14])
        receipt["blocks"][0]["candidates"][0]["exits"][-1] = receipt["blocks"][0]["toMs"]
        with self.assertRaisesRegex(ValueError, "digest"):
            assess(receipt, ASSUMPTIONS, "x", "y")
        with self.assertRaisesRegex(ValueError, "signal event"):
            assess(seal(receipt), ASSUMPTIONS, "x", "y")
        receipt = fixture_receipt([16, 17, 14])
        receipt["blocks"][1]["fromMs"] -= HOUR
        with self.assertRaisesRegex(ValueError, "development start"):
            assess(seal(receipt), ASSUMPTIONS, "x", "y")


if __name__ == "__main__":
    unittest.main()
