import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalHash } from '../research/workbench/src/ids';
import { dispatchFleetAnalyst, fleetAnalystFixture, verifyFleetAnalystDispatch } from '../scripts/fleet-analyst-benchmark';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { fleetAnalystBaseline } from '../src/fleet-analyst-benchmark';
import { sha256Hex } from '../src/paper-release-manifest';

const now = '2026-12-05T08:00:00.000Z';
const model = 'gemini-fixture-v1';
const temp = () => mkdtempSync(join(realpathSync.native(tmpdir()), 'fleet-cost-limits-'));
function pin(json: string) {
  const bytes = Buffer.from(json);
  return { bytes, sha256: sha256Hex(bytes) };
}

function inputs(root: string, version: 1 | 2, prompt = '3.000e3', input = '1.00', output = '1e0', cached = '0.00') {
  const packet = fleetAnalystFixture(version);
  const plan = { schema: `algory-fleet-analyst-cost-plan-v${version}`, packetSha256: canonicalHash(packet),
    model, from: now, to: '2026-12-05T09:00:00.000Z', maximumCostMicros: '200' };
  const limit = version === 2 ? `,"maximumPromptTokens":${prompt}` : '';
  const costPlan = pin(JSON.stringify(plan).slice(0, -1) + limit + '}');
  const card = { schema: 'algory-fleet-analyst-gemini-rate-v1', model, responseModelVersion: model, costPlanSha256: costPlan.sha256 };
  const rateCard = pin(JSON.stringify(card).slice(0, -1) +
    `,"inputMicrosPerMillion":${input},"outputMicrosPerMillion":${output},"cachedMicrosPerMillion":${cached}}`);
  return { packet: pin(JSON.stringify(packet)), costPlan, rateCard, root, apiKey: 'fixture-key-private-value' };
}

test('scoped dispatch and replay reject rounded token limits and rates before using them', async () => {
  const root = temp();
  try {
    let calls = 0;
    const transport = async () => { calls++; return new Response(null, { status: 503 }); };
    for (const input of [inputs(root, 2, '100000.000000000001'), inputs(root, 2, '3000', '1.00000000000000001'),
      inputs(root, 2, '3000', '1', '1e-400'), inputs(root, 2, '3000', '1', '1', '-1e-400')]) {
      await expect(dispatchFleetAnalyst(input, transport, () => now)).rejects.toThrow('round-trip exactly');
      expect(() => verifyFleetAnalystDispatch({ ...input, receiptSha256: '0'.repeat(64) })).toThrow('round-trip exactly');
    }
    expect(calls).toBe(0);
    expect(readdirSync(root)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('exact scoped limits and legacy rounded rates preserve frozen request pins', async () => {
  const root = temp();
  try {
    const requests: string[] = [];
    const transport = async (url: string, options: RequestInit) => {
      requests.push(sha256Hex(options.body as Uint8Array));
      return url.endsWith(':countTokens') ? Response.json({ totalTokens: 2000 }) : new Response(null, { status: 503 });
    };
    await dispatchFleetAnalyst(inputs(root, 1, undefined, '1e-400'), transport, () => now);
    await dispatchFleetAnalyst(inputs(root, 2), transport, () => now);
    expect(requests).toEqual([
      'f2c16b4e34480a0baf8d77c161347c74ab9b398c09974706e5f12ab542ae36b1',
      '0a94d876e1a8213ac6b1565f4930a3c8ee7400ec397cbecf38f6092396a2c2bb',
      '57af318b95cf9d57cfb345cb566cc9af53ea189d8c96132d46760e9fd7bcb162',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function generateResponse(version: 1 | 2, promptCount: string) {
  const answer = fleetAnalystBaseline(fleetAnalystFixture(version));
  const envelope = { modelVersion: model, responseId: 'fixture-response', candidates: [{ finishReason: 'STOP',
    content: { role: 'model', parts: [{ text: JSON.stringify(answer) }] } }] };
  const bytes = JSON.stringify({ ...envelope, usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } })
    .replace('"promptTokenCount":100', '"promptTokenCount":' + promptCount);
  const transport = async (url: string) => url.endsWith(':countTokens') ? Response.json({ totalTokens: 100 }) : new Response(bytes);
  return { answer, bytes, transport };
}

const fractionalCount = '100.00000000000000001';

test('scoped capture preserves the known model and answer when raw usage rounds to an integer', async () => {
  const root = temp();
  try {
    const response = generateResponse(2, fractionalCount);
    const result = await dispatchFleetAnalyst(inputs(root, 2), response.transport, () => now);
    expect(result).toMatchObject({ state: 'usage-unverified', responseId: 'fixture-response', costMicros: null,
      withinFrozenBudget: null, rawResponseSha256: sha256Hex(response.bytes) });
    const predictions = readFileSync(join(result.directory, 'predictions.json'));
    expect(result.predictionsFileSha256).toBe(sha256Hex(predictions));
    expect(JSON.parse(predictions.toString())).toEqual({ ...response.answer, model, attemptIds: [result.attemptId] });
    const role = `fleet-analyst-${result.packetSha256.slice(0, 32)}`;
    const usage = readShadowModelCosts(join(result.directory, 'usage.sqlite'), result.usageSha256, role, now, '2026-12-05T09:00:00.000Z');
    expect(usage.attempts[0]).toMatchObject({ outcome: 'response', model, usage: null, estimatedMicros: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scoped replay checks raw generation usage while v1 preserves its pinned numeric semantics', async () => {
  const root = temp();
  try {
    const legacy = inputs(root, 1);
    const old = await dispatchFleetAnalyst(legacy, generateResponse(1, fractionalCount).transport, () => now);
    expect(verifyFleetAnalystDispatch({ ...legacy, receiptSha256: old.receiptFileSha256 }).costMicros).toBe('1');

    const scoped = inputs(root, 2);
    const good = await dispatchFleetAnalyst(scoped, generateResponse(2, '1.00e2').transport, () => now);
    expect(verifyFleetAnalystDispatch({ ...scoped, receiptSha256: good.receiptFileSha256 }).costMicros).toBe('1');
    // Re-pin a response that rounds to the same ledger counts, leaving all other evidence intact.
    const lossy = pin(generateResponse(2, fractionalCount).bytes);
    writeFileSync(join(good.directory, 'response.json'), lossy.bytes);
    const path = join(good.directory, 'receipt.json');
    const receipt = pin(JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), rawResponseSha256: lossy.sha256 }));
    writeFileSync(path, receipt.bytes);
    expect(() => verifyFleetAnalystDispatch({ ...scoped, receiptSha256: receipt.sha256 })).toThrow('round-trip exactly');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
