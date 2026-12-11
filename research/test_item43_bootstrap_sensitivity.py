"""Offline checks for the pinned four-member Item 43 sensitivity experiment."""
from collections import deque
import hashlib
import json
import math
from pathlib import Path
from random import Random
import subprocess
import sys
import unittest

from item43_bootstrap_sensitivity import run_family, summarize


HERE = Path(__file__).resolve().parent
PLAN = json.loads((HERE / "item43_bootstrap_sensitivity_plan.json").read_bytes())
ORIGINAL = json.loads((HERE / "item43_synthetic_power_plan.json").read_bytes())
RECEIPT = HERE.parent / "data" / "item43-bootstrap-sensitivity-v3.json"
PLAN_PIN = "5cacf16eac5efb30da57507e43e657cec9c675ef2d6725aa431c773d9a978834"
CELLS = ("24:500", "24:2000", "72:500", "72:2000")
EFFECTS = (0, 4000, 12000)
EDGES = ((CELLS[0], CELLS[1]), (CELLS[2], CELLS[3]),
         (CELLS[0], CELLS[2]), (CELLS[1], CELLS[3]))
KEYS = {"A:0", "B:0", "C:0", "D:0", "A:4000", "A:12000"}


def selected_path_cli(index):
    """Rebuild member D with a rolling innovation window, including inactive hours."""
    base = 730_000 + 10 * index
    market = Random(base)
    innovations = Random(base + 4)
    prehistory = Random(1_000_000 + base + 4)
    history = deque((prehistory.getrandbits(1) for _ in range(24)), maxlen=27)
    history.extend(innovations.getrandbits(1) for _ in range(2))
    capital = candidate = matched = 100_000_000
    points = [{"timeMs": 0, "candidateMicros": capital, "flatMicros": capital, "fundedHoldMicros": capital}]
    for hour in range(720):
        up = market.getrandbits(1)
        history.append(innovations.getrandbits(1))
        if hour % 24 < 12:
            exposure = 44_000 if up else -4_000
            matched += exposure
            candidate += exposure + 8_000 * (2 * sum(history) - 27)
        points.append({"timeMs": (hour + 1) * 3_600_000, "candidateMicros": candidate,
                       "flatMicros": capital, "fundedHoldMicros": matched})
    payload = {"schema": "algory-btc-trial-statistics-v1", "capitalMicros": capital,
               "periodMs": 3_600_000, "closedRoundTrips": 30, "points": points,
               "bootstrap": {"meanBlockPeriods": 72, "replications": 2000, "confidenceBps": 9750,
                             "seed": 2_729_000 + index, "minimumPeriods": 720, "minimumTrades": 25}}
    output = subprocess.check_output([sys.executable, "-B", str(HERE / "btc_trial_statistics.py")],
                                     input=json.dumps(payload).encode(), timeout=120)
    result = json.loads(output)
    if result["status"] != "estimated":
        raise AssertionError(result["reasons"])
    return {lane: ci["lower"] for lane, ci in result["intervals"].items()}


class Item43SensitivityTest(unittest.TestCase):
    def test_frozen_inputs(self):
        for name, expected in {"item43_bootstrap_sensitivity_plan.json": PLAN_PIN, **PLAN["pins"]}.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((HERE / name).read_bytes().replace(b"\r\n", b"\n")).hexdigest(),
                                 expected)

    def test_selected_fourth_member_matches_worker_cli(self):
        index = 43  # Nonzero to exercise both family-specific seed increments.
        plan = {**PLAN, "meanBlockHours": [72], "replications": [2000]}
        family = run_family(index, plan, ORIGINAL)
        self.assertEqual(family["index"], index)
        bounds = family["cells"]["72:2000"]
        self.assertEqual(set(bounds), KEYS)
        expected = selected_path_cli(index)
        self.assertEqual(bounds["D:0"], expected)
        if RECEIPT.exists():
            saved = json.loads(RECEIPT.read_bytes())["families"][index]
            self.assertEqual(saved["cells"]["72:2000"]["D:0"], expected)

    def assert_summary(self, rates, contrasts, passed, n):
        """Check marginal Wilson bounds and directed changes using sets of family IDs."""
        self.assertCountEqual([(row["cell"], row["effect"]) for row in rates], passed.keys())
        for row in rates:
            ids = passed[row["cell"], row["effect"]]
            count = len(ids)
            self.assertEqual((row["count"], row["total"], row["rate"]), (count, n, count / n))
            z = 1.959963984540054
            root = z * math.sqrt(z*z + 4 * count * (n - count) / n)
            lower, upper = row["wilson95"]
            for actual, signed in ((lower, -root), (upper, root)):
                self.assertAlmostEqual(actual, (2 * count + z*z + signed) / (2 * (n + z*z)))

        self.assertCountEqual([(row["before"], row["after"], row["effect"]) for row in contrasts],
                              [(a, b, effect) for a, b in EDGES for effect in EFFECTS])
        for row in contrasts:
            before = passed[row["before"], row["effect"]]
            after = passed[row["after"], row["effect"]]
            self.assertEqual((row["gains"], row["losses"]), (len(after - before), len(before - after)))
            self.assertAlmostEqual(row["deltaPp"], 100 * (len(after) - len(before)) / n)

    def test_strict_joint_endpoints_and_discordant_pairs(self):
        # Prescribe the passing IDs before constructing bounds. Equal rates can hide swaps.
        wanted = {0: ({0, 1}, {1, 2}, {0}, {1, 2, 3}),
                  4000: (set(), {3}, {1}, {0, 2}),
                  12000: ({1}, {0, 1, 2, 3}, {1, 3}, {0, 3})}
        passed = {(cell, effect): ids for effect, groups in wanted.items() for cell, ids in zip(CELLS, groups)}
        families = []
        for index in range(4):
            cells = {}
            for cell in CELLS:
                # Opposite one-lane ties must not combine into a joint null pass.
                bounds = {key: {"flat": 1, "fundedHold": 0} for key in KEYS}
                bounds["D:0"] = {"flat": 0, "fundedHold": 1}
                for effect in EFFECTS:
                    if index in passed[cell, effect]:
                        key = f"A:{effect}" if effect else "ABCD"[index] + ":0"
                        bounds[key] = {"flat": 1, "fundedHold": 1}
                cells[cell] = bounds
            families.append({"index": index, "cells": cells})
        rates, contrasts = summarize(families, {**PLAN, "families": 4})
        self.assert_summary(rates, contrasts, passed, 4)

    @unittest.skipUnless(RECEIPT.is_file(), "full synthetic v3 receipt has not been produced")
    def test_receipt_endpoints_and_paired_changes(self):
        receipt = json.loads(RECEIPT.read_bytes())
        self.assertEqual(receipt["planLfSha256"], PLAN_PIN)
        families = receipt["families"]
        self.assertEqual([family["index"] for family in families], list(range(200)))
        passed = {(cell, effect): set() for cell in CELLS for effect in EFFECTS}
        for family in families:
            self.assertEqual(set(family["cells"]), set(CELLS))
            for cell, bounds in family["cells"].items():
                self.assertEqual(set(bounds), KEYS)
                for key, lanes in bounds.items():
                    self.assertEqual(set(lanes), {"flat", "fundedHold"})
                    self.assertTrue(all(math.isfinite(x) for x in lanes.values()))
                    if min(lanes.values()) > 0:
                        effect = int(key.split(":")[1])
                        passed[cell, effect].add(family["index"])
        self.assert_summary(receipt["rates"], receipt["contrasts"], passed, len(families))


if __name__ == "__main__":
    unittest.main()
