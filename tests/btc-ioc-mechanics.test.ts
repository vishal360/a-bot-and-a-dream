import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { btcIocMechanicsPolicy, compareBtcIocMechanics, nautilusBtcIocRequests, prepareBtcIocMechanics } from '../src/btc-ioc-mechanics';
import type { ReplayCapture } from '../src/lighter-evidence';

const start = 1795917142284;
const market = { market_id: 1, symbol: 'BTC', supported_price_decimals: 1, supported_size_decimals: 5 };
function capture(skipOffset?: number): ReplayCapture {
  const frames: ReplayCapture['frames'] = [];
  let nonce = 100;
  function append(wallOffset: number, publicationOffset: number, snapshot = false) {
    const previous = nonce++;
    const top = { bids: [{ price: '59998.0', size: '0.00500' }, { price: '59600.0', size: '2.00000' }],
      asks: [{ price: '60000.0', size: '0.00500' }, { price: '60400.0', size: '2.00000' }] };
    frames.push({ sequence: frames.length + 1, clock: { wall: start + wallOffset, mono: wallOffset },
      raw: JSON.stringify({ type: snapshot ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1',
        timestamp: start + publicationOffset, order_book: { code: 0, begin_nonce: previous, nonce,
          bids: snapshot ? top.bids : [], asks: snapshot ? top.asks : [] } }) });
  }
  append(500, 480, true);
  for (const offset of btcIocMechanicsPolicy.decisionOffsetsMs) {
    append(offset + 299, offset + 280);
    if (skipOffset !== offset) append(offset + 300, offset + 290);
    append(offset + 2500, offset + 2480);
  }
  const manifest = { version: 1 as const, id: 'mechanics-fixture', source: 'wss://mainnet.zklighter.elliot.ai/stream?readonly=true',
    markets: [market], staleMs: 15000, marketStats: false, startedMs: start, endedMs: frames.at(-1)!.clock.wall,
    state: 'closed' as const, reason: 'fixture sealed', frames: frames.length,
    bytes: frames.reduce((total, event) => total + Buffer.byteLength(event.raw), 0) };
  return { manifest, frames, sha256: new Bun.CryptoHasher('sha256').update(JSON.stringify({ manifest, frames })).digest('hex') };
}

function expectedWorker(prepared: ReturnType<typeof prepareBtcIocMechanics>) {
  return { schema: 'algory-btc-ioc-mechanics-nautilus-v1', engine: '2.0.0rc9',
    rows: prepared.replay.map(order => {
      const time = (BigInt(order.book.receiptMs) * 1_000_000n).toString();
      return { id: order.id, status: order.lots === 500 ? 'FILLED' : 'CANCELED', filledLots: 500,
        positionLots: order.side === 'buy' ? 500 : -500, fills: [{
          priceTicks: order.side === 'buy' ? 600000 : 599980, lots: 500, eventNs: time, receivedNs: time, feeMicros: '0',
        }] };
    }) };
}

test('fixed UTC receipts drive both rooted replays and cancel liquidity beyond the collar', () => {
  const prepared = prepareBtcIocMechanics(capture());
  const request = nautilusBtcIocRequests(prepared);
  expect(request.probes).toHaveLength(36);
  expect(request.probes[0].book.receiptMs).toBe(start + 5300);
  expect(request.probes[0].book.publicationMs).toBe(start + 5290);
  const report = compareBtcIocMechanics(prepared, expectedWorker(prepared));
  expect(report).toMatchObject({ verdict: 'mechanics-match', comparedOrders: 36, divergentOrders: 0, partialOrders: 24 });
  expect(report.rows[1]).toMatchObject({ requestedLots: 1500, direct: { filledLots: 500, canceledLots: 1000, quoteMicros: '300000000', feeMicros: '0' } });
  expect(report.rows[3].direct).toMatchObject({ positionLots: -500, quoteMicros: '299990000' });
});

test('the predeclared deadline keeps unavailable orders visible as a coverage shortfall', () => {
  const prepared = prepareBtcIocMechanics(capture(20000));
  expect(prepared.missingOffsetsMs).toEqual([20000]);
  expect(compareBtcIocMechanics(prepared, expectedWorker(prepared))).toMatchObject({ verdict: 'insufficient-coverage', comparedOrders: 30 });
});

test('reports the first changed field per order and rejects corrupt worker quantities', () => {
  const prepared = prepareBtcIocMechanics(capture());
  const worker = expectedWorker(prepared);
  worker.rows[0].fills[0].receivedNs = '1795917140000000000';
  worker.rows[1].status = 'REJECTED';
  worker.rows[1].positionLots = 0;
  worker.rows[2].fills[0].feeMicros = '1';
  worker.rows[3].positionLots = 500;
  const outcome = compareBtcIocMechanics(prepared, worker);
  expect(outcome).toMatchObject({ verdict: 'divergence', divergentOrders: 4 });
  expect(outcome.rows.slice(0, 4).map(row => row.firstDivergence)).toEqual(['receipt-time', 'status', 'settlement', 'position']);
  worker.rows[4].filledLots = 499;
  expect(() => compareBtcIocMechanics(prepared, worker)).toThrow('conserve reported lots');
  worker.rows.pop();
  expect(() => compareBtcIocMechanics(prepared, worker)).toThrow('inventory');
});

test.skipIf(!process.env.ALGORY_NAUTILUS_MECHANICS_PYTHON)('pinned Nautilus independently reproduces partial IOC and collar behavior', () => {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-nautilus-ioc-'));
  try {
    const prepared = prepareBtcIocMechanics(capture()), input = join(directory, 'input.json'), output = join(directory, 'output.json');
    writeFileSync(input, JSON.stringify(nautilusBtcIocRequests(prepared)), { flag: 'wx' });
    const process = Bun.spawnSync([Bun.env.ALGORY_NAUTILUS_MECHANICS_PYTHON!, '-B',
      resolve('research/nautilus_btc_ioc_mechanics.py'), input, output], { stdout: 'ignore', stderr: 'pipe', timeout: 20_000 });
    expect(process.exitCode, process.stderr.toString()).toBe(0);
    expect(compareBtcIocMechanics(prepared, JSON.parse(readFileSync(output, 'utf8'))))
      .toMatchObject({ verdict: 'mechanics-match', comparedOrders: 36, divergentOrders: 0, partialOrders: 24 });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
