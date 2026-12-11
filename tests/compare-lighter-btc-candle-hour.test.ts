import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUCKET_MS, collectCandles, FINALITY_MARGIN_MS, writeBundle, type CandleRow } from '../src/lighter-candles';
import { sha256Hex } from '../src/paper-release-manifest';

const start = Date.UTC(2025, 0, 1), end = start + 12 * BUCKET_MS;
const row = (t: number): CandleRow => ({ t, o: 100, l: 99, h: 101, c: 100, v: 1, V: 100, i: (t - start) / BUCKET_MS + 1000 });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function fixture(options: { shorterRest?: boolean; mismatch?: boolean; omitClose?: boolean; noFooter?: boolean } = {}) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'btc-hour-crosscheck-'));
  dirs.push(dir);
  const capturePath = join(dir, 'capture.ndjson'), bundlePath = join(dir, 'rest');
  const frames: unknown[] = [{ receivedMs: start - 100, frame: { type: 'connected' } }];
  for (const [channel, span] of [['candle:1:5m', BUCKET_MS], ['candle:1:1h', end - start]] as const) {
    frames.push({ receivedMs: start - 10, frame: { type: 'subscribed/candle', channel, timestamp: start - 20, candles: [row(start - span)] } });
  }
  for (let t = start; t < end; t += BUCKET_MS) {
    if (options.omitClose && t === start) continue;
    const close = t + BUCKET_MS;
    frames.push({ receivedMs: close + (t === start + BUCKET_MS ? 900 : 100),
      frame: { type: 'update/candle', channel: 'candle:1:5m', timestamp: close + 50, candles: [row(t), row(close)] } });
  }
  const hourly = { ...row(start), i: row(end - BUCKET_MS).i, v: 12, V: 1200, c: options.mismatch ? 99 : 100 };
  frames.push({ receivedMs: end + 200, frame: { type: 'update/candle', channel: 'candle:1:1h', timestamp: end + 80, candles: [hourly, row(end)] } });
  const lines = [{ type: 'scheduled', startMs: start, endMs: end }, ...frames];
  if (!options.noFooter) lines.push({ status: 'target-reached', count: frames.length, closedMs: end + 300 });
  const bytes = Buffer.from(lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  writeFileSync(capturePath, bytes);

  const toMs = options.shorterRest ? end - BUCKET_MS : end;
  // Include an end-boundary row: it cannot supply a missing bucket in a short REST bundle.
  const rows = Array.from({ length: (toMs - start) / BUCKET_MS + 1 }, (_, index) => row(start + index * BUCKET_MS));
  if (options.mismatch) { rows[1].V += 0.01; rows[2].i++; }
  const request = Object.assign(async () => Response.json({ code: 200, r: '5m', c: rows.reverse() }), { preconnect() {} });
  const bundle = await collectCandles({ fromMs: start, toMs, now: () => end + FINALITY_MARGIN_MS, request });
  writeBundle(bundlePath, bundle);
  const manifestPin = sha256Hex(readFileSync(join(bundlePath, 'manifest.json')));
  const cli = (nativePin = sha256Hex(bytes), restPin = manifestPin) =>
    Bun.spawnSync([process.execPath, 'scripts/compare-lighter-btc-candle-hour.ts', capturePath, nativePin, bundlePath, restPin]);
  return { cli, bundlePath, manifestPin, capturePin: sha256Hex(bytes) };
}

test('verified finalized rows match by open time; wall-clock tail is retained separately from the hourly receipt', async () => {
  const f = await fixture();
  const result = f.cli();
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: 'hour-match', comparedFiveMinuteRows: 12, discrepancies: [],
    native: { status: 'hourly-match', sourceSha256: f.capturePin }, rest: { manifestSha256: f.manifestPin, candlesObservedAtMs: end + FINALITY_MARGIN_MS },
    fiveMinuteArrivalAfterClose: { count: 12, minMs: 100, p50Ms: 100, p95Ms: 900, maxMs: 900,
      lateOutliers: [{ closeMs: start + 2 * BUCKET_MS, arrivalAfterCloseMs: 900 }] }, nativeHourlyArrivalAfterCloseMs: 200,
    scope: { startMs: start, endMs: end, clock: 'local-wall-diagnostic', forwardParityProven: false, qualifiedForScoring: false, orderAuthority: false } });
});

test('retains both native hourly disagreement and exact REST discrepancies omitted by normalized klines', async () => {
  const { cli } = await fixture({ mismatch: true });
  const result = cli();
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: 'hour-mismatch', native: { differences: ['c'] },
    discrepancies: [{ closeMs: start + 2 * BUCKET_MS, field: 'V', native: 100, rest: 100.01 },
      { closeMs: start + 3 * BUCKET_MS, field: 'i', native: 1002, rest: 1003 }] });
});

test('reports unmatched coverage, preserving available comparisons and a missing-footer outcome', async () => {
  const f = await fixture({ shorterRest: true, omitClose: true, mismatch: true });
  const partial = f.cli();
  expect(partial.exitCode).toBe(1);
  expect(JSON.parse(partial.stdout.toString())).toMatchObject({ status: 'comparison-incomplete', comparedFiveMinuteRows: 10,
    missingRestOpenTimesMs: [end - BUCKET_MS], native: { status: 'coverage-incomplete', missingFiveMinuteClosesMs: [start + BUCKET_MS] } });
  expect(JSON.parse(partial.stdout.toString()).discrepancies).toHaveLength(2);

  const interrupted = (await fixture({ noFooter: true })).cli();
  expect(interrupted.exitCode).toBe(1);
  expect(JSON.parse(interrupted.stdout.toString())).toMatchObject({ status: 'comparison-incomplete', native: { status: 'capture-incomplete' },
    comparedFiveMinuteRows: 0, fiveMinuteArrivalAfterClose: null });
});

test('rejects either incorrect pin and a changed retained page even when klines are untouched', async () => {
  const f = await fixture();
  expect(f.cli('0'.repeat(64)).exitCode).toBe(2);
  expect(f.cli(f.capturePin, '0'.repeat(64)).exitCode).toBe(2);
  const page = join(f.bundlePath, 'pages', 'page-0001.json');
  writeFileSync(page, Buffer.concat([readFileSync(page), Buffer.from('\n')]));
  const changed = f.cli();
  expect(changed.exitCode).toBe(2);
  expect(changed.stderr.toString()).toContain('do not reproduce');
  expect(changed.stdout.toString()).toBe('');
});
