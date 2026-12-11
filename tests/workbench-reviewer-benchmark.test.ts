import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentUsageLedger } from '../src/agent-usage';
import { sha256Hex } from '../src/paper-release-manifest';
import { buildReviewerPacket, deterministicVerdict, gradeReviewerPredictions, reviewerBaseline, reviewerUsageRole,
  type ReviewerEvidence } from '../research/workbench/src/reviewer-benchmark';
import { dispatchWorkbenchReviewer, verifyWorkbenchReviewerDispatch } from '../scripts/workbench-reviewer-dispatch';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';

const from = '2026-12-05T01:00:00.000Z', to = '2026-12-05T01:10:00.000Z', model = 'reviewer-test';
const base: ReviewerEvidence = {
  decision: { time: from, latestInputClose: from },
  execution: { nextOpen: from, fillTime: from, reportedQty: '1', executedQty: '1.00000' },
  funding: { position: '-1', rate: '0.01', mark: '100.00', cashflow: '1' },
  trials: { complete: true, attempted: ['a', 'b'], reported: ['b', 'a'] },
  binding: { expectedSha256: 'a'.repeat(64), observedSha256: 'a'.repeat(64) },
};
const failureWithMissingBinding = { ...base, funding: { ...base.funding, cashflow: '0.99999999' },
  binding: { ...base.binding, observedSha256: null },
};
const witnessFixture = () => buildReviewerPacket([
  { sourceId: 'clean', evidence: base, gold: { verdict: 'accept', issueCodes: [] } },
  { sourceId: 'failure-and-missing', evidence: failureWithMissingBinding, gold: { verdict: 'reject', issueCodes: ['FUNDING_VALUE'] } },
]);

test('the provider packet is blind and exact funding and unknown facts both contribute to the witness', () => {
  const { packet, key, packetSha256 } = witnessFixture();
  const predictions = reviewerBaseline(packet), encoded = JSON.stringify(packet);
  expect(encoded).not.toContain('failure-and-missing');
  expect(encoded).not.toContain('FUNDING_VALUE');
  expect(encoded).not.toContain('issueCodes');
  expect(predictions.packetSha256).toBe(packetSha256);
  const graded = gradeReviewerPredictions(packet, key, predictions);
  expect(graded).toMatchObject({ totalCases: 2, exactCases: 2, falseAccepts: 0, qualityPass: true, approval: false });
  const reject = predictions.cases.find(row => row.verdict === 'reject')!;
  expect(reject).toMatchObject({ issueCodes: ['FUNDING_VALUE'], unknownFields: ['/binding/observedSha256'] });
  expect(reject.citations).toEqual(['/binding/observedSha256', '/funding/cashflow', '/funding/mark', '/funding/position', '/funding/rate']);
  expect(deterministicVerdict({ ...base, execution: { ...base.execution, nextOpen: '2026-12-05T01:00:00.001Z' } }).issueCodes).toEqual(['PHANTOM_FILL']);
  expect(() => deterministicVerdict({ ...base, decision: { ...base.decision, time: '2026-02-30T01:00:00.000Z' } })).toThrow('Invalid reviewer evidence');
});

test('missing, incorrect or irrelevant citations cannot pass, and duplicate or foreign cases refuse the run', () => {
  const { packet, key } = witnessFixture(), answer = reviewerBaseline(packet);
  const bad = { ...answer, cases: answer.cases.map(item => item.verdict === 'reject' ? { ...item, citations: ['/decision/time'] } : item) };
  const witness = gradeReviewerPredictions(packet, key, bad);
  expect(witness.qualityPass).toBe(false);
  expect(witness.cases.some(item => item.status === 'wrong-witness')).toBe(true);
  const hallucinatedAccept = { ...answer, cases: answer.cases.map(item => item.verdict === 'reject' ? { ...item, verdict: 'accept' } : item) };
  expect(gradeReviewerPredictions(packet, key, hallucinatedAccept).falseAccepts).toBe(1);
  expect(gradeReviewerPredictions(packet, key, { ...answer, cases: [] }).cases.every(row => row.status === 'missing')).toBe(true);
  expect(() => gradeReviewerPredictions(packet, key, { ...answer, packetSha256: '0'.repeat(64) })).toThrow('Invalid reviewer prediction envelope');
  expect(() => gradeReviewerPredictions(packet, key, { ...answer, cases: [answer.cases[0], answer.cases[0]] })).toThrow('duplicate');
  expect(() => gradeReviewerPredictions(packet, { ...key, cases: key.cases.map(item => ({ ...item, verdict: 'accept' })) }, answer))
    .toThrow('contradicts the evidence rubric');
});

