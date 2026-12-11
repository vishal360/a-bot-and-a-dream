import { test, expect } from 'bun:test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { sqliteSaverAvailable } from '../src/checkpointer';
import { JOB_TRANSITIONS, JobStore, executeJobCommand, runEvidence } from '../src/jobs';
import { WORKBENCH, cleanup, count, freshWorkspace, memory, tamperStore, withWorkspace } from './helpers/fixtures';

// Durable cancellation and reconcile windows. Temporary workspaces only; MemorySaver is the
// injected test checkpointer; child processes run the real job code and hold or crash at
// workflow points (CrashPoint) or job points (cancel-after-intent, cancel-after-seal, after-run,
// before-cancel-finalize).
const CHILD_OP = join(WORKBENCH, 'test', 'helpers', 'child-op.ts');
const exec = (dir: string, command: unknown, options = memory()) => executeJobCommand(dir, command, options) as Promise<any>;
const submit = async (dir: string, run = 'demo', seed = 7) => (await exec(dir, { type: 'submit', run, hypothesis: 'synthetic-drift-demo', seed })).job;
const view = async (dir: string, jobId: string) => (await exec(dir, { type: 'status', jobId })).job;
type Op = { command: 'work' | 'cancel' | 'retry'; jobId?: string; actions?: Record<string, 'hold' | 'crash'>; release?: string; mode?: 'sqlite' };
function op(dir: string, spec: Op) {
  const child = Bun.spawn([process.execPath, CHILD_OP, dir, JSON.stringify({ actions: {}, ...spec })], { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
  const state = { text: '' };
  const ended = (async () => {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        state.text += decoder.decode(value, { stream: true });
      }
      state.text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  })();
  void new Response(child.stderr).text();
  return {
    child, pid: child.pid,
    ready: async (point: string) => { const deadline = Date.now() + 15000; while (!state.text.includes(`READY ${point}`)) { if (Date.now() > deadline) throw new Error(`no READY ${point}: ${state.text}`); await Bun.sleep(10); } },
    done: async () => {
      const exitCode = await child.exited;
      await ended;
      const lines = state.text.split('\n');
      const line = lines.find(l => l.startsWith('RESULT '));
      const refused = lines.find(l => l.startsWith('REFUSED '));
      // Windows does not report a Unix signal code for a terminated process.
      const crashed = exitCode !== 0 && !line && !refused && lines.some(l => l.startsWith('CRASH '));
      return { result: line ? JSON.parse(line.slice(7)) : null, refused: refused?.slice(8) ?? null, crashed };
    },
  };
}
function evidenceFor(dir: string, jobId: string) {
  return withWorkspace(dir, ws => {
    const jobs = JobStore.open(ws, { readonly: true })!;
    try { return runEvidence(ws, jobs.request(jobId)); }
    finally { jobs.close(); }
  }, { readonly: true });
}
const trialStatus = (dir: string) => withWorkspace(dir, ws => { const run = ws.run('demo'); if (!run) return 'not-admitted'; try { return ws.registry.get(run.trialId).status; } catch { return 'not-admitted'; } }, { readonly: true });
const kinds = (dir: string) => withWorkspace(dir, ws => (ws.store.query('SELECT kind FROM artifacts ORDER BY rowid').all() as { kind: string }[]).map(r => r.kind), { readonly: true });
const groups = (dir: string) => withWorkspace(dir, ws => count(ws.registry.db, 'trial_groups'), { readonly: true });
const states = (job: any) => job.events.map((e: any) => e.state);
/** An interrupted job whose admitted trial is still open (worker SIGKILLed after admission, then reconciled). */
async function interruptedAfterAdmission(dir: string, maxAttempts?: number) {
  const job = (await exec(dir, { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', seed: 7,
    ...(maxAttempts !== undefined && { maxAttempts }) })).job;
  expect((await op(dir, { command: 'work', jobId: job.jobId, actions: { 'after-admission': 'crash' } }).done()).crashed).toBe(true);
  expect((await exec(dir, { type: 'reconcile' })).interrupted).toEqual([job.jobId]);
  expect(await trialStatus(dir)).toBe('started');
  return job;
}

test('every cancellation passes through a recorded intent; the transition table has no direct path to cancelled', () => {
  for (const [from, to] of Object.entries(JOB_TRANSITIONS)) if (from !== 'cancel-requested') expect({ from, direct: to.includes('cancelled') }).toEqual({ from, direct: false });
  for (const from of ['queued', 'failed', 'interrupted', 'running'] as const) expect(JOB_TRANSITIONS[from]).toContain('cancel-requested');
});

test('the cancellation intent wins atomically against a worker claim; a claim that won first turns the cancel cooperative', async () => {
  let { parent, dir } = freshWorkspace();
  const release = join(parent, 'release');
  try {
    const job = await submit(dir);
    const canceller = op(dir, { command: 'cancel', jobId: job.jobId, actions: { 'cancel-after-intent': 'hold' }, release });
    await canceller.ready('cancel-after-intent');
    // Intent recorded, nothing sealed yet: a worker can no longer claim the job.
    expect(await view(dir, job.jobId)).toMatchObject({ state: 'cancel-requested', effectiveState: 'cancel-requested', worker: { pid: canceller.pid } });
    expect((await exec(dir, { type: 'work' })).results).toEqual([]);
    await expect(exec(dir, { type: 'work', jobId: job.jobId })).rejects.toThrow('not queued');
    writeFileSync(release, '');
    expect((await canceller.done()).result.job).toMatchObject({ state: 'cancelled', outcome: { boundary: 'queued', mode: 'finalize', trialStatus: 'not-admitted' } });
    expect(states(await view(dir, job.jobId))).toEqual(['queued', 'cancel-requested', 'cancelled']);
    expect(await groups(dir)).toBe(0);
  } finally { cleanup(parent); }
  ({ parent, dir } = freshWorkspace());
  const release2 = join(parent, 'release');
  try {
    const job = await submit(dir);
    const worker = op(dir, { command: 'work', jobId: job.jobId, actions: { 'after-proposal-artifact': 'hold' }, release: release2 });
    await worker.ready('after-proposal-artifact');
    const c = await exec(dir, { type: 'cancel', jobId: job.jobId });
    expect(c).toMatchObject({ changed: true, job: { state: 'cancel-requested' } });
    expect(c.job.events.at(-1).detail).toMatchObject({ mode: 'cooperative', worker: { pid: worker.pid } });
    writeFileSync(release2, '');
    await worker.done();
    expect(await view(dir, job.jobId)).toMatchObject({ state: 'cancelled', outcome: { boundary: 'after-proposal-artifact', mode: 'cooperative' } });
  } finally { cleanup(parent); }
}, 30000);

test('the cancellation intent wins atomically against a retry, and finalization seals the open trial', async () => {
  const { parent, dir } = freshWorkspace(), release = join(parent, 'release');
  try {
    const job = await interruptedAfterAdmission(dir);
    const canceller = op(dir, { command: 'cancel', jobId: job.jobId, actions: { 'cancel-after-intent': 'hold' }, release });
    await canceller.ready('cancel-after-intent');
    await expect(exec(dir, { type: 'retry', jobId: job.jobId })).rejects.toThrow('Only failed or interrupted');
    expect(await trialStatus(dir)).toBe('started'); // nothing sealed before the intent was durable and the race decided
    writeFileSync(release, '');
    expect((await canceller.done()).result.job).toMatchObject({ state: 'cancelled', outcome: { boundary: 'after-interruption', sealed: true, trialStatus: 'cancelled', durablePhase: 'admitted' } });
    expect(await trialStatus(dir)).toBe('cancelled');
    expect(states(await view(dir, job.jobId))).toEqual(['queued', 'running', 'interrupted', 'cancel-requested', 'cancelled']);
  } finally { cleanup(parent); }
}, 30000);

test('a stale reconciler cannot settle a newer attempt with the same running state', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = await submit(dir);
    await withWorkspace(dir, ws => {
      const store = JobStore.open(ws)!;
      try {
        const first = store.transition(job.jobId, 'running', {});
        store.transition(job.jobId, 'interrupted', {});
        store.transition(job.jobId, 'queued', {}, { attempt: 2 });
        const second = store.transition(job.jobId, 'running', {});
        expect(() => store.transition(job.jobId, 'interrupted', {}, {
          from: ['running'], expectedSeq: first.seq,
        })).toThrow('changed since it was read');
        expect(store.view(job.jobId)).toMatchObject({ state: 'running', attempt: 2 });
        expect(store.view(job.jobId)?.events.at(-1)?.seq).toBe(second.seq);
      } finally { store.close(); }
    });
  } finally { cleanup(parent); }
});

