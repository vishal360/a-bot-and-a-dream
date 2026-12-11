/** Rehearse selection admission against synthetic registry rows, without scoring. */
import assert from 'node:assert/strict';
import { researchHash } from '../src/research-lab';
import { admitSyntheticSelection, type SyntheticSelectionPolicy } from '../src/btc-selection-admission';
import { ResearchTrials, sha256Hex, type TrialAdmission } from '../src/research-trials';

function rehearse(registry: ResearchTrials) {
  const sampleDigest = sha256Hex('synthetic-selection-sample');
  const executionId = '00000000-0000-4000-8000-000000000001';
  const rerunId = '00000000-0000-4000-8000-000000000002';
  const selectionId = '00000000-0000-4000-8000-000000000003';
  const policy: SyntheticSelectionPolicy = {
    method: 'highest-net-equity-at-5bps', tieBreak: 'first-declared',
    members: [
      { trialId: executionId, configId: 'rule-a-8' },
      { trialId: executionId, configId: 'rule-b-8' },
      { trialId: executionId, configId: 'rule-a-16' },
    ],
  };
  // Both rules are represented even when rule-a's second configuration is missing.
  const incomplete = { ...policy, members: policy.members.slice(0, 2) };
  const screen: TrialAdmission = {
    lane: 'history-walkforward', entry: 'synthetic-selection-screen',
    candidates: [
      { strategyId: 'rule-a', configId: 'rule-a-8', artifactHash: sha256Hex('rule-a'), params: { lookback: 8 } },
      { strategyId: 'rule-b', configId: 'rule-b-8', artifactHash: sha256Hex('rule-b'), params: { lookback: 8 } },
      { strategyId: 'rule-a', configId: 'rule-a-16', artifactHash: sha256Hex('rule-a'), params: { lookback: 16 } },
    ],
    membership: { mode: 'enumerated' }, inputDigest: sampleDigest,
    inputs: [{ role: 'sample', ref: 'synthetic-selection-sample', sha256: sampleDigest }],
    config: { synthetic: true, costBps: 5 },
    engine: { version: 'fixture-v1', runtime: 'synthetic', platform: 'synthetic', arch: 'synthetic', sources: [] },
  };
  const execution = registry.admit({ ...screen, id: executionId, kind: 'execution' });
  registry.finish(executionId, { status: 'failed', error: 'synthetic fixture failure' });
  const rerun = registry.admit({ ...screen, id: rerunId, kind: 'rerun', refs: { rerunOfTrial: executionId } });
  const evaluationHashesEqual = execution.evaluationHash === rerun.evaluationHash;
  assert.ok(evaluationHashesEqual);
  registry.finish(rerunId, { status: 'completed' });

  const groupsBefore = registry.list().length;
  assert.throws(() => admitSyntheticSelection(registry, sampleDigest, incomplete, selectionId), /omits a registered configuration/i);
  const groupsAfterRefusal = registry.list().length;
  assert.equal(groupsAfterRefusal, groupsBefore);

  const { trial, registeredGroups, uniqueAttempts, configurations } =
    admitSyntheticSelection(registry, sampleDigest, policy, selectionId);
  assert.deepEqual({ registeredGroups, uniqueAttempts, configurations }, { registeredGroups: 2, uniqueAttempts: 1, configurations: 3 });
  assert.equal(trial.id, selectionId);
  assert.equal(registry.list().length, groupsAfterRefusal + 1);
  const census = [execution, rerun].map(group => ({
    trialId: group.id, kind: group.kind, evaluationHash: group.evaluationHash,
    rerunOfTrial: group.identity.refs?.rerunOfTrial ?? null,
  }));
  const policySha256 = researchHash(policy);
  const censusSha256 = researchHash(census);
  const { inputs } = registry.get(trial.id);
  assert.equal(inputs.find(input => input.role === 'selection-policy')?.sha256, policySha256);
  assert.equal(inputs.find(input => input.role === 'registered-screens')?.sha256, censusSha256);
  assert.equal(trial.candidateCount, policy.members.length);
  return {
    schema: 'algory-btc-selection-admission-rehearsal-v1', synthetic: true,
    census, evaluationHashesEqual,
    incomplete: { omittedConfigId: policy.members[2].configId, refused: true, groupsBefore, groupsAfter: groupsAfterRefusal },
    complete: { trialId: trial.id, registeredGroups, uniqueAttempts, configurations, candidateCount: trial.candidateCount, policySha256, censusSha256 },
  };
}

try {
  if (Bun.argv.length !== 2) throw new Error('This synthetic rehearsal accepts no arguments');
  const registry = new ResearchTrials(':memory:');
  try { console.log(JSON.stringify(rehearse(registry), null, 2)); }
  finally { registry.close(); }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
