/** Independent, local-only watchdog for one public BTC archive probe. */
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, writeSync, fsyncSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { assertOutsideRoot } from '../src/archive-audit';
import { atomicWrite } from '../src/backup-verification';
import { assertSafePath } from '../src/path-safety';
import { inspectBtcArchiveProbe } from './inspect-btc-archive-probe';

const MAX_BYTES = 64 * 1024;
const MAX_VERIFICATION_AGE_MS = 30 * 60_000;
const states = ['starting', 'recording', 'verifying', 'verified', 'failed'] as const;
type RecorderState = typeof states[number];
type WatchState = 'starting' | 'healthy' | 'degraded' | 'verifying' | 'stale' | 'missing' | 'invalid' | 'failed' | 'verified' | 'unverified-final';
type Counters = { accepted: number; disconnects: number; stale: number; gaps: number; recordingFailures: number };
type Check = { state: WatchState; recorderState: RecorderState | null; checkedAt: string; heartbeatAt: string | null;
  heartbeatAgeMs: number | null; targetStartMs: number | null; targetEndMs: number | null; counts: Counters | null;
  reason: string; sourceSha256: string | null; diskReplayVerified: boolean };
const keys = ['accepted', 'disconnects', 'stale', 'gaps', 'recordingFailures'] as const;
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const utc = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

function empty(now: number): Check {
  return { state: 'invalid', recorderState: null, checkedAt: new Date(now).toISOString(), heartbeatAt: null, heartbeatAgeMs: null,
    targetStartMs: null, targetEndMs: null, counts: null, reason: 'invalid status record', sourceSha256: null, diskReplayVerified: false };
}

export function assessBtcArchiveHeartbeat(raw: unknown, now: number): Check {
  const check = empty(now);
  const s = raw as Record<string, unknown> | null;
  const state = s?.state as RecorderState;
  if (!s || s.schema !== 'algory-btc-archive-probe-v1' || s.scope !== 'Lighter public BTC perpetual market 1' || !states.includes(state) ||
      s.automationAuthorized !== false || s.executionEnabled !== false || s.venueFundingVerified !== false) return check;
  const terminal = state === 'verified' || state === 'failed';
  const heartbeatAt = terminal ? s.finishedAt : state === 'starting' ? s.startedAt : s.updatedAt;
  if (!utc(heartbeatAt) || !utc(s.startedAt) || heartbeatAt < s.startedAt) return check;
  const age = now - Date.parse(heartbeatAt);
  if (age < -5000) return { ...check, reason: 'heartbeat is ahead of the watchdog clock' };
  const bounds = { targetStartMs: s.targetStartMs, targetEndMs: s.targetEndMs };
  if (!(state === 'starting' && Object.values(bounds).every(value => value === undefined)) &&
      !(bounds.targetStartMs === null && bounds.targetEndMs === null) &&
      !(natural(bounds.targetStartMs) && natural(bounds.targetEndMs) && bounds.targetEndMs > bounds.targetStartMs && bounds.targetEndMs <= 8.64e15)) return check;
  const counts = s.counts as Record<string, unknown> | null;
  const sampled = counts && keys.every(key => natural(counts[key])) ? Object.fromEntries(keys.map(key => [key, counts[key]])) as Counters : null;
  if (state === 'recording' && (!sampled || typeof s.healthy !== 'boolean')) return check;
  const base = { ...check, recorderState: state, heartbeatAt, heartbeatAgeMs: Math.max(0, age), counts: sampled,
    targetStartMs: bounds.targetStartMs as number | null ?? null, targetEndMs: bounds.targetEndMs as number | null ?? null };
  if (state === 'failed') return { ...base, state: 'failed', reason: Array.isArray(s.errors) && typeof s.errors[0] === 'string' ? s.errors[0].slice(0, 400) : 'recorder reported failure' };
  if (state === 'verified') return { ...base, state: 'unverified-final', reason: 'final status requires independent disk replay' };
  if (state === 'verifying') return age <= MAX_VERIFICATION_AGE_MS
    ? { ...base, state, reason: 'recorder is auditing the retained archive' }
    : { ...base, state: 'stale', reason: 'recorder did not finalize within the archive audit budget' };
  if (age > (state === 'starting' ? 60_000 : 45_000)) return { ...base, state: 'stale', reason: 'recorder heartbeat deadline exceeded' };
  if (state === 'starting') return { ...base, state, reason: 'waiting for the first recording sample' };
  return s.healthy && sampled!.recordingFailures === 0 ? { ...base, state: 'healthy', reason: 'recording heartbeat is current' } :
    { ...base, state: 'degraded', reason: 'current sample reports degraded feed or recording' };
}

