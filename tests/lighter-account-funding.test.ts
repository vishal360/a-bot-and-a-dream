import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessAccountFunding, collectAccountFunding, readAccountFunding } from '../scripts/lighter-account-funding';
import { describePublicFundingBundle } from '../src/lighter-funding-bundle';
import { sha256Hex } from '../src/paper-release-manifest';

const HOUR = 3600;
const from = Date.parse('2026-12-02T00:00:00Z') / 1000;
const request = { accountIndex: 987654321, from, to: from + 7 * HOUR };
const clock = (hours: number) => () => new Date(1000 * (request.to + hours * HOUR)).toISOString();
const token = 'test-only:opaque-auth-token';
const authority = { authorizeAccountRead: true, token };
const roots: string[] = [];
function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'algory-btc-account-funding-'));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const row = (hour: number, overrides: Record<string, unknown> = {}) => ({
  timestamp: from + hour * HOUR, funding_id: 100 + hour, market_id: 1, position_side: 'long',
  change: '-0.050001', discount: '0', rate: '0.000001', position_size: '0.05', ...overrides,
});
const page = (rows: unknown[], cursor?: string | null) => Response.json({ code: 200, position_fundings: rows, next_cursor: cursor });
function mockTransport(...responses: Response[]) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const transport = (async (url: URL, init?: RequestInit) => {
    calls.push({ url, init });
    const response = responses.shift();
    if (!response) throw new Error('Unexpected extra request');
    return response;
  }) as typeof fetch;
  return { calls, transport };
}
function writePublic(root: string, marketId = 1, to = request.to) {
  const directory = join(root, `public-${marketId}-${to}`);
  mkdirSync(directory);
  const raw = Buffer.from(JSON.stringify({ code: 200, resolution: '1h', fundings: Array.from(
    { length: (to - from) / HOUR + 1 }, (_, i) => ({ timestamp: from + i * HOUR, value: '1.00000001', rate: '0.0001', direction: 'long' }),
  ) }));
  const bundle = describePublicFundingBundle({ marketId, symbol: 'BTC', from, to }, request.to + HOUR, raw);
  writeFileSync(join(directory, 'response.json'), raw);
  writeFileSync(join(directory, 'manifest.json'), bundle.manifestBytes);
  writeFileSync(join(directory, 'history.json'), bundle.historyBytes);
  return { directory, sha256: bundle.manifestSha256 };
}

test('private BTC capture pins bounded raw GET pages, hides token and cursor, and verifies offline', async () => {
  const directory = join(fixtureRoot(), 'first');
  const next = 'opaque/cursor+=';
  const upstream = mockTransport(page([row(8), row(6)], next), page([row(-1), row(0)], null));
  const result = await collectAccountFunding(directory, request, authority, upstream.transport, clock(1));
  expect(upstream.calls).toHaveLength(2);
  for (const [i, { url, init }] of upstream.calls.entries()) {
    expect(url.origin + url.pathname).toBe('https://mainnet.zklighter.elliot.ai/api/v1/positionFunding');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      account_index: String(request.accountIndex), market_ids: '1', side: 'all', limit: '50',
      start_timestamp: String(from - HOUR), end_timestamp: String(request.to + HOUR), ...(i ? { cursor: next } : {}),
    });
    expect(url.href).not.toContain(token);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: token } });
  }
  expect(result.rows.map(value => value.timestamp)).toEqual([from, from + 6 * HOUR]);
  expect(result.manifest.pages[1].cursorSha256).toBe(sha256Hex(next));
  expect(result.manifestBytes.toString()).not.toContain(next);
  expect(result.manifestBytes.toString()).not.toContain(token);
  expect(result.manifest).toMatchObject({ accountRows: 2, accountSettlementVerified: false, ordersAuthorized: false });
  const pin = { directory, sha256: result.manifestSha256 };
  expect(readAccountFunding(pin)).toEqual(result);
  expect(() => readAccountFunding({ ...pin, sha256: '0'.repeat(64) })).toThrow('pinned digest');
  await expect(collectAccountFunding(directory, request, authority, upstream.transport, clock(1))).rejects.toThrow('EEXIST');
  const firstPage = join(directory, 'position-funding-01.json');
  writeFileSync(firstPage, Buffer.concat([readFileSync(firstPage), Buffer.from('\n')]));
  expect(() => readAccountFunding(pin)).toThrow('do not reproduce');
  expect(upstream.calls).toHaveLength(2);
});

test('rejects missing explicit authority and incorrect windows before networking or creating a capture', async () => {
  const directory = join(fixtureRoot(), 'blocked');
  const upstream = mockTransport();
  const capture = (scope = request, auth = authority) => collectAccountFunding(directory, scope, auth, upstream.transport, clock(1));
  await expect(capture(request, { ...authority, authorizeAccountRead: false })).rejects.toThrow('authorization');
  await expect(capture(request, { ...authority, token: 'with a whitespace or prefix' })).rejects.toThrow('authorization');
  await expect(capture({ ...request, from: from + 1 })).rejects.toThrow('mature UTC hours');
  await expect(capture({ ...request, to: request.to + HOUR })).rejects.toThrow('mature UTC hours');
  await expect(capture({ ...request, accountIndex: -1 })).rejects.toThrow('mature UTC hours');
  expect(upstream.calls).toHaveLength(0);
  expect(existsSync(directory)).toBe(false);
});

