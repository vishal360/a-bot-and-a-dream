/** Admission-only rehearsal. The registry must be a private, in-memory instance:
 * the synchronous census and admission have no other writer. No market reader or scorer. */
import { resolve } from 'node:path';
import { researchHash } from './research-lab';
import { engineIdentity, type ResearchTrials, type TrialCandidateRow } from './research-trials';

type SelectionMember = { trialId: string; configId: string };
export type SyntheticSelectionPolicy = {
  method: 'highest-net-equity-at-5bps';
  tieBreak: 'first-declared';
  members: SelectionMember[];
};

type SampleWindow = { fromMs: number; toMs: number };

function sampleWindow(value: unknown): SampleWindow {
  const w = value as Partial<SampleWindow> | null;
  if (!w || typeof w.fromMs !== 'number' || typeof w.toMs !== 'number' ||
      !Number.isSafeInteger(w.fromMs) || !Number.isSafeInteger(w.toMs) || w.fromMs < 0 || w.fromMs >= w.toMs) {
    throw new Error('Missing or invalid registered sample window');
  }
  return { fromMs: w.fromMs, toMs: w.toMs };
}

function sameWindow(a: SampleWindow, b: SampleWindow) {
  return a.fromMs === b.fromMs && a.toMs === b.toMs;
}

function selectionScope(registry: ResearchTrials, sampleDigest: string, requested?: SampleWindow) {
  // Read immutable identities, not just groups nominated by the policy or the paginated registry list.
  const rows = registry.db.query<{ id: string; identity: string }, []>(
    'SELECT id, identity FROM trial_groups ORDER BY seq'
  ).all().map(row => {
    const identity = JSON.parse(row.identity);
    return { id: row.id, digest: identity.inputDigest as string, window: identity.config?.window as unknown };
  });
  if (requested === undefined && rows.every(row => row.window === undefined)) {
    return { groups: rows.filter(row => row.digest === sampleDigest), window: undefined };
  }

  // A windowed registry cannot downgrade to exact-digest matching by omitting the argument.
  const windows = new Map<string, SampleWindow>();
  for (const row of rows) {
    const window = sampleWindow(row.window);
    const prior = windows.get(row.digest);
    if (prior && !sameWindow(prior, window)) throw new Error('Conflicting registered windows for the same sample digest');
    windows.set(row.digest, window);
  }
  const target = windows.get(sampleDigest);
  if (!target || (requested !== undefined && !sameWindow(target, sampleWindow(requested)))) {
    throw new Error('Selection window does not match the registered target sample');
  }
  const groups = rows.filter(row => {
    const window = windows.get(row.digest)!;
    return window.fromMs < target.toMs && target.fromMs < window.toMs;
  });
  return { groups, window: target };
}

export function admitSyntheticSelection(registry: ResearchTrials, sampleDigest: string, policy: SyntheticSelectionPolicy,
  id: string, requestedWindow?: SampleWindow) {
  if (registry.path !== ':memory:') throw new Error('Synthetic selection requires a private in-memory registry');
  if (!/^[a-f0-9]{64}$/.test(sampleDigest) || !policy || policy.method !== 'highest-net-equity-at-5bps' ||
      policy.tieBreak !== 'first-declared' || Object.keys(policy).length !== 3 || !Array.isArray(policy.members)) throw new Error('Invalid synthetic selection policy');
  const { groups, window } = selectionScope(registry, sampleDigest, requestedWindow);
  const priorEvaluations = new Map<string, string>();
  let uniqueAttempts = 0;
  const registered = new Map<string, TrialCandidateRow>();
  const census = [];
  for (const { id: trialId, digest } of groups) {
    const group = registry.get(trialId);
    if (group.owner.entry === 'synthetic-selection-admission') {
      if (digest === sampleDigest) throw new Error('Selection already admitted for this sample');
      continue; // A previous admission is not a new screen execution.
    }
    if (group.owner.entry !== 'synthetic-selection-screen' || group.lane !== 'history-walkforward' || !registry.verify(trialId)) {
      throw new Error('Unexpected or unverified registered screen');
    }
    const parent = group.identity.refs?.rerunOfTrial;
    if (group.kind === 'rerun') {
      // evaluationHash commits the whole normalized family, inputs, policy, sample and engine; kind and refs are outside it.
      if (!parent || priorEvaluations.get(parent) !== group.evaluationHash) throw new Error('Retry must match its registered parent exactly');
    } else {
      if (group.kind !== 'execution' || parent) throw new Error('Unsupported synthetic attempt identity');
      uniqueAttempts++;
      for (const row of group.candidates) registered.set(researchHash({ trialId, configId: row.configId }), row);
    }
    priorEvaluations.set(trialId, group.evaluationHash);
    census.push({ trialId, kind: group.kind, evaluationHash: group.evaluationHash, rerunOfTrial: parent ?? null });
  }
  if (!registered.size) throw new Error('No registered configurations for this sample');
  const remaining = new Map(registered);
  const candidates = policy.members.map(member => {
    const key = researchHash(member);
    const candidate = remaining.get(key);
    if (!candidate) throw new Error('Selection policy contains an unknown or duplicate configuration');
    remaining.delete(key);
    // Keep repeated unlinked executions distinct even when both use the same configId.
    return { strategyId: candidate.strategyId, params: candidate.params, artifactHash: candidate.artifactHash, configId: key };
  });
  if (remaining.size) throw new Error('Selection policy omits a registered configuration');

  const policyHash = researchHash(policy);
  const trial = registry.admit({
    id, entry: 'synthetic-selection-admission', lane: 'history-walkforward', inputDigest: sampleDigest,
    membership: { mode: 'enumerated', sourceSha256: policyHash }, candidates,
    inputs: [{ role: 'selection-policy', ref: 'declared-policy', sha256: policyHash },
      { role: 'registered-screens', ref: window ? 'overlapping-window-census' : 'same-sample-census', sha256: researchHash(census) }],
    config: { ...(window && { window }), method: policy.method, tieBreak: policy.tieBreak, registeredGroups: census.length,
      uniqueAttempts, configurations: candidates.length },
    engine: engineIdentity(resolve(import.meta.dir, '..'), ['src/btc-selection-admission.ts']),
  }, { requireNew: true });
  return { trial, registeredGroups: census.length, uniqueAttempts, configurations: candidates.length };
}
