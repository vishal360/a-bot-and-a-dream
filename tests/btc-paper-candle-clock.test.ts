import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { btcRestCandleTiming, inspectBtcPaperCandleSchedule, type BtcPaperCandleSchedule } from '../src/btc-paper-candle-clock';
import { BUCKET_MS, collectCandles, FINALITY_MARGIN_MS, writeBundle } from '../src/lighter-candles';

const hour = 3_600_000, start = Date.UTC(2026, 4, 1);
const boundary = (n: number) => start + hour * n;
const encode = (data: unknown) => Buffer.from(JSON.stringify(data));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function receipt(close: number, closePrice: number, delay = FINALITY_MARGIN_MS) {
  const toMs = boundary(close), fromMs = toMs - hour;
  const c = Array.from({ length: 12 }, (_, index) => ({
    t: fromMs + index * BUCKET_MS, o: 100, h: Math.max(101, closePrice), l: Math.min(99, closePrice),
    c: index === 11 ? closePrice : 100, v: 1, V: 100, i: close * 12 + index,
  }));
  const request = Object.assign(async () => new Response(encode({ code: 200, r: '5m', c })), { preconnect: () => {} });
  const bundle = await collectCandles({ fromMs, toMs, now: () => toMs + delay, request });
  const manifestBytes = encode(bundle.manifest);
  return { bundle, manifestBytes, expectedManifestSha256: sha(manifestBytes), candleBytes: encode(bundle.klines), pages: bundle.pages.map(page => page.body) };
}

async function schedule(hourCount = 28, have = hourCount) {
  const receipts = await Promise.all(Array.from({ length: have }, (_, index) => receipt(index + 1, index === 24 ? 103 : 100)));
  const plan: BtcPaperCandleSchedule = { window: { fromMs: start, toMs: boundary(hourCount) }, checkedAtMs: boundary(hourCount) + FINALITY_MARGIN_MS,
    latencyMs: 300, attemptWindowMs: 5000,
    receipts: receipts.map((row, index) => ({ closeMs: boundary(index + 1), manifestSha256: row.expectedManifestSha256 })) };
  const load = (closeMs: number) => receipts[(closeMs - start) / hour - 1];
  return { receipts, plan, load };
}

test('same completed candles reproduce the breakout, with observed availability and no retroactive fill eligibility', async () => {
  const { plan, load } = await schedule();
  const report = await inspectBtcPaperCandleSchedule(plan, load);
  expect(report.timing).toEqual(btcRestCandleTiming(300, 5000));
  expect(report.timing).toMatchObject({ canFitExclusiveDeadline: false, earliestReceiptAfterLatencyMs: 60_300 });
  expect(report.rows).toHaveLength(28);
  expect(report.rows.slice(0, 24).every(row => row.status === 'warmup')).toBe(true);
  expect(report.rows[24]).toMatchObject({ status: 'missed-execution-deadline', closeMs: boundary(25), deadlineMs: boundary(25) + 5000,
    signal: { action: 'signal-long', target: 'long', entryLevel: 101 }, evidence: { observedAtMs: boundary(25) + FINALITY_MARGIN_MS,
      earliestSettlementMs: boundary(25) + 60_300, canFitDeadline: false } });
  expect(report.rows[27]).toMatchObject({ status: 'window-ended', deadlineMs: boundary(28) });
  expect(report.scope).toEqual({ orderAuthority: false, scoringAuthorized: false, forwardParityProven: false });
  expect(await inspectBtcPaperCandleSchedule(plan, load)).toEqual(report);
});

