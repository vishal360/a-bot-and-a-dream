import { expect, test } from 'bun:test';
import { withMinuteHeartbeats } from './fixtures/candle-hour-heartbeats';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '../src/paper-release-manifest';
import { evaluatorDigest } from '../src/btc-execution-evaluator';

const start = Date.UTC(2026, 11, 6, 12), hour = 3_600_000, end = start + hour, bucket = hour / 12;
const row = (t: number, i: number, v = 1) => ({ t, o: 100, h: 102, l: 99, c: 101, v, V: 100 * v, i });
function candle(resolution: '5m' | '1h', close: number, id: number, receipt: number, snapshot = false) {
  const span = resolution === '5m' ? bucket : hour;
  return { receivedMs: receipt, frame: { type: snapshot ? 'subscribed/candle' : 'update/candle',
    channel: 'candle:1:' + resolution, timestamp: snapshot ? receipt : close,
    candles: snapshot ? [row(close - span, id)] : [row(close - span, id, span / bucket), row(close, id + 1)] } };
}
function frames() {
  return [
    ...['5m', '1h'].map(r => candle(r as '5m' | '1h', start, 1, start - 500, true)),
    ...Array.from({ length: 12 }, (_, i) => candle('5m', start + (i + 1) * bucket, (i + 1) * 4, start + (i + 1) * bucket + 200)),
    candle('1h', end, 48, end + 400),
  ];
}
function observations(records = frames()) {
  return withMinuteHeartbeats([{ receivedMs: start - 1000, frame: { type: 'connected' } }, ...records], start);
}
type Options = { frames?: ReturnType<typeof frames>; legacy?: boolean; partial?: boolean;
  checks?: { atMs: number; observationsSeen: number }[]; capturePin?: string; planPin?: string; planSource?: string };
function cli(after: number, options: Options = {}) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-native-receipt-'));
  try {
    const startedMs = start - 1000;
    const header = { type: 'scheduled', startMs: start, endMs: end,
      ...(!options.legacy && { runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', pid: 9, startedMs, startedMonoMs: 0 }) };
    const receipts = observations(options.frames)
      .map(record => options.legacy ? record : { ...record, receivedMonoMs: record.receivedMs - startedMs });
    const footer = { status: 'target-reached', count: receipts.length, closedMs: end + 900 };
    const bytes = Buffer.from([header, ...receipts, ...(options.partial ? [] : [footer])].map(r => JSON.stringify(r)).join('\n') + '\n');
    const captureSha256 = sha256Hex(bytes);
    const plan = Buffer.from(JSON.stringify({ schema: 'btc-native-receipt-replay/v1', captureSha256: options.planSource ?? captureSha256,
      nominalCloseMs: end, windowEndMs: end + hour, maxDecisionAgeMs: 2000, latencyMs: 300, attemptWindowMs: 5000,
      decisionChecks: options.checks ?? [] }));
    const capture = join(dir, 'capture.ndjson'), log = join(dir, 'plan.json'), planSha256 = sha256Hex(plan);
    writeFileSync(capture, bytes);
    writeFileSync(log, plan);
    const run = Bun.spawnSync([process.execPath, 'scripts/btc-native-receipt-policy.ts', capture, options.capturePin ?? captureSha256,
      log, options.planPin ?? planSha256, String(end + after)]);
    return { code: run.exitCode, error: run.stderr.toString(), report: run.stdout.length ? JSON.parse(run.stdout.toString()) : null,
      captureSha256, planSha256 };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('CLI exposes the first jointly confirmed receipt as of delivery and only decides on a recorded check', () => {
  const records = frames();
  const last = records.at(-1)!;
  records.push({ ...last, receivedMs: end + 550 });
  const deliveries = observations(records);
  const beforeNative = deliveries.findIndex(entry => entry === last);
  const checks = [{ atMs: end + 400, observationsSeen: beforeNative }, { atMs: end + 650, observationsSeen: deliveries.length }];
  const run = (ms: number) => cli(ms, { frames: records, checks });
  expect(run(399).report.clock).toMatchObject({ status: 'awaiting-receipt', receipt: null, decision: null });
  expect(run(400).report.clock).toMatchObject({ status: 'awaiting-decision', decision: null });
  const result = run(650);
  expect(result.code).toBe(0);
  expect(result.report).toMatchObject({ captureSha256: result.captureSha256, planSha256: result.planSha256,
    clock: { status: 'decided', decision: { receivedMs: end + 400, decisionMs: end + 650,
      candleSha256: evaluatorDigest(last.frame.candles[0]) } } });
  expect(cli(900).report.clock.decision).toBeNull();
  expect(cli(400, { checks: [{ atMs: end + 400, observationsSeen: beforeNative + 1 }] }).report.clock.status).toBe('decided');
});

test('an early native hourly close waits for the last explicit five-minute close', () => {
  const records = frames();
  records.at(-1)!.receivedMs = end + 110;
  records.reverse().sort((a, b) => a.receivedMs - b.receivedMs);
  expect(cli(199, { frames: records }).report.clock.receipt).toBeNull();
  expect(cli(200, { frames: records }).report.clock.receipt.receivedMs).toBe(end + 200);
});

test('missing, mismatching, partial and wall-only hours yield no qualifying replay', () => {
  const missing = frames(), mismatch = frames();
  missing.splice(4, 1);
  mismatch.at(-1)!.frame.candles[0].V++;
  for (const options of [{ frames: missing }, { frames: mismatch }, { partial: true }, { legacy: true }]) {
    const result = cli(900, options);
    expect(result.code).toBe(1);
    expect(result.report).toMatchObject({ status: 'non-qualifying', clock: null });
  }
});

test('rejects revised bytes and closes, substituted replay plans and impossible check order', () => {
  const revision = frames(), changed = structuredClone(revision.at(-1)!);
  changed.frame.candles[0].V++;
  revision.push(changed);
  expect(cli(399, { frames: revision }).error).toContain('was revised');
  const bad = '0'.repeat(64);
  for (const options of [{ planPin: bad }, { planSource: bad }, { capturePin: bad, planSource: bad },
    { checks: [{ atMs: end + 300, observationsSeen: observations().length }] }]) {
    const result = cli(900, options);
    expect(result.code).toBe(2);
    expect(result.report).toBeNull();
  }
});
