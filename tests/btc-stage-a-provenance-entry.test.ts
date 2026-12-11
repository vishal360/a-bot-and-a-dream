import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freezeStageA, inspectStageA, runStageA } from '../scripts/btc-stage-a';
import { FUNDED_DEVELOPMENT_RULES } from '../src/btc-stage-a-candidates';
import { ResearchTrials, sha256Hex, type TrialAdmission } from '../src/research-trials';
import { CONFIRM, DEV, POLICY, RULE, tape } from './fixtures/btc-stage-a';

const workerTest = process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1' ? test : test.skip;
const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Fold twelve seeded five-minute moves into each hourly candle, preserving intrahour wicks.
function bootstrapTape() {
  const development = tape(DEV, 'flat', 90);
  let state = 20261205, cents = 10_000;
  for (const bar of development.bars) {
    const open = cents;
    let low = open, high = open;
    for (let tick = 0; tick < 12; tick++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      cents += state >= 2 ** 31 ? 5 : -5;
      low = Math.min(low, cents);
      high = Math.max(high, cents);
    }
    Object.assign(bar, { open: String(open / 100), high: String(high / 100), low: String(low / 100), close: String(cents / 100) });
  }
  return development;
}

type SelectionCase = 'current-only' | 'two-selectable' | 'exact-rerun';
function fixture(mode: 'omitted' | 'unresolved' | 'tampered' | 'disjoint' | 'complete', selection?: SelectionCase) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'stage-a-provenance-'));
  directories.push(dir);
  const db = join(dir, 'registry.sqlite');
  const development = selection ? bootstrapTape() : tape(DEV, 'flat');
  const { window } = development;
  const count = (window.toMs - window.fromMs) / 300_000;
  const candles = { sha256: sha256Hex('synthetic five-minute candles'), sourceManifestSha256: sha256Hex('synthetic manifest'), count };
  const tapeBytes = JSON.stringify(development);
  const tapeSha = sha256Hex(tapeBytes);
  // Leave the tape absent for refusal cases. A premature read will raise ENOENT.
  if (mode === 'complete' || mode === 'disjoint') writeFileSync(join(dir, 'development-tape.json'), tapeBytes);
  const writeJson = (file: string, value: unknown) => {
    const bytes = JSON.stringify(value);
    writeFileSync(join(dir, file), bytes);
    return sha256Hex(bytes);
  };
  const coverageSha = writeJson('development-coverage.json', { schema: 'algory-btc-public-development-funding-coverage-v1',
    marketId: 1, symbol: 'BTC', confirmationRead: false, window, candles });
  const sourceSha = writeJson('development-source.json', { schema: 'algory-lighter-btc-stage-a-development-source-v1',
    scope: 'historical-development-only', coverageReceiptSha256: coverageSha, tapeSha256: tapeSha,
    confirmationRead: false, accountSettlementVerified: false });

  const registry = new ResearchTrials(db);
  const priorId = '00000000-0000-4000-8000-000000000001';
  const priorCosts = selection ? [2, 5, 10] : [2, 5];
  const configIds = priorCosts.map(cost => 'boundary-' + cost);
  const priorConfigurations = configIds.map(id => priorId + '/' + id);
  const selectableConfigIds = selection === 'current-only' ? [] : configIds.slice(0, 2);
  const priorSelectableConfigurations = selectableConfigIds.map(id => priorId + '/' + id);
  const family = selection ? FUNDED_DEVELOPMENT_RULES : [RULE];
  const rerunId = crypto.randomUUID();
  // A prior declared as an overlapping source is counted there, so its campaign entry adds nothing.
  const campaignTrials = [{ trialId: priorId, choices: mode === 'disjoint' ? configIds.length : 0 },
    ...(selection === 'exact-rerun' ? [{ trialId: rerunId, choices: 0 }] : [])];
  try {
    const priorWindow = mode === 'disjoint'
      ? { fromMs: window.fromMs - (window.toMs - window.fromMs), toMs: window.fromMs }
      : window;
    const manifestSha = mode === 'unresolved' ? sha256Hex('different synthetic manifest') : candles.sourceManifestSha256;
    const admission: TrialAdmission = { id: priorId, lane: 'history-walkforward', entry: 'scripts/btc-funding-boundary-screen.ts',
      candidates: priorCosts.map((costBps, index) => ({ configId: configIds[index], strategyId: 'synthetic-boundary',
        params: { costBps }, artifactHash: sha256Hex('synthetic boundary rule') })),
      config: { developmentOnly: true, ...(selection ? { selectableConfigIds } : {}),
        sample: { ...priorWindow, candles: count, candleSha256: candles.sha256, manifestSha256: manifestSha } },
      inputs: [{ role: 'lighter-candles', ref: 'klines.json', sha256: candles.sha256, count },
        { role: 'lighter-candle-manifest', ref: 'manifest.json', sha256: manifestSha }],
      inputDigest: sha256Hex('synthetic boundary input'), membership: { mode: 'enumerated' },
      engine: { version: 'fixture-v1', runtime: 'synthetic', platform: 'synthetic', arch: 'synthetic', sources: [] } };
    const prior = registry.admit(admission);
    registry.finish(priorId, { status: 'completed', outcome: 'parked' });
    if (selection === 'exact-rerun') {
      const rerun = registry.admit({ ...admission, id: rerunId, kind: 'rerun', refs: { rerunOfTrial: priorId } });
      expect(rerun.evaluationHash).toBe(prior.evaluationHash);
      registry.finish(rerun.id, { status: 'completed', outcome: 'parked' });
    }
  } finally { registry.close(); }

  writeJson('proposal.json', { schema: 'algory-btc-stage-a-plan-v1', market: development.market, family, policy: POLICY,
    ...(selection ? { priorSelectableConfigurations } : {}), campaignTrials,
    ...(mode === 'disjoint' ? {} : { priorConfigurations: mode === 'omitted' ? priorConfigurations.slice(0, 1) : priorConfigurations }),
    development: { window, sha256: tapeSha, sourceEvidenceSha256: sourceSha },
    confirmation: { window: { fromMs: CONFIRM, toMs: CONFIRM + window.toMs - DEV },
      sha256: sha256Hex('unused confirmation tape'), sourceEvidenceSha256: sha256Hex('unused confirmation source') } });
  const { planSha256 } = freezeStageA(join(dir, 'proposal.json'), dir);
  return { dir, db, planSha256, priorId, family, priorConfigurations, priorSelectableConfigurations, candles, window, sourceSha, tapeSha };
}

