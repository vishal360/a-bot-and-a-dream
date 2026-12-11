import { expect, test } from 'bun:test';
import { stageAOpportunityScreen } from '../src/btc-stage-a';
import { breakout3Schedule, breakout6Schedule, dipSchedule, reliefSchedule, squeezeSchedule, strongCloseSchedule } from '../src/btc-stage-a-hypotheses';
import { DEV, tape } from './fixtures/btc-stage-a';

const FUNDING = 'btc-hourly-dip-funding-v1', PRICE = 'btc-hourly-dip-price-v1';
const hours = (closes: number[], funding: number[] = [], highs: number[] = closes) =>
  closes.map((close, i) => ({ high: BigInt(highs[i]), close: BigInt(close), lowFunding: BigInt(funding[i] ?? 0) }));

test('a 50-bps close-to-close fall after warmup holds exactly three opens and consumes the exit close', () => {
  const closes = Array(40).fill(10_000);
  closes[30] = 9_950; // exactly 50 bps
  closes[33] = 9_900; // falls again on the exit close; consumed by the exit
  closes[34] = 9_850;
  const { positions, first } = dipSchedule(hours(closes), PRICE);
  expect(first).toBe(25);
  expect(positions.flatMap((long, i) => long ? [i] : [])).toEqual([31, 32, 33, 35, 36, 37]);
  closes[30] = 9_951; // 49 bps is not enough
  closes[33] = closes[34] = 10_000;
  expect(dipSchedule(hours(closes), PRICE).positions.some(Boolean)).toBe(false);
  const early = Array(40).fill(10_000);
  early[23] = 9_000; // inside warmup
  expect(dipSchedule(hours(early), PRICE).positions.some(Boolean)).toBe(false);
});

test('the funding variant needs the settled boundary to cost a long nothing; the control ignores funding', () => {
  const closes = Array(40).fill(10_000);
  closes[30] = 9_900;
  const paying = Array(40).fill(0);
  paying[30] = -1;
  expect(dipSchedule(hours(closes, paying), FUNDING).positions.some(Boolean)).toBe(false);
  expect(dipSchedule(hours(closes, paying), PRICE).positions.filter(Boolean)).toHaveLength(3);
  paying[30] = 0;
  paying[31] = -1; // a later boundary cannot affect an earlier decision
  expect(dipSchedule(hours(closes, paying), FUNDING).positions.flatMap((long, i) => long ? [i] : [])).toEqual([31, 32, 33]);
});

test('no later bar revises a prefix', () => {
  let state = 7;
  const closes = Array.from({ length: 300 }, () => (state = (state * 1103515245 + 12345) % 2 ** 31, 10_000 + state % 200 - 100));
  const funding = closes.map((_, i) => (i * 37) % 5 - 2);
  for (const rule of [FUNDING, PRICE] as const) {
    const full = dipSchedule(hours(closes, funding), rule).positions;
    expect(full.some(Boolean)).toBe(true);
    for (let n = 1; n <= closes.length; n++) {
      expect(dipSchedule(hours(closes.slice(0, n), funding.slice(0, n)), rule).positions).toEqual(full.slice(0, n));
    }
  }
});

test('the dip rules refuse a tape without hourly funding boundaries', () => {
  const binance = { ...tape(DEV, 'flat'), market: 'binance-btcusdt' as const };
  binance.bars = binance.bars.map(bar => ({ ...bar, funding: bar.time % (8 * 3_600_000) === 0 ? bar.funding : null }));
  expect(() => stageAOpportunityScreen(binance, [FUNDING])).toThrow('Lighter hourly funding');
});

const RELIEF = 'btc-hourly-dip-funding-relief-v1', SHALLOW = 'btc-hourly-dip-shallow-price-v1';

