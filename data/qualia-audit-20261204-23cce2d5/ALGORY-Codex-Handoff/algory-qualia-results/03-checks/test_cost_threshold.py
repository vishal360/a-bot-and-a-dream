import copy
import json
import unittest
from decimal import Decimal
from pathlib import Path

from cost_threshold import compute, net_excess

FIXTURE = json.loads((Path(__file__).resolve().parent / 'cost-stress-fixtures.json').read_text())
CAPITAL = FIXTURE['reference_capital_usdt']
CASES = {case['id']: case for case in FIXTURE['cases']}


class CostThresholdTests(unittest.TestCase):
    def test_golden_signed_funding_and_roots(self):
        for case in FIXTURE['cases']:
            with self.subTest(case=case['id']):
                result = compute(case, CAPITAL)
                self.assertEqual(result['funding_difference_bps'], Decimal(case['expected_funding_difference_bps']))
                expected = case['expected_break_even_bps']
                self.assertEqual(result['break_even_bps'], Decimal(expected) if expected is not None else None)
                self.assertEqual(result['classification'], case['expected_classification'])
                if expected is not None:
                    self.assertEqual(net_excess(result, expected), 0)

    def test_positive_rate_long_pays_and_negative_rate_long_receives(self):
        paid = compute(CASES['positive_funding_drag'], CAPITAL)
        received = compute(CASES['negative_funding_credit'], CAPITAL)
        self.assertEqual(paid['candidate_funding_bps'], Decimal('-10'))
        self.assertEqual(received['candidate_funding_bps'], Decimal('10'))
        self.assertEqual(paid['benchmark_funding_bps'], 0)
        self.assertEqual(received['benchmark_funding_bps'], 0)

    def test_benchmark_funding_is_subtracted(self):
        result = compute(CASES['benchmark_pays_more_funding'], CAPITAL)
        self.assertEqual(result['candidate_funding_bps'], -5)
        self.assertEqual(result['benchmark_funding_bps'], -10)
        self.assertEqual(result['funding_difference_bps'], 5)

    def test_both_sides_trade_cost_on_notional(self):
        result = compute(CASES['positive_funding_drag'], CAPITAL)
        self.assertEqual(result['candidate_turnover'], 4)
        self.assertEqual(result['benchmark_turnover'], 2)
        self.assertEqual(net_excess(result, '5'), 10)
        self.assertEqual(net_excess(result, '10'), 0)

    def test_zero_turnover_edge_and_favorable_turnover(self):
        equal = compute(CASES['equal_turnover'], CAPITAL)
        self.assertIsNone(equal['break_even_bps'])
        self.assertEqual(net_excess(equal, '2'), net_excess(equal, '10'))
        favorable = compute(CASES['lower_candidate_turnover'], CAPITAL)
        self.assertLess(net_excess(favorable, '2'), 0)
        self.assertGreater(net_excess(favorable, '5'), 0)

    def test_reject_duplicates_floats_bad_cost_and_short_positions(self):
        case = copy.deepcopy(CASES['positive_funding_drag'])
        case['settlements'].append(case['settlements'][0])
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            compute(case, CAPITAL)
        case = copy.deepcopy(CASES['positive_funding_drag'])
        case['settlements'][0]['candidate_btc'] = '-1'
        with self.assertRaisesRegex(ValueError, 'position'):
            compute(case, CAPITAL)
        case['gross_excess_bps'] = 0.1
        with self.assertRaisesRegex(TypeError, 'strings'):
            compute(case, CAPITAL)
        with self.assertRaisesRegex(ValueError, 'cost'):
            net_excess(compute(CASES['equal_turnover'], CAPITAL), '-1')


if __name__ == '__main__':
    unittest.main()
