// Isolation: ':memory:' stores only, injected request stubs, globalThis.fetch is never called; no network.
import { describe, test, expect, afterEach } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store';
import type { Fill } from '../src/ledger';
import type { Venue } from '../src/venue';
import { units } from '../src/paper-math';
import { LIGHTER_MAINNET, LIGHTER_TESTNET } from '../src/venue-identity';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS } from '../src/lighter-fee-schedule';
import { matchIocWithFee } from '../src/paper-fee-matching';
import { PaperFunding } from '../src/paper-funding';
import { LighterStream, type StreamSocket } from '../src/lighter-stream';
import { BTC_FIXTURE_DEPTH, BTC_FIXTURE_FUNDING, BTC_FIXTURE_MARKET, researchExpectation } from '../src/paper-parity-fixture';
import {
  LIGHTER_CAPABILITIES, assertPaperVenue, createLighterMainnetVenue, createLighterTestnetVenue, createLighterVenue, lighterPaperVenue,
} from '../src/venue-lighter';
import { venueConformance } from './fixtures/venue-conformance';
import { executionHarness, lookupUrl, reply, type Reply } from './fixtures/lighter-execution';

const T = 30_000;
const NOW = Date.parse('2026-12-09T13:31:01Z');
const body = (rows: unknown[]) => ({ code: 200, order_book_details: rows });
const noRequest = (async () => { throw new Error('unexpected request'); }) as unknown as typeof fetch;
const testnetRow = { symbol: 'BTC', market_id: 4096, market_type: 'perp', status: 'active', is_frozen: false, size_decimals: 5, price_decimals: 1,
  supported_size_decimals: 5, supported_price_decimals: 1, supported_quote_decimals: 6, min_base_amount: '0.00020', min_quote_amount: '10.000000' };
/** BTC_FIXTURE_MARKET plus the signing decimals parseLighterInstrument requires (mainnet signs BTC at 5/2). */
const mainnetRow = { ...BTC_FIXTURE_MARKET, size_decimals: 5, price_decimals: 2 };

const RECORDED_PATH = new URL('./fixtures/lighter-testnet-orderbookdetails-8b090afd.body', import.meta.url);
const RECORDED_SHA256 = '8b090afd1105a7eadfa9e9dbe58e0325bd8ece6bf3c9d1e7da23c65c4c1c1235';
const RECORDED_BYTES = readFileSync(RECORDED_PATH);

// Every store and stream opened by a factory is closed after its test.
const opened: { stores: Store[]; streams: { stop(): void }[] } = { stores: [], streams: [] };
const track = (store: Store) => { opened.stores.push(store); return store; };
afterEach(() => {
  for (const stream of opened.streams.splice(0)) stream.stop();
  for (const store of opened.stores.splice(0)) store.db.close();
});

class Socket {
  readyState = 1;
  onopen: StreamSocket['onopen'] = null; onmessage: StreamSocket['onmessage'] = null; onerror: StreamSocket['onerror'] = null; onclose: StreamSocket['onclose'] = null;
  send() {}
  close() { this.readyState = 3; }
  open() { this.onopen?.call(this as any, {} as Event); }
  emit(frame: unknown) { this.onmessage?.call(this as any, { data: JSON.stringify(frame) } as MessageEvent); }
}
const STREAM_MARKET = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
const bookFrame = { type: 'subscribed/order_book', channel: 'order_book:1', timestamp: NOW,
  order_book: { code: 0, nonce: 1, begin_nonce: 0, bids: [{ price: '99990.10', size: '0.02500' }], asks: [{ price: '100000.00', size: '0.03000' }] } };
const statsFrame = { type: 'update/market_stats', channel: 'market_stats:1', timestamp: NOW, market_stats: { market_id: 1, symbol: 'BTC', mark_price: '99995',
  index_price: '99994', last_trade_price: '99993', funding_rate: '-0.001', current_funding_rate: '0.002', funding_timestamp: NOW - 3_600_000 } };
