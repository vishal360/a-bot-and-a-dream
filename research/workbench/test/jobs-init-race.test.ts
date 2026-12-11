import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson } from '../src/ids';
import { JOBS_FILE, JobStore } from '../src/job-store';
import { cleanup, cli, count, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

type GatePhase = 'created' | 'published';

function signedFixture(parent: string, phase: GatePhase) {
  const dir = join(parent, 'ws');
  const jobsCli = join(WORKBENCH, 'src', 'jobs-cli.ts');
  const record = (name: string, value: unknown) => writeFileSync(join(parent, name + '.json'), JSON.stringify(value, null, 2));
  function jobs(args: string[], evidenceName: string) {
    const child = Bun.spawnSync([process.execPath, jobsCli, ...args], {
      cwd: WORKBENCH, timeout: 15_000, stdout: 'pipe', stderr: 'pipe',
    });
    const result = { pid: child.pid, exitCode: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
    record(evidenceName, { args, ...result });
    return result;
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const issuerKey = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const init = cli(['init', '--lab-dir', dir, '--approval-key', issuerKey]);
  expect(init.exitCode, init.stdout + init.stderr).toBe(0);
  expect(existsSync(join(dir, JOBS_FILE))).toBe(false);
  const workspaceId = init.json.sentinel.workspaceId, run = 'signed-init-race';
  const h = buildHypothesis({ name: 'synthetic-drift-demo', seed: 7, bars: 240 });
  const hypothesisSha256 = canonicalHash(h), maxAttempts = 1;
  const planSha256 = canonicalHash({ schema: 'synthetic-job-plan-v1', run, hypothesisSha256,
    seed: h.seed, bars: h.bars, maxAttempts, references: h.references });
  const cutoff = new Date(Date.now() + 300_000).toISOString();
  const decision = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
  const signature = sign(null, Buffer.from(canonicalJson(decision)), privateKey).toString('hex');
  const approval = { hypothesisSha256, planSha256, cutoff, signature };
  const args = ['submit', '--lab-dir', dir, '--run', run, '--hypothesis', h.name, '--seed', String(h.seed),
    '--bars', String(h.bars), '--max-attempts', String(maxAttempts), '--approval', JSON.stringify(approval)];
  record('signed-request', { issuerKey, decision, approval, hypothesis: h, args });
  const submit = Bun.spawn([process.execPath, '--preload', join(WORKBENCH, 'test/helpers/jobs-init-gate.ts'),
    jobsCli, ...args], {
    cwd: WORKBENCH, env: { ...process.env, ALGORY_INIT_GATE: parent, ALGORY_INIT_GATE_PHASE: phase }, stdout: 'pipe', stderr: 'pipe',
  });
  const finished = Promise.all([submit.exited, new Response(submit.stdout).text(), new Response(submit.stderr).text()])
    .then(([exitCode, stdout, stderr]) => {
      const result = { pid: submit.pid, exitCode, signalCode: submit.signalCode, stdout, stderr };
      record('submit', { args, ...result });
      return result;
    });
  return { dir, parent, run, record, jobs, args, submit, finished };
}

type Fixture = ReturnType<typeof signedFixture>;

async function withPausedSubmitter(exercise: (fixture: Fixture, path: string) => Promise<void>, phase: GatePhase = 'created') {
  const retain = process.env.ALGORY_INIT_RACE_PARENT;
  const parent = retain ? mkdtempSync(join(realpathSync.native(retain), 'fixture-')) : realpathSync.native(temp());
  try {
    const fixture = signedFixture(parent, phase);
    const { submit, finished } = fixture;
    try {
      const ready = join(parent, 'ready.json'), deadline = Date.now() + 15_000;
      while (!existsSync(ready)) {
        if (submit.exitCode !== null || submit.signalCode) throw new Error('Submitter exited before initialization gate: ' + JSON.stringify(await finished));
        if (Date.now() >= deadline) throw new Error('Submitter never reached initialization gate');
        await Bun.sleep(5);
      }
      const paused = JSON.parse(readFileSync(ready, 'utf8'));
      expect(paused.pid).toBe(submit.pid);
      const file = lstatSync(paused.path);
      expect(file.isFile()).toBe(true);
      if (phase === 'created') expect(file.size).toBe(0);
      else expect(file.size).toBeGreaterThan(0);
      await exercise(fixture, paused.path);
    } finally {
      if (submit.exitCode === null && !submit.signalCode) submit.kill('SIGKILL');
      await finished;
    }
  } finally {
    if (retain) console.log('Initialization race evidence: ' + parent);
    else cleanup(parent);
  }
}

async function verifyCompleted(fixture: Fixture, submitted: { exitCode: number; stdout: string; stderr: string }) {
  const { jobs, dir, run, record } = fixture;
  expect(submitted.exitCode, submitted.stdout + submitted.stderr).toBe(0);
  const submission = JSON.parse(submitted.stdout);
  expect(submission).toMatchObject({ ok: true, deduplicated: false, job: { state: 'queued' } });
  const { jobId } = submission.job;
  const worker = jobs(['work', '--lab-dir', dir], 'work');
  expect(worker.exitCode, worker.stdout + worker.stderr).toBe(0);
  expect(JSON.parse(worker.stdout).results).toMatchObject([{ jobId, state: 'succeeded' }]);
  const listed = jobs(['list', '--lab-dir', dir], 'final-list');
  expect(listed.exitCode, listed.stdout + listed.stderr).toBe(0);
  const { jobs: records } = JSON.parse(listed.stdout);
  expect(records).toHaveLength(1);
  expect(records[0].jobId).toBe(jobId);
  const events = records[0].events.map((event: { state: string }) => event.state);
  expect(events).toEqual(['queued', 'running', 'succeeded']);
  await withWorkspace(dir, ws => {
    const trialId = ws.run(run)!.trialId;
    const trials = ws.registry.list().map(trial => ({ id: trial.id, status: trial.status }));
    expect(trials).toEqual([{ id: trialId, status: 'completed' }]);
    record('outcome', { jobId, events, trialId, trials });
  }, { readonly: true });
}

test('list returns no jobs while the first signed submitter initializes the store', async () => {
  await withPausedSubmitter(async (fixture, staged) => {
    const { dir, parent, jobs, submit, finished } = fixture;
    const reader = jobs(['list', '--lab-dir', dir], 'list');
    expect(reader.pid).not.toBe(submit.pid);
    expect(submit.exitCode).toBeNull();
    expect(lstatSync(staged).size).toBe(0);
    writeFileSync(join(parent, 'release'), new Date().toISOString(), { flag: 'wx' });
    await verifyCompleted(fixture, await finished);

    // Assert the paused reader after recovery so a failing run retains both sides of the race.
    expect(reader.exitCode, reader.stdout + reader.stderr).toBe(0);
    expect(JSON.parse(reader.stdout)).toMatchObject({ ok: true, jobs: [] });
  });
}, 60_000);

test('identical signed submit recovers after the first submitter crashes before publication', async () => {
  await withPausedSubmitter(async (fixture, staged) => {
    const { dir, jobs, args, submit, finished, record } = fixture;
    const stagingDir = dirname(staged);
    expect(dirname(stagingDir)).toBe(dir);
    expect(basename(staged)).toBe(JOBS_FILE);
    function abandonedStore() {
      const stat = lstatSync(staged, { bigint: true });
      return { path: staged, regular: stat.isFile(), size: Number(stat.size), inode: String(stat.ino),
        mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs), entries: readdirSync(stagingDir).sort() };
    }
    const before = abandonedStore();
    expect(before).toMatchObject({ regular: true, size: 0, entries: [JOBS_FILE] });
    record('staged-before-kill', before);
    expect(submit.exitCode).toBeNull();
    submit.kill('SIGKILL');
    const killed = await finished;
    expect(killed.exitCode).not.toBe(0);

    const publicPath = join(dir, JOBS_FILE);
    const publicBeforeList = existsSync(publicPath);
    record('after-exit', { killedPid: killed.pid, publicPath, publicExists: publicBeforeList, abandoned: abandonedStore() });
    expect(publicBeforeList).toBe(false);
    const reader = jobs(['list', '--lab-dir', dir], 'after-exit-list');
    expect(reader.exitCode, reader.stdout + reader.stderr).toBe(0);
    const listed = JSON.parse(reader.stdout);
    expect(listed.ok).toBe(true);
    expect(listed.jobs).toEqual([]);
    expect(existsSync(publicPath)).toBe(false);

    const replacement = jobs(args, 'resubmit');
    expect(replacement.pid).not.toBe(killed.pid);
    await verifyCompleted(fixture, replacement);
    const after = abandonedStore();
    record('staged-after-recovery', after);
    expect(after).toEqual(before);
  });
}, 60_000);

test('identical signed submit reuses the published store after a crash before queueing', async () => {
  await withPausedSubmitter(async (fixture, publicPath) => {
    const { dir, parent, jobs, args, submit, finished, record } = fixture;
    expect(publicPath).toBe(join(dir, JOBS_FILE));
    function identity() {
      const stat = lstatSync(publicPath, { bigint: true });
      return { path: publicPath, device: String(stat.dev), inode: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
    }
    const published = identity();
    record('public-before-kill', published);
    expect(submit.exitCode).toBeNull();
    submit.kill('SIGKILL');
    const killed = await finished;
    expect(killed.exitCode).not.toBe(0);

    const snapshot = process.env.ALGORY_INIT_RACE_PARENT ? join(parent, 'jobs-before-resubmit.sqlite') : null;
    if (snapshot) copyFileSync(publicPath, snapshot);
    const afterExit = identity();
    expect(afterExit).toEqual(published);
    await withWorkspace(dir, ws => {
      const store = JobStore.open(ws, { readonly: true });
      if (!store) throw new Error('Published store missing after submitter exit');
      try {
        const binding = store.db.query("SELECT value FROM jobs_meta WHERE key='workspace'").get();
        const requests = count(store.db, 'job_requests'), events = count(store.db, 'job_events');
        const trials = ws.registry.list().length;
        record('after-exit', { killedPid: killed.pid, publicFile: afterExit, snapshot, workspaceId: ws.id,
          binding, requests, events, trials });
        expect(binding).toEqual({ value: ws.id });
        expect({ requests, events, trials }).toEqual({ requests: 0, events: 0, trials: 0 });
      } finally { store.close(); }
    }, { readonly: true });

    const reader = jobs(['list', '--lab-dir', dir], 'after-exit-list');
    expect(reader.exitCode, reader.stdout + reader.stderr).toBe(0);
    const listed = JSON.parse(reader.stdout);
    expect(listed.ok).toBe(true);
    expect(listed.jobs).toEqual([]);
    const replacement = jobs(args, 'resubmit');
    expect(replacement.pid).not.toBe(killed.pid);
    await verifyCompleted(fixture, replacement);
    const recovered = identity();
    record('public-after-recovery', recovered);
    expect(recovered).toEqual(published);
  }, 'published');
}, 60_000);
