import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, cpSync, existsSync, linkSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ResearchTrials } from '../../../src/research-trials';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson, sha256 } from '../src/ids';
import { researcherStub, STUB_STRATEGY_ID } from '../src/agents';
import { STORE_FILES, Workspace } from '../src/workspace';
import { runIdFor, trialIdFor } from '../src/workflow';
import { sqliteSaverAvailable } from '../src/checkpointer';
import { JOB_REQUEST_VERSION, JOB_TRANSITIONS, JobStore, executeJobCommand, identitiesFor, parseJobCommand, type JobState } from '../src/jobs';
import { closedFilePins, readClosedJob } from './helpers/closed-job';
import { inspectPortfolioHandoff } from './helpers/portfolio-handoff';
import { WORKBENCH, snapshot, cleanup, count, freshWorkspace, memory, spawnChild, tamperStore, waitFor, withWorkspace } from './helpers/fixtures';

// Isolation: temporary workspaces only; MemorySaver is injected as the test checkpointer (the
// SqliteSaver job path is in the skipIf block at the end). Child processes run the real worker.
const CHILD_JOB = join(WORKBENCH, 'test', 'helpers', 'child-job.ts'), JOBS_CLI = join(WORKBENCH, 'src', 'jobs-cli.ts');
const exec = (dir: string, command: unknown) => executeJobCommand(dir, command, memory());
const submit = async (dir: string, run = 'demo', seed = 7) => (await exec(dir, { type: 'submit', run, hypothesis: 'synthetic-drift-demo', seed })) as any;
const status = async (dir: string, jobId: string) => (await exec(dir, { type: 'status', jobId })) as any;
const spawnJob = (dir: string, jobId: string, point = 'none', behavior = 'none', release = '-', mode = 'memory') =>
  Bun.spawn([process.execPath, CHILD_JOB, dir, jobId, mode, point, behavior, release], { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
/** Reads a child's stdout once, in the background, so a test can wait for a line and still get it all. */
const tracked = new WeakMap<object, { text: string; ended: Promise<void> }>();
function track(child: ReturnType<typeof spawnJob>) {
  let state = tracked.get(child);
  if (!state) {
    const s = { text: '', ended: Promise.resolve() };
    s.ended = (async () => {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          s.text += decoder.decode(value, { stream: true });
        }
        s.text += decoder.decode();
      } finally {
        reader.releaseLock();
      }
    })();
    void new Response(child.stderr).text();
    tracked.set(child, s); state = s;
  }
  return state;
}
async function ready(child: ReturnType<typeof spawnJob>, text = 'READY') {
  const s = track(child), deadline = Date.now() + 15000;
  while (!s.text.includes(text)) { if (Date.now() > deadline) throw new Error(`child did not print ${text}`); await Bun.sleep(10); }
}
const done = async (child: ReturnType<typeof spawnJob>) => {
  const s = track(child);
  await child.exited; await s.ended;
  const stdout = s.text;
  const line = stdout.split('\n').find(l => l.startsWith('RESULT ')), refused = stdout.split('\n').find(l => l.startsWith('REFUSED '));
  return { result: line ? JSON.parse(line.slice(7)) : null, refused: refused?.slice(8) ?? null, pid: child.pid };
};
const jobsCli = (args: string[], stdin?: string) => {
  const out = Bun.spawnSync([process.execPath, JOBS_CLI, ...args], { cwd: WORKBENCH, stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin), stdout: 'pipe', stderr: 'pipe' });
  let json: any = null; try { json = JSON.parse(out.stdout.toString()); } catch {}
  return { exitCode: out.exitCode, json };
};
const groups = (dir: string) => withWorkspace(dir, ws => count(ws.registry.db, 'trial_groups'), { readonly: true });
const artifactKinds = (dir: string) => withWorkspace(dir, ws => (ws.store.query('SELECT kind FROM artifacts ORDER BY rowid').all() as { kind: string }[]).map(r => r.kind), { readonly: true });

