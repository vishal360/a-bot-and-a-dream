import json
from unittest import TestCase

from verify_lighter_alternate_archive import compare_updates, exact_levels, raw_updates


class AlternateArchiveTest(TestCase):
    def test_overlap_compares_native_identity_and_exact_level_values(self):
        stamp = 1793535540000
        row = {"timestamp": stamp, "channel": "order_book:1", "type": "update/order_book",
               "order_book": {"begin_nonce": 8, "nonce": 11,
                              "asks": [{"price": "101.10", "size": "0.00000"}], "bids": [{"price": "99.50", "size": "1.25"}]}}
        raw = ("2026-11-01T12:19:00.1234567Z " + json.dumps(row) + "\n").encode()
        native = raw_updates(raw, stamp, stamp + 1000)
        key = (stamp, 8, 11)
        same = exact_levels([("ask", "101.1", "0"), ("bid", "99.5", "1.25000")])
        changed = exact_levels([("ask", "101.1", "0"), ("bid", "99.5", "1.24")])
        self.assertEqual(compare_updates(native, {key: same})["exactLevelMatches"], 1)
        self.assertEqual(compare_updates(native, {key: changed})["mismatchedLevelUpdates"], 1)
        self.assertEqual(compare_updates(native, {(stamp, 9, 11): same})["sharedNativeUpdates"], 0)
        with self.assertRaisesRegex(ValueError, "repeated"):
            exact_levels([("ask", "101.1", "0"), ("ask", "101.10", "1")])
