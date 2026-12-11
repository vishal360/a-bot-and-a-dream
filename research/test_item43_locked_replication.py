"""Controls for selection scope and inference when confidence settings choose different winners."""
import unittest

from item43_locked_replication import PLAN, PLAN_SHA, benchmark_locks, endpoint, pinned_json, winner
from verify_btc_funded_development import AUCTION, TREND


def candidate(name, allocation, terminal, matched, passes=True):
    return dict(name=name, allocationBps=allocation, passed={"9750": passes, "9875": passes},
                candidateMarks=[terminal], matchedMarks=[matched])


def pair(seed, loose, tight):
    def lock(name):
        return {"rule": name, "exposureBps": 1500} if name else None
    return {"cell": "edge", "seed": seed, "arms": {"9750": lock(loose), "9875": lock(tight)}}


def result(loose, tight):
    def trial(passed):
        return {"passed": passed} if passed is not None else None
    return {"arms": {"9750": trial(loose), "9875": trial(tight)}}


class LockedReplication(unittest.TestCase):
    def test_prior_allocations_cannot_release_a_followup(self):
        rules = [candidate(rule, size, 120, 100, passes=size == 8000)
                 for size in (8000, 9000) for rule in (TREND, AUCTION)]
        self.assertEqual(benchmark_locks(pinned_json(PLAN, PLAN_SHA), "edge", {"rules": rules}), {"9750": None, "9875": None})

    def test_rank_by_matched_excess_and_preserve_ties_in_family_order(self):
        trend = candidate(TREND, 9000, 110, 100)
        auction = candidate(AUCTION, 9000, 200, 191)
        self.assertIs(winner([trend, auction], "9875"), trend)
        auction["matchedMarks"] = [190]
        self.assertIs(winner([trend, auction], "9875"), trend)
        auction["matchedMarks"] = [189]
        self.assertIs(winner([trend, auction], "9875"), auction)
        auction["passed"]["9875"] = False
        self.assertIs(winner([trend, auction], "9875"), trend)

    def test_different_locks_allow_reversal_without_counting_an_auction_as_the_edge(self):
        rows = [pair(1, TREND, TREND), pair(2, AUCTION, TREND), pair(3, AUCTION, None), pair(4, None, None)]
        opened = {("edge", 1): result(True, False), ("edge", 2): result(False, True), ("edge", 3): result(True, None)}
        any_rule = endpoint(rows, opened)
        self.assertEqual((any_rule["looserOnly"], any_rule["tighterOnly"], any_rule["pairedLoss"]), (2, 1, .25))
        planted = endpoint(rows, opened, TREND)
        self.assertEqual((planted["looserOnly"], planted["tighterOnly"], planted["neither"]), (1, 1, 2))
        self.assertEqual(planted["arms"]["9875"], {"eligibleLocks": 2, "repeated": 1, "rateAllPaths": .25, "rateAmongEligible": .5})
        self.assertLess(planted["pairedLoss95"][0], 0)

    def test_parked_is_distinct_from_a_missing_outcome(self):
        with self.assertRaisesRegex(ValueError, "Missing or extra follow-up"):
            endpoint([pair(1, TREND, None)], {})
        with self.assertRaisesRegex(ValueError, "Missing or extra follow-up"):
            endpoint([pair(1, None, None)], {("edge", 1): result(False, False)})
        parked = endpoint([pair(1, None, None)], {})
        self.assertEqual(parked["neither"], 1)
        self.assertIsNone(parked["arms"]["9750"]["rateAmongEligible"])

    def test_identical_locks_cannot_gain_a_pass_at_higher_confidence(self):
        with self.assertRaisesRegex(ValueError, "Non-nested"):
            endpoint([pair(1, TREND, TREND)], {("edge", 1): result(False, True)})


if __name__ == "__main__":
    unittest.main()