test('the shallow rules enter after a 25-bps fall; relief compares with the exact median of the 24 prior boundaries', () => {
  const closes = Array(40).fill(10_000);
  closes[30] = 9_975; // exactly 25 bps
  const flat = Array(40).fill(0);
  expect(reliefSchedule(hours(closes, flat), SHALLOW).positions.flatMap((long, i) => long ? [i] : [])).toEqual([31, 32, 33]);
  closes[30] = 9_976;
  expect(reliefSchedule(hours(closes, flat), SHALLOW).positions.some(Boolean)).toBe(false);
  closes[30] = 9_975;
  // Prior boundaries 6..29: twelve at -10 and twelve at -20, so the median is -15.
  const funding: number[] = Array.from({ length: 40 }, (_, i) => i >= 6 && i < 30 ? (i % 2 ? -10 : -20) : 0);
  for (const [now, enters] of [[-15, true], [-16, false], [-10, true]] as const) {
    funding[30] = now;
    expect(reliefSchedule(hours(closes, funding), RELIEF).positions.some(Boolean)).toBe(enters);
    expect(reliefSchedule(hours(closes, funding), SHALLOW).positions.some(Boolean)).toBe(true);
  }
  funding[30] = -16;
  funding[31] = 1_000; // a later boundary cannot rescue the decision
  expect(reliefSchedule(hours(closes, funding), RELIEF).positions.some(Boolean)).toBe(false);
});

test('the relief rules do not revise a prefix', () => {
  let state = 11;
  const closes = Array.from({ length: 300 }, () => (state = (state * 1103515245 + 12345) % 2 ** 31, 10_000 + state % 120 - 60));
  const funding = closes.map((_, i) => ((i * 53) % 17) - 8);
  for (const rule of [RELIEF, SHALLOW] as const) {
    const full = reliefSchedule(hours(closes, funding), rule).positions;
    expect(full.some(Boolean)).toBe(true);
    for (let n = 1; n <= closes.length; n++) {
      expect(reliefSchedule(hours(closes.slice(0, n), funding.slice(0, n)), rule).positions).toEqual(full.slice(0, n));
    }
  }
});

const B6F = 'btc-hourly-breakout6-funding-v1', B6P = 'btc-hourly-breakout6-price-v1';

test('a close above the six prior highs enters; equal is not a breakout and an older high is ignored', () => {
  const closes = Array(40).fill(10_000), highs = Array(40).fill(10_010);
  highs[23] = 10_500; // seven hours before the decision: outside the six-hour lookback
  closes[30] = 10_010;
  expect(breakout6Schedule(hours(closes, [], highs), B6P).positions.some(Boolean)).toBe(false);
  closes[30] = 10_011;
  highs[30] = 10_011;
  expect(breakout6Schedule(hours(closes, [], highs), B6P).positions.flatMap((long, i) => long ? [i] : [])).toEqual([31, 32, 33]);
  highs[24] = 10_500; // inside the lookback
  expect(breakout6Schedule(hours(closes, [], highs), B6P).positions.some(Boolean)).toBe(false);
});

test('the breakout6 funding variant applies the same exact median condition; the control ignores it', () => {
  const closes = Array(40).fill(10_000), highs = Array(40).fill(10_010);
  closes[30] = highs[30] = 10_011;
  const funding: number[] = Array.from({ length: 40 }, (_, i) => i >= 6 && i < 30 ? (i % 2 ? -10 : -20) : 0);
  for (const [now, enters] of [[-15, true], [-16, false]] as const) {
    funding[30] = now;
    expect(breakout6Schedule(hours(closes, funding, highs), B6F).positions.some(Boolean)).toBe(enters);
    expect(breakout6Schedule(hours(closes, funding, highs), B6P).positions.some(Boolean)).toBe(true);
  }
});

test('the breakout6 rules do not revise a prefix', () => {
  let state = 5;
  const closes = Array.from({ length: 300 }, () => (state = (state * 1103515245 + 12345) % 2 ** 31, 10_000 + state % 120 - 60));
  const highs = closes.map((c, i) => c + (i * 7) % 11);
  const funding = closes.map((_, i) => ((i * 29) % 13) - 6);
  for (const rule of [B6F, B6P] as const) {
    const full = breakout6Schedule(hours(closes, funding, highs), rule).positions;
    expect(full.some(Boolean)).toBe(true);
    for (let n = 1; n <= closes.length; n++) {
      expect(breakout6Schedule(hours(closes.slice(0, n), funding.slice(0, n), highs.slice(0, n)), rule).positions).toEqual(full.slice(0, n));
    }
  }
});

