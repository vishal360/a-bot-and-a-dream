import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordBtcArchive } from '../scripts/record-btc-archive';
import { inspectBtcArchiveProbe } from '../scripts/inspect-btc-archive-probe';
import { readBtcArchiveWatchStatus } from '../scripts/watch-btc-archive';
import type { StreamSocket } from '../src/lighter-stream';

function fixture() {
  const parent = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-probe-'));
  const directory = join(parent, 'probe');
  const abort = new AbortController();
  const base = Date.now(), start = { wall: base, mono: 0 };
  let socket: StreamSocket, fresh = true, nonce = 10;
  const subscriptions: string[] = [];
  const run = (modify: { invalidMarket?: boolean; abortAtMs?: number; driftAtMs?: number; utcHours?: number } = {}) => recordBtcArchive({
    directory, schedule: modify.utcHours === undefined ? { seconds: 60 } : { utcHours: modify.utcHours }, maxMiB: 64, signal: abort.signal,
  }, {
    clock: () => ({ ...start }),
    fetchMetadata: Object.assign(async () => Response.json({ code: 200, order_book_details: [{ market_id: 1, symbol: modify.invalidMarket ? 'ETH' : 'BTC',
      market_type: 'perp', status: 'active', supported_price_decimals: 2, supported_size_decimals: 5 }] }), { preconnect() {} }),
    connect: () => {
      socket = { readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null, close() {},
        send: (raw: string) => subscriptions.push(JSON.parse(raw).channel) };
      return socket;
    },
    sleep: async (ms: number) => {
      start.wall += ms; start.mono += ms;
      if (start.mono === modify.driftAtMs) start.wall -= 1001;
      const emit = (frame: object) => socket.onmessage?.call(socket as WebSocket, { data: JSON.stringify({ ...frame, timestamp: start.wall }) } as MessageEvent);
      if (fresh) socket.onopen?.call(socket as WebSocket, {} as Event);
      emit({ type: fresh ? 'subscribed/market_stats' : 'update/market_stats', channel: 'market_stats:1', market_stats: { market_id: 1, symbol: 'BTC',
        mark_price: '100', index_price: '100', last_trade_price: '100', funding_rate: '0.01', current_funding_rate: '0.01', funding_timestamp: base } });
      for (let i = 0; i < 24; i++) {
        emit({ type: fresh ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', order_book: { code: 0, begin_nonce: nonce, nonce: ++nonce,
          bids: [{ price: '100', size: '1' }], asks: [{ price: '101', size: '1' }] } });
        fresh = false;
      }
      if (modify.abortAtMs !== undefined && start.mono >= modify.abortAtMs) abort.abort(new Error('Fixture interrupted'));
    },
  });
  return { directory, subscriptions, run, close: () => rmSync(parent, { recursive: true, force: true }) };
}

test('capture-only recorder closes the ring, exports rolls, and reconciles accepted frames against disk replay', async () => {
  const f = fixture();
  try {
    const run = await f.run();
    expect(run.errors).toEqual([]);
    expect(run).toMatchObject({ state: 'verified', automationAuthorized: false, executionEnabled: false, venueFundingVerified: false });
    expect(f.subscriptions).toEqual(['order_book/1', 'market_stats/1', 'trade/1']);
    expect(run.replay!.qualifiedCaptures).toBeGreaterThan(1);
    expect(run.replay!.archivedFrames).toBe(run.counts!.accepted);
    expect(run.replay!.bookAndStatsMs).toBeGreaterThan(59_000);
    expect(JSON.parse(readFileSync(join(f.directory, 'archive-audit.json'), 'utf8')).reportSha256).toBe(run.replay!.digest);
    // Shut down the recorder and remove its DB to prove verification uses only retained archive files.
    rmSync(join(f.directory, 'feed.sqlite'));
    const inspected = inspectBtcArchiveProbe(f.directory);
    expect(inspected).toMatchObject({ replayVerified: true, frameCountMatches: true, auditSha256: run.replay!.digest });
    expect(inspectBtcArchiveProbe(f.directory, inspected.statusSha256).anchoredStatus).toBe(true);
    expect(readBtcArchiveWatchStatus(f.directory, Date.parse(run.finishedAt))).toMatchObject({ state: 'verified', diskReplayVerified: true });
    expect(() => inspectBtcArchiveProbe(f.directory, '0'.repeat(64))).toThrow('independent anchor');
    const auditPath = join(f.directory, 'archive-audit.json');
    writeFileSync(auditPath, `${readFileSync(auditPath, 'utf8')}\n`);
    expect(() => inspectBtcArchiveProbe(f.directory)).toThrow('does not reproduce');
    await expect(f.run()).rejects.toThrow(); // Existing evidence cannot be adopted or overwritten.
  } finally { f.close(); }
}, 45_000); // Full-minute fixtures use real disk replay even though the feed clock is synthetic.

