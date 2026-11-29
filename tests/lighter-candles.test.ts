import { test, expect } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { BUCKET_MS, CANDLE_ORIGIN, CandleInputError, FINALITY_MARGIN_MS, MAX_BODY_BYTES, PACING_MS, candleUrl, collectCandles, parseUtc, planPages, validatePage, validateRow, writeBundle } from '../src/lighter-candles';
import { canonicalJson } from '../src/archive-audit';

const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
const T0 = Date.UTC(2026, 9, 1, 0, 0, 0), NOW = T0 + 200 * 86_400_000;
const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
const row = (t: number, over: Record<string, unknown> = {}) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 2, V: 200, i: 7 + t / BUCKET_MS, ...over });
const body = (c: unknown[], over: Record<string, unknown> = {}) => JSON.stringify({ code: 200, r: '5m', c, ...over });
type Handler = (url: URL) => Response;
/** Fake venue: every bucket in [start, end] inclusive, unless the handler overrides. Never touches the network. */
function venue(handler?: Handler) {
  const calls: string[] = [];
  const request = (async (input: any, init?: RequestInit) => {
    expect(init?.redirect).toBe('error');
    const url = new URL(String(input)); calls.push(url.toString());
    if (handler) return handler(url);
    const s = Number(url.searchParams.get('start_timestamp')) * 1000, e = Number(url.searchParams.get('end_timestamp')) * 1000, c = [];
    for (let t = s; t <= e; t += BUCKET_MS) c.push(row(t));
    return new Response(body(c), { status: 200 });
  }) as unknown as typeof fetch;
  return { request, calls };
}
const sleeps: number[] = [];
const run = (fromMs: number, toMs: number, request: typeof fetch) => collectCandles({ fromMs, toMs, request, now: () => NOW, sleep: async ms => { sleeps.push(ms); } });
function withDir(fn: (dir: string) => void | Promise<void>) {
  return async () => {
    const dir = join(realpathSync(tmpdir()), `abad-candles-${crypto.randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

test('range planning: aligned [from, to), <= 90 days, completed buckets only, <= 500 buckets per page', () => {
  expect(parseUtc('2026-10-01')).toBe(T0);
  expect(parseUtc('2026-10-01T00:05:00Z')).toBe(T0 + BUCKET_MS);
  for (const bad of ['2026-10-01T00:00:00+02:00', '2026-13-01', 'yesterday', '2026-02-30']) expect(() => parseUtc(bad)).toThrow(CandleInputError);
  const pages = planPages(T0, T0 + 90 * 86_400_000, NOW);
  expect(pages).toHaveLength(52);
  expect(pages[0]).toMatchObject({ index: 1, startMs: T0, endMs: T0 + 500 * BUCKET_MS });
  expect(pages.at(-1)!.endMs).toBe(T0 + 90 * 86_400_000);
  expect(() => planPages(T0, T0 + 90 * 86_400_000 + BUCKET_MS, NOW)).toThrow('90 days');
  expect(() => planPages(T0 + 1000, T0 + BUCKET_MS, NOW)).toThrow('aligned');
  expect(() => planPages(T0, T0, NOW)).toThrow('from < to');
  const forming = Math.floor(NOW / BUCKET_MS) * BUCKET_MS;
  expect(() => planPages(forming - BUCKET_MS, forming, NOW)).toThrow('forming or future');
  expect(() => planPages(T0, T0 + BUCKET_MS, T0 + BUCKET_MS + FINALITY_MARGIN_MS - 1)).toThrow('forming or future');
  const url = new URL(candleUrl(T0, T0 + BUCKET_MS));
  expect(url.origin).toBe(CANDLE_ORIGIN); expect(url.protocol).toBe('https:'); expect(url.pathname).toBe('/api/v1/candles');
  expect(Object.fromEntries(url.searchParams)).toEqual({ market_id: '1', resolution: '5m', start_timestamp: String(T0 / 1000), end_timestamp: String((T0 + BUCKET_MS) / 1000),
    count_back: '0', set_timestamp_to_end: 'false', merge_mark_price: 'false' });
});

test('row validation is strict and case-sensitive, including v/V confusion', () => {
  expect(validateRow(row(T0))).toEqual(row(T0) as any);
  const bad: [Record<string, unknown>, string][] = [
    [{ v: 200, V: 2 }, 'inconsistent'],          // base and quote volume swapped
    [{ v: 0, V: 5 }, 'inconsistent'],
    [{ v: -1 }, 'field v'],
    [{ o: '100' }, 'field o'],
    [{ h: 99.5 }, 'OHLC'],
    [{ l: 0 }, 'field l'],
    [{ t: T0 + 1 }, 'aligned'],
    [{ i: -1 }, 'field i'],
  ];
  for (const [over, message] of bad) expect(() => validateRow(row(T0, over))).toThrow(message);
  const { v, ...noBase } = row(T0);
  expect(() => validateRow(noBase)).toThrow('Unexpected candle fields');
  expect(() => validateRow({ ...noBase, vol: v })).toThrow('Unexpected candle fields');
  expect(() => validateRow({ ...row(T0), X: 1 })).toThrow('Unexpected candle fields');
  expect(() => validateRow({ ...row(T0), oo: 100 })).toThrow('Unexpected candle fields');
  const page = { index: 1, startMs: T0, endMs: T0 + 2 * BUCKET_MS, url: '' };
  expect(validatePage(body([row(T0), row(T0 + BUCKET_MS), row(T0 + 2 * BUCKET_MS)]), page)).toMatchObject({ returned: 3, boundary: { t: T0 + 2 * BUCKET_MS } });
  expect(() => validatePage(body([row(T0 - BUCKET_MS)]), page)).toThrow('outside the requested window');
  expect(() => validatePage(body([row(T0 + 2 * BUCKET_MS), row(T0 + 2 * BUCKET_MS)]), page)).toThrow('outside the requested window');
  expect(() => validatePage(body([], { r: '1m' }), page)).toThrow('Unexpected response shape');
  expect(() => validatePage(body([], { code: 500 }), page)).toThrow('Unexpected response shape');
  expect(() => validatePage('{"code":200,"r":"5m","c":{}}', page)).toThrow('Unexpected response shape');
  expect(() => validatePage('<html>', page)).toThrow('not JSON');
});

test('documented optional raw O/H/L/C fields are validated, kept out of klines and part of duplicate identity', async () => {
  // A zero-volume flat row carrying the optional raw prices, as seen once in a real page.
  const flat = row(T0 + 3 * BUCKET_MS, { o: 100, h: 100, l: 100, c: 100, v: 0, V: 0, O: 100, H: 100, L: 100, C: 100 });
  expect(validateRow(flat)).toEqual(flat as any);
  expect(validateRow(row(T0, { O: 100 }))).toMatchObject({ O: 100 });
  for (const [over, message] of [[{ O: '100' }, 'field O'], [{ H: 0 }, 'field H'], [{ O: 100, H: 99, L: 98, C: 100 }, 'raw OHLC'], [{ O: 100, X: 1 }, 'Unexpected candle fields']] as [Record<string, unknown>, string][])
    expect(() => validateRow(row(T0, over))).toThrow(message);
  const rows = [0, 1, 2, 4, 5].map(k => row(T0 + k * BUCKET_MS));
  rows.splice(3, 0, flat);
  const mixed = await run(T0, T0 + 6 * BUCKET_MS, venue(() => new Response(body(rows))).request);
  expect(mixed.manifest as any).toMatchObject({ status: 'sealed', allExpectedPresent: true, counts: { returnedUniqueBuckets: 6 } });
  expect(mixed.klines![3]).toEqual({ openTime: T0 + 3 * BUCKET_MS, open: 100, high: 100, low: 100, close: 100, volume: 0, closeTime: T0 + 4 * BUCKET_MS - 1 });
  expect(Object.keys(mixed.klines![3]).sort()).toEqual(['close', 'closeTime', 'high', 'low', 'open', 'openTime', 'volume']);
  expect(Buffer.from(mixed.pages[0].body).toString('utf8')).toContain('"O":100');
  const unknown = await run(T0, T0 + 2 * BUCKET_MS, venue(() => new Response(body([row(T0), row(T0 + BUCKET_MS, { Z: 1 })]))).request);
  expect((unknown.manifest as any).errors[0]).toContain('Unexpected candle fields');
  expect(unknown.klines).toBeNull();
  // Same bucket with and without the raw fields is not an exact duplicate.
  const differs = await run(T0, T0 + BUCKET_MS, venue(() => new Response(body([row(T0), row(T0, { O: 100, H: 101, L: 99, C: 100.5 })]))).request);
  expect((differs.manifest as any).errors[0]).toContain('Conflicting duplicate');
});

test('two pages with an inclusive boundary candle seal exactly once, with raw bodies and Lab klines', withDir(async dir => {
  sleeps.length = 0;
  const from = T0, to = T0 + 600 * BUCKET_MS, { request, calls } = venue();
  const bundle = await run(from, to, request);
  const m: any = bundle.manifest;
  expect(m.status).toBe('sealed');
  expect(calls).toHaveLength(2);
  expect(sleeps).toEqual([PACING_MS]);
  expect(m.counts).toMatchObject({ pagesPlanned: 2, pagesFetched: 2, expectedBuckets: 600, returnedUniqueBuckets: 600, duplicatesIdentical: 0, boundaryRowsCrossChecked: 1, missingBuckets: 0 });
  expect(m.allExpectedPresent).toBe(true);
  expect(m.pages.map((p: any) => p.boundaryRows)).toEqual([1, 1]);
  expect(bundle.klines![0]).toEqual({ openTime: T0, open: 100, high: 101, low: 99, close: 100.5, volume: 2, closeTime: T0 + BUCKET_MS - 1 });
  expect(bundle.klines!.at(-1)!.openTime).toBe(to - BUCKET_MS);
  const target = writeBundle(join(dir, 'bundle'), bundle);
  expect(readdirSync(target).sort()).toEqual(['klines.json', 'manifest.json', 'pages']);
  const manifest = JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8'));
  for (const p of manifest.pages) expect(sha(readFileSync(join(target, ...p.file.split('/'))))).toBe(p.sha256);
  expect(sha(readFileSync(join(target, 'klines.json')))).toBe(manifest.klines.sha256);
  const { bundleSha256, collectedAtUtc, note, ...content } = manifest;
  expect(sha(canonicalJson(content))).toBe(bundleSha256);
  // Same inputs, later collection time: identical content digest.
  const again = await collectCandles({ fromMs: from, toMs: to, request: venue().request, now: () => NOW + 1000, sleep: async () => {} });
  expect((again.manifest as any).bundleSha256).toBe(bundleSha256);
  expect((again.manifest as any).collectedAtUtc).not.toBe(collectedAtUtc);
}));

test('boundary conflicts and conflicting duplicates stop collection as incomplete; identical duplicates dedupe', async () => {
  const to = T0 + 600 * BUCKET_MS, boundary = T0 + 500 * BUCKET_MS;
  const conflict = await run(T0, to, venue(url => {
    const s = Number(url.searchParams.get('start_timestamp')) * 1000, e = Number(url.searchParams.get('end_timestamp')) * 1000, c = [];
    for (let t = s; t <= e; t += BUCKET_MS) c.push(row(t, t === boundary && s === T0 ? { c: 100.7 } : {}));
    return new Response(body(c));
  }).request);
  expect((conflict.manifest as any).status).toBe('incomplete');
  expect((conflict.manifest as any).errors[0]).toContain('conflicts across pages');
  expect(conflict.klines).toBeNull();
  const dup = await run(T0, T0 + 3 * BUCKET_MS, venue(() => new Response(body([row(T0), row(T0), row(T0 + BUCKET_MS), row(T0 + 2 * BUCKET_MS)]))).request);
  expect((dup.manifest as any)).toMatchObject({ status: 'sealed', counts: { duplicatesIdentical: 1, returnedUniqueBuckets: 3 } });
  const clash = await run(T0, T0 + 3 * BUCKET_MS, venue(() => new Response(body([row(T0), row(T0, { c: 100.9 })]))).request);
  expect((clash.manifest as any).errors[0]).toContain('Conflicting duplicate');
  expect(clash.klines).toBeNull();
});

test('gaps are counted and listed, never filled', async () => {
  const missing = new Set([T0 + BUCKET_MS, T0 + 2 * BUCKET_MS, T0 + 5 * BUCKET_MS]);
  const bundle = await run(T0, T0 + 6 * BUCKET_MS, venue(() => new Response(body([0, 1, 2, 3, 4, 5].map(k => T0 + k * BUCKET_MS).filter(t => !missing.has(t)).map(t => row(t))))).request);
  const m: any = bundle.manifest;
  expect(m).toMatchObject({ status: 'sealed', allExpectedPresent: false, counts: { expectedBuckets: 6, returnedUniqueBuckets: 3, missingBuckets: 3 } });
  expect(m.missingRanges.list).toEqual([
    { fromUtc: new Date(T0 + BUCKET_MS).toISOString(), toUtc: new Date(T0 + 3 * BUCKET_MS).toISOString(), buckets: 2 },
    { fromUtc: new Date(T0 + 5 * BUCKET_MS).toISOString(), toUtc: new Date(T0 + 6 * BUCKET_MS).toISOString(), buckets: 1 },
  ]);
  expect(bundle.klines!.map(k => k.openTime)).toEqual([T0, T0 + 3 * BUCKET_MS, T0 + 4 * BUCKET_MS]);
});

test('HTTP, redirect, size and shape failures produce an incomplete bundle and stop further requests', async () => {
  const cases: [Handler, string][] = [
    [() => new Response('busy', { status: 503 }), 'HTTP 503'],
    [() => new Response('', { status: 302, headers: { location: 'https://example.com' } }), 'Redirected'],
    [() => { const r = new Response(body([])); Object.defineProperty(r, 'redirected', { value: true }); return r; }, 'Redirected'],
    [() => new Response('x'.repeat(MAX_BODY_BYTES + 1)), 'exceeds 1 MiB'],
    [() => new Response(body([], { r: '1h' })), 'Unexpected response shape'],
    [() => new Response('not json'), 'not JSON'],
  ];
  for (const [handler, message] of cases) {
    const { request, calls } = venue(handler);
    const bundle = await run(T0, T0 + 600 * BUCKET_MS, request);
    const m: any = bundle.manifest;
    expect(m.status).toBe('incomplete');
    expect(m.errors[0]).toContain(message);
    expect(calls).toHaveLength(1);
    expect(bundle.klines).toBeNull();
    expect(m.klines).toBeNull(); expect(m.missingRanges).toBeNull(); expect(m.allExpectedPresent).toBeNull();
  }
  const thrown = await run(T0, T0 + BUCKET_MS, (async () => { throw new Error('network down'); }) as unknown as typeof fetch);
  expect((thrown.manifest as any).errors[0]).toContain('network down');
});

test('an incomplete bundle is written without klines.json and is clearly marked', withDir(async dir => {
  const bundle = await run(T0, T0 + 600 * BUCKET_MS, venue(url => Number(url.searchParams.get('start_timestamp')) * 1000 === T0 ? new Response(body([row(T0)])) : new Response('fail', { status: 500 })).request);
  const target = writeBundle(join(dir, 'partial'), bundle);
  expect(existsSync(join(target, 'klines.json'))).toBe(false);
  expect(readdirSync(join(target, 'pages')).sort()).toEqual(['page-0001.json', 'page-0002.json']);
  expect(JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8'))).toMatchObject({ status: 'incomplete', klines: null });
}));

test('output must be a new directory under an existing, unlinked parent; nothing is overwritten', withDir(async dir => {
  const bundle = await run(T0, T0 + BUCKET_MS, venue().request);
  mkdirSync(join(dir, 'exists'));
  expect(() => writeBundle(join(dir, 'exists'), bundle)).toThrow('already exists');
  expect(() => writeBundle(join(dir, 'missing-parent', 'b'), bundle)).toThrow('parent');
  mkdirSync(join(dir, 'real'));
  symlinkSync(join(dir, 'real'), join(dir, 'alias'), dirLink);
  expect(() => writeBundle(join(dir, 'alias', 'b'), bundle)).toThrow();
  expect(readdirSync(join(dir, 'real'))).toEqual([]);
  writeFileSync(join(dir, 'file'), 'x');
  expect(() => writeBundle(join(dir, 'file'), bundle)).toThrow('already exists');
}));

test('module and CLI have no other network or database paths; CLI refuses before any request', withDir(async dir => {
  const text = readFileSync(resolve(import.meta.dir, '..', 'src', 'lighter-candles.ts'), 'utf8');
  for (const banned of ['fetch(', 'WebSocket', "from './store'", 'bun:sqlite', '.evaluate(', 'apiKey', 'Authorization']) expect(text).not.toContain(banned);
  expect(text.match(/https:\/\//g)).toHaveLength(1);
  const script = resolve(import.meta.dir, '..', 'scripts', 'fetch-lighter-btc-candles.ts');
  const cli = (...args: string[]) => Bun.spawnSync(['bun', script, ...args], { cwd: dir });
  expect(cli('--from', '2026-10-01', '--to', '2099-01-01', '--out', join(dir, 'b')).exitCode).toBe(2);
  expect(cli('--from', '2026-10-01T00:01:00Z', '--to', '2026-10-02', '--out', join(dir, 'b')).exitCode).toBe(2);
  mkdirSync(join(dir, 'taken'));
  expect(cli('--from', '2026-10-01', '--to', '2026-10-02', '--out', join(dir, 'taken')).exitCode).toBe(2);
  expect(cli('--from', '2026-10-01').exitCode).toBe(2);
  expect(existsSync(join(dir, 'b'))).toBe(false);
}));
