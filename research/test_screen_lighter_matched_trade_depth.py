from fractions import Fraction
import unittest

from screen_lighter_matched_trade_depth import (
    DEADLINE, DELAYS, HOLD_US, MAX_GAP_US, SIZE, STEP, disjoint_count, paired_day, receipt_gap, summarize,
)


def depth(at, buy, sell):
    def fill(side, cost):
        return {"requested": SIZE, "side": side, "status": "partial" if cost is None else "filled",
                "filledAtoms": "1500" if cost is not None else "500", "costVsCandleMilliBps": cost}
    return {"timeUs": at, "scenarios": [
        {"delayMs": delay, "quote": {}, "fills": [fill("buy", buy), fill("sell", sell)]} for delay in DELAYS
    ]}


def trade(status, buy=None, sell=None):
    return {"status": status, "buyAtoms": buy, "sellAtoms": sell}


class MatchedTradeDepthTests(unittest.TestCase):
    def test_receipt_proxy_has_a_strict_cutoff_and_checks_the_full_lookback(self):
        ticks = list(range(0, 30_000_000, 4_000_000))
        self.assertEqual(receipt_gap(ticks, 30_000_000), 4_000_000)
        self.assertGreater(receipt_gap(ticks[:-3] + [30_000_000, 31_000_000], 30_000_000), MAX_GAP_US)
        self.assertIsNone(receipt_gap(ticks[1:], 30_000_000))
        self.assertEqual(receipt_gap([0, 5_000_000, 10_000_000, 15_000_000, 20_000_000, 25_000_000], 30_000_000),
                         MAX_GAP_US)

    def test_entry_buy_pairs_only_with_fixed_later_sell_and_keeps_unavailable_rows(self):
        now = 20 * STEP
        closed = now // 1000 - STEP // 1000 - 1
        closes = {closed - i * STEP // 1000: Fraction(104 if i == 0 else 100) for i in range(14)}
        grid = [depth(now, 1800, None), depth(now + HOLD_US, None, 3600)]
        flows = {now: trade("observed", "2", "4"), now + HOLD_US: trade("receipt-gap")}
        rows = paired_day(grid, flows, closes)
        self.assertEqual([row["filteredOpportunity"] for row in rows], [False, None])
        self.assertEqual(rows[0]["costProxies"][1], {"delayMs": 700, "status": "both-modeled-full",
                                                     "worstLegCostMilliBps": 3600})
        self.assertEqual(rows[-1]["costProxies"][1]["status"], "exit-outside-sample")
        totals = summarize(rows)
        self.assertEqual(totals["tradeFilterRemoved"], 1)
        base = next(row for row in totals["scenarios"] if row["delayMs"] == 700 and row["costLimitBpsPerSide"] == 5)
        self.assertEqual(base["tradeFilterKept"]["individualPairs"], 0)
        self.assertEqual(base["tradeFilterRemoved"], {"individualPairs": 1, "nonoverlappingUpperBound": 1})

    def test_nonoverlap_bound_reserves_time_until_the_exit_deadline(self):
        starts = [0, HOLD_US, HOLD_US + DEADLINE, 2 * HOLD_US + DEADLINE, 2 * (HOLD_US + DEADLINE)]
        windows = [{"timeUs": time, "exitTimeUs": time + HOLD_US} for time in starts]
        self.assertEqual(disjoint_count(windows), 3)
