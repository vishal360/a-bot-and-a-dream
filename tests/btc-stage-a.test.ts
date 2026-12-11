import { describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLighterStageADevelopment, inspectStageA, previewStageAOpportunities, runStageA } from '../scripts/btc-stage-a';
import { evaluateStageA, stageAConfidenceBps, type StageATape } from '../src/btc-stage-a';
import { fundedDevelopmentSchedule } from '../src/btc-stage-a-candidates';
import { ResearchTrials } from '../src/research-trials';
import { CONFIRM, DEV, POLICY, RULE, setup, tape } from './fixtures/btc-stage-a';

const HOUR = 3_600_000;
const requireWorker = process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1';

describe('BTC Stage A historical qualification', () => {
  test('the funded candidates enter on the next open and never use a later bar to revise a prefix', () => {
    const trend = Array.from({ length: 15 }, (_, i) => ({ high: 10100n + BigInt(i * 10), low: 9900n + BigInt(i * 10), close: 10000n + BigInt(i * 10) }));
    const breadth = 'btc-hourly-trend-breadth-v1', auction = 'btc-hourly-failed-auction-v1';
    const first = fundedDevelopmentSchedule(trend, breadth);
    expect(first.positions.slice(7, 15)).toEqual([false, false, true, true, true, true, false, true]);
    const reclaim = Array.from({ length: 15 }, () => ({ high: 10100n, low: 9900n, close: 10000n }));
    reclaim[6] = { high: 10100n, low: 9800n, close: 10050n };
    expect(fundedDevelopmentSchedule(reclaim, auction).positions.slice(6, 13)).toEqual([false, true, true, true, true, false, false]);
    for (const [bars, rule] of [[trend, breadth], [reclaim, auction]] as const) {
      const full = fundedDevelopmentSchedule(bars, rule).positions;
      for (let i = 1; i <= bars.length; i++) expect(fundedDevelopmentSchedule(bars.slice(0, i), rule).positions).toEqual(full.slice(0, i));
    }
  });
  test('rejects choice counts outside the statistics worker confidence range', () => {
    expect(stageAConfidenceBps(2, 48)).toBe(9990);
    expect(() => stageAConfidenceBps(2, 49)).toThrow('worker limit');
    for (const count of [-1, 0.5, NaN]) expect(() => stageAConfidenceBps(2, count)).toThrow('prior selectable count');
  });

  test('rejects missing settlement, bar gaps, invalid costs policy and duplicate attempt membership', () => {
    const input = tape(DEV, 'flat');
    input.bars[1].funding = null;
    expect(() => evaluateStageA(input, [RULE], POLICY)).toThrow('funding bounds');
    input.bars[1] = { ...input.bars[0] };
    expect(() => evaluateStageA(input, [RULE], POLICY)).toThrow('discontinuity');
    expect(() => evaluateStageA(input, [RULE], { ...POLICY, minimumExcessBps: 0 })).toThrow('policy');
    expect(() => evaluateStageA(input, [RULE, RULE], POLICY)).toThrow('family');
  });

  (requireWorker ? test : test.skip)('seals one selection, reproduces it with Python, rejects repeat and overlap in the trial registry', () => {
    const base = mkdtempSync(join(tmpdir(), 'algory-stage-a-'));
    const directory = join(base, 'stage-a'), db = join(base, 'registry.sqlite');
    const setup1 = setup(directory, tape(DEV, 'air-gap-breakout'), tape(CONFIRM, 'air-gap-breakout'));
    expect(() => runStageA(directory, setup1.planSha256, 'confirmation', db, '0'.repeat(64))).toThrow();
    const development = runStageA(directory, setup1.planSha256, 'development', db);
    expect(development.outcome).toBe('historical-criteria-cleared');
    const custodyPin = setup1.custody(development.resultSha256);
    expect(() => runStageA(directory, setup1.planSha256, 'confirmation', db, '0'.repeat(64))).toThrow('custody receipt differs');
    const confirmation = runStageA(directory, setup1.planSha256, 'confirmation', db, custodyPin);
    expect(confirmation.outcome).toBe('historical-criteria-cleared');
    expect(confirmation.authority.ordersAuthorized).toBe(false);
    expect(inspectStageA(directory, setup1.planSha256, 'confirmation', db)).toMatchObject({ state: 'reproduced', resultSha256: confirmation.resultSha256 });
    expect(() => runStageA(directory, setup1.planSha256, 'confirmation', db, custodyPin)).toThrow('report already exists');
    const registry = new ResearchTrials(db, { readonly: true });
    try { expect(registry.get(confirmation.trialId).candidateCount).toBe(1); }
    finally { registry.close(); }
    const another = join(base, 'overlap');
    const differentMarket = (t: StageATape) => ({ ...t, market: 'binance-btcusdt' as const });
    const setup2 = setup(another, differentMarket(tape(CONFIRM + HOUR * 24, 'flat')), differentMarket(tape(Date.UTC(2022, 0, 1), 'flat')));
    expect(() => runStageA(another, setup2.planSha256, 'development', db)).toThrow('overlaps');
    const report = join(directory, 'confirmation-report.json');
    writeFileSync(report, Buffer.concat([readFileSync(report), Buffer.from('\n')]));
    expect(() => inspectStageA(directory, setup1.planSha256, 'confirmation', db)).toThrow('retained SHA-256');
  }, 50_000);

  (requireWorker ? test : test.skip)('parks the flat hypothesis without opening confirmation and counts worker-side insufficiency', () => {
    const base = mkdtempSync(join(tmpdir(), 'algory-stage-a-'));
    const directory = join(base, 'stage-a'), db = join(base, 'registry.sqlite');
    const config = setup(directory, tape(DEV, 'flat'), tape(CONFIRM, 'air-gap-breakout'));
    // Malformed bytes would fail the tape hash if the rejected candidate reached the protected read.
    writeFileSync(join(directory, 'confirmation-tape.json'), 'unreadable as a tape');
    const result = runStageA(directory, config.planSha256, 'development', db);
    expect(result.outcome).toBe('parked');
    expect(() => runStageA(directory, config.planSha256, 'confirmation', db, config.custody(result.resultSha256))).toThrow('Keep confirmation sealed');
    const report = JSON.parse(readFileSync(join(directory, 'development-report.json'), 'utf8'));
    expect(report.evaluation.trials[0].scenarios[1].intervals.map((item: { verdict: { reason: string } }) => item.verdict.reason)).toEqual(['insufficient-sample', 'insufficient-sample']);
  }, 20_000);

  (requireWorker ? test : test.skip)('applies adverse funding to held inventory before the next-open exit', () => {
    const input = tape(DEV, 'air-gap-breakout');
    for (let i = 0; i < input.bars.length; i++) {
      if (i % 48 === 31) input.bars[i].funding = { lowMicrosPerBtc: '-1800000', highMicrosPerBtc: '0' };
    }
    const result = evaluateStageA(input, [RULE], POLICY);
    const referenceCost = result.trials[0].scenarios[1];
    expect(referenceCost.closedCycles).toBe(48);
    expect(BigInt(referenceCost.excessCashMicros!)).toBeLessThan(0n);
    expect(result.survivor).toBeNull();
  }, 20_000);

  (requireWorker ? test : test.skip)('checks public development metadata and denies that provenance for confirmation before tape access', () => {
    const base = mkdtempSync(join(tmpdir(), 'algory-stage-a-'));
    const directory = join(base, 'stage-a'), db = join(base, 'registry.sqlite');
    const fixture = tape(DEV, 'air-gap-breakout'), prospective = tape(CONFIRM, 'air-gap-breakout');
    const checked = join(base, 'development-only');
    const { development } = setup(checked, fixture, prospective, 'development');
    expect(checkLighterStageADevelopment(checked, development.sha256, development.sourceEvidenceSha256)).toMatchObject({
      state: 'verified-development-tape', hours: 2304, authority: { promotionAuthorized: false } });
    expect(() => checkLighterStageADevelopment(checked, '0'.repeat(64), development.sourceEvidenceSha256)).toThrow('exact development tape');

    const config = setup(directory, fixture, prospective, 'confirmation');
    const result = runStageA(directory, config.planSha256, 'development', db);
    writeFileSync(join(directory, 'confirmation-tape.json'), 'must remain unread');
    expect(() => runStageA(directory, config.planSha256, 'confirmation', db, config.custody(result.resultSha256))).toThrow('restricted to its exact development tape');
    const registry = new ResearchTrials(db, { readonly: true });
    try { expect(registry.list()).toHaveLength(1); }
    finally { registry.close(); }
  }, 20_000);

  (requireWorker ? test : test.skip)('locks future custody dates before returns and binds the later tape to the previously sealed selection', () => {
    const base = mkdtempSync(join(tmpdir(), 'algory-stage-a-'));
    const directory = join(base, 'prospective'), db = join(base, 'registry.sqlite');
    const future = tape(CONFIRM, 'air-gap-breakout');
    try {
      setSystemTime(new Date(CONFIRM - HOUR));
      const config = setup(directory, tape(DEV, 'air-gap-breakout'), future, undefined, true);
      expect(previewStageAOpportunities(directory, config.planSha256).blocks).toHaveLength(3);
      const result = runStageA(directory, config.planSha256, 'development', db);
      expect(result.outcome).toBe('historical-criteria-cleared');
      expect(() => runStageA(directory, config.planSha256, 'confirmation', db, '0'.repeat(64))).toThrow('complete confirmation window');
      setSystemTime(new Date(future.window.toMs + HOUR));
      const another = join(base, 'collision');
      const overlap = setup(another, future, tape(Date.UTC(2020, 11, 31) + 300 * 24 * HOUR, 'flat'), undefined, true);
      expect(() => runStageA(another, overlap.planSha256, 'development', db)).toThrow('reserved prospective confirmation');
      const sealed = runStageA(directory, config.planSha256, 'confirmation', db, config.custody(result.resultSha256));
      expect(inspectStageA(directory, config.planSha256, 'confirmation', db)).toMatchObject({ resultSha256: sealed.resultSha256 });
    } finally { setSystemTime(); }
  }, 50_000);
});

