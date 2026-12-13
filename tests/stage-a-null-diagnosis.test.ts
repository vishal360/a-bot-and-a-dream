// Isolation: synthetic and committed null receipts only. Decision output goes to a temporary directory.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PLAN_LF_SHA256, type NullRow } from '../scripts/stage-a-null-calibration';
import { test, expect } from 'bun:test';
import { resolve } from 'node:path';
import { cadence, decide, diagnose, NORMAL_QUANTILE_9875, type NullReceipt } from '../scripts/stage-a-null-diagnosis';
import type { NullCalibrationPlan, NullDgp } from '../scripts/stage-a-null-dgp';

const ROOT = resolve(import.meta.dir, '..');
const plan = JSON.parse(readFileSync(resolve(ROOT, 'research/stage_a_null_calibration_plan.json'), 'utf8')) as NullCalibrationPlan;
const [TREND, AUCTION] = plan.gate.family as [string, string];
const Z = 2.4977;

/** An interval whose (mean - lower) / 2.4977 equals sd. */
const iv = (mean: number, sd: number) => ({ mean, lower: mean - Z * sd, upper: mean + Z * sd });
const intervals = (mean: number, sd: number, verdicts: [string, string]) => [7, 14].map((block, k) => ({
  meanBlockPeriods: block, periods: 90, inputSha256: 'x', flat: iv(mean, sd), fundedHold: iv(mean, sd), verdict: verdicts[k] }));
const rule = (name: string, passed: boolean, list: ReturnType<typeof intervals>) => ({ rule: name, passed, cost10Passed: passed,
  cost5: { failure: list.length ? null : 'insufficient-cycles', closedCycles: list.length ? 30 : 10, excessCashMicros: null,
    excessMatchedMicros: null, drawdownMicros: '0', exposureBps: 5000, intervals: list } });
const row = (dgp: NullDgp, familyIndex: number, survivor: string | null, rules: ReturnType<typeof rule>[]): NullRow =>
  ({ dgp, familyIndex, horizonDays: 90, survivor: survivor ? { rule: survivor, exposureBps: 5000 } : null, rules });
const receipt = (rows: NullRow[], computeMs = 1000): NullReceipt => ({ schema: 'algory-stage-a-null-calibration-receipt-v1',
  planLfSha256: PLAN_LF_SHA256, sourceLfPins: plan.sourceLfPins, gate: 'base', seedSet: 'measurement', horizonDays: 90, computeMs, wallMs: computeMs, rows, summary: {} });

const P = 'passed-criteria', F = 'failed-criteria';
const handBuilt = receipt([
  row('iid', 0, TREND, [rule(TREND, true, intervals(1, 1, [P, P])), rule(AUCTION, false, [])]),
  row('iid', 1, null, [rule(TREND, true, intervals(2, 1, [P, F])), rule(AUCTION, false, intervals(0, 3, [F, F]))]),
  row('iid', 2, AUCTION, [rule(TREND, false, intervals(3, 2, [F, F])), rule(AUCTION, true, intervals(3, 1, [F, P]))]),
  row('iid', 3, null, [rule(TREND, false, intervals(4, 2, [P, P])), rule(AUCTION, false, intervals(6, 2, [F, F]))]),
]);

test('the pre-registered normal quantile is the 0.625% lower tail', () => {
  expect(NORMAL_QUANTILE_9875).toBe(2.4977);
});

test('diagnose computes counts, marginal rates and the statistical-criterion rate from rows', () => {
  const iid = diagnose(handBuilt, plan).iid!;
  expect(iid.families).toBe(4);
  expect(iid.falsePasses).toBe(2);
  expect(iid.rate).toBe(0.5);
  expect(iid.wilson95[0]).toBeLessThan(0.5);
  expect(iid.wilson95[1]).toBeGreaterThan(0.5);
  expect(iid.perRule[TREND]).toEqual({ passes: 2, rate: 0.5, inconclusive: 0 });
  expect(iid.perRule[AUCTION]).toEqual({ passes: 1, rate: 0.25, inconclusive: 1 });
  // rows 0 and 3 have a rule with both cost-5 verdicts passed-criteria; row 3's rule did not pass the full gate
  expect(iid.statisticalCriterionPasses).toBe(2);
  expect(iid.statisticalCriterionRate).toBe(0.5);
  expect(diagnose(handBuilt, plan)['dependent-residual']).toBeUndefined();
});

