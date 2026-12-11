from decimal import Decimal
from random import Random
from unittest import TestCase

from verify_lighter_book_state_parity import Event, Ladder, MILLISECOND_NS, compare, replay


def book(size="1.00"):
    return {**{("bid", Decimal(100 - i)): Decimal(size) for i in range(5)},
            **{("ask", Decimal(101 + i)): Decimal(size) for i in range(5)}}


def event(ms, nonce, begin, levels, kind="update", publication=None):
    return Event(ms * MILLISECOND_NS, ms if publication is None else publication, kind, begin, nonce, levels)


class StateParityTest(TestCase):
    def test_exact_ladder_survives_level_removal_reinsertion_and_compaction(self):
        ladder = Ladder(bids=True)
        for p in range(1, 250):
            ladder.set(Decimal(p), Decimal(1))
        for p in range(6, 250):
            ladder.set(Decimal(p), Decimal(0))
        ladder.set(Decimal(6), Decimal(3))
        self.assertEqual(ladder.best(), Decimal(6))
        self.assertEqual(ladder.top_five(), tuple((Decimal(p), Decimal(3 if p == 6 else 1)) for p in range(6, 1, -1)))
        ladder.set(Decimal(6), Decimal(0))
        ladder.set(Decimal(6), Decimal(4))
        self.assertEqual(ladder.top_five()[0], (Decimal(6), Decimal(4)))

    def test_index_matches_a_sorted_book_after_mixed_updates_on_both_sides(self):
        for bids in (False, True):
            rng = Random(20261205)
            ladder, reference = Ladder(bids=bids), {}
            for _ in range(4000):
                price, quantity = Decimal(rng.randrange(1, 700)), Decimal(rng.choice((0, 0, 0, 1, 2)))
                ladder.set(price, quantity)
                if quantity:
                    reference[price] = quantity
                else:
                    reference.pop(price, None)
                ordered = sorted(reference.items(), reverse=bids)
                self.assertEqual(ladder.best(), ordered[0][0] if ordered else None)
                if len(ordered) >= 5:
                    self.assertEqual(ladder.top_five(), tuple(ordered[:5]))

    def test_native_nonce_matches_across_distinct_provider_batching_and_timestamps(self):
        root = event(1010, 5, None, book(), "snapshot")
        delta = {("bid", Decimal(100)): Decimal(2)}
        other_book = event(1020, 5, None, book("1.000"), "snapshot")
        raw = [root, event(1040, 6, 5, delta), event(1090, 9, 6, {})]
        alt = [other_book, event(1110, 9, 5, delta, publication=1099)]
        r = compare(raw, alt, 1000 * MILLISECOND_NS, 1200 * MILLISECOND_NS)
        self.assertEqual((r["sharedRootedStates"], r["exactTopFive"], r["matchingPublication"]), (2, 2, 0))
        self.assertEqual(r["states"][-1]["tardisBookSha256"], r["states"][-1]["alternateBookSha256"])
        alt[-1] = event(1110, 9, 5, {("bid", Decimal(100)): Decimal(3)}, publication=1099)
        self.assertEqual(compare(raw, alt, 1000 * MILLISECOND_NS, 1200 * MILLISECOND_NS)["exactTopFive"], 1)

    def test_gaps_and_disconnects_cannot_reuse_the_previous_root(self):
        raw = [event(1010, 5, None, book(), "snapshot"), None, event(1090, 6, 5, {}),
               event(1100, 7, None, book(), "snapshot"), event(1110, 8, 3, {}),
               event(2750, 12, 8, {}), event(2760, 13, None, book(), "snapshot"),
               event(2770, 14, 13, {}, publication=2771)]
        seen, counts = replay(raw, set(range(5, 15)), 1000 * MILLISECOND_NS, 2800 * MILLISECOND_NS)
        self.assertEqual(set(seen), {5, 7, 13})
        self.assertEqual(counts["excluded"], {"disconnect-marker": 1, "unrooted-update": 2, "chain-break": 1,
                                             "receipt-gap": 1, "publication-age": 1})

    def test_crossed_state_and_changes_at_the_same_nonce_require_a_new_snapshot(self):
        same_nonce_change = {("bid", Decimal(100)): Decimal(2)}
        crossed = {("ask", Decimal(99)): Decimal(1)}
        raw = [event(1010, 5, None, book(), "snapshot"), event(1020, 5, 5, same_nonce_change),
               event(1030, 6, 5, {}), event(1040, 7, None, book(), "snapshot"),
               event(1050, 8, 7, crossed), event(1060, 9, 8, {("ask", Decimal(99)): Decimal(0)})]
        seen, counts = replay(raw, {5, 6, 7, 8, 9}, 1000 * MILLISECOND_NS, 1100 * MILLISECOND_NS)
        self.assertEqual(set(seen), {5, 7})
        self.assertEqual(counts["excluded"], {"state-change-without-advance": 1, "unrooted-update": 2, "empty-or-crossed-book": 1})
