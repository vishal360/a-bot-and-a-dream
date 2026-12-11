"""Golden accounting checks for the synthetic execution fixture."""
import copy
import json
from decimal import Decimal
from pathlib import Path
import unittest

from execution_fixture import simulate, timestamp

FIXTURES = json.loads((Path(__file__).parent / 'fixtures' / 'execution-golden.json').read_text())['cases']


class ExecutionFixtureTests(unittest.TestCase):
    def test_golden_accounting_and_funding(self):
        for case in FIXTURES:
            with self.subTest(case=case['name']):
                result = simulate(case)
                for field, expected in case['expected'].items():
                    self.assertEqual(result[field], Decimal(expected), field)
                payments = [event['payment'] for event in result['ledger'] if event['kind'] == 'funding']
                self.assertEqual(payments, [Decimal(x) for x in case['expected_funding_payments']])
                self.assertEqual(result['net_pnl'], result['gross_pnl'] - result['costs'] + result['funding_pnl'])

    def test_decisions_complete_and_fills_at_next_open(self):
        for case in FIXTURES:
            result = simulate(case)
            for event in result['ledger']:
                index = event['source_index']
                if event['kind'] == 'decision':
                    self.assertEqual(timestamp(event['time']), timestamp(case['bars'][index]['end']))
                elif event['kind'] == 'fill':
                    self.assertEqual(timestamp(event['time']), timestamp(case['bars'][index + 1]['start']))
                    self.assertGreaterEqual(timestamp(event['time']), timestamp(case['bars'][index]['end']))
                    self.assertEqual(event['price'], Decimal(case['bars'][index + 1]['open']))
                    self.assertEqual(case['bars'][index]['target'], int(event['position']))

    def test_coincident_settlements_charge_prior_holding(self):
        case = FIXTURES[0]
        result = simulate(case)
        for instant, expected_position in [('2024-01-01T01:00:00Z', 0), ('2024-01-01T02:00:00Z', 1)]:
            same_time = [e for e in result['ledger'] if timestamp(e['time']) == timestamp(instant)]
            self.assertEqual([e['kind'] for e in same_time], ['funding', 'decision', 'fill'])
            self.assertEqual(same_time[0]['position'], Decimal(expected_position))

    def test_each_settlement_once_including_subhour(self):
        case = FIXTURES[0]
        settlements = [e for e in simulate(case)['ledger'] if e['kind'] == 'funding']
        self.assertEqual(len(settlements), len(case['funding']))
        self.assertEqual([e['source_index'] for e in settlements], list(range(len(case['funding']))))
        self.assertEqual([timestamp(e['time']) for e in settlements], [timestamp(f['time']) for f in case['funding']])

    def test_missing_bar_cannot_be_crossed(self):
        case = copy.deepcopy(FIXTURES[0])
        case['bars'][1]['start'] = '2024-01-01T01:10:00Z'
        with self.assertRaisesRegex(ValueError, 'contiguous'):
            simulate(case)

    def test_duplicate_settlement_is_rejected(self):
        case = copy.deepcopy(FIXTURES[0])
        case['funding'].append(copy.deepcopy(case['funding'][1]))
        with self.assertRaisesRegex(ValueError, 'unique'):
            simulate(case)

    def test_no_funding_or_turnover_while_flat(self):
        result = simulate(FIXTURES[2])
        self.assertEqual(result['funding_pnl'], Decimal(0))
        self.assertEqual(result['turnover'], Decimal(0))
        self.assertTrue(all(e['payment'] == 0 for e in result['ledger'] if e['kind'] == 'funding'))

    def test_final_decision_does_not_force_liquidation(self):
        case = FIXTURES[1]
        result = simulate(case)
        fills = [e for e in result['ledger'] if e['kind'] == 'fill']
        self.assertEqual(len(fills), 1)
        self.assertEqual(result['terminal_position'], Decimal(1))
        self.assertEqual(result['terminal_equity'], Decimal('1006.315'))

    def test_future_changes_do_not_rewrite_past_events(self):
        case = FIXTURES[0]
        altered = copy.deepcopy(case)
        altered['bars'][2].update(open='150', close='200', target=1)
        altered['funding'][3].update(mark='200', rate='0.09')
        cutoff = timestamp(case['bars'][1]['end'])
        before = [e for e in simulate(case)['ledger'] if timestamp(e['time']) < cutoff]
        after = [e for e in simulate(altered)['ledger'] if timestamp(e['time']) < cutoff]
        self.assertEqual(before, after)

    def test_out_of_range_funding_rejected(self):
        case = copy.deepcopy(FIXTURES[0])
        case['funding'][0]['time'] = '2023-12-31T23:59:59Z'
        with self.assertRaisesRegex(ValueError, 'in-range'):
            simulate(case)

    def test_decimal_inputs_must_not_be_binary_floats(self):
        case = copy.deepcopy(FIXTURES[0])
        case['one_way_cost_rate'] = 0.001
        with self.assertRaisesRegex(ValueError, 'strings'):
            simulate(case)


if __name__ == '__main__':
    unittest.main()