test('commands are typed and bounded; unknown or oversized fields are refused', () => {
  const id = crypto.randomUUID();
  expect(parseJobCommand({ type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', seed: 3 })).toEqual({ type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', seed: 3 });
  expect(parseJobCommand({ type: 'cancel', jobId: id, reason: 'operator stop' }).type).toBe('cancel');
  for (const bad of [null, [], { type: 'delete', jobId: id }, { type: 'submit', run: 'demo' }, { type: 'submit', run: '../x', hypothesis: 'h' },
    { type: 'status', jobId: 'not-a-uuid' }, { type: 'status', jobId: id, path: '/etc/passwd' }, { type: 'cancel', jobId: id, reason: 'x'.repeat(201) },
    { type: 'cancel', jobId: id, reason: 'line\nbreak' }, { type: 'list', limit: 0 }, { type: 'list', limit: 201 }, { type: 'work', maxJobs: 21 },
    { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', seed: -1 }, { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', references: [{ id: 'a', sha256: 'x' }] },
    { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo', file: 'input.json' }])
    expect(() => parseJobCommand(bad)).toThrow();
});

test('submission is immutable and deduplicated; identities are deterministic; status and list never create the job store', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    expect(await exec(dir, { type: 'list' })).toMatchObject({ ok: true, jobs: [] });
    await expect(exec(dir, { type: 'status', jobId: crypto.randomUUID() })).rejects.toThrow('no jobs yet');
    expect(existsSync(join(dir, 'jobs.sqlite'))).toBe(false);
    const first = await submit(dir), again = await submit(dir);
    expect(first).toMatchObject({ deduplicated: false, job: { state: 'queued', attempt: 1, runName: 'demo', synthetic: true, approval: false } });
    expect(again).toMatchObject({ deduplicated: true, job: { jobId: first.job.jobId } });
    const ids = await withWorkspace(dir, ws => identitiesFor(ws.id, { version: JOB_REQUEST_VERSION, workspaceId: ws.id, run: 'demo', hypothesis: buildHypothesis({ name: 'synthetic-drift-demo', seed: 7 }) }));
    expect(ids.jobId).toBe(first.job.jobId); expect(ids.requestSha256).toBe(first.job.requestSha256);
    await expect(submit(dir, 'demo', 8)).rejects.toThrow('different request');
    await expect(exec(dir, { type: 'submit', run: 'other', hypothesis: 'not-a-hypothesis' })).rejects.toThrow('Unknown synthetic hypothesis');
    await withWorkspace(dir, ws => {
      const jobs = JobStore.open(ws)!;
      try {
        expect(() => jobs.db.query("UPDATE job_requests SET run_name='x'").run()).toThrow('append-only');
        expect(() => jobs.db.query('DELETE FROM job_events').run()).toThrow('append-only');
      } finally { jobs.close(); }
    });
  } finally { cleanup(parent); }
});

for (const command of [{ type: 'list' }, { type: 'submit', run: 'demo', hypothesis: 'synthetic-drift-demo' }]) {
  test(`the job store is never adopted: ${command.type} refuses a preexisting zero-byte jobs.sqlite unchanged`, async () => {
    const { parent, dir } = freshWorkspace();
    try {
      const store = join(dir, 'jobs.sqlite');
      writeFileSync(store, '', { flag: 'wx' });
      await expect(exec(dir, command)).rejects.toThrow('not an exact Agent Workbench job store');
      expect(readFileSync(store)).toHaveLength(0);
      for (const suffix of ['-journal', '-shm', '-wal']) expect(existsSync(store + suffix)).toBe(false);
      expect(await groups(dir)).toBe(0);
    } finally { cleanup(parent); }
  });
}

test('the job store is never adopted: foreign, tampered and other-workspace stores are refused unchanged', async () => {
  const cases: [string, (dir: string, other: string) => void, string][] = [
    ['foreign file', dir => writeFileSync(join(dir, 'jobs.sqlite'), 'operator notes'), 'not an exact Agent Workbench job store'],
    ['foreign sqlite', dir => { const db = new Database(join(dir, 'jobs.sqlite'), { create: true }); try { db.exec('CREATE TABLE orders (x)'); } finally { db.close(); } }, 'not an exact Agent Workbench job store'],
    ['trigger dropped', dir => { const db = new Database(join(dir, 'jobs.sqlite')); try { db.exec('DROP TRIGGER job_events_no_update'); } finally { db.close(); } }, 'not an exact Agent Workbench job store'],
    ['other workspace', (dir, other) => writeFileSync(join(dir, 'jobs.sqlite'), readFileSync(join(other, 'jobs.sqlite'))), 'bound to a different workspace'],
  ];
  for (const [name, mutate, message] of cases) {
    const a = freshWorkspace(), b = freshWorkspace();
    try {
      await submit(a.dir); await submit(b.dir);
      if (name === 'foreign file' || name === 'foreign sqlite') cleanup(join(a.dir, 'jobs.sqlite'));
      mutate(a.dir, b.dir);
      const bytes = readFileSync(join(a.dir, 'jobs.sqlite'));
      for (const command of [{ type: 'list' }, { type: 'submit', run: 'x', hypothesis: 'synthetic-drift-demo' }]) {
        await expect(exec(a.dir, command)).rejects.toThrow(message);
        expect(readFileSync(join(a.dir, 'jobs.sqlite')).equals(bytes)).toBe(true);
      }
    } finally { cleanup(a.parent); cleanup(b.parent); }
  }
  // A tampered request row is caught by its identity check.
  const { parent, dir } = freshWorkspace();
  try {
    const job = (await submit(dir)).job;
    const db = new Database(join(dir, 'jobs.sqlite'));
    try {
      const t = db.query("SELECT sql FROM sqlite_master WHERE name='job_requests_no_update'").get() as { sql: string };
      db.exec('DROP TRIGGER job_requests_no_update'); db.query("UPDATE job_requests SET request=replace(request, '\"seed\":7', '\"seed\":9')").run(); db.exec(t.sql);
    } finally { db.close(); }
    await expect(status(dir, job.jobId)).rejects.toThrow('identity check');
  } finally { cleanup(parent); }
}, 30000);

test('job commands refuse a redirected SQLite sidecar before opening the store', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    await submit(dir);
    const store = join(dir, 'jobs.sqlite');
    const bytes = readFileSync(store);
    const foreign = join(parent, 'foreign.txt');
    writeFileSync(foreign, 'unrelated file');
    linkSync(foreign, join(dir, 'jobs.sqlite-journal'));
    await expect(exec(dir, { type: 'list' })).rejects.toThrow('ordinary unlinked file');
    await expect(submit(dir, 'another')).rejects.toThrow('ordinary unlinked file');
    expect(readFileSync(foreign, 'utf8')).toBe('unrelated file');
    expect(readFileSync(store).equals(bytes)).toBe(true);
  } finally { cleanup(parent); }
});