test('deadline is exclusive and a receipt learned a whole hour late cannot repair state before a later close', async () => {
  const { receipts, plan, load } = await schedule();
  const late = await receipt(26, 103, hour);
  receipts[25] = late;
  plan.receipts[25].manifestSha256 = late.expectedManifestSha256;
  const atDeadline = await inspectBtcPaperCandleSchedule({ ...plan, attemptWindowMs: 60_300 }, load);
  expect(atDeadline.rows[24].status).toBe('missed-execution-deadline');
  expect(atDeadline.timing.canFitExclusiveDeadline).toBe(false);
  const beforeDeadline = await inspectBtcPaperCandleSchedule({ ...plan, attemptWindowMs: 60_301 }, load);
  expect(beforeDeadline.timing.matchesHistoricalDecisionClock).toBe(false);
  expect(beforeDeadline.rows[24].status).toBe('available-before-deadline');
  expect(beforeDeadline.rows[25]).toMatchObject({ status: 'missed-hour', signal: null });
  expect(beforeDeadline.rows[26]).toMatchObject({ signal: { action: 'signal-flat', target: 'flat', contiguousRunBars: 1 } });
});

test('it refuses duplicate closes, future receipts, changed raw pages and receipts for another hour', async () => {
  const { receipts, plan, load } = await schedule(26, 25);
  await expect(inspectBtcPaperCandleSchedule({ ...plan, receipts: [plan.receipts[0], plan.receipts[0]] }, load)).rejects.toThrow('unique');
  await expect(inspectBtcPaperCandleSchedule({ ...plan, checkedAtMs: boundary(25) }, load)).rejects.toThrow('collection time');
  const changed = { ...receipts[0], pages: [encode({ code: 200, r: '5m', c: [] })] };
  await expect(inspectBtcPaperCandleSchedule(plan, time => time === boundary(1) ? changed : load(time))).rejects.toThrow('do not reproduce');
  const mismatched = { closeMs: boundary(1), manifestSha256: plan.receipts[1].manifestSha256 };
  await expect(inspectBtcPaperCandleSchedule({ ...plan, receipts: [mismatched] }, () => receipts[1])).rejects.toThrow('exactly the scheduled hour');
  const awaiting = await inspectBtcPaperCandleSchedule({ ...plan, checkedAtMs: boundary(25) + 1000, receipts: plan.receipts.slice(0, 24) }, load);
  expect(awaiting.rows.at(-1)).toMatchObject({ status: 'awaiting-candles', signal: null });
  const missed = await inspectBtcPaperCandleSchedule({ ...plan, checkedAtMs: boundary(25) + 5000, receipts: plan.receipts.slice(0, 24) }, load);
  expect(missed.rows.at(-1)).toMatchObject({ status: 'missing-at-deadline', signal: null });
});

test('operator CLI verifies the pinned schedule and original on-disk bundle without rewriting either', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-candle-clock-'));
  try {
    const one = await receipt(1, 100);
    const target = writeBundle(join(dir, String(boundary(1))), one.bundle);
    const manifestSha256 = sha(await Bun.file(join(target, 'manifest.json')).bytes());
    const plan = { window: { fromMs: start, toMs: boundary(26) }, checkedAtMs: boundary(1) + FINALITY_MARGIN_MS,
      latencyMs: 300, attemptWindowMs: 5000, receipts: [{ closeMs: boundary(1), manifestSha256 }] };
    const file = join(dir, 'schedule.json'), bytes = encode(plan), pin = sha(bytes);
    writeFileSync(file, bytes);
    const run = (trusted: string) => Bun.spawnSync([process.execPath, 'scripts/btc-paper-candle-clock.ts', file, trusted, dir]);
    const response = run(pin);
    expect(response.exitCode).toBe(0);
    expect(JSON.parse(response.stdout.toString())).toMatchObject({ scheduleFileSha256: pin,
      rows: [{ closeMs: boundary(1), status: 'warmup', evidence: { manifestSha256 } }] });
    expect(run('f'.repeat(64)).stderr.toString()).toContain('schedule anchor mismatch');
    expect(await Bun.file(file).text()).toBe(bytes.toString());
    expect(sha(await Bun.file(join(target, 'manifest.json')).bytes())).toBe(manifestSha256);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
