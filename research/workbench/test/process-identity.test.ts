import { test, expect } from 'bun:test';
import { hostname } from 'node:os';
import { canonicalHash } from '../src/ids';
import { executeJobCommand, JobStore } from '../src/jobs';
import { runIdFor, trialIdFor } from '../src/workflow';
import { defaultProbe, holderLiveness, isSelf, leaseStart, leaseToken, selfStart, setProcessProbeForTests } from '../src/process-identity';
import { cleanup, freshWorkspace, memory, withWorkspace } from './helpers/fixtures';

// PID-reuse hardening. A REAL live unrelated process stands in for "the PID now belongs to someone
// else": records are crafted with its PID but a different start identity (deterministic mismatch).
// Unknown liveness is injected in-process with setProcessProbeForTests. Temporary workspaces only.
const self = selfStart();
const supported = process.platform === 'linux' || process.platform === 'win32';
const otherStart = () => self!.replace(/\d+$/, '1'); // same platform/boot format, different start
const sleeper = () => Bun.spawn([process.execPath, '-e', 'await Bun.sleep(30000)'], { stdout: 'ignore', stderr: 'ignore' });
const exec = (dir: string, command: unknown) => executeJobCommand(dir, command, memory()) as Promise<any>;
const view = async (dir: string, jobId: string) => (await exec(dir, { type: 'status', jobId })).job;

