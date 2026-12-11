import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyAuctionResult, type auctionResult } from '../src/archived-auction-fixture';
import { JobStore } from '../src/job-store';
import { workJobs } from '../src/jobs';
import { verifiedFixtureSeal } from '../src/role-workflow';
import { buildHypothesis, type SyntheticReference } from '../src/hypothesis';
import { canonicalHash, canonicalJson, sha256 } from '../src/ids';
import { cleanup, cli, temp, withWorkspace, WORKBENCH } from './helpers/fixtures';

const archive = resolve(WORKBENCH, '../../data/funding-evidence/btc-stage-a-funded-candidate-family-20261205');
const sourceSha256 = 'd4895a98c999a8c4404fab1dce3eab417a9e779c3b631043dd4fb78c0dfb4bbf';
const family = 'btc-hourly-failed-auction-v1';
const hypothesisName = 'synthetic-drift-demo';
const seed = 7, barCount = 240, maxAttempts = 1;

function writeJson(directory: string, name: string, value: unknown) {
  const file = join(directory, name + '.json');
  writeFileSync(file, JSON.stringify(value) + '\n', { flag: 'wx' });
  return file;
}

function fixture(dir: string) {
  const directory = join(dir, 'auction-fixture');
  mkdirSync(directory);
  // The prior exit-and-next-signal case: qualifying closes at 6, 10 and 11.
  // The exit decision at 10 must ignore that signal; 11 can enter at the next open.
  const changes = new Map([[6, [96, 108]], [10, [92, 107]], [11, [88, 106]]]);
  const bars = Array.from({ length: barCount }, (_, hour) => {
    const [low, close] = changes.get(hour) ?? [100, 108];
    const high = 112;
    return { timeMs: hour * 3_600_000, open: Math.floor((low + high) / 2), high, low, close };
  });
  const barsFile = writeJson(directory, 'bars', bars);
  const barsSha256 = sha256(readFileSync(barsFile));
  const spec = {
    schema: 'btc-archived-auction-execution-fixture-v1', market: 'lighter-btc-1', synthetic: true, developmentOnly: true,
    rule: { family, priorLowHours: 6, signal: 'low-below-prior-low-and-close-above-prior-low', closeLocation: 'top-quartile',
      entry: 'next-open-long', exitDecisionReentry: false, holdHours: 4 },
    hypothesis: 'A completed BTC hour that breaches a recent low and closes back above it may mean-revert.',
    sourceSha256, barsSha256,
  };
  const specFile = writeJson(directory, 'spec', spec);
  const references = [{ id: 'fixture:auction-spec', sha256: sha256(readFileSync(specFile)) },
    { id: 'fixture:auction-source', sha256: sourceSha256 }, { id: 'fixture:auction-bars', sha256: barsSha256 }];
  return { references, specFile, barsFile };
}

function jobs(dir: string, command: string, ...args: string[]) {
  const child = Bun.spawnSync([process.execPath, join(WORKBENCH, 'src/jobs-cli.ts'), command, '--lab-dir', dir, ...args],
    { cwd: WORKBENCH, stdout: 'pipe', stderr: 'pipe' });
  const stdout = child.stdout.toString();
  expect(stdout, child.stderr.toString()).not.toBe('');
  return { exitCode: child.exitCode, json: JSON.parse(stdout) };
}

function submit(dir: string, run: string, refs: SyntheticReference[], approval?: unknown) {
  return jobs(dir, 'submit', '--run', run, '--hypothesis', hypothesisName, '--seed', String(seed), '--bars', String(barCount),
    '--max-attempts', String(maxAttempts), ...refs.flatMap(r => ['--ref', r.id + '=' + r.sha256]),
    ...(approval === undefined ? [] : ['--approval', JSON.stringify(approval)]));
}

