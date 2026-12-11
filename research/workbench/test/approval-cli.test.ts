import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildHypothesis, validateHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson, UUID } from '../src/ids';
import { cleanup, cli, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

function jobsExec(dir: string, command: object) {
  const child = Bun.spawnSync([process.execPath, join(WORKBENCH, 'src', 'jobs-cli.ts'), 'exec', '--lab-dir', dir], {
    cwd: WORKBENCH, stdin: Buffer.from(JSON.stringify(command)), stdout: 'pipe', stderr: 'pipe',
  });
  const stdout = child.stdout.toString();
  if (!stdout.trim()) throw new Error('No jobs CLI response: ' + child.stderr.toString());
  return { pid: child.pid, code: child.exitCode, result: JSON.parse(stdout) };
}

test('approval-key CLI admits only a timely signed matching synthetic job and preserves its references across processes', async () => {
  const parent = realpathSync.native(temp()), dir = join(parent, 'ws');
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const init = cli(['init', '--lab-dir', dir, '--approval-key', publicKey.export({ type: 'spki', format: 'der' }).toString('hex')]);
    expect(init).toMatchObject({ exitCode: 0, json: { initialized: true } });
    const workspaceId = init.json.sentinel.workspaceId;
    expect(workspaceId).toMatch(UUID);

    const run = 'approval-cli', hypothesis = 'synthetic-drift-demo', seed = 7, bars = 240, maxAttempts = 1;
    const submit = { type: 'submit', run, hypothesis, seed, bars, maxAttempts, references: [] };
    const hypothesisSha256 = canonicalHash(buildHypothesis({ name: hypothesis, seed, bars, references: [] }));
    const planSha256 = canonicalHash({ schema: 'synthetic-job-plan-v1', run, hypothesisSha256, seed, bars, maxAttempts, references: [] });
    const timely = new Date(Date.now() + 300_000).toISOString();
    function issue(fields: { hypothesisSha256: string; planSha256: string; cutoff: string }) {
      const payload = { schema: 'synthetic-job-approval-v1', workspaceId, run, ...fields };
      return { ...fields, signature: sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('hex') };
    }

    const validFields = { hypothesisSha256, planSha256, cutoff: timely };
    const refused = [];
    for (const [scenario, approval, reason] of [
      ['missing', undefined, /approval/i],
      ['late', issue({ ...validFields, cutoff: new Date(Date.now() - 60_000).toISOString() }), /cutoff/i],
      ['wrongHypothesisHash', issue({ ...validFields, hypothesisSha256: '0'.repeat(64) }), /hypothesis.*mismatch/i],
      ['wrongPlanHash', issue({ ...validFields, planSha256: '0'.repeat(64) }), /plan.*mismatch/i],
      ['invalidSignature', { ...issue(validFields), signature: '00'.repeat(64) }, /signature/i],
    ] as const) {
      const rejected = jobsExec(dir, { ...submit, approval });
      expect(rejected.code).not.toBe(0);
      expect(rejected.result).toMatchObject({ ok: false, refused: true });
      expect(rejected.result.error).toMatch(reason);
      const list = jobsExec(dir, { type: 'list' });
      expect(list).toMatchObject({ code: 0, result: { jobs: [] } });
      const trialCount = await withWorkspace(dir, ws => ws.registry.list().length, { readonly: true });
      expect(trialCount).toBe(0);
      refused.push({ scenario, error: rejected.result.error, jobCount: list.result.jobs.length, trialCount });
    }

    // Neither the legacy run entry point nor removing the sentinel's optional key can opt out.
    const direct = cli(['run', '--lab-dir', dir, '--run', run, '--hypothesis', hypothesis]);
    expect(direct).toMatchObject({ exitCode: 1, json: { refused: true, error: expect.stringContaining('signed job') } });
    const sentinelPath = join(dir, 'workbench.json');
    const original = readFileSync(sentinelPath);
    const stripped = JSON.parse(original.toString());
    delete stripped.approvalKey;
    writeFileSync(sentinelPath, JSON.stringify(stripped));
    try {
      expect(jobsExec(dir, submit)).toMatchObject({ code: 1, result: { refused: true, error: expect.stringContaining('bound metadata') } });
    } finally { writeFileSync(sentinelPath, original); }
    expect(jobsExec(dir, { type: 'list' }).result.jobs).toEqual([]);
    expect(await withWorkspace(dir, ws => ws.registry.list().length, { readonly: true })).toBe(0);

    const approval = issue({ ...validFields, cutoff: new Date(Date.now() + 5_000).toISOString() });
    const admitted = jobsExec(dir, { ...submit, approval });
    expect(admitted).toMatchObject({ code: 0, result: { ok: true, job: { state: 'queued' } } });
    const jobId = admitted.result.job.jobId;
    expect(jobId).toMatch(UUID);
    expect(jobsExec(dir, { ...submit, approval })).toMatchObject({ code: 0, result: { deduplicated: true, job: { jobId } } });
    expect(await withWorkspace(dir, ws => ws.registry.list().length, { readonly: true })).toBe(0);
    // Submission cutoff, not a work deadline: delay the independent worker until it passes.
    await Bun.sleep(Math.max(0, Date.parse(approval.cutoff) - Date.now() + 1));
    const worked = jobsExec(dir, { type: 'work', jobId });
    expect(worked.pid).not.toBe(admitted.pid);
    expect(worked).toMatchObject({ code: 0, result: { worker: { pid: worked.pid }, results: [{ jobId, state: 'succeeded' }] } });
    const list = jobsExec(dir, { type: 'list' });
    expect(list).toMatchObject({ code: 0, result: { ok: true } });
    expect(list.result.jobs.map((job: { jobId: string }) => job.jobId)).toEqual([jobId]);

    const evidence = await withWorkspace(dir, ws => {
      const groups = ws.registry.list();
      expect(groups).toHaveLength(1);
      const trial = ws.registry.get(groups[0].id);
      expect(trial.status).toBe('completed');
      expect(ws.registry.verify(trial.id)).toBe(true);
      const record = ws.run(run)!;
      expect(record.trialId).toBe(trial.id);
      const references = validateHypothesis(record.input).references;
      const byId = Object.fromEntries(references.map(ref => [ref.id, ref.sha256]));
      expect(byId).toEqual({
        'fixture:approved-hypothesis': hypothesisSha256, 'fixture:approved-plan': planSha256,
        'fixture:approval-decision': canonicalHash({ schema: 'synthetic-job-approval-v1', workspaceId, run, ...approval }),
      });
      const trialRefs = trial.inputs.filter(input => input.role === 'reference')
        .map(input => ({ id: input.ref, sha256: input.sha256 }));
      expect(trialRefs.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        references.map(ref => ({ ...ref, id: 'reference:' + ref.id })).sort((a, b) => a.id.localeCompare(b.id)));
      expect(Date.parse(trial.admittedAt)).toBeGreaterThan(Date.parse(approval.cutoff));
      return { runId: record.runId, trialId: trial.id, admittedAt: trial.admittedAt, trialCount: groups.length, references };
    }, { readonly: true });
    console.log('APPROVAL_CLI_RESULT ' + JSON.stringify({ workspaceId, refused, jobId, jobCount: list.result.jobs.length,
      submitPid: admitted.pid, workerPid: worked.pid, submittedAt: admitted.result.job.submittedAt, approval,
      issuerKey: init.json.sentinel.approvalKey, ...evidence }));
  } finally { cleanup(parent); }
}, 120_000);
