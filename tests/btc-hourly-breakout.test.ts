import { test, expect } from 'bun:test';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BTC_HOURLY_BREAKOUT, aggregateCompleteHours, evaluateHourlyBreakout, type BreakoutSignal } from '../src/btc-hourly-breakout';
import type { Kline } from '../src/backtest-klines';

const H = 3_600_000, F = 300_000, T0 = Date.UTC(2026, 7, 30);
const hour = (i: number, close: number, over: Partial<Kline> = {}): Kline => ({ openTime: T0 + i * H, open: close, high: close + 1, low: close - 1, close, volume: 3, closeTime: T0 + i * H + H - 1, ...over });
const series = (closes: number[]) => closes.map((c, i) => hour(i, c));
const five = (h: number, k: number, price: number, over: Partial<Kline> = {}): Kline => {
  const openTime = T0 + h * H + k * F;
  return { openTime, open: price, high: price + 2, low: price - 1, close: price + 1, volume: 0.5, closeTime: openTime + F - 1, ...over };
};
const actions = (d: BreakoutSignal[]) => d.map(x => x.action);

test('only strictly complete aligned hours are built from 5-minute candles', () => {
  const candles: Kline[] = [];
  for (let h = 0; h < 3; h++) for (let k = 0; k < 12; k++) if (!(h === 1 && k === 7)) candles.push(five(h, k, 100 + h * 10 + k));
  const { bars, incompleteHours } = aggregateCompleteHours(candles);
  expect(incompleteHours).toBe(1);
  expect(bars.map(b => b.openTime)).toEqual([T0, T0 + 2 * H]);
  expect(bars[0]).toEqual({ openTime: T0, open: 100, high: 113, low: 99, close: 112, volume: 6, closeTime: T0 + H - 1 });
  const bad: [Partial<Kline>, string][] = [[{ openTime: T0 + 1 }, 'aligned'], [{ closeTime: T0 + F }, 'closeTime'], [{ high: 50 }, 'OHLC'], [{ volume: -1 }, 'volume'], [{ close: NaN }, 'non-finite'], [{ low: 0 }, 'positive']];
  for (const [over, message] of bad) expect(() => aggregateCompleteHours([five(0, 0, 100, over)])).toThrow(message);
  expect(() => aggregateCompleteHours([five(0, 1, 100), five(0, 0, 100)])).toThrow('strictly increasing');
  expect(() => aggregateCompleteHours([five(0, 0, 100), five(0, 0, 100)])).toThrow('strictly increasing');
  // Sparse arrays are refused, not skipped.
  const holes: Kline[] = [five(0, 0, 100)]; holes[2] = five(0, 2, 100);
  expect(() => aggregateCompleteHours(holes)).toThrow('sparse');
  // Unsafe close timestamp near the safe-integer limit.
  const lastSafe5m = Math.floor(Number.MAX_SAFE_INTEGER / F) * F;
  expect(() => aggregateCompleteHours([five(0, 0, 100, { openTime: lastSafe5m, closeTime: lastSafe5m + F - 1 })])).toThrow('safe integer');
  // Finite candle volumes whose hourly sum overflows.
  expect(() => aggregateCompleteHours(Array.from({ length: 12 }, (_, k) => five(0, k, 100, { volume: 1e308 })))).toThrow('volume sum is not finite');
});

test('hourly inputs are validated: alignment, closeTime, order, duplicates and malformed values', () => {
  const ok = series([100, 101]);
  expect(evaluateHourlyBreakout(ok)).toHaveLength(2);
  expect(() => evaluateHourlyBreakout([hour(0, 100, { openTime: T0 + F, closeTime: T0 + F + H - 1 })])).toThrow('aligned');
  expect(() => evaluateHourlyBreakout([hour(0, 100, { closeTime: T0 + H })])).toThrow('closeTime');
  expect(() => evaluateHourlyBreakout([ok[1], ok[0]])).toThrow('strictly increasing');
  expect(() => evaluateHourlyBreakout([ok[0], ok[0]])).toThrow('strictly increasing');
  expect(() => evaluateHourlyBreakout([hour(0, 100, { open: Infinity })])).toThrow('non-finite');
  expect(() => evaluateHourlyBreakout([{ ...ok[0], volume: undefined } as any])).toThrow('non-finite');
  expect(() => evaluateHourlyBreakout([hour(0, 100, { high: 99 })])).toThrow('OHLC');
  expect(() => evaluateHourlyBreakout('x' as any)).toThrow('array');
  expect(() => evaluateHourlyBreakout(new Array(3) as Kline[])).toThrow('sparse');
  const lastSafeHour = Math.floor(Number.MAX_SAFE_INTEGER / H) * H;
  expect(() => evaluateHourlyBreakout([hour(0, 100, { openTime: lastSafeHour, closeTime: lastSafeHour + H - 1 })])).toThrow('safe integer');
});