test('the breakout3 rules use only the three prior highs and the same funding condition', () => {
  const closes = Array(40).fill(10_000), highs = Array(40).fill(10_010);
  highs[26] = 10_500; // four hours back: outside a three-hour lookback, inside six
  closes[30] = highs[30] = 10_011;
  expect(breakout3Schedule(hours(closes, [], highs), 'btc-hourly-breakout3-price-v1').positions.flatMap((long, i) => long ? [i] : []))
    .toEqual([31, 32, 33]);
  expect(breakout6Schedule(hours(closes, [], highs), B6P).positions.some(Boolean)).toBe(false);
  highs[27] = 10_500;
  expect(breakout3Schedule(hours(closes, [], highs), 'btc-hourly-breakout3-price-v1').positions.some(Boolean)).toBe(false);
  highs[27] = 10_010;
  const funding: number[] = Array.from({ length: 40 }, (_, i) => i >= 6 && i < 30 ? (i % 2 ? -10 : -20) : 0);
  funding[30] = -16;
  expect(breakout3Schedule(hours(closes, funding, highs), 'btc-hourly-breakout3-funding-v1').positions.some(Boolean)).toBe(false);
  funding[30] = -15;
  expect(breakout3Schedule(hours(closes, funding, highs), 'btc-hourly-breakout3-funding-v1').positions.some(Boolean)).toBe(true);
  let state = 3;
  const c = Array.from({ length: 300 }, () => (state = (state * 1103515245 + 12345) % 2 ** 31, 10_000 + state % 120 - 60));
  const h = c.map((v, i) => v + (i * 5) % 9), f = c.map((_, i) => ((i * 31) % 11) - 5);
  for (const rule of BREAKOUT3) {
    const full = breakout3Schedule(hours(c, f, h), rule).positions;
    for (let n = 1; n <= c.length; n++) expect(breakout3Schedule(hours(c.slice(0, n), f.slice(0, n), h.slice(0, n)), rule).positions).toEqual(full.slice(0, n));
  }
});
const BREAKOUT3 = ['btc-hourly-breakout3-funding-v1', 'btc-hourly-breakout3-price-v1'] as const;

const SQF = 'btc-hourly-squeeze-funding-v1', SQP = 'btc-hourly-squeeze-price-v1';
const ranged = (closes: number[], highs: number[], lows: number[], funding: number[] = []) =>
  closes.map((close, i) => ({ high: BigInt(highs[i]), low: BigInt(lows[i]), close: BigInt(close), lowFunding: BigInt(funding[i] ?? 0) }));

test('a squeeze needs the six prior hours within 40% of the 24-hour range and an up-close', () => {
  const closes = Array(40).fill(10_000), highs = Array(40).fill(10_010), lows = Array(40).fill(9_990);
  highs[8] = 10_040; lows[9] = 9_990; // decision 30 looks back to hour 6: 24-hour range 50, six-hour range 20 = 40%
  closes[30] = 10_001;
  expect(squeezeSchedule(ranged(closes, highs, lows), SQP).positions.flatMap((long, i) => long ? [i] : [])).toEqual([31, 32, 33]);
  highs[26] = 10_011; // six-hour range 21 > 40% of 50
  expect(squeezeSchedule(ranged(closes, highs, lows), SQP).positions.some(Boolean)).toBe(false);
  highs[26] = 10_010;
  closes[30] = 10_000; // not above the previous close
  expect(squeezeSchedule(ranged(closes, highs, lows), SQP).positions.some(Boolean)).toBe(false);
  closes[30] = 10_001;
  const funding: number[] = Array.from({ length: 40 }, (_, i) => i >= 6 && i < 30 ? (i % 2 ? -10 : -20) : 0);
  funding[30] = -16;
  expect(squeezeSchedule(ranged(closes, highs, lows, funding), SQF).positions.some(Boolean)).toBe(false);
  expect(squeezeSchedule(ranged(closes, highs, lows, funding), SQP).positions.some(Boolean)).toBe(true);
  funding[30] = -15;
  expect(squeezeSchedule(ranged(closes, highs, lows, funding), SQF).positions.some(Boolean)).toBe(true);
});

