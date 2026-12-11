import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '../src/paper-release-manifest';
import { researchJson } from '../src/research-lab';
import { ResearchTrials } from '../src/research-trials';
import { buildBtcDevelopmentRolePacket, readBtcDevelopmentReview, recordBtcDevelopmentReview, type BtcDevelopmentRole } from '../src/workbench-btc-review';
import { publishWorkbenchBtcDevelopment } from '../src/workbench-btc-evidence';
import { dispatchBtcDevelopmentRole, readVerifiedBtcDevelopmentProviderReview, sealBtcDevelopmentProviderReview,
  verifyBtcDevelopmentRoleDispatch } from '../scripts/workbench-btc-role-dispatch';
import { seedWorkbenchBtcEvidence } from './fixtures/workbench-btc-evidence';

const model = 'gemini-fixture', version = model + '-001', apiKey = 'fixture_authorized_key_12345';
const pin = (value: unknown) => {
  const bytes = Buffer.from(JSON.stringify(value));
  return { bytes, sha256: sha256Hex(bytes) };
};
function fixture() {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-role-dispatch-'));
  const { catalog, registryPath, directory, trialId, reportSha256 } = seedWorkbenchBtcEvidence(base);
  publishWorkbenchBtcDevelopment(registryPath, catalog, directory, trialId);
  const registry = new ResearchTrials(registryPath, { readonly: true });
  const asOf = registry.get(trialId).terminal!.recordedAt;
  const source = { evidenceRoot: catalog, registry, trialId, reportSha256, asOf };
  recordBtcDevelopmentReview(catalog, registry, source);
  const path = join(catalog, trialId, 'role-review-v1-deterministic', 'receipt.json');
  const { roles } = JSON.parse(readFileSync(path, 'utf8'));
  function inputs(role: BtcDevelopmentRole, overrides = {}, root = join(base, 'provider')) {
    const packet = buildBtcDevelopmentRolePacket(catalog, registry, source, role);
    const costPlan = pin({ schema: 'algory-btc-development-role-cost-plan-v1', role, packetSha256: packet.packetSha256, model,
      from: asOf, to: new Date(Date.parse(asOf) + 60_000).toISOString(), maximumCostMicros: '20000', maximumPromptTokens: 1000, ...overrides });
    const rateCard = pin({ schema: 'algory-btc-development-role-gemini-rate-v1', model, costPlanSha256: costPlan.sha256,
      responseModelVersion: version, inputMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, cachedMicrosPerMillion: 100_000 });
    return { root, costPlan, rateCard, apiKey, authorized: true };
  }
  function transport(role: BtcDevelopmentRole, options: { tokens?: number; usage?: object | null; response?: object; version?: string } = {}) {
    const calls: { route: string; input: any }[] = [];
    async function send(url: string, request: RequestInit) {
      const input = JSON.parse(Buffer.from(request.body as Uint8Array).toString());
      calls.push({ route: url, input });
      expect(request.method).toBe('POST');
      expect(request.redirect).toBe('error');
      expect(new Headers(request.headers).get('x-goog-api-key')).toBe(apiKey);
      expect(JSON.stringify(input)).not.toContain(apiKey);
      if (url.endsWith(':countTokens')) return Response.json({ totalTokens: options.tokens ?? 700 });
      expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
      expect(calls[0].input.generateContentRequest).toEqual({ model: `models/${model}`, ...input });
      if (role === 'researcher') expect(JSON.stringify(input)).not.toContain(reportSha256);
      expect(input.tools).toBeUndefined();
      expect(input.generationConfig.maxOutputTokens).toBe(4096);
      return Response.json({
        modelVersion: options.version ?? version, responseId: 'fixture-response-' + role,
        candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(options.response ?? roles[role]) }] } }],
        usageMetadata: options.usage === undefined
          ? { promptTokenCount: 700, candidatesTokenCount: 130, thoughtsTokenCount: 20, totalTokenCount: 850 }
          : options.usage,
      });
    }
    return { calls, send };
  }
  return { base, source, inputs, roles, transport, clock: () => asOf,
    cleanup: () => { registry.close(); rmSync(base, { recursive: true, force: true }); } };
}