function signedFixture(parent: string) {
  const dir = join(parent, 'ws'), run = 'archived-auction';
  const keys = generateKeyPairSync('ed25519');
  const issuerKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const init = cli(['init', '--lab-dir', dir, '--approval-key', issuerKey]);
  expect(init).toMatchObject({ exitCode: 0, json: { initialized: true } });
  const workspaceId = init.json.sentinel.workspaceId;
  const files = fixture(dir);
  const hypothesisSha256 = canonicalHash(buildHypothesis({ name: hypothesisName, seed, bars: barCount }));
  const plan = { schema: 'synthetic-job-plan-v1', run, hypothesisSha256, seed, bars: barCount, maxAttempts, references: files.references };
  const planSha256 = canonicalHash(plan), cutoff = new Date(Date.now() + 300_000).toISOString();
  const body = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
  const signature = sign(null, Buffer.from(canonicalJson(body)), keys.privateKey).toString('hex');
  const approval = { hypothesisSha256, planSha256, cutoff, signature };
  writeJson(parent, 'keys', { issuerKey });
  writeJson(parent, 'frozen-plan', plan);
  writeJson(parent, 'body', body);
  writeJson(parent, 'approval', approval);
  return { dir, run, workspaceId, approval, pins: { hypothesisSha256, planSha256, decisionSha256: canonicalHash({ ...body, signature }) }, ...files };
}

test.skipIf(!existsSync(archive))('signed auction job executes the archived schedule on one synthetic tape', async () => {
  const retain = process.env.ALGORY_AUCTION_FIXTURE_PARENT;
  const parent = retain ? mkdtempSync(join(realpathSync.native(retain), 'fixture-')) : realpathSync.native(temp());
  try {
    const { dir, run, workspaceId, approval, pins, references } = signedFixture(parent);
    const unsigned = submit(dir, run, references);
    expect(unsigned).toMatchObject({ exitCode: 1, json: { refused: true } });
    expect(unsigned.json.error).toMatch(/approv|sign/i);
    const refusals = [{ input: 'missing approval', error: unsigned.json.error }];
    for (const original of references) {
      const substituted = references.map(r => r === original ? { ...r, sha256: sha256('substitution') } : r);
      const refused = submit(dir, run, substituted, approval);
      expect(refused).toMatchObject({ exitCode: 1, json: { refused: true } });
      expect(refused.json.error).toMatch(/digest|mismatch|pin/i);
      refusals.push({ input: original.id, error: refused.json.error });
    }
    expect(jobs(dir, 'list')).toMatchObject({ exitCode: 0, json: { jobs: [] } });
    await withWorkspace(dir, ws => expect(ws.registry.list()).toHaveLength(0), { readonly: true });
    writeJson(parent, 'before-admission', { refusals, jobs: 0, trials: 0 });

    const submitted = submit(dir, run, references, approval);
    expect(submitted).toMatchObject({ exitCode: 0, json: { job: { state: 'queued' } } });
    const { jobId, submittedAt } = submitted.json.job;
    expect(submittedAt < approval.cutoff).toBe(true);
    const worked = jobs(dir, 'work', '--job', jobId);
    expect(worked, JSON.stringify(worked.json.jobs)).toMatchObject({ exitCode: 0, json: { results: [{ jobId, state: 'succeeded' }] } });

    const evidence = await withWorkspace(dir, ws => {
      const record = ws.run(run)!;
      const trial = ws.registry.get(record.trialId);
      expect(ws.registry.list().map(t => t.id)).toEqual([trial.id]);
      expect(ws.registry.verify(trial.id)).toBe(true);
      expect(trial.admittedAt >= submittedAt).toBe(true);
      const result = ws.artifact(record.runId, 'backtest-result')!;
      expect(trial.terminal?.resultSha256).toBe(canonicalHash(result.body));
      expect(trial.candidates).toMatchObject([{ strategyId: family, artifactHash: sourceSha256,
        params: { priorLowHours: 6, holdHours: 4 } }]);
      const expectedPositions = Array<boolean>(barCount).fill(false);
      expectedPositions.fill(true, 7, 11);
      expectedPositions.fill(true, 12, 16);
      expect(result.body).toMatchObject({ agent: 'archived-auction-worker-v1', trialId: trial.id, bars: barCount, first: 7,
        positions: expectedPositions, positionsSha256: sha256(JSON.stringify(expectedPositions)),
        specSha256: references[0].sha256, sourceSha256, barsSha256: references[2].sha256 });
      const sealedRefs = trial.inputs.filter(i => i.role === 'reference').map(i => [i.ref, i.sha256]);
      expect(sealedRefs).toEqual([...references.map(r => ['reference:' + r.id, r.sha256]),
        ['reference:fixture:approved-hypothesis', pins.hypothesisSha256], ['reference:fixture:approved-plan', pins.planSha256],
        ['reference:fixture:approval-decision', pins.decisionSha256]]);
      writeJson(parent, 'backtest-result', result.body);
      writeJson(parent, 'review', ws.artifact(record.runId, 'review')!.body);
      return { jobId, runId: record.runId, trialId: trial.id, workspaceId, submittedAt, admittedAt: trial.admittedAt,
        resultSha256: result.sha256, trialSha256: trial.evaluationHash, pins };
    }, { readonly: true });

    const reviewer = cli(['role-receipt', '--lab-dir', dir, '--run', run, '--role', 'reviewer']);
    expect(reviewer).toMatchObject({ exitCode: 0, json: { status: 'verified', receipt: { body: { signedApproval: pins } } } });
    writeJson(parent, 'reviewer-receipt', reviewer.json);
    const handoff = cli(['approved-handoff', '--lab-dir', dir, '--job', jobId, '--approval', JSON.stringify(approval),
      '--hypothesis-sha256', pins.hypothesisSha256, '--plan-sha256', pins.planSha256, '--decision-sha256', pins.decisionSha256]);
    expect(handoff).toMatchObject({ exitCode: 0, json: { disposition: 'synthetic-evidence-only', jobId, trialId: evidence.trialId,
      review: { reviewerReceiptSha256: reviewer.json.receipt.sha256, resultSha256: evidence.resultSha256 },
      authority: { allocationAuthorized: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } } });
    writeJson(parent, 'approved-handoff', handoff.json);
    writeJson(parent, 'result', evidence);
  } finally { if (!retain) cleanup(parent); }
}, 120_000);

