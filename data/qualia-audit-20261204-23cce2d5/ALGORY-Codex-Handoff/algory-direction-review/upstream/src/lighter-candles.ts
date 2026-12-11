/** Bounded public Lighter BTC 5-minute candle acquisition (docs/BTC_ROADMAP.md, P0c screening lane).
 *
 *  Public screening input only: venue candles are not depth, observed fills, funding
 *  evidence or research qualification. No credentials, account endpoints, database,
 *  strategy evaluation or gap filling. Requests go to one fixed HTTPS endpoint,
 *  sequentially, with bounded body size, time, request count and pacing.
 *
 *  Schema (elliottech/lighter-python docs/CandlestickApi.md, docs/Candle.md) as observed:
 *  { code: 200, r: '5m', c: [{ t: open ms, o, h, l, c, v: base volume, V: quote volume, i: trade id, O?, H?, L?, C? }] }
 *  Lowercase o/h/l/c and v are the normalized screening series under the fixed unmerged query.
 *  The documented optional uppercase raw prices are validated, kept in the raw page bytes and
 *  in duplicate comparison, but never substituted into klines. */
import { existsSync, lstatSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { assertSafePath } from './path-safety';
import { canonicalJson } from './archive-audit';
import type { Kline } from './backtest-klines';

export const CANDLE_BUNDLE_VERSION = 'lighter-candles-bundle/v1';
export const CANDLE_ORIGIN = 'https://mainnet.zklighter.elliot.ai';
export const CANDLE_PATH = '/api/v1/candles';
export const BTC = { marketId: 1, symbol: 'BTC', product: 'perpetual' } as const;
export const RESOLUTION = '5m';
export const BUCKET_MS = 300_000;
export const MAX_SPAN_MS = 90 * 86_400_000;
export const PAGE_BUCKETS = 500;
export const MAX_REQUESTS = 60;
export const MAX_BODY_BYTES = 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 20_000;
export const PACING_MS = 1000;
/** A bucket is collected only once it ended at least this long ago (no forming candle). */
export const FINALITY_MARGIN_MS = 60_000;
const ROW_KEYS = ['V', 'c', 'h', 'i', 'l', 'o', 't', 'v'];
/** Optional raw price fields defined by the official model (lighter/models/candle.py). */
const OPTIONAL_RAW_KEYS = ['C', 'H', 'L', 'O'] as const;
const MAX_LISTED_RANGES = 500;

export class CandleInputError extends Error {}
export type CandleRow = { t: number; o: number; h: number; l: number; c: number; v: number; V: number; i: number; O?: number; H?: number; L?: number; C?: number };
export type PagePlan = { index: number; startMs: number; endMs: number; url: string };
export type PageRecord = PagePlan & { file: string; httpStatus: number | null; bytes: number; sha256: string | null; rowsReturned: number; rowsInPage: number; boundaryRows: number };
export type CandleBundle = { manifest: Record<string, unknown>; pages: { file: string; body: Uint8Array }[]; klines: Kline[] | null };

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();

/** Accepts YYYY-MM-DD or YYYY-MM-DDTHH:MM[:SS]Z (UTC only). */
export function parseUtc(text: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?Z)?$/.test(text)) throw new CandleInputError(`Invalid UTC time: ${text.slice(0, 40)} (use YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ)`);
  const ms = Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text);
  if (!Number.isSafeInteger(ms) || iso(ms).slice(0, text.length === 10 ? 10 : 16) !== (text.length === 10 ? text : text.slice(0, 16))) throw new CandleInputError(`Invalid UTC time: ${text.slice(0, 40)}`);
  return ms;
}

export function candleUrl(startMs: number, endMs: number): string {
  const url = new URL(CANDLE_PATH, CANDLE_ORIGIN);
  url.search = new URLSearchParams({ market_id: String(BTC.marketId), resolution: RESOLUTION, start_timestamp: String(startMs / 1000), end_timestamp: String(endMs / 1000),
    count_back: '0', set_timestamp_to_end: 'false', merge_mark_price: 'false' }).toString();
  return url.toString();
}