test('warmup, synthetic entry and causal exit use only earlier hours', () => {
  const flat = Array(24).fill(100);
  const closes = [...flat, 102, 103, 104, ...Array(12).fill(104), 90];
  const d = evaluateHourlyBreakout(series(closes));
  expect(actions(d.slice(0, 24))).toEqual(Array(24).fill('warmup'));
  expect(d[24]).toMatchObject({ action: 'signal-long', target: 'long', entryLevel: 101 });
  expect(actions(d.slice(25, 39))).toEqual(Array(14).fill('stay-long'));
  expect(d[39]).toMatchObject({ action: 'signal-flat', target: 'flat', exitLevel: 103 });
  // A close equal to the channel high does not enter.
  const touch = evaluateHourlyBreakout(series([...flat, 101]));
  expect(touch[24]).toMatchObject({ action: 'stay-flat', entryLevel: 101 });
  expect(BTC_HOURLY_BREAKOUT).toMatchObject({ entryLookback: 24, exitLookback: 12, status: 'research-only-unregistered', side: 'long-flat' });
});

test('contiguousRunBars reports the actual current run length, beyond the lookback window', () => {
  const d = evaluateHourlyBreakout(series(Array(100).fill(100)));
  expect(d.map(x => x.contiguousRunBars)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  const gap = evaluateHourlyBreakout([...series(Array(40).fill(100)), hour(41, 100), hour(42, 100)]);
  expect(gap.slice(-3).map(x => x.contiguousRunBars)).toEqual([40, 1, 2]);
});

test('decisions are prefix invariant: later bars never change earlier decisions', () => {
  const closes = Array.from({ length: 200 }, (_, i) => 100 + 8 * Math.sin(i / 9) + (i % 7) - 3 + i / 20);
  const full = evaluateHourlyBreakout(series(closes));
  expect(new Set(actions(full))).toEqual(new Set(['warmup', 'stay-flat', 'signal-long', 'stay-long', 'signal-flat']));
  for (const k of [1, 24, 25, 60, 137, 199]) expect(evaluateHourlyBreakout(series(closes.slice(0, k)))).toEqual(full.slice(0, k));
});

test('a missing hour proposes flatten at the first completed observation and restarts warmup', () => {
  const closes = [...Array(24).fill(100), 102, 103];
  const before = series(closes), after = Array.from({ length: 26 }, (_, i) => hour(27 + i, 103));
  const d = evaluateHourlyBreakout([...before, ...after]);
  expect(d[24].action).toBe('signal-long');
  expect(d[26]).toMatchObject({ action: 'signal-flat', target: 'flat', contiguousRunBars: 1 });
  expect(d[26].reason).toContain('propose flatten at this first completed observation');
  expect(actions(d.slice(27, 26 + 24))).toEqual(Array(23).fill('warmup'));
  expect(d[26 + 24]).toMatchObject({ action: 'stay-flat', contiguousRunBars: 25 });
  // Flat through a gap: no exit, only warmup restart.
  const flatGap = evaluateHourlyBreakout([...series(Array(30).fill(100)), hour(40, 100)]);
  expect(flatGap.at(-1)).toMatchObject({ action: 'warmup', target: 'flat', contiguousRunBars: 1 });
  expect(evaluateHourlyBreakout([...before, ...after])).toEqual(d);
});

test('the signal rule has no clock or economics and stays outside general strategy and execution entry points', () => {
  const source = readFileSync(resolve(import.meta.dir, '..', 'src', 'btc-hourly-breakout.ts'), 'utf8');
  for (const banned of ['Date', 'performance', 'Bun.', 'fetch', 'import(']) expect(source).not.toContain(banned);
  const nowBefore = Date.now;
  Date.now = () => { throw new Error('clock read'); };
  try { expect(evaluateHourlyBreakout(series(Array(30).fill(100)))).toHaveLength(30); } finally { Date.now = nowBefore; }
  const keys = new Set(evaluateHourlyBreakout(series(Array(30).fill(100))).flatMap(d => Object.keys(d)));
  for (const k of keys) expect(k).not.toMatch(/pnl|profit|return|equity|fee|fill|size|quantity|position|price/i);
  const root = resolve(import.meta.dir, '..');
  // The explicit registry-backed Stage A CLI uses the rule source digest to qualify the offline audit.
  const generalScripts = readdirSync(join(root, 'scripts')).filter(f => f.endsWith('.ts') && f !== 'btc-stage-a.ts');
  const webDirectory = join(root, 'src', 'web');
  const webFiles = readdirSync(webDirectory, { recursive: true, encoding: 'utf8' })
    .filter(file => lstatSync(join(webDirectory, file)).isFile());
  const files = ['src/server.ts', 'src/fleet.ts', 'src/research-worker.ts', 'src/research-lab.ts', 'src/research-jobs.ts', 'src/strategies/registry.ts', 'src/strategies/builtin.ts', 'src/strategies/research.ts',
    ...generalScripts.map(f => `scripts/${f}`), ...webFiles.map(f => `src/web/${f}`)];
  for (const file of files) {
    let contents = readFileSync(join(root, file), 'utf8');
    if (file === 'scripts/inspect-lighter-btc-candle-hour.ts') {
      // The offline inspector compares candle aggregates; only that named import is allowed.
      contents = contents.replace("import { aggregateCompleteHours } from '../src/btc-hourly-breakout';", '');
    }
    expect(contents, file).not.toContain('btc-hourly-breakout');
  }
});