export function readBtcArchiveWatchStatus(directory: string, now = Date.now()): Check {
  const root = assertSafePath(resolve(directory));
  let bytes: Buffer;
  try {
    const file = assertSafePath(join(root, 'status.json'), root);
    if (!lstatSync(file).isFile()) throw new Error('invalid status file');
    const fd = openSync(file, constants.O_RDONLY);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('invalid status file');
      const buffer = Buffer.alloc(stat.size + 1);
      let total = 0;
      while (total < buffer.length) {
        const read = readSync(fd, buffer, total, buffer.length - total, null);
        if (!read) break;
        total += read;
      }
      if (total !== stat.size) throw new Error('status file changed during read');
      bytes = buffer.subarray(0, total);
    } finally { closeSync(fd); }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { ...empty(now), state: 'missing', reason: 'no recorder heartbeat exists' } : empty(now);
  }
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return empty(now); }
  const check = assessBtcArchiveHeartbeat(raw, now);
  check.sourceSha256 = createHash('sha256').update(bytes).digest('hex');
  if (check.state === 'unverified-final' || check.state === 'failed') {
    try {
      const proof = inspectBtcArchiveProbe(root, check.sourceSha256);
      check.diskReplayVerified = proof.frameCountMatches;
      if (check.state === 'unverified-final' && check.diskReplayVerified && proof.recordedState === 'verified') {
        check.state = 'verified';
        check.reason = 'final recorder status and accepted frames reproduced from disk';
      }
    } catch { /* Keep the original failure or the unverified final state. */ }
  }
  return check;
}

const usage = 'Usage: bun scripts/watch-btc-archive.ts <run-directory> [--follow <new-output-directory> <max-minutes>]';
const signalEnvelope = (check: Check, directory: string) => {
  const name = basename(resolve(directory));
  const runId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(name) ? name : null;
  return { schema: 'algory-btc-archive-watch-v1', runId, ...check, ordersAuthorized: false, executionQualified: false };
};
const exitFor = (state: WatchState) => ['healthy', 'starting', 'verifying', 'verified'].includes(state) ? 0 : state === 'failed' ? 1 : 2;

if (import.meta.main) {
  try {
    const [runArg, flag, output, cap, ...extra] = Bun.argv.slice(2);
    if (runArg === '--help' && !flag) console.log(usage);
    else if (!runArg || runArg.startsWith('--') || (flag !== undefined && (flag !== '--follow' || !output || !/^\d{1,4}$/.test(cap ?? '') || Number(cap) < 1 || Number(cap) > 4500 || extra.length))) throw new Error(usage);
    else if (!flag) {
      const check = readBtcArchiveWatchStatus(runArg);
      console.log(JSON.stringify(signalEnvelope(check, runArg), null, 2));
      process.exitCode = exitFor(check.state);
    } else {
      const run = assertSafePath(resolve(runArg)), root = assertSafePath(resolve(output));
      assertOutsideRoot(root, run);
      mkdirSync(root);
      const events = openSync(join(root, 'events.jsonl'), 'ax');
      const deadline = performance.now() + Number(cap) * 60_000;
      let previous: WatchState | null = null;
      try {
        for (;;) {
          const result = signalEnvelope(readBtcArchiveWatchStatus(run), run);
          const terminal = ['failed', 'verified', 'unverified-final'].includes(result.state);
          const timedOut = performance.now() >= deadline;
          const status = { ...result, watching: !terminal && !timedOut, stopReason: terminal ? 'recorder-finalized' : timedOut ? 'watch-budget-ended' : null };
          atomicWrite(join(root, 'current.json'), `${JSON.stringify(status, null, 2)}\n`);
          if (status.state !== previous || !status.watching) {
            writeSync(events, `${JSON.stringify(status)}\n`);
            fsyncSync(events);
            console.log(`${status.checkedAt} ${status.state} · ${status.reason}`);
            previous = status.state;
          }
          if (!status.watching) { process.exitCode = timedOut && !terminal ? 2 : exitFor(status.state); break; }
          await Bun.sleep(5000);
        }
      } finally { closeSync(events); }
    }
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
}
