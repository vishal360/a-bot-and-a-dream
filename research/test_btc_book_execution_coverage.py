from unittest import TestCase

from btc_book_execution_coverage import pair_decisions, probe_cost, summarize
from btc_book_signal_coverage import MOVE_BANDS
from btc_execution_cost_envelope import DAY, DELAYS, STEP


def scenario(delay, costs):
    return {"delayMs": delay, "quote": [1, 2, 3] if costs is not None else None,
            "fills": [] if costs is None else [
                {"side": side, "requested": "0.015", "status": "filled" if cost is not None else "partial",
                 "filledAtoms": "1500" if cost is not None else "100", "costVsCandleMilliBps": cost}
                for side, cost in zip(("buy", "sell"), costs, strict=True)]}


class BookExecutionCoverageTest(TestCase):
    def test_cost_check_requires_both_separate_full_side_probes(self):
        self.assertEqual(probe_cost(scenario(300, (-300, 5001))), 5001)
        self.assertIsNone(probe_cost(scenario(300, (0, None))))
        self.assertIsNone(probe_cost(scenario(300, None)))
        missing = scenario(300, (-300, 5001))
        missing["fills"].pop()
        with self.assertRaisesRegex(ValueError, "Both"):
            probe_cost(missing)

    def test_missed_and_partial_decisions_stay_in_fixed_population(self):
        book, ioc = [], []
        for i, t in enumerate(range(STEP, DAY, STEP)):
            book.append({"timeUs": t, "priorCandleMove": MOVE_BANDS[0], "unavailableReasons": [] if i < 2 else ["receipt-gap"],
                         "imbalanceDeltaPpm": 1 if i < 2 else None})
            costs = [(2000, -300), (0, None), (0, 0)][i] if i < 3 else None
            ioc.append({"timeUs": t, "scenarios": [scenario(d, costs) for d in DELAYS]})
        result = summarize(pair_decisions(book, ioc, 0))
        self.assertEqual(result["scheduled"], 287)
        self.assertEqual(result["bookInputs"], 2)
        self.assertEqual(result["scenarios"][0], {"delayMs": 300, "bothModeledFull": 2,
                         "bookAndBothModeledFull": 1, "bookAndBothWithinCost": {"2": 1, "5": 1, "10": 1}})
        with self.assertRaisesRegex(ValueError, "schedules"):
            pair_decisions(book, ioc[1:], 0)
