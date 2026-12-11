"""End-to-end tests of frozen-pricing replay against a generated, disposable fixture."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import item66_shadow_priced_uncertainty as priced
import item66_shadow_uncertainty as shadow


class PricedShadowUncertaintyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory(prefix="priced-shadow-test-")
        cls.addClassCleanup(temp.cleanup)
        cls.directory = Path(temp.name).resolve() / "fixture"
        cls.pin = priced.create_fixture(cls.directory)
        cls.manifest_path = cls.directory / "manifest.json"
        cls.manifest = json.loads(cls.manifest_path.read_bytes())

    def replay_cli(self, scenario):
        return subprocess.run(
            [sys.executable, "-B", priced.__file__, "replay", str(self.directory), self.pin, scenario],
            capture_output=True, text=True, timeout=60,
        )

    def test_genuine_replay_returns_pinned_comparator_and_exact_paired_interval(self):
        report = priced.replay(self.directory, self.pin, "genuine")
        self.assertEqual(report["schema"], "item66-priced-shadow-uncertainty-v1")
        self.assertIs(report["fixtureOnly"], True)
        self.assertEqual(hashlib.sha256(self.manifest_path.read_bytes()).hexdigest(), self.pin)
        self.assertEqual(report["manifestSha256"], self.pin)
        genuine = self.manifest["genuine"]
        for field, pin in (
            ("pricingSha256", self.manifest["pricing"]),
            ("decisionLinksSha256", self.manifest["links"]),
            ("ledgerSha256", genuine["ledger"]),
            ("bundleSha256", genuine["bundle"]),
        ):
            with self.subTest(pin=field):
                self.assertEqual(report[field], pin["sha256"])
                self.assertEqual(report[field], hashlib.sha256((self.directory / pin["file"]).read_bytes()).hexdigest())

        comparator = report["comparator"]
        self.assertEqual(comparator["schema"], "algory-btc-shadow-veto-report-v2")
        self.assertEqual(comparator["status"], "descriptive-only")
        self.assertEqual(comparator["inputFileSha256"], report["bundleSha256"])
        self.assertEqual(comparator["protocolSha256"], self.manifest["protocolSha256"])
        self.assertEqual(comparator["fixturePricingFileSha256"], report["pricingSha256"])
        self.assertEqual(comparator["decisionLinksSha256"], report["decisionLinksSha256"])
        self.assertEqual(comparator["economics"]["modelCostMicros"], "48")
        self.assertEqual(comparator["economics"]["incrementalNetPnlMicros"], "32")

        uncertainty = report["uncertainty"]
        plan, _ = shadow.fixture()
        self.assertEqual(uncertainty["planSha256"], shadow.digest(plan))
        self.assertEqual(uncertainty["status"], "estimated")
        self.assertEqual(uncertainty["reasons"], [])
        self.assertEqual(uncertainty["reportSha256"], comparator["reportSha256"])
        self.assertEqual([row["differenceMicros"] for row in uncertainty["series"]], ["8", "8", "-4", "-4"] * 4)
        self.assertEqual(uncertainty["totalDifferenceMicros"], "32")
        self.assertEqual(uncertainty["intervalMicrosPerPair"], {"mean": 2, "lower": -0.25, "upper": 4.25})

        cli = self.replay_cli("genuine")
        self.assertEqual(cli.returncode, 0, cli.stderr)
        self.assertEqual(json.loads(cli.stdout), report)

    def test_missing_usage_keeps_the_attempt_and_all_paired_rows_without_estimating(self):
        def load(pin):
            raw = (self.directory / pin["file"]).read_bytes()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), pin["sha256"])
            return json.loads(raw)

        genuine = self.manifest["genuine"]
        missing = self.manifest["missingUsage"]
        target = self.manifest["targetPairId"]
        self.assertEqual(target, "hour-13")
        before = load(genuine["bundle"])["pairs"]
        after = load(missing["bundle"])["pairs"]
        links = load(self.manifest["links"])["links"]
        self.assertEqual(len(after), 16)
        self.assertIn(target, [row["id"] for row in after])
        for original, row, original_pin, pin, link in zip(
            before, after, genuine["costReceipts"], missing["costReceipts"], links, strict=True
        ):
            with self.subTest(pair=row["id"]):
                prior = load(original_pin)
                receipt = load(pin)
                self.assertEqual(row["usageReceiptSha256"], receipt["sha256"])
                self.assertEqual(receipt["scope"]["snapshotSha256"], missing["ledger"]["sha256"])
                self.assertEqual(link["pairId"], row["id"])
                self.assertEqual(len(receipt["attempts"]), 1)
                attempt, = receipt["attempts"]
                self.assertEqual(link["attemptIds"], [attempt["id"]])
                if row["id"] == target:
                    self.assertEqual(attempt["id"], self.manifest["targetAttemptId"])
                    self.assertEqual(attempt["outcome"], "response")
                    original_attempt, = prior["attempts"]
                    self.assertIsNotNone(original_attempt["usage"])
                    self.assertIsNotNone(original_attempt["estimatedMicros"])
                    self.assertEqual(attempt, {**original_attempt, "usage": None, "estimatedMicros": None})
                    self.assertEqual(receipt["unpriced"], 1)
                    expected_cost = None
                else:
                    self.assertEqual(receipt["attempts"], prior["attempts"])
                    self.assertEqual(receipt["unpriced"], 0)
                    expected_cost = original["modelCostMicros"]
                    self.assertIsNotNone(expected_cost)
                self.assertEqual(receipt["costMicros"], expected_cost)
                self.assertEqual(row, {**original, "modelCostMicros": expected_cost,
                                       "usageReceiptSha256": receipt["sha256"]})

        with patch.object(shadow, "estimate", side_effect=AssertionError("unexpected estimation")) as estimate:
            report = priced.replay(self.directory, self.pin, "missingUsage")
            estimate.assert_not_called()
        comparator = report["comparator"]
        self.assertEqual(comparator["fixturePricingFileSha256"], self.manifest["pricing"]["sha256"])
        self.assertEqual(comparator["decisionLinksSha256"], self.manifest["links"]["sha256"])
        self.assertEqual(comparator["inputFileSha256"], missing["bundle"]["sha256"])
        self.assertEqual(comparator["counts"]["pairs"], 16)
        self.assertEqual(comparator["counts"]["missingCosts"], 1)
        self.assertEqual(comparator["status"], "unmeasurable")
        self.assertIsNone(comparator["economics"])
        uncertainty = report["uncertainty"]
        self.assertEqual(uncertainty["status"], "unmeasurable")
        self.assertIn("missing-model-costs", uncertainty["reasons"])
        self.assertIsNone(uncertainty["totalDifferenceMicros"])
        self.assertIsNone(uncertainty["intervalMicrosPerPair"])
        series = uncertainty["series"]
        self.assertEqual([point["pairId"] for point in series], [row["id"] for row in after])
        differences = ["8", "8", "-4", "-4"] * 4
        differences[12] = None
        self.assertEqual([point["differenceMicros"] for point in series], differences)

    def test_missing_usage_cannot_be_zeroed_or_dropped_with_fresh_file_pins(self):
        for change in ("zero", "drop"):
            with self.subTest(change=change), tempfile.TemporaryDirectory(prefix="altered-shadow-test-") as temp:
                directory = Path(temp).resolve() / "fixture"
                shutil.copytree(self.directory, directory)
                manifest_path = directory / "manifest.json"
                manifest = json.loads(manifest_path.read_bytes())
                bundle_pin = manifest["missingUsage"]["bundle"]
                bundle_path = directory / bundle_pin["file"]
                bundle = json.loads(bundle_path.read_bytes())
                row = next(row for row in bundle["pairs"] if row["id"] == manifest["targetPairId"])
                if change == "zero":
                    row["modelCostMicros"] = "0"
                else:
                    bundle["pairs"].remove(row)
                bundle_path.write_bytes(shadow.canonical(bundle))
                bundle_pin["sha256"] = shadow.digest(bundle)
                manifest_path.write_bytes(shadow.canonical(manifest))
                with patch.object(shadow, "estimate", side_effect=AssertionError("unexpected estimation")) as estimate:
                    with self.assertRaises(ValueError):
                        priced.replay(directory, shadow.digest(manifest), "missingUsage")
                    estimate.assert_not_called()

    def test_ordinary_wrong_rate_comparison_is_internally_consistent(self):
        # Sensitivity only: retain the bundle, protocol, ledger and link pins. The
        # ordinary v2 comparator has no independent card to detect the substitution.
        altered = self.manifest["wrongRate"]
        bundle, ledger, links = altered["bundle"], altered["ledger"], self.manifest["links"]
        for key in ("bundle", "ledger"):
            self.assertNotEqual(altered[key]["sha256"], self.manifest["genuine"][key]["sha256"])
        bun = str(shadow.BUN) if shadow.BUN.is_file() else (shutil.which("bun") or "bun")
        cli = subprocess.run(
            [bun, str(shadow.ROOT / "scripts/btc-shadow-veto.ts"), bundle["file"], bundle["sha256"],
             self.manifest["protocolSha256"], self.manifest["asOf"], "--ledger", ledger["file"], ledger["sha256"],
             "--decision-links", links["file"], links["sha256"]],
            cwd=self.directory, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(cli.returncode, 3, cli.stderr)
        ordinary = json.loads(cli.stdout)
        self.assertEqual(ordinary["status"], "descriptive-only")
        self.assertNotIn("fixturePricingFileSha256", ordinary)
        self.assertEqual(ordinary["inputFileSha256"], bundle["sha256"])
        # Repricing one two-micro veto at 50 adds 48 to total cost.
        self.assertEqual(ordinary["economics"]["modelCostMicros"], "96")
        self.assertEqual(ordinary["economics"]["incrementalNetPnlMicros"], "-16")


    def test_wrong_rate_refused_before_estimation(self):
        with patch.object(shadow, "estimate", side_effect=AssertionError("unexpected estimation")) as estimate:
            with self.assertRaisesRegex(ValueError, "^Shadow rate differs from frozen card$"):
                priced.replay(self.directory, self.pin, "wrongRate")
            estimate.assert_not_called()

        cli = self.replay_cli("wrongRate")
        self.assertEqual(cli.returncode, 64)
        self.assertEqual(cli.stdout, "")
        self.assertEqual(cli.stderr.strip(), "Shadow rate differs from frozen card")

    def test_stale_manifest_pin_refused_even_if_json_decodes_identically(self):
        with tempfile.TemporaryDirectory(prefix="stale-shadow-test-") as temp:
            copy = Path(temp).resolve() / "fixture"
            shutil.copytree(self.directory, copy)
            with (copy / self.manifest_path.name).open("ab") as manifest:
                manifest.write(b"\n")
            with patch.object(shadow, "estimate", side_effect=AssertionError("unexpected estimation")):
                with self.assertRaises(ValueError):
                    priced.replay(copy, self.pin, "genuine")


if __name__ == "__main__":
    unittest.main()
