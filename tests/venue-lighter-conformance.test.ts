// Isolation: ':memory:' stores only, injected request stubs, globalThis.fetch is never called; no network.
import { describe, test, expect } from 'bun:test';
import { Store } from '../src/store';
import { LIGHTER_MAINNET, LIGHTER_TESTNET } from '../src/venue-identity';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS } from '../src/lighter-fee-schedule';
import { matchIocWithFee } from '../src/paper-fee-matching';
import { PaperFunding } from '../src/paper-funding';
import { LighterStream } from '../src/lighter-stream';
import { BTC_FIXTURE_MARKET } from '../src/paper-parity-fixture';
import {
  LIGHTER_CAPABILITIES, assertPaperVenue, createLighterMainnetVenue, createLighterTestnetVenue, createLighterVenue, lighterPaperVenue,
} from '../src/venue-lighter';

const T = 30_000;
const NOW = Date.parse('2026-12-09T13:31:01Z');
const body = (rows: unknown[]) => ({ code: 200, order_book_details: rows });
const noRequest = (async () => { throw new Error('unexpected request'); }) as unknown as typeof fetch;
const testnetRow = { symbol: 'BTC', market_id: 4096, market_type: 'perp', status: 'active', is_frozen: false, size_decimals: 5, price_decimals: 1,
  supported_size_decimals: 5, supported_price_decimals: 1, supported_quote_decimals: 6, min_base_amount: '0.00020', min_quote_amount: '10.000000' };
const mainnetRow = { ...BTC_FIXTURE_MARKET, size_decimals: 5, price_decimals: 2 };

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