test('state transitions follow the table; retry and cancel refuse illegal states', async () => {
  const all: (JobState | 'none')[] = ['none', 'queued', 'running', 'cancel-requested', 'succeeded', 'failed', 'interrupted', 'cancelled'];
  expect(JOB_TRANSITIONS.succeeded).toEqual([]); expect(JOB_TRANSITIONS.cancelled).toEqual([]);
  const { parent, dir } = freshWorkspace();
  try {
    const job = (await submit(dir)).job;
    await withWorkspace(dir, ws => {
      const jobs = JobStore.open(ws)!;
      try {
        for (const to of all.slice(1) as JobState[]) if (!JOB_TRANSITIONS.queued.includes(to)) expect(() => jobs.transition(job.jobId, to, {})).toThrow('Illegal job transition queued');
        expect(() => jobs.transition(job.jobId, 'running', {}, { from: ['failed'] })).toThrow('refusing the transition');
      } finally { jobs.close(); }
    });
    await expect(exec(dir, { type: 'retry', jobId: job.jobId })).rejects.toThrow('Only failed or interrupted');
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [{ jobId: job.jobId, state: 'succeeded' }] });
    await expect(exec(dir, { type: 'retry', jobId: job.jobId })).rejects.toThrow('Only failed or interrupted');
    await expect(exec(dir, { type: 'cancel', jobId: job.jobId })).rejects.toThrow('already succeeded');
    await expect(exec(dir, { type: 'work', jobId: job.jobId })).rejects.toThrow('not queued');
    const s = await status(dir, job.jobId);
    expect(s.job).toMatchObject({ state: 'succeeded', attempt: 1, outcome: { runStatus: 'completed', trialStatus: 'completed', reviewVerdict: 'fixture-consistent' } });
    expect(s.job.events.map((e: any) => e.state)).toEqual(['queued', 'running', 'succeeded']);
    expect(s.run).toMatchObject({ runStatus: 'completed' });
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [] }); // nothing left: no duplicate execution
    expect(await groups(dir)).toBe(1); expect(await artifactKinds(dir)).toEqual(['research-proposal', 'backtest-result', 'review']);
  } finally { cleanup(parent); }
});

test('cancelling a queued job is immediate and scores nothing; a cancelled job is final', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = (await submit(dir)).job;
    const c = (await exec(dir, { type: 'cancel', jobId: job.jobId, reason: 'not needed' })) as any;
    expect(c).toMatchObject({ changed: true, job: { state: 'cancelled', outcome: { boundary: 'queued', trialStatus: 'not-admitted', runStatus: 'not-started', reason: 'not needed' } } });
    expect((await exec(dir, { type: 'cancel', jobId: job.jobId })) as any).toMatchObject({ changed: false, note: 'Already cancelled.' });
    await expect(exec(dir, { type: 'retry', jobId: job.jobId })).rejects.toThrow('Only failed or interrupted');
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [] });
    expect((await submit(dir)).deduplicated).toBe(true); // same request stays cancelled; a new attempt needs a new run name
    expect(await groups(dir)).toBe(0); expect(await artifactKinds(dir)).toEqual([]);
  } finally { cleanup(parent); }
});

test('a failed job retries deterministically on the same run, trial and artifacts', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = (await submit(dir)).job;
    let first = true;
    const flaky = { ...memory(), hooks: { at: (p: string) => { if (p === 'after-proposal-artifact' && first) { first = false; throw new Error('transient fixture failure'); } } } };
    expect(await executeJobCommand(dir, { type: 'work' }, flaky)).toMatchObject({ results: [{ state: 'failed' }] });
    const failed = await status(dir, job.jobId);
    // The outcome reports the durable state truthfully: the failure happened before admission.
    expect(failed.job).toMatchObject({ state: 'failed', attempt: 1, outcome: { runStatus: 'not-admitted', trialStatus: 'not-admitted' } });
    expect(failed.job.outcome.error).toContain('transient fixture failure');
    expect((await exec(dir, { type: 'retry', jobId: job.jobId })) as any).toMatchObject({ job: { state: 'queued', attempt: 2 } });
    expect(await executeJobCommand(dir, { type: 'work' }, flaky)).toMatchObject({ results: [{ state: 'succeeded' }] });
    expect((await status(dir, job.jobId)).job.events.map((e: any) => `${e.state}@${e.attempt}`)).toEqual(['queued@1', 'running@1', 'failed@1', 'queued@2', 'running@2', 'succeeded@2']);
    expect(await groups(dir)).toBe(1); expect(await artifactKinds(dir)).toHaveLength(3);
    // A deterministic, non-transient failure stays failed on retry (conflicting registry identity).
    const other = (await submit(dir, 'conflict')).job;
    await withWorkspace(dir, ws => {
      const trialId = trialIdFor(runIdFor(ws.id, 'conflict'), canonicalHash(buildHypothesis({ name: 'synthetic-drift-demo', seed: 7 })));
      const raw = new ResearchTrials(join(dir, 'trials.sqlite'));
      try { raw.admit({ id: trialId, lane: 'research-lab', entry: 'research/workbench', membership: { mode: 'single' }, config: { forged: true }, inputDigest: 'd'.repeat(64),
        candidates: [{ strategyId: 'synthetic-fixture-v1', params: {}, artifactHash: 'a'.repeat(64) }], inputs: [], engine: { version: 't', runtime: 'b', platform: 'p', arch: 'a', sources: [] } }); }
      finally { raw.close(); }
    });
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt === 2) await exec(dir, { type: 'retry', jobId: other.jobId });
      await exec(dir, { type: 'work', jobId: other.jobId });
      expect((await status(dir, other.jobId)).job).toMatchObject({ state: 'failed', attempt });
    }
    expect((await status(dir, other.jobId)).job.outcome.error).toContain('different identity');
  } finally { cleanup(parent); }
});

