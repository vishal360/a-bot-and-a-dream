import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '../src/paper-release-manifest';
import { replayTardisBtcIoc } from '../src/tardis-btc-ioc-pilot';
import { collectTardisPublicSamples } from '../src/tardis-public-datasets';

const from = Date.UTC(2026, 4, 1), candleMs = 300_000;
function fixture(duration = 60_000) {
  const times = [100, ...Array.from({ length: duration / 1000 - 1 }, (_, i) => (i + 1) * 1000), 15300, 15350].sort((a, b) => a - b);
  const rows = times.map((time, i) => {
    const publication = time === 15300 ? 15000 : time - 20;
    const received = new Date(from + time).toISOString().replace('Z', '1234Z');
    const book = { code: 0, nonce: i + 1, begin_nonce: i, bids: [{ price: '99.0', size: '0.05000' }],
      asks: [{ price: '101.0', size: '0.05000' }] };
    return `${received} ${JSON.stringify({ type: i ? 'update/order_book' : 'subscribed/order_book', channel: 'order_book:1',
      timestamp: from + publication, order_book: book })}`;
  });
  const candles = [{ openTime: from, closeTime: from + candleMs - 1, open: 100 },
    { openTime: from + candleMs, closeTime: from + 2 * candleMs - 1, open: 100.5 }];
  return { rows, candles, duration };
}
function replay(data = fixture()) {
  const bookBytes = Buffer.from(`${data.rows.join('\n')}\n`), candleBytes = Buffer.from(JSON.stringify(data.candles));
  return replayTardisBtcIoc({ from, to: from + data.duration, bookBytes, bookSha256: sha256Hex(bookBytes),
    candleBytes, candleSha256: sha256Hex(candleBytes) });
}

test('IOC probes use a causal pre-decision mid and skip a quote published at the decision boundary', () => {
  const result = replay();
  expect(result.scope).toMatchObject({ developmentOnly: true, isolatedHypotheticalIocs: true, actualFillsObserved: false, executionCoverageQualified: false });
  const decision = result.decisions[0];
  expect(decision.reference?.receivedAt).toBe('2026-05-01T00:00:14.0001234Z');
  expect(decision.scenarios[0].source?.receivedAt).toBe('2026-05-01T00:00:15.3501234Z');
  const full = decision.scenarios[0].fills.find(row => row.side === 'buy' && row.requested === '0.005');
  expect(full).toMatchObject({ status: 'filled', filledAtoms: '500', quoteMicros: '505000', feeMicros: '0', costVsMidMilliBps: 100000 });
  const partial = decision.scenarios[0].fills.find(row => row.side === 'sell' && row.requested === '0.100');
  expect(partial).toMatchObject({ status: 'partial', filledAtoms: '5000', quoteMicros: '4950000', costVsMidMilliBps: 100000 });
  expect(replay().reportSha256).toBe(result.reportSha256);
});

test('five-minute candle pairing uses a pinned completed candle open at the exact decision boundary', () => {
  const data = fixture(600_000), result = replay(data);
  const decision = result.decisions.find(item => item.timeMs === from + candleMs)!;
  expect(decision.candleOpen).toBe(100.5);
  expect(decision.scenarios[0].fills[0].costVsCandleMilliBps).toBe(49751);
  expect(() => replay({ ...data, candles: data.candles.slice(0, 1) })).toThrow('Missing or invalid pinned Lighter candle open');
});

test('Tardis custody rejects swapped bytes, disconnects, nonce gaps and an unobserved tail', () => {
  const data = fixture();
  const { rows } = data, corrupt = rows.map((row, index) => index === 3 ? row.replace('"begin_nonce":3', '"begin_nonce":1') : row);
  expect(() => replay({ ...data, rows: corrupt })).toThrow('Sequence gap');
  expect(() => replay({ ...data, rows: [rows[0], '', ...rows.slice(1)] })).toThrow('disconnect marker');
  expect(() => replay({ ...data, rows: rows.slice(0, -6) })).toThrow('unobserved closing interval');
  const bytes = Buffer.from('arbitrary');
  expect(() => replayTardisBtcIoc({ from, to: from + 60_000, bookBytes: bytes, bookSha256: '0'.repeat(64),
    candleBytes: bytes, candleSha256: sha256Hex(bytes) })).toThrow('independent pins');
});