for (const file of ['barsFile', 'specFile'] as const) {
  test.skipIf(!existsSync(archive))('worker refuses changed ' + file + ' bytes after signed submit', async () => {
    const parent = realpathSync.native(temp());
    try {
      const signed = signedFixture(parent);
      const queued = submit(signed.dir, signed.run, signed.references, signed.approval);
      expect(queued).toMatchObject({ exitCode: 0, json: { job: { state: 'queued' } } });
      // JSON content still parses identically. Only a check of the signed raw bytes detects this.
      writeFileSync(signed[file], ' ', { flag: 'a' });
      const { jobId } = queued.json.job;
      const work = jobs(signed.dir, 'work', '--job', jobId);
      expect(work).toMatchObject({ exitCode: 0, json: { results: [{ jobId, state: 'failed' }] } });
      expect(work.json.jobs[0].outcome.error).toMatch(/digest|mismatch|pin|hash/i);
      await withWorkspace(signed.dir, ws => expect(ws.registry.list()).toHaveLength(0), { readonly: true });
    } finally { cleanup(parent); }
  }, 60_000);
}

test('unsigned workspaces cannot queue this execution fixture', async () => {
  const parent = realpathSync.native(temp()), dir = join(parent, 'ws');
  try {
    expect(cli(['init', '--lab-dir', dir])).toMatchObject({ exitCode: 0 });
    const { references } = fixture(dir);
    const refused = submit(dir, 'unsigned-auction', references);
    expect(refused).toMatchObject({ exitCode: 1, json: { refused: true } });
    expect(refused.json.error).toMatch(/signed|approval/i);
    expect(jobs(dir, 'list')).toMatchObject({ exitCode: 0, json: { jobs: [] } });
    await withWorkspace(dir, ws => expect(ws.registry.list()).toHaveLength(0), { readonly: true });
  } finally { cleanup(parent); }
}, 30_000);

