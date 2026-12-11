import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freezeStageA, inspectStageA, runStageA } from '../scripts/btc-stage-a';
import { stageAConfidenceBps } from '../src/btc-stage-a';
import { BOUNDARY_POLICY } from '../src/btc-funding-boundary-screen';
import { ResearchTrials, sha256Hex, type TrialAdmission } from '../src/research-trials';
import { CONFIRM, DEV, POLICY, RULE, tape } from './fixtures/btc-stage-a';

const workerTest = process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1' ? test : test.skip;
const DAY = 86_400_000;
const engine = { version: 'fixture', runtime: 'bun', platform: 'test', arch: 'test', sources: [] };
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function scratch() {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'stage-a-campaign-'));
  directories.push(dir);
  return dir;
}

/** A finished Stage A Lighter development trial on its own 90-day window, `offset` windows before DEV. */
function priorStageA(db: ResearchTrials, offset: number, rules: string[]) {
  const fromMs = DEV - offset * 100 * DAY;
  const base: TrialAdmission = { entry: 'scripts/btc-stage-a.ts', lane: 'history-walkforward', engine,
    candidates: rules.map(strategyId => ({ strategyId, params: {}, artifactHash: sha256Hex(strategyId) })),
    config: { phase: 'development' }, inputs: [{ role: 'stage-a-plan', ref: 'plan.json', sha256: sha256Hex('plan ' + offset) }],
    inputDigest: sha256Hex('inputs ' + offset), membership: { mode: 'enumerated' } };
  const trial = db.admitBtcStageA(base, { market: 'lighter-btc-1', phase: 'development', fromMs, toMs: fromMs + 90 * DAY });
  db.finish(trial.id, offset === 2 ? { status: 'failed', outcome: 'fixture-failure' } : { status: 'completed', outcome: 'parked' });
  return trial.id;
}

function priorScreen(db: ResearchTrials, offset: number, roles: Record<string, unknown> = {}, rerunOf?: string) {
  const fromMs = DEV - offset * 100 * DAY;
  const trial = db.admit({ entry: 'scripts/btc-funding-boundary-screen.ts', lane: 'history-walkforward', engine,
    candidates: [BOUNDARY_POLICY.id, BOUNDARY_POLICY.controlId].map(strategyId => ({ strategyId, params: { costBps: 5 }, artifactHash: sha256Hex(strategyId) })),
    config: { developmentOnly: true, sample: { fromMs, toMs: fromMs + 90 * DAY }, ...roles }, inputs: [], inputDigest: sha256Hex('screen ' + offset),
    membership: { mode: 'enumerated' }, ...(rerunOf && { kind: 'rerun' as const, refs: { rerunOfTrial: rerunOf } }) });
  db.finish(trial.id, { status: 'completed', outcome: 'park' });
  return trial.id;
}

function current(campaignTrials: unknown): TrialAdmission {
  return { id: crypto.randomUUID(), entry: 'scripts/btc-stage-a.ts', lane: 'history-walkforward', engine,
    candidates: [{ strategyId: RULE, params: {}, artifactHash: sha256Hex(RULE) }], config: { phase: 'development', campaignTrials },
    inputs: [], inputDigest: sha256Hex('current'), membership: { mode: 'enumerated' } };
}

test('the registry requires every Lighter development admission with its verified choice count', () => {
  const db = new ResearchTrials(join(scratch(), 'trials.sqlite'));
  try {
    const screen = priorScreen(db, 5, { selectableConfigIds: [] });
    const legacy = priorScreen(db, 4);
    const funded = priorStageA(db, 3, ['btc-hourly-trend-breadth-v1', 'btc-hourly-failed-auction-v1']);
    const failed = priorStageA(db, 2, [RULE]);
    const rerun = priorScreen(db, 4, {}, legacy);
    expect(db.get(rerun).evaluationHash).toBe(db.get(legacy).evaluationHash);
    const binance = db.admitBtcStageA({ ...current([]), id: undefined, config: { phase: 'development' } },
      { market: 'binance-btcusdt', phase: 'development', fromMs: DEV - 1000 * DAY, toMs: DEV - 910 * DAY });
    const complete = [{ trialId: screen, choices: 0 }, { trialId: legacy, choices: 2 }, { trialId: funded, choices: 2 },
      { trialId: failed, choices: 1 }, { trialId: rerun, choices: 0 }];
    const admit = (claims: unknown) => db.admitBtcStageA(current(claims), { market: 'lighter-btc-1', phase: 'development', fromMs: DEV, toMs: DEV + 90 * DAY });
    const before = db.list().length;
    expect(() => admit(complete.filter(c => c.trialId !== failed))).toThrow('omits a registered Lighter development trial: ' + failed);
    expect(() => admit(complete.map(c => c.trialId === rerun ? { ...c, choices: 2 } : c))).toThrow('the registry supports 0');
    expect(() => admit(complete.map(c => c.trialId === legacy ? { ...c, choices: 1 } : c))).toThrow('the registry supports 2');
    expect(() => admit([...complete, { trialId: binance.id, choices: 1 }])).toThrow('lists an unregistered trial');
    expect(() => admit([...complete, { trialId: complete[0].trialId, choices: 0 }])).toThrow('Invalid campaign trial declaration');
    expect(db.list()).toHaveLength(before);
    const admitted = admit(complete);
    expect(db.get(admitted.id).identity.config).toMatchObject({ campaignTrials: complete });
    // The campaign adds 5 choices to the one current rule: 10000 - floor(500 / 6).
    expect(stageAConfidenceBps(1, complete.reduce((sum, c) => sum + c.choices, 0))).toBe(9917);
  } finally { db.close(); }
});

