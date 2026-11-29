import { test, expect } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXPECTED_CHANNELS, FeedDiagnostic, LIMITS, REFERENCE_GAP_MS, SUBSCRIPTIONS } from '../src/lighter-feed-diagnostic';
import { parseArgs } from '../scripts/diagnose-lighter-feed';

function rig(durationMs = 20_000) {
  const time = { wall: 1_795_000_000_000, mono: 1000 }, sent: any[] = [];
  let closes = 0;
  const socket = { send: (s: string) => sent.push(JSON.parse(s)), close: () => { closes++; } };
  const d = new FeedDiagnostic(() => ({ ...time }), socket, durationMs);
  const advance = (ms: number) => { time.wall += ms; time.mono += ms; };
  let nonce = 100;
  const book = (snapshot = false, over: Record<string, unknown> = {}) => d.message(JSON.stringify({ type: snapshot ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', timestamp: time.wall,
    order_book: { code: 0, nonce: snapshot ? nonce : ++nonce, begin_nonce: snapshot ? undefined : nonce - 1, bids: [{ price: '100.00', size: '1' }], asks: [{ price: '101.00', size: '1' }] }, ...over }));
  const stats = (channel = 'market_stats:1', timestamp = time.wall, mark = '100.50') => d.message(JSON.stringify({ type: 'update/market_stats', channel, timestamp,
    market_stats: { market_id: 1, symbol: 'BTC', mark_price: mark, index_price: '100.40' } }));
  /** Selected-market reply: bare channel, market_stats keyed by market ID. */
  const selected = (entry: Record<string, unknown> = { market_id: 1, symbol: 'BTC', mark_price: '100.50', index_price: '100.40' }) => d.message(JSON.stringify({ type: 'update/market_stats', channel: 'market_stats', timestamp: time.wall,
    market_stats: { '1': entry } }));
  return { d, time, sent, advance, book, stats, selected, closes: () => closes };
}

test('one connection sends exactly the three fixed subscriptions, answers pings and stops at the planned duration', () => {
  const r = rig(60_000);
  r.d.open();
  expect(r.sent).toEqual([...SUBSCRIPTIONS]);
  expect(SUBSCRIPTIONS).toEqual([{ type: 'subscribe', channel: 'order_book/1' }, { type: 'subscribe', channel: 'market_stats/1' }, { type: 'subscribe', channel: 'market_stats', market_ids: [1] }]);
  expect(EXPECTED_CHANNELS).toEqual(['market_stats', 'market_stats:1', 'order_book:1']);
  r.d.message(JSON.stringify({ type: 'ping' }));
  expect(r.sent.at(-1)).toEqual({ type: 'pong' });
  r.advance(LIMITS.pingEveryMs); r.d.tick();
  expect(r.sent.at(-1)).toEqual({ type: 'ping' });
  expect(() => new FeedDiagnostic(() => r.time, { send() {}, close() {} }, 5000)).toThrow('10..900');
  const long = rig(20_000); long.d.open(); long.advance(20_000); long.d.tick();
  expect(long.d.done).toBe(true); expect(long.closes()).toBe(1);
  // Duration alone is not a complete observation: no expected channel delivered frames.
  expect(long.d.report()).toMatchObject({ stopReason: 'planned duration completed', completedPlannedDuration: true, observationComplete: false,
    missingChannels: ['market_stats', 'market_stats:1', 'order_book:1'], counters: { pingsSent: 0 } });
});

test('reproduces delayed stats with an uninterrupted book: gaps are reported per channel, not repaired', () => {
  const r = rig(30_000);
  r.d.open(); r.book(true); r.stats();
  for (let t = 250; t <= 20_000; t += 250) {
    r.advance(250); r.book();
    // Stats every second, except an 8-second hole between t=6s and t=14s.
    if (t % 1000 === 0 && (t <= 6000 || t >= 14_000)) r.stats();
  }
  const c = r.d.report().channels as any;
  expect(c['order_book:1']).toMatchObject({ arrival: { maxGapMs: 250, gapsOverReference: 0 }, bookSequenceBreaks: 0, publication: { maxGapMs: 250, maxAgeMs: 0 } });
  expect(c['market_stats:1']).toMatchObject({ arrival: { maxGapMs: 8000, gapsOverReference: 1 }, publication: { maxGapMs: 8000, gapsOverReference: 1, regressions: 0 } });
  expect(REFERENCE_GAP_MS).toBe(5000);
});