for (const mode of ['omitted', 'unresolved', 'tampered'] as const) {
  workerTest('Stage A rejects ' + mode + ' development provenance before tape access or admission', () => {
    const f = fixture(mode);
    if (mode === 'tampered') appendFileSync(join(f.dir, 'development-coverage.json'), '\n');
    const reason = {
      omitted: 'omits a registered shared-source configuration: ' + f.priorConfigurations[1],
      unresolved: 'Unresolved overlapping development source provenance',
      tampered: 'development coverage receipt differs from its retained SHA-256',
    }[mode];
    expect(() => runStageA(f.dir, f.planSha256, 'development', f.db)).toThrow(reason);
    const registry = new ResearchTrials(f.db, { readonly: true });
    try { expect(registry.list().map(row => row.id)).toEqual([f.priorId]); }
    finally { registry.close(); }
    expect(existsSync(join(f.dir, 'development-report.json'))).toBe(false);
  }, 30_000);
}

workerTest('Stage A parks flat development without declaring a prior ending at its first bar', () => {
  const f = fixture('disjoint');
  const result = runStageA(f.dir, f.planSha256, 'development', f.db);
  expect(result.outcome).toBe('parked');
  const registry = new ResearchTrials(f.db, { readonly: true });
  try {
    expect(registry.list()).toHaveLength(2);
    expect(registry.get(f.priorId).identity.config).toMatchObject({ sample: { toMs: f.window.fromMs } });
    expect(registry.get(result.trialId).terminal).toMatchObject({ status: 'completed', outcome: 'parked' });
  } finally { registry.close(); }
}, 60_000);

workerTest('Stage A admits complete shared-source membership and seals the flat development result', () => {
  const f = fixture('complete');
  const result = runStageA(f.dir, f.planSha256, 'development', f.db);
  expect(result.outcome).toBe('parked');
  const reportSha = sha256Hex(readFileSync(join(f.dir, 'development-report.json')));
  expect(result.resultSha256).toBe(reportSha);
  const registry = new ResearchTrials(f.db, { readonly: true });
  try {
    expect(registry.list()).toHaveLength(2);
    expect(registry.verify(result.trialId)).toBe(true);
    const trial = registry.get(result.trialId);
    expect(trial).toMatchObject({ kind: 'execution', status: 'completed', candidateCount: 1,
      terminal: { outcome: 'parked', resultSha256: reportSha }, owner: { entry: 'scripts/btc-stage-a.ts' },
      identity: { membership: { mode: 'enumerated', sourceSha256: f.planSha256 }, config: {
        priorConfigurations: f.priorConfigurations, stageAWindow: { ...f.window, market: 'lighter-btc-1', phase: 'development' } } } });
    expect(trial.candidates.map(row => row.strategyId)).toEqual([RULE]);
    for (const pin of [
      { role: 'stage-a-plan', sha256: f.planSha256 }, { role: 'stage-a-tape', sha256: f.tapeSha },
      { role: 'stage-a-source', sha256: f.sourceSha },
      { role: 'lighter-candles', sha256: f.candles.sha256, count: f.candles.count },
      { role: 'lighter-candle-manifest', sha256: f.candles.sourceManifestSha256 },
    ]) expect(trial.inputs.find(row => row.role === pin.role)).toMatchObject(pin);
  } finally { registry.close(); }
  const inspect = () => inspectStageA(f.dir, f.planSha256, 'development', f.db);
  expect(inspect()).toMatchObject({ state: 'reproduced', trialId: result.trialId, resultSha256: reportSha, outcome: 'parked' });
  const receipt = join(f.dir, 'development-coverage.json');
  appendFileSync(receipt, '\n');
  expect(inspect).toThrow('development coverage receipt differs from its retained SHA-256');
  rmSync(receipt);
  expect(inspect).toThrow(/development-coverage\.json/);
}, 60_000);

