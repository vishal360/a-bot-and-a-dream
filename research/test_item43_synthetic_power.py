"""Cross-check the frozen in-process experiment through the paired worker's JSON CLI."""
import json
from pathlib import Path
from random import Random
import subprocess
import sys
import unittest

from item43_synthetic_power import family, load_plan, summarize


class Item43PowerTest(unittest.TestCase):
    def test_known_edge_against_conditional_control_through_worker_cli(self):
        plan = load_plan()
        run = family(0)
        market = Random(430000)
        residual = Random(430001)
        innovations = [2 * residual.getrandbits(1) - 1 for _ in range(722)]
        equity = control = 100_000_000
        points = [{"timeMs": 0, "candidateMicros": equity, "fundedHoldMicros": control, "flatMicros": equity}]
        for i in range(720):
            on = i % 24 < 12
            flow = (40_000 if on else -24_000) + 48_000 * (2 * market.getrandbits(1) - 1)
            if on:
                control += flow // 2
                equity += flow // 2 + 12_000 + 24_000 * sum(innovations[i:i+3])
            points.append({"timeMs": (i+1) * 3_600_000, "candidateMicros": equity,
                           "fundedHoldMicros": control, "flatMicros": 100_000_000})
        payload = {"schema": "algory-btc-trial-statistics-v1", "capitalMicros": 100_000_000,
                   "periodMs": 3_600_000, "closedRoundTrips": 30, "bootstrap": {**plan["bootstrap"], "seed": 1429675},
                   "points": points}
        reply = subprocess.check_output([sys.executable, "-B", str(Path(__file__).with_name("btc_trial_statistics.py"))],
                                        input=json.dumps(payload).encode())
        intervals = json.loads(reply)["intervals"]
        self.assertEqual(run["lowerBounds"]["A:12000:conditional"],
                         {key: val["lower"] for key, val in intervals.items()})

    def test_counts_distinguish_family_pass_from_detecting_A_and_exclude_ties(self):
        plan = {**load_plan(), "families": 1}
        bounds = {f"A:{effect}:{control}": {"flat": 2, "fundedHold": 0}
                  for effect in plan["memberAEffectsActiveMicros"] for control in plan["controls"]}
        for control in plan["controls"]:
            bounds[f"B:0:{control}"] = {"flat": 1, "fundedHold": 1}
        for result in summarize(plan, [{"family": 0, "lowerBounds": bounds}]):
            self.assertEqual((result["anyMember"]["count"], result["memberA"]["count"]), (1, 0))
        with self.assertRaises(ValueError):
            summarize(plan, [])
