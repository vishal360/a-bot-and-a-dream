import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { inspectApprovedHandoff } from '../src/approved-handoff';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson, UUID } from '../src/ids';
import { cleanup, cli, snapshot, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

function jobsCli(dir: string, command: string, ...args: string[]) {
  const child = Bun.spawnSync([process.execPath, join(WORKBENCH, 'src', 'jobs-cli.ts'), command, '--lab-dir', dir, ...args],
    { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
  if (child.exitCode !== 0) throw new Error(command + ' failed: ' + child.stdout + child.stderr);
  return { pid: child.pid, result: JSON.parse(child.stdout.toString()) };
}

test('approved handoff reads one sealed synthetic run and refuses another signed decision with either decision pin', async () => {
  const retain = process.env.ALGORY_HANDOFF_FIXTURE_PARENT;
  const parent = retain ? mkdtempSync(join(realpathSync.native(retain), 'fixture-')) : realpathSync.native(temp());
  const dir = join(parent, 'ws');
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const issuerKey = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
    const init = cli(['init', '--lab-dir', dir, '--approval-key', issuerKey]);
    expect(init).toMatchObject({ exitCode: 0, json: { initialized: true } });
    const workspaceId = init.json.sentinel.workspaceId;
    expect(workspaceId).toMatch(UUID);
    const hypothesis = 'synthetic-drift-demo', seed = 7, bars = 240, maxAttempts = 1;
    const hypothesisSha256 = canonicalHash(buildHypothesis({ name: hypothesis, seed, bars, references: [] }));
    const cutoff = new Date(Date.now() + 300_000).toISOString();
    function issue(run: string) {
      const planSha256 = canonicalHash({ schema: 'synthetic-job-plan-v1', run, hypothesisSha256, seed, bars, maxAttempts, references: [] });
      const body = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
      const bytes = Buffer.from(canonicalJson(body)), signature = sign(null, bytes, privateKey);
      expect(verify(null, bytes, publicKey, signature)).toBe(true);
      const approval = { hypothesisSha256, planSha256, cutoff, signature: signature.toString('hex') };
      return { run, approval, pins: { hypothesisSha256, planSha256, decisionSha256: canonicalHash({ ...body, signature: approval.signature }) } };
    }

    const original = issue('approved-handoff'), other = issue('other-handoff');
    expect(other.pins.decisionSha256).not.toBe(original.pins.decisionSha256);
    const submit = jobsCli(dir, 'submit', '--run', original.run, '--hypothesis', hypothesis, '--seed', String(seed),
      '--bars', String(bars), '--max-attempts', String(maxAttempts), '--approval', JSON.stringify(original.approval));
    expect(submit.result).toMatchObject({ ok: true, job: { state: 'queued' } });
    const jobId = submit.result.job.jobId;
    expect(jobId).toMatch(UUID);
    const worker = jobsCli(dir, 'work', '--job', jobId);
    expect(worker.pid).not.toBe(submit.pid);
    expect(worker.result).toMatchObject({ worker: { pid: worker.pid }, results: [{ jobId, state: 'succeeded' }] });

    const evidence = await withWorkspace(dir, ws => {
      const run = ws.run(original.run)!;
      const trial = ws.registry.get(run.trialId);
      expect(ws.registry.list().map(row => row.id)).toEqual([trial.id]);
      expect(ws.registry.verify(trial.id)).toBe(true);
      const receipt = ws.roleReceipt(run.runId, 'reviewer')!;
      expect(receipt.body).toMatchObject({ signedApproval: original.pins });
      const reviewerReceiptSha256 = canonicalHash(receipt.body);
      expect(receipt.sha256).toBe(reviewerReceiptSha256);
      return { runId: run.runId, trialId: trial.id, reviewerReceiptSha256, trialSha256: trial.evaluationHash,
        proposalSha256: canonicalHash(ws.artifact(run.runId, 'research-proposal')!.body),
        resultSha256: canonicalHash(ws.artifact(run.runId, 'backtest-result')!.body),
        reviewSha256: canonicalHash(ws.artifact(run.runId, 'review')!.body) };
    }, { readonly: true });
    const { runId, trialId, ...evidencePins } = evidence;
    const jobIds = () => jobsCli(dir, 'list').result.jobs.map((job: { jobId: string }) => job.jobId);
    expect(jobIds()).toEqual([jobId]);
    const before = snapshot(dir);
    const accepted = await inspectApprovedHandoff(dir, jobId, original.approval, original.pins);
    expect(accepted).toMatchObject({ disposition: 'synthetic-evidence-only', jobId, runId, trialId,
      pins: { ...original.pins, ...evidencePins },
      review: { reviewerReceiptSha256: evidence.reviewerReceiptSha256, signedApproval: original.pins },
      portfolio: { disposition: 'synthetic-evidence-only', verifiedReviewSha256: canonicalHash(accepted.review) },
      authority: { allocationAuthorized: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } });
    expect(snapshot(dir)).toEqual(before);

    const publicIntake = (decision: typeof original, pins: typeof original.pins) => cli(['approved-handoff',
      '--lab-dir', dir, '--job', jobId, '--approval', JSON.stringify(decision.approval),
      '--hypothesis-sha256', pins.hypothesisSha256, '--plan-sha256', pins.planSha256, '--decision-sha256', pins.decisionSha256]);
    const published = publicIntake(original, original.pins);
    expect(published.exitCode).toBe(0);
    expect(published.json).toEqual(accepted);
    const reviewer = cli(['role-receipt', '--lab-dir', dir, '--run', original.run, '--role', 'reviewer']);
    expect(reviewer.exitCode).toBe(0);
    expect(reviewer.json.receipt.sha256).toBe(evidence.reviewerReceiptSha256);
    expect(reviewer.json.receipt.body.signedApproval).toEqual(original.pins);
    const refused = [];
    for (const [scenario, pins] of [
      ['original-pins', original.pins],
      ['substituted-decision-pin', { ...original.pins, decisionSha256: other.pins.decisionSha256 }],
      ['all-substituted-pins', other.pins],
    ] as const) {
      const response = publicIntake(other, pins);
      expect(response.exitCode).toBe(1);
      expect(response.json.refused).toBe(true);
      expect(response.json.error).toMatch(/approval|plan|signature|decision/i);
      expect(snapshot(dir)).toEqual(before);
      refused.push({ scenario, pins, exitCode: response.exitCode, error: response.json.error });
    }
    for (const field of ['hypothesisSha256', 'planSha256', 'decisionSha256'] as const) {
      const response = publicIntake(original, { ...original.pins, [field]: '0'.repeat(64) });
      expect(response.exitCode).toBe(1);
      expect(response.json.error).toMatch(/pins/);
    }
    expect(snapshot(dir)).toEqual(before);
    expect(jobIds()).toEqual([jobId]);
    expect(await withWorkspace(dir, ws => ws.registry.list().map(row => row.id), { readonly: true })).toEqual([trialId]);
    console.log('APPROVED_HANDOFF_RESULT ' + JSON.stringify({ workspaceId, jobId, runId, trialId, submitPid: submit.pid,
      workerPid: worker.pid, ...(retain ? { dir } : {}), issuerKey, original, other, accepted, refused, jobCount: 1, trialCount: 1, stateSha256: canonicalHash(before) }));
  } finally { if (!retain) cleanup(parent); }
}, 120_000);
