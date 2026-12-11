from decimal import Decimal
from fractions import Fraction
import unittest

from probe_lighter_raw_holding_ioc import DELAY_NS, DEADLINE_NS, MILLISECOND_NS, decision_frames, frame_key, probe_row
from verify_lighter_book_state_parity import Event


class RawHoldingIocTests(unittest.TestCase):
    def test_marker_is_preserved_and_cutoff_publication_and_delay_are_strict(self):
        time = 5_000 * MILLISECOND_NS
        stale_ref = Event(time - 400_000, 4_999, "update", 1, 2, {})
        at_cutoff = Event(time, 5_000, "update", 2, 3, {})
        before_delay = Event(time + DELAY_NS - 1, 5_600, "update", 3, 4, {})
        published_at_cutoff = Event(time + DELAY_NS, 5_000, "update", 4, 5, {})
        fresh = Event(time + DELAY_NS + 1, 5_700, "update", 5, 6, {})
        at_deadline = Event(time + DEADLINE_NS, 7_499, "update", 6, 7, {})
        schedule, needed = {time: {"reference": None, "candidates": []}}, set()
        frames = [stale_ref, None, at_cutoff, before_delay, published_at_cutoff, fresh, at_deadline]
        self.assertEqual(list(decision_frames(frames, schedule, needed)), frames)
        self.assertIsNone(schedule[time]["reference"])
        self.assertEqual(schedule[time]["candidates"], [frame_key(fresh)])
        self.assertEqual(needed, {frame_key(fresh)})

    def test_latest_strictly_prior_frame_is_requested_before_replay_sees_it(self):
        time = 5_000 * MILLISECOND_NS
        prior = Event(time - 1, 4_999, "update", 1, 2, {})
        equal = Event(time, 5_000, "update", 2, 3, {})
        schedule, needed = {time: {"reference": None, "candidates": []}}, set()
        stream = decision_frames([prior, equal], schedule, needed)
        self.assertIs(next(stream), prior)
        self.assertIn(frame_key(prior), needed)
        self.assertEqual(schedule[time]["reference"], frame_key(prior))

    def test_earliest_rooted_quote_is_used_even_if_a_later_quote_is_cheaper(self):
        reference, unrooted, expensive, cheap = (1, 1, 1), (2, 2, 2), (3, 3, 3), (4, 4, 4)
        schedule = {0: {"reference": reference, "candidates": [unrooted, expensive, cheap]}}
        book = lambda ask: (((Decimal("99.99"), Decimal("1")),), ((Decimal(ask), Decimal("1")),))
        states = {reference: (1, 1, book("100.01")), expensive: (3, 3, book("100.06")), cheap: (4, 4, book("100.01"))}
        origins = {reference: {"root": 2}, expensive: {"root": 2}, cheap: {"root": 2}}
        checked = probe_row(0, "buy", schedule, states, origins, {0: Fraction(100)})
        self.assertEqual(checked["nonce"], 3)
        self.assertFalse(checked["withinBaseCost"])
        origins[expensive]["root"] = 3
        self.assertEqual(probe_row(0, "buy", schedule, states, origins, {0: Fraction(100)})["status"], "no-rooted-quote")

    def test_modeled_quote_minimum_uses_request_at_both_reference_and_first_execution_book(self):
        a, b = (1, 1, 1), (2, 2, 2)
        levels = lambda price: (((Decimal(price), Decimal(1)),), ((Decimal(price) + 1, Decimal(1)),))
        intents = {0: {"reference": a, "candidates": [b]}}
        states = {a: (1, 1, levels("9999")), b: (2, 2, levels("10100"))}
        roots = {a: {"root": 1}, b: {"root": 1}}
        outcome = probe_row(0, "sell", intents, states, roots, {0: Fraction(10_000)}, quantity="0.00100",
                            minimums=(Fraction("0.00007"), Fraction(10)))
        self.assertEqual(outcome, {"status": "below-model-minimum", "requested": "0.00100"})
