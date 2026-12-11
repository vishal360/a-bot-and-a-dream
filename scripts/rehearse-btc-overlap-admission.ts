/** Half-open sample-window admission rehearsal. All registry rows are synthetic. */
import assert from 'node:assert/strict';
import { admitSyntheticSelection, type SyntheticSelectionPolicy } from '../src/btc-selection-admission';
import { researchHash } from '../src/research-lab';
import { ResearchTrials, sha256Hex } from '../src/research-trials';

// All slices come from one synthetic series; a common timestamp is the same observation.
const tape = Array.from({ length: 8 }, (_, i) => ({ timeMs: 1000 + 500 * i, priceCents: 10000 + i }));

function registerScreen(registry: ResearchTrials, id: string, name: string, fromMs: number, toMs: number, lookback: number) {
  const window = { fromMs, toMs };
  const ref = `synthetic-overlap-${name}`;
  const observations = tape.filter(row => fromMs <= row.timeMs && row.timeMs < toMs);
  const digest = researchHash(observations);
  const configId = `rule-${name}`;
  const group = registry.admit({
    id, kind: 'execution', lane: 'history-walkforward', entry: 'synthetic-selection-screen',
    membership: { mode: 'enumerated' },
    candidates: [{ configId, strategyId: 'synthetic-rule', artifactHash: sha256Hex('synthetic-rule'), params: { lookback } }],
    inputDigest: digest, inputs: [{ role: 'sample', ref, sha256: digest, count: observations.length }], config: { synthetic: true, window },
    engine: { version: 'fixture-v1', runtime: 'synthetic', platform: 'synthetic', arch: 'synthetic', sources: [] },
  });
  return { sample: { name, trialId: id, window, digest, observations }, member: { trialId: id, configId }, group };
}

function rehearse(registry: ResearchTrials) {
  const target = registerScreen(registry, '00000000-0000-4000-8000-000000000001', 'target', 1000, 3000, 4);
  const partial = registerScreen(registry, '00000000-0000-4000-8000-000000000002', 'partial', 2000, 4000, 8);
  const adjacent = registerScreen(registry, '00000000-0000-4000-8000-000000000003', 'adjacent', 3000, 5000, 16);
  const samples = [target.sample, partial.sample, adjacent.sample];
  assert.equal(new Set(samples.map(sample => sample.digest)).size, 3);
  const id = '00000000-0000-4000-8000-000000000004';
  const { digest, window } = target.sample;
  const policy: SyntheticSelectionPolicy = {
    method: 'highest-net-equity-at-5bps', tieBreak: 'first-declared', members: [target.member, partial.member],
  };

  const groupsBefore = registry.list().length;
  const incomplete = { ...policy, members: [target.member] };
  assert.throws(() => admitSyntheticSelection(registry, digest, incomplete, id, window), /omits a registered configuration/i);
  const groupsAfterRefusal = registry.list().length;
  assert.equal(groupsAfterRefusal, groupsBefore);

  const { trial, registeredGroups, uniqueAttempts, configurations } = admitSyntheticSelection(registry, digest, policy, id, window);
  const selected = registry.get(id);
  const groupsAfterAdmission = registry.list().length;
  assert.equal(groupsAfterAdmission, groupsAfterRefusal + 1);
  assert.deepEqual({ registeredGroups, uniqueAttempts, configurations }, { registeredGroups: 2, uniqueAttempts: 2, configurations: 2 });
  assert.deepEqual(selected.candidates.map(row => row.configId), policy.members.map(member => researchHash(member)));

  // Build the expected census independently: adjacency to the target excludes the third group.
  const census = [target.group, partial.group].map(group => ({
    trialId: group.id, kind: group.kind, evaluationHash: group.evaluationHash, rerunOfTrial: null,
  }));
  const policySha256 = researchHash(policy);
  const censusSha256 = researchHash(census);
  assert.equal(selected.inputs.find(input => input.role === 'selection-policy')?.sha256, policySha256);
  assert.equal(selected.inputs.find(input => input.role === 'registered-screens' && input.ref === 'overlapping-window-census')?.sha256, censusSha256);
  return {
    schema: 'algory-btc-overlap-admission-rehearsal-v1', synthetic: true, samples,
    incomplete: { omitted: partial.member, refused: true, groupsBefore, groupsAfter: groupsAfterRefusal },
    complete: {
      trialId: trial.id, members: policy.members, excludedTrialId: adjacent.group.id, registeredGroups,
      uniqueAttempts, configurations, groupsAfter: groupsAfterAdmission, policySha256, censusSha256,
    },
  };
}

try {
  if (Bun.argv.length !== 2) throw new Error('This synthetic rehearsal accepts no arguments');
  const registry = new ResearchTrials(':memory:');
  try { console.log(JSON.stringify(rehearse(registry), null, 2)); }
  finally { registry.close(); }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