test('duplicates, unchanged content under a newer timestamp, regressions, age and book sequence breaks are counted', () => {
  const r = rig();
  r.d.open(); r.book(true);
  const stamp = r.time.wall;
  r.stats('market_stats:1', stamp); r.stats('market_stats:1', stamp);           // exact duplicate
  r.advance(1600); r.stats('market_stats:1', r.time.wall);                       // same mark/index, newer timestamp
  r.advance(1000); r.stats('market_stats:1', r.time.wall - 3000, '100.60');      // regressing publication, older than receipt
  r.advance(100); r.book(false, { order_book: { code: 0, nonce: 500, begin_nonce: 400, bids: [], asks: [] } });
  const c = r.d.report().channels as any;
  expect(c['market_stats:1']).toMatchObject({ frames: 4, duplicatesExact: 1, sameContentNewerTimestamp: 1, publication: { regressions: 1, repeats: 1, maxAgeMs: 3000 } });
  expect(c['order_book:1'].bookSequenceBreaks).toBe(1);
  // The selected-market reply is reported under its own bare channel; other channel strings are unknown.
  r.selected(); r.stats('market_stats:all');
  expect(Object.keys(r.d.report().channels)).toEqual(['market_stats', 'market_stats:1', 'order_book:1']);
  expect((r.d.report() as any).counters.unknownFrames).toBe(1);
});

test('an observation is complete only when all three expected channels deliver BTC frames for the planned duration', () => {
  const run = (emit: (r: ReturnType<typeof rig>) => void) => { const r = rig(10_000); r.d.open(); r.book(true); for (let t = 0; t < 10; t++) { r.advance(1000); emit(r); } r.d.tick(); return r.d.report() as any; };
  const full = run(r => { r.book(); r.stats(); r.selected(); });
  expect(full).toMatchObject({ completedPlannedDuration: true, observationComplete: true, missingChannels: [], identityMismatches: 0 });
  expect(full.channels['market_stats'].frames).toBe(10);
  expect(full.channels['market_stats:1'].frames).toBe(10);
  const noSelected = run(r => { r.book(); r.stats(); });
  expect(noSelected).toMatchObject({ completedPlannedDuration: true, observationComplete: false, missingChannels: ['market_stats'] });
  const wrongSelected = run(r => { r.book(); r.stats(); r.selected({ market_id: 1, symbol: 'ETH' }); });
  expect(wrongSelected).toMatchObject({ observationComplete: false, missingChannels: [], identityMismatches: 10 });
  expect(wrongSelected.channels['market_stats'].identityMismatches).toBe(10);
  const missingKey = run(r => { r.book(); r.stats(); r.d.message(JSON.stringify({ type: 'update/market_stats', channel: 'market_stats', timestamp: 1, market_stats: { '2': { market_id: 2, symbol: 'SOL' } } })); });
  expect(missingKey.channels['market_stats'].identityMismatches).toBe(10);
  const wrongSingle = run(r => { r.book(); r.stats(); r.selected(); r.d.message(JSON.stringify({ type: 'update/market_stats', channel: 'market_stats:1', timestamp: r.time.wall, market_stats: { market_id: 1, symbol: 'ETH' } })); });
  expect(wrongSingle).toMatchObject({ observationComplete: false, identityMismatches: 10 });
  const early = rig(10_000); early.d.open(); early.book(true); early.stats(); early.selected(); early.d.closed();
  expect(early.d.report()).toMatchObject({ completedPlannedDuration: false, observationComplete: false, missingChannels: [] });
});

