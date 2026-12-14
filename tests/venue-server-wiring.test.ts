// Isolation: reads src/server.ts as text and calls the guard with an in-memory fake; starts no server, no network.
// Static wiring proof: the server builds one Lighter mainnet venue and guards the pinned consumers by injection.
import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { LIGHTER_MAINNET, guardLighterHosts, guardVenueFetch } from '../src/venue-identity';
import { lighterPaperVenue } from '../src/venue-lighter';

const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
const count = (needle: string) => server.split(needle).length - 1;

test('server builds exactly one mainnet venue and hands it to Paper', () => {
  expect(count('createLighterMainnetVenue(')).toBe(1);
  expect(count('new Paper(store, venue)')).toBe(1);
  expect(count('new Paper(')).toBe(1);
  expect(count('new LighterStream(')).toBe(0);
  expect(server).not.toContain("from './lighter-stream'");
});

test('the Paper venue request is the guarded fetch, which refuses redirects and other origins', async () => {
  expect(server).toMatch(/createLighterMainnetVenue\(\{ store, request: guardVenueFetch\(LIGHTER_MAINNET, fetch\), stream:/);
  const seen: { url: string; redirect?: RequestRedirect }[] = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), redirect: init?.redirect });
    if (init?.redirect === 'error') throw new TypeError('redirect refused');
    return new Response(null, { status: 302, headers: { location: 'https://evil.example/books' } });
  }) as unknown as typeof fetch;
  // Same venue REST path as the server's mainnet venue, without constructing a stream.
  const venue = lighterPaperVenue({ request: guardVenueFetch(LIGHTER_MAINNET, fake) });
  await expect(venue.rest.get('/api/v1/orderBookDetails?market_id=1')).rejects.toThrow('redirect refused');
  expect(seen).toEqual([{ url: 'https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails?market_id=1', redirect: 'error' }]);
  await expect(guardVenueFetch(LIGHTER_MAINNET, fake)('https://evil.example/books')).rejects.toThrow('Venue request origin refused');
  expect(seen).toHaveLength(1);
});

test('market data consumers read the venue stream', () => {
  expect(server).toMatch(/const feed = venue\.marketData;/);
  expect(server).toMatch(/new FleetManager\(store, paper, feed,/);
  expect(server).toMatch(/new DataEngine\(store, feed\.evidence,/);
});

test('pinned Lighter consumers receive guarded fetches through their constructors', () => {
  expect(server).toMatch(/new LighterMarkets\(guardVenueFetch\(LIGHTER_MAINNET, [^)]+\)\)/);
  expect(count('new LighterMarkets(')).toBe(1);
  expect(server).toMatch(/new Operations\(store, new Vault\('data\/vault\.key'\), guardLighterHosts\(LIGHTER_MAINNET, /);
  expect(count('new Operations(')).toBe(1);
});

test('the Operations testnet sync URL is refused before I/O while broker hosts pass through', async () => {
  const seen: string[] = [];
  const fake = (async (input: RequestInfo | URL) => { seen.push(String(input)); return Response.json({ ok: true }); }) as unknown as typeof fetch;
  const guarded = guardLighterHosts(LIGHTER_MAINNET, fake);
  await expect(guarded('https://testnet.zklighter.elliot.ai/api/v1/account?by=index&value=1')).rejects.toThrow('Venue request origin refused');
  expect(seen).toEqual([]);
  const response = await guarded('https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT');
  expect(response.ok).toBe(true);
  expect(seen).toEqual(['https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT']);
});