test('abstentions use the verified verdict, even when a known failure coexists with a missing fact', () => {
  const { packet, key } = buildReviewerPacket([
    { sourceId: 'clean', evidence: base, gold: { verdict: 'accept', issueCodes: [] } },
    { sourceId: 'failure-and-missing', evidence: failureWithMissingBinding, gold: { verdict: 'reject', issueCodes: ['FUNDING_VALUE'] } },
    { sourceId: 'missing-only', evidence: { ...base, binding: failureWithMissingBinding.binding },
      gold: { verdict: 'insufficient-evidence', issueCodes: ['EVIDENCE_MISSING'] } },
  ]);
  const baseline = reviewerBaseline(packet);
  const abstention = baseline.cases.find(row => row.verdict === 'insufficient-evidence')!;
  const allAbstain = { ...baseline, cases: baseline.cases.map(({ caseId }) => ({ ...abstention, caseId })) };
  const grade = gradeReviewerPredictions(packet, key, allAbstain);
  expect(grade).toMatchObject({ schema: 'algory-reviewer-benchmark-report-v2', qualityPass: false,
    answerableCases: 2, answerableAbstentions: 2, exactCases: 1, falseAccepts: 0 });
  expect(grade.cases.filter(row => row.status === 'answerable-abstention')).toHaveLength(2);
  const legacy = gradeReviewerPredictions(packet, key, allAbstain, undefined, 1);
  expect(legacy).not.toHaveProperty('answerableAbstentions');
  expect(legacy.cases.filter(row => row.status === 'wrong-findings')).toHaveLength(2);

  const allAccept = { ...baseline, cases: baseline.cases.map(row => ({ ...row, verdict: 'accept' })) };
  expect(gradeReviewerPredictions(packet, key, allAccept)).toMatchObject({
    falseAccepts: 2, knownFailureFalseAccepts: 1, answerableAbstentions: 0, qualityPass: false,
  });
  const invalidOrMissing = { ...allAbstain, cases: [{ ...allAbstain.cases.find(row => row.caseId !== abstention.caseId)!,
    citations: ['/binding/observedSha256', '/binding/observedSha256'] }] };
  const incomplete = gradeReviewerPredictions(packet, key, invalidOrMissing);
  expect(incomplete).toMatchObject({ answerableCases: 2, answerableAbstentions: 0, exactCases: 0, qualityPass: false });
  expect(incomplete.cases.map(row => row.status).sort()).toEqual(['invalid', 'missing', 'missing']);
});