test('a crashed worker is shown as interrupted-unreconciled, reconciled to interrupted, and a retry resumes without duplicates', async () => {
  for (const point of ['after-admission', 'after-backtest-artifact', 'after-terminal']) {
    const { parent, dir } = freshWorkspace();
    try {
      const job = (await submit(dir)).job;
      const crashed = await done(spawnJob(dir, job.jobId, point, 'crash'));
      expect(crashed.result).toBeNull();
      const s = await status(dir, job.jobId);
      expect({ point, state: s.job.state, effective: s.job.effectiveState, pid: s.job.worker?.pid }).toEqual({ point, state: 'running', effective: 'interrupted-unreconciled', pid: crashed.pid });
      await expect(exec(dir, { type: 'cancel', jobId: job.jobId })).rejects.toThrow('run reconcile first');
      expect(await exec(dir, { type: 'reconcile' })).toMatchObject({ interrupted: [job.jobId] });
      expect((await status(dir, job.jobId)).job).toMatchObject({ state: 'interrupted', outcome: { deadWorker: { pid: crashed.pid } } });
      await exec(dir, { type: 'retry', jobId: job.jobId });
      expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [{ state: 'succeeded' }] });
      expect((await status(dir, job.jobId)).job).toMatchObject({ state: 'succeeded', attempt: 2, outcome: { trialStatus: 'completed' } });
      expect(await groups(dir)).toBe(1); expect(await artifactKinds(dir)).toHaveLength(3);
    } finally { cleanup(parent); }
  }
}, 60000);

test('reconciliation refuses a reviewed run with a corrupted evidence receipt', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = (await submit(dir)).job;
    const crashed = await done(spawnJob(dir, job.jobId, 'after-review-artifact', 'crash'));
    expect(crashed.result).toBeNull();
    tamperStore(dir, "UPDATE evidence_role_receipts SET body='{}' WHERE role='reviewer'");
    expect(await exec(dir, { type: 'reconcile' })).toMatchObject({ interrupted: [job.jobId], succeeded: [] });
    expect((await status(dir, job.jobId)).job).toMatchObject({
      state: 'interrupted', outcome: { durablePhase: 'review-evidence-invalid' },
    });
    await exec(dir, { type: 'retry', jobId: job.jobId });
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [{ state: 'failed' }] });
    expect(await groups(dir)).toBe(1);
  } finally { cleanup(parent); }
});

test('cooperative cancellation stops only at safe boundaries and records exactly where', async () => {
  const expectations: [string, string, string, string[]][] = [
    // [held at, recorded state, boundary or note, artifacts]
    ['after-proposal-artifact', 'cancelled', 'after-proposal-artifact', ['research-proposal']],
    ['after-admission', 'cancelled', 'after-admission', ['research-proposal']],
    ['after-backtest-artifact', 'cancelled', 'after-terminal', ['research-proposal', 'backtest-result']], // not a boundary: runs on to the next one
    ['after-terminal', 'cancelled', 'after-terminal', ['research-proposal', 'backtest-result']],
    ['after-review-artifact', 'succeeded', 'too late', ['research-proposal', 'backtest-result', 'review']],
  ];
  for (const [point, state, boundary, kinds] of expectations) {
    const { parent, dir } = freshWorkspace(), release = join(parent, 'release');
    try {
      const job = (await submit(dir)).job;
      const worker = spawnJob(dir, job.jobId, point, 'hold', release);
      await ready(worker);
      const requested = (await exec(dir, { type: 'cancel', jobId: job.jobId })) as any;
      expect(requested).toMatchObject({ changed: true, job: { state: 'cancel-requested', effectiveState: 'cancel-requested' } });
      expect(requested.note).toContain('next safe boundary');
      expect(((await exec(dir, { type: 'cancel', jobId: job.jobId })) as any).changed).toBe(false);
      writeFileSync(release, '');
      const r = await done(worker);
      expect({ point, state: r.result?.jobs?.[0]?.state }).toEqual({ point, state });
      const s = (await status(dir, job.jobId)).job;
      expect(s.cancelRequestedAt).not.toBeNull();
      if (state === 'cancelled') expect({ point, boundary: s.outcome.boundary }).toEqual({ point, boundary });
      else expect(s.outcome.note).toContain('after the last safe boundary');
      expect({ point, kinds: await artifactKinds(dir) }).toEqual({ point, kinds });
      const trial = await withWorkspace(dir, ws => { const run = ws.run('demo'); try { return ws.registry.get(run!.trialId).status; } catch { return 'not-admitted'; } }, { readonly: true });
      expect({ point, trial }).toEqual({ point, trial: point === 'after-proposal-artifact' ? 'not-admitted' : point === 'after-admission' ? 'cancelled' : 'completed' });
      expect(s.outcome.trialStatus ?? 'not-admitted').toBe(trial);
      expect(await groups(dir)).toBe(point === 'after-proposal-artifact' ? 0 : 1);
    } finally { cleanup(parent); }
  }
}, 90000);

test('a cancel requested before the worker died is completed by reconcile, sealing the admitted trial', async () => {
  const { parent, dir } = freshWorkspace(), release = join(parent, 'release');
  try {
    const job = (await submit(dir)).job;
    const worker = spawnJob(dir, job.jobId, 'after-backtest-artifact', 'hold', release);
    await ready(worker);
    await exec(dir, { type: 'cancel', jobId: job.jobId });
    worker.kill('SIGKILL'); await worker.exited;
    expect((await status(dir, job.jobId)).job).toMatchObject({ state: 'cancel-requested', effectiveState: 'interrupted-unreconciled' });
    expect(await exec(dir, { type: 'reconcile' })).toMatchObject({ cancelled: [job.jobId] });
    const s = (await status(dir, job.jobId)).job;
    // The result artifact was published but never sealed: the admitted attempt is recorded as cancelled.
    expect(s).toMatchObject({ state: 'cancelled', outcome: { boundary: 'worker-exited', trialStatus: 'cancelled', sealed: true } });
    expect(await artifactKinds(dir)).toEqual(['research-proposal', 'backtest-result']);
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [] });
  } finally { cleanup(parent); }
}, 30000);

