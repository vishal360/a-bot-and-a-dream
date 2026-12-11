import { expect, test } from 'bun:test';
import { replayTradeContinuity } from '../scripts/btc-trade-continuity';

const start = Date.parse('2026-11-01T12:00:00Z');
const trade = (id: number, seconds: number, extra: Record<string, unknown> = {}) => ({
  trade_id: id, trade_id_str: String(id), market_id: 1, type: 'trade', is_maker_ask: id % 2 === 0,
  timestamp: start + seconds * 1000, transaction_time: (start + seconds * 1000) * 1000,
  price: '70000.0', size: '0.00001', tx_hash: 'a'.repeat(64), block_height: id,
  ...extra,
});
const line = (seconds: number, nonce: number, trades = [trade(nonce, seconds)], type = 'update/trade') =>
  `${new Date(start + seconds * 1000).toISOString()} ${JSON.stringify({
    channel: 'trade:1', type, nonce, trades, liquidation_trades: [],
  })}\n`;
const run = (messages: string, times: number[], from = 0, to = 150) =>
  replayTradeContinuity([{ fromMs: start + from * 1000, toMs: start + to * 1000, body: Buffer.from(messages) }],
    times.map(seconds => start + seconds * 1000));
const flow = (from: number, through: number, interval = 2) =>
  Array.from({ length: 1 + Math.floor((through - from) / interval) }, (_, index) => {
    const sec = from + index * interval;
    return line(sec, sec + 10);
  }).join('');

test('only timely updates count, duplicate deliveries count once, and a future receipt cannot change a completed decision', () => {
  const repeated = trade(21, 31, { size: '0.00003' });
  const first = flow(0, 30) + line(31, 42, [repeated, repeated]) + flow(32, 58);
  const expected = run(first, [60]);
  const later = line(60, 72, [trade(100, 59, { size: '1.50000' })]);
  expect(run(first + later, [60])).toEqual(expected);
  expect(expected[0]).toMatchObject({
    status: 'observed', ordinaryTrades: 16, buyAtoms: '15', sellAtoms: '3', receiptAgeNs: '2000000000',
  });
  const conflict = line(61, 73, [{ ...repeated, size: '0.10000' }]);
  expect(() => run(first + later + conflict, [62])).toThrow('Conflicting raw trade identity');
});

test('disconnects, stale silence and recovery have a full observation interval and no backfill', () => {
  const first = flow(0, 30);
  const snapshot = line(66, 1, [trade(101, 65, { size: '12.0' })], 'subscribed/trade');
  const later = flow(68, 110);
  const tape = first + '\n' + snapshot + later;
  const reads = run(tape, [33, 61, 69, 98, 100]);
  expect(reads.map(x => x.status)).toEqual(['observed', 'stale-receipt', 'incomplete-lookback', 'observed', 'observed']);
  expect(reads[2]).toMatchObject({ lastBreak: 'disconnect', ordinaryTrades: null, buyAtoms: null });
  expect(reads[3]).toMatchObject({ ordinaryTrades: 15, buyAtoms: '15', sellAtoms: '0' });
  expect(run(first + '\n', [33])).toEqual(run(first, [33]));
});

test('an observed gap, unknown execution clock, or missing earlier slice cannot manufacture feature coverage', () => {
  const first = flow(0, 30);
  const unknowable = line(32, 42, [trade(99, 32, { transaction_time: 0 })]);
  expect(run(first + unknowable + flow(34, 62), [61, 64]).map(x => x.status)).toEqual(['incomplete-lookback', 'observed']);
  expect(run(first + flow(37, 51), [50])[0]).toMatchObject({ lastBreak: 'receipt-gap', status: 'incomplete-lookback' });
  const input = [{ fromMs: start, toMs: start + 40_000, body: Buffer.from(first) },
    { fromMs: start + 45_000, toMs: start + 150_000, body: Buffer.from(flow(46, 90)) }];
  expect(() => replayTradeContinuity(input, [start + 90_000])).toThrow('contiguous');
  expect(() => run(first + line(20, 100), [45])).toThrow('regressed');
});

test('older null liquidation arrays are recognized only in an explicit historical replay', () => {
  const raw = flow(0, 58).replaceAll('"liquidation_trades":[]', '"liquidation_trades":null');
  const page = { fromMs: start, toMs: start + 60_000, body: Buffer.from(raw) };
  expect(() => replayTradeContinuity([page], [start + 60_000])).toThrow('Invalid public trade envelope');
  const [legacy] = replayTradeContinuity([page], [start + 60_000], true);
  expect(legacy).toMatchObject({ status: 'observed', buyAtoms: '15', sellAtoms: '0' });
  expect(() => replayTradeContinuity([{ ...page, body: Buffer.from(raw.replaceAll('"liquidation_trades":null',
    '"liquidation_trades":{}')) }], [start + 60_000], true)).toThrow('Invalid public trade envelope');
});
