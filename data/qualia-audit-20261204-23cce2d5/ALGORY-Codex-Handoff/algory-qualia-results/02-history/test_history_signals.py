"""Synthetic tests for fixed signals; no observed-market P&L."""
import json
import unittest
from pathlib import Path
from history_signals import DAY_MS, HOUR_MS, RULES, generate_signals
from prepare_history import year_summaries

FIXTURE = json.loads((Path(__file__).resolve().parent / 'fixtures/signal-golden.json').read_text())


def bar(index, close, high=None, low=None):
    value = str(close)
    return {'open_time_ms': index * HOUR_MS, 'open': value, 'close': value,
            'high': str(close if high is None else high), 'low': str(close if low is None else low)}


def daily_fixture():
    spec = FIXTURE['daily_pullback']
    bars = [bar(day * 24 + hour, 101 + day) for day in range(spec['complete_days']) for hour in range(24)]
    bars.extend([bar(2400, spec['pullback_close']), bar(2401, spec['recovery_close'])])
    return bars


class SignalTests(unittest.TestCase):
    def test_breakout_warmup_strict_threshold_and_next_open(self):
        spec = FIXTURE['breakout']
        bars = [bar(i, spec['warmup_price']) for i in range(spec['warmup_hours'])]
        bars += [bar(24, spec['entry_close']), bar(25, spec['exit_close']), bar(26, spec['exit_close'])]
        signals = generate_signals(bars)
        self.assertEqual(sum(x['breakout_entry_signal'] for x in signals), 1)
        self.assertEqual(signals[24]['breakout_entry_signal'], 1)
        self.assertEqual(signals[24]['breakout_position'], 0)
        self.assertEqual(signals[25]['breakout_position'], 1)
        self.assertEqual(signals[25]['breakout_exit_signal'], 1)
        self.assertEqual(signals[26]['breakout_position'], 0)
        equal = generate_signals([bar(i, 100) for i in range(26)])
        self.assertFalse(any(x['breakout_entry_signal'] for x in equal))

    def test_daily_availability_and_pullback_exit(self):
        signals = generate_signals(daily_fixture())
        i = FIXTURE['daily_pullback']['expected_daily_ready_hour_index']
        self.assertEqual(signals[i-1]['daily_ready'], 0)
        self.assertEqual(signals[i]['daily_ready'], 1)
        self.assertEqual(signals[i]['daily_sma_decision'], 1)
        self.assertEqual(signals[i]['daily_sma_position'], 0)
        self.assertEqual(signals[i+1]['daily_sma_position'], 1)
        self.assertEqual(signals[i+1]['pullback_entry_signal'], 1)
        self.assertEqual(signals[i+1]['pullback_position'], 0)
        self.assertEqual(signals[i+2]['pullback_position'], 1)
        self.assertEqual(signals[i+2]['pullback_exit_signal'], 1)

    def test_pullback_uses_population_standard_deviation(self):
        bars = daily_fixture()[:2400]
        bars += [bar(i, 200) for i in range(2400, 2423)]
        bars += [bar(2423, 224), bar(2424, '191.3')]
        signals = generate_signals(bars)
        self.assertEqual(signals[2424]['daily_uptrend'], 1)
        self.assertEqual(signals[2424]['pullback_entry_signal'], 1)

    def test_pullback_exits_when_daily_uptrend_fails(self):
        bars = daily_fixture()[:2401]
        bars += [bar(i, 190 - 4 * (i - 2400)) for i in range(2401, 2424)]
        signals = generate_signals(bars)
        self.assertEqual(signals[2400]['pullback_entry_signal'], 1)
        self.assertEqual(sum(x['pullback_exit_signal'] for x in signals[2401:-1]), 0)
        self.assertEqual(signals[-1]['daily_uptrend'], 0)
        self.assertEqual(signals[-1]['pullback_exit_signal'], 1)

    def test_future_mutation_cannot_change_earlier_decisions(self):
        bars = daily_fixture() + [bar(i, 210) for i in range(2402, 2430)]
        changed = [dict(r) for r in bars]
        for i in range(2403, len(changed)):
            for field in ('open', 'high', 'low', 'close'):
                changed[i][field] = '9999'
        first, second = generate_signals(bars), generate_signals(changed)
        self.assertEqual(first[:2403], second[:2403])

    def test_year_boundary_preserves_position_and_execution_timing(self):
        prior = {'open_time_ms': 1640991600000}
        after = {'open_time_ms': 1640995200000}
        for rule in RULES:
            prior.update({f'{rule}_position': 0, f'{rule}_entry_signal': int(rule == 'breakout'), f'{rule}_exit_signal': 0})
            after.update({f'{rule}_position': int(rule == 'breakout'), f'{rule}_entry_signal': 0, f'{rule}_exit_signal': 0})
        summaries = {(r['year'], r['rule']): r for r in year_summaries([prior, after])}
        self.assertEqual(summaries[(2021, 'breakout')]['entry_signals'], 1)
        self.assertEqual(summaries[(2021, 'breakout')]['executed_entries'], 0)
        self.assertEqual(summaries[(2022, 'breakout')]['executed_entries'], 1)
        self.assertEqual(summaries[(2022, 'breakout')]['long_hours'], 1)

    def test_reject_gap_duplicate_and_unordered(self):
        rows = [bar(0, 100), bar(1, 100), bar(2, 100)]
        for invalid in ([rows[0], rows[2]], [rows[0], rows[1], rows[1]], [rows[1], rows[0]]):
            with self.assertRaisesRegex(ValueError, 'gap_duplicate_or_out_of_order'):
                generate_signals(invalid)

    def test_partial_first_day_does_not_count_for_sma(self):
        bars = [bar(i, 100 + i // 24) for i in range(1, 24 * 101)]
        signals = generate_signals(bars)
        self.assertEqual(signals[-25]['daily_ready'], 0)
        self.assertEqual(signals[-1]['daily_ready'], 1)


if __name__ == '__main__':
    unittest.main()