test('the current operational campaign: a copy of the registry accepts exactly the derived declaration', () => {
  const live = join(import.meta.dir, '..', 'data', 'research-trials.sqlite');
  if (!existsSync(live)) return;
  const dir = scratch(), path = join(dir, 'copy.sqlite');
  // Use SQLite's own backup so a live WAL is included; the operational file is opened read-only.
  const source = new ResearchTrials(live, { readonly: true });
  try { source.db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`); } finally { source.close(); }
  const db = new ResearchTrials(path);
  try {
    const rows = db.list().filter(g => g.lane === 'history-walkforward' && (g.owner.entry === 'scripts/btc-funding-boundary-screen.ts' ||
      (g.owner.entry === 'scripts/btc-stage-a.ts' && (g.identity.config as any).stageAWindow?.market === 'lighter-btc-1')));
    const claims = rows.map(g => ({ trialId: g.id, choices: db.get(g.id).candidates.length }));
    const choices = claims.reduce((sum, c) => sum + c.choices, 0);
    const admitted = db.admitBtcStageA(current(claims), { market: 'lighter-btc-1', phase: 'development',
      fromMs: Date.UTC(2030, 0, 1), toMs: Date.UTC(2030, 3, 1) });
    expect(db.get(admitted.id).status).toBe('started');
    console.log(`operational campaign: ${claims.length} trials, ${choices} prior choices; a two-rule family uses ${stageAConfidenceBps(2, choices)} bps`);
    expect(claims.length).toBeGreaterThanOrEqual(8);
  } finally { db.close(); }
});

workerTest('freeze, develop and inspect send the campaign-adjusted confidence to the worker', () => {
  const dir = scratch(), db = join(dir, 'registry.sqlite');
  const registry = new ResearchTrials(db);
  let claims: { trialId: string; choices: number }[];
  try {
    const a = priorStageA(registry, 3, ['btc-hourly-trend-breadth-v1', 'btc-hourly-failed-auction-v1']);
    const b = priorStageA(registry, 2, [RULE]);
    claims = [{ trialId: a, choices: 2 }, { trialId: b, choices: 1 }];
  } finally { registry.close(); }
  const write = (file: string, value: unknown) => { const bytes = JSON.stringify(value); writeFileSync(join(dir, file), bytes); return sha256Hex(bytes); };
  const development = tape(DEV, 'air-gap-breakout');
  const tapeSha = write('development-tape.json', development);
  const sourceSha = write('development-source.json', { source: 'synthetic; no venue or live authority' });
  const proposal = (extra: Record<string, unknown>) => ({ schema: 'algory-btc-stage-a-plan-v1', market: 'lighter-btc-1', family: [RULE], policy: POLICY,
    ...extra, development: { window: development.window, sha256: tapeSha, sourceEvidenceSha256: sourceSha },
    confirmation: { window: { fromMs: CONFIRM, toMs: CONFIRM + 96 * DAY }, sha256: sha256Hex('unused'), sourceEvidenceSha256: sha256Hex('unused source') } });
  write('bad.json', proposal({ campaignTrials: [{ trialId: 'not-a-uuid', choices: 1 }] }));
  expect(() => freezeStageA(join(dir, 'bad.json'), dir)).toThrow('campaignTrials');
  write('missing.json', proposal({}));
  expect(() => freezeStageA(join(dir, 'missing.json'), dir)).toThrow('must declare campaignTrials');
  expect(existsSync(join(dir, 'plan.json'))).toBe(false);
  write('proposal.json', proposal({ campaignTrials: claims }));
  const { planSha256 } = freezeStageA(join(dir, 'proposal.json'), dir);
  const result = runStageA(dir, planSha256, 'development', db);
  const report = JSON.parse(readFileSync(join(dir, 'development-report.json'), 'utf8'));
  const intervals = report.evaluation.trials[0].scenarios.find((s: { cost: number }) => s.cost === 5).intervals;
  // One current rule plus three campaign choices: 10000 - floor(500 / 4).
  expect(intervals.map((x: any) => [x.worker.bootstrap.confidenceBps, x.worker.status])).toEqual([[9875, 'estimated'], [9875, 'estimated']]);
  expect(inspectStageA(dir, planSha256, 'development', db)).toMatchObject({ state: 'reproduced', resultSha256: result.resultSha256 });
  const check = new ResearchTrials(db, { readonly: true });
  try { expect(check.get(result.trialId).identity.config).toMatchObject({ campaignTrials: claims }); }
  finally { check.close(); }
}, 120_000);
