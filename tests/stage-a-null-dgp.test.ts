// Isolation: synthetic tapes only; no venue, network, live data or statistics worker.
import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateStageATape } from '../src/btc-stage-a';
import { NULL_DGPS, nullTape, signStream, wilson95, type NullCalibrationPlan } from '../scripts/stage-a-null-dgp';

const ROOT = resolve(import.meta.dir, '..');
const plan = JSON.parse(readFileSync(resolve(ROOT, 'research/stage_a_null_calibration_plan.json'), 'utf8')) as NullCalibrationPlan;
const HOUR = 3_600_000, DAY = 24 * HOUR;

test('every null process yields a tape the production validator accepts', () => {
  for (const dgp of NULL_DGPS) {
    const tape = nullTape(plan, dgp, 'smoke', 0);
    expect(validateStageATape(tape)).toEqual({ market: 'lighter-btc-1', hours: 90 * 24,
      window: { fromMs: plan.gate.windowFromMs, toMs: plan.gate.windowFromMs + 90 * DAY } });
    expect(tape.market).toBe('lighter-btc-1');
    expect(tape.bars).toHaveLength(plan.gate.horizonDays * 24);
  }
});

test('tapes are deterministic and keyed by seed set and family index', () => {
  for (const dgp of NULL_DGPS) {
    const a = JSON.stringify(nullTape(plan, dgp, 'measurement', 3));
    expect(JSON.stringify(nullTape(plan, dgp, 'measurement', 3))).toBe(a);
    const closes = (json: string) => (JSON.parse(json).bars as { close: string }[]).map(bar => bar.close).join(',');
    expect(closes(JSON.stringify(nullTape(plan, dgp, 'measurement', 4)))).not.toBe(closes(a));
    expect(closes(JSON.stringify(nullTape(plan, dgp, 'confirmation', 3)))).not.toBe(closes(a));
  }
});

test('bars are consistent OHLC with a continuous open-to-close chain', () => {
  for (const dgp of NULL_DGPS) {
    const { bars } = nullTape(plan, dgp, 'measurement', 7);
    expect(bars[0].open).toBe(plan.pricePath.initialPrice.toFixed(2));
    bars.forEach((bar, i) => {
      const [open, high, low, close] = [bar.open, bar.high, bar.low, bar.close].map(Number);
      expect(high).toBeGreaterThanOrEqual(Math.max(open, close));
      expect(low).toBeLessThanOrEqual(Math.min(open, close));
      expect(bar.time).toBe(plan.gate.windowFromMs + i * HOUR);
      if (i > 0) expect(bar.open).toBe(bars[i - 1].close);
    });
  }
});

test('iid and volatility-regime tapes carry zero funding on every bar', () => {
  for (const dgp of ['iid', 'volatility-regimes'] as const) {
    for (const bar of nullTape(plan, dgp, 'measurement', 1).bars) expect(bar.funding).toEqual({ lowMicrosPerBtc: '0', highMicrosPerBtc: '0' });
  }
});

test('dependent-residual funding is a daily constant multiple of the pinned unit', () => {
  const unit = plan.dgps['dependent-residual'].fundingMicrosPerBtcPerUnit;
  const { bars } = nullTape(plan, 'dependent-residual', 'measurement', 2);
  const seen = new Set<number>();
  for (let day = 0; day < plan.gate.horizonDays; day++) {
    const hours = bars.slice(day * 24, day * 24 + 24);
    const value = hours[0].funding!.lowMicrosPerBtc;
    for (const bar of hours) expect(bar.funding).toEqual({ lowMicrosPerBtc: value, highMicrosPerBtc: value });
    const multiple = Number(value) / unit;
    expect(Number.isInteger(multiple)).toBe(true);
    expect(Math.abs(multiple)).toBeLessThanOrEqual(27);
    seen.add(multiple);
  }
  expect(seen.size).toBeGreaterThan(3);
  // Consecutive days share 26 of 27 signs, so the moving sum changes by -2, 0 or +2.
  for (let day = 1; day < plan.gate.horizonDays; day++) {
    const step = (Number(bars[day * 24].funding!.lowMicrosPerBtc) - Number(bars[(day - 1) * 24].funding!.lowMicrosPerBtc)) / unit;
    expect([-2, 0, 2]).toContain(step);
  }
});

