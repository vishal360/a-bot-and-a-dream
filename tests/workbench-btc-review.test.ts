import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { researchJson } from '../src/research-lab';
import { ResearchTrials, sha256Hex } from '../src/research-trials';
import { buildBtcDevelopmentRolePacket, readBtcDevelopmentReview, recordBtcDevelopmentReview, reviewBtcDevelopmentJob } from '../src/workbench-btc-review';
import { publishWorkbenchBtcDevelopment } from '../src/workbench-btc-evidence';
import { seedWorkbenchBtcEvidence } from './fixtures/workbench-btc-evidence';

function publishedTrial(firstCandidate?: Parameters<typeof seedWorkbenchBtcEvidence>[2]) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-role-review-'));
  const fixture = seedWorkbenchBtcEvidence(root, 'development', firstCandidate);
  publishWorkbenchBtcDevelopment(fixture.registryPath, fixture.catalog, fixture.directory, fixture.trialId);
  const registry = new ResearchTrials(fixture.registryPath, { readonly: true });
  const asOf = registry.get(fixture.trialId).terminal!.recordedAt;
  return { ...fixture, root, registry, request: { trialId: fixture.trialId, reportSha256: fixture.reportSha256, asOf },
    clean: () => { registry.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('real-evidence role packets separate proposal and result scopes and bind exact trial cutoffs', () => {
  const f = publishedTrial();
  try {
    const researcher = buildBtcDevelopmentRolePacket(f.catalog, f.registry, f.request, 'researcher');
    expect(researcher.facts.map(fact => fact.field)).toContain('policy.candidateFamily');
    expect(JSON.stringify(researcher)).not.toContain(f.reportSha256);
    expect(JSON.stringify(researcher)).not.toContain('/report@');
    expect(researcher.scenarios).toEqual([]);
    const reviewer = buildBtcDevelopmentRolePacket(f.catalog, f.registry, f.request, 'reviewer');
    expect(reviewer.scenarios.map(scenario => scenario.costBps)).toEqual([5, 10, 5, 10]);
    expect(reviewer.scenarios[0].choices).toContainEqual({
      reason: 'cash-floor', witnesses: ['candidate.btc-hourly-trend-breadth-v1.cost.5.checks', 'candidate.btc-hourly-trend-breadth-v1.cost.5.excessCashMicros'],
    });
    expect(reviewer.unknown.map(row => row.field)).toEqual(['actualFills', 'accountSettlement', 'prospectiveNetReturn']);
    expect(JSON.stringify([researcher, reviewer])).not.toContain('confirmation');
    expect(() => buildBtcDevelopmentRolePacket(f.catalog, f.registry, { ...f.request, asOf: '2000-01-01T00:00:00.000Z' }, 'reviewer')).toThrow('after the evidence cutoff');
    expect(() => buildBtcDevelopmentRolePacket(f.catalog, f.registry, { ...f.request, reportSha256: 'f'.repeat(64) }, 'researcher')).toThrow('independently retained report');
  } finally { f.clean(); }
});

test('job review binds its own checkpoint citations and refuses a rehashed replacement evaluation', () => {
  const f = publishedTrial();
  try {
    const report = JSON.parse(readFileSync(join(f.directory, 'development-report.json'), 'utf8'));
    const bytes = Buffer.from(researchJson(report.evaluation) + '\n');
    const job = { jobId: crypto.randomUUID(), checkpointId: crypto.randomUUID(), evaluationSha256: sha256Hex(bytes) };
    const receipt = reviewBtcDevelopmentJob(f.catalog, f.registry, f.trialId, job, bytes);
    expect(receipt.packet.job).toEqual(job);
    expect(receipt.packet.packetSha256).not.toBe(receipt.packet.sealedPacketSha256);
    for (const decision of receipt.decisions) {
      expect(decision.reason).toBe('cash-floor');
      for (const field of decision.witnesses) expect(receipt.packet.facts.find(fact => fact.field === field)?.evidenceId)
        .toBe(`stage-a-job:${job.jobId}/checkpoint:${job.checkpointId}/evaluation@${job.evaluationSha256}#${field}`);
    }
    report.evaluation.trials[0].scenarios[1].closedCycles++;
    const altered = Buffer.from(researchJson(report.evaluation) + '\n');
    expect(() => reviewBtcDevelopmentJob(f.catalog, f.registry, f.trialId, job, altered)).toThrow('supplied digest');
    expect(() => reviewBtcDevelopmentJob(f.catalog, f.registry, f.trialId, { ...job, evaluationSha256: sha256Hex(altered) }, altered))
      .toThrow('registry-sealed evaluation');
    expect(f.registry.list()).toHaveLength(1);
  } finally { f.clean(); }
});

test('recorded review pins both role responses and rejects substitutions or incomplete evidence', () => {
  const f = publishedTrial();
  try {
    const read = () => readBtcDevelopmentReview(f.catalog, f.registry, f.trialId, f.reportSha256, 'deterministic');
    const record = () => recordBtcDevelopmentReview(f.catalog, f.registry, f.request);
    expect(read()).toEqual({ status: 'missing', method: 'deterministic' });
    const retained = record(), file = join(f.catalog, f.trialId, 'role-review-v1-deterministic', 'receipt.json');
    expect(record()).toEqual({ ...retained, state: 'already-recorded' });
    expect(read()).toMatchObject({ status: 'verified', receiptSha256: retained.receiptSha256, researcherClaims: 6,
      decisions: [{ reason: 'cash-floor' }, { reason: 'cash-floor' }, { reason: 'cash-floor' }, { reason: 'cash-floor' }] });
    expect(() => readBtcDevelopmentReview(f.catalog, f.registry, f.trialId, f.reportSha256, 'deterministic', 'f'.repeat(64))).toThrow('independently retained digest');
    const { roles } = JSON.parse(readFileSync(file, 'utf8'));
    const importReview = (review: typeof roles) => recordBtcDevelopmentReview(f.catalog, f.registry, f.request, review);
    expect(() => importReview({ ...roles, reviewer: roles.researcher })).toThrow('different BTC role packet');
    expect(() => importReview({ ...roles, reviewer: { ...roles.reviewer, ordersAuthorized: true } })).toThrow('Unexpected fields');
    expect(() => importReview({ ...roles, reviewer: { ...roles.reviewer, claims: roles.reviewer.claims.slice(1) } })).toThrow('missing required');
    const forged = structuredClone(roles);
    forged.reviewer.decisions[0].reason = 'criteria-cleared';
    expect(() => importReview(forged)).toThrow('substituted');
    const alternative = structuredClone(roles);
    alternative.reviewer.decisions[0].reason = 'interval-overlaps-floor';
    expect(() => importReview(alternative)).toThrow('contains unsupported claims');
    expect(existsSync(join(f.catalog, f.trialId, 'role-review-v1-imported'))).toBe(false);
    alternative.reviewer.claims = alternative.reviewer.claims.filter((claim: { evidenceId?: string }) =>
      !claim.evidenceId?.endsWith('btc-hourly-trend-breadth-v1.cost.5.excessCashMicros'));
    const imported = importReview(alternative);
    const importedRead = readBtcDevelopmentReview(f.catalog, f.registry, f.trialId, f.reportSha256, 'imported', imported.receiptSha256);
    expect(importedRead).toMatchObject({ status: 'verified', method: 'imported', decisions: [{ reason: 'interval-overlaps-floor' }, expect.anything(), expect.anything(), expect.anything()] });
    expect(() => importReview(roles)).toThrow('different review is already recorded');
    appendFileSync(file, '\n');
    expect(() => read()).toThrow('Saved receipt differs');
    appendFileSync(join(f.catalog, f.trialId, 'development-report.json'), '\n');
    expect(() => readBtcDevelopmentReview(f.catalog, f.registry, f.trialId, f.reportSha256, 'imported')).toThrow('registry seal');
    expect(f.registry.list()).toHaveLength(1);
  } finally { f.clean(); }
});

test('a cleared historical scenario grants no authority and a failed simulation cites the recorded failure', () => {
  for (const variant of ['cleared', 'simulation-failed'] as const) {
    const f = publishedTrial(variant);
    try {
      const receipt = recordBtcDevelopmentReview(f.catalog, f.registry, f.request);
      const result = readBtcDevelopmentReview(f.catalog, f.registry, f.trialId, f.reportSha256, 'deterministic', receipt.receiptSha256);
      expect(result).toMatchObject({ status: 'verified', authority: { researchOnly: true, approval: false, paperAuthorized: false, ordersAuthorized: false } });
      if (result.status !== 'verified') throw new Error('Missing result');
      const witness = 'candidate.btc-hourly-trend-breadth-v1.cost.5';
      expect(result.decisions[0]).toMatchObject({ reason: variant === 'cleared' ? 'criteria-cleared' : variant,
        witnesses: variant === 'cleared' ? [witness + '.passed'] : [witness + '.checks', witness + '.passed'] });
    } finally { f.clean(); }
  }
});

test('two simultaneous operator commands publish one complete receipt without creating new trials', async () => {
  const f = publishedTrial();
  try {
    const call = () => {
      const child = Bun.spawn([process.execPath, resolve('scripts/workbench-btc-review.ts'), 'record', f.trialId, f.reportSha256, f.request.asOf],
        { cwd: f.root, env: { ...process.env, ALGORY_RESEARCH_TRIALS_DB: f.registryPath }, stdout: 'pipe', stderr: 'pipe' });
      return Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    };
    const results = await Promise.all([call(), call()]);
    const pins = results.map(([code, output, error]) => {
      expect(code, error).toBe(0);
      return JSON.parse(output);
    });
    expect(pins.map(item => item.state).sort()).toEqual(['already-recorded', 'recorded']);
    expect(pins[0].receiptSha256).toBe(pins[1].receiptSha256);
    expect(readBtcDevelopmentReview(f.catalog, f.registry, f.trialId, f.reportSha256, 'deterministic'))
      .toMatchObject({ status: 'verified', receiptSha256: pins[0].receiptSha256 });
    expect(f.registry.list()).toHaveLength(1);
  } finally { f.clean(); }
});
