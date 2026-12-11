from decimal import Decimal
from unittest import TestCase

from verify_lighter_book_state_parity import Event
from verify_tardis_lighter_exit_chain import MILLISECOND_NS, decision_keys, summarize


class ExitChainTest(TestCase):
    def test_strict_receipt_cutoffs_and_no_post_decision_reference(self):
        def event(receive, publication, nonce):
            return Event(receive * MILLISECOND_NS, publication, "update", nonce - 1, nonce, {})

        rows = [event(3000, 1500, 9), event(3000, 2999, 10), event(3699, 3500, 11),
                event(3700, 3000, 12), event(3701, 3500, 13), event(5499, 5300, 14), event(5500, 5300, 15)]
        self.assertEqual(decision_keys(rows, 3000), (None, [(3701 * MILLISECOND_NS, 3500, 13), (5499 * MILLISECOND_NS, 5300, 14)]))
        self.assertEqual(decision_keys([event(2999, 1500, 9)], 3000)[0], (2999 * MILLISECOND_NS, 1500, 9))
        self.assertIsNone(decision_keys([event(2999, 1499, 9)], 3000)[0])

    def test_requires_four_rooted_points_on_the_same_connection(self):
        book = (((Decimal("100"), Decimal("1")),), ((Decimal("101"), Decimal("1")),))
        keys = [(i, i, i) for i in range(1, 6)]
        decisions = {10: (keys[0], keys[1:3]), 20: (keys[3], keys[4:5])}
        states = {k: (k[0], k[1], book) for k in keys if k != keys[1]}
        provenance = {k: {"root": 1} for k in states}
        result, same_root = summarize(decisions, states, provenance)
        self.assertTrue(same_root)
        self.assertEqual(result[0]["execution"]["nonce"], 3)
        provenance[keys[4]]["root"] = 2
        self.assertFalse(summarize(decisions, states, provenance)[1])
        states.pop(keys[0])
        self.assertFalse(summarize(decisions, states, provenance)[1])
