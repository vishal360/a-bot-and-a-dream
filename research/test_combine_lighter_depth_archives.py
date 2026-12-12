from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from collect_lighter_free_depth import collect
from combine_lighter_depth_archives import combine


class CombineDepthArchivesTest(TestCase):
    def test_packs_exact_hour_bytes_and_rejects_overlapping_or_missing_days(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()  # canonical scratch root; the production alias guard stays strict

            def packed(day):
                path = root / day
                r = collect(path, date.fromisoformat(day), 1, lambda _, hour: (f"PAR1fixture{hour}PAR1".encode(), None))
                return path / "sources.json", r["inventorySha256"]

            left = packed("2026-11-28")
            right = packed("2026-11-29")
            distant = packed("2026-12-02")
            out = root / "joined"
            report = combine(out, [right, left])
            self.assertEqual((report["scheduledHours"], report["availableHours"]), (48, 48))
            self.assertEqual(combine(out, [left, right]), report)
            self.assertEqual((out / "2026-11-29T23" / "book.parquet").read_bytes(), b"PAR1fixture23PAR1")
            with self.assertRaisesRegex(ValueError, "overlap"):
                combine(root / "overlap", [left, left])
            with self.assertRaisesRegex(ValueError, "contiguous"):
                combine(root / "gap", [left, distant])
            hour = right[0].parent / "2026-11-29T23" / "book.parquet"
            hour.write_bytes(b"PAR1differentPAR1")
            with self.assertRaisesRegex(ValueError, "digest"):
                combine(root / "altered", [left, right])
