import { expect, test } from 'bun:test';
import { LighterEvidence } from '../src/lighter-evidence';
import { btcCommonVenueEquity, compareBtcRootMarks } from '../src/btc-mark-parity';
import { btcMarkedValueMicros, btcPriceAt } from '../src/btc-valuation';
import { markedMicros } from '../src/paper-ledger';
import { Store } from '../src/store';

const start = 1_765_000_000_000;
const market = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
const request = { fromMs: start, toMs: start + 8000, stepMs: 1000, quantity: '0.015' };
const clock = (offset: number) => ({ wall: start + offset, mono: offset + 0.00001 });
const digest = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

function captureFixture() {
  const store = new Store(':memory:');
  try {
    const evidence = new LighterEvidence(store);
    const id = 'fixture-btc-mark';
    evidence.begin(id, [market], 5000, true, clock(0));
    const book = (offset: number, nonce: number) => evidence.append(id, JSON.stringify({
      type: nonce === 1 ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', timestamp: clock(offset).wall,
      order_book: { code: 0, begin_nonce: nonce - 1, nonce, bids: nonce === 1 ? [{ price: '100', size: '1' }] : [],
        asks: nonce === 1 ? [{ price: '101', size: '1' }] : [] },
    }), clock(offset), []);
    const mark = (offset: number, published: number, price: string) => evidence.append(id, JSON.stringify({
      type: 'update/market_stats', channel: 'market_stats:1', timestamp: clock(published).wall,
      market_stats: { market_id: 1, symbol: 'BTC', mark_price: price, index_price: '100', last_trade_price: '100',
        funding_rate: '0', current_funding_rate: '0', funding_timestamp: start - 3600000 },
    }), clock(offset), []);
    book(0, 1);
    mark(10, 10, '101');
    mark(2000, 2010, '102');
    book(4000, 2);
    mark(7000, 7000, '99');
    book(7000, 3);
    evidence.finish(id, 'test root', start + 7100);
    return Buffer.from(JSON.stringify(evidence.export(id)));
  } finally { store.db.close(); }
}

test('actual Paper and replay consume the same root; a common mark reconciles quote micros', () => {
  const bytes = captureFixture();
  const report = compareBtcRootMarks(bytes, digest(bytes), request);
  expect(report.samples[0]).toMatchObject({ paper: null, replayBidValueMicros: '1500000', researchCommonMarkMicros: null });
  expect(report.samples[1]).toMatchObject({ paperMinusReplayMicros: '15000', paperMinusCommonMicros: '0',
    paper: { frame: 2, price: 101 }, replay: { frame: 1, price: 100 } });
  expect(report.samples[2]).toMatchObject({ paper: { frame: 3, price: 102 }, researchCommonMarkMicros: null,
    paperMinusReplayMicros: '30000' });
  expect(report.samples[6].researchCommonMarkMicros).toBeNull();
  expect(report.samples[7]).toMatchObject({ paperMinusReplayMicros: '-15000', paperMinusCommonMicros: '0' });
  expect(report.summary).toMatchObject({ commonMarkSamples: 2, commonMarkMismatches: 0, nonCausalPaperSamples: 5 });
  expect(report).toMatchObject({ coverageQualified: false, scoringAuthorized: false, orderAuthority: false });
  expect(compareBtcRootMarks(bytes, digest(bytes), request)).toEqual(report);
});

test('refuses changed capture bytes, out-of-capture cutoffs and cross-market roots', () => {
  const bytes = captureFixture();
  expect(() => compareBtcRootMarks(bytes, 'ab'.repeat(32), request)).toThrow('SHA-256 mismatch');
  expect(() => compareBtcRootMarks(bytes, digest(bytes), { ...request, toMs: request.toMs + 1000 })).toThrow('inside the recorded root');
  const invalid = Buffer.from(bytes.toString().replace('"symbol":"BTC"', '"symbol":"ETH"'));
  expect(() => compareBtcRootMarks(invalid, digest(invalid), request)).toThrow('BTC market 1');
});

test('rejects future and stale prices; matches Paper rounding including a signed inventory', () => {
  const price = { publicationMs: start, receivedMs: start + 125, price: 100.12345678, frame: 1, paperFresh: true };
  expect(btcPriceAt(price, start, 5000)).toBeNull();
  expect(btcPriceAt(price, start + 5000, 5000)).toEqual(price);
  expect(btcPriceAt(price, start + 5001, 5000)).toBeNull();
  expect(btcCommonVenueEquity(10n, 0n, 5, null, start)).toBe(10n);
  expect(btcCommonVenueEquity(10n, 1n, 5, { ...price, paperFresh: false }, start + 5000)).toBeNull();
  expect(btcCommonVenueEquity(10n, -2n, 5, price, start + 5000)).toBe(10n + markedMicros(-2000n, price.price));
  expect(btcMarkedValueMicros(-1n, 5, 10001n, 2)).toBe(-1001n);
});
