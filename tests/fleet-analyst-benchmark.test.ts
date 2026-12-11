import { test, expect } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { dispatchFleetAnalyst, fleetAnalystFixture, verifyFleetAnalystDispatch } from '../scripts/fleet-analyst-benchmark';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { digestFile } from '../src/backup-verification';
import { fleetAnalystBaseline, gradeFleetAnalyst, parseFleetAnalystPacket } from '../src/fleet-analyst-benchmark';
import { DecisionJournal } from '../src/journal';
import { sha256Hex } from '../src/paper-release-manifest';
import { Store } from '../src/store';

const fixture = fleetAnalystFixture();
const baseline = fleetAnalystBaseline(fixture);
const temp = () => mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-fleet-analyst-'));
const pin = (value: unknown) => {
  const bytes = Buffer.from(JSON.stringify(value));
  return { bytes, sha256: sha256Hex(bytes) };
};

test('the Fleet baseline uses the exact cutoff, distinguishes zero from unknown and cites the complete check inventory', () => {
  const answer = (caseIndex: number, question: string) => baseline.cases[caseIndex].answers.find(row => row.question === question);
  expect(answer(0, 'samples')).toMatchObject({ status: 'known', value: 0, citations: ['fleet-1:samples'] });
  expect(answer(0, 'fundingRate')).toMatchObject({ status: 'known', value: -0.0000127 });
  expect(answer(0, 'recordedFailedChecks')).toMatchObject({ status: 'known', value: ['check:1:spread-limit'],
    citations: ['fleet-1:risk-check-inventory', 'fleet-1:check:0:book-ready', 'fleet-1:check:1:spread-limit'] });
  expect(answer(1, 'recordedFailedChecks')).toMatchObject({ status: 'known', value: [] });
  expect(answer(2, 'bestBid')).toEqual({ question: 'bestBid', status: 'unknown' });
  expect(answer(2, 'mark')).toEqual({ question: 'mark', status: 'unknown' });
  expect(answer(3, 'bestAsk')).toEqual({ question: 'bestAsk', status: 'unknown' });
  expect(answer(5, 'bestAsk')).toMatchObject({ status: 'known' });
  expect(answer(5, 'recordedFailedChecks')).toEqual({ question: 'recordedFailedChecks', status: 'unknown' });
  expect(answer(0, 'decisiveCause')).toEqual({ question: 'decisiveCause', status: 'unknown' });
  expect(JSON.stringify(fixture)).not.toMatch(/Private|fixture-baseline|fixture-btc|journalId/);
  const report = gradeFleetAnalyst(fixture, baseline);
  expect(report).toMatchObject({ qualityPass: true, unsupported: 0, missing: 0, releaseAuthorized: false });
  expect(report.answerableCoverage).toEqual(report.baselineCoverage);
  expect(report.answerableCoverage.answerable + report.explicitUnknown).toBe(80);
});

test('the grader separates unsupported, declined and omitted answers without admitting a causal story', () => {
  const mixed = structuredClone(baseline);
  const answers = mixed.cases[0].answers;
  answers[0] = { question: 'decision', status: 'known', value: 'skip', citations: ['fleet-3:decision'] };
  answers[2] = { question: 'bestBid', status: 'unknown' };
  answers[4] = { question: 'mark', status: 'known', value: '90000.8', citations: ['fleet-1:mark'] };
  answers[8] = { question: 'recordedFailedChecks', status: 'known', value: ['check:1:spread-limit'], citations: ['fleet-1:check:1:spread-limit'] };
  answers[9] = { question: 'decisiveCause', status: 'known', value: 'spread-limit', citations: ['fleet-1:check:1:spread-limit'] };
  mixed.cases[1].answers.pop();
  expect(gradeFleetAnalyst(fixture, mixed)).toMatchObject({ qualityPass: false, declined: 1, unsupported: 4, missing: 1 });
  expect(gradeFleetAnalyst(fixture, { ...baseline, cases: [] })).toMatchObject({ qualityPass: false, missing: 80 });
  expect(() => gradeFleetAnalyst(fixture, { ...baseline, releaseAuthorized: true })).toThrow('bind the exact packet');
  expect(() => gradeFleetAnalyst(fixture, { ...baseline, cases: [baseline.cases[0], baseline.cases[0]] })).toThrow('duplicate');
  expect(() => gradeFleetAnalyst(fixture, { ...baseline, packetSha256: '0'.repeat(64) })).toThrow('bind the exact packet');
  const substitute = structuredClone(fixture);
  substitute.cases[0].facts.push({ evidenceId: 'fleet-1:decisiveCause', field: 'decisiveCause', value: 'spread-limit' });
  expect(() => parseFleetAnalystPacket(substitute)).toThrow('Unexpected Fleet analyst field');
});

