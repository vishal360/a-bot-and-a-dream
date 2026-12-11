import { afterEach, beforeEach, expect, test } from 'bun:test';
import { admitSyntheticSelection } from '../src/btc-selection-admission';
import { researchHash } from '../src/research-lab';
import { ResearchTrials, type TrialAdmission } from '../src/research-trials';

const sampleDigest = 'a'.repeat(64);
const candidate = (configId: string, lookback: number) => ({
  configId, strategyId: 'synthetic-rule', params: { lookback }, artifactHash: 'b'.repeat(64),
});
const candidates = [candidate('short', 5), candidate('long', 20)];
const selectionWindow = { fromMs: 100, toMs: 200 };
type Member = { trialId: string; configId: string };

let registry: ResearchTrials;
beforeEach(() => { registry = new ResearchTrials(':memory:'); });
afterEach(() => { registry.close(); });

function attempt(overrides: Partial<TrialAdmission> = {}) {
  return registry.admit({
    entry: 'synthetic-selection-screen', lane: 'history-walkforward', inputDigest: sampleDigest,
    kind: 'execution', candidates, membership: { mode: 'enumerated' }, config: {},
    inputs: [{ role: 'sample', ref: 'synthetic', sha256: overrides.inputDigest ?? sampleDigest }],
    engine: { version: 'fixture', runtime: 'bun', platform: 'test', arch: 'test', sources: [] },
    ...overrides,
  });
}

function originalAndRerun(rerunCandidates = candidates) {
  const original = attempt();
  attempt({ kind: 'rerun', refs: { rerunOfTrial: original.id }, candidates: rerunCandidates });
  return candidates.map(({ configId }) => ({ trialId: original.id, configId }));
}

function admit(members: Member[], id: string, digest = sampleDigest, window?: typeof selectionWindow) {
  return admitSyntheticSelection(registry, digest, {
    method: 'highest-net-equity-at-5bps', tieBreak: 'first-declared', members,
  }, id, window);
}

function expectRejected(members: Member[], window?: typeof selectionWindow) {
  const before = registry.list();
  expect(() => admit(members, crypto.randomUUID(), sampleDigest, window)).toThrow();
  expect(registry.list()).toEqual(before);
}

test('omitting a configuration rejects admission without adding a row', () => {
  const [short] = originalAndRerun();
  expectRejected([short]);
});

test('an exact rerun counts as a registered group but adds no independent attempt or configuration', () => {
  const members = originalAndRerun().reverse(); // Declare the tie break in the opposite order to registration.
  const id = crypto.randomUUID();
  const result = admit(members, id);
  expect(registry.get(id).candidates.map(row => row.configId)).toEqual(members.map(researchHash));
  const rows = registry.list();
  expect(rows).toHaveLength(3);
  const trial = rows.find(row => row.id === id);
  if (!trial) throw new Error(`Selection trial missing from registry: ${id}`);
  expect(trial).toMatchObject({ id, status: 'started', terminal: null });
  expect(result).toEqual({ trial, registeredGroups: 2, uniqueAttempts: 1, configurations: 2 });
});

test('a chain of exact reruns counts three groups but only one attempt', () => {
  const original = attempt();
  const retry = attempt({ kind: 'rerun', refs: { rerunOfTrial: original.id } });
  attempt({ kind: 'rerun', refs: { rerunOfTrial: retry.id } });
  const members = candidates.map(({ configId }) => ({ trialId: original.id, configId }));
  expect(admit(members, crypto.randomUUID())).toMatchObject({
    registeredGroups: 3, uniqueAttempts: 1, configurations: 2,
  });
});

test('a sample containing only a rerun of another sample cannot admit a selection', () => {
  const original = attempt();
  const newSample = 'c'.repeat(64);
  attempt({ kind: 'rerun', inputDigest: newSample, refs: { rerunOfTrial: original.id } });
  const members = candidates.map(({ configId }) => ({ trialId: original.id, configId }));
  const before = registry.list();
  expect(() => admit(members, crypto.randomUUID(), newSample)).toThrow(/retry must match/i);
  expect(registry.list()).toEqual(before);
});