describe('Stage A frozen benchmark exposure drift', () => {
  type Drift = { blocks: { fromMs: number; toMs: number; candidateBps: number; benchmarkBps: number; differenceBps: number }[]; withinLimit: boolean };
  const driftOf = (scenario: object) => (scenario as { exposureDrift: Drift }).exposureDrift;
  test('accepts only a whole-bps limit between 1 and 9500', () => {
    const input = tape(DEV, 'flat');
    for (const limit of [0, 9501, 1.5, null, '25']) {
      expect(() => evaluateStageA(input, [RULE], { ...POLICY, maximumBlockExposureDriftBps: limit as number })).toThrow('policy');
    }
  });

  (requireWorker ? test : test.skip)('makes a cleared candidate inconclusive when any block exceeds the frozen limit', () => {
    const input = tape(DEV, 'air-gap-breakout');
    const legacy = evaluateStageA(input, [RULE], POLICY);
    expect(legacy.survivor?.rule).toBe(RULE);
    expect(legacy.trials[0].scenarios.every(s => !('exposureDrift' in s))).toBe(true);

    const traced = evaluateStageA(input, [RULE], { ...POLICY, maximumBlockExposureDriftBps: 9500 });
    const scenarios = traced.trials[0].scenarios;
    const widest = Math.max(...scenarios.flatMap(s => driftOf(s).blocks.map(b => Math.abs(b.differenceBps))));
    expect(widest).toBeGreaterThan(1);
    for (const scenario of scenarios) {
      const { blocks, withinLimit } = driftOf(scenario);
      // A 96-day tape uses three contiguous 32-day blocks.
      expect(blocks.map(b => [b.fromMs, b.toMs])).toEqual([0, 1, 2].map(k => [DEV + k * 32 * 86_400_000, DEV + (k + 1) * 32 * 86_400_000]));
      expect(withinLimit).toBe(true);
      for (const b of blocks) expect(b.differenceBps).toBe(b.candidateBps - b.benchmarkBps);
    }
    // Apart from the added trace, the decision and worker requests are unchanged.
    const strip = (result: typeof traced) => JSON.stringify(result, (key, value) => key === 'exposureDrift' ? undefined : value);
    expect(strip(traced)).toBe(JSON.stringify(legacy));

    const atLimit = evaluateStageA(input, [RULE], { ...POLICY, maximumBlockExposureDriftBps: widest });
    expect(atLimit.survivor?.rule).toBe(RULE);
    const beyond = evaluateStageA(input, [RULE], { ...POLICY, maximumBlockExposureDriftBps: widest - 1 });
    expect(beyond.survivor).toBeNull();
    expect(beyond.trials[0].passed).toBe(false);
    for (const [i, scenario] of beyond.trials[0].scenarios.entries()) {
      const exceeded = driftOf(scenario).blocks.some(b => Math.abs(b.differenceBps) > widest - 1);
      expect(driftOf(scenario).withinLimit).toBe(!exceeded);
      expect(scenario.passed).toBe(legacy.trials[0].scenarios[i].passed && !exceeded);
      expect(scenario.intervals.map(x => x.inputSha256)).toEqual(legacy.trials[0].scenarios[i].intervals.map(x => x.inputSha256));
    }
  }, 60_000);
});
