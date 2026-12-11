import { test, expect } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { AuditInputError, CAPTURE_SOURCE, auditArchive, bucketsInside, canonicalJson, canonicalRelativePath, extractBtcArchiveDepth, intersectIntervals, mergeIntervals, parseRollId, reportDigest, strategyEligibility } from '../src/archive-audit';
import { replayCapture } from '../src/lighter-evidence';
import { StrategyRegistry } from '../src/strategies/registry';
import { builtinStrategies } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';
import type { StreamMarket } from '../src/lighter-book';
import { fixture as evaluatorFixture } from '../scripts/btc-evaluator-smoke';
import { evaluateBtcExecution } from '../src/btc-execution-evaluator';
import { verifyBtcDepthProjection } from '../src/btc-depth-provenance';
import { btcArchiveContinuityWindows, verifyBtcArchiveContinuity } from '../src/btc-archive-continuity';
import { verifyBtcHoldoutArchive } from '../src/btc-holdout-archive';
import { projectBtcVenueMarks } from '../src/btc-venue-mark-provenance';
import { inspectBtcWarmupCoverage } from '../src/btc-warmup-coverage';

// Windows creates directory junctions without symlink privilege (same pattern as tests/backup-verification.test.ts).
const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
const BTC: StreamMarket = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
const T0 = Date.UTC(2026, 10, 11, 0, 0, 0);
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
type Frame = { sequence: number; clock: { wall: number; mono: number }; raw: string };
type Capture = { manifest: any; frames: Frame[]; sha256: string };