test('pending and live leases: a live run holder defers the job and blocks cancel; a dead holder is taken over', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = (await submit(dir)).job;
    const holder = spawnChild({ labDir: dir, run: 'demo', mode: 'memory', crashAt: 'after-admission', holdMs: 20000 });
    await waitFor(holder, 'READY');
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [{ jobId: job.jobId, deferred: true }] });
    expect((await status(dir, job.jobId)).job.state).toBe('queued');
    await expect(exec(dir, { type: 'cancel', jobId: job.jobId })).rejects.toThrow('held by a live worker outside this job');
    expect((await status(dir, job.jobId)).job.state).toBe('queued');
    holder.kill('SIGKILL'); await holder.exited;
    expect(await exec(dir, { type: 'work' })).toMatchObject({ results: [{ jobId: job.jobId, state: 'succeeded' }] });
    expect(await groups(dir)).toBe(1); expect(await artifactKinds(dir)).toHaveLength(3);
  } finally { cleanup(parent); }
}, 30000);

test('concurrent workers: every queued job runs exactly once; concurrent submits deduplicate', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const submits = await Promise.all(Array.from({ length: 4 }, () => Bun.spawn([process.execPath, JOBS_CLI, 'submit', '--lab-dir', dir, '--run', 'race', '--hypothesis', 'synthetic-drift-demo'],
      { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' })).map(async p => { const t = await new Response(p.stdout).text(); await p.exited; return JSON.parse(t); }));
    expect(new Set(submits.map(s => s.job?.jobId)).size).toBe(1);
    expect(submits.filter(s => s.deduplicated === false)).toHaveLength(1);
    for (const [run, seed] of [['b', 2], ['c', 3]] as const) await submit(dir, run, seed);
    const workers = await Promise.all(Array.from({ length: 3 }, () => done(spawnJob(dir, 'next'))));
    for (const w of workers) expect(w.refused).toBeNull();
    const list = ((await exec(dir, { type: 'list' })) as any).jobs;
    expect(list.map((j: any) => j.state)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    for (const j of list) expect(j.events.filter((e: any) => e.state === 'running')).toHaveLength(1);
    expect(await groups(dir)).toBe(3); expect(await artifactKinds(dir)).toHaveLength(9);
    // Two workers on one job: one runs it, the other is refused or deferred; never twice.
    const job = (await submit(dir, 'single', 5)).job;
    const pair = await Promise.all([done(spawnJob(dir, job.jobId)), done(spawnJob(dir, job.jobId))]);
    expect(pair.filter(p => p.result?.results?.[0]?.state === 'succeeded')).toHaveLength(1);
    expect((await status(dir, job.jobId)).job.events.filter((e: any) => e.state === 'running')).toHaveLength(1);
  } finally { cleanup(parent); }
}, 60000);

test('jobs CLI: typed argv and stdin commands, JSON output, usage exits; holdouts and the existing CLI unchanged', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const s = jobsCli(['submit', '--lab-dir', dir, '--run', 'cli', '--hypothesis', 'synthetic-reversion-demo', '--seed', '4', '--ref', `fixture:doc=${'c'.repeat(64)}`]);
    expect(s).toMatchObject({ exitCode: 0, json: { ok: true, deduplicated: false, job: { state: 'queued' } } });
    const jobId = s.json.job.jobId;
    expect(jobsCli(['status', '--lab-dir', dir, '--job', jobId])).toMatchObject({ exitCode: 0, json: { job: { jobId } } });
    expect(jobsCli(['list', '--lab-dir', dir, '--limit', '5']).json.jobs).toHaveLength(1);
    expect(jobsCli(['exec', '--lab-dir', dir], JSON.stringify({ type: 'status', jobId }))).toMatchObject({ exitCode: 0, json: { job: { jobId } } });
    for (const [args, stdin] of [[['exec', '--lab-dir', dir], '{"type":"rm","jobId":"x"}'], [['exec', '--lab-dir', dir], 'not json'], [['exec', '--lab-dir', dir], 'x'.repeat(17000)],
      [['delete', '--lab-dir', dir]], [['status', '--lab-dir', dir, '--job', jobId, '--file', 'a']], [['status', '--job', jobId]], [['submit', '--lab-dir', dir, '--run', 'a', '--seed', '-3']]] as [string[], string?][])
      expect({ args: args[0], code: jobsCli(args, stdin).exitCode }).toEqual({ args: args[0], code: 2 });
    expect(jobsCli(['status', '--lab-dir', dir, '--job', crypto.randomUUID()]).exitCode).toBe(1);
    expect(jobsCli(['cancel', '--lab-dir', dir, '--job', jobId, '--reason', 'cli test'])).toMatchObject({ exitCode: 0, json: { job: { state: 'cancelled' } } });
    if (!sqliteSaverAvailable()) {
      const other = jobsCli(['submit', '--lab-dir', dir, '--run', 'needs-saver', '--hypothesis', 'synthetic-drift-demo']).json.job.jobId;
      const w = jobsCli(['work', '--lab-dir', dir]);
      expect(w).toMatchObject({ exitCode: 1, json: { refused: true } });
      expect(w.json.error).toContain('@langchain/langgraph-checkpoint-sqlite');
      expect(jobsCli(['status', '--lab-dir', dir, '--job', other]).json.job.state).toBe('queued'); // refused before claiming
    }
    await withWorkspace(dir, ws => { expect(ws.registry.summary().holdouts).toEqual({ schema: 'v2', registrations: 0, consumed: 0, unconsumed: 0 }); }, { readonly: true });
    const inspect = Bun.spawnSync([process.execPath, join(WORKBENCH, 'src', 'cli.ts'), 'inspect', '--lab-dir', dir], { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
    expect(inspect.exitCode).toBe(0); // jobs.sqlite beside the stores does not disturb the existing CLI
    const text = await Bun.file(resolve(WORKBENCH, 'src', 'jobs.ts')).text();
    for (const forbidden of ['registerHoldout', 'admitHoldoutTrial', 'fetch(', 'trialsPath(', 'terminal.sqlite']) expect(text).not.toContain(forbidden);
  } finally { cleanup(parent); }
}, 60000);

const available = sqliteSaverAvailable();
test.skipIf(!available)('SqliteSaver job path: CLI work completes; a crashed worker retries from the durable checkpoint', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const job = jobsCli(['submit', '--lab-dir', dir, '--run', 'durable', '--hypothesis', 'synthetic-drift-demo']).json.job;
    const crashed = await done(spawnJob(dir, job.jobId, 'after-admission', 'crash', '-', 'sqlite'));
    expect(crashed.result).toBeNull();
    expect(jobsCli(['reconcile', '--lab-dir', dir]).json.interrupted).toEqual([job.jobId]);
    expect(jobsCli(['retry', '--lab-dir', dir, '--job', job.jobId]).json.job.state).toBe('queued');
    const w = jobsCli(['work', '--lab-dir', dir]);
    expect(w).toMatchObject({ exitCode: 0, json: { results: [{ state: 'succeeded' }] } });
    const s = jobsCli(['status', '--lab-dir', dir, '--job', job.jobId]).json;
    expect(s.job).toMatchObject({ state: 'succeeded', attempt: 2 });
    expect(await groups(dir)).toBe(1);
  } finally { cleanup(parent); }
}, 60000);

test.skipIf(!available)('job claim survives process exit before graph entry on first dispatch and on a retry with a published result', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const { job } = await submit(dir);
    // Stop only after the write is observable. A generic startup error is not a crash witness.
    const killAt = async (point: string, attempt: number) => {
      const worker = spawnJob(dir, job.jobId, point, 'hold', '-', 'sqlite');
      try {
        await ready(worker);
        expect((await status(dir, job.jobId)).job).toMatchObject({
          jobId: job.jobId, requestSha256: job.requestSha256, attempt, state: 'running', worker: { pid: worker.pid },
        });
      } finally {
        worker.kill('SIGKILL');
        await worker.exited;
      }
      expect((await done(worker)).result).toBeNull();
      expect((await status(dir, job.jobId)).job.effectiveState).toBe('interrupted-unreconciled');
    };
    const recover = async (phase: string, nextAttempt: number) => {
      expect(jobsCli(['reconcile', '--lab-dir', dir]).json.interrupted).toEqual([job.jobId]);
      expect((await status(dir, job.jobId)).job.outcome.durablePhase).toBe(phase);
      expect((await submit(dir))).toMatchObject({ deduplicated: true, job: {
        jobId: job.jobId, requestSha256: job.requestSha256, state: 'interrupted', attempt: nextAttempt - 1,
      } });
      expect(jobsCli(['retry', '--lab-dir', dir, '--job', job.jobId]).json.job)
        .toMatchObject({ jobId: job.jobId, state: 'queued', attempt: nextAttempt });
    };

    await killAt('after-job-claim', 1);
    await withWorkspace(dir, ws => {
      expect(ws.run(job.runName)).toBeNull();
      expect(count(ws.registry.db, 'trial_groups')).toBe(0);
      expect(count(ws.store, 'artifacts')).toBe(0);
    }, { readonly: true });
    await recover('not-started', 2);

    // Establish a real, admitted synthetic trial with a durable but not-yet-sealed result.
    await killAt('after-backtest-artifact', 2);
    const snapshot = () => withWorkspace(dir, ws => {
      const run = ws.run(job.runName)!;
      return { run, trial: ws.registry.get(run.trialId), proposal: ws.artifact(run.runId, 'research-proposal'),
        result: ws.artifact(run.runId, 'backtest-result'), researcher: ws.roleReceipt(run.runId, 'researcher'),
        checkpoint: ws.latestCheckpointId(run.runId), groups: count(ws.registry.db, 'trial_groups') };
    }, { readonly: true });
    const prior = await snapshot();
    expect(prior).toMatchObject({ groups: 1, trial: { id: prior.run.trialId, status: 'started', terminal: null },
      checkpoint: expect.any(String), proposal: { sha256: expect.any(String) },
      result: { body: { trialId: prior.run.trialId, proposalSha256: prior.proposal!.sha256 } },
      researcher: { sha256: expect.any(String) } });
    await recover('result-published-unsealed', 3);

    // The next worker owns the job but has not entered the graph or replayed the checkpoint.
    await killAt('after-job-claim', 3);
    expect(await snapshot()).toEqual(prior);
    await recover('result-published-unsealed', 4);
    expect(jobsCli(['work', '--lab-dir', dir, '--job', job.jobId])).toMatchObject({
      exitCode: 0, json: { results: [{ jobId: job.jobId, state: 'succeeded' }] },
    });
    const sealed = await snapshot();
    expect(sealed).toMatchObject({ groups: 1, run: prior.run, proposal: prior.proposal, result: prior.result,
      researcher: prior.researcher, trial: { ...prior.trial, status: 'completed', terminal: {
        resultRef: `workbench:${prior.run.runId}/backtest-result`, resultSha256: prior.result!.sha256,
      } } });
    expect(await artifactKinds(dir)).toEqual(['research-proposal', 'backtest-result', 'review']);
    expect((await submit(dir))).toMatchObject({ deduplicated: true, job: { jobId: job.jobId,
      requestSha256: job.requestSha256, state: 'succeeded', attempt: 4, approval: false } });
    expect(await groups(dir)).toBe(1);
  } finally { cleanup(parent); }
}, 90000);