function streamOptions(sockets: Socket[]) {
  return { marketStats: true, tickMs: 60_000, retryMs: 1, random: () => 0, clock: () => ({ wall: NOW, mono: 100 }),
    connect: () => { const socket = new Socket(); sockets.push(socket); return socket; } };
}
function drive(stream: Pick<LighterStream, 'watch' | 'start'>, sockets: Socket[]) {
  stream.watch([STREAM_MARKET]); stream.start();
  const socket = sockets.at(-1);
  if (!socket) throw new Error('stream did not connect');
  socket.open(); socket.emit(bookFrame); socket.emit(statsFrame);
}

const HOUR = Date.parse('2026-12-09T12:00:00Z');
/** One hour after the settled hour closes: exactly the HOUR funding record is final (one-hour finality delay). */
const FUNDING_NOW = HOUR + 3_600_000 + 1000;
const FILLS: Fill[] = [{ id: 'entry', account: 'paper-mainnet', botId: 'orion', symbol: 'BTC-USD', multiplier: 1, side: 'buy', quantity: 0.06, price: 100000,
  fee: 0, time: new Date(HOUR - 1000).toISOString(), source: 'paper', reason: 'test',
  settlement: { version: 2, effect: 'open', quantityAtoms: '6000000', quoteMicros: '6000000000', feeMicros: '0', leverage: 5 } } as Fill];
const fundingBody = () => ({ code: 200, resolution: '1h', fundings: [{ timestamp: HOUR / 1000, ...BTC_FIXTURE_FUNDING }] });
const fundingRows = (store: Store) => store.db.query('SELECT market_id, timestamp, payload FROM paper_funding ORDER BY market_id, timestamp').all();
async function runFunding(ledger: PaperFunding, store: Store, get: (path: string) => Promise<any>) {
  await ledger.refresh(FILLS, 10_000, [BTC_FIXTURE_MARKET], get, () => true, FUNDING_NOW);
  return { rows: fundingRows(store), state: store.get('paperFundingState') };
}

function recordingRequest(requests: string[], respond: (url: URL) => unknown) {
  return (async (input: unknown) => {
    const url = String(input); requests.push(url);
    return Response.json(respond(new URL(url)));
  }) as unknown as typeof fetch;
}
const mainnetRequests: string[] = [];
const mainnetRequest = recordingRequest(mainnetRequests, url => {
  if (url.pathname === '/api/v1/orderBookDetails') return body([mainnetRow]);
  if (url.pathname === '/api/v1/fundings') return fundingBody();
  throw new Error(`unexpected path ${url.pathname}`);
});
const testnetRequests: string[] = [];
const testnetRequest = recordingRequest(testnetRequests, url => {
  if (url.pathname === '/api/v1/orderBookDetails') return JSON.parse(RECORDED_BYTES.toString('utf8'));
  throw new Error(`unexpected path ${url.pathname}`);
});

const BAD_PAIRS: [unknown, unknown][] = [
  [LIGHTER_MAINNET.restBase, 300], [LIGHTER_TESTNET.restBase, 304], [LIGHTER_TESTNET.restBase, '300'], [LIGHTER_MAINNET.restBase, 304n],
  ['https://testnet.zklighter.elliot.ai', 300], [`${LIGHTER_TESTNET.restBase}/`, 300], ['https://API.testnet.lighter.xyz', 300], [null, null],
];
const makeFor = (request: typeof fetch) => (restBase: unknown, chainId: unknown) => createLighterVenue({ restBase, chainId, request });
const FEES = { schedule: LIGHTER_FEE_SCHEDULE, regularIocTiers: LIGHTER_REGULAR_IOC_TIERS, version: 'lighter-public-fees-2026-11-29' };
const openLong = researchExpectation().attempts[0];
const fillFixture = {
  run: (venue: Venue) => {
    const levels = BTC_FIXTURE_DEPTH.asks.slice(0, 2).map(level => ({ price: Number(level.price), quantity: Number(level.remaining_base_amount) }));
    const match = venue.capability('paperFill').matchIocWithFee('buy', 0.05001, levels, 5, 2, 2);
    return { executions: match.executions.map(leg => ({ priceAtoms: units(leg.price, 2).toString(), sizeAtoms: units(leg.quantity, 5).toString() })),
      quoteMicros: String(match.quoteMicros), feeMicros: String(match.feeMicros) };
  },
  expected: { executions: openLong.executions, quoteMicros: openLong.quoteMicros, feeMicros: openLong.feeMicros },
};
const fundingFixture = {
  run: async (venue: Venue) => {
    const store = track(new Store(':memory:'));
    return runFunding(venue.capability('funding').paperLedger(store), store, async path => (await venue.rest.get(path)).json());
  },
  expected: async () => {
    const store = track(new Store(':memory:'));
    const result = await runFunding(new PaperFunding(store), store, async path => (await mainnetRequest(LIGHTER_MAINNET.restBase + path)).json());
    expect(result.rows).toHaveLength(1);
    expect((result.state as any).blocked).toBe(false);
    return result;
  },
};
const withoutEpoch = (read: unknown) => { const { epoch: _epoch, ...rest } = read as Record<string, unknown>; return rest; };

