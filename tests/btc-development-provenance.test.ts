import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BAR_MS, BOUNDARY_POLICY } from '../src/btc-funding-boundary-screen';
import { configId } from '../src/promotion';
import { ResearchTrials, sha256Hex, type TrialAdmission, type TrialInputRef } from '../src/research-trials';

const epoch = Date.UTC(2026, 7, 30);
const span = (first: number, end: number) => ({ fromMs: epoch + first * BAR_MS, toMs: epoch + end * BAR_MS });
const window = { ...span(4, 8), market: 'lighter-btc-1', phase: 'development' as const };

// Window offsets select observations within one immutable source. Its input count is the
// whole file's count, even when the screen and the incoming window share only one candle.
const source = Array.from({ length: 12 }, (_, i) => ({ openTime: epoch + BAR_MS * i, close: 100 + i }));
const candleSha256 = sha256Hex(JSON.stringify(source));
const manifestSha256 = sha256Hex(JSON.stringify({ candleSha256, count: source.length }));
const pins: TrialInputRef[] = [
  { role: 'lighter-candles', ref: 'klines.json', sha256: candleSha256, count: source.length },
  { role: 'lighter-candle-manifest', ref: 'manifest.json', sha256: manifestSha256 },
];
const engine = { version: 'fixture', runtime: 'bun', platform: 'test', arch: 'test', sources: [] };
const candidates = [BOUNDARY_POLICY.id, BOUNDARY_POLICY.controlId].map(strategyId => ({
  strategyId, artifactHash: sha256Hex(strategyId), params: { costBps: 5 },
}));

let dir: string, path: string, db: ResearchTrials;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'btc-development-provenance-'));
  path = join(dir, 'trials.sqlite');
  db = new ResearchTrials(path);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function reopen() {
  db.close();
  db = new ResearchTrials(path);
}

function screen(range = span(1, 5), inputs = pins, sampleOverrides: Record<string, unknown> = {},
  retry?: { parent: string; engine?: typeof engine }, roles: Record<string, unknown> = {}) {
  const sample = { ...range, candleSha256, manifestSha256, candles: source.length, ...sampleOverrides };
  const prior = db.admit({
    entry: 'scripts/btc-funding-boundary-screen.ts', lane: 'history-walkforward', engine,
    config: { ...BOUNDARY_POLICY, sample, developmentOnly: true, ...roles }, membership: { mode: 'enumerated' },
    inputs, inputDigest: sha256Hex(JSON.stringify(inputs)), candidates,
    ...(retry && { kind: 'rerun' as const, refs: { rerunOfTrial: retry.parent }, engine: retry.engine ?? engine }),
  });
  return db.get(prior.id).candidates.map(c => prior.id + '/' + c.configId);
}

function stageA(members: string[], inputs = pins): TrialAdmission {
  const strategyId = 'btc-hourly-trend-breadth-v1';
  return {
    id: crypto.randomUUID(), entry: 'scripts/btc-stage-a.ts', lane: 'history-walkforward', engine,
    config: { phase: 'development', priorConfigurations: members }, membership: { mode: 'enumerated' },
    candidates: [{ strategyId, artifactHash: sha256Hex(strategyId), params: {} }],
    inputs, inputDigest: sha256Hex(JSON.stringify(inputs)),
  };
}

function run(input: TrialAdmission, score: () => void) {
  const admitted = db.admitBtcStageA(input, window);
  score();
  return admitted;
}

function expectRefused(input: TrialAdmission, reason: RegExp) {
  const before = db.list();
  const score = mock(() => {});
  expect(() => run(input, score)).toThrow(reason);
  expect(score).not.toHaveBeenCalled();
  reopen();
  expect(db.list()).toEqual(before);
}

test('a partial intersection requires every configuration, qualified by its prior trial ID', () => {
  const first = screen();
  const second = screen();
  reopen();
  expectRefused(stageA([...first, second[0]]), /configuration|omits/i);
});

test('declaring all prior configurations cannot resolve missing or contradictory source pins', () => {
  const members = screen();
  for (const pin of pins) {
    const missing = pins.filter(p => p.role !== pin.role);
    expectRefused(stageA(members, missing), /source|provenance|pin/i);
    const different = pins.map(p => p.role === pin.role ? { ...p, sha256: sha256Hex('different') } : p);
    expectRefused(stageA(members, different), /source|provenance|pin/i);
  }
});

test('a prior sample digest cannot substitute for its missing registered manifest input', () => {
  const members = screen(span(1, 5), pins.filter(pin => pin.role !== 'lighter-candle-manifest'));
  expectRefused(stageA(members), /source|provenance|pin/i);
});

test('an overlapping prior must bind its sample manifest digest to its registered input', () => {
  const members = screen(span(1, 5), pins, { manifestSha256: sha256Hex('unbound manifest') });
  expectRefused(stageA(members), /source|provenance|pin/i);
});

test('a prior with no usable clock cannot be treated as disjoint', () => {
  const members = screen(span(1, 5), pins, { fromMs: null });
  expectRefused(stageA(members), /window|clock|provenance/i);
});

test('disjoint and endpoint-adjacent screens need no declaration, even with unresolved pins', () => {
  screen(span(0, 2));
  screen(span(2, 4), []);
  screen(span(8, 12), []);
  const score = mock(() => {});
  const admitted = run(stageA([]), score);
  expect(score).toHaveBeenCalledTimes(1);
  reopen();
  expect(db.verify(admitted.id)).toBe(true);
  expect(db.get(admitted.id).identity.config).toMatchObject({ stageAWindow: window, priorConfigurations: [] });
});