test('Tardis ticker CLI confines downloads to distinct first-of-month dates', () => {
  const script = fileURLToPath(new URL('../scripts/fetch-tardis-btc-tickers.ts', import.meta.url));
  expect(Bun.spawnSync([process.execPath, script, '--help']).stdout.toString()).toContain('YYYY-MM-01');
  for (const dates of [['2026-06-01', '2026-06-01', '2026-07-01'], ['2026-06-02', '2026-07-01', '2026-08-01']]) {
    const rejected = Bun.spawnSync([process.execPath, script, 'unused-directory', ...dates]);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr.toString()).toContain('Usage:');
  }
});

test('public depth collector keeps exact gzip bytes and refuses an untrusted redirect', async () => {
  const base = mkdtempSync(join(tmpdir(), 'algory-tardis-depth-'));
  const dates = ['2026-07-01', '2026-06-01', '2026-08-01'];
  const body = new Uint8Array([0x1f, 0x8b, 1, 2]);
  const redirect = (input: URL | string | Request, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'datasets.tardis.dev') return Promise.resolve(new Response(null, { status: 302,
      headers: { location: `https://s3.us-east-1.wasabisys.com/datasets.tardis.dev${url.pathname}` } }));
    return Promise.resolve(new Response(body));
  };
  const result = await collectTardisPublicSamples(join(base, 'valid'), dates, 'book_snapshot_5', redirect);
  const bytes = readFileSync(join(result.directory, 'sources.json'));
  expect(JSON.parse(bytes.toString())).toMatchObject({ schema: 'algory-lighter-btc-public-depth-snapshots-v1',
    receipts: [{ file: '2026-06-01.csv.gz', sha256: sha256Hex(body) }, { file: '2026-07-01.csv.gz' }, { file: '2026-08-01.csv.gz' }] });
  expect(result.manifestSha256).toBe(sha256Hex(bytes));
  const unsafe = () => Promise.resolve(new Response(null, { status: 302,
    headers: { location: 'https://example.invalid/redirect' } }));
  const refused = join(base, 'refused');
  await expect(collectTardisPublicSamples(refused, dates, 'book_snapshot_5', unsafe)).rejects.toThrow('Unexpected Tardis sample storage');
  expect(existsSync(join(refused, 'sources.json'))).toBe(false);
});

test('public trade collector accepts its exact alternate route without widening other datasets', async () => {
  const base = mkdtempSync(join(tmpdir(), 'algory-tardis-trades-'));
  const body = new Uint8Array([0x1f, 0x8b, 1, 2]);
  const storage = 'https://54db3e90f10150f96fcede7495185ab9.r2.cloudflarestorage.com';
  const requested: string[] = [];
  const follow = (suffix = '') => async (url: URL) => {
    requested.push(url.origin + url.pathname);
    return url.origin === storage ? new Response(body) : new Response(null, { status: 302,
      headers: { location: `${storage}/datasets${url.pathname}${suffix}?test-signature=temporary` } });
  };
  try {
    const dates = ['2026-11-01'];
    const exact = await collectTardisPublicSamples(join(base, 'trades'), dates, 'trades', follow());
    expect(requested).toEqual([
      'https://datasets.tardis.dev/v1/lighter/trades/2026/11/01/1.csv.gz', `${storage}/datasets/v1/lighter/trades/2026/11/01/1.csv.gz`,
    ]);
    const manifest = readFileSync(join(exact.directory, 'sources.json'), 'utf8');
    expect(JSON.parse(manifest)).toMatchObject({ schema: 'algory-lighter-btc-public-trade-sample-v1', receipts: [{ sha256: sha256Hex(body) }] });
    expect(manifest).not.toContain('test-signature');
    await expect(collectTardisPublicSamples(join(base, 'wrong-file'), dates, 'trades', follow('.other'))).rejects.toThrow('Unexpected Tardis sample storage');
    await expect(collectTardisPublicSamples(join(base, 'depth'), ['2026-09-01', '2026-10-01', ...dates], 'book_snapshot_5', follow()))
      .rejects.toThrow('Unexpected Tardis sample storage');
    await expect(collectTardisPublicSamples(join(base, 'wrong-date'), ['2026-11-02'], 'trades', follow())).rejects.toThrow('completed YYYY-MM-01');
  } finally { rmSync(base, { recursive: true, force: true }); }
});
