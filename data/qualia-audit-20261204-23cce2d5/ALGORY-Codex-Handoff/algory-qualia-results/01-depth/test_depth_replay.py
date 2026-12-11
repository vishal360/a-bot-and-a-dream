import json
import unittest
from decimal import Decimal
from pathlib import Path

from depth_replay import Book, parse_events, replay_minute, timestamp_ns
from proxy_join import boundary_quote

HERE = Path(__file__).resolve().parent
MINUTE = '2026-05-01T00:00:00Z'
FIXTURE = json.loads((HERE / 'ioc-known-answer.json').read_text())


def line(second, message):
    return f'2026-05-01T00:00:{second}Z '.encode() + json.dumps(message).encode() + b'\n'


def update(begin, end, bids=None, asks=None):
    return {'type': 'update/order_book', 'channel': 'order_book:1', 'order_book': {
        'begin_nonce': begin, 'nonce': end, 'bids': bids or [], 'asks': asks or []}}


class ReplayTests(unittest.TestCase):
    def test_known_answer_two_level_partial_ioc(self):
        book = Book.snapshot(FIXTURE['snapshot'])
        order, expected = FIXTURE['order'], FIXTURE['expected']
        result = book.sweep(order['side'], Decimal(order['size']), Decimal(order['limit_price']))
        self.assertEqual(result['filled'], Decimal(expected['filled']))
        self.assertEqual(result['remaining'], Decimal(expected['remaining']))
        self.assertEqual(sum(price * qty for price, qty in result['levels']), Decimal(expected['notional']))
        self.assertEqual(result['vwap'], Decimal(expected['notional']) / Decimal(expected['filled']))
        self.assertEqual(result['levels'], [(Decimal(p), Decimal(q)) for p, q in expected['levels']])
        self.assertEqual(book.mid(), Decimal(expected['decision_mid']))

    def test_zero_deletes_and_other_levels_survive(self):
        book = Book.snapshot(FIXTURE['snapshot'])
        book.update(update(10, 11, asks=[{'price': '100', 'size': '0'}]))
        self.assertNotIn(Decimal('100'), book.asks)
        self.assertEqual(min(book.asks), Decimal('101'))

    def test_reject_crossed_and_broken_nonce(self):
        book = Book.snapshot(FIXTURE['snapshot'])
        with self.assertRaisesRegex(ValueError, 'crossed_book'):
            book.update(update(10, 11, bids=[{'price': '100', 'size': '1'}]))
        self.assertEqual(book.nonce, 10)
        self.assertEqual(max(book.bids), Decimal('99'))
        with self.assertRaisesRegex(ValueError, 'broken_nonce_chain'):
            book.update(update(9, 11))

    def test_missing_snapshot_refuses(self):
        payload = line('04.900', update(10, 11)) + line('05.900', update(11, 12))
        report, fills, _ = replay_minute(payload, MINUTE)
        self.assertEqual(report['invalid_reason'], 'missing_snapshot')
        self.assertTrue(all(r['status'] == 'refused' for r in fills))

    def test_nonce_break_refuses_arrival_and_later_orders(self):
        payload = (line('04.900', FIXTURE['snapshot']) + line('05.100', update(7, 11))
                   + line('59.900', update(11, 12)))
        report, fills, _ = replay_minute(payload, MINUTE)
        self.assertEqual(report['invalid_reason'], 'broken_nonce_chain')
        self.assertTrue(all(r['status'] == 'refused' for r in fills))

    def test_stale_and_beyond_last_refused(self):
        payload = (line('00.000', FIXTURE['snapshot']) + line('54.900', update(10, 11))
                   + line('55.100', update(11, 12)))
        report, fills, _ = replay_minute(payload, MINUTE)
        self.assertGreater(report['refusals']['stale_observation'], 0)
        self.assertGreater(report['refusals']['beyond_last_observation'], 0)
        self.assertTrue(all(r['status'] == 'refused' for r in fills))

    def test_gap_crossing_refused_even_when_both_quotes_fresh(self):
        payload = (line('04.500', FIXTURE['snapshot']) + line('05.600', update(10, 11))
                   + line('59.000', update(11, 12)))
        _, fills, _ = replay_minute(payload, MINUTE)
        crossing = [r for r in fills if r['decision_time'].endswith('05.000000000Z') and r['network_delay_ms'] == 500]
        self.assertTrue(all(r['refusal'] == 'gap_between_decision_and_arrival' for r in crossing))

    def test_out_of_order_receive_is_rejected(self):
        payload = line('05.000', FIXTURE['snapshot']) + line('04.999', update(10, 11))
        with self.assertRaisesRegex(ValueError, 'receive_order'):
            parse_events(payload, MINUTE)

    def test_boundary_requires_continuous_bracketing_quotes(self):
        prior = line('59.900', FIXTURE['snapshot'])
        current = line('00.100', update(10, 11)).replace(b'T00:00:', b'T00:01:')
        slices = [(prior, MINUTE), (current, '2026-05-01T00:01:00Z')]
        boundary = timestamp_ns('2026-05-01T00:01:00Z')
        quote, reason = boundary_quote(slices, boundary)
        self.assertEqual(reason, '')
        self.assertEqual(quote['mid'], Decimal('99.5'))
        self.assertEqual(boundary_quote(slices[:1], boundary)[1], 'next_minute_unavailable')
        broken = line('00.100', update(9, 11)).replace(b'T00:00:', b'T00:01:')
        self.assertEqual(boundary_quote([slices[0], (broken, slices[1][1])], boundary)[1], 'broken_nonce_chain')

    def test_contiguous_history_supplies_snapshot(self):
        prior = line('59.900', FIXTURE['snapshot'])
        current = (line('00.100', update(10, 11)) + line('05.000', update(11, 12))
                   + line('59.900', update(12, 13))).replace(b'T00:00:', b'T00:01:')
        minute = '2026-05-01T00:01:00Z'
        no_seed, no_fills, _ = replay_minute(current, minute)
        self.assertEqual(no_seed['invalid_reason'], 'missing_snapshot')
        seeded, fills, _ = replay_minute(current, minute, history=[(prior, MINUTE)])
        self.assertEqual(seeded['invalid_reason'], '')
        self.assertTrue(any(r['status'] != 'refused' for r in fills))
        with self.assertRaisesRegex(ValueError, 'missing_source_minute'):
            replay_minute(current, minute, history=[(prior, '2026-04-30T00:00:00Z')])

    def test_nanosecond_timestamp_order_and_channel(self):
        payload = line('04.999999901', FIXTURE['snapshot']) + line('04.999999900', update(10, 11))
        with self.assertRaisesRegex(ValueError, 'receive_order'):
            parse_events(payload, MINUTE)
        wrong = dict(FIXTURE['snapshot'], channel='order_book:2')
        report, fills, _ = replay_minute(line('04.900', wrong) + line('59.000', update(10, 11)), MINUTE)
        self.assertEqual(report['invalid_reason'], 'wrong_channel')
        self.assertTrue(all(r['status'] == 'refused' for r in fills))


if __name__ == '__main__':
    unittest.main()
