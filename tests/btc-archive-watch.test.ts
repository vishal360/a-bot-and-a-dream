import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { assessBtcArchiveHeartbeat, readBtcArchiveWatchStatus } from '../scripts/watch-btc-archive';

const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const heartbeat = { schema: 'algory-btc-archive-probe-v1', scope: 'Lighter public BTC perpetual market 1', state: 'recording',
  automationAuthorized: false, executionEnabled: false, venueFundingVerified: false, healthy: true, startedAt: iso(now - 100_000), updatedAt: iso(now - 4000),
  counts: { accepted: 42, disconnects: 1, stale: 1, gaps: 0, recordingFailures: 0 }, targetStartMs: null, targetEndMs: null };

test('watchdog distinguishes current, degraded and stale heartbeats, independent of accumulated reconnects', () => {
  expect(assessBtcArchiveHeartbeat(heartbeat, now)).toMatchObject({ state: 'healthy', heartbeatAgeMs: 4000, counts: { stale: 1 } });
  expect(assessBtcArchiveHeartbeat({ ...heartbeat, healthy: false }, now).state).toBe('degraded');
  expect(assessBtcArchiveHeartbeat({ ...heartbeat, counts: { ...heartbeat.counts, recordingFailures: 1 } }, now).state).toBe('degraded');
  expect(assessBtcArchiveHeartbeat({ ...heartbeat, updatedAt: iso(now - 45_001) }, now).state).toBe('stale');
  expect(assessBtcArchiveHeartbeat({ ...heartbeat, updatedAt: iso(now + 5001) }, now).state).toBe('invalid');
  expect(assessBtcArchiveHeartbeat({ ...heartbeat, executionEnabled: true }, now).state).toBe('invalid');
  const { targetStartMs: _start, targetEndMs: _end, ...starting } = heartbeat;
  expect(assessBtcArchiveHeartbeat({ ...starting, state: 'starting', startedAt: iso(now - 59_000) }, now).state).toBe('starting');
  expect(assessBtcArchiveHeartbeat({ ...starting, state: 'starting' }, now).state).toBe('stale');
});

test('long disk verification has a separate bounded state and grants no pass', () => {
  const phase = { ...heartbeat, startedAt: iso(now - 3600_000), state: 'verifying', updatedAt: iso(now - 600_000) };
  expect(assessBtcArchiveHeartbeat(phase, now)).toMatchObject({ state: 'verifying', diskReplayVerified: false });
  expect(assessBtcArchiveHeartbeat({ ...phase, updatedAt: iso(now - 1_800_001) }, now)).toMatchObject({
    state: 'stale', reason: 'recorder did not finalize within the archive audit budget', diskReplayVerified: false,
  });
  expect(assessBtcArchiveHeartbeat({ ...phase, updatedAt: iso(now + 5001) }, now).state).toBe('invalid');
});

test('one-shot and follow modes report a terminal failure and preserve their output outside the recording directory', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-watch-'));
  const runId = '32b95134-1956-4b96-a775-5bca55697997';
  const recorder = join(root, runId), output = join(root, 'watch'), status = join(recorder, 'status.json');
  mkdirSync(recorder);
  try {
    expect(readBtcArchiveWatchStatus(recorder, now).state).toBe('missing');
    writeFileSync(status, JSON.stringify({ ...heartbeat, state: 'verified', finishedAt: iso(now) }));
    expect(readBtcArchiveWatchStatus(recorder, now)).toMatchObject({ state: 'unverified-final', diskReplayVerified: false });
    const failure = JSON.stringify({ ...heartbeat, state: 'failed', finishedAt: iso(now), errors: ['fixture recording failed'] });
    writeFileSync(status, failure);
    const launch = (extra: string[]) => Bun.spawnSync([process.execPath, resolve('scripts/watch-btc-archive.ts'), recorder, ...extra], { stderr: 'pipe', stdout: 'pipe', timeout: 10_000 });
    const read = launch([]);
    expect(read.exitCode).toBe(1);
    expect(JSON.parse(read.stdout.toString())).toMatchObject({ runId, state: 'failed', ordersAuthorized: false, executionQualified: false });
    expect(launch(['--follow', output, '1']).exitCode).toBe(1);
    expect(JSON.parse(readFileSync(join(output, 'current.json'), 'utf8'))).toMatchObject({ runId, state: 'failed', reason: 'fixture recording failed', watching: false });
    expect(JSON.parse(readFileSync(join(output, 'events.jsonl'), 'utf8'))).toMatchObject({ state: 'failed', stopReason: 'recorder-finalized' });
    expect(launch(['--follow', output, '1']).exitCode).toBe(2);
    expect(launch(['--follow', join(recorder, 'unsafe'), '1']).exitCode).toBe(2);
    expect(existsSync(join(recorder, 'unsafe'))).toBe(false);
    expect(readFileSync(status, 'utf8')).toBe(failure);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
