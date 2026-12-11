from decimal import Decimal
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from audit_lighter_raw_holds import DATES, MINUTE_US, day_ms, match_holding_paths, plan, slot_list, study_paths, verify, verify_normalized_endpoints
from collect_lighter_free_depth import bind_file


def window(start, end, *, kept=True, normalized=True):
    return {"decisionUs": start, "exitUs": end, "kept": kept, "proxyContinuous": normalized,
            "entryQuote": [1, 1_000, 1_100], "exitQuote": [3, 2_000, 2_100]}


class RawHoldingTests(unittest.TestCase):
    def test_report_keeps_raw_and_normalized_inventory_pins_distinct(self):
        raw_pin, normalized_pin = "a" * 64, "b" * 64
        proposal = {"normalizedInventorySha256": normalized_pin, "prefixMinutes": 241, "holdingStudySha256": "c" * 64,
                    "paths": {day: [] for day in DATES}}
        report_path = Path("normalized-sources.json")
        rows = [(day, day_ms(day) * 1000, Path(f"{day}.csv.gz")) for day in DATES]
        receipts = [{"file": row[2].name, "sha256": "d" * 64} for row in rows]
        with (patch("audit_lighter_raw_holds.verify_raw_inventory", return_value=[]) as raw,
              patch("audit_lighter_raw_holds.pinned_json", return_value=({"receipts": receipts}, 100)),
              patch("audit_lighter_raw_holds.pinned_snapshot_days", return_value=rows) as normalized,
              patch("audit_lighter_raw_holds.file_sha256", return_value="d" * 64),
              patch("audit_lighter_raw_holds.replay_day", return_value={"paths": []})):
            report = verify(Path("raw"), proposal, "e" * 64, raw_pin, report_path)
        raw.assert_called_once_with(Path("raw"), proposal, "e" * 64, raw_pin)
        normalized.assert_called_once_with(report_path, normalized_pin)
        self.assertEqual(report["rawInventorySha256"], raw_pin)

    def test_full_plan_keeps_late_cases_and_stops_after_each_days_last_exit(self):
        labels = (300, 600, 1435)
        days = {}
        for label, day in zip(labels, DATES, strict=True):
            late = day_ms(day) * 1000 + label * MINUTE_US
            early = day_ms(day) * 1000 + 90 * MINUTE_US
            days[day] = {"paths": [window(early - 30 * MINUTE_US, early), window(late - 30 * MINUTE_US, late)]}
        scope = {"schema": "algory-lighter-btc-matched-holding-receipts-v1", "marketId": 1, "days": days,
                 "policy": {"holdMinutes": 30, "delayMs": 700}, "authority": {"strategyScored": False},
                 "snapshotInventorySha256": "b" * 64}
        with TemporaryDirectory() as root:
            path = Path(root) / "holding.json"
            pin = bind_file(path, scope)
            full = plan(path, pin, all_retained_holds=True)
            self.assertEqual(full["paths"], {day: rows["paths"] for day, rows in days.items()})
            self.assertEqual(full["prefixMinutes"], dict(zip(DATES, (301, 601, 1436), strict=True)))
            self.assertEqual(plan(path, pin)["prefixMinutes"], 241)
            self.assertEqual(plan(path, pin, complete_sample_days=True)["prefixMinutes"], dict.fromkeys(DATES, 1440))
            slots = slot_list(full)
            self.assertEqual([sum(size for day, _, size in slots if day == target) for target in DATES], [301, 601, 1436])

    def test_free_day_prefix_includes_every_eligible_case_and_post_exit_slice(self):
        for day in DATES:
            midnight = day_ms(day) * 1000
            boundary = midnight + 240 * MINUTE_US
            kept = window(boundary - 30 * MINUTE_US, boundary)
            removed = window(boundary - 60 * MINUTE_US, boundary - 30 * MINUTE_US, kept=False, normalized=False)
            later = window(boundary - 25 * MINUTE_US, boundary + 5 * MINUTE_US)
            scope = {"days": {day: {"paths": [later, kept, removed]}}}
            self.assertEqual(study_paths(scope, day), [removed, kept])
            slots = [(start, size) for label, start, size in slot_list() if label == day]
            self.assertEqual(slots[0], (0, 10))
            self.assertEqual(slots[-1], (240, 1))
            self.assertEqual(sum(size for _, size in slots), 241)

    def test_normalized_depth_uses_exact_fraction_prices_and_checks_the_pinned_rows(self):
        quote = window(0, 30 * MINUTE_US)
        fields = []
        for i in range(5):
            fields.extend([str(101 + i), "0.3", str(99 - i), "0.3"])
        raw = [(1_000, 1_100, fields), (1_500, 1_600, fields), (2_000, 2_100, fields)]
        found = verify_normalized_endpoints([quote], raw)
        self.assertEqual(found[tuple(quote["entryQuote"])][0][0], (Fraction(99), Fraction("0.3")))
        with self.assertRaisesRegex(ValueError, "changed from its pin"):
            verify_normalized_endpoints([quote], [(1_000, 1_200, fields), *raw[1:]])

    def test_equal_endpoint_states_on_separate_roots_never_prove_continuity(self):
        row = window(0, 30 * MINUTE_US, normalized=False)
        a, b, conflict = (1_100_000, 1, 20), (2_100_000, 2, 40), (2_100_001, 2, 41)
        book = (((Decimal(99), Decimal("0.3")),), ((Decimal(101), Decimal("0.3")),))
        states = {key: (key[0], key[1], book) for key in (a, b, conflict)}
        by_quote = {tuple(row["entryQuote"]): [a], tuple(row["exitQuote"]): [b]}
        self.assertFalse(match_holding_paths([row], by_quote, states, {a: {"root": 1}, b: {"root": 2}})[0]["sameStrictRawRoot"])
        self.assertTrue(match_holding_paths([row], by_quote, states, {a: {"root": 1}, b: {"root": 1}})[0]["sameStrictRawRoot"])
        by_quote[tuple(row["exitQuote"])].append(conflict)
        excluded = match_holding_paths([row], by_quote, states, {a: {"root": 1}, b: {"root": 1}, conflict: {"root": 1}})[0]
        self.assertEqual(excluded["exitRaw"]["matches"], 2)
        self.assertFalse(excluded["sameStrictRawRoot"])
