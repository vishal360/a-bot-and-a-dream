import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson, UUID } from '../src/ids';
import type { Artifact } from '../src/workspace';
import { cleanup, cli, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

function jobsCli(dir: string, command: string, ...args: string[]) {
  const child = Bun.spawnSync([process.execPath, join(WORKBENCH, 'src/jobs-cli.ts'), command, '--lab-dir', dir, ...args],
    { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
  if (child.exitCode !== 0) throw new Error(command + ' failed: ' + child.stdout + child.stderr);
  return JSON.parse(child.stdout.toString());
}

function publication(artifact: Artifact) {
  const { body, sha256, bytes, publishedAt } = artifact;
  expect(sha256).toBe(canonicalHash(body));
  expect(bytes).toBe(Buffer.byteLength(canonicalJson(body)));
  expect(new Date(publishedAt).toISOString()).toBe(publishedAt);
  return { sha256, bytes, publishedAt };
}

async function checkRetry(crashPoint: 'after-admission' | 'after-backtest-artifact') {
  const retain = process.env.ALGORY_RETRY_FIXTURE_PARENT;
  const parent = retain ? mkdtempSync(join(realpathSync.native(retain), 'fixture-')) : realpathSync.native(temp());
  const dir = join(parent, 'ws');
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const issuerKey = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
    const init = cli(['init', '--lab-dir', dir, '--approval-key', issuerKey]);
    expect(init).toMatchObject({ exitCode: 0, json: { initialized: true } });
    const workspaceId = init.json.sentinel.workspaceId;
    expect(workspaceId).toMatch(UUID);
    const run = 'approved-retry', hypothesis = 'synthetic-drift-demo', seed = 7, bars = 240, maxAttempts = 2;
    const hypothesisSha256 = canonicalHash(buildHypothesis({ name: hypothesis, seed, bars, references: [] }));
    const planSha256 = canonicalHash({ schema: 'synthetic-job-plan-v1', run, hypothesisSha256, seed, bars, maxAttempts, references: [] });
    const cutoff = new Date(Date.now() + 300_000).toISOString();
    const body = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
    const signature = sign(null, Buffer.from(canonicalJson(body)), privateKey).toString('hex');
    const approval = { hypothesisSha256, planSha256, cutoff, signature };
    const pins = { hypothesisSha256, planSha256, decisionSha256: canonicalHash({ ...body, signature }) };
    const job = jobsCli(dir, 'submit', '--run', run, '--hypothesis', hypothesis, '--seed', String(seed),
      '--bars', String(bars), '--max-attempts', String(maxAttempts), '--approval', JSON.stringify(approval)).job;
    expect(job.jobId).toMatch(UUID);
    expect(job).toMatchObject({ runName: run, state: 'queued', attempt: 1 });
    const { jobId, requestSha256 } = job;
    const status = () => jobsCli(dir, 'status', '--job', jobId).job;

    const crash = Bun.spawnSync([process.execPath, join(WORKBENCH, 'test/helpers/child-job.ts'),
      dir, jobId, 'sqlite', crashPoint, 'crash', '-'], { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
    expect(crash.success, crash.stdout.toString() + crash.stderr.toString()).toBe(false);
    expect(crash.stdout.toString()).not.toMatch(/RESULT |REFUSED /);
    expect(status()).toMatchObject({ jobId, requestSha256, attempt: 1, state: 'running',
      effectiveState: 'interrupted-unreconciled', worker: { pid: crash.pid } });
    const approvalReferences = [
      ['reference:fixture:approved-hypothesis', hypothesisSha256],
      ['reference:fixture:approved-plan', planSha256],
      ['reference:fixture:approval-decision', pins.decisionSha256],
    ];
    const { runId, trialId, publishedBeforeRetry } = await withWorkspace(dir, ws => {
      const record = ws.run(run)!;
      const trial = ws.registry.get(record.trialId);
      expect(trial).toMatchObject({ id: record.trialId, status: 'started', terminal: null });
      expect(ws.registry.list().map(row => row.id)).toEqual([trial.id]);
      expect(ws.latestCheckpointId(record.runId)).toEqual(expect.any(String));
      const result = ws.artifact(record.runId, 'backtest-result');
      if (crashPoint === 'after-admission') expect(result).toBeNull();
      else expect(result).not.toBeNull();
      expect(trial.inputs.filter(i => i.role === 'reference').map(i => [i.ref, i.sha256])).toEqual(approvalReferences);
      return { ...record, publishedBeforeRetry: result && publication(result) };
    }, { readonly: true });

    expect(jobsCli(dir, 'reconcile').interrupted).toEqual([jobId]);
    expect(status()).toMatchObject({ jobId, requestSha256, attempt: 1, state: 'interrupted',
      outcome: { trialId, trialStatus: 'started', durablePhase: crashPoint === 'after-admission' ? 'admitted' : 'result-published-unsealed', deadWorker: { pid: crash.pid } } });
    expect(jobsCli(dir, 'retry', '--job', jobId).job).toMatchObject({ jobId, requestSha256, state: 'queued', attempt: 2 });
    const worker = jobsCli(dir, 'work', '--job', jobId);
    expect(worker.results).toMatchObject([{ jobId, state: 'succeeded' }]);
    expect(status()).toMatchObject({ jobId, requestSha256, attempt: 2, state: 'succeeded',
      outcome: { trialId, trialStatus: 'completed', runStatus: 'completed' } });

    const { sealed, publishedAfterRetry } = await withWorkspace(dir, ws => {
      expect(ws.run(run)).toMatchObject({ runId, trialId });
      expect(ws.registry.list().map(row => row.id)).toEqual([trialId]);
      expect(ws.registry.verify(trialId)).toBe(true);
      const trial = ws.registry.get(trialId);
      expect(trial.inputs.filter(i => i.role === 'reference').map(i => [i.ref, i.sha256])).toEqual(approvalReferences);
      const result = ws.artifact(runId, 'backtest-result');
      expect(result).not.toBeNull();
      const publishedAfterRetry = publication(result!);
      if (publishedBeforeRetry) expect(publishedAfterRetry).toEqual(publishedBeforeRetry);
      expect(trial.terminal!.resultSha256).toBe(publishedAfterRetry.sha256);
      return { sealed: { trialSha256: trial.evaluationHash, resultSha256: trial.terminal!.resultSha256 }, publishedAfterRetry };
    }, { readonly: true });
    expect(jobsCli(dir, 'list').jobs.map((row: { jobId: string }) => row.jobId)).toEqual([jobId]);
    const reviewer = cli(['role-receipt', '--lab-dir', dir, '--run', run, '--role', 'reviewer']);
    expect(reviewer.exitCode).toBe(0);
    expect(reviewer.json.receipt.body.signedApproval).toEqual(pins);
    const reviewerReceiptSha256 = canonicalHash(reviewer.json.receipt.body);
    expect(reviewer.json.receipt.sha256).toBe(reviewerReceiptSha256);
    const handoff = cli(['approved-handoff', '--lab-dir', dir, '--job', jobId, '--approval', JSON.stringify(approval),
      '--hypothesis-sha256', hypothesisSha256, '--plan-sha256', planSha256, '--decision-sha256', pins.decisionSha256]);
    expect(handoff.exitCode).toBe(0);
    const accepted = handoff.json;
    expect(accepted).toMatchObject({ disposition: 'synthetic-evidence-only', jobId, runId, trialId,
      pins: { ...pins, ...sealed, reviewerReceiptSha256 },
      review: { runId, trialId, status: 'verified', signedApproval: pins, ...sealed, reviewerReceiptSha256 },
      portfolio: { runId, trialId, disposition: 'synthetic-evidence-only', resultSha256: sealed.resultSha256,
        reviewerReceiptSha256, verifiedReviewSha256: canonicalHash(accepted.review) },
      authority: { allocationAuthorized: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } });

    console.log('APPROVED_RETRY_RESULT ' + JSON.stringify({ dir, workspaceId, jobId, runId, trialId, issuerKey,
      original: { run, approval, pins }, crashPoint, publishedBeforeRetry, publishedAfterRetry,
      crashPid: crash.pid, crashExitCode: crash.exitCode, crashSignal: crash.signalCode,
      workerPid: worker.worker.pid, attempt: 2, accepted, jobCount: 1, trialCount: 1 }));
  } finally { if (!retain) cleanup(parent); }
}

test('a signed job retries the admitted trial and delivers the original approval to Reviewer and portfolio',
  () => checkRetry('after-admission'), 120_000);

test('a signed job retries after result publication and delivers the original approval to Reviewer and portfolio',
  () => checkRetry('after-backtest-artifact'), 120_000);
