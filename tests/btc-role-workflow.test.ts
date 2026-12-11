import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cancelBtcRoleWorkflow, inspectBtcRoleWorkflow, runBtcRoleWorkflow } from '../research/workbench/src/btc-role-workflow';
import { ResearchTrials, sha256Hex } from '../src/research-trials';
import { buildBtcDevelopmentRolePacket, recordBtcDevelopmentReview, type BtcDevelopmentRole } from '../src/workbench-btc-review';
import { publishWorkbenchBtcDevelopment } from '../src/workbench-btc-evidence';
import { inspectBtcDevelopmentRolePlan } from '../scripts/workbench-btc-role-dispatch';
import { seedWorkbenchBtcEvidence } from './fixtures/workbench-btc-evidence';

const model = 'gemini-fixture', version = 'gemini-fixture-001';
function deferred() {
  let finish!: () => void;
  const promise = new Promise<void>(resolve => { finish = resolve; });
  return { promise, finish };
}

function fixture() {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-role-workflow-'));
  const prior = seedWorkbenchBtcEvidence(dir);
  publishWorkbenchBtcDevelopment(prior.registryPath, prior.catalog, prior.directory, prior.trialId);
  const registry = new ResearchTrials(prior.registryPath, { readonly: true });
  const asOf = registry.get(prior.trialId).terminal!.recordedAt;
  const source = { evidenceRoot: prior.catalog, registry, trialId: prior.trialId, reportSha256: prior.reportSha256, asOf };
  recordBtcDevelopmentReview(prior.catalog, registry, source);
  const saved = JSON.parse(readFileSync(join(prior.catalog, prior.trialId, 'role-review-v1-deterministic', 'receipt.json'), 'utf8'));
  const pin = (obj: unknown) => {
    const bytes = Buffer.from(JSON.stringify(obj));
    return { bytes, sha256: sha256Hex(bytes) };
  };
  const plan = (role: BtcDevelopmentRole) => {
    const packet = buildBtcDevelopmentRolePacket(prior.catalog, registry, source, role);
    const costPlan = pin({ schema: 'algory-btc-development-role-cost-plan-v1', role, packetSha256: packet.packetSha256, model,
      from: asOf, to: new Date(Date.parse(asOf) + 60_000).toISOString(), maximumCostMicros: '20000', maximumPromptTokens: 1000 });
    const rateCard = pin({ schema: 'algory-btc-development-role-gemini-rate-v1', model, costPlanSha256: costPlan.sha256,
      responseModelVersion: version, inputMicrosPerMillion: 500_000, outputMicrosPerMillion: 2_000_000, cachedMicrosPerMillion: 100_000 });
    return { root: join(dir, 'dispatch'), costPlan, rateCard };
  };
  const input = { root: join(dir, 'workflows'), source, maximumCostMicros: '40000', roles: { researcher: plan('researcher'), reviewer: plan('reviewer') } };
  function response(role: BtcDevelopmentRole) {
    return { modelVersion: version, responseId: 'fixture-workflow-' + role,
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(saved.roles[role]) }] } }],
      usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 100, totalTokenCount: 800 } };
  }
  const calls: string[] = [];
  async function transport(url: string, init: RequestInit) {
    if (url.endsWith(':countTokens')) return Response.json({ totalTokens: 700 });
    if (!url.endsWith(':generateContent')) throw new Error('Unexpected fixture request');
    const request = JSON.parse(Buffer.from(init.body as Uint8Array).toString());
    const role = JSON.parse(request.contents[0].parts[1].text).role as BtcDevelopmentRole;
    calls.push(role);
    return Response.json(response(role));
  }
  const options = { authorized: true, apiKey: 'fixture_workflow_never_network', clock: () => asOf, transport };
  function crashInProcess(stop: 'after-researcher' | 'during-generation') {
    const file = join(dir, 'worker-fixture.json');
    const serialized = JSON.stringify({ input: { ...input, source: { ...input.source, registry: undefined } },
      researcherResponse: response('researcher'), registryPath: prior.registryPath }, function (key, value) {
      const original = key === 'bytes' ? this[key] : null;
      return Buffer.isBuffer(original) ? original.toString('base64') : value;
    });
    writeFileSync(file, serialized);
    return Bun.spawn([process.execPath, resolve('tests/fixtures/btc-role-workflow-worker.ts'), file, stop], { stdout: 'pipe', stderr: 'pipe' });
  }
  return { input, options, calls, crashInProcess, cleanup: () => { registry.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('one scheduled pair pauses at missing authorization and seals two verified roles on resume', async () => {
  const f = fixture();
  try {
    expect(inspectBtcRoleWorkflow(f.input).initialized).toBe(false);
    await expect(runBtcRoleWorkflow({ ...f.input, maximumCostMicros: '39999' }, f.options)).rejects.toThrow('combined workflow cap');
    expect(existsSync(f.input.root)).toBe(false);
    const paused = await runBtcRoleWorkflow(f.input, { authorized: false, transport: f.options.transport });
    expect(paused).toMatchObject({ status: 'waiting-authorization', initialized: true, attempts: { researcher: { status: 'unstarted' } } });
    expect(f.calls).toEqual([]);
    const completed = await runBtcRoleWorkflow(f.input, f.options);
    expect(completed).toMatchObject({ status: 'completed', resumed: true, attempts: { researcher: { status: 'verified' }, reviewer: { status: 'verified' } } });
    expect(completed.reviewSha256).toMatch(/^[a-f0-9]{64}$/);
    const repeat = await runBtcRoleWorkflow(f.input);
    expect(repeat).toEqual(completed);
    expect(f.calls).toEqual(['researcher', 'reviewer']);
    expect(f.input.source.registry.list()).toHaveLength(1);
    expect(() => cancelBtcRoleWorkflow(f.input)).toThrow('already sealed');
  } finally { f.cleanup(); }
});

test('a process death after the Researcher receipt resumes without repeating its generation', async () => {
  const f = fixture();
  try {
    const worker = f.crashInProcess('after-researcher');
    const [exit, stderr] = await Promise.all([worker.exited, new Response(worker.stderr).text()]);
    expect(exit, stderr).toBe(77);
    expect(inspectBtcRoleWorkflow(f.input)).toMatchObject({ attempts: { researcher: { status: 'verified' }, reviewer: { status: 'unstarted' } }, reviewSha256: null });
    const result = await runBtcRoleWorkflow(f.input, f.options);
    expect(result.status).toBe('completed');
    expect(f.calls).toEqual(['reviewer']);
  } finally { f.cleanup(); }
});

test('a process death during generation consumes the plan and blocks the pair without retrying', async () => {
  const f = fixture();
  try {
    const worker = f.crashInProcess('during-generation');
    const [exit, stderr] = await Promise.all([worker.exited, new Response(worker.stderr).text()]);
    expect(exit, stderr).toBe(78);
    const substituteRoot = join(f.input.root, 'different-dispatch');
    const substituted = { ...f.input, roles: { researcher: { ...f.input.roles.researcher, root: substituteRoot },
      reviewer: { ...f.input.roles.reviewer, root: substituteRoot } } };
    await expect(runBtcRoleWorkflow(substituted, f.options)).rejects.toThrow('dispatch evidence store differs');
    expect(existsSync(substituteRoot)).toBe(false);
    const result = await runBtcRoleWorkflow(f.input, f.options);
    expect(result).toMatchObject({ status: 'blocked', attempts: { researcher: { status: 'ambiguous' }, reviewer: { status: 'unstarted' } }, reviewSha256: null });
    expect(f.calls).toEqual([]);
  } finally { f.cleanup(); }
});

test('existing ambiguous Reviewer evidence blocks the pair before spending on the Researcher', async () => {
  const f = fixture();
  try {
    const reviewer = inspectBtcDevelopmentRolePlan(f.input.source, 'reviewer', f.input.roles.reviewer);
    mkdirSync(reviewer.directory, { recursive: true });
    const result = await runBtcRoleWorkflow(f.input, f.options);
    expect(result).toMatchObject({ status: 'blocked', attempts: { researcher: { status: 'unstarted' }, reviewer: { status: 'ambiguous' } } });
    expect(f.calls).toEqual([]);
  } finally { f.cleanup(); }
});

test('a sealed review survives an interruption before the final checkpoint and is independently rechecked', async () => {
  const f = fixture();
  try {
    await expect(runBtcRoleWorkflow(f.input, { ...f.options, after(stage) { if (stage === 'seal') throw new Error('fixture stop after final publication'); } }))
      .rejects.toThrow('fixture stop after final publication');
    const witnessed = inspectBtcRoleWorkflow(f.input);
    expect(witnessed.reviewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(() => cancelBtcRoleWorkflow(f.input)).toThrow('already sealed');
    expect(await runBtcRoleWorkflow(f.input)).toMatchObject({ status: 'completed', resumed: true, reviewSha256: witnessed.reviewSha256 });
    expect(f.calls).toEqual(['researcher', 'reviewer']);
    const directory = inspectBtcDevelopmentRolePlan(f.input.source, 'researcher', f.input.roles.researcher).directory;
    appendFileSync(join(directory, 'response.json'), '\n');
    await expect(runBtcRoleWorkflow(f.input, f.options)).rejects.toThrow('pinned digest');
    expect(f.calls).toEqual(['researcher', 'reviewer']);
  } finally { f.cleanup(); }
});

test('one worker holds the trial across plan variants and cancellation stops at the next boundary', async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  let active: ReturnType<typeof runBtcRoleWorkflow> | undefined;
  try {
    active = runBtcRoleWorkflow(f.input, { ...f.options,
      async transport(url, init) {
        if (url.endsWith(':generateContent')) { entered.finish(); await release.promise; }
        return f.options.transport(url, init);
      },
    });
    // Propagate an early startup failure instead of waiting indefinitely for the mock request.
    await Promise.race([entered.promise, active.then(() => { throw new Error('Workflow finished before entering the provider'); })]);
    await expect(runBtcRoleWorkflow({ ...f.input, maximumCostMicros: '41000' }, f.options)).rejects.toThrow('held by another worker');
    const cancelled = cancelBtcRoleWorkflow(f.input);
    expect(cancelled.cancelledAt).toMatch(/Z$/);
    release.finish();
    expect(await active).toMatchObject({ status: 'cancelled', attempts: { researcher: { status: 'verified' }, reviewer: { status: 'unstarted' } }, reviewSha256: null });
    expect((await runBtcRoleWorkflow(f.input, f.options)).status).toBe('cancelled');
    expect(f.calls).toEqual(['researcher']);
  } finally {
    release.finish();
    await active?.catch(() => {});
    f.cleanup();
  }
});