test('a canceller that dies after recording its intent (before sealing) is finished by reconcile', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = await interruptedAfterAdmission(dir);
    const canceller = op(dir, { command: 'cancel', jobId: job.jobId, actions: { 'cancel-after-intent': 'crash' } });
    expect((await canceller.done()).crashed).toBe(true);
    expect(await view(dir, job.jobId)).toMatchObject({ state: 'cancel-requested', effectiveState: 'interrupted-unreconciled' });
    expect(await trialStatus(dir)).toBe('started');
    expect((await exec(dir, { type: 'work' })).results).toEqual([]); // reconcile inside work finishes it; nothing is claimed
    const v = await view(dir, job.jobId);
    expect(v).toMatchObject({ state: 'cancelled', outcome: { boundary: 'after-interruption', sealed: true, trialStatus: 'cancelled', finalizedBy: 'reconcile', deadCanceller: { pid: canceller.pid } } });
    expect(await trialStatus(dir)).toBe('cancelled');
    await expect(exec(dir, { type: 'retry', jobId: job.jobId })).rejects.toThrow('Only failed or interrupted');
  } finally { cleanup(parent); }
}, 30000);

test('a canceller that dies after sealing the trial (before recording cancelled) is finished by a repeated cancel', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = await interruptedAfterAdmission(dir);
    expect((await op(dir, { command: 'cancel', jobId: job.jobId, actions: { 'cancel-after-seal': 'crash' } }).done()).crashed).toBe(true);
    expect(await trialStatus(dir)).toBe('cancelled');
    expect(await view(dir, job.jobId)).toMatchObject({ state: 'cancel-requested' }); // intent is durable; a sealed trial is never orphaned
    const again = await exec(dir, { type: 'cancel', jobId: job.jobId });
    expect(again).toMatchObject({ changed: true, job: { state: 'cancelled', outcome: { sealed: false, trialStatus: 'cancelled', finalizedBy: 'repeated-cancel' } } });
    expect(await exec(dir, { type: 'cancel', jobId: job.jobId })).toMatchObject({ changed: false, note: 'Already cancelled.' });
    expect(await groups(dir)).toBe(1);
  } finally { cleanup(parent); }
}, 30000);