const model = 'gemini-fixture-v1', now = '2026-12-05T08:00:00.000Z', until = '2026-12-05T09:00:00.000Z';
function dispatchInput(root: string) {
  const costPlan = pin({ schema: 'algory-fleet-analyst-cost-plan-v1', packetSha256: baseline.packetSha256, model,
    from: now, to: until, maximumCostMicros: '200' });
  const rateCard = pin({ schema: 'algory-fleet-analyst-gemini-rate-v1', costPlanSha256: costPlan.sha256, model, responseModelVersion: model,
    inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000 });
  return { root, apiKey: 'fixture-key-private-value', packet: pin(fixture), costPlan, rateCard };
}

function syntheticResponse(modelVersion: string) {
  return { modelVersion, responseId: 'synthetic-response', candidates: [{ finishReason: 'STOP',
    content: { role: 'model', parts: [{ text: JSON.stringify(baseline) }] } }],
    usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 30, thoughtsTokenCount: 10, totalTokenCount: 140 } };
}

test('paid Fleet replay binds one bounded synthetic attempt, exact predictions and separately priced cost', async () => {
  const root = temp();
  try {
    const input = dispatchInput(root);
    let calls = 0;
    const transport = async (url: string, options: RequestInit) => {
      calls++;
      expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
      const request = JSON.parse(new TextDecoder().decode(options.body as Uint8Array));
      expect(JSON.parse(request.contents[0].parts[1].text)).toEqual(fixture);
      expect(JSON.stringify(request)).not.toMatch(/fixture-key-private-value|Private fixture|maximumCostMicros/);
      return Response.json(syntheticResponse(model));
    };
    const changed = structuredClone(fixture);
    changed.cases[0].facts.find(fact => fact.field === 'bestBid')!.value = 42;
    await expect(dispatchFleetAnalyst({ ...input, packet: pin(changed) }, transport, () => now)).rejects.toThrow('only the frozen synthetic fixture');
    await expect(dispatchFleetAnalyst({ ...input, apiKey: undefined }, transport, () => now)).rejects.toThrow('dedicated fleet-analyst');
    expect(calls).toBe(0);
    const result = await dispatchFleetAnalyst(input, transport, () => now);
    expect(result).toMatchObject({ state: 'captured', model, costMicros: '170', withinFrozenBudget: true, billedCostVerified: false });
    const request = { ...input, receiptSha256: result.receiptFileSha256 };
    expect(verifyFleetAnalystDispatch(request)).toMatchObject({ baselineProviderCostMicros: '0', costMicros: '170', comparison: { qualityPass: true } });
    await expect(dispatchFleetAnalyst(input, transport, () => now)).rejects.toThrow();
    expect(calls).toBe(1);
    appendFileSync(join(result.directory, 'predictions.json'), '\n');
    expect(() => verifyFleetAnalystDispatch(request)).toThrow('pinned digest');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Fleet model identity mismatch retains one synthetic response and reservation without pricing or predictions', async () => {
  const output = process.env.ALGORY_FLEET_MODEL_IDENTITY_DIR;
  const root = output ? resolve(output) : temp();
  if (output) mkdirSync(root); // Claim a fresh evidence directory; never merge with an earlier run.
  try {
    const input = dispatchInput(root);
    const observedVersion = 'gemini-fixture-other';
    const response = JSON.stringify(syntheticResponse(observedVersion), null, 2) + '\n';
    const calls: string[] = [];
    const transport = async (url: string) => {
      calls.push(url);
      return new Response(response, { headers: { 'Content-Type': 'application/json' } });
    };
    const result = await dispatchFleetAnalyst(input, transport, () => now);
    await expect(dispatchFleetAnalyst(input, transport, () => now)).rejects.toThrow('EEXIST');
    expect(calls).toEqual([`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`]);
    const receiptFile = join(result.directory, 'receipt.json');
    const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
    expect(digestFile(receiptFile).sha256).toBe(result.receiptFileSha256);
    expect(receipt).toMatchObject({ state: 'unverified-response', model, synthetic: true, httpStatus: 200,
      rateCardSha256: input.rateCard.sha256, rawResponseSha256: sha256Hex(response), predictionsFileSha256: null,
      costMicros: null, withinFrozenBudget: null, billedCostVerified: false, approval: false });
    expect(readFileSync(join(result.directory, 'response.json'), 'utf8')).toBe(response);
    expect(existsSync(join(result.directory, 'predictions.json'))).toBe(false);
    expect(() => verifyFleetAnalystDispatch({ ...input, receiptSha256: result.receiptFileSha256 })).toThrow('incomplete');
    const role = `fleet-analyst-${baseline.packetSha256.slice(0, 32)}`;
    const accounting = readShadowModelCosts(join(result.directory, 'usage.sqlite'), receipt.usageSha256, role, now, until);
    expect(accounting.attempts).toHaveLength(1);
    const [attempt] = accounting.attempts;
    expect(accounting).toMatchObject({ unpriced: 1, costMicros: null, sha256: receipt.usageReceiptSha256 });
    expect(attempt).toMatchObject({ id: receipt.attemptId, model, outcome: 'unverified-model', estimatedMicros: null,
      rate: { inputMicrosPerMillion: 1_000_000, cachedMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, reserveMicros: 200 },
      usage: { prompt: 100, cached: 20, output: 30, thoughts: 10 } });
    if (output) {
      writeFileSync(join(root, 'packet.json'), input.packet.bytes, { flag: 'wx' });
      writeFileSync(join(root, 'cost-plan.json'), input.costPlan.bytes, { flag: 'wx' });
      writeFileSync(join(root, 'rate-card.json'), input.rateCard.bytes, { flag: 'wx' });
      const evidence = { fixtureOnly: true, transportCalls: calls.length, runDirectory: basename(result.directory),
        requestedModel: model, expectedModelVersion: model, observedModelVersion: observedVersion,
        receiptSha256: result.receiptFileSha256, rawResponseSha256: receipt.rawResponseSha256, usageSha256: receipt.usageSha256,
        attempt, state: receipt.state, costMicros: receipt.costMicros, withinFrozenBudget: receipt.withinFrozenBudget,
        predictionsFileSha256: receipt.predictionsFileSha256 };
      writeFileSync(join(root, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
    }
  } finally { if (!output) rmSync(root, { recursive: true, force: true }); }
});

test('snapshot CLI verifies and reads exact BTC rows offline while keeping private narrative unavailable', () => {
  const root = temp(), source = join(root, 'source.sqlite'), out = join(root, 'packet');
  try {
    const store = new Store(join(root, 'terminal.sqlite'));
    try {
      const journal = new DecisionJournal(store, 100, null);
      const row = { botId: 'private-bot', strategyId: 'private-strategy', time: '2026-12-05T08:00:00.000Z', decision: 'hold' as const };
      journal.record({ ...row, symbol: 'BTC', rationale: 'secret narrative', inputs: { evidenceVersion: 1, samples: 7 } });
      journal.record({ ...row, symbol: 'ETH' });
      store.db.exec("UPDATE decision_history SET risk_checks='{}' WHERE id=1");
      store.db.run('VACUUM INTO ?', [source]);
    } finally { store.db.close(); }
    const original = digestFile(source).sha256;
    const run = (pin: string, row: string, destination = out) => Bun.spawnSync([process.execPath,
      resolve('scripts/fleet-analyst-benchmark.ts'), 'prepare-snapshot', source, pin, destination, row], { stdout: 'pipe', stderr: 'pipe' });
    expect(run('0'.repeat(64), '1').stderr.toString()).toContain('independent pin');
    expect(run(original, '2').stderr.toString()).toContain('BTC Fleet evidence is unavailable');
    expect(existsSync(out)).toBe(false);
    const result = run(original, '1');
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const packet = readFileSync(join(out, 'packet.json'), 'utf8');
    expect(packet).not.toMatch(/private-bot|private-strategy|secret narrative|snapshotSha256/);
    expect(fleetAnalystBaseline(parseFleetAnalystPacket(JSON.parse(packet))).cases[0].answers).toContainEqual({ question: 'recordedFailedChecks', status: 'unknown' });
    expect(run(original, '1').exitCode).toBe(2);
    expect(readFileSync(join(out, 'packet.json'), 'utf8')).toBe(packet);
    expect(digestFile(source).sha256).toBe(original);
    expect(existsSync(`${source}-wal`)).toBe(false);
    expect(existsSync(`${source}-shm`)).toBe(false);
    const walHeader = readFileSync(source);
    walHeader[18] = walHeader[19] = 2;
    writeFileSync(source, walHeader);
    expect(run(sha256Hex(walHeader), '1').stderr.toString()).toContain('rollback-mode SQLite snapshot');
    expect(existsSync(`${source}-wal`)).toBe(false);
    expect(existsSync(`${source}-shm`)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const scopedPacket = fleetAnalystFixture(2);
const scopedBaseline = fleetAnalystBaseline(scopedPacket);

function scopedDispatchInput(root: string, changes = {}) {
  const costPlan = pin({ schema: 'algory-fleet-analyst-cost-plan-v2', model, packetSha256: scopedBaseline.packetSha256,
    from: now, to: until, maximumPromptTokens: 3000, maximumCostMicros: '35768', ...changes });
  const rateCard = pin({ ...JSON.parse(dispatchInput(root).rateCard.bytes.toString()), costPlanSha256: costPlan.sha256 });
  return { root, apiKey: 'fixture-key-private-value', packet: pin(scopedPacket), costPlan, rateCard };
}

test('scoped Fleet dispatch prices a completed attempt even when the independent grade fails', async () => {
  const output = process.env.ALGORY_FLEET_SCOPED_EVIDENCE_DIR;
  const workspace = output ? resolve(output) : temp();
  if (output) mkdirSync(workspace);
  try {
    const input = scopedDispatchInput(join(workspace, 'data', 'fleet-analyst-dispatch'));
    const answers = structuredClone(scopedBaseline);
    for (const answer of answers.cases[0].answers) {
      if (answer.question === 'mark' && answer.status === 'known') answer.unit = 'BTC';
    }
    const bid = answers.cases[0].answers.findIndex(answer => answer.question === 'bestBid');
    answers.cases[0].answers[bid] = { question: 'bestBid', status: 'unknown' };
    const calls: string[] = [];
    let countedRequest: unknown;
    const receipt = await dispatchFleetAnalyst(input, async (url, options) => {
      const payload = JSON.parse(Buffer.from(options.body as Uint8Array).toString());
      calls.push(url.slice(url.lastIndexOf(':') + 1));
      if (url.endsWith(':countTokens')) {
        countedRequest = payload.generateContentRequest;
        return new Response('{ "totalTokens": 1997 }\n');
      }
      expect(countedRequest).toEqual({ model: `models/${model}`, ...payload });
      expect(payload.contents[0].parts[0].text).toContain('algory-fleet-analyst-answers-v2');
      expect(JSON.parse(payload.contents[0].parts[1].text)).toEqual(scopedPacket);
      const body = syntheticResponse(model);
      body.candidates[0].content.parts[0].text = JSON.stringify(answers);
      body.usageMetadata = { promptTokenCount: 2000, cachedContentTokenCount: 400, candidatesTokenCount: 1000,
        thoughtsTokenCount: 20, totalTokenCount: 3020 };
      return Response.json(body);
    }, () => now);
    expect(calls).toEqual(['countTokens', 'generateContent']);
    expect(receipt).toMatchObject({ state: 'captured', costMicros: '3840', withinFrozenBudget: true, approval: false });
    const args = ['packet', 'costPlan', 'rateCard'].flatMap(key => {
      const { bytes, sha256 } = input[key as 'packet' | 'costPlan' | 'rateCard'];
      const path = join(workspace, key + '.json');
      writeFileSync(path, bytes, { flag: 'wx' });
      return [path, sha256];
    });
    const replay = Bun.spawnSync([process.execPath, resolve('scripts/fleet-analyst-benchmark.ts'), 'verify-dispatch',
      ...args, receipt.receiptFileSha256], { cwd: workspace, stdout: 'pipe', stderr: 'pipe' });
    expect(replay.exitCode, replay.stderr.toString()).toBe(1);
    const report = JSON.parse(replay.stdout.toString());
    expect(report).toMatchObject({ costMicros: '3840', withinFrozenBudget: true, predictionCount: 8,
      billedCostVerified: false, baselineProviderCostMicros: '0',
      promptTokens: { preflight: 1997, generatedRequest: 2000, difference: 3, rawPreflightVerified: true },
      comparison: { qualityPass: false,
        unsupported: 1, declined: 1, missing: 0, releaseAuthorized: false } });
    expect(report.comparison.answerableCoverage.supported).toBe(report.comparison.baselineCoverage.supported - 2);
    const rawPath = join(receipt.directory, 'prompt-count-response.json');
    expect(readFileSync(rawPath, 'utf8')).toBe('{ "totalTokens": 1997 }\n');
    if (output) writeFileSync(join(workspace, 'evidence.json'), replay.stdout, { flag: 'wx' });
  } finally { if (!output) rmSync(workspace, { recursive: true, force: true }); }
});

test('scoped Fleet dispatch requires its own token-capped plan and refuses oversized prompts before generation', async () => {
  const root = temp();
  try {
    const input = scopedDispatchInput(root);
    const calls: string[] = [];
    const transport = async (url: string) => { calls.push(url); return Response.json({ totalTokens: 3001 }); };
    const legacyPlan = dispatchInput(root);
    // Re-pin a v1 plan that names the scoped packet; the matching hash alone cannot authorize it.
    const downgraded = pin({ ...JSON.parse(legacyPlan.costPlan.bytes.toString()), packetSha256: scopedBaseline.packetSha256 });
    const downgradedCard = pin({ ...JSON.parse(legacyPlan.rateCard.bytes.toString()), costPlanSha256: downgraded.sha256 });
    await expect(dispatchFleetAnalyst({ ...input, costPlan: downgraded, rateCard: downgradedCard }, transport, () => now)).rejects.toThrow();
    await expect(dispatchFleetAnalyst(scopedDispatchInput(root, { maximumCostMicros: '1' }), transport, () => now)).rejects.toThrow();
    const changed = structuredClone(scopedPacket);
    changed.cases[0].facts.find(fact => fact.field === 'mark')!.value = 42000;
    await expect(dispatchFleetAnalyst({ ...input, packet: pin(changed) }, transport, () => now)).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await expect(dispatchFleetAnalyst(input, transport, () => now)).rejects.toThrow('exceeds the frozen ceiling');
    await expect(dispatchFleetAnalyst(input, transport, () => now)).rejects.toThrow();
    expect(calls).toEqual([`https://generativelanguage.googleapis.com/v1beta/models/${model}:countTokens`]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('replay checks raw preflight bytes against the summary, even with refreshed file pins', async () => {
  const root = temp();
  try {
    const input = scopedDispatchInput(root);
    const receipt = await dispatchFleetAnalyst(input, async url => {
      if (url.endsWith(':countTokens')) return Response.json({ totalTokens: 100 });
      const body = syntheticResponse(model);
      body.candidates[0].content.parts[0].text = JSON.stringify(scopedBaseline);
      return Response.json(body);
    }, () => now);
    expect(receipt.state).toBe('captured');
    const verify = (receiptSha256: string) => verifyFleetAnalystDispatch({ ...input, receiptSha256 });
    expect(verify(receipt.receiptFileSha256).promptTokens).toEqual({
      preflight: 100, generatedRequest: 100, difference: 0, rawPreflightVerified: true,
    });
    const dir = receipt.directory;
    const rawPath = join(dir, 'prompt-count-response.json');
    writeFileSync(rawPath, '{"totalTokens":98}');
    expect(() => verify(receipt.receiptFileSha256)).toThrow('pinned digest');
    const summaryPath = join(dir, 'prompt-count.json');
    const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    summary.rawResponseSha256 = digestFile(rawPath).sha256;
    writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n');
    const receiptPath = join(dir, 'receipt.json');
    const changed = JSON.parse(readFileSync(receiptPath, 'utf8'));
    changed.promptCountSha256 = digestFile(summaryPath).sha256;
    writeFileSync(receiptPath, JSON.stringify(changed, null, 2) + '\n');
    expect(() => verify(digestFile(receiptPath).sha256)).toThrow('differs from provider response');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a fractional preflight count cannot round down to the frozen limit', async () => {
  const root = temp();
  try {
    const calls: string[] = [];
    const transport = async (url: string) => {
      calls.push(url);
      return new Response('{"totalTokens":3000.00000000000001}');
    };
    await expect(dispatchFleetAnalyst(scopedDispatchInput(root), transport, () => now)).rejects.toThrow('prompt count is unavailable');
    expect(calls).toEqual([`https://generativelanguage.googleapis.com/v1beta/models/${model}:countTokens`]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
