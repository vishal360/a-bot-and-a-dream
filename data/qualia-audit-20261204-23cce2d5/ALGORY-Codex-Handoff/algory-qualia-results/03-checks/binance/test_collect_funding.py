"""Regression checks for conservative coverage and original archive values."""
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import zipfile

import collect_funding as funding


def row(t, interval="8", rate="0.00010000"):
    return {"calc_time": str(t), "funding_interval_hours": interval, "last_funding_rate": rate}


class CoverageTests(unittest.TestCase):
    def setUp(self):
        self.step = 8 * funding.HOUR_MS
        self.start = funding.utc_ms(2021, 1)
        self.end = self.start + 4 * self.step
        self.rows = [row(self.start + i * self.step + i) for i in range(4)]

    def test_millisecond_jitter_keeps_coverage(self):
        report = funding.coverage(self.rows, self.start, self.end, True)
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["interior_missing_intervals"], 0)

    def test_missing_event_detected(self):
        report = funding.coverage([self.rows[0], self.rows[2], self.rows[3]], self.start, self.end, True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["interior_missing_intervals"], 1)

    def test_changed_cadence_is_unknown(self):
        self.rows[2]["funding_interval_hours"] = "4"
        report = funding.coverage(self.rows, self.start, self.end, True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["interior_missing_intervals"], -1)

    def test_irregular_gap_is_unknown(self):
        self.rows[2]["calc_time"] = str(self.start + 2 * self.step + 120_000)
        report = funding.coverage(self.rows, self.start, self.end, True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["interior_missing_intervals"], -1)

    def test_missing_archive_is_unknown(self):
        report = funding.coverage(self.rows, self.start, self.end, False)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["interior_missing_intervals"], -1)

    def test_duplicate_is_not_complete(self):
        self.rows[1] = self.rows[0].copy()
        report = funding.coverage(self.rows, self.start, self.end, True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["duplicate_timestamps"], 1)

    def test_archive_checksum_failure(self):
        name = "BTCUSDT-fundingRate-2021-01.zip"
        payload = io.BytesIO()
        with zipfile.ZipFile(payload, "w") as archive:
            archive.writestr(name[:-4] + ".csv", "calc_time,funding_interval_hours,last_funding_rate\n1609459200000,8,0.00010000\n")
        good = payload.getvalue()
        checksum = f"{hashlib.sha256(good).hexdigest()}  {name}\n".encode()
        def response(url):
            return checksum if url.endswith(".CHECKSUM") else good + b"corrupt"
        with tempfile.TemporaryDirectory() as temp:
            with patch.object(funding, "get", side_effect=response):
                detail, rows = funding.collect_month(2021, 1, Path(temp))
        self.assertEqual(detail["status"], "failed")
        self.assertEqual(rows, [])


if __name__ == "__main__":
    unittest.main()