test.skipIf(!available)('synthetic BTC proposal and frozen spec hand off to exactly one job and trial', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const freeze = (id: string, body: unknown) => {
      const bytes = canonicalJson(body);
      const reference = { id, sha256: sha256(bytes) };
      writeFileSync(join(parent, reference.sha256 + '.json'), bytes, { flag: 'wx' });
      return reference;
    };
    const readFrozen = (ref: { sha256: string }) => {
      const bytes = readFileSync(join(parent, ref.sha256 + '.json'));
      expect(sha256(bytes)).toBe(ref.sha256);
      return JSON.parse(bytes.toString('utf8'));
    };
    const proposal = freeze('fixture:btc-proposal', { synthetic: true, market: 'lighter-btc-1',
      hypothesis: 'synthetic-drift-demo', question: 'Does the fixed trend stub follow drift on a seeded synthetic BTC series?' });
    const specBody = { proposalSha256: proposal.sha256, seed: 7, bars: 240,
      candidate: { strategyId: STUB_STRATEGY_ID, params: { lookback: 12, thresholdUnits: 100, rule: 1 } } };
    const spec = freeze('fixture:btc-spec', specBody);
    const commandFor = (specRef: typeof spec) => {
      const source = readFrozen(proposal), frozen = readFrozen(specRef);
      expect(frozen.proposalSha256).toBe(proposal.sha256);
      const references = [proposal, specRef];
      const h = buildHypothesis({ name: source.hypothesis, seed: frozen.seed, bars: frozen.bars, references });
      expect(researcherStub(h, canonicalHash(h)).candidate).toEqual(frozen.candidate);
      return { type: 'submit', run: 'btc-handoff', hypothesis: h.name, seed: h.seed, bars: h.bars, references };
    };
    const send = (command: unknown) => jobsCli(['exec', '--lab-dir', dir], JSON.stringify(command));
    const original = commandFor(spec);
    const submitted = send(original);
    expect(submitted).toMatchObject({ exitCode: 0, json: { deduplicated: false, job: { state: 'queued', attempt: 1 } } });
    const job = submitted.json.job;
    expect(send(commandFor(spec))).toMatchObject({ exitCode: 0, json: { deduplicated: true, job } });

    const changed = freeze(spec.id, { ...specBody, bars: 241 });
    // First substitute just the spec pin, then submit the fully consistent alternative.
    // Both must be refused before the original job is allowed to run.
    for (const replacement of [{ ...original, references: [proposal, changed] }, commandFor(changed)]) {
      const refused = send(replacement);
      expect(refused).toMatchObject({ exitCode: 1, json: { refused: true } });
      expect(refused.json.error).toContain('different request');
    }
    expect(send({ type: 'list' }).json.jobs).toEqual([job]);
    expect(await groups(dir)).toBe(0);
    expect(await artifactKinds(dir)).toEqual([]);

    expect(send({ type: 'work', jobId: job.jobId })).toMatchObject({ exitCode: 0, json: {
      results: [{ jobId: job.jobId, state: 'succeeded' }] } });
    const repeat = send(commandFor(spec));
    expect(repeat).toMatchObject({ exitCode: 0, json: { deduplicated: true, job: {
      jobId: job.jobId, requestSha256: job.requestSha256, attempt: 1, state: 'succeeded', approval: false } } });
    expect(send({ type: 'work' }).json.results).toEqual([]);
    const pins = await withWorkspace(dir, ws => {
      const run = ws.run(original.run)!;
      expect(run.input).toMatchObject({ references: original.references });
      expect(count(ws.registry.db, 'trial_groups')).toBe(1);
      const trial = ws.registry.get(run.trialId);
      expect(ws.registry.verify(trial.id)).toBe(true);
      expect(trial.inputs.filter(i => i.role === 'reference').map(i => ({ ref: i.ref, sha256: i.sha256 })))
        .toEqual(original.references.map(r => ({ ref: 'reference:' + r.id, sha256: r.sha256 })));
      expect(trial.candidates).toMatchObject([specBody.candidate]);
      const generated = ws.artifact(run.runId, 'research-proposal')!, result = ws.artifact(run.runId, 'backtest-result')!;
      expect(generated.body).toMatchObject({ hypothesisSha256: canonicalHash(run.input), candidate: specBody.candidate });
      expect(result.body).toMatchObject({ trialId: trial.id, proposalSha256: generated.sha256, bars: specBody.bars });
      expect(trial.terminal).toMatchObject({ resultRef: `workbench:${run.runId}/backtest-result`, resultSha256: result.sha256 });
      expect(repeat.json.job.outcome.trialId).toBe(trial.id);
      return { trialId: trial.id, trialSha256: trial.evaluationHash, proposalSha256: proposal.sha256, specSha256: spec.sha256,
        resultSha256: result.sha256, reviewSha256: ws.artifact(run.runId, 'review')!.sha256,
        reviewerReceiptSha256: ws.roleReceipt(run.runId, 'reviewer')!.sha256 };
    }, { readonly: true });
    const bytes = (pin: string) => readFileSync(join(parent, pin + '.json'));
    const source = bytes(proposal.sha256), frozen = bytes(spec.sha256);
    const before = snapshot(dir);
    const inspect = (expected = pins, proposalBytes = source, specBytes = frozen) =>
      inspectPortfolioHandoff(dir, job.jobId, expected, proposalBytes, specBytes);
    expect(inspect()).toMatchObject({ disposition: 'synthetic-evidence-only', jobId: job.jobId, pins,
      authority: { allocationAuthorized: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } });
    for (const field of Object.keys(pins) as (keyof typeof pins)[]) {
      expect(() => inspect({ ...pins, [field]: field === 'trialId' ? crypto.randomUUID() : sha256('substitution') })).toThrow();
    }
    // Same pins with different bytes; then a self-consistent replacement with its own valid digest.
    expect(() => inspect(pins, frozen, frozen)).toThrow('proposal or spec pin mismatch');
    expect(() => inspect(pins, source, bytes(changed.sha256))).toThrow('proposal or spec pin mismatch');
    expect(() => inspect({ ...pins, specSha256: changed.sha256 }, source, bytes(changed.sha256))).toThrow('proposal or spec pin mismatch');
    expect(snapshot(dir)).toEqual(before);

    // Prepare only this temporary source for a sidecar-free copy. SQLite must fold any WAL
    // into its main file; manually omitting or deleting sidecars would lose evidence.
    for (const name of ['jobs.sqlite', ...Object.values(STORE_FILES)]) {
      const db = new Database(join(dir, name));
      try { expect(db.query('PRAGMA journal_mode=DELETE').get()).toEqual({ journal_mode: 'delete' }); }
      finally { db.close(); }
    }
    const originalRunId = inspect().runId;
    const checkpointId = await withWorkspace(dir, ws => ws.latestCheckpointId(originalRunId), { readonly: true });
    if (!checkpointId) throw new Error('Source checkpoint missing');
    // All workers exited and all readers have closed. Capture the trusted source pins before copying.
    const sourcePins = closedFilePins(dir), copy = join(parent, 'closed-copy');
    cpSync(dir, copy, { recursive: true, force: false, errorOnExist: true });
    expect(closedFilePins(copy)).toEqual(sourcePins);
    const copied = readClosedJob(copy, sourcePins, job.jobId);
    expect(copied).toEqual({ jobId: job.jobId, checkpointId, requestSha256: job.requestSha256, runId: originalRunId,
      trialId: pins.trialId, trialSha256: pins.trialSha256, resultSha256: pins.resultSha256,
      reviewSha256: pins.reviewSha256, reviewerReceiptSha256: pins.reviewerReceiptSha256 });
    expect(() => Workspace.open(copy, { readonly: true })).toThrow('bound to a different workspace or was replaced');
    const foreign = freshWorkspace();
    try {
      copyFileSync(join(foreign.dir, 'trials.sqlite'), join(copy, 'trials.sqlite'));
      expect(() => readClosedJob(copy, sourcePins, job.jobId)).toThrow('Closed workspace pin mismatch: trials.sqlite');
      expect(closedFilePins(dir)).toEqual(sourcePins);
    } finally { cleanup(foreign.parent); }
  } finally { cleanup(parent); }
}, 60000);