/** [fromMs, toMs): aligned, completed, at most 90 days, split into pages of <= 500 buckets. */
export function planPages(fromMs: number, toMs: number, nowMs: number): PagePlan[] {
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || fromMs >= toMs) throw new CandleInputError('Range must satisfy from < to');
  if (fromMs % BUCKET_MS || toMs % BUCKET_MS) throw new CandleInputError('from and to must be aligned to 5-minute UTC buckets');
  if (toMs - fromMs > MAX_SPAN_MS) throw new CandleInputError('Range exceeds 90 days');
  if (toMs + FINALITY_MARGIN_MS > nowMs) throw new CandleInputError('Range includes a forming or future bucket; choose an earlier --to');
  const pages: PagePlan[] = [];
  for (let start = fromMs, index = 1; start < toMs; start += PAGE_BUCKETS * BUCKET_MS, index++) {
    const end = Math.min(toMs, start + PAGE_BUCKETS * BUCKET_MS);
    pages.push({ index, startMs: start, endMs: end, url: candleUrl(start, end) });
  }
  if (pages.length > MAX_REQUESTS) throw new CandleInputError('Range needs too many requests');
  return pages;
}

const finite = (v: unknown, name: string, min: number, strictlyPositive = false) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (strictlyPositive && v <= 0)) throw new Error(`Invalid candle field ${name}`);
  return v;
};
/** Strict row validation. Field names are case-sensitive: v is base volume, V is quote volume. */
export function validateRow(raw: unknown): CandleRow {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Candle row is not an object');
  const keys = Object.keys(raw), required = keys.filter(k => ROW_KEYS.includes(k));
  if (required.length !== ROW_KEYS.length || keys.some(k => !ROW_KEYS.includes(k) && !(OPTIONAL_RAW_KEYS as readonly string[]).includes(k)))
    throw new Error(`Unexpected candle fields: ${[...keys].sort().join(',').slice(0, 80)}`);
  const r = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(r.t) || (r.t as number) < 0 || (r.t as number) % BUCKET_MS) throw new Error('Candle t must be a 5-minute-aligned millisecond timestamp');
  const o = finite(r.o, 'o', 0, true), h = finite(r.h, 'h', 0, true), l = finite(r.l, 'l', 0, true), c = finite(r.c, 'c', 0, true);
  const v = finite(r.v, 'v', 0), V = finite(r.V, 'V', 0);
  if (!Number.isSafeInteger(r.i) || (r.i as number) < 0) throw new Error('Invalid candle field i');
  if (h < Math.max(o, c) || l > Math.min(o, c) || h < l) throw new Error('Invalid candle OHLC range');
  // Quote volume must be explainable by base volume at prices inside [l, h]; this also catches v/V swaps.
  const tolerance = 1e-6 * Math.max(1, V);
  if ((v === 0) !== (V === 0) || V < v * l - tolerance || V > v * h + tolerance) throw new Error('Candle quote volume V is inconsistent with base volume v and the price range');
  const extra: Partial<Record<typeof OPTIONAL_RAW_KEYS[number], number>> = {};
  for (const k of OPTIONAL_RAW_KEYS) if (k in r) extra[k] = finite(r[k], k, 0, true);
  if (extra.O !== undefined && extra.H !== undefined && extra.L !== undefined && extra.C !== undefined &&
      (extra.H < Math.max(extra.O, extra.C) || extra.L > Math.min(extra.O, extra.C) || extra.H < extra.L)) throw new Error('Invalid candle raw OHLC range');
  return { t: r.t as number, o, h, l, c, v, V, i: r.i as number, ...extra };
}