// Independent Python ledger and stationary-bootstrap percentiles for bootstrapTape().
// Each tuple is [request SHA-256, lower bound vs cash, lower bound vs funded hold].
// Rule order: trend, auction; block lengths: 7, 14.
const expectedWorkers = {
  9750: [
    [
      ['b28102c4f2415131b5a3e8ba7c336777fbac29ccbb46a11e5373d735a3f6a50c', -0.0010634515263888886, -0.0010482399169444445],
      ['6efab9b018ac23d264d9040700d65e0db18020f7019de041abe94756f100d625', -0.0010062570661111111, -0.0009794190518055555],
    ],
    [
      ['be8fb67ee9b16a70b793b78ef59c237c38cca2b03c283071e7553ca49416a794', -0.0020280226606944445, -0.0018376721523611112],
      ['a4ae850bf0f0000d66282b11aa1263d42d322869c47b16d7492235134a853dae', -0.0019324705405555562, -0.0017516884018055556],
    ],
  ],
  9875: [
    [
      ['99324a53ef4d0dfa458020b130c5e249602514b0299239e1079b15abd8757f1d', -0.001112048025972223, -0.0011060183156250006],
      ['62e85fc4b0bc873bb7635dc1eecf7212bae683b8786794cc48b367f27e9b37cc', -0.0010556660299305557, -0.0010283324481944447],
    ],
    [
      ['76eb1901d35d25dae35686a7cf98b7c9a939e7ea799b38e41858edd5a7e3d0d5', -0.002141947442152779, -0.0019250828095138891],
      ['d30cc0173b09da44643f9a6b6ac42134ef42d3be15f3e975a07ab906959e3618', -0.0020164012531250003, -0.0018406418298611118],
    ],
  ],
} as const;

for (const [selection, confidenceBps] of [['current-only', 9750], ['two-selectable', 9875], ['exact-rerun', 9875]] as const) {
  workerTest(`Stage A ${selection} uses ${confidenceBps} bps in the sealed and replayed worker requests`, () => {
    const f = fixture('complete', selection);
    const result = runStageA(f.dir, f.planSha256, 'development', f.db);
    const bytes = readFileSync(join(f.dir, 'development-report.json'));
    const reportSha = sha256Hex(bytes);
    const report = JSON.parse(bytes.toString());
    expect(result).toMatchObject({ outcome: 'parked', resultSha256: reportSha });
    const registry = new ResearchTrials(f.db, { readonly: true });
    try {
      expect(registry.list()).toHaveLength(selection === 'exact-rerun' ? 3 : 2);
      expect(registry.get(result.trialId)).toMatchObject({ evaluationHash: report.evaluationHash,
        terminal: { resultSha256: reportSha }, identity: { config: {
          priorConfigurations: f.priorConfigurations, priorSelectableConfigurations: f.priorSelectableConfigurations } } });
    } finally { registry.close(); }

    expect(report.evaluation.trials).toHaveLength(f.family.length);
    for (const [index, trial] of report.evaluation.trials.entries()) {
      expect(trial.rule).toBe(f.family[index]);
      const intervals = trial.scenarios.find((scenario: { cost: number }) => scenario.cost === 5)?.intervals;
      expect(intervals).toHaveLength(2);
      for (const [i, meanBlockPeriods] of [7, 14].entries()) {
        const bootstrap = { confidenceBps, meanBlockPeriods, replications: 5000, seed: POLICY.seed, minimumPeriods: 90, minimumTrades: 25 };
        const [expectedHash, cashLower, holdLower] = expectedWorkers[confidenceBps][index][i];
        expect(intervals[i]).toMatchObject({ inputSha256: expectedHash, worker: { inputSha256: expectedHash, bootstrap,
          status: 'estimated', periods: 90, closedRoundTrips: index === 0 ? 40 : 70 } });
        expect(intervals[i].worker.intervals.flat.lower).toBeCloseTo(cashLower, 12);
        expect(intervals[i].worker.intervals.fundedHold.lower).toBeCloseTo(holdLower, 12);
      }
    }
    expect(inspectStageA(f.dir, f.planSha256, 'development', f.db)).toMatchObject({
      state: 'reproduced', trialId: result.trialId, resultSha256: reportSha, outcome: 'parked' });
  }, 120_000);
}
