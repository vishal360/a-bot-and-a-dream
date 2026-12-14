// Isolation: pure in-memory checks; injected fetch stubs record calls and never touch the network.
// VENUE-06: venue identity is the (restBase, chainId) pair, and Lighter traffic is origin-guarded.
import { describe, test, expect } from 'bun:test';
import { lighterHosts } from '../src/lighter';
import { LIGHTER_TESTNET_ORIGIN, LIGHTER_TESTNET_CHAIN_ID } from '../src/lighter-testnet-adapter';
import { readFileSync } from 'node:fs';
import type { VenueCapabilityMap, VenueCapabilityName } from '../src/venue';
import { LIGHTER_MAINNET, LIGHTER_TESTNET, LIGHTER_DOCS_REVIEWED_AT, assertLighterIdentity, guardVenueFetch, guardLighterHosts } from '../src/venue-identity';

const MAINNET = 'https://mainnet.zklighter.elliot.ai', TESTNET = 'https://api.testnet.lighter.xyz';

function recorder() {
  const calls: { input: string; init: RequestInit | undefined }[] = [];
  const request = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ input: String(input), init }); return new Response('{}'); }, { preconnect() {} }) as typeof fetch;
  return { calls, request };
}

describe('venue identity pairs', () => {
  test('only the two reviewed pairs construct, returning the frozen constants', () => {
    expect(assertLighterIdentity(MAINNET, 304)).toBe(LIGHTER_MAINNET);
    expect(assertLighterIdentity(TESTNET, 300)).toBe(LIGHTER_TESTNET);
    expect(Object.isFrozen(LIGHTER_MAINNET)).toBe(true);
    expect(Object.isFrozen(LIGHTER_TESTNET)).toBe(true);
    expect(LIGHTER_MAINNET).toEqual({ venue: 'lighter', network: 'mainnet', restBase: MAINNET, chainId: 304 });
    expect(LIGHTER_TESTNET).toEqual({ venue: 'lighter', network: 'testnet', restBase: TESTNET, chainId: 300 });
    expect(LIGHTER_DOCS_REVIEWED_AT).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('identity strings match the existing pinned hosts', () => {
    expect<string>(LIGHTER_MAINNET.restBase).toBe(lighterHosts.mainnet);
    expect<string>(LIGHTER_TESTNET.restBase).toBe(LIGHTER_TESTNET_ORIGIN);
    expect<number>(LIGHTER_TESTNET.chainId).toBe(LIGHTER_TESTNET_CHAIN_ID);
  });

  test('every mismatched or unreviewed pair throws', () => {
    const bad: [unknown, unknown][] = [
      [MAINNET, 300], [TESTNET, 304], ['https://testnet.zklighter.elliot.ai', 300], ['https://api.rh-testnet.lighter.xyz', 300],
      ['https://api.rh.lighter.xyz', 466324], [`${MAINNET}/`, 304], [`${MAINNET}/api`, 304], ['http://mainnet.zklighter.elliot.ai', 304],
      [MAINNET, '304'], [MAINNET, NaN], [MAINNET, undefined], [undefined, 304], [TESTNET, '300'],
    ];
    for (const [restBase, chainId] of bad)
      expect(() => assertLighterIdentity(restBase, chainId)).toThrow(`Venue identity (${String(restBase)}, ${String(chainId)}) is not a reviewed Lighter pair`);
  });
});

describe('guardVenueFetch', () => {
  test('forwards same-origin requests with redirect error merged into init', async () => {
    const { calls, request } = recorder();
    const guarded = guardVenueFetch(LIGHTER_MAINNET, request);
    await guarded(`${MAINNET}/api/v1/orderBooks`, { method: 'GET', headers: { accept: 'application/json' } });
    await guarded(new URL(`${MAINNET}/api/v1/funding-rates`));
    expect(calls).toEqual([
      { input: `${MAINNET}/api/v1/orderBooks`, init: { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error' } },
      { input: `${MAINNET}/api/v1/funding-rates`, init: { redirect: 'error' } },
    ]);
    expect(typeof guarded.preconnect).toBe('function');
  });

  test('refuses every other origin before the inner fetch is called', async () => {
    const { calls, request } = recorder();
    const guarded = guardVenueFetch(LIGHTER_MAINNET, request);
    for (const url of ['https://testnet.zklighter.elliot.ai/api/v1/orderBooks', `${TESTNET}/api/v1/orderBooks`, 'https://example.com/', 'not a url', 'http://mainnet.zklighter.elliot.ai/api'])
      await expect(guarded(url)).rejects.toThrow('Venue request origin refused');
    await expect(guarded(new Request('https://example.com/'))).rejects.toThrow('Venue request origin refused');
    const testnet = guardVenueFetch(LIGHTER_TESTNET, request);
    await expect(testnet(`${MAINNET}/api/v1/orderBooks`)).rejects.toThrow('Venue request origin refused');
    expect(calls).toEqual([]);
  });
});

describe('guardLighterHosts', () => {
  test('passes non-Lighter origins and the identity origin, merging redirect error into every init', async () => {
    const { calls, request } = recorder();
    const guarded = guardLighterHosts(LIGHTER_MAINNET, request);
    const alpacaInit = { headers: { 'APCA-API-KEY-ID': 'k' } };
    await guarded('https://api.binance.com/api/v3/ping');
    await guarded('https://paper-api.alpaca.markets/v2/account', alpacaInit);
    await guarded(`${MAINNET}/api/v1/orderBooks`, { method: 'GET' });
    expect(calls).toEqual([
      { input: 'https://api.binance.com/api/v3/ping', init: { redirect: 'error' } },
      { input: 'https://paper-api.alpaca.markets/v2/account', init: { ...alpacaInit, redirect: 'error' } },
      { input: `${MAINNET}/api/v1/orderBooks`, init: { method: 'GET', redirect: 'error' } },
    ]);
    expect(alpacaInit).toEqual({ headers: { 'APCA-API-KEY-ID': 'k' } }); // caller init is copied, never mutated
    expect(typeof guarded.preconnect).toBe('function');
  });

  test('refuses Lighter-family hosts whose origin is not the identity restBase', async () => {
    const { calls, request } = recorder();
    const guarded = guardLighterHosts(LIGHTER_MAINNET, request);
    for (const url of ['https://testnet.zklighter.elliot.ai/api', `${TESTNET}/api/v1/orderBooks`, 'https://lighter.xyz/', 'https://api.rh-testnet.lighter.xyz/api',
      'https://app.lighter.xyz/', 'http://mainnet.zklighter.elliot.ai/api', 'https://mainnet.zklighter.elliot.ai:8443/api', 'https://mainnet.zklighter.elliot.ai./api',
      'https://API.TESTNET.LIGHTER.XYZ./api', 'https://zklighter.elliot.ai/api', 'https://elliot.ai/', 'https://other.elliot.ai/api', 'https://ELLIOT.AI./', 'not a url'])
      await expect(guarded(url)).rejects.toThrow('Venue request origin refused');
    expect(calls).toEqual([]);
  });

  test('a testnet identity refuses mainnet Lighter traffic and still passes other origins', async () => {
    const { calls, request } = recorder();
    const guarded = guardLighterHosts(LIGHTER_TESTNET, request);
    await expect(guarded(`${MAINNET}/api/v1/orderBooks`)).rejects.toThrow('Venue request origin refused');
    await guarded(`${TESTNET}/api/v1/orderBooks`);
    await guarded('https://api.binance.com/api/v3/ping');
    expect(calls.map(call => call.input)).toEqual([`${TESTNET}/api/v1/orderBooks`, 'https://api.binance.com/api/v3/ping']);
  });
});

// VENUE-01: only marketData may be null (REST-depth mode); this fails typecheck if the capability map drifts.
type NullableCapabilities = { [K in VenueCapabilityName]: null extends VenueCapabilityMap[K] ? K : never }[VenueCapabilityName];
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const onlyMarketDataNullable: Exact<NullableCapabilities, 'marketData'> = true;
const mapCoversEveryName: Exact<keyof VenueCapabilityMap, VenueCapabilityName> = true;

describe('venue contract', () => {
  test('capability map nullability is pinned at the type level', () => {
    expect(onlyMarketDataNullable).toBe(true);
    expect(mapCoversEveryName).toBe(true);
  });

  test('src/venue.ts has only type imports and no execution-module specifiers', () => {
    const text = readFileSync(new URL('../src/venue.ts', import.meta.url), 'utf8');
    const imports = text.split(/\r?\n/).filter(line => line.startsWith('import '));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter(line => !line.startsWith('import type '))).toEqual([]);
    expect(text).not.toMatch(/execution-coordinator|testnet-execution-bridge|lighter-testnet-adapter|venue-lighter-execution/);
    expect(text).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
  });
});