test.skipIf(!existsSync(archive))('Reviewer rejects a rehashed long at exit open 11 despite a matching seal', async () => {
  const parent = realpathSync.native(temp());
  try {
    const { dir, run, references, approval, pins } = signedFixture(parent);
    const queued = submit(dir, run, references, approval);
    expect(queued).toMatchObject({ exitCode: 0, json: { job: { state: 'queued' } } });
    const { jobId } = queued.json.job;

    const evidence = await withWorkspace(dir, async ws => {
      const store = JobStore.open(ws)!;
      const publish = ws.publish.bind(ws);
      let original: Awaited<ReturnType<typeof auctionResult>> | undefined;
      // Inject the wrong position only on this workspace instance, upstream of both
      // artifact hashing and trial sealing. All reads, seals and reviews are real.
      ws.publish = (id, kind, body) => {
        if (kind !== 'backtest-result') return publish(id, kind, body);
        original = body as Awaited<ReturnType<typeof auctionResult>>;
        const positions = [...original.positions];
        positions[11] = true;
        return publish(id, kind, { ...original, positions, positionsSha256: sha256(JSON.stringify(positions)) });
      };
      try {
        await workJobs(ws, store, { jobId });
        if (!original) throw new Error('Worker did not publish a position vector');
        const job = store.view(jobId)!;
        const request = store.request(jobId);
        const record = ws.run(run)!;
        const artifact = ws.artifact(record.runId, 'backtest-result')!;
        const altered = artifact.body as typeof original;
        expect(original.positions).toHaveLength(240);
        expect(original.positions[11]).toBe(false);
        expect(altered.positions).toHaveLength(original.positions.length);
        const changedOpens = original.positions.flatMap((long, i) => long === altered.positions[i] ? [] : [i]);
        expect(changedOpens).toEqual([11]);
        expect(altered.positions[11]).toBe(true);
        expect(altered.positionsSha256).toBe(sha256(JSON.stringify(altered.positions)));
        expect(altered.positionsSha256).not.toBe(original.positionsSha256);
        expect(altered).toEqual({ ...original, positions: altered.positions, positionsSha256: altered.positionsSha256 });
        expect(artifact.sha256).toBe(canonicalHash(altered));
        const seal = verifiedFixtureSeal(ws, record, artifact.sha256);
        const acceptsOriginal = verifyAuctionResult(ws, request.hypothesis, original);
        const acceptsAltered = verifyAuctionResult(ws, request.hypothesis, altered);
        expect(acceptsOriginal).toBe(true);
        expect(acceptsAltered).toBe(false);
        expect(job.events.map(e => e.state)).toEqual(['queued', 'running', 'failed']);
        expect(job.outcome?.error).toBe('Independent reviewer could not reproduce the sealed archived auction positions');
        expect(ws.roleReceipt(record.runId, 'reviewer')).toBeNull();
        expect(ws.artifact(record.runId, 'review')).toBeNull();
        return { jobId, trialId: record.trialId, signedApproval: pins, references,
          changedOpens, positionsChecked: altered.positions.length, open11: { original: false, altered: true },
          originalPositionsSha256: original.positionsSha256, alteredPositionsSha256: altered.positionsSha256,
          originalResultSha256: canonicalHash(original), sealedAlteredResultSha256: artifact.sha256,
          verifiedSeal: seal, acceptsOriginal, acceptsAltered, events: job.events.map(e => e.state),
          refusal: job.outcome?.error, reviewerReceipt: null, reviewArtifact: null };
      } finally { store.close(); }
    });
    console.log('AUCTION_EXIT_REVIEW_CONTROL ' + JSON.stringify(evidence));
  } finally { cleanup(parent); }
}, 60_000);