describe('LighterVenue recorded testnet body', () => {
  test('is the pinned public orderBookDetails body', () => {
    expect(RECORDED_BYTES.length).toBe(7066);
    expect(createHash('sha256').update(RECORDED_BYTES).digest('hex')).toBe(RECORDED_SHA256);
  }, T);
});

let mainnetSockets: Socket[] = [];
venueConformance('LighterVenue mainnet', () => {
  const store = track(new Store(':memory:')); mainnetSockets = [];
  const venue = createLighterMainnetVenue({ store, request: mainnetRequest, stream: streamOptions(mainnetSockets) });
  opened.streams.push(venue.marketData);
  return venue;
}, {
  metadataBody: body([mainnetRow]), marketId: 1, badPairs: BAD_PAIRS, makeFor: makeFor(mainnetRequest), requests: mainnetRequests, fees: FEES,
  marketData: {
    emit: venue => drive(venue.capability('marketData')!, mainnetSockets),
    expected: () => {
      const sockets: Socket[] = [], stream = new LighterStream(track(new Store(':memory:')), streamOptions(sockets));
      opened.streams.push(stream); drive(stream, sockets);
      return stream.read(1);
    },
    normalize: withoutEpoch,
  },
  funding: fundingFixture, fill: fillFixture,
});

venueConformance('LighterVenue mainnet REST-depth', () => lighterPaperVenue({ request: mainnetRequest }), {
  metadataBody: body([mainnetRow]), marketId: 1, badPairs: BAD_PAIRS, makeFor: makeFor(mainnetRequest), requests: mainnetRequests, fees: FEES,
  inactive: ['marketData'], funding: fundingFixture, fill: fillFixture,
});

venueConformance('LighterVenue testnet', () => createLighterTestnetVenue({ request: testnetRequest }), {
  metadataBody: JSON.parse(RECORDED_BYTES.toString('utf8')), marketId: 4096, badPairs: BAD_PAIRS, makeFor: makeFor(testnetRequest), requests: testnetRequests, fees: FEES,
});

/** The recorded testnet BTC row parsed through the venue's own instruments capability at a fixed now. */
function recordedTestnetInstruments() {
  const parsed = createLighterTestnetVenue({ request: noRequest }).capability('instruments')
    .parse(JSON.parse(RECORDED_BYTES.toString('utf8')), { marketId: 4096, now: NOW, fetchedAt: NOW });
  if (!parsed.ok) throw new Error(parsed.detail);
  return { BTC: parsed.instrument };
}
const scriptedExecution = (replies: unknown[]) => executionHarness({ replies: replies as Reply[], instruments: recordedTestnetInstruments(), now: () => NOW, venueRequest: testnetRequest });

venueConformance('LighterVenue testnet with execution', () => scriptedExecution([]).venue, {
  metadataBody: JSON.parse(RECORDED_BYTES.toString('utf8')), marketId: 4096, badPairs: BAD_PAIRS, makeFor: makeFor(testnetRequest), requests: testnetRequests, fees: FEES,
  execution: {
    scripted: scriptedExecution,
    order: { clientId: 'conformance', symbol: 'BTC', side: 'buy', quantity: '0.00100', worstPrice: '100000.0', reduceOnly: false, orderType: 'limit', nonce: 40 },
    replies: { accepted: reply.accepted, rejected: reply.rejected, unknown: 'timeout', notFound: reply.notFound },
    signedHash: n => `0xsignedhash${String(n).padStart(2, '0')}`,
    lookupUrl, outOfScope: { symbol: 'ETH' },
  },
});