test('hourly simple returns have mean within 4 standard errors of zero', () => {
  for (const dgp of NULL_DGPS) {
    const returns: number[] = [];
    for (let family = 0; returns.length < 2000; family++) {
      for (const bar of nullTape(plan, dgp, 'measurement', family).bars) returns.push(Number(bar.close) / Number(bar.open) - 1);
    }
    const mean = returns.reduce((sum, x) => sum + x, 0) / returns.length;
    const sd = Math.sqrt(returns.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (returns.length - 1));
    expect(Math.abs(mean)).toBeLessThan(4 * sd / Math.sqrt(returns.length));
  }
});

test('volatility regimes show both pinned substep scales', () => {
  const { bars } = nullTape(plan, 'volatility-regimes', 'measurement', 0, 360);
  const ranges = bars.map(bar => (Number(bar.high) - Number(bar.low)) / Number(bar.open));
  const { substepReturnLow, substepReturnHigh } = plan.dgps['volatility-regimes'];
  // A low-regime hour can never range beyond 12 low substeps; 4 high substeps exceed that, so only the high regime can.
  expect(Math.max(...ranges)).toBeGreaterThan(4 * substepReturnHigh);
  const quietDays = Array.from({ length: 360 }, (_, day) => Math.max(...ranges.slice(day * 24, day * 24 + 24)))
    .filter(range => range <= 12.1 * substepReturnLow).length;
  expect(quietDays).toBeGreaterThan(10);
});

test('signStream is reproducible and reads sha256(key|0) most-significant bit first', () => {
  const key = 'algory-stage-a-null-calibration-v1|smoke|iid|0|price';
  const block0 = createHash('sha256').update(`${key}|0`).digest();
  const block1 = createHash('sha256').update(`${key}|1`).digest();
  const expected = [...block0, ...block1].flatMap(byte => Array.from({ length: 8 }, (_, k) => (byte >> (7 - k)) & 1));
  const stream = signStream(key);
  expect(Array.from({ length: 512 }, () => stream.bit())).toEqual(expected);
  const words = signStream(key);
  expect(words.uint32()).toBe(block0.readUInt32BE(0));
  expect(words.uint32()).toBe(block0.readUInt32BE(4));
  const mixed = signStream(key);
  mixed.bit();
  expect(mixed.uint32()).toBe(Number((BigInt('0x' + block0.subarray(0, 5).toString('hex')) >> 7n) & 0xffffffffn));
});

test('wilson95 matches the closed-form Wilson score interval', () => {
  const [low, high] = wilson95(10, 200);
  expect(Math.abs(low - 0.0274)).toBeLessThan(0.0005);
  expect(Math.abs(high - 0.0898)).toBeLessThan(0.0005);
  expect(wilson95(0, 200)[0]).toBe(0);
  expect(wilson95(200, 200)[1]).toBe(1);
  expect(() => wilson95(3, 0)).toThrow();
});

test('generation inputs outside the plan are refused', () => {
  expect(() => nullTape(plan, 'garch' as never, 'smoke', 0)).toThrow();
  expect(() => nullTape(plan, 'iid', 'holdout', 0)).toThrow();
  expect(() => nullTape(plan, 'iid', 'smoke', 2)).toThrow();
  expect(() => nullTape(plan, 'iid', 'measurement', 200)).toThrow();
  expect(() => nullTape(plan, 'iid', 'measurement', 0, 89)).toThrow();
});

test('the generator uses no transcendental Math functions', () => {
  const source = readFileSync(resolve(ROOT, 'scripts/stage-a-null-dgp.ts'), 'utf8');
  expect(source.match(/Math\.(log|exp|sin|cos)/g)).toBeNull();
  expect((source.match(/Math\.sqrt/g) ?? []).length).toBeLessThanOrEqual(1);
});