test('finalization never stops a live run: with the run lease held it stays pending, then completes once the holder is gone', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = await interruptedAfterAdmission(dir);
    let runId = '', token = '';
    const holder = { hooks: { at: async (point: string) => {
      if (point !== 'cancel-after-intent') return;
      await withWorkspace(dir, ws => { runId = ws.run('demo')!.runId; token = ws.acquireLease(runId).token; }); // a live run appears after the pre-check
    } } };
    const pending = await executeJobCommand(dir, { type: 'cancel', jobId: job.jobId }, { ...memory(), ...holder }) as any;
    expect(pending).toMatchObject({ job: { state: 'cancel-requested' } });
    expect(pending.note).toContain('That run was not stopped');
    expect(await trialStatus(dir)).toBe('started');
    await withWorkspace(dir, ws => { expect(ws.lease(runId)).toMatchObject({ pid: process.pid }); ws.releaseLease(runId, token); });
    expect((await exec(dir, { type: 'cancel', jobId: job.jobId })).job).toMatchObject({ state: 'cancelled', outcome: { sealed: true } });
  } finally { cleanup(parent); }
}, 30000);

test('a worker that dies after durable completion is reconciled to succeeded from completion evidence, not interrupted', async () => {
  for (const point of ['after-run', 'after-review-artifact']) {
    const { parent, dir } = freshWorkspace();
    try {
      const job = await submit(dir);
      const w = op(dir, { command: 'work', jobId: job.jobId, actions: { [point]: 'crash' } });
      expect((await w.done()).crashed).toBe(true);
      expect(await view(dir, job.jobId)).toMatchObject({ state: 'running', effectiveState: 'interrupted-unreconciled' });
      expect(await evidenceFor(dir, job.jobId)).toMatchObject({ phase: 'reviewed', complete: true });
      expect((await exec(dir, { type: 'reconcile' })).succeeded).toEqual([job.jobId]);
      const v = await view(dir, job.jobId);
      expect({ point, v: v.state, recoveredBy: v.outcome.recoveredBy, lateCancel: v.outcome.lateCancel ?? false }).toEqual({ point, v: 'succeeded', recoveredBy: 'reconcile', lateCancel: false });
      expect(v.outcome).toMatchObject({ deadWorker: { pid: w.pid }, runStatus: 'completed', trialStatus: 'completed', reviewVerdict: 'fixture-consistent' });
      expect(v.attempt).toBe(1);
      expect((await exec(dir, { type: 'work' })).results).toEqual([]);
      expect(await groups(dir)).toBe(1); expect(await kinds(dir)).toHaveLength(3);
    } finally { cleanup(parent); }
  }
}, 30000);

