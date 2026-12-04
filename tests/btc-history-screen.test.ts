import { expect, test } from 'bun:test';
import { HISTORY_HOUR_MS, scoreHistoryPriceOnly } from '../src/btc-history-screen';

const bars = [
  { time: 0, open: 90, close: 100 },
  { time: HISTORY_HOUR_MS, open: 110, close: 150 },
  { time: 2 * HISTORY_HOUR_MS, open: 121, close: 130 },
];

test('uses next opens and charges one cost per side', () => {
  const cost = 0.0005, equity = 1_000;
  const notional = equity / (1 + cost);
  const exitNotional = notional * 121 / 110;
  const result = scoreHistoryPriceOnly(bars, [0, 1, 0], equity, 5);
  expect(result.equity).toBeCloseTo(exitNotional * (1 - cost), 9);
  expect(result.executionCost).toBeCloseTo((notional + exitNotional) * cost, 9);
  expect(result.turnover).toBeCloseTo((notional + exitNotional) / equity, 9);
  expect(result.maxDrawdown).toBeCloseTo(1 - 121 * (1 - cost) / 150, 9);
  expect(result.closedTrades).toBe(1);
  expect(result.exposure).toBe(1 / 3);
});

test('marks a terminal long without charging a fictional exit', () => {
  const result = scoreHistoryPriceOnly(bars, [0, 1, 1], 1_000, 5);
  expect(result.equity).toBeCloseTo(1_000 / 1.0005 * 130 / 110, 9);
  expect(result.openAtEnd).toBe(true);
  expect(result.closedTrades).toBe(0);
  expect(scoreHistoryPriceOnly(bars, [0, 0, 0], 1_000, 10).equity).toBe(1_000);
});

test('rejects missing time and invalid schedule instead of crossing a gap', () => {
  expect(() => scoreHistoryPriceOnly([bars[0], bars[2]], [0, 1], 1_000, 5)).toThrow('discontinuous');
  expect(() => scoreHistoryPriceOnly(bars, [0, 2, 1], 1_000, 5)).toThrow('Invalid target');
  expect(() => scoreHistoryPriceOnly(bars, [0, 1], 1_000, 5)).toThrow('Invalid historical series');
});