test('the CLI reads a separately pinned usage snapshot and enforces the frozen reviewer budget', () => {
  const temporary = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-reviewer-benchmark-'));
  const db = new Database(join(temporary, 'usage.sqlite'));
  try {
    const { packet, key, packetSha256 } = witnessFixture();
    const ledger = new AgentUsageLedger(db, JSON.stringify({
      version: 'fixture-rate', dailyMicros: 10000,
      models: { [model]: { inputMicrosPerMillion: 1_000_000, outputMicrosPerMillion: 2_000_000, cachedMicrosPerMillion: 0, reserveMicros: 500 } },
    }));
    const attempt = db.transaction(() => ledger.reserve(from.slice(0, 10), from, model, reviewerUsageRole(packetSha256), 0))();
    ledger.finish(attempt, 'response', { promptTokenCount: 100, candidatesTokenCount: 40, totalTokenCount: 140 });
    const retry = db.transaction(() => ledger.reserve(from.slice(0, 10), to, model, reviewerUsageRole(packetSha256), 1))();
    ledger.finish(retry, 'http-error');
    db.close();
    const fixture = (name: string, body: unknown) => {
      const file = join(temporary, name), text = JSON.stringify(body);
      writeFileSync(file, text, { flag: 'wx' });
      return [file, sha256Hex(text)];
    };
    const answers = { ...reviewerBaseline(packet), model, attemptIds: [attempt.id] };
    const material = [...fixture('packet.json', packet), ...fixture('key.json', key)];
    const prediction = fixture('predictions.json', answers);
    const path = join(temporary, 'usage.sqlite'), usagePin = sha256Hex(readFileSync(path));
    const plan = { schema: 'algory-reviewer-cost-plan-v1', packetSha256, model, from, to, maximumCostMicros: '180' };
    const run = (predictions: string[], ...args: string[]) => {
      const out = Bun.spawnSync([process.execPath, resolve('scripts/workbench-reviewer-benchmark.ts'), 'grade', ...material, ...predictions, ...args]);
      return { status: out.exitCode, text: out.stdout.toString() + out.stderr.toString() };
    };
    expect(run(prediction).status).toBe(1);
    const accepted = run(prediction, '--ledger', path, usagePin, ...fixture('plan-ok.json', plan));
    expect(accepted.status).toBe(0);
    expect(JSON.parse(accepted.text)).toMatchObject({
      qualityPass: true, approval: false, cost: { status: 'ledger-estimate', costMicros: '180', withinFrozenBudget: true, billedCostVerified: false },
    });
    const tooCostly = run(prediction, '--ledger', path, usagePin, ...fixture('plan-low.json', { ...plan, maximumCostMicros: '179' }));
    expect(tooCostly.status).toBe(1);
    expect(JSON.parse(tooCostly.text).cost.withinFrozenBudget).toBe(false);
    const wrongWindow = run(prediction, '--ledger', path, usagePin, ...fixture('plan-wrong.json', { ...plan, from: '2026-12-05T01:00:00.001Z' }));
    expect(wrongWindow).toMatchObject({ status: 2, text: expect.stringContaining('Usage receipt does not match') });
    const withRetry = fixture('plan-retry.json', { ...plan, to: '2026-12-05T01:11:00.000Z' });
    expect(run(prediction, '--ledger', path, usagePin, ...withRetry).status).toBe(2);
    const unpriced = run(fixture('predictions-retry.json', { ...answers, attemptIds: [attempt.id, retry.id] }),
      '--ledger', path, usagePin, ...withRetry);
    expect(unpriced.status).toBe(1);
    expect(JSON.parse(unpriced.text)).toMatchObject({ qualityPass: true, cost: { status: 'unknown', costMicros: null, withinFrozenBudget: null } });
  } finally {
    db.close(false);
    rmSync(temporary, { recursive: true, force: true });
  }
});

const requestedModel = 'gemini-reviewer-fixture', responseModel = 'gemini-reviewer-fixture-001';
const benchmarkPrompt = (digest: string) => `Fixture prompt for ${digest}`;
const pin = (bytes: Buffer) => ({ bytes, sha256: sha256Hex(bytes) });
const jsonPin = (body: unknown) => pin(Buffer.from(JSON.stringify(body)));
function dispatchFixture(root: string, maximumCostMicros = '300') {
  const { packet, packetSha256, key } = witnessFixture();
  const plan = { schema: 'algory-reviewer-cost-plan-v1', packetSha256, model: requestedModel, from, to, maximumCostMicros };
  const costPlan = jsonPin(plan);
  const card = { schema: 'algory-reviewer-gemini-rate-v1', costPlanSha256: costPlan.sha256, model: requestedModel,
    responseModelVersion: responseModel, inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000 };
  const output = { modelVersion: responseModel, responseId: 'provider-fixture', usageMetadata: {
    promptTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 10, cachedContentTokenCount: 20, totalTokenCount: 150,
  }, candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [
    { text: JSON.stringify(reviewerBaseline(packet)), thoughtSignature: 'fixture-thought-signature' },
  ] } }] };
  return { plan, card, key, packet, output, inputs: { packet: jsonPin(packet), costPlan,
    rateCard: jsonPin(card), apiKey: 'fixture-api-key-12345', root } };
}