test('the squeeze rules do not revise a prefix', () => {
  let state = 9;
  // Alternate calm and volatile stretches so compressions occur.
  const c = Array.from({ length: 300 }, (_, i) => (state = (state * 1103515245 + 12345) % 2 ** 31,
    10_000 + (i % 40 < 12 ? state % 7 - 3 : state % 240 - 120)));
  const h = c.map((v, i) => v + 1 + (i * 13) % 3), l = c.map((v, i) => v - 1 - (i * 11) % 3);
  const f = c.map((_, i) => ((i * 17) % 9) - 4);
  for (const rule of [SQF, SQP] as const) {
    const full = squeezeSchedule(ranged(c, h, l, f), rule).positions;
    expect(full.some(Boolean)).toBe(true);
    for (let n = 1; n <= c.length; n++) expect(squeezeSchedule(ranged(c.slice(0, n), h.slice(0, n), l.slice(0, n), f.slice(0, n)), rule).positions).toEqual(full.slice(0, n));
  }
});

const SCF = 'btc-hourly-strong-close-funding-v1', SCP = 'btc-hourly-strong-close-price-v1';

test('a strong close needs the top fifth of a range at least the 24-hour median', () => {
  const closes = Array(40).fill(10_000), highs = Array(40).fill(10_010), lows = Array(40).fill(9_990);
  for (let i = 6; i < 18; i++) highs[i] = 10_030; // twelve prior ranges of 40 and twelve of 20: median 30
  highs[30] = 10_010; lows[30] = 9_980; closes[30] = 10_004; // range 30, close at exactly 80%
  expect(strongCloseSchedule(ranged(closes, highs, lows), SCP).positions.flatMap((long, i) => long ? [i] : [])).toEqual([31, 32, 33]);
  closes[30] = 10_003; // below the top fifth
  expect(strongCloseSchedule(ranged(closes, highs, lows), SCP).positions.some(Boolean)).toBe(false);
  closes[30] = 10_010; lows[30] = 9_981; // range 29 < median 30
  expect(strongCloseSchedule(ranged(closes, highs, lows), SCP).positions.some(Boolean)).toBe(false);
  lows[30] = 9_980;
  const funding: number[] = Array.from({ length: 40 }, (_, i) => i >= 6 && i < 30 ? (i % 2 ? -10 : -20) : 0);
  funding[30] = -16;
  expect(strongCloseSchedule(ranged(closes, highs, lows, funding), SCF).positions.some(Boolean)).toBe(false);
  expect(strongCloseSchedule(ranged(closes, highs, lows, funding), SCP).positions.some(Boolean)).toBe(true);
  funding[30] = -15;
  expect(strongCloseSchedule(ranged(closes, highs, lows, funding), SCF).positions.some(Boolean)).toBe(true);
});

test('the strong-close rules do not revise a prefix', () => {
  let state = 13;
  const c = Array.from({ length: 300 }, () => (state = (state * 1103515245 + 12345) % 2 ** 31, 10_000 + state % 120 - 60));
  const h = c.map((v, i) => v + (i * 7) % 5), l = c.map((v, i) => v - 1 - (i * 13) % 40);
  const f = c.map((_, i) => ((i * 19) % 7) - 3);
  for (const rule of [SCF, SCP] as const) {
    const full = strongCloseSchedule(ranged(c, h, l, f), rule).positions;
    expect(full.some(Boolean)).toBe(true);
    for (let n = 1; n <= c.length; n++) expect(strongCloseSchedule(ranged(c.slice(0, n), h.slice(0, n), l.slice(0, n), f.slice(0, n)), rule).positions).toEqual(full.slice(0, n));
  }
});