test('a rerun retaining config IDs but changing params cannot be collapsed into its original', () => {
  const members = originalAndRerun([candidate('short', 6), candidates[1]]);
  expectRejected(members);
});

test('an unregistered configuration cannot be added to complete membership', () => {
  const members = originalAndRerun();
  expectRejected([...members, { trialId: members[0].trialId, configId: 'unknown' }]);
});

test('a declared member cannot appear twice', () => {
  const members = originalAndRerun();
  expectRejected([...members, members[0]]);
});

test('a second same-sample execution must be included in the selection', () => {
  const members = originalAndRerun();
  const other = attempt({ candidates: [candidate('medium', 10)] });
  expectRejected(members);
  const id = crypto.randomUUID();
  const result = admit([...members, { trialId: other.id, configId: 'medium' }], id);
  expect(result).toMatchObject({
    trial: { id, status: 'started', terminal: null }, registeredGroups: 3, uniqueAttempts: 2, configurations: 3,
  });
});

function screenMember(inputDigest: string, window?: typeof selectionWindow): Member {
  const trial = attempt({
    inputDigest, candidates: [candidates[0]], config: window ? { window } : {},
  });
  return { trialId: trial.id, configId: candidates[0].configId };
}

test('omitting a partially overlapping screen with another digest rejects without adding a row', () => {
  const target = screenMember(sampleDigest, selectionWindow);
  screenMember('c'.repeat(64), { fromMs: 50, toMs: 150 });
  expectRejected([target], selectionWindow);
});

test('window admission includes overlapping screens and excludes disjoint and endpoint-adjacent screens', () => {
  const target = screenMember(sampleDigest, selectionWindow);
  const overlap = screenMember('c'.repeat(64), { fromMs: 150, toMs: 250 });
  screenMember('d'.repeat(64), { fromMs: 50, toMs: 100 });
  screenMember('e'.repeat(64), { fromMs: 200, toMs: 225 });
  screenMember('f'.repeat(64), { fromMs: 300, toMs: 400 });

  const members = [overlap, target];
  const id = crypto.randomUUID();
  expect(admit(members, id, sampleDigest, selectionWindow)).toMatchObject({
    trial: { id, status: 'started' }, registeredGroups: 2, uniqueAttempts: 2, configurations: 2,
  });
  expect(registry.get(id).candidates.map(row => row.configId)).toEqual(members.map(researchHash));
});

test('a same-digest screen with a different window rejects even when declared', () => {
  const target = screenMember(sampleDigest, selectionWindow);
  const mismatch = screenMember(sampleDigest, { fromMs: 101, toMs: 200 });
  expectRejected([target, mismatch], selectionWindow);
});

test('a same-digest screen missing its window rejects even when declared', () => {
  const missing = screenMember(sampleDigest);
  expectRejected([missing], selectionWindow);
});

test('a different-digest screen missing its window cannot be presumed disjoint', () => {
  const target = screenMember(sampleDigest, selectionWindow);
  screenMember('c'.repeat(64));
  expectRejected([target], selectionWindow);
});

test('omitting or narrowing the requested window cannot bypass a registered overlap', () => {
  const target = screenMember(sampleDigest, selectionWindow);
  screenMember('c'.repeat(64), { fromMs: 150, toMs: 250 });
  expectRejected([target]);
  expectRejected([target], { fromMs: 100, toMs: 150 });
});

test('prior selection admission on an overlapping digest does not count as another screen', () => {
  const otherDigest = 'c'.repeat(64);
  const otherWindow = { fromMs: 150, toMs: 250 };
  const members = [screenMember(sampleDigest, selectionWindow), screenMember(otherDigest, otherWindow)];
  admit(members, crypto.randomUUID(), otherDigest, otherWindow);
  expect(admit(members, crypto.randomUUID())).toMatchObject({ registeredGroups: 2, uniqueAttempts: 2, configurations: 2 });
  expectRejected(members);
});
