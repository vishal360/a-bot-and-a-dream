import { expect, test } from 'bun:test';
import { sha256Hex } from '../src/paper-release-manifest';
import { readLighterBtcCandleRollover } from '../src/lighter-btc-candle-rollover';
import { inspectLighterBtcCandleRollover } from '../scripts/inspect-lighter-btc-candle-rollover';

const boundary = Date.UTC(2026, 11, 6, 11, 20), bucket = 300_000;
const candle = (t: number, i: number) => ({ t, i, o: 100, h: 101, l: 99, c: 100, v: 1, V: 100 });
const update = { type: 'update/candle', channel: 'candle:1:5m', timestamp: boundary + 400,
  candles: [candle(boundary - bucket, 501), candle(boundary, 502)] };
const receivedMs = boundary + 600;

test('the paired rollover proves only the earlier candle closed and records its actual arrival', () => {
  expect(readLighterBtcCandleRollover(update, receivedMs)).toMatchObject({ closeMs: boundary, receivedMs,
    arrivalAfterCloseMs: 600, closed: { t: boundary - bucket, i: 501 }, nextOpenMs: boundary });
  expect(readLighterBtcCandleRollover({ ...update, candles: update.candles.slice(1) }, receivedMs)).toBeNull();
  expect(readLighterBtcCandleRollover({ ...update, type: 'subscribed/candle' }, receivedMs)).toBeNull();
  expect(readLighterBtcCandleRollover({ ...update, channel: 'candle:0:5m' }, receivedMs)).toBeNull();
  expect(() => readLighterBtcCandleRollover({ ...update, candles: update.candles.slice().reverse() }, receivedMs)).toThrow('chronology');
  expect(() => readLighterBtcCandleRollover(update, boundary + 399)).toThrow('clocks');
});

test('capture inspection preserves the first rollover, refuses revisions and distinguishes a missing pair', () => {
  const encode = (frames: typeof update[]) => Buffer.from([
    { boundaryMs: boundary }, ...frames.map((frame, index) => ({ receivedMs: receivedMs + index, frame })),
    { status: 'observing', count: frames.length, closedMs: receivedMs + 10 },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const bytes = encode([update, update]);
  expect(inspectLighterBtcCandleRollover(bytes, sha256Hex(bytes))).toMatchObject({ status: 'observed-rollover', updates: 2,
    rollover: { receivedMs }, scope: { forwardParityProven: false, orderAuthority: false } });
  expect(() => inspectLighterBtcCandleRollover(bytes, '0'.repeat(64))).toThrow('anchor mismatch');
  const revised = encode([update, { ...update, candles: [{ ...update.candles[0], c: 101 }, update.candles[1]] }]);
  expect(() => inspectLighterBtcCandleRollover(revised, sha256Hex(revised))).toThrow('close changed');
  const missing = encode([{ ...update, candles: update.candles.slice(1) }]);
  expect(inspectLighterBtcCandleRollover(missing, sha256Hex(missing))).toMatchObject({ status: 'rollover-unobserved', rollover: null });
});