test('two bounded responses verify from the sealed role packets and publish one review', async () => {
  const f = fixture();
  try {
    async function attempt(role: BtcDevelopmentRole) {
      const provider = f.transport(role), input = f.inputs(role);
      const result = await dispatchBtcDevelopmentRole(f.source, role, input, provider.send, f.clock);
      expect(result).toMatchObject({ state: 'captured', synthetic: false, approval: false, billedCostVerified: false, costMicros: '650', withinFrozenBudget: true });
      expect(provider.calls).toHaveLength(2);
      expect(result.promptCountSha256).toMatch(/^[a-f0-9]{64}$/);
      const proof = { ...input, receiptSha256: result.receiptFileSha256 };
      const verified = verifyBtcDevelopmentRoleDispatch(f.source, role, proof);
      expect(verified.response).toEqual(f.roles[role]);
      expect(verified.role).toBe(role);
      return { proof, result };
    }
    const researcher = await attempt('researcher'), reviewer = await attempt('reviewer');
    expect(() => sealBtcDevelopmentProviderReview(f.source, researcher.proof, researcher.proof)).toThrow('frozen BTC role cost plan');
    const receipt = sealBtcDevelopmentProviderReview(f.source, researcher.proof, reviewer.proof);
    expect(receipt).toMatchObject({ method: 'provider', state: 'recorded', estimatedCostMicros: '1300', billedCostVerified: false });
    expect(readBtcDevelopmentReview(f.source.evidenceRoot, f.source.registry, f.source.trialId, f.source.reportSha256, 'provider', receipt.receiptSha256))
      .toMatchObject({ status: 'verified', providerReferences: {
        researcher: { receiptSha256: researcher.result.receiptFileSha256 },
        reviewer: { receiptSha256: reviewer.result.receiptFileSha256 },
      } });
    const reviewRoot = join(f.source.evidenceRoot, f.source.trialId, 'role-review-v1-provider');
    const proofRoot = join(reviewRoot, 'dispatch-inputs-v1');
    const reviewFile = join(reviewRoot, 'receipt.json');
    const readVerified = () => readVerifiedBtcDevelopmentProviderReview(f.source, researcher.proof.root);
    expect(readVerified()).toMatchObject({ status: 'verified', estimatedCostMicros: '1300', billedCostVerified: false });
    expect(JSON.stringify(readVerified())).not.toContain(f.base);
    // Older seals can gain their exact inputs offline without changing the receipt identity.
    renameSync(proofRoot, join(f.base, 'legacy-originals'));
    expect(readVerified()).toEqual({ status: 'provider-evidence-missing', method: 'provider' });
    expect(sealBtcDevelopmentProviderReview(f.source, researcher.proof, reviewer.proof)).toEqual({ ...receipt, state: 'already-recorded' });
    expect(readVerified()).toMatchObject({ status: 'verified', receiptSha256: receipt.receiptSha256 });
    // A different response with the same valid claims and dispatch references still fails re-verification.
    const original = readFileSync(reviewFile);
    const altered = JSON.parse(original.toString());
    altered.roles.reviewer.claims.reverse();
    writeFileSync(reviewFile, researchJson(altered) + '\n');
    expect(readBtcDevelopmentReview(f.source.evidenceRoot, f.source.registry, f.source.trialId, f.source.reportSha256, 'provider').status).toBe('verified');
    expect(readVerified).toThrow('differs from the archived dispatch');
    writeFileSync(reviewFile, original);
    appendFileSync(join(researcher.result.directory, 'prompt-count.json'), '\n');
    expect(() => verifyBtcDevelopmentRoleDispatch(f.source, 'researcher', researcher.proof)).toThrow('pinned digest');
    expect(readVerified).toThrow('pinned digest');
    expect(f.source.registry.list()).toHaveLength(1);
  } finally { f.cleanup(); }
});

