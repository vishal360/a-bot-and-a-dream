import { expect, test } from 'bun:test';
import { HISTORY_HOUR_MS, scoreHistoryPriceOnly } from '../src/btc-history-screen';
import { reproduceBtcHistorySchedule, verifyBtcHistorySchedule } from '../src/btc-history-schedule';
import { DEVELOPMENT_HOURS, DEVELOPMENT_WINDOW, scoreDevelopment, validateDevelopmentData } from '../src/btc-history-development';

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

test('calendar reporting carries a position without charging a second entry at midnight', () => {
  const boundary = Date.UTC(2024, 0, 1);
  const portfolio = scoreHistoryPriceOnly([
    { time: boundary - HISTORY_HOUR_MS, open: 100, close: 120 },
    { time: boundary, open: 130, close: 150 },
  ], [1, 1], 1000, 5);
  expect(portfolio.entries).toBe(1);
  expect(portfolio.calendarYears[0].year).toBe(2023);
  expect(portfolio.calendarYears[1]).toEqual({ year: 2024, netReturn: 0.25 });
  expect(portfolio.calendarYears.reduce((growth, row) => growth * (1 + row.netReturn), 1)).toBeCloseTo(portfolio.equity / 1000);
});

test('development score enumerates fixed costs and comparators and refuses validation hours', () => {
  const sampleBars = Array.from({ length: DEVELOPMENT_HOURS }, (_, index) => ({
    time: DEVELOPMENT_WINDOW.fromMs + index * HISTORY_HOUR_MS,
    open: 100,
    close: index === DEVELOPMENT_HOURS - 1 ? 150 : 100,
  }));
  const breakout = sampleBars.map((_, index) => Number(index === 1));
  const placebos = Array.from({ length: 10 }, (_, i) => ({
    seed: String(20261001 + i), positions: sampleBars.map((_, index) => Number(index === i + 2)),
  }));
  const data = { bars: sampleBars, schedules: { breakout, 'daily-sma': [...breakout], pullback: [...breakout] }, placebos };
  const scenarios = scoreDevelopment(data);
  expect(scenarios.map(row => row.costBps)).toEqual([2, 5, 10]);
  const [example] = scenarios[1].candidates;
  expect(scenarios[1].placebos).toHaveLength(10);
  expect(example.result.calendarYears.map(row => row.year)).toEqual([2021, 2022, 2023]);
  expect(example.result.exposure).toBe(1 / DEVELOPMENT_HOURS);
  expect(example.exposureMatchedMixReturn).toBeCloseTo(scenarios[1].hold.netReturn / DEVELOPMENT_HOURS);
  expect(example.breakoutPlaceboExcess?.every(row => row.excess === 0)).toBe(true);
  expect(() => validateDevelopmentData({ ...data, bars: [...sampleBars, { time: DEVELOPMENT_WINDOW.toMs, open: 10, close: 1000 }] }))
    .toThrow('exactly the completed hours');
  placebos[0].positions[2] = 0;
  expect(() => validateDevelopmentData(data)).toThrow('preserve the breakout exposure');
});

test('rejects missing time and invalid schedule instead of crossing a gap', () => {
  expect(() => scoreHistoryPriceOnly([bars[0], bars[2]], [0, 1], 1_000, 5)).toThrow('discontinuous');
  expect(() => scoreHistoryPriceOnly(bars, [0, 2, 1], 1_000, 5)).toThrow('Invalid target');
  expect(() => scoreHistoryPriceOnly(bars, [0, 1], 1_000, 5)).toThrow('Invalid historical series');
});

test('historical rules see the 100th daily close only at midnight and execute changes next open', () => {
  const market = Array.from({ length: 2403 }, (_, i) => {
    const close = i === 2399 ? '200' : i === 2400 ? '50' : i === 2401 ? '120' : '100';
    return { time: i * HISTORY_HOUR_MS, open: close, high: close, low: close, close };
  });
  const [header, ...rows] = reproduceBtcHistorySchedule(market);
  const columns = header.split(',');
  const at = (hour: number, ...names: string[]) => names.map(name => Number(rows[hour].split(',')[columns.indexOf(name)]));
  expect(at(2398, 'daily_ready', 'daily_uptrend', 'daily_sma_decision')).toEqual([0, 0, 0]);
  expect(at(2399, 'daily_ready', 'daily_uptrend', 'daily_sma_position', 'daily_sma_decision', 'breakout_entry_signal'))
    .toEqual([1, 1, 0, 1, 1]);
  expect(at(2400, 'daily_sma_position', 'breakout_position', 'breakout_exit_signal', 'pullback_position', 'pullback_entry_signal'))
    .toEqual([1, 1, 1, 0, 1]);
  expect(at(2401, 'pullback_position', 'pullback_exit_signal')).toEqual([1, 1]);
  expect(reproduceBtcHistorySchedule(market.slice(0, 2400))).toEqual([header, ...rows.slice(0, 2400)]);
  verifyBtcHistorySchedule(market, [header, ...rows].join('\n'));
  const modified = [...rows];
  const fields = modified[2400].split(',');
  fields[columns.indexOf('pullback_entry_signal')] = '0';
  modified[2400] = fields.join(',');
  expect(() => verifyBtcHistorySchedule(market, [header, ...modified].join('\n'))).toThrow('CSV line 2402');
  expect(() => reproduceBtcHistorySchedule([market[0], market[2]])).toThrow('Discontinuous historical schedule');
});