test('reconcile distinguishes a lost cancellation race (late: succeeded) from a cancellation the worker took (cancelled)', async () => {
  const cases: [string, Record<string, 'hold' | 'crash'>, string, Record<string, unknown>, string, string[]][] = [
    // [name, actions, final state, outcome, trial, artifacts]
    ['late: cancel after the last boundary, worker died after completing', { 'after-review-artifact': 'hold', 'after-run': 'crash' }, 'succeeded',
      { lateCancel: true, recoveredBy: 'reconcile' }, 'completed', ['research-proposal', 'backtest-result', 'review']],
    ['took cancel after scoring, died before recording it', { 'after-backtest-artifact': 'hold', 'before-cancel-finalize': 'crash' }, 'cancelled',
      { boundary: 'worker-exited', durablePhase: 'scored', trialStatus: 'completed', sealed: false }, 'completed', ['research-proposal', 'backtest-result']],
    ['took cancel after admission, died before sealing', { 'after-admission': 'hold', 'before-cancel-finalize': 'crash' }, 'cancelled',
      { boundary: 'worker-exited', durablePhase: 'admitted', trialStatus: 'cancelled', sealed: true }, 'cancelled', ['research-proposal']],
  ];
  for (const [name, actions, state, outcome, trial, artifacts] of cases) {
    const { parent, dir } = freshWorkspace(), release = join(parent, 'release');
    try {
      const job = await submit(dir);
      const held = Object.entries(actions).find(([, a]) => a === 'hold')![0];
      const w = op(dir, { command: 'work', jobId: job.jobId, actions, release });
      await w.ready(held);
      expect((await exec(dir, { type: 'cancel', jobId: job.jobId })).job.state).toBe('cancel-requested');
      writeFileSync(release, '');
      expect({ name, crashed: (await w.done()).crashed }).toEqual({ name, crashed: true });
      expect(await view(dir, job.jobId)).toMatchObject({ state: 'cancel-requested', effectiveState: 'interrupted-unreconciled' });
      await exec(dir, { type: 'reconcile' });
      const v = await view(dir, job.jobId);
      expect({ name, state: v.state }).toEqual({ name, state });
      expect(v.outcome).toMatchObject(outcome);
      expect({ name, trial: await trialStatus(dir), artifacts: await kinds(dir) }).toEqual({ name, trial, artifacts });
    } finally { cleanup(parent); }
  }
}, 60000);

test('reconcile never treats tampered or forged completion evidence as success', async () => {
  for (const variant of ['digest-mismatch', 'forged-review'] as const) {
    const { parent, dir } = freshWorkspace();
    try {
      const job = await submit(dir);
      expect((await op(dir, { command: 'work', jobId: job.jobId, actions: { 'after-run': 'crash' } }).done()).crashed).toBe(true);
      if (variant === 'digest-mismatch') tamperStore(dir, "UPDATE artifacts SET body='{\"kind\":\"review\"}' WHERE kind='review'");
      else {
        const body = JSON.stringify({ kind: 'review', verdict: 'fixture-consistent', approval: false, checks: [{ check: 'x', passed: true }], evidence: [] });
        tamperStore(dir, "UPDATE artifacts SET body=?, sha256=?, bytes=? WHERE kind='review'", [body, new Bun.CryptoHasher('sha256').update(body).digest('hex'), Buffer.byteLength(body)]);
      }
      const r = await exec(dir, { type: 'reconcile' });
      const v = await view(dir, job.jobId).catch(() => null);
      if (variant === 'digest-mismatch') { expect(r.errors.map((e: any) => e.jobId)).toEqual([job.jobId]); expect(r.succeeded).toEqual([]); }
      else { expect(r.interrupted).toEqual([job.jobId]); expect(v).toMatchObject({ state: 'interrupted' }); }
      expect(r.succeeded).toEqual([]);
    } finally { cleanup(parent); }
  }
}, 30000);

