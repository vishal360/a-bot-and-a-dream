from datetime import date
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from urllib.error import HTTPError

from collect_lighter_free_depth import STORAGE, checked_storage, collect, fetch_hour, validate_range


class FreeDepthCollectionTest(TestCase):
    def test_frozen_hour_population_is_complete_and_cannot_be_substituted(self):
        first = date(2026, 11, 29)
        self.assertEqual(len(validate_range(first, 3, now=date(2026, 12, 2))), 72)
        with self.assertRaisesRegex(ValueError, "completed"):
            validate_range(first, 3, now=date(2026, 12, 1))
        with TemporaryDirectory() as scratch:
            root = Path(scratch).resolve() / "evidence"  # canonical scratch root; the production alias guard stays strict
            visits = []
            fake = b"PAR1" + b"example" + b"PAR1"

            def fetch(day, hour):
                visits.append((day, hour))
                return (None, "archive-http-404") if hour == 23 else (fake, None)

            first_result = collect(root, first, 1, fetch)
            self.assertEqual((len(visits), first_result["scheduledHours"], first_result["availableHours"]), (24, 24, 23))
            self.assertEqual(collect(root, first, 1, fetch), first_result)
            self.assertEqual(len(visits), 24)
            with self.assertRaisesRegex(ValueError, "plan differs"):
                collect(root, first, 2, fetch)
            (root / "2026-11-29T00" / "book.parquet").write_bytes(fake + b"x")
            with self.assertRaisesRegex(ValueError, "digest"):
                collect(root, first, 1, fetch)

    def test_rejects_unexpected_storage_and_respects_retry_after(self):
        day, hour = "2026-11-29", 12
        valid = f"https://{STORAGE}/cryptohftdata-processed/lighter/{day}/12/BTC_orderbook.parquet?signature=sample"
        for target in (valid.replace(STORAGE, "example.org"), valid.replace("/12/", "/13/"),
                       valid.replace("https://", "http://"), valid.split("?")[0]):
            with self.assertRaisesRegex(ValueError, "storage"):
                checked_storage(target, day, hour)

        class FakeTransport:
            calls = 0

            def open(self, request, timeout):
                self.calls += 1
                if self.calls == 1:
                    raise HTTPError(request.full_url, 429, "rate", {"Retry-After": "7"}, BytesIO())
                if self.calls == 2:
                    raise HTTPError(request.full_url, 302, "redirect", {"Location": valid}, BytesIO())
                self_request = BytesIO(b"PAR1samplePAR1")
                self_request.status = 200
                return self_request

        pacing = []
        self.assertEqual(fetch_hour(FakeTransport(), day, hour, pacing.append), (b"PAR1samplePAR1", None))
        self.assertIn(7, pacing)
