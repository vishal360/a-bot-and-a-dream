"""Fail-closed regression tests using downloaded January 2021 archive bytes."""
import csv
import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import collect_binance_history as collector

ROOT = Path(__file__).parent
NAME = "BTCUSDT-1h-2021-01.zip"


def rewrite_rows(original, edit):
    with zipfile.ZipFile(io.BytesIO(original)) as archive:
        rows = list(csv.reader(io.TextIOWrapper(archive.open(NAME[:-4] + ".csv"), encoding="utf-8")))
    edit(rows)
    text = io.StringIO(newline="")
    csv.writer(text, lineterminator="\n").writerows(rows)
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        archive.writestr(NAME[:-4] + ".csv", text.getvalue())
    return result.getvalue()


class IntegrityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original = (ROOT / "raw" / NAME).read_bytes()
        cls.checksum = (ROOT / "raw" / (NAME + ".CHECKSUM")).read_bytes()

    def test_original_passes(self):
        rows, duplicates, missing = collector.validate_archive(self.original, NAME, 2021, 1)
        self.assertEqual((len(rows), duplicates, missing), (744, 0, 0))

    def test_missing_hour_is_rejected(self):
        data = rewrite_rows(self.original, lambda rows: rows.pop(1))
        with self.assertRaisesRegex(ValueError, "coverage failure"):
            collector.validate_archive(data, NAME, 2021, 1)

    def test_duplicate_hour_is_rejected(self):
        data = rewrite_rows(self.original, lambda rows: rows.append(rows[0]))
        with self.assertRaisesRegex(ValueError, "coverage failure"):
            collector.validate_archive(data, NAME, 2021, 1)

    def test_bad_ohlc_is_rejected(self):
        def corrupt(rows):
            rows[0][2] = "0.00000001"
        data = rewrite_rows(self.original, corrupt)
        with self.assertRaisesRegex(ValueError, "inconsistent OHLC"):
            collector.validate_archive(data, NAME, 2021, 1)

    def test_checksum_mismatch_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            def fake_fetch(url):
                return self.checksum if url.endswith(".CHECKSUM") else self.original + b"corrupt"
            with patch.object(collector, "fetch", side_effect=fake_fetch):
                record, detail, rows = collector.collect_month(2021, 1, Path(temp))
            self.assertEqual(record["status"], "failed")
            self.assertFalse(record["checksum_ok"])
            self.assertIn("checksum mismatch", detail["error"])
            self.assertEqual(rows, [])


if __name__ == "__main__":
    unittest.main()