test.skipIf(!sqliteSaverAvailable())('SqliteSaver recovers a completed job after a late cancel and worker exit', async () => {
  const { parent, dir } = freshWorkspace();
  const release = join(parent, 'release');
  try {
    const job = await submit(dir);
    const worker = op(dir, { command: 'work', jobId: job.jobId, mode: 'sqlite', release,
      actions: { 'after-review-artifact': 'hold', 'after-run': 'crash' } });
    await worker.ready('after-review-artifact');
    expect((await exec(dir, { type: 'cancel', jobId: job.jobId })).job.state).toBe('cancel-requested');
    writeFileSync(release, '');
    expect((await worker.done()).crashed).toBe(true);
    const result = await executeJobCommand(dir, { type: 'reconcile' });
    expect(result).toMatchObject({ succeeded: [job.jobId], pending: [], errors: [] });
    expect(await view(dir, job.jobId)).toMatchObject({ state: 'succeeded', attempt: 1, outcome: { lateCancel: true, recoveredBy: 'reconcile' } });
    expect(await groups(dir)).toBe(1);
    expect(await kinds(dir)).toHaveLength(3);
  } finally { cleanup(parent); }
}, 30000);

test('racing a worker and a canceller on fresh jobs always ends in one truthful settled state', async () => {
  for (let i = 0; i < 6; i++) {
    const { parent, dir } = freshWorkspace();
    try {
      const job = await submit(dir);
      const [w, c] = [op(dir, { command: 'work', jobId: job.jobId }), op(dir, { command: 'cancel', jobId: job.jobId })];
      await Promise.all([w.done(), c.done()]);
      await exec(dir, { type: 'reconcile' });
      const v = await view(dir, job.jobId), trial = await trialStatus(dir);
      const evidence = await evidenceFor(dir, job.jobId);
      expect(['succeeded', 'cancelled']).toContain(v.state);
      if (v.state === 'succeeded') expect(evidence.complete).toBe(true);
      else expect((v.outcome.trialStatus ?? 'not-admitted')).toBe(trial);
      expect(['not-admitted', 'cancelled', 'completed']).toContain(trial);
      const events = states(v), intent = v.events.findIndex((e: any) => e.state === 'cancel-requested' && e.detail.mode === 'finalize');
      expect(events.filter((s: string) => s === 'running').length).toBeLessThanOrEqual(1);
      if (intent >= 0) expect(events.slice(intent)).not.toContain('running'); // a finalize intent is never followed by a claim
      expect(await groups(dir)).toBeLessThanOrEqual(1);
    } finally { cleanup(parent); }
  }
}, 90000);


test('two retry processes racing for the last attempt append one queue event for the original trial', async () => {
  const { parent, dir } = freshWorkspace();
  const release = join(parent, 'release');
  try {
    const { jobId } = await interruptedAfterAdmission(dir, 2);
    const before = await view(dir, jobId);
    const registry = () => withWorkspace(dir, ws => ws.registry.list(), { readonly: true });
    const original = await registry();
    expect(original).toHaveLength(1);
    expect(before).toMatchObject({ state: 'interrupted', attempt: 1, outcome: { trialId: original[0].id } });
    const expectedSeq = before.events.at(-1).seq;
    const contender = () => op(dir, { command: 'retry', jobId, actions: { 'before-retry-append': 'hold' }, release });
    const racers = [contender(), contender()];
    let replies;
    try {
      expect(racers[0].pid).not.toBe(racers[1].pid);
      await Promise.all(racers.map(r => r.ready(`before-retry-append:${expectedSeq}:2`)));
      expect(await view(dir, jobId)).toEqual(before);
      writeFileSync(release, '', { flag: 'wx' });
      replies = await Promise.all(racers.map(r => r.done()));
    } finally {
      for (const r of racers) if (r.child.exitCode === null) r.child.kill();
      await Promise.all(racers.map(r => r.child.exited));
    }
    const winners = replies.filter(r => r.result);
    expect(winners).toHaveLength(1);
    expect(winners[0].result.job).toMatchObject({ jobId, state: 'queued', attempt: 2 });
    expect(replies.map(r => r.refused).filter(Boolean)).toEqual([
      `Job ${jobId} changed since it was read; refusing the transition to queued`,
    ]);
    const after = await view(dir, jobId);
    expect(after.events.slice(0, -1)).toEqual(before.events);
    expect(after.events.at(-1)).toMatchObject({ state: 'queued', attempt: 2, detail: { reason: 'retry', previousAttempt: 1 } });
    expect(await registry()).toEqual(original);
  } finally { cleanup(parent); }
}, 60000);