test('bounded Reviewer dispatch sends only the blind packet and grants readback of the exact priced record', async () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-reviewer-dispatch-'));
  try {
    const fixture = dispatchFixture(root);
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    let reservedAtDispatch: unknown;
    const fetcher = async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      const [run] = readdirSync(root);
      const ledger = new Database(join(root, run, 'usage.sqlite'), { readonly: true });
      try {
        reservedAtDispatch = ledger.query('SELECT id, reserved_micros, outcome FROM agent_model_attempts').get();
      } finally { ledger.close(); }
      return Response.json(fixture.output);
    };
    const [first, second] = await Promise.allSettled(Array.from({ length: 2 }, () =>
      dispatchWorkbenchReviewer(fixture.inputs, benchmarkPrompt, fetcher, () => from)));
    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    if (first.status !== 'fulfilled') throw first.reason;
    const result = first.value;
    expect(calls).toHaveLength(1);
    expect(reservedAtDispatch).toEqual({ id: result.attemptId, reserved_micros: 300, outcome: null });
    expect(calls[0].url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${requestedModel}:generateContent`);
    expect(calls[0].init).toMatchObject({ method: 'POST', redirect: 'error' });
    const request = readFileSync(join(result.directory, 'request.json'), 'utf8');
    expect(Buffer.from(calls[0].init!.body as Uint8Array).toString()).toBe(request);
    expect(request).not.toContain(fixture.inputs.apiKey);
    expect(request).not.toContain('issueCodes');
    expect(request).not.toContain('attemptIds');
    expect(result).toMatchObject({ state: 'captured', responseModelVersion: responseModel,
      costMicros: '190', withinFrozenBudget: true, approval: false, billedCostVerified: false });
    const receipt = { ...fixture.inputs, receiptSha256: result.receiptFileSha256 };
    expect(verifyWorkbenchReviewerDispatch(receipt, benchmarkPrompt)).toMatchObject({
      attemptId: result.attemptId, costMicros: '190', predictionCount: 2, withinFrozenBudget: true,
    });
    const predictionsFile = join(result.directory, 'predictions.json');
    const predictions = JSON.parse(readFileSync(predictionsFile, 'utf8'));
    expect(gradeReviewerPredictions(fixture.packet, fixture.key, predictions)).toMatchObject({ model: requestedModel, qualityPass: true });
    expect(verifyWorkbenchReviewerDispatch({ ...receipt }, benchmarkPrompt).attemptId).toBe(predictions.attemptIds[0]);
    writeFileSync(predictionsFile, JSON.stringify({ ...predictions, cases: [] }));
    expect(() => verifyWorkbenchReviewerDispatch(receipt, benchmarkPrompt)).toThrow('pinned digest');
    const reserialized = pin(Buffer.from(JSON.stringify(fixture.plan, null, 2)));
    await expect(dispatchWorkbenchReviewer({ ...fixture.inputs, costPlan: reserialized,
      rateCard: jsonPin({ ...fixture.card, costPlanSha256: reserialized.sha256 }) }, benchmarkPrompt, fetcher, () => from)).rejects.toThrow('EEXIST');
    expect(calls).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Reviewer dispatch refuses substituted or expired material before touching the transport', async () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-reviewer-preflight-'));
  try {
    const { inputs, card } = dispatchFixture(root);
    let calls = 0;
    const transport = async () => { calls++; throw new Error('Unexpected dispatch'); };
    await expect(dispatchWorkbenchReviewer({ ...inputs, apiKey: undefined }, benchmarkPrompt, transport, () => from)).rejects.toThrow('dedicated');
    await expect(dispatchWorkbenchReviewer(inputs, benchmarkPrompt, transport, () => to)).rejects.toThrow('frozen');
    await expect(dispatchWorkbenchReviewer({ ...inputs, rateCard: jsonPin({ ...card, costPlanSha256: '0'.repeat(64) }) },
      benchmarkPrompt, transport, () => from)).rejects.toThrow('price card');
    await expect(dispatchWorkbenchReviewer({ ...inputs, packet: { ...inputs.packet, sha256: '0'.repeat(64) } },
      benchmarkPrompt, transport, () => from)).rejects.toThrow('retained pin');
    expect(calls).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('paid attempts retain valid tokens on bad output and carry unknown usage or exceeded budget into the receipt', async () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-reviewer-dispositions-'));
  try {
    const cases = ['wrong-model', 'missing-model', 'http', 'transport', 'unknown-usage', 'over-budget', 'duplicate-case', 'oversized', 'bad-json'] as const;
    for (const name of cases) {
      const fixture = dispatchFixture(join(root, name), name === 'over-budget' ? '189' : '300');
      const unverifiedModel = name === 'wrong-model' || name === 'missing-model';
      const identityResponse = JSON.stringify({ ...fixture.output,
        modelVersion: name === 'missing-model' ? undefined : 'gemini-different' }, null, 2) + '\n';
      const transport = async () => {
        if (name === 'transport') throw new Error('ambiguous transport result');
        if (name === 'http') return new Response('provider error', { status: 429 });
        if (name === 'oversized') return new Response(' '.repeat(256 * 1024 + 1));
        if (name === 'bad-json') return new Response('{');
        if (unverifiedModel) return new Response(identityResponse);
        if (name === 'unknown-usage') return Response.json({ ...fixture.output, usageMetadata: null });
        if (name === 'duplicate-case') {
          const answer = reviewerBaseline(fixture.packet);
          return Response.json({ ...fixture.output, candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [
            { text: JSON.stringify({ ...answer, cases: [answer.cases[0], answer.cases[0]] }) },
          ] } }] });
        }
        return Response.json(fixture.output);
      };
      const result = await dispatchWorkbenchReviewer(fixture.inputs, benchmarkPrompt, transport, () => from);
      const accounting = readShadowModelCosts(join(result.directory, 'usage.sqlite'), result.usageSha256,
        reviewerUsageRole(result.packetSha256), from, to);
      expect(accounting.attempts).toHaveLength(1);
      expect(accounting.attempts[0].id).toBe(result.attemptId);
      if (unverifiedModel) {
        expect(result).toMatchObject({ state: 'unverified-response', model: requestedModel, rateCardSha256: fixture.inputs.rateCard.sha256,
          predictionsFileSha256: null, rawResponseSha256: sha256Hex(identityResponse), costMicros: null, withinFrozenBudget: null });
        expect(readFileSync(join(result.directory, 'response.json'), 'utf8')).toBe(identityResponse);
        expect(existsSync(join(result.directory, 'predictions.json'))).toBe(false);
        expect(accounting).toMatchObject({ unpriced: 1, costMicros: null, attempts: [{ model: requestedModel, outcome: 'unverified-model',
          rate: { inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, reserveMicros: 300 },
          usage: { prompt: 100, cached: 20, output: 40, thoughts: 10 }, estimatedMicros: null }] });
      } else if (name === 'duplicate-case') {
        expect(result).toMatchObject({ state: 'unverified-response', predictionsFileSha256: null, costMicros: '190', withinFrozenBudget: true });
        expect(accounting.attempts[0]).toMatchObject({ outcome: 'response', estimatedMicros: 190 });
      } else if (name === 'oversized' || name === 'bad-json') {
        expect(result).toMatchObject({ state: 'unverified-response', predictionsFileSha256: null, costMicros: null,
          rawResponseSha256: name === 'oversized' ? null : sha256Hex('{') });
      } else if (name === 'unknown-usage' || name === 'over-budget') {
        expect(result).toMatchObject({ state: 'captured', withinFrozenBudget: name === 'over-budget' ? false : null });
        expect(verifyWorkbenchReviewerDispatch({ ...fixture.inputs, receiptSha256: result.receiptFileSha256 }, benchmarkPrompt).withinFrozenBudget)
          .toBe(result.withinFrozenBudget);
      } else {
        expect(result).toMatchObject({ state: `${name}-error`, predictionsFileSha256: null, costMicros: null });
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
