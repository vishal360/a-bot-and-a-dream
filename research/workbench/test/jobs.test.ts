import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, linkSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ResearchTrials } from '../../../src/research-trials';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash } from '../src/ids';
import { Workspace } from '../src/workspace';
import { runIdFor, trialIdFor } from '../src/workflow';
import { sqliteSaverAvailable } from '../src/checkpointer';
import { JOB_REQUEST_VERSION, JOB_TRANSITIONS, JobStore, executeJobCommand, identitiesFor, parseJobCommand, type JobState } from '../src/jobs';
import { WORKBENCH, cleanup, count, freshWorkspace, memory, spawnChild, waitFor, withWorkspace } from './helpers/fixtures';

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
      let error = '';
      for (const command of [{ type: 'list' }, { type: 'submit', run: 'x', hypothesis: 'synthetic-drift-demo' }]) {
        try { await exec(a.dir, command); } catch (e) { error = (e as Error).message; }
        expect({ name, refused: error.includes(message) }).toEqual({ name, refused: true });
      }
      expect(readFileSync(join(a.dir, 'jobs.sqlite')).equals(bytes)).toBe(true);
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