/** A job recorded as running under `pid` (with or without a start identity), holding its run lease, as a crashed worker leaves it. */
async function crashedWorkerRecords(dir: string, pid: number, start: string | null) {
  const jobId = (await exec(dir, { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', seed: 7 })).job.jobId;
  await withWorkspace(dir, ws => {
    const jobs = JobStore.open(ws)!;
    try {
      const request = jobs.request(jobId), runId = runIdFor(ws.id, 'demo'), inputSha256 = canonicalHash(request.hypothesis);
      ws.ensureRun({ runId, name: 'demo', inputSha256, input: request.hypothesis, trialId: trialIdFor(runId, inputSha256) });
      const token = start ? `${crypto.randomUUID()}.${start}` : crypto.randomUUID();
      ws.store.query('INSERT INTO leases VALUES (?,?,?,?,?)').run(runId, token, hostname().slice(0, 120), pid, new Date().toISOString());
      jobs.transition(jobId, 'running', { worker: { token: crypto.randomUUID(), host: hostname().slice(0, 120), pid, ...(start ? { start } : {}) } }, { from: ['queued'] });
    } finally { jobs.close(); }
  });
  return jobId;
}

test.skipIf(!supported)('the real probe reads exact start identities: same, reused, exited and legacy records', async () => {
  if (self === null) throw new Error(`Process start identity unavailable on ${process.platform}`);
  expect(self).toMatch(process.platform === 'win32' ? /^win32:\d+$/ : /^linux:[0-9a-f-]{36}:\d+$/);
  expect(defaultProbe(process.pid)).toEqual({ state: 'running', start: self });
  const child = sleeper();
  try {
    const probe = defaultProbe(child.pid);
    expect(probe.state).toBe('running');
    const start = (probe as { start: string }).start;
    expect(holderLiveness({ pid: child.pid, start })).toBe('alive');
    expect(holderLiveness({ pid: child.pid, start: otherStart() })).toBe('pid-reused');
    expect(holderLiveness({ pid: child.pid })).toBe('alive'); // legacy: PID-only, unchanged
    child.kill(); await child.exited;
    expect(holderLiveness({ pid: child.pid, start })).toBe('dead');
  } finally { child.kill(); }
  expect(isSelf({ pid: process.pid, start: self })).toBe(true);
  expect(isSelf({ pid: process.pid, start: otherStart() })).toBe(false); // a previous holder that had our PID
  expect(isSelf({ pid: process.pid })).toBe(true); // legacy record with our PID: still treated as us
  expect(holderLiveness({ pid: process.pid, start: 'invalid' })).toBe('unknown');
  expect(leaseStart(leaseToken())).toBe(self);
  expect(leaseStart(crypto.randomUUID())).toBeNull();
}, 30000);

test.skipIf(!supported)('run lease: a reused PID is taken over; the same identity, this process, legacy live PIDs and other hosts are refused', async () => {
  const { parent, dir } = freshWorkspace(), child = sleeper();
  try {
    await withWorkspace(dir, ws => {
      const runId = runIdFor(ws.id, 'lease');
      ws.ensureRun({ runId, name: 'lease', inputSha256: canonicalHash({}), input: {}, trialId: crypto.randomUUID() });
      const live = (defaultProbe(child.pid) as { start: string }).start;
      const hold = (pid: number, token: string, host = hostname().slice(0, 120)) => { ws.store.query('DELETE FROM leases').run(); ws.store.query('INSERT INTO leases VALUES (?,?,?,?,?)').run(runId, token, host, pid, new Date().toISOString()); };
      hold(child.pid, `${crypto.randomUUID()}.${otherStart()}`);
      const taken = ws.acquireLease(runId);
      expect(taken.takenOverFrom).toMatchObject({ pid: child.pid, reason: 'pid-reused' });
      expect(leaseStart(taken.token)).toBe(self);
      for (const [name, pid, token, host] of [
        ['same live identity', child.pid, `${crypto.randomUUID()}.${live}`, undefined],
        ['legacy token, live PID', child.pid, crypto.randomUUID(), undefined],
        ['this process', process.pid, `${crypto.randomUUID()}.${self}`, undefined],
        ['legacy token, this PID', process.pid, crypto.randomUUID(), undefined],
        ['other host', child.pid, `${crypto.randomUUID()}.${otherStart()}`, 'another-host.example'],
      ] as const) {
        hold(pid, token, host);
        expect({ name, refused: (() => { try { ws.acquireLease(runId); return false; } catch (e) { return /held by another worker/.test((e as Error).message); } })() }).toEqual({ name, refused: true });
      }
      hold(process.pid, `${crypto.randomUUID()}.${otherStart()}`); // our PID, but recorded by an earlier, dead process
      expect(ws.acquireLease(runId).takenOverFrom).toMatchObject({ pid: process.pid, reason: 'pid-reused' });
    });
  } finally { child.kill(); cleanup(parent); }
}, 30000);

test.skipIf(!supported)('job snapshot + lease: a dead worker whose PID is reused by a live process reconciles, retries and completes', async () => {
  const { parent, dir } = freshWorkspace(), child = sleeper();
  try {
    const jobId = await crashedWorkerRecords(dir, child.pid, otherStart());
    expect(await view(dir, jobId)).toMatchObject({ state: 'running', effectiveState: 'interrupted-unreconciled' });
    expect((await exec(dir, { type: 'reconcile' })).interrupted).toEqual([jobId]);
    expect((await exec(dir, { type: 'retry', jobId })).job.state).toBe('queued');
    const worked = await exec(dir, { type: 'work', jobId });
    expect(worked.results).toEqual([{ jobId, state: 'succeeded' }]); // the stale lease did not defer the retry
    expect(await view(dir, jobId)).toMatchObject({ state: 'succeeded', attempt: 2, outcome: { trialStatus: 'completed' } });
    await withWorkspace(dir, ws => expect(ws.lease(runIdFor(ws.id, 'demo'))).toBeNull(), { readonly: true });
    expect((await view(dir, jobId)).events.find((e: any) => e.state === 'running' && e.attempt === 2).detail.worker.start).toBe(self);
  } finally { child.kill(); cleanup(parent); }
}, 30000);

test.skipIf(!supported)('legacy records without a start identity keep PID-only behaviour and fail closed while that PID is alive', async () => {
  const { parent, dir } = freshWorkspace(), child = sleeper();
  try {
    const jobId = await crashedWorkerRecords(dir, child.pid, null);
    expect(await view(dir, jobId)).toMatchObject({ state: 'running', effectiveState: 'running' });
    expect((await exec(dir, { type: 'reconcile' })).skippedLive).toEqual([jobId]);
    child.kill(); await child.exited;
    expect((await view(dir, jobId)).effectiveState).toBe('interrupted-unreconciled');
    expect((await exec(dir, { type: 'reconcile' })).interrupted).toEqual([jobId]);
    await exec(dir, { type: 'retry', jobId });
    expect((await exec(dir, { type: 'work', jobId })).results).toEqual([{ jobId, state: 'succeeded' }]);
  } finally { child.kill(); cleanup(parent); }
}, 30000);

test.skipIf(!supported)('unknown liveness fails closed in both layers: no reconcile, no takeover, no claim, nothing written', async () => {
  const { parent, dir } = freshWorkspace(), child = sleeper();
  const unknown = (pid: number) => pid === child.pid ? { state: 'unknown' as const, reason: 'access denied (injected)' } : defaultProbe(pid);
  try {
    const jobId = await crashedWorkerRecords(dir, child.pid, otherStart());
    child.kill(); await child.exited; // even a truly dead holder stays blocked while the probe cannot tell
    const restore = setProcessProbeForTests(unknown);
    try {
      expect(await view(dir, jobId)).toMatchObject({ state: 'running', effectiveState: 'worker-liveness-unknown' });
      expect(await exec(dir, { type: 'reconcile' })).toMatchObject({ skippedUnknown: [jobId], interrupted: [] });
      await expect(exec(dir, { type: 'retry', jobId })).rejects.toThrow('Only failed or interrupted');
      await withWorkspace(dir, ws => expect(() => ws.acquireLease(runIdFor(ws.id, 'demo'))).toThrow('liveness cannot be determined'));
      expect((await view(dir, jobId)).events.map((e: any) => e.state)).toEqual(['queued', 'running']);
    } finally { restore(); }
    // Once the probe can tell again, the dead holder is reconciled and the job recovers.
    expect((await view(dir, jobId)).effectiveState).toBe('interrupted-unreconciled');
    expect((await exec(dir, { type: 'reconcile' })).interrupted).toEqual([jobId]);
  } finally { child.kill(); cleanup(parent); }
}, 30000);

test.skipIf(!supported)('a queued job whose run lease holder has unknown liveness is deferred, never claimed', async () => {
  const { parent, dir } = freshWorkspace(), child = sleeper();
  try {
    const jobId = (await exec(dir, { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo' })).job.jobId;
    await withWorkspace(dir, ws => {
      const request = JobStore.open(ws)!; const r = request.request(jobId); request.close();
      const runId = runIdFor(ws.id, 'demo'), inputSha256 = canonicalHash(r.hypothesis);
      ws.ensureRun({ runId, name: 'demo', inputSha256, input: r.hypothesis, trialId: trialIdFor(runId, inputSha256) });
      ws.store.query('INSERT INTO leases VALUES (?,?,?,?,?)').run(runId, `${crypto.randomUUID()}.${otherStart()}`, hostname().slice(0, 120), child.pid, new Date().toISOString());
    });
    const restore = setProcessProbeForTests(pid => pid === child.pid ? { state: 'unknown', reason: 'injected' } : defaultProbe(pid));
    try {
      expect((await exec(dir, { type: 'work', jobId })).results).toMatchObject([{ jobId, deferred: true }]);
      await expect(exec(dir, { type: 'cancel', jobId })).rejects.toThrow('held by a live worker outside this job');
      expect((await view(dir, jobId)).state).toBe('queued');
    } finally { restore(); }
    expect((await exec(dir, { type: 'work', jobId })).results).toEqual([{ jobId, state: 'succeeded' }]); // reused PID: taken over
  } finally { child.kill(); cleanup(parent); }
}, 30000);
