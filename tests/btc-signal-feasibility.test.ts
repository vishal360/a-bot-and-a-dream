import { expect, test } from 'bun:test';
import type { Kline } from '../src/backtest-klines';
import { BTC_SIGNAL_FEASIBILITY_PLAN, countBtcSignalOpportunities } from '../src/btc-signal-feasibility';

const H = 3_600_000, START = Date.UTC(2026, 7, 30);
const defaults = { open: 100, high: 100.25, low: 99.75, close: 100, volume: 1 };
function sample(length = 32, changes: Record<number, Partial<Kline>> = {}) {
  return Array.from({ length }, (_, i): Kline => ({
    openTime: START + i * H, closeTime: START + (i + 1) * H - 1, ...defaults, ...changes[i],
  }));
}
const shock = { open: 100, close: 99.65, high: 100, low: 99.1 };
const shockPlan = (hours: Kline[]) => countBtcSignalOpportunities(hours, START)[0];
const rangePlan = (hours: Kline[]) => countBtcSignalOpportunities(hours, START)[1];

test('reversion uses the completed hour and exact drop threshold, with one fixed hold and no same-close reentry', () => {
  const beforeExit = sample(29, { 24: shock });
  expect(shockPlan(beforeExit)).toMatchObject({ entries: [START + 25 * H], exits: [], heldHours: 4, openAtWindowEnd: true });
  const atExit = sample(31, { 24: shock, 28: shock });
  const expected = shockPlan(atExit);
  expect(expected).toMatchObject({ entries: [START + 25 * H], exits: [START + 29 * H], heldHours: 4,
    orderIntents: 2, openAtWindowEnd: false, referenceTurnoverUsd: 2000, completedSignalCycles: 1,
    frictionSensitivity: [{ bps: 2, impliedFrictionMicros: '400000' }, { bps: 5, impliedFrictionMicros: '1000000' },
      { bps: 10, impliedFrictionMicros: '2000000' }],
  });
  expect(shockPlan(sample(31, { 24: { ...shock, close: 99.65000001 } })).entries).toEqual([]);
  expect(shockPlan(sample(31, { 24: { ...shock, low: 99.43 } })).entries).toEqual([]);
  const longer = shockPlan(sample(38, { 24: shock, 28: shock, 35: shock }));
  expect(longer.entries.filter(entry => entry < START + 31 * H)).toEqual(expected.entries);
  expect(longer.exits.filter(exit => exit < START + 31 * H)).toEqual(expected.exits);
});

test('range release needs compression, expansion and a close strictly above the prior channel', () => {
  const changes: Record<number, Partial<Kline>> = {};
  for (let i = 8; i < 20; i++) changes[i] = { high: 102, low: 98 };
  changes[24] = { high: 101, low: 99.75, close: 100.5 };
  expect(rangePlan(sample(31, changes))).toMatchObject({ entries: [START + 25 * H], exits: [START + 29 * H] });
  expect(rangePlan(sample(31, { ...changes, 24: { ...changes[24], close: 100.25 } })).entries).toEqual([]);
  expect(rangePlan(sample(31, { ...changes, 24: { high: 100.35, low: 99.85, close: 100.3 } })).entries).toEqual([]);
  expect(rangePlan(sample(31, { 24: changes[24] })).entries).toEqual([]);
});

test('feasibility refuses missing hours and cannot substitute another plan or candle bundle', () => {
  expect(() => shockPlan(sample(31, { 11: { closeTime: START + 13 * H - 1 } }))).toThrow('consecutive completed UTC hours');
  expect(() => shockPlan(sample(25))).toThrow('executable horizon');
  const script = 'scripts/btc-signal-feasibility.ts';
  const planProcess = Bun.spawnSync([process.execPath, script, 'plan'], { stdout: 'pipe', stderr: 'pipe' });
  expect(planProcess.exitCode).toBe(0);
  const result = JSON.parse(planProcess.stdout.toString());
  expect(result.scope).toEqual(BTC_SIGNAL_FEASIBILITY_PLAN.scope);
  expect(result.engine.sources.map((file: { file: string }) => file.file)).toContain('src/btc-signal-feasibility.ts');
  const run = (path: string, sha: string) =>
    Bun.spawnSync([process.execPath, script, 'run', path, sha], { stdout: 'pipe', stderr: 'pipe' });
  const wrongPlan = run('missing-feasibility-klines.json', '0'.repeat(64));
  expect(wrongPlan.exitCode).toBe(2);
  expect(wrongPlan.stderr.toString()).toContain('differs from the frozen digest');
  const wrongCandles = run('package.json', result.planSha256);
  expect(wrongCandles.exitCode).toBe(2);
  expect(wrongCandles.stderr.toString()).toContain('Candles differ from the fixed');
});