test('denied, oversized and malformed responses never publish a manifest or sensitive body', async () => {
  const root = fixtureRoot();
  const errors = [
    [new Response(token, { status: 401 }), 'HTTP 401'],
    [Response.json({ code: 200, position_fundings: [] }, { status: 206 }), 'HTTP 206'],
    [new Response('x'.repeat(128 * 1024 + 1)), 'byte bound'],
    [new Response(`{"unexpected": "${token}" invalid}`), 'Invalid JSON'],
    [Response.json({ code: 200, position_fundings: [], extension: token }), 'echoed its authorization token'],
  ] as const;
  for (const [index, [response, message]] of errors.entries()) {
    const directory = join(root, String(index));
    const upstream = mockTransport(response);
    await expect(collectAccountFunding(directory, request, authority, upstream.transport, clock(1))).rejects.toThrow(message);
    expect(upstream.calls).toHaveLength(1);
    expect(existsSync(join(directory, 'manifest.json'))).toBe(false);
    expect(existsSync(join(directory, 'position-funding-01.json'))).toBe(false);
  }
});

test('refuses overlaps, cursor loops, wrong market, out-of-range pages and truncated chains', async () => {
  const root = fixtureRoot();
  const errors: [Response[], string][] = [
    [[page([row(1)], 'next'), page([row(2, { funding_id: 101 })])], 'overlap'],
    [[page([row(1)], 'next'), page([row(1, { funding_id: 102 })])], 'overlap'],
    [[page([row(1)], 'next'), page([row(2)], 'next')], 'repeated'],
    [[page([row(1, { market_id: 2 })])], 'identity'],
    [[page([row(9)])], 'escape'],
    [[page([], 'next')], 'cursor'],
    [Array.from({ length: 16 }, (_, i) => page([row(i - 1)], `next-${i}`)), 'incomplete'],
  ];
  for (const [index, [responses, message]] of errors.entries()) {
    const directory = join(root, String(index));
    const scope = index === errors.length - 1 ? { ...request, to: from + 15 * HOUR } : request;
    const upstream = mockTransport(...responses);
    const now = index === errors.length - 1 ? clock(10) : clock(1);
    await expect(collectAccountFunding(directory, scope, authority, upstream.transport, now)).rejects.toThrow(message);
    expect(existsSync(join(directory, 'manifest.json'))).toBe(false);
    if (index === errors.length - 1) expect(upstream.calls).toHaveLength(16);
  }
});

test('paired readback distinguishes missing, amended, exact, arithmetic inconsistent and discounted rows', async () => {
  const root = fixtureRoot();
  const short = row(1, { position_side: 'short', change: '0.05' });
  const notFloored = row(2, { change: '-0.050000' });
  const discount = row(3, { discount: '0.01' });
  const wrongRate = row(4, { rate: '0.00001' });
  const capture = async (name: string, rows: unknown[], observed: number, scope = request) => {
    const directory = join(root, name);
    const result = await collectAccountFunding(directory, scope, authority, mockTransport(page(rows)).transport, clock(observed));
    return { directory, sha256: result.manifestSha256 };
  };
  const first = await capture('first', [row(0), short, notFloored, discount, wrongRate, row(5), row(6)], 1);
  const second = await capture('second', [
    row(0, { change: '-0.050001000', position_size: '0.05000' }), short, notFloored, discount, wrongRate, row(5, { funding_id: 205 }),
  ], 2);
  const publicPin = writePublic(root);
  const report = assessAccountFunding(first, second, publicPin);
  expect(report).toMatchObject({
    firstManifestSha256: first.sha256, secondManifestSha256: second.sha256, publicManifestSha256: publicPin.sha256,
    coverage: { stable: 5, changed: 1, removed: 1, added: 0, noAccountRow: 1 },
    arithmetic: { exact: 2, mismatch: 1, unsupportedPrecision: 0, discountUnmodeled: 1, inconsistent: 1 },
    accountSettlementVerified: false, boundaryOrderingVerified: false, roundingVerified: false,
    finalityVerified: false, ordersAuthorized: false,
  });
  expect(() => assessAccountFunding(first, first, publicPin)).toThrow('at least one hour');
  expect(() => assessAccountFunding(first, second, writePublic(root, 2))).toThrow('does not cover');
  expect(() => assessAccountFunding(first, second, writePublic(root, 1, request.to - HOUR))).toThrow('does not cover');
  const otherAccount = await capture('other-account', [], 3, { ...request, accountIndex: 7 });
  expect(() => assessAccountFunding(first, otherAccount, publicPin)).toThrow('same account');
  const cli = Bun.spawnSync([process.execPath, 'scripts/btc-account-funding.ts', 'assess', first.directory,
    first.sha256, second.directory, second.sha256, publicPin.directory, publicPin.sha256]);
  expect(cli.exitCode, cli.stderr.toString()).toBe(0);
  expect(JSON.parse(cli.stdout.toString())).toEqual(report);
  expect(cli.stdout.toString()).not.toContain(String(request.accountIndex));
});
