/** Offline readback of the December 9 public Lighter testnet metadata responses. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LighterTestnetAdapter } from '../src/lighter-testnet-adapter';

function retainedBody(directory: string, digest: string) {
  const raw = readFileSync(new URL('../data/' + directory + '/response.body', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), digest);
  return raw.toString('utf8');
}

const all = retainedBody('lighter-testnet-orderbookdetails-20261209T133101Z',
  '8b090afd1105a7eadfa9e9dbe58e0325bd8ece6bf3c9d1e7da23c65c4c1c1235');
const targeted = retainedBody('lighter-testnet-orderbookdetails-market1-20261209T133128Z',
  'aaa2703afd2b70318f08847ddb8dfe2b484049e23d94b1ebac86c4a7b7bfc3ee');
assert.deepEqual(JSON.parse(targeted), { code: 21602, message: 'invalid market index' });
const inventory = JSON.parse(all);
assert.equal(inventory.code, 200);
const books: Record<string, unknown>[] = inventory.order_book_details;
assert.equal([...books, ...inventory.spot_order_book_details].some(row => row.market_id === 1), false);
const btc = books.filter(row => row.symbol === 'BTC' && row.market_type === 'perp');
assert.equal(btc.length, 1);
assert.equal(btc[0].market_id, 4096);
assert.equal(btc[0].status, 'active');

let body = all;
const adapter = new LighterTestnetAdapter({
  environment: 'testnet', sessionOptIn: true, chainId: 300, privateKey: 'unused-offline-fixture', keyIndex: 4, accountIndex: 0,
  signer: {
    CreateClient: () => ({}),
    SignCreateOrder: () => assert.fail('Unexpected create'),
    SignCancelOrder: () => assert.fail('Unexpected cancel'),
  },
  request: (async (url, init) => {
    assert.equal(String(url), 'https://api.testnet.lighter.xyz/api/v1/orderBookDetails');
    assert.equal(init?.method ?? 'GET', 'GET');
    return new Response(body);
  }) as typeof fetch,
});

await assert.rejects(adapter.readMarketMetadata(1), /Testnet market metadata unavailable/);
const expected = { market_id: 4096, size_decimals: 5, price_decimals: 1 };
assert.deepEqual(await adapter.readMarketMetadata(4096), expected);
console.log('PASS retained responses: id 1 refused; BTC perpetual id 4096 -> signing decimals 5/1');

// The real BTC response has equal supported and signing scales. Change only copies to distinguish the fields.
const supportedChanged = { ...btc[0], supported_size_decimals: 2, supported_price_decimals: 0 };
function fixture(row: Record<string, unknown>) {
  return JSON.stringify({ code: 200, order_book_details: [row] });
}
body = fixture(supportedChanged);
assert.deepEqual(await adapter.readMarketMetadata(4096), expected);
for (const field of ['size_decimals', 'price_decimals']) {
  const row = { ...btc[0] };
  delete row[field];
  body = fixture(row);
  await assert.rejects(adapter.readMarketMetadata(4096), /Testnet market metadata unavailable/);
}
for (const changed of [
  { symbol: 'ETH' }, { market_type: 'spot' }, { status: 'inactive' },
  { size_decimals: 4, price_decimals: 2 }, { market_id: 1 },
]) {
  const altered = { ...btc[0], ...changed };
  body = fixture(altered);
  await assert.rejects(adapter.readMarketMetadata(changed.market_id ?? 4096), /Testnet market metadata unavailable/);
}
console.log('PASS chain-300 BTC binding: documented host, active perpetual, reviewed ID and signing scales');
console.log('PASS offline controls: changing supported_* did not change encoding scales; omitting either explicit scale was refused');