/** Synthetic public-feed frames: book snapshot then one book update and one stats frame per step. */
function stream(steps: number, market = BTC, start = T0, options: { stats?: boolean; trades?: boolean; jumpAt?: number; cadenceMs?: number } = {}) {
  const raws: { wall: number; mono: number; raw: string }[] = [];
  let nonce = 10, tradeNonce = 1, skew = 0;
  const level = (p: number) => ({ price: p.toFixed(2), size: '1.00000' });
  const cadence = options.cadenceMs ?? 1000;
  for (let k = 0; k <= steps; k++) {
    if (options.jumpAt === k) skew += 4000; // wall advances 5 s while monotonic advances 1 s
    const wall = start + k * cadence + skew, mono = 1000 + k * cadence;
    const book = k === 0
      ? { type: 'subscribed/order_book', channel: `order_book:${market.market_id}`, timestamp: wall, order_book: { code: 0, nonce, bids: [level(100)], asks: [level(101)] } }
      : { type: 'update/order_book', channel: `order_book:${market.market_id}`, timestamp: wall, order_book: { code: 0, begin_nonce: nonce, nonce: ++nonce, bids: [level(100 + (k % 3) / 100)], asks: [level(101)] } };
    raws.push({ wall, mono, raw: JSON.stringify(book) });
    if (options.stats !== false) raws.push({ wall, mono, raw: JSON.stringify({ type: k ? 'update/market_stats' : 'subscribed/market_stats', channel: `market_stats:${market.market_id}`, timestamp: wall,
      market_stats: { market_id: market.market_id, symbol: market.symbol, mark_price: '100.50', index_price: '100.40', last_trade_price: '100.50', funding_rate: '0.0012', current_funding_rate: '0.0010', funding_timestamp: Math.min(T0, start) } }) });
    if (options.trades && k % 10 === 0) raws.push({ wall, mono, raw: JSON.stringify({ type: 'update/trade', channel: `trade:${market.market_id}`, nonce: tradeNonce++, liquidation_trades: [],
      trades: [{ market_id: market.market_id, trade_id: 1000 + k, type: 'trade', is_maker_ask: true, block_height: 5 + k, timestamp: wall, transaction_time: 0, tx_hash: 'ab'.repeat(16), price: '100.50', size: '0.10000' }] }) });
  }
  return raws;
}
function capture(id: string, raws: { wall: number; mono: number; raw: string }[], startedMs: number, endedMs: number, state: string, markets = [BTC], marketStats = true): Capture {
  const frames = raws.map((r, i) => ({ sequence: i + 1, clock: { wall: r.wall, mono: r.mono }, raw: r.raw }));
  const manifest = { version: 1, id, source: CAPTURE_SOURCE, markets, staleMs: 5000, marketStats, startedMs, endedMs, state, reason: 'fixture',
    frames: frames.length, bytes: frames.reduce((n, f) => n + Buffer.byteLength(f.raw, 'utf8'), 0) };
  return { manifest, frames, sha256: sha(JSON.stringify({ manifest, frames })) };
}
/** Split one connection into LighterStream-style rolled captures of <= limit frames. */
function rolled(epoch: string, raws: ReturnType<typeof stream>, limit = 2000): Capture[] {
  const out: Capture[] = [];
  for (let i = 0, roll = 0; i < raws.length; i += limit, roll++) {
    const part = raws.slice(i, i + limit), next = raws[i + limit];
    const startedMs = roll ? part[0].wall : part[0].wall - 100;
    out.push(capture(roll ? `${epoch}-r${roll}` : epoch, part, startedMs, next ? next.wall : part.at(-1)!.wall, next ? 'limited' : 'closed'));
  }
  return out;
}
/** Writes captures exactly as DataEngine does, optionally as legacy records (no raw digest, no sidecar). */
function archive(root: string, captures: Capture[], options: { legacy?: Set<string>; omit?: Set<string>; recordRoot?: string } = {}) {
  mkdirSync(root, { recursive: true });
  const lines: string[] = [];
  for (const c of captures) {
    const rel = canonicalRelativePath(c.manifest.startedMs, c.manifest.id), file = join(root, ...rel.split('/'));
    mkdirSync(join(file, '..'), { recursive: true });
    const bytes = Buffer.from(JSON.stringify(c), 'utf8');
    writeFileSync(file, bytes);
    const legacy = options.legacy?.has(c.manifest.id);
    if (!legacy) writeFileSync(`${file}.manifest.json`, JSON.stringify({ version: 1, kind: 'archive', file: basename(file), sha256: sha(bytes), bytes: bytes.length, createdAt: '2026-11-11T00:00:00.000Z', integrity: 'ok', encryption: 'not-implemented' }, null, 2));
    if (options.omit?.has(c.manifest.id)) continue;
    const recordedFile = join(options.recordRoot ?? root, ...rel.split('/'));
    lines.push(JSON.stringify({ captureId: c.manifest.id, file: recordedFile, sha256: c.sha256, ...(legacy ? {} : { fileSha256: sha(bytes), integrity: 'ok' }),
      markets: c.manifest.markets.map((m: StreamMarket) => m.symbol), startedMs: c.manifest.startedMs, endedMs: c.manifest.endedMs, state: c.manifest.state,
      frames: c.manifest.frames, sourceBytes: c.manifest.bytes, archiveBytes: bytes.length, archivedAt: '2026-11-11T01:00:00.000Z' }));
  }
  writeFileSync(join(root, 'index.jsonl'), lines.join('\n') + '\n');
  return root;
}
function withDir(fn: (dir: string) => void) {
  const dir = join(realpathSync(tmpdir()), `abad-audit-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const btc = (report: any) => report.coverage.find((c: any) => c.identity.startsWith('BTC:'));
const entry = (report: any, id: string) => report.captures.entries.find((e: any) => e.captureId === id);
const registry = () => { const r = new StrategyRegistry(); for (const s of [...builtinStrategies, ...researchStrategies]) r.register(s); return r; };
const depthRequest = { fromMs: T0 + 1_000, toMs: T0 + 8_000, levels: 1, maxObservations: 20, priceDecimals: 2, sizeDecimals: 5 };

test('venue marks follow verified roll hashes and exclude feedback at the terminal cut', () => withDir(dir => {
  const hour = 3_600_000, end = T0 + hour;
  const raws = stream(903, BTC, T0 - 4000, { cadenceMs: 4000 });
  const statsAt = (wall: number) => raws.find(row => row.wall === wall && JSON.parse(row.raw).channel === 'market_stats:1')!;
  const setMark = (wall: number, mark: string, lead = 0) => {
    const row = statsAt(wall), frame = JSON.parse(row.raw);
    row.raw = JSON.stringify({ ...frame, timestamp: wall + lead, market_stats: { ...frame.market_stats, mark_price: mark } });
  };
  setMark(end, '999.99');
  setMark(end - 4000, '100.12345678');
  const root = archive(join(dir, 'archive'), rolled(crypto.randomUUID(), raws, 800));
  const window = { fromMs: T0, toMs: end };
  const receipt = verifyBtcHoldoutArchive(root, window, sha(readFileSync(join(root, 'index.jsonl'))));
  const latest = receipt.members.at(-1)!;
  expect(projectBtcVenueMarks(root, receipt, 5000).grid.points).toEqual([{ t: end, observation: {
    receivedMs: end - 4000, publicationMs: end - 4000, price: '100.12345678', captureId: latest.raw.captureId,
    fileSha256: latest.raw.fileSha256, frame: expect.any(Number),
  } }]);
  expect(projectBtcVenueMarks(root, receipt, 3999).grid.points).toEqual([{ t: end, observation: null }]);
  const file = join(root, canonicalRelativePath(latest.raw.startedMs, latest.raw.captureId));
  writeFileSync(file, '\n', { flag: 'a' });
  expect(() => projectBtcVenueMarks(root, receipt, 5000)).toThrow('differs from its verified archive member');
  setMark(end - 4000, '100.12345678', 100);
  const future = archive(join(dir, 'future'), rolled(crypto.randomUUID(), raws, 800));
  const futureReceipt = verifyBtcHoldoutArchive(future, window, sha(readFileSync(join(future, 'index.jsonl'))));
  expect(projectBtcVenueMarks(future, futureReceipt, 5000).grid.points).toEqual([{ t: end, observation: null }]);
}));

test('BTC holdout clips a pinned rolled archive and retains each original file digest and interval', () => withDir(dir => {
  const epoch = crypto.randomUUID(), hour = 3_600_000;
  const captures = rolled(epoch, stream(903, BTC, T0 - 4000, { cadenceMs: 4000 }), 800);
  const root = archive(join(dir, 'archive'), captures);
  const index = join(root, 'index.jsonl');
  const pin = sha(readFileSync(index)), window = { fromMs: T0, toMs: T0 + hour };
  const receipt = verifyBtcHoldoutArchive(root, window, pin);
  expect(receipt.continuity.segmentId).toBe(epoch);
  expect(receipt.members.map(member => member.capture.captureId)).toEqual([epoch, `${epoch}-r1`, `${epoch}-r2`]);
  expect(receipt.members[0].raw.startedMs).toBeLessThan(window.fromMs);
  expect(receipt.members[0].capture.startedMs).toBe(window.fromMs);
  expect(receipt.members.at(-1)!.raw.endedMs).toBeGreaterThan(window.toMs);
  expect(receipt.members.at(-1)!.capture.endedMs).toBe(window.toMs);
  expect(receipt.members.map(member => member.capture.endedMs - member.capture.startedMs).reduce((a, b) => a + b)).toBe(hour);
  for (const { raw, capture } of receipt.members) {
    const file = join(root, canonicalRelativePath(raw.startedMs, raw.captureId));
    expect(capture.sha256).toBe(sha(readFileSync(file)));
  }
  const request = { ...depthRequest, ...window, maxObservations: 1000 };
  const projected = extractBtcArchiveDepth(root, request);
  const verified = verifyBtcDepthProjection(root, request, projected.sha256, pin);
  expect(verified.archive?.sha256).toBe(receipt.sha256);
  expect(verified.report.observations.length).toBe(900);
  const cli = Bun.spawnSync([process.execPath, resolve('scripts/verify-btc-holdout-archive.ts'), root,
    '2026-11-11T00:00:00Z/2026-11-11T01:00:00Z', pin], { stdout: 'pipe', stderr: 'pipe' });
  expect(cli.exitCode).toBe(0);
  expect(JSON.parse(cli.stdout.toString()).sha256).toBe(receipt.sha256);
  const missing = join(root, canonicalRelativePath(captures[1].manifest.startedMs, captures[1].manifest.id));
  unlinkSync(missing);
  expect(() => verifyBtcHoldoutArchive(root, window, pin)).toThrow('continuous qualified archive');
  writeFileSync(index, '\n', { flag: 'a' });
  expect(() => verifyBtcHoldoutArchive(root, window, pin)).toThrow('pinned index');
}));

test('a 25-hour UTC window reproduces from disk through overlapping exact slices of one rolled segment', () => withDir(dir => {
  const HOUR = 3_600_000;
  const root = archive(join(dir, 'archive'), rolled('long-roll', stream(25 * 900, BTC, T0, { cadenceMs: 4000 })));
  const indexSha256 = sha(readFileSync(join(root, 'index.jsonl')));
  const window = { fromMs: T0, toMs: T0 + 25 * HOUR };
  const outcome = verifyBtcArchiveContinuity(root, window, indexSha256);
  expect(outcome).toMatchObject({ continuous: true, indexSha256, scope: { executionQualified: false, settlementVerified: false } });
  expect(outcome.slices.map(slice => ({ fromMs: slice.fromMs, toMs: slice.toMs }))).toEqual([
    { fromMs: T0, toMs: T0 + 24 * HOUR }, { fromMs: T0 + 23 * HOUR, toMs: T0 + 25 * HOUR },
  ]);
  expect(new Set(outcome.slices.map(slice => slice.segmentId)).size).toBe(1);
  expect(outcome.segmentId).not.toBeNull();
}), 30_000);

test('separately pinned candles supply warmup while disk replay still requires one active-window connection', () => withDir(dir => {
  const hour = 3_600_000, step = 300_000;
  const fromMs = T0, toMs = T0 + 27 * hour, activeFrom = T0 + 24 * hour;
  const candleBytes = Buffer.from(JSON.stringify(Array.from({ length: (toMs - fromMs) / step }, (_, i) => {
    const openTime = fromMs + i * step;
    const close = openTime >= activeFrom ? 102 : 100;
    return { openTime, closeTime: openTime + step - 1, open: close, high: close + 1, low: close - 1, close, volume: 1 };
  })));
  const candlePath = join(dir, 'klines.json');
  writeFileSync(candlePath, candleBytes);
  const epoch = crypto.randomUUID(), archiveRoot = archive(join(dir, 'active'),
    rolled(epoch, stream(3 * 900, BTC, activeFrom, { cadenceMs: 4000 })));
  const args = { archiveRoot, expectedIndexSha256: sha(readFileSync(join(archiveRoot, 'index.jsonl'))), candleBytes,
    expectedCandleSha256: sha(candleBytes), window: { fromMs, toMs }, maxQuoteAgeMs: 1500 };
  expect(() => verifyBtcHoldoutArchive(archiveRoot, args.window, args.expectedIndexSha256)).toThrow('continuous qualified archive');
  const receipt = inspectBtcWarmupCoverage(args);
  expect(receipt).toMatchObject({
    requirement: { scoringStartMs: T0 + 25 * hour, exactDepthWindow: { fromMs: T0 + 25 * hour - 1500, toMs },
      archiveWindow: { fromMs: activeFrom, toMs } },
    archive: { continuity: { continuous: true, segmentId: epoch } },
    scope: { researchOnly: true, admissionAuthorized: false, scoringAuthorized: false },
  });
  const cli = Bun.spawnSync([process.execPath, resolve('scripts/inspect-btc-warmup-coverage.ts'), archiveRoot,
    args.expectedIndexSha256, candlePath, args.expectedCandleSha256,
    '2026-11-11T00:00:00Z/2026-11-12T03:00:00Z', '1500'], { stdout: 'pipe', stderr: 'pipe' });
  expect(cli.stderr.toString()).toBe('');
  expect(cli.exitCode).toBe(0);
  expect(JSON.parse(cli.stdout.toString()).sha256).toBe(receipt.sha256);
  expect(() => inspectBtcWarmupCoverage({ ...args, candleBytes: Buffer.concat([candleBytes, Buffer.from('\n')]) }))
    .toThrow('pinned digest');
  expect(() => inspectBtcWarmupCoverage({ ...args, expectedIndexSha256: '0'.repeat(64) })).toThrow('pinned index');

  const broken = archive(join(dir, 'interrupted'), [
    ...rolled(crypto.randomUUID(), stream(900, BTC, activeFrom, { cadenceMs: 4000 })),
    ...rolled(crypto.randomUUID(), stream(1798, BTC, activeFrom + hour + 8000, { cadenceMs: 4000 })),
  ]);
  expect(() => inspectBtcWarmupCoverage({ ...args, archiveRoot: broken, expectedIndexSha256: sha(readFileSync(join(broken, 'index.jsonl'))) }))
    .toThrow('continuous qualified archive');
}), 30_000);

test('two overlapping valid slices cannot concatenate different BTC segments and index changes fail closed', () => {
  const HOUR = 3_600_000, pin = 'a'.repeat(64), window = { fromMs: T0, toMs: T0 + 25 * HOUR };
  const segments = [
    { id: 'a', integrity: 'qualified', observedStartMs: T0, observedEndMs: T0 + 24 * HOUR },
    { id: 'b', integrity: 'qualified', observedStartMs: T0 + 23 * HOUR, observedEndMs: T0 + 25 * HOUR },
  ];
  function fixture(indexSha256: string) {
    return (options: Parameters<typeof auditArchive>[0]) => ({ version: 'archive-audit/v1', reportSha256: 'b'.repeat(64),
      scope: { market: 'BTC' }, inputs: { indexSha256 }, integrity: { refused: 0, legacyInternalHashOnly: 0, unrootedSuccessors: 0 },
      auditEngine: { sources: [] }, coverage: [{ identity: 'BTC:1:fixture', frames: { clockBreaks: 0 },
        coverageWindow: { ...options.coverageWindow, coveredByOneQualifiedRun: true }, segments: { count: segments.length, truncated: false, list: segments } }] });
  }
  const outcome = verifyBtcArchiveContinuity('fixture', window, pin, fixture(pin));
  expect(outcome.continuous).toBe(false);
  expect(outcome.slices[1].issue).toBe('different-segment');
  expect(() => verifyBtcArchiveContinuity('fixture', window, pin, fixture('c'.repeat(64)))).toThrow('pinned index');
  expect(() => btcArchiveContinuityWindows({ ...window, fromMs: T0 + 1 })).toThrow('aligned UTC');
});

test('BTC depth provenance reprojects anchored archive bytes and refuses a different request', () => withDir(dir => {
  const root = archive(join(dir, 'archive'), rolled('depth-pinned', stream(8), 6));
  const expected = extractBtcArchiveDepth(root, depthRequest);
  const checked = verifyBtcDepthProjection(root, depthRequest, expected.sha256);
  expect(JSON.parse(checked.observationBytes.toString())).toEqual(expected.observations);
  expect(checked.report.coverageQualified).toBe(false);
  expect(() => verifyBtcDepthProjection(root, { ...depthRequest, toMs: T0 + 7_000 }, expected.sha256)).toThrow('did not reproduce');
  expect(() => verifyBtcDepthProjection(root, { ...depthRequest, priceDecimals: 3 }, expected.sha256)).toThrow('precision differs');
}));

test('BTC depth preserves exact applied levels, raw provenance, fragment sequence and half-open windows', () => withDir(dir => {
  const captures = rolled('epoch-depth', stream(8), 6);
  const root = archive(join(dir, 'archive'), captures);
  const result = extractBtcArchiveDepth(root, depthRequest);
  expect(result.archiveAuditSha256).toBe(auditArchive({ root }).reportSha256);
  expect(result.coverageQualified).toBe(false);
  expect(result.observations.map(x => x.receivedMs)).toEqual(Array.from({ length: 7 }, (_, index) => T0 + (index + 1) * 1000));
  expect(result.observations[2]).toEqual({ seq: 3, receivedMs: T0 + 3000, publicationMs: T0 + 3000, bids: [{ price: '100.02', size: '1.00000' }],
    asks: [{ price: '101.00', size: '1.00000' }], source: 'epoch-depth-r1:1' });
  expect(result.fragments.map(x => x.captureId)).toEqual(['epoch-depth', 'epoch-depth-r1', 'epoch-depth-r2']);
  expect(result.fragments[1]).toMatchObject({ firstSequence: 3, embeddedSha256: captures[1].sha256,
    fileSha256: sha(JSON.stringify(captures[1])) });
  expect(result.fragments[1].sourceFrames[0]).toEqual({ seq: 3, captureFrame: 1, receivedMonoMs: 4000, nonce: 13 });
  expect(extractBtcArchiveDepth(root, depthRequest)).toEqual(result);
  expect(() => extractBtcArchiveDepth(root, { ...depthRequest, maxObservations: 6 })).toThrow('observation cap');
  expect(() => extractBtcArchiveDepth(root, { ...depthRequest, priceDecimals: 3 })).toThrow('precision differs');
  const cli = resolve(import.meta.dir, '..', 'scripts', 'extract-btc-depth.ts');
  const invocation = Bun.spawnSync([process.execPath, cli, '--archive', root, '--from-ms', String(depthRequest.fromMs), '--to-ms', String(depthRequest.toMs),
    '--price-decimals', '2', '--size-decimals', '5', '--levels', '1', '--max-observations', '20']);
  expect(invocation.exitCode).toBe(0);
  expect(JSON.parse(invocation.stdout.toString())).toEqual(result);
  const invalid = Bun.spawnSync([process.execPath, cli, '--archive', root]);
  expect(invalid.exitCode).toBe(2);
  expect(invalid.stdout.length).toBe(0);
}));

test('BTC depth excludes legacy chains, unrooted rolls and clock-broken segments', () => withDir(dir => {
  const legacy = rolled('legacy-depth', stream(8), 6);
  const orphan = rolled('orphan-depth', stream(8, BTC, T0 + 60_000), 6);
  const faulty = rolled('clock-depth', stream(8, BTC, T0 + 120_000, { jumpAt: 2 }), 6);
  const root = archive(join(dir, 'archive'), [...legacy, ...orphan.slice(1), ...faulty], { legacy: new Set(['legacy-depth-r1']) });
  const result = extractBtcArchiveDepth(root, { ...depthRequest, toMs: T0 + 130_000 });
  expect(result.observations).toEqual([]);
  expect(result.excludedSegments).toEqual(['clock-depth', 'legacy-depth']);
}));

test('BTC depth refuses overlapping independent roots and retains real gaps or a verified prefix', () => withDir(dir => {
  const a = rolled('depth-a', stream(8), 6);
  const overlap = rolled('depth-copy', stream(4, BTC, T0 + 3000));
  const root = archive(join(dir, 'overlap'), [...a, ...overlap]);
  expect(() => extractBtcArchiveDepth(root, depthRequest)).toThrow('overlap');
  const separated = rolled('depth-gap', stream(4, BTC, T0 + 30_000));
  const gapRoot = archive(join(dir, 'gap'), [...a, ...separated], { omit: new Set(['depth-a-r1']) });
  const result = extractBtcArchiveDepth(gapRoot, { ...depthRequest, toMs: T0 + 33_000 });
  expect(result.observations.map(point => point.receivedMs - T0)).toEqual([1000, 2000, 30_000, 31_000, 32_000]);
}));

test('capture continuity gate refuses to combine complete hours across a gap at the funding boundary', () => withDir(dir => {
  const hour = 3_600_000, boundary = T0 + 2 * hour;
  const left = rolled('before-funding', stream(7190));
  const right = rolled('after-funding', stream(7190, BTC, boundary + 10_000));
  const root = archive(join(dir, 'cross-hour-gap'), [...left, ...right]);
  const cli = resolve(import.meta.dir, '..', 'scripts', 'audit-archive.ts');
  const run = (hours: string) => Bun.spawnSync([process.execPath, cli, '--archive', root, '--require-contiguous-hours', hours]);
  const failed = run('2');
  expect(failed.exitCode).toBe(1);
  expect(failed.stderr.toString()).toContain('FAIL · 1/2 complete UTC hours');
  const evidence = btc(JSON.parse(failed.stdout.toString()));
  expect(evidence.bars['1h'].bookAndStats.qualified).toBe(2);
  expect(evidence.gaps.bookAndStats).toMatchObject({ count: 1, maxMs: 20_000 });
  const at = (fromMs: number, toMs: number) => btc(auditArchive({ root, coverageWindow: { fromMs, toMs } })).coverageWindow;
  expect(at(T0, T0 + hour)).toMatchObject({ coveredByOneQualifiedRun: true });
  expect(at(T0 + hour, T0 + 2 * hour)).toMatchObject({ coveredByOneQualifiedRun: false });
  expect(at(T0, T0 + 4 * hour)).toMatchObject({ coveredByOneQualifiedRun: false });
  const passed = run('1');
  expect(passed.exitCode).toBe(0);
  expect(passed.stderr.toString()).toContain('PASS · 1/1 complete UTC hours');
  expect(run('0').exitCode).toBe(2);
}), 20_000);

test('BTC hourly depth selection captures every receipt in the IOC and mark windows only', () => withDir(dir => {
  const clips = [
    ...rolled('hour-opening', stream(4)),
    ...rolled('hour-middle', stream(4, BTC, T0 + 100_000)),
    ...rolled('hour-closing', stream(5, BTC, T0 + 3_595_000)),
  ];
  const root = archive(join(dir, 'archive'), clips);
  const request = { ...depthRequest, fromMs: T0, toMs: T0 + 3_600_000, hourlyWindows: { markLookbackMs: 2000, attemptWindowMs: 2500 } };
  const result = extractBtcArchiveDepth(root, request);
  expect(result.observations.map(point => point.receivedMs - T0)).toEqual([0, 1000, 2000, 3_598_000, 3_599_000]);
  expect(result.fragments.map(fragment => fragment.captureId)).toEqual(['hour-opening', 'hour-closing']);
  expect(() => extractBtcArchiveDepth(root, { ...request, fromMs: T0 + 1 })).toThrow('aligned bounds');
}));

test('archive depth and independently constructed fixture produce identical execution and equity lanes', () => withDir(dir => {
  const { observations, ...input } = evaluatorFixture();
  const { priceDecimals, sizeDecimals } = input.market;
  const market = { ...BTC, supported_price_decimals: priceDecimals, supported_size_decimals: sizeDecimals };
  const clips = observations.map(observation => {
    const wall = observation.receivedMs;
    const raw = JSON.stringify({ type: 'subscribed/order_book', channel: 'order_book:1', timestamp: observation.publicationMs,
      order_book: { code: 0, nonce: observation.seq, bids: observation.bids, asks: observation.asks } });
    return capture(`fixture-${observation.seq}`, [{ wall, mono: 0, raw }], wall, wall, 'closed', [market], false);
  });
  const root = archive(join(dir, 'archive'), clips);
  const depth = extractBtcArchiveDepth(root, { ...input.window, priceDecimals, sizeDecimals, levels: 5, maxObservations: 200,
    hourlyWindows: { markLookbackMs: input.config.maxQuoteAgeMs, attemptWindowMs: input.config.attemptWindowMs } });
  const expected = evaluateBtcExecution({ ...input, observations });
  const actual = evaluateBtcExecution({ ...input, observations: depth.observations });
  expect(actual.strategy).toEqual(expected.strategy);
  expect(actual.baselines).toEqual(expected.baselines);
  expect(actual.inputs.observationsSha256).not.toBe(expected.inputs.observationsSha256); // Exact archive provenance is included.
  expect(actual.strategy.roundTrips).toHaveLength(1);
  expect(depth.coverageQualified).toBe(false);
}));

test('interval helpers never join separate intervals and count complete UTC buckets once', () => {
  expect(mergeIntervals([[5, 10], [0, 6], [20, 30]])).toEqual([[0, 10], [20, 30]]);
  expect(intersectIntervals([[0, 10], [20, 30]], [[5, 25]])).toEqual([[5, 10], [20, 25]]);
  const set = new Set<number>();
  bucketsInside([T0 + 30_000, T0 + 200_000], 60_000, set); bucketsInside([T0 + 60_000, T0 + 180_000], 60_000, set);
  expect([...set].sort()).toEqual([T0 + 60_000, T0 + 120_000]);
  expect(parseRollId('abc-r12')).toEqual({ epoch: 'abc', roll: 12 });
  expect(parseRollId('abc')).toEqual({ epoch: 'abc', roll: 0 });
  expect(() => canonicalRelativePath(T0, '../x')).toThrow('unmapped');
});

test('a rolled one-hour connection stitches only with evidence and yields complete 1m/5m/1h bars', () => withDir(dir => {
  const captures = rolled('epoch-a', stream(3600));
  expect(captures.map(c => c.manifest.id)).toEqual(['epoch-a', 'epoch-a-r1', 'epoch-a-r2', 'epoch-a-r3']);
  // Why stitching exists: a successor starts with a book update and cannot replay alone.
  expect(() => replayCapture(captures[1] as any)).toThrow('Sequence gap');
  expect(replayCapture(captures[0] as any).snapshotRooted).toBe(true);
  const report: any = auditArchive({ root: archive(join(dir, 'archive'), captures), registry: registry() });
  expect(report.integrity).toMatchObject({ qualified: 4, legacyInternalHashOnly: 0, refused: 0, rootedCaptures: 1, stitchedSuccessors: 3, unrootedSuccessors: 0, independentCopyVerified: false });
  const c = btc(report);
  expect(c.identity).toBe('BTC:1:p2:s5');
  expect(c.bookAndStatsMs).toEqual({ qualified: 3_600_000, includingLegacy: 3_600_000 });
  expect(c.bars['1m'].bookAndStats).toEqual({ qualified: 60, includingLegacy: 60 });
  expect(c.bars['5m'].bookAndStats.qualified).toBe(12);
  expect(c.bars['1h'].bookAndStats.qualified).toBe(1);
  expect(c.bars['1m'].longestWithinOneRunBookAndStats.qualified).toBe(60);
  expect(c.segments.list).toHaveLength(1);
  expect(c.segments.list[0]).toMatchObject({ id: 'epoch-a', members: 4, rolls: 3, integrity: 'qualified' });
  expect(c.frames.snapshots).toBe(1);
  expect(c.funding).toMatchObject({ status: 'not-supplied', venueCorroborated: false, overlapChecked: false });
  expect(c.trades.continuity).toBe('unproven');
  expect(report.files.unindexed.count).toBe(0);
}));

test('a missing roll leaves later successors unrooted and adds no stitched coverage', () => withDir(dir => {
  const captures = rolled('epoch-b', stream(3600));
  const report: any = auditArchive({ root: archive(join(dir, 'archive'), captures, { omit: new Set(['epoch-b-r1']) }) });
  expect(report.files.unindexed).toEqual({ count: 1, sample: [canonicalRelativePath(captures[1].manifest.startedMs, 'epoch-b-r1')] });
  expect(entry(report, 'epoch-b-r2')).toMatchObject({ semantic: 'unrooted-successor', reason: 'roll-evidence-mismatch' });
  expect(entry(report, 'epoch-b-r3')).toMatchObject({ semantic: 'unrooted-successor', reason: 'predecessor-unusable' });
  expect(report.integrity).toMatchObject({ qualified: 1, unrootedSuccessors: 2 });
  expect(btc(report).bars['1h'].bookAndStats.qualified).toBe(0);
  expect(btc(report).bookAndStatsMs.qualified).toBeLessThan(1_000_000);
}));

test('gaps are reported and overlapping captures never double-count buckets', () => withDir(dir => {
  const first = capture('cap-1', stream(300), T0 - 100, T0 + 300_000, 'closed');
  const second = capture('cap-2', stream(300, BTC, T0 + 600_000), T0 + 599_900, T0 + 900_000, 'closed');
  const copy = capture('cap-1-copy', stream(300), T0 - 50, T0 + 300_000, 'interrupted');
  const report: any = auditArchive({ root: archive(join(dir, 'archive'), [first, second, copy]) });
  const c = btc(report);
  expect(c.bars['1m'].bookAndStats.qualified).toBe(10);
  expect(c.bars['5m'].bookAndStats.qualified).toBe(2);
  expect(c.gaps.bookAndStats).toMatchObject({ count: 1, maxMs: 300_000 });
  expect(c.gaps.bookAndStats.bins.le5m).toBe(1);
  expect(c.overlap.duplicateBookCoverageMs).toBe(300_000);
  expect(c.overlap.overlappingObservedSegmentPairs).toBe(1);
  expect(entry(report, 'cap-1-copy')).toMatchObject({ state: 'interrupted', semantic: 'rooted', integrity: 'qualified' });
}));

test('wall/monotonic clock disagreement splits coverage instead of bridging it', () => withDir(dir => {
  const raws = stream(300, BTC, T0, { jumpAt: 150 });
  const report: any = auditArchive({ root: archive(join(dir, 'archive'), [capture('cap-j', raws, T0 - 100, raws.at(-1)!.wall, 'closed')]) });
  const c = btc(report);
  expect(c.frames.clockBreaks).toBe(1);
  expect(c.gaps.bookAndStats.count).toBe(1);
  expect(c.bars['5m'].bookAndStats.qualified).toBe(0);
  expect(c.bars['1m'].bookAndStats.qualified).toBe(4);
}));

test('legacy records without raw digests count only as internal-hash evidence', () => withDir(dir => {
  const captures = [capture('cap-l', stream(120), T0 - 100, T0 + 120_000, 'closed')];
  const report: any = auditArchive({ root: archive(join(dir, 'archive'), captures, { legacy: new Set(['cap-l']) }) });
  expect(report.integrity).toMatchObject({ qualified: 0, legacyInternalHashOnly: 1 });
  expect(entry(report, 'cap-l').note).toContain('embedded capture hash only');
  expect(btc(report).bookAndStatsMs).toEqual({ qualified: 0, includingLegacy: 120_000 });
  expect(btc(report).bars['1m'].bookAndStats).toEqual({ qualified: 0, includingLegacy: 2 });
}));

test('tampered, mismatched and corrupted captures are refused with specific reasons', () => withDir(dir => {
  const names = ['raw', 'legacy', 'sidecar', 'identity', 'json'];
  const captures = names.map((n, i) => capture(`cap-${n}`, stream(30, BTC, T0 + i * 100_000), T0 + i * 100_000 - 100, T0 + i * 100_000 + 30_000, 'closed'));
  const root = archive(join(dir, 'archive'), captures, { legacy: new Set(['cap-legacy']) });
  const path = (c: Capture) => join(root, ...canonicalRelativePath(c.manifest.startedMs, c.manifest.id).split('/'));
  const tamper = (c: Capture) => { const text = readFileSync(path(c), 'utf8'); writeFileSync(path(c), text.replace('100.00', '100.01')); };
  tamper(captures[0]); tamper(captures[1]);
  const sidecar = `${path(captures[2])}.manifest.json`, m = JSON.parse(readFileSync(sidecar, 'utf8'));
  writeFileSync(sidecar, JSON.stringify({ ...m, sha256: '0'.repeat(64) }));
  const index = readFileSync(join(root, 'index.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  index[3].frames += 1;
  writeFileSync(join(root, 'index.jsonl'), index.map(r => JSON.stringify(r)).join('\n') + '\nnot json\n{"captureId":"../../etc","file":"x","sha256":"00"}\n');
  // A raw file that still matches its own digests but is not valid JSON.
  writeFileSync(path(captures[4]), 'not json');
  const bytes = readFileSync(path(captures[4]));
  writeFileSync(`${path(captures[4])}.manifest.json`, JSON.stringify({ ...m, file: basename(path(captures[4])), sha256: sha(bytes), bytes: bytes.length }));
  index[4].fileSha256 = sha(bytes); index[4].archiveBytes = bytes.length;
  writeFileSync(join(root, 'index.jsonl'), index.map(r => JSON.stringify(r)).join('\n') + '\nnot json\n{"captureId":"../../etc","file":"x","sha256":"00"}\n');
  const report: any = auditArchive({ root });
  expect(entry(report, 'cap-raw').reason).toBe('raw-digest-mismatch');
  expect(entry(report, 'cap-legacy').reason).toBe('embedded-digest-mismatch');
  expect(entry(report, 'cap-sidecar').reason).toBe('manifest-mismatch');
  expect(entry(report, 'cap-identity').reason).toBe('identity-mismatch');
  expect(entry(report, 'cap-json').reason).toBe('json-invalid');
  expect(report.index.unparseableLines.count).toBe(1);
  expect(report.index.invalidRecords.count).toBe(1);
  expect(report.integrity.refused).toBe(5);
  expect(report.coverage).toHaveLength(0);
  expect(JSON.stringify(report)).not.toContain(root);
}));

test('only the canonical in-root path is read: path-escape fields, linked ancestors and missing files are refused', () => withDir(dir => {
  const outside = capture('cap-out', stream(30), T0 - 100, T0 + 30_000, 'closed');
  const elsewhere = archive(join(dir, 'elsewhere'), [outside]);
  const good = capture('cap-good', stream(30, BTC, T0 + 100_000), T0 + 99_900, T0 + 130_000, 'closed');
  const gone = capture('cap-gone', stream(30, BTC, T0 + 300_000), T0 + 299_900, T0 + 330_000, 'closed');
  const root = archive(join(dir, 'archive'), [good, gone]);
  const rel = (r: string, c: Capture) => join(r, ...canonicalRelativePath(c.manifest.startedMs, c.manifest.id).split('/'));
  // The index points at a file outside the root; the audit ignores that field and reads the canonical file.
  const index = readFileSync(join(root, 'index.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  index[0].file = join(elsewhere, '..', '..', 'anything.json');
  writeFileSync(join(root, 'index.jsonl'), index.map(r => JSON.stringify(r)).join('\n') + '\n');
  unlinkSync(rel(root, gone));
  const report: any = auditArchive({ root });
  expect(entry(report, 'cap-good')).toMatchObject({ integrity: 'qualified', recordedPathName: 'differs' });
  expect(entry(report, 'cap-gone').reason).toBe('file-missing');
  expect(report.files.missing).toBe(1);
  // A day folder replaced by a directory link/junction: its capture is refused, the folder is skipped.
  const linked = capture('cap-link', stream(30, BTC, T0 + 200_000), T0 + 199_900, T0 + 230_000, 'closed');
  const linkedRoot = archive(join(dir, 'linked-archive'), [linked]);
  const dayDir = join(linkedRoot, canonicalRelativePath(linked.manifest.startedMs, 'cap-link').split('/')[0]);
  renameSync(dayDir, join(dir, 'real-day'));
  symlinkSync(join(dir, 'real-day'), dayDir, dirLink);
  const linkedReport: any = auditArchive({ root: linkedRoot });
  expect(entry(linkedReport, 'cap-link').reason).toBe('path-unsafe');
  expect(linkedReport.integrity.qualified).toBe(0);
  expect(linkedReport.files.skippedEntries).toBe(1);
  expect(linkedReport.coverage).toEqual([]);
}));

test('a relocated archive copy with stale absolute paths gives the identical report digest', () => withDir(dir => {
  const captures = rolled('epoch-c', stream(900, BTC, T0, { trades: true }));
  const root = archive(join(dir, 'original'), captures);
  const first: any = auditArchive({ root, registry: registry() });
  const second: any = auditArchive({ root, registry: registry() });
  cpSync(root, join(dir, 'moved'), { recursive: true });
  const moved: any = auditArchive({ root: join(dir, 'moved'), registry: registry() });
  expect(second.reportSha256).toBe(first.reportSha256);
  expect(moved.reportSha256).toBe(first.reportSha256);
  expect(reportDigest(first)).toBe(first.reportSha256);
  expect(canonicalJson(moved)).toBe(canonicalJson(first));
  expect(btc(first).trades.uniqueTradeIds).toBe(91);
  // Bounded output: no raw frame payloads or wire data.
  const text = JSON.stringify(first);
  expect(text).not.toContain('"raw"'); expect(text).not.toContain('order_book'); expect(text).not.toContain(dir);
}));

test('observed frame bounds are separate from manifest lifecycle bounds', () => withDir(dir => {
  // An interrupted capture can be finished at a later restart, days after its last frame.
  const late = capture('cap-late', stream(60), T0 - 100, T0 + 16 * 86_400_000, 'interrupted');
  const next = capture('cap-next', stream(60, BTC, T0 + 86_400_000), T0 + 86_399_900, T0 + 86_460_000, 'closed');
  const report: any = auditArchive({ root: archive(join(dir, 'archive'), [late, next]) });
  expect(report.span).toMatchObject({ observedFirstFrameMs: T0, observedLastFrameMs: T0 + 86_460_000, manifestFirstStartedMs: T0 - 100, manifestLastEndedMs: T0 + 16 * 86_400_000 });
  const c = btc(report);
  expect(c.segments.list[0]).toMatchObject({ id: 'cap-late', observedStartMs: T0, observedEndMs: T0 + 60_000, manifestEndedMs: T0 + 16 * 86_400_000 });
  expect(c.overlap.overlappingObservedSegmentPairs).toBe(0);
  expect(c.captureObservedFrameSpanMs).toEqual({ count: 2, median: 60_000, max: 60_000 });
}));

test('adjacent independent roots are never reported as one uninterrupted run', () => withDir(dir => {
  const a = capture('cap-a', stream(300), T0 - 100, T0 + 300_000, 'closed');
  const b = capture('cap-b', stream(300, BTC, T0 + 300_000), T0 + 299_900, T0 + 600_000, 'closed');
  const c = btc(auditArchive({ root: archive(join(dir, 'archive'), [a, b]) }));
  expect(c.bars['1m'].bookAndStats.qualified).toBe(10);
  expect(c.bars['1m'].longestWithinOneRunBookAndStats.qualified).toBe(5);
  expect(c.bars['5m'].longestWithinOneRunBookAndStats.qualified).toBe(1);
  expect(c.segments.count).toBe(2);
  expect(c.gaps.basis).toContain('never joined');
}));

test('an oversized detached manifest is refused before it is parsed', () => withDir(dir => {
  const c = capture('cap-big', stream(30), T0 - 100, T0 + 30_000, 'closed');
  const root = archive(join(dir, 'archive'), [c]);
  const sidecar = `${join(root, ...canonicalRelativePath(c.manifest.startedMs, 'cap-big').split('/'))}.manifest.json`;
  writeFileSync(sidecar, JSON.stringify({ ...JSON.parse(readFileSync(sidecar, 'utf8')), pad: 'x'.repeat(70 * 1024) }));
  const report: any = auditArchive({ root });
  expect(entry(report, 'cap-big')).toMatchObject({ reason: 'manifest-mismatch', detail: 'detached manifest exceeds size bound' });
}));

test('duplicate index rows count once; conflicting rows refuse that capture id', () => withDir(dir => {
  const a = capture('cap-a', stream(60), T0 - 100, T0 + 60_000, 'closed');
  const b = capture('cap-b', stream(60, BTC, T0 + 100_000), T0 + 99_900, T0 + 160_000, 'closed');
  const root = archive(join(dir, 'archive'), [a, b]);
  const lines = readFileSync(join(root, 'index.jsonl'), 'utf8').split('\n').filter(Boolean);
  const conflict = JSON.stringify({ ...JSON.parse(lines[1]), frames: 1 });
  writeFileSync(join(root, 'index.jsonl'), [lines[0], lines[0], lines[1], conflict].join('\n') + '\n');
  const report: any = auditArchive({ root });
  expect(report.index).toMatchObject({ rows: 4, uniqueCaptureIds: 2, duplicateRows: 1 });
  expect(report.index.conflictingCaptureIds.sample).toEqual(['cap-b']);
  expect(entry(report, 'cap-a').integrity).toBe('qualified');
  expect(entry(report, 'cap-b').reason).toBe('index-conflict');
}));

test('BTC identity is taken from manifests; conflicting ids stay separate and absent markets are reported', () => withDir(dir => {
  const alt: StreamMarket = { ...BTC, market_id: 7 }, eth: StreamMarket = { symbol: 'ETH', market_id: 0, supported_price_decimals: 2, supported_size_decimals: 4 };
  const root = archive(join(dir, 'archive'), [
    capture('cap-1', stream(60), T0 - 100, T0 + 60_000, 'closed'),
    capture('cap-7', stream(60, alt, T0 + 100_000), T0 + 99_900, T0 + 160_000, 'closed', [alt]),
    capture('cap-e', stream(60, eth, T0 + 200_000), T0 + 199_900, T0 + 260_000, 'closed', [eth]),
  ]);
  const report: any = auditArchive({ root });
  expect(report.markets).toMatchObject({ selected: ['BTC:1:p2:s5', 'BTC:7:p2:s5'], identityConflict: true });
  expect(report.markets.observedIdentities).toContain('ETH:0:p2:s4');
  const sol: any = auditArchive({ root, market: 'SOL' });
  expect(sol.markets.selectedObserved).toBe(false);
  expect(sol.coverage).toEqual([]);
  expect(() => auditArchive({ root, market: 'BTC USD' })).toThrow(AuditInputError);
}));

test('missing index and unsafe roots fail cleanly without creating files', () => withDir(dir => {
  mkdirSync(join(dir, 'empty'));
  expect(() => auditArchive({ root: join(dir, 'empty') })).toThrow('index.jsonl not found');
  expect(() => auditArchive({ root: join(dir, 'nope') })).toThrow(AuditInputError);
  symlinkSync(join(dir, 'empty'), join(dir, 'alias'), dirLink);
  expect(() => auditArchive({ root: join(dir, 'alias') })).toThrow('symlink');
  expect(readdirSync(join(dir, 'empty'))).toEqual([]);
}));

test('strategy eligibility is metadata only: evaluate is never called and no BTC candidate is claimed', () => withDir(dir => {
  let calls = 0;
  const spy = new StrategyRegistry();
  for (const s of [...builtinStrategies, ...researchStrategies]) spy.register({ ...s, evaluate: () => { calls++; throw new Error('evaluate must not run'); } });
  const root = archive(join(dir, 'archive'), [capture('cap-s', stream(60), T0 - 100, T0 + 60_000, 'closed')]);
  const report: any = auditArchive({ root, registry: spy });
  expect(calls).toBe(0);
  const e = strategyEligibility(registry());
  expect(e).toMatchObject({ registered: builtinStrategies.length + researchStrategies.length, barNativeCandidatePresent: false, btcCandidateReady: false });
  for (const s of e.strategies.filter(x => x.researchOnly)) expect(s).toMatchObject({ inputModel: 'completed-minute-bars-from-observed-1-5s-mids', lanes: { fleetPaper: 'refused-research-only' } });
  for (const s of e.strategies.filter(x => !x.researchOnly)) expect(s.inputModel).toBe('1s-mid-sample-window');
  expect(report.strategies.strategies).toHaveLength(e.registered);
  // No trading-result fields anywhere in the report.
  const keys: string[] = [];
  const walk = (v: any) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } };
  walk(report);
  expect(keys.filter(k => /pnl|profit|return|equity|sharpe|drawdown|winrate/i.test(k))).toEqual([]);
}));

test('audit source has no network, database or strategy-evaluation paths', () => {
  for (const file of ['src/archive-audit.ts', 'scripts/audit-archive.ts']) {
    const text = readFileSync(resolve(import.meta.dir, '..', file), 'utf8');
    for (const banned of ['fetch(', 'WebSocket', "from './store'", "from '../src/store'", 'new Database', '.evaluate(']) expect(text).not.toContain(banned);
  }
});

test('CLI writes stdout or a new file outside the archive and leaves the archive and cwd untouched', async () => withDirAsync(async dir => {
  const root = archive(join(dir, 'archive'), rolled('epoch-d', stream(300)));
  const snapshot = () => readdirSync(root, { recursive: true }).map(String).sort().map(f => { const p = join(root, f); return statSync(p).isFile() ? `${f}:${sha(readFileSync(p))}` : f; });
  const before = snapshot(), script = resolve(import.meta.dir, '..', 'scripts', 'audit-archive.ts');
  const run = (...args: string[]) => Bun.spawnSync(['bun', script, ...args], { cwd: dir, env: { ...process.env, NO_COLOR: '1' } });
  const stdout = run('--archive', root);
  expect(stdout.exitCode).toBe(0);
  const report = JSON.parse(stdout.stdout.toString());
  expect(reportDigest(report)).toBe(report.reportSha256);
  expect(stdout.stderr.toString()).toContain('archive-audit/v1 · market BTC');
  const out = join(dir, 'report.json');
  expect(run('--archive', root, '--out', out).exitCode).toBe(0);
  expect(JSON.parse(readFileSync(out, 'utf8')).reportSha256).toBe(report.reportSha256);
  expect(run('--archive', root, '--out', out).exitCode).toBe(2); // never overwrite
  expect(run('--archive', root, '--out', join(root, 'r.json')).exitCode).toBe(2); // never inside the archive
  expect(run('--archive', join(dir, 'missing')).exitCode).toBe(2);
  expect(run('--archive', root, '--market', 'BTC USD').exitCode).toBe(2);
  expect(run('--bogus', 'x').exitCode).toBe(2);
  expect(snapshot()).toEqual(before);
  expect(existsSync(join(dir, 'data'))).toBe(false);
  expect(readdirSync(dir, { recursive: true }).map(String).filter(f => /sqlite|\.db$|-wal$|-shm$/i.test(f))).toEqual([]);
}), 30000);

async function withDirAsync(fn: (dir: string) => Promise<void>) {
  const dir = join(realpathSync(tmpdir()), `abad-audit-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
