import json
from unittest import TestCase

from verify_btc_book_gap import find_raw_gap, utc_micros


def row(clock, publication, kind):
    return clock + " " + json.dumps({"channel": "order_book:1", "timestamp": publication, "type": kind})


class RawBookGapTest(TestCase):
    def test_requires_markers_and_a_new_snapshot_at_the_same_gap(self):
        start = utc_micros("2026-08-01T20:09:00Z")
        decision = start + 60_000_000
        prior = row("2026-08-01T20:09:29.6439533Z", 1785614969640, "update/order_book")
        next_row = row("2026-08-01T20:10:44.7141060Z", 1785615044252, "subscribed/order_book")
        evidence = "\n".join((prior, "", "", "", next_row, "")).encode()
        gap = find_raw_gap(evidence, start, start + 180_000_000, decision)
        self.assertEqual((gap["markersBetween"], gap["receiptGapUs"], gap["lastPublicationUs"]),
                         (3, 75_070_153, 1785614969640000))
        with self.assertRaisesRegex(ValueError, "markers"):
            find_raw_gap(f"{prior}\n{next_row}\n".encode(), start, start + 180_000_000, decision)
        with self.assertRaisesRegex(ValueError, "snapshot"):
            find_raw_gap(evidence.replace(b"subscribed/order_book", b"update/order_book"), start, start + 180_000_000, decision)