/** Rows strictly inside the page, plus at most one boundary row at exactly endMs. */
export function validatePage(body: string, page: PagePlan): { inPage: CandleRow[]; boundary: CandleRow | null; returned: number } {
  let json: any;
  try { json = JSON.parse(body); } catch { throw new Error('Response is not JSON'); }
  if (!json || typeof json !== 'object' || json.code !== 200 || json.r !== RESOLUTION || !Array.isArray(json.c)) throw new Error('Unexpected response shape: expected code 200, r "5m" and array c');
  if (json.c.length > PAGE_BUCKETS + 1) throw new Error('Response has more rows than the page can contain');
  const inPage: CandleRow[] = [];
  let boundary: CandleRow | null = null;
  for (const raw of json.c) {
    const row = validateRow(raw);
    if (row.t >= page.startMs && row.t < page.endMs) inPage.push(row);
    else if (row.t === page.endMs && !boundary) boundary = row;
    else throw new Error(`Candle at ${iso(row.t)} is outside the requested window`);
  }
  return { inPage, boundary, returned: json.c.length };
}

async function readBounded(response: Response): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) { await reader.cancel(); throw new Error('Response body exceeds 1 MiB'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

export type CollectOptions = { fromMs: number; toMs: number; request: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void> };

/** Sequential bounded collection. Any failure stops further requests and yields an incomplete bundle. */
export async function collectCandles(options: CollectOptions): Promise<CandleBundle> {
  const now = options.now ?? Date.now, sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const plan = planPages(options.fromMs, options.toMs, now());
  const rows = new Map<number, { key: string; row: CandleRow }>(), pages: CandleBundle['pages'] = [], records: PageRecord[] = [], errors: string[] = [];
  let duplicatesIdentical = 0, boundaryChecked = 0, pendingBoundary: CandleRow | null = null;
  const add = (row: CandleRow) => {
    const key = canonicalJson(row), old = rows.get(row.t);
    if (!old) rows.set(row.t, { key, row });
    else if (old.key === key) duplicatesIdentical++;
    else throw new Error(`Conflicting duplicate candle at ${iso(row.t)}`);
  };
  for (const page of plan) {
    if (page.index > 1) await sleep(PACING_MS);
    const record: PageRecord = { ...page, file: `pages/page-${String(page.index).padStart(4, '0')}.json`, httpStatus: null, bytes: 0, sha256: null, rowsReturned: 0, rowsInPage: 0, boundaryRows: 0 };
    records.push(record);
    try {
      const response = await options.request(page.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      record.httpStatus = response.status;
      if (response.redirected || (response.status >= 300 && response.status < 400)) throw new Error('Redirected response refused');
      const body = await readBounded(response);
      record.bytes = body.byteLength; record.sha256 = sha256(body);
      pages.push({ file: record.file, body });
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const result = validatePage(Buffer.from(body).toString('utf8'), page);
      record.rowsReturned = result.returned; record.rowsInPage = result.inPage.length; record.boundaryRows = result.boundary ? 1 : 0;
      // A boundary row from the previous page must agree exactly with this page's row if present.
      if (pendingBoundary) {
        const mine = result.inPage.find(r => r.t === pendingBoundary!.t);
        if (mine && canonicalJson(mine) !== canonicalJson(pendingBoundary)) throw new Error(`Boundary candle at ${iso(mine.t)} conflicts across pages`);
        if (mine) boundaryChecked++;
      }
      for (const row of result.inPage) add(row);
      pendingBoundary = result.boundary && result.boundary.t < options.toMs ? result.boundary : null;
    } catch (error) {
      errors.push(`page ${page.index} (${iso(page.startMs)}..${iso(page.endMs)}): ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      break;
    }
  }
  const complete = errors.length === 0 && records.length === plan.length;
  // Boundary rows never enter the dataset by themselves; a boundary without a matching page row is ignored.
  const sorted = [...rows.values()].map(x => x.row).sort((a, b) => a.t - b.t);
  const expected = (options.toMs - options.fromMs) / BUCKET_MS, present = new Set(sorted.map(r => r.t)), missing: [number, number][] = [];
  if (complete) for (let t = options.fromMs; t < options.toMs; t += BUCKET_MS) {
    if (present.has(t)) continue;
    const last = missing.at(-1);
    if (last && last[1] === t) last[1] = t + BUCKET_MS; else missing.push([t, t + BUCKET_MS]);
  }
  const missingCount = complete ? expected - sorted.length : null;
  const klines: Kline[] | null = complete ? sorted.map(r => ({ openTime: r.t, open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v, closeTime: r.t + BUCKET_MS - 1 })) : null;
  const klinesJson = klines ? JSON.stringify(klines) : null;
  const content: Record<string, unknown> = {
    version: CANDLE_BUNDLE_VERSION,
    status: complete ? 'sealed' : 'incomplete',
    market: BTC, resolution: RESOLUTION,
    range: { fromMs: options.fromMs, toMs: options.toMs, fromUtc: iso(options.fromMs), toUtc: iso(options.toMs), interval: '[from, to)' },
    source: { origin: CANDLE_ORIGIN, path: CANDLE_PATH, fixedQuery: { market_id: BTC.marketId, resolution: RESOLUTION, count_back: 0, set_timestamp_to_end: false, merge_mark_price: false }, authentication: 'none' },
    limits: { pageBuckets: PAGE_BUCKETS, maxRequests: MAX_REQUESTS, maxBodyBytes: MAX_BODY_BYTES, timeoutMs: REQUEST_TIMEOUT_MS, pacingMs: PACING_MS, finalityMarginMs: FINALITY_MARGIN_MS },
    pages: records,
    counts: { pagesPlanned: plan.length, pagesFetched: pages.length, expectedBuckets: expected, returnedUniqueBuckets: sorted.length, duplicatesIdentical, boundaryRowsCrossChecked: boundaryChecked, missingBuckets: missingCount },
    allExpectedPresent: complete ? missingCount === 0 : null,
    missingRanges: complete ? { count: missing.length, truncated: missing.length > MAX_LISTED_RANGES, list: missing.slice(0, MAX_LISTED_RANGES).map(([s, e]) => ({ fromUtc: iso(s), toUtc: iso(e), buckets: (e - s) / BUCKET_MS })) } : null,
    klines: klinesJson ? { file: 'klines.json', format: 'Research Lab Kline[] (openTime, closeTime = bucket end - 1 ms, volume = base volume v)', count: klines!.length, sha256: sha256(klinesJson) } : null,
    errors,
    caveats: [
      'Public venue candles for screening only. Not order-book depth, observed fills, funding or settlement evidence, and not research qualification.',
      'Missing buckets are reported, never filled. A missing bucket may mean no trades or missing data; this bundle cannot tell which.',
      'Bars are venue trade aggregates, not ALGORY quote-derived bars, and are not interchangeable with archive coverage.',
    ],
  };
  const manifest = { ...content, bundleSha256: sha256(canonicalJson(content)), collectedAtUtc: iso(now()), note: 'collectedAtUtc is excluded from bundleSha256' };
  return { manifest, pages, klines };
}

/** Creates a NEW directory under an existing, unlinked parent and writes the bundle once. */
export function writeBundle(out: string, bundle: CandleBundle) {
  const target = resolve(out), parent = dirname(target);
  assertSafePath(target);
  if (existsSync(target)) throw new CandleInputError('Output directory already exists; refusing overwrite');
  if (!existsSync(parent) || !statSync(parent).isDirectory() || lstatSync(parent).isSymbolicLink()) throw new CandleInputError('Output parent directory must exist and not be a link');
  mkdirSync(target);
  mkdirSync(join(target, 'pages'));
  for (const p of bundle.pages) writeFileSync(join(target, ...p.file.split('/')), p.body, { flag: 'wx' });
  if (bundle.klines) writeFileSync(join(target, 'klines.json'), JSON.stringify(bundle.klines), { flag: 'wx' });
  writeFileSync(join(target, 'manifest.json'), canonicalJson(bundle.manifest, 2) + '\n', { flag: 'wx' });
  return target;
}