describe('LighterVenue specifics', () => {
  test('every mismatched identity pair throws the assertLighterIdentity message', () => {
    const pairs: [unknown, unknown][] = [
      [LIGHTER_MAINNET.restBase, 300], [LIGHTER_TESTNET.restBase, 304], [LIGHTER_MAINNET.restBase, '304'], [`${LIGHTER_MAINNET.restBase}/`, 304],
      ['https://testnet.zklighter.elliot.ai', 300], [undefined, undefined],
    ];
    for (const [restBase, chainId] of pairs) {
      expect(() => createLighterVenue({ restBase, chainId, request: noRequest }))
        .toThrow(`Venue identity (${String(restBase)}, ${String(chainId)}) is not a reviewed Lighter pair`);
    }
  }, T);

  test('capability maps are fixed per network and frozen', () => {
    const mainnet = lighterPaperVenue({ request: noRequest }), testnet = createLighterTestnetVenue({ request: noRequest });
    expect(mainnet.capabilities).toEqual({ instruments: true, marketData: true, funding: true, fees: true, paperFill: true, execution: false });
    expect(testnet.capabilities).toEqual({ instruments: true, marketData: false, funding: false, fees: true, paperFill: false, execution: true });
    expect(mainnet.capabilities).toBe(LIGHTER_CAPABILITIES.mainnet); expect(testnet.capabilities).toBe(LIGHTER_CAPABILITIES.testnet);
    for (const value of [LIGHTER_CAPABILITIES, LIGHTER_CAPABILITIES.mainnet, LIGHTER_CAPABILITIES.testnet, mainnet, testnet, mainnet.identity, testnet.identity]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(mainnet.identity).toBe(LIGHTER_MAINNET); expect(testnet.identity).toBe(LIGHTER_TESTNET);
  }, T);

  test('execution is not declared on mainnet and not attached on the testnet base venue', () => {
    expect(() => lighterPaperVenue({ request: noRequest }).capability('execution'))
      .toThrow('Venue capability execution not declared for https://mainnet.zklighter.elliot.ai#304');
    expect(() => createLighterTestnetVenue({ request: noRequest }).capability('execution'))
      .toThrow('Venue capability execution not attached for https://api.testnet.lighter.xyz#300');
  }, T);

  test('rest.get passes the exact URL string and the same init reference to the injected request', async () => {
    const calls: { input: unknown; init: unknown; args: number }[] = [];
    const response = new Response('{}');
    const request = (async (...args: unknown[]) => { calls.push({ input: args[0], init: args[1], args: args.length }); return response; }) as unknown as typeof fetch;
    const venue = lighterPaperVenue({ request }), init = { signal: AbortSignal.timeout(4000) };
    expect(await venue.rest.get('/api/v1/orderBookDetails', init)).toBe(response);
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toBe('https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails');
    expect(typeof calls[0].input).toBe('string');
    expect(calls[0].init).toBe(init);
    for (const path of ['api/v1/orderBookDetails', '//evil.example/api', '', 'https://evil.example/x']) {
      expect(() => venue.rest.get(path)).toThrow('Venue path refused');
    }
    expect(calls).toHaveLength(1);
  }, T);

  test('URL overrides, a missing request and a testnet stream are refused', () => {
    for (const key of ['url', 'baseUrl', 'baseURL', 'host', 'origin']) {
      expect(() => createLighterVenue({ restBase: LIGHTER_MAINNET.restBase, chainId: 304, request: noRequest, [key]: 'https://evil.example' } as any))
        .toThrow('Venue URL overrides are forbidden');
    }
    expect(() => createLighterVenue({ restBase: LIGHTER_MAINNET.restBase, chainId: 304, request: undefined as any })).toThrow('Venue request must be a function');
    const store = new Store(':memory:');
    try {
      const stream = new LighterStream(store);
      expect(() => createLighterVenue({ restBase: LIGHTER_TESTNET.restBase, chainId: 300, request: noRequest, marketData: stream }))
        .toThrow('Venue capability marketData not declared for https://api.testnet.lighter.xyz#300');
    } finally { store.db.close(); }
  }, T);

  test('fees, paper fill and funding are the pinned implementations by reference', () => {
    const venue = lighterPaperVenue({ request: noRequest }), store = new Store(':memory:');
    try {
      expect(venue.capability('fees').schedule).toBe(LIGHTER_FEE_SCHEDULE);
      expect(venue.capability('fees').regularIocTiers).toBe(LIGHTER_REGULAR_IOC_TIERS);
      expect(venue.capability('paperFill').matchIocWithFee).toBe(matchIocWithFee);
      expect(venue.capability('funding').paperLedger(store)).toBeInstanceOf(PaperFunding);
      expect(venue.capability('funding').source).toBe('lighter-mainnet-fundings-1h');
      expect(createLighterTestnetVenue({ request: noRequest }).capability('fees').schedule).toBe(LIGHTER_FEE_SCHEDULE);
    } finally { store.db.close(); }
  }, T);

  test('marketData returns the given stream, null in REST-depth mode, and throws where undeclared', () => {
    const store = new Store(':memory:');
    try {
      const venue = createLighterMainnetVenue({ store, request: noRequest, stream: { tickMs: 60_000 } });
      expect(venue.marketData).toBeInstanceOf(LighterStream);
      expect(venue.capability('marketData')).toBe(venue.marketData);
      expect(Object.isFrozen(venue)).toBe(true);
      const given = new LighterStream(store);
      expect(lighterPaperVenue({ request: noRequest, stream: given }).capability('marketData')).toBe(given);
      const rest = lighterPaperVenue({ request: noRequest });
      expect(rest.capability('marketData')).toBeNull();
      for (const name of ['instruments', 'funding', 'fees', 'paperFill'] as const) expect(rest.capability(name)).not.toBeNull();
      const testnet = createLighterTestnetVenue({ request: noRequest });
      for (const name of ['marketData', 'funding', 'paperFill'] as const) {
        expect(() => testnet.capability(name)).toThrow(`Venue capability ${name} not declared for https://api.testnet.lighter.xyz#300`);
      }
      expect(() => rest.capability('bogus' as any)).toThrow('Venue capability bogus not declared for https://mainnet.zklighter.elliot.ai#304');
    } finally { store.db.close(); }
  }, T);

  test('instrument parsing applies the Phase 2 market scope per network', () => {
    const mainnet = lighterPaperVenue({ request: noRequest }).capability('instruments');
    const testnet = createLighterTestnetVenue({ request: noRequest }).capability('instruments');
    const options = (marketId: number) => ({ marketId, now: NOW, fetchedAt: NOW });
    expect(mainnet.parse(body([mainnetRow, { ...mainnetRow, market_id: 2, symbol: 'SOL' }]), options(2)))
      .toEqual({ ok: false, reason: 'metadata-unavailable', detail: 'market out of Phase 2 scope' });
    expect(mainnet.parse(body([mainnetRow]), options(1)).ok).toBe(true);
    expect(testnet.parse(body([{ ...testnetRow, market_id: 1 }]), options(1)))
      .toEqual({ ok: false, reason: 'metadata-unavailable', detail: 'market out of Phase 2 scope' });
    const accepted = testnet.parse(body([testnetRow]), options(4096));
    expect(accepted.ok && accepted.instrument.marketId).toBe(4096);
  }, T);

  test('assertPaperVenue accepts only the Lighter mainnet venue with the paper capabilities', () => {
    const mainnet = lighterPaperVenue({ request: noRequest });
    expect(assertPaperVenue(mainnet)).toBe(mainnet);
    expect(() => assertPaperVenue(createLighterTestnetVenue({ request: noRequest }))).toThrow('Paper requires the Lighter mainnet venue');
    expect(() => assertPaperVenue({ ...mainnet, capabilities: { ...mainnet.capabilities, paperFill: false } })).toThrow('Paper requires the Lighter mainnet venue');
    expect(() => assertPaperVenue({ ...mainnet, identity: LIGHTER_TESTNET })).toThrow('Paper requires the Lighter mainnet venue');
    expect(() => assertPaperVenue(undefined as any)).toThrow('Paper requires the Lighter mainnet venue');
  }, T);
});