test('exact members from overlapping screens are sufficient and persisted; an extra member is refused', () => {
  const required = [...screen(span(1, 5)), ...screen(span(4, 8))];
  const adjacent = screen(span(8, 10));
  expectRefused(stageA([...required, adjacent[0]]), /configuration|extra/i);
  const score = mock(() => {});
  const admitted = run(stageA(required), score);
  expect(score).toHaveBeenCalledTimes(1);
  reopen();
  expect(db.verify(admitted.id)).toBe(true);
  const saved = db.get(admitted.id);
  expect(saved.identity.config).toMatchObject({ stageAWindow: window, priorConfigurations: required });
  expect(saved.inputs.map(({ role, sha256 }) => ({ role, sha256 }))).toEqual(pins.map(({ role, sha256 }) => ({ role, sha256 })));
});

test('only a linked identical evaluation can reuse the declaration of a failed original', () => {
  const range = span(1, 5);
  const original = screen(range);
  const parent = original[0].split('/')[0];
  db.finish(parent, { status: 'failed', outcome: 'fixture-failure' });
  screen(range, pins, {}, { parent });
  expectRefused(stageA([]), /omits a registered shared-source configuration/);
  expect(run(stageA(original), () => {}).status).toBe('started');
});

test('a rerun with a changed engine cannot borrow the original declaration', () => {
  const range = span(1, 5);
  const original = screen(range);
  const parent = original[0].split('/')[0];
  screen(range, pins, {}, { parent, engine: { ...engine, version: 'changed' } });
  expectRefused(stageA(original), /rerun provenance/);
});

const selectableId = configId(candidates[0].strategyId, candidates[0].params);
const frozenRoles = { selectableConfigIds: [selectableId] };

function developmentWithRoles(all: string[], selectable: string[]) {
  const input = stageA(all);
  input.config.priorSelectableConfigurations = selectable;
  return input;
}

test('a frozen comparator stays in the full census but cannot count as selectable', () => {
  const range = span(1, 5);
  const first = screen(range, pins, {}, undefined, frozenRoles);
  const second = screen(range, pins, {}, undefined, frozenRoles);
  screen(range, pins, {}, { parent: first[0].split('/')[0] }, frozenRoles);
  reopen();
  const all = [...first, ...second];
  const selectable = [first[0], second[0]];
  expectRefused(developmentWithRoles(selectable, selectable), /omits a registered shared-source configuration/);
  expectRefused(developmentWithRoles(all, [first[0]]), /omits a prior selectable configuration/);
  expectRefused(developmentWithRoles(all, [...selectable, first[1]]), /extra prior selectable configuration/);
  expectRefused(developmentWithRoles(all, [...selectable, first[0]]), /invalid prior selectable configuration/i);
  expectRefused(stageA(all), /extra prior selectable configuration/);
  const admitted = run(developmentWithRoles(all, selectable), () => {});
  expect(db.get(admitted.id).identity.config).toMatchObject({ priorConfigurations: all, priorSelectableConfigurations: selectable });
});

test('a legacy screen provides no basis for excluding its comparator', () => {
  const all = screen();
  expectRefused(developmentWithRoles(all, [all[0]]), /omits a prior selectable configuration/);
  expect(run(stageA(all), () => {}).status).toBe('started');
});

test('invalid selectable roles are refused at screen admission, including retries', () => {
  const range = span(1, 5);
  const original = screen(range);
  const parent = original[0].split('/')[0];
  for (const selectableConfigIds of [null, selectableId, [42], ['unknown'], [selectableId, selectableId]]) {
    for (const retry of [undefined, { parent }]) {
      expect(() => screen(range, pins, {}, retry, { selectableConfigIds })).toThrow(/selectableConfigIds/);
    }
  }
  reopen();
  expect(db.list().map(group => group.id)).toEqual([parent]);
});

test('an explicitly empty selectable set leaves the full census required', () => {
  const all = screen(span(1, 5), pins, {}, undefined, { selectableConfigIds: [] });
  expectRefused(developmentWithRoles([], []), /omits a registered shared-source configuration/);
  expect(run(developmentWithRoles(all, []), () => {}).status).toBe('started');
});

test('a retry cannot retroactively remove a legacy candidate from selection', () => {
  const range = span(1, 5);
  const original = screen(range);
  screen(range, pins, {}, { parent: original[0].split('/')[0] }, frozenRoles);
  expectRefused(stageA(original), /rerun provenance/);
});

test('a campaign entry for a declared overlapping prior adds no choices', () => {
  const members = screen();
  const parent = members[0].split('/')[0];
  const claim = (choices: number) => {
    const input = stageA(members);
    input.config.campaignTrials = [{ trialId: parent, choices }];
    return input;
  };
  expectRefused(claim(members.length), /registry supports 0/);
  expectRefused(claim(1), /registry supports 0/);
  const admitted = run(claim(0), () => {});
  expect(db.get(admitted.id).identity.config).toMatchObject({ priorConfigurations: members, campaignTrials: [{ trialId: parent, choices: 0 }] });
});

test('the same screen without an overlap declaration adds its selectable configurations', () => {
  const members = screen(span(9, 11));
  const parent = members[0].split('/')[0];
  const input = stageA([]);
  input.config.campaignTrials = [{ trialId: parent, choices: 0 }];
  expectRefused(input, new RegExp(`registry supports ${members.length}`));
  input.config.campaignTrials = [{ trialId: parent, choices: members.length }];
  expect(run(input, () => {}).status).toBe('started');
});