test('authorization, provenance, cost and expiry refusals occur before network access', async () => {
  const f = fixture();
  try {
    const provider = f.transport('researcher'), input = f.inputs('researcher');
    expect(() => dispatchBtcDevelopmentRole(f.source, 'researcher', { ...input, authorized: false }, provider.send, f.clock)).toThrow('authorization');
    await expect(dispatchBtcDevelopmentRole(f.source, 'researcher', f.inputs('researcher', { maximumCostMicros: '1' }),
      provider.send, f.clock)).rejects.toThrow('exceed the frozen cost cap');
    await expect(dispatchBtcDevelopmentRole(f.source, 'reviewer', input, provider.send, f.clock)).rejects.toThrow('frozen BTC role cost plan');
    await expect(dispatchBtcDevelopmentRole(f.source, 'researcher', input, provider.send, () => '2099-01-01T00:00:00.000Z')).rejects.toThrow('Outside the frozen');
    expect(() => dispatchBtcDevelopmentRole({ ...f.source, reportSha256: 'f'.repeat(64) }, 'researcher', input, provider.send, f.clock)).toThrow('retained report');
    expect(provider.calls).toHaveLength(0);
    expect(existsSync(input.root)).toBe(false);
  } finally { f.cleanup(); }
});

test('an over-limit prompt stops before generation and consumes the frozen plan', async () => {
  const f = fixture();
  try {
    const provider = f.transport('reviewer', { tokens: 1001 }), input = f.inputs('reviewer');
    await expect(dispatchBtcDevelopmentRole(f.source, 'reviewer', input, provider.send, f.clock)).rejects.toThrow('exceeds the frozen ceiling');
    await expect(dispatchBtcDevelopmentRole(f.source, 'reviewer', input, provider.send, f.clock)).rejects.toThrow();
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0].route).toEndWith(':countTokens');
  } finally { f.cleanup(); }
});

test('two concurrent operators cannot trigger duplicate generation', async () => {
  const f = fixture();
  try {
    const provider = f.transport('reviewer'), input = f.inputs('reviewer');
    const run = () => dispatchBtcDevelopmentRole(f.source, 'reviewer', input, provider.send, f.clock);
    const results = await Promise.allSettled([run(), run()]);
    expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1);
    expect(provider.calls).toHaveLength(2);
  } finally { f.cleanup(); }
});

test('an expired window after prompt counting cannot start a generation', async () => {
  const f = fixture();
  try {
    const provider = f.transport('reviewer'), input = f.inputs('reviewer');
    let reads = 0;
    const clock = () => (++reads === 1 ? f.clock() : '2099-01-01T00:00:00.000Z');
    await expect(dispatchBtcDevelopmentRole(f.source, 'reviewer', input, provider.send, clock)).rejects.toThrow('Outside the frozen');
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0].route).toEndWith(':countTokens');
  } finally { f.cleanup(); }
});

test('invalid responses, unknown usage and token overruns cannot authorize a provider review', async () => {
  const f = fixture();
  try {
    const examples = [
      { sent: { response: { ...f.roles.reviewer, paperAuthorized: true } }, state: 'unverified-response' },
      { sent: { version: 'gemini-different-001' }, state: 'unverified-response' },
      { sent: { usage: null }, state: 'usage-unverified' },
      { sent: { usage: { promptTokenCount: 700, candidatesTokenCount: 20, thoughtsTokenCount: 4097, totalTokenCount: 4817 } }, state: 'budget-exceeded' },
    ];
    for (const [index, example] of examples.entries()) {
      const provider = f.transport('reviewer', example.sent), input = f.inputs('reviewer', {}, join(f.base, `provider-${index}`));
      const result = await dispatchBtcDevelopmentRole(f.source, 'reviewer', input, provider.send, f.clock);
      expect(result.state).toBe(example.state);
      expect(() => verifyBtcDevelopmentRoleDispatch(f.source, 'reviewer', { ...input, receiptSha256: result.receiptFileSha256 })).toThrow('Invalid or incomplete');
      expect(provider.calls).toHaveLength(2);
      expect(existsSync(join(result.directory, 'usage.sqlite'))).toBe(true);
    }
  } finally { f.cleanup(); }
});