test('bootstrapSdRatio is median interval SD over across-family SD of the mean, excluding inconclusive rows', () => {
  const ratios = diagnose(handBuilt, plan).iid!.bootstrapSdRatio;
  // TREND means 1,2,3,4 (sample SD sqrt(5/3)); interval SDs 1,1,2,2 (median 1.5)
  for (const lane of ['flat', 'fundedHold'] as const) for (const block of ['7', '14']) {
    const cell = ratios[TREND]![lane]![block]!;
    expect(cell.families).toBe(4);
    expect(cell.excluded).toBe(0);
    expect(cell.medianIntervalSd).toBeCloseTo(1.5, 12);
    expect(cell.acrossFamilySd).toBeCloseTo(Math.sqrt(5 / 3), 12);
    expect(cell.ratio).toBeCloseTo(1.5 / Math.sqrt(5 / 3), 12);
  }
  // AUCTION: row 0 has no intervals; means 0,3,6 (sample SD 3); interval SDs 3,1,2 (median 2)
  const cell = ratios[AUCTION]!.flat!['14']!;
  expect(cell).toMatchObject({ families: 3, excluded: 1 });
  expect(cell.medianIntervalSd).toBeCloseTo(2, 12);
  expect(cell.acrossFamilySd).toBeCloseTo(3, 12);
  expect(cell.ratio).toBeCloseTo(2 / 3, 12);
});

test('a cell with fewer than two estimated intervals has no ratio', () => {
  const one = receipt([row('iid', 0, null, [rule(TREND, false, intervals(1, 1, [F, F])), rule(AUCTION, false, [])])]);
  const ratios = diagnose(one, plan).iid!.bootstrapSdRatio;
  expect(ratios[TREND]!.flat!['7']).toMatchObject({ families: 1, excluded: 0, ratio: null });
  expect(ratios[AUCTION]!.fundedHold!['7']).toMatchObject({ families: 0, excluded: 1, ratio: null, medianIntervalSd: null });
});

const survivors = (dgp: NullDgp, count: number, total = 200) =>
  Array.from({ length: total }, (_, k) => row(dgp, k, k < count ? TREND : null, [rule(TREND, k < count, []), rule(AUCTION, false, [])]));

test('decide returns no-gate-change when every dgp is within the acceptance limit', () => {
  const all = receipt([...survivors('iid', 10), ...survivors('dependent-residual', 0), ...survivors('volatility-regimes', 9)]);
  expect(decide(all, plan)).toEqual({ decision: 'no-gate-change', exceedingDgps: [] });
});

test('decide returns tighten and lists every dgp over the limit', () => {
  const all = receipt([...survivors('iid', 10), ...survivors('dependent-residual', 11), ...survivors('volatility-regimes', 12)]);
  expect(decide(all, plan)).toEqual({ decision: 'tighten', exceedingDgps: ['dependent-residual', 'volatility-regimes'] });
});

test('decide counts survivors from rows, not from the stored summary', () => {
  const all = receipt([...survivors('iid', 11), ...survivors('dependent-residual', 0), ...survivors('volatility-regimes', 0)]);
  all.summary = { iid: { falsePasses: 0 } };
  expect(decide(all, plan).decision).toBe('tighten');
});

test('decision CLI checks registration before writing and reproduces the frozen decision', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'null-decision-'));
  const out = resolve(dir, 'decision.json'), input = resolve(dir, 'receipt.json');
  const run = (path: string, write = true) => Bun.spawnSync([process.execPath, resolve(ROOT, 'scripts/stage-a-null-diagnosis.ts'),
    '--plan', resolve(ROOT, 'research/stage_a_null_calibration_plan.json'), '--receipt', path, ...(write ? ['--out-decision', out] : [])]);
  const all = receipt([...survivors('iid', 0), ...survivors('dependent-residual', 0), ...survivors('volatility-regimes', 0)]);
  const invalid = (changes: Partial<NullReceipt>, reason: string) => {
    writeFileSync(input, JSON.stringify({ ...all, ...changes }));
    const result = run(input);
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).toContain(`REFUSED ${reason}`);
    expect(existsSync(out)).toBe(false);
  };
  try {
    invalid({ horizonDays: 91 }, 'decision requires the registered horizon');
    invalid({ sourceLfPins: { ...plan.sourceLfPins, 'src/btc-stage-a.ts': '0'.repeat(64) } }, 'receipt source pins differ from the files now');
    invalid({ rows: [{ ...all.rows[0], horizonDays: 91 }, ...all.rows.slice(1)] }, 'decision requires the registered horizon');
    for (const familyIndex of [1, 0.5, 200]) {
      invalid({ rows: [{ ...all.rows[0], familyIndex }, ...all.rows.slice(1)] }, 'receipt does not hold the registered');
    }
    invalid({ rows: all.rows.slice(1) }, 'receipt does not hold the registered');
    const partial = run(input, false);
    expect(partial.exitCode).toBe(0);
    expect(partial.stdout.toString()).not.toContain('"decision"');
    expect(run(resolve(ROOT, 'research/stage_a_null_calibration_measurement_receipt.json')).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(JSON.parse(readFileSync(resolve(ROOT, 'research/stage_a_null_calibration_decision.json'), 'utf8')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cadence follows the pre-registered 10-minute serial runtime rule', () => {
  expect(cadence(receipt([], 600_000))).toBe('every-push');
  expect(cadence(receipt([], 600_001))).toBe('path-filtered-nightly');
});