test('an edited short-probe status cannot claim a continuous hour that disk did not cover', async () => {
  const f = fixture();
  try {
    const run = await f.run({ utcHours: 1, abortAtMs: 3000 });
    const status = join(f.directory, 'status.json');
    expect(run.state).toBe('failed');
    writeFileSync(status, JSON.stringify({ ...run, state: 'verified', errors: [] }));
    expect(() => inspectBtcArchiveProbe(f.directory)).toThrow('disagrees with its disk coverage');
    expect(readBtcArchiveWatchStatus(f.directory)).toMatchObject({ state: 'unverified-final', diskReplayVerified: false });
  } finally { f.close(); }
});

test('a wall and monotonic clock divergence stops capture and records the measured cutoff', async () => {
  const f = fixture();
  try {
    const run = await f.run({ driftAtMs: 3250 });
    expect(run.state).toBe('failed');
    expect(run.errors).toContain('Host wall time diverged from elapsed monotonic time');
    expect(run.clockEvidence).toMatchObject({ maximumAllowedDivergenceMs: 1000, cutoff: { wallElapsedMs: 1999, monotonicElapsedMs: 3000, divergenceMs: -1001 } });
    expect(JSON.parse(readFileSync(join(f.directory, 'status.json'), 'utf8')).clockEvidence.cutoff).toEqual(run.clockEvidence.cutoff);
    expect(run.replay!.archivedFrames).toBe(run.counts!.accepted);
  } finally { f.close(); }
});

test('clock divergence first observed at the exact monotonic deadline prevents a pass', async () => {
  const f = fixture();
  try {
    const run = await f.run({ driftAtMs: 60_250 });
    expect(run.state).toBe('failed');
    expect(run.errors).toContain('Host wall time diverged from elapsed monotonic time');
    expect(run.clockEvidence.cutoff).toMatchObject({ monotonicElapsedMs: 60_000, divergenceMs: -1001 });
    expect(inspectBtcArchiveProbe(f.directory)).toMatchObject({ recordedState: 'failed', frameCountMatches: true });
  } finally { f.close(); }
}, 45_000);

test('wrong market metadata and operator interruption retain a failed verdict', async () => {
  const bad = fixture(), partial = fixture();
  try {
    const rejected = await bad.run({ invalidMarket: true });
    expect(rejected.errors).toContain('Expected unique active Lighter BTC perpetual market 1 metadata');
    expect(rejected.replay).toBeNull();
    expect(bad.subscriptions).toEqual([]);
    const stopped = await partial.run({ abortAtMs: 3_000 });
    expect(stopped.state).toBe('failed');
    expect(stopped.errors).toContain('Fixture interrupted');
    expect(stopped.replay!.archivedFrames).toBe(stopped.counts!.accepted);
  } finally { bad.close(); partial.close(); }
});

test('interrupted extended probe seals and reproduces the exact failed window proof', async () => {
  const f = fixture();
  try {
    const run = await f.run({ utcHours: 25, abortAtMs: 3000 });
    expect(run.state).toBe('failed');
    expect(run.replay?.continuitySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(run.errors).toContain('Requested UTC window lacked one continuous qualified archive run');
    expect(inspectBtcArchiveProbe(f.directory)).toMatchObject({ replayVerified: true, frameCountMatches: true, continuous: false,
      continuitySha256: run.replay!.continuitySha256 });
    const path = join(f.directory, 'archive-continuity.json');
    writeFileSync(path, `${readFileSync(path, 'utf8')}\n`);
    expect(() => inspectBtcArchiveProbe(f.directory)).toThrow('does not reproduce the retained extended proof');
  } finally { f.close(); }
});
