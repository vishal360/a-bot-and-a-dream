from unittest import TestCase

from verify_btc_funded_development import AUCTION, TREND, ledger, positions


class FundedDevelopmentReplayTest(TestCase):
    def test_rejected_low_and_breadth_patterns_trade_from_the_next_open(self):
        flat = [(100, 101, 99, 100, 0, 0)] * 14
        reclaim = [*flat]
        reclaim[6] = (100, 101, 98, 101, 0, 0)
        self.assertEqual(positions(AUCTION, reclaim)[0][6:13], [False, True, True, True, True, False, False])
        trend = [(100 + i, 101 + i, 99 + i, 100 + i, 0, 0) for i in range(14)]
        self.assertEqual(positions(TREND, trend)[0][7:14], [False, False, True, True, True, True, False])

    def test_final_mark_charges_exit_cost_without_counting_a_synthetic_cycle(self):
        bars = [(100_000_000, 100_000_000, 100_000_000, 100_000_000, 0, 0)] * 24
        targets = [False] * 23 + [True]
        free, cycles, _, _, open_position = ledger(bars, targets, 9000, 1_000_000_000, 0)
        costed, costed_cycles, _, _, _ = ledger(bars, targets, 9000, 1_000_000_000, 5)
        self.assertEqual(free[-1], 1_000_000_000)
        self.assertLess(costed[-1], free[-1])
        self.assertEqual((cycles, costed_cycles, open_position), (0, 0, True))
