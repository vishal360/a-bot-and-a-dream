import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson } from '../src/ids';
import { JobStore, JOBS_FILE } from '../src/job-store';
import { cleanup, cli, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

async function signedSubmitRace(gate: 'startup' | 'validation') {
  const retain = process.env.ALGORY_SUBMIT_RACE_PARENT;
  const parent = retain ? mkdtempSync(join(realpathSync.native(retain), 'fixture-')) : realpathSync.native(temp());
  const dir = join(parent, 'ws'), jobsCli = join(WORKBENCH, 'src/jobs-cli.ts');
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const issuerKey = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
    const init = cli(['init', '--lab-dir', dir, '--approval-key', issuerKey]);
    expect(init.exitCode).toBe(0);
    const workspaceId = init.json.sentinel.workspaceId, run = 'signed-submit-race';
    const h = buildHypothesis({ name: 'synthetic-drift-demo', bars: 240, seed: 7 });
    const hypothesisSha256 = canonicalHash(h), maxAttempts = 1;
    const planSha256 = canonicalHash({ schema: 'synthetic-job-plan-v1', run, hypothesisSha256,
      seed: h.seed, bars: h.bars, maxAttempts, references: h.references });
    const cutoff = new Date(Date.now() + 300_000).toISOString();
    const decision = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
    const signature = sign(null, Buffer.from(canonicalJson(decision)), privateKey).toString('hex');
    const approval = { hypothesisSha256, planSha256, cutoff, signature };
    const expectedPins = [hypothesisSha256, planSha256, canonicalHash({ ...decision, signature })];
    const argv = [jobsCli, 'submit',
      '--lab-dir', dir, '--run', run, '--hypothesis', h.name, '--seed', String(h.seed), '--bars', String(h.bars),
      '--max-attempts', String(maxAttempts), '--approval', JSON.stringify(approval)];

    const spawn = (preload?: string) => Bun.spawn([process.execPath,
      ...(preload ? ['--preload', join(WORKBENCH, 'test/helpers', preload)] : []), ...argv], {
      cwd: WORKBENCH, env: { ...process.env, ALGORY_SUBMIT_GATE: parent, ALGORY_GATE_TARGET: join(dir, JOBS_FILE) },
      stdout: 'pipe', stderr: 'pipe',
    });
    const children: ReturnType<typeof spawn>[] = [];
    try {
      if (gate === 'startup') children.push(spawn('submit-gate.ts'), spawn('submit-gate.ts'));
      else children.push(spawn('path-validation-gate.ts'));
      const pids = children.map(child => child.pid);
      const deadline = Date.now() + 15_000;
      while (!pids.every(pid => existsSync(join(parent, pid + '.ready')))) {
        const early = children.find(child => child.exitCode !== null);
        if (early) throw new Error('Submitter exited before gate: ' + await new Response(early.stderr).text());
        if (Date.now() >= deadline) throw new Error('Timed out waiting for submit gate: ' + gate);
        await Bun.sleep(5);
      }
      expect(existsSync(join(dir, JOBS_FILE))).toBe(false);
      expect(await withWorkspace(dir, ws => ws.registry.list().length, { readonly: true })).toBe(0);
      if (gate === 'validation') {
        const winner = spawn();
        children.push(winner);
        if (await winner.exited !== 0) throw new Error('Winning submitter failed: ' + await new Response(winner.stderr).text());
        expect(existsSync(join(dir, JOBS_FILE))).toBe(true);
      }
      expect(new Set(children.map(child => child.pid)).size).toBe(2);
      const releasedAt = new Date().toISOString();
      writeFileSync(join(parent, 'release'), releasedAt, { flag: 'wx' });
      const submissions = await Promise.all(children.map(async child => {
        const [exitCode, stdout, stderr] = await Promise.all([child.exited,
          new Response(child.stdout).text(), new Response(child.stderr).text()]);
        expect(exitCode, stdout + stderr).toBe(0);
        const result = JSON.parse(stdout);
        expect(result).toMatchObject({ ok: true, job: { state: 'queued', attempt: 1 } });
        return { pid: child.pid, exitCode, deduplicated: result.deduplicated,
          jobId: result.job.jobId, requestSha256: result.job.requestSha256 };
      }));
      if (gate === 'validation') expect(submissions[0].deduplicated).toBe(true);
      expect(submissions.map(s => s.deduplicated).sort()).toEqual([false, true]);
      const { jobId, requestSha256 } = submissions[0];
      expect(submissions[1]).toMatchObject({ jobId, requestSha256 });

      const beforeWork = await withWorkspace(dir, ws => {
        const store = JobStore.open(ws, { readonly: true })!;
        try {
          const jobs = store.list(), request = store.request(jobId);
          expect(jobs.map(job => job.jobId)).toEqual([jobId]);
          expect(request.approval).toEqual(approval);
          expect(canonicalHash(request)).toBe(requestSha256);
          expect(jobs[0].events.map(e => [e.state, e.attempt])).toEqual([['queued', 1]]);
          const trials = ws.registry.list();
          expect(trials).toHaveLength(0);
          return { jobs: jobs.length, queueEvents: jobs[0].events.length, trials: trials.length };
        } finally { store.close(); }
      }, { readonly: true });

      const worker = Bun.spawnSync([process.execPath, jobsCli, 'work', '--lab-dir', dir], { cwd: WORKBENCH });
      expect(worker.exitCode, worker.stderr.toString() + worker.stdout.toString()).toBe(0);
      expect(JSON.parse(worker.stdout.toString()).results).toMatchObject([{ jobId, state: 'succeeded' }]);
      const final = await withWorkspace(dir, ws => {
        const store = JobStore.open(ws, { readonly: true })!;
        try {
          const jobs = store.list(), groups = ws.registry.list(), record = ws.run(run)!;
          expect(jobs.map(job => job.jobId)).toEqual([jobId]);
          expect(groups.map(group => group.id)).toEqual([record.trialId]);
          const events = jobs[0].events.map(e => [e.state, e.attempt]);
          expect(events).toEqual([['queued', 1], ['running', 1], ['succeeded', 1]]);
          const trial = ws.registry.get(record.trialId);
          expect(trial.status).toBe('completed');
          expect(ws.registry.verify(trial.id)).toBe(true);
          expect(trial.inputs.filter(i => i.role === 'reference').map(i => i.sha256)).toEqual(expectedPins);
          return { jobs: jobs.length, trials: groups.length, trialId: trial.id, runId: record.runId, events };
        } finally { store.close(); }
      }, { readonly: true });
      console.log('SIGNED_SUBMIT_RACE ' + JSON.stringify({ gate, workspaceId, dir, releasedAt, readyPids: pids,
        issuerKey, decision, signature, expectedPins, submissions, beforeWork, workerPid: worker.pid, final }));
    } finally {
      for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill();
      await Promise.all(children.map(child => child.exited));
    }
  } finally { if (!retain) cleanup(parent); }
}

test('simultaneous first submissions of the same signed request queue one job and admit one trial', () =>
  signedSubmitRace('startup'), 60_000);

test('same signed request queues one job when jobs.sqlite appears during path validation', () =>
  signedSubmitRace('validation'), 60_000);
