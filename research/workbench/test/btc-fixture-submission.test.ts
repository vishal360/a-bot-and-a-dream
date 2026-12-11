import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson, sha256 } from '../src/ids';
import { cleanup, cli, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

test('an original approval refuses a substituted BTC rule before the first fixture trial', async () => {
  const retained = process.env.ALGORY_BTC_SPEC_FIXTURE_PARENT;
  const parent = retained ? mkdtempSync(join(realpathSync.native(retained), 'fixture-')) : realpathSync.native(temp());
  const dir = join(parent, 'ws'), run = 'btc-failed-auction-binding';
  function save(name: string, value: unknown) {
    const file = join(parent, name + '.json');
    writeFileSync(file, canonicalJson(value) + '\n', { flag: 'wx' });
    return file;
  }
  const pin = (file: string) => sha256(readFileSync(file));
  const jobsCLI = join(WORKBENCH, 'src/jobs-cli.ts');
  const submitCLI = resolve(WORKBENCH, '../../scripts/workbench-btc-fixture-submit.ts');
  function command(script: string, args: string[]) {
    const p = Bun.spawnSync([process.execPath, script, ...args], { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  }
  async function counts() {
    const list = command(jobsCLI, ['list', '--lab-dir', dir]);
    expect(list.code, list.err).toBe(0);
    return { jobs: JSON.parse(list.out).jobs.length, trials: await withWorkspace(dir, ws => ws.registry.list().length, {readonly:true}) };
  }
  try {
    const keys = generateKeyPairSync('ed25519');
    const issuer = keys.publicKey.export({ type:'spki', format:'der' }).toString('hex');
    const init = cli(['init','--lab-dir',dir,'--approval-key',issuer]);
    expect(init.exitCode, init.stderr).toBe(0);
    const workspaceId = init.json.sentinel.workspaceId;
    const seed = 7, bars = 240, maxAttempts = 1;
    const scope = { synthetic: true, developmentOnly: true, market: 'lighter-btc-1' };
    const family = 'btc-hourly-failed-auction-v1';
    const hypothesisFile = save('hypothesis', { schema: 'btc-fixture-hypothesis-v1', ...scope, family,
      hypothesis: 'synthetic-drift-demo', specRef: 'fixture:btc-spec',
      rationale: 'A completed BTC hour that breaches a recent low and closes back above it may mean-revert.' });
    const spec = { schema: 'btc-fixture-spec-v1', ...scope, proposalSha256: pin(hypothesisFile), seed, bars, maxAttempts,
      rule: { family, priorLowHours: 6, signal: 'low-below-prior-low-and-close-above-prior-low',
        closeLocation: 'top-quartile', entry: 'next-open-long', exitDecisionReentry: false, holdHours: 4 },
      candidate: { strategyId: 'synthetic-fixture-v1', params: { lookback: 12, thresholdUnits: 100, rule: 1 } } };
    const specFile = save('spec', spec);
    const substitutedFile = save('substituted-spec', { ...spec, rule: { ...spec.rule, holdHours: 5 } });
    const references = [{ id: 'fixture:btc-proposal', sha256: pin(hypothesisFile) },
      { id: 'fixture:btc-spec', sha256: pin(specFile) }];
    const hypothesisSha256 = canonicalHash(buildHypothesis({ name: 'synthetic-drift-demo', seed, bars }));
    const plan = { schema: 'synthetic-job-plan-v1', run, hypothesisSha256, seed, bars, maxAttempts, references };
    const planSha256 = canonicalHash(plan);
    const cutoff = new Date(Date.now() + 300_000).toISOString();
    const body = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
    const signature = sign(null, Buffer.from(canonicalJson(body)), keys.privateKey).toString('hex');
    const approvalFile = save('approval', { hypothesisSha256, planSha256, cutoff, signature });
    save('frozen-plan',plan);
    const submit = (spec: string) => command(submitCLI, [dir,run,hypothesisFile,spec,approvalFile]);

    const refused = submit(substitutedFile);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('Approval plan digest mismatch');
    expect(refused.out).toBe('');
    const afterRefusal = await counts();
    expect(afterRefusal).toEqual({ jobs:0, trials:0 });
    const observedAt = new Date().toISOString();
    save('before-admission', { observedAt, afterRefusal, refusal:refused.err.trim(), originalSpec:pin(specFile),
      substitutedSpec:pin(substitutedFile), approvalFileSha256:pin(approvalFile) });

    const accepted = submit(specFile);
    expect(accepted.code, accepted.err).toBe(0);
    const { job } = JSON.parse(accepted.out);
    expect(job.state).toBe('queued');
    expect(job.submittedAt >= observedAt && job.submittedAt < cutoff).toBe(true);
    expect(await counts()).toEqual({ jobs:1,trials:0 });
    const worked = command(jobsCLI, ['work','--lab-dir',dir,'--job',job.jobId]);
    expect(worked.code, worked.err).toBe(0);
    expect(JSON.parse(worked.out).results).toMatchObject([{ jobId:job.jobId,state:'succeeded' }]);
    await withWorkspace(dir, ws => {
      const [summary] = ws.registry.list();
      expect(ws.registry.list()).toHaveLength(1);
      const trial = ws.registry.get(summary.id);
      expect(trial.status).toBe('completed');
      expect(ws.registry.verify(trial.id)).toBe(true);
      expect(trial.admittedAt >= job.submittedAt).toBe(true);
      const registered = trial.inputs.filter(i => i.role === 'reference').map(i => i.sha256);
      const decision = canonicalHash({ ...body, signature });
      expect(registered).toEqual([...references.map(r=>r.sha256),hypothesisSha256,planSha256,decision]);
      save('result',{workspaceId, jobId:job.jobId,trialId:trial.id,submittedAt:job.submittedAt,admittedAt:trial.admittedAt,
        registered, trialStatus:trial.status, candidate:trial.candidates, decision, issuer});
    },{readonly:true});
  } finally { if (!retained) cleanup(parent); }
}, 60_000);