test('early close, connect timeout and malformed or foreign frames stop or count without retrying', () => {
  const r = rig();
  r.d.open(); r.book(true);
  r.d.message('x'.repeat(LIMITS.maxFrameChars + 1)); r.d.message('{oops'); r.d.message(JSON.stringify({ type: 'update/trade', channel: 'trade:1' }));
  r.d.message(JSON.stringify({ type: 'error', error: { message: 'bad subscription' } }));
  r.d.closed();
  r.advance(1000); r.book();
  const report = r.d.report() as any;
  expect(report.counters).toMatchObject({ oversizeFrames: 1, parseErrors: 1, unknownFrames: 1, errorFrames: 1 });
  expect(report.errors).toContain('venue: bad subscription');
  expect(report.stopReason).toContain('before the planned duration (no retry)');
  expect(report.completedPlannedDuration).toBe(false);
  expect(report.channels['order_book:1'].frames).toBe(1);
  const silent = rig(); silent.advance(LIMITS.connectTimeoutMs + 1); silent.d.tick();
  expect(silent.d.report().stopReason).toBe('connect timeout (no retry)');
  expect(silent.sent).toEqual([]);
});

test('connect time is excluded and foreign markets cannot create unbounded channels', () => {
  const r = rig(10_000);
  r.advance(6000); r.d.open(); r.book(true); r.stats(); r.selected();
  for (let market = 2; market <= 100; market++) r.stats(`market_stats:${market}`);
  r.advance(4000); r.d.tick();
  expect(r.d.done).toBe(false);
  r.advance(6000); r.d.tick();
  const report = r.d.report();
  expect(Object.keys(report.channels)).toEqual([...EXPECTED_CHANNELS]);
  expect(report).toMatchObject({ observedMs: 10_000, connectElapsedMs: 6000,
    completedPlannedDuration: true, observationComplete: false, identityMismatches: 99,
    counters: { foreignMarketFrames: 99 } });
});

test('a failed socket send closes once and produces an incomplete observation', () => {
  let closes = 0;
  const d = new FeedDiagnostic(() => ({ wall: 1000, mono: 50 }), {
    send() { throw new Error('closed transport'); }, close() { closes++; },
  }, 10_000);
  d.open(); d.closed();
  expect(closes).toBe(1);
  expect(d.report()).toMatchObject({ observationComplete: false, stopReason: 'socket send failed (no retry)' });
});

test('report carries no acceptance, health or trading flags; sources stay isolated', () => {
  const r = rig(); r.d.open(); r.book(true); r.stats();
  const keys: string[] = [];
  const walk = (v: any) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } };
  walk(r.d.report());
  expect(keys.filter(k => /accept|healthy|pass|authori|order(?!_book)|pnl|execution/i.test(k))).toEqual([]);
  for (const file of ['src/lighter-feed-diagnostic.ts', 'scripts/diagnose-lighter-feed.ts']) {
    const text = readFileSync(resolve(import.meta.dir, '..', file), 'utf8');
    for (const banned of ['Store', 'sqlite', 'fetch(', 'lighter-acceptance', 'LighterStream', 'reconnect(', 'apiKey']) expect(text).not.toContain(banned);
  }
});

test('the evidence destination must be a new file under an existing directory', () => {
  const dir = join(realpathSync.native(tmpdir()), `abad-diag-${crypto.randomUUID()}`);
  mkdirSync(dir);
  try {
    writeFileSync(join(dir, 'taken.json'), '{}');
    expect(parseArgs(['--out', join(dir, 'taken.json')])).toContain('already exists');
    expect(parseArgs(['--out', join(dir, 'missing', 'r.json')])).toContain('does not exist');
    expect(parseArgs(['--seconds', '5'])).toContain('Usage');
    expect(parseArgs(['--bogus', '1'])).toContain('Usage');
    expect(parseArgs(['--seconds', '65', '--out', join(dir, 'new.json')])).toEqual({ seconds: 65, out: join(dir, 'new.json') });
    expect(parseArgs([])).toEqual({ seconds: 65, out: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