test.skipIf(!available)('frozen two-attempt job keeps one admitted trial and refuses a third queue entry', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const submitArgs = ['submit', '--lab-dir', dir, '--run', 'bounded', '--hypothesis', 'synthetic-drift-demo', '--max-attempts'];
    expect(jobsCli([...submitArgs, '0']).exitCode).not.toBe(0);
    const first = jobsCli([...submitArgs, '2']);
    expect(first).toMatchObject({ exitCode: 0, json: { deduplicated: false, job: { attempt: 1 } } });
    const { jobId } = first.json.job;
    const interrupt = async (boundary: string) => {
      const worker = spawnJob(dir, jobId, boundary, 'hold', '-', 'sqlite');
      try { await ready(worker); } finally { worker.kill('SIGKILL'); await worker.exited; }
      expect(jobsCli(['reconcile', '--lab-dir', dir]).json.interrupted).toEqual([jobId]);
    };
    const registry = () => withWorkspace(dir, ws => ws.registry.list(), { readonly: true });
    await interrupt('after-admission');
    const original = await registry();
    expect(original).toHaveLength(1);
    expect(original[0].status).toBe('started');
    const retry = () => jobsCli(['retry', '--lab-dir', dir, '--job', jobId]);
    expect(retry()).toMatchObject({ exitCode: 0, json: { job: { jobId, state: 'queued', attempt: 2 } } });
    await interrupt('after-backtest-artifact');
    expect(await registry()).toEqual(original);
    const before = (await status(dir, jobId)).job;
    expect(before).toMatchObject({ state: 'interrupted', attempt: 2, outcome: { trialId: original[0].id, durablePhase: 'result-published-unsealed' } });
    expect(retry()).toMatchObject({ exitCode: 1, json: { refused: true, error: 'Job attempt limit reached (2 total attempts)' } });
    expect(jobsCli([...submitArgs, '3']).json.error).toContain('different request');
    expect(jobsCli([...submitArgs, '2']).json).toMatchObject({ deduplicated: true, job: before });
    expect(jobsCli(['work', '--lab-dir', dir]).json.results).toEqual([]);
    expect((await status(dir, jobId)).job).toEqual(before);
    expect(await registry()).toEqual(original);
  } finally { cleanup(parent); }
}, 60000);
