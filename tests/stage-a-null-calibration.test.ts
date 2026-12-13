// Isolation: synthetic rows and the read-only registered plan. No gate or worker runs.
import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { loadPlan, PLAN_LF_SHA256, receiptExitCode, shardExitCode, summarize, type NullRow } from '../scripts/stage-a-null-calibration';

const planPath = resolve(import.meta.dir, '../research/stage_a_null_calibration_plan.json');
const { plan } = loadPlan(planPath);

test('merge refuses a complete shard with stale source identity before writing a receipt', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'null-merge-'));
  const input = resolve(dir, 'shard.json'), output = resolve(dir, 'receipt.json');
  try {
    writeFileSync(input, JSON.stringify({ schema: 'algory-stage-a-null-calibration-shard-v1', planLfSha256: PLAN_LF_SHA256,
      sourceLfPins: { ...plan.sourceLfPins, 'src/btc-stage-a.ts': '0'.repeat(64) }, seedSet: 'measurement', gate: 'base',
      horizonDays: 90, dgps: ['iid'], families: { from: 0, to: 199 }, shard: { index: 0, count: 1 },
      runtime: { bun: Bun.version, platform: process.platform, worker: null }, rows: rows() }));
    const result = Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../scripts/stage-a-null-calibration.ts'),
      'merge', '--plan', planPath, '--merge', input, '--out', output]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).toContain('REFUSED shard source pins differ from the files now');
    expect(existsSync(output)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
const rows = (count = 200, passes = 0): NullRow[] => Array.from({ length: count }, (_, familyIndex) => ({
  dgp: 'iid', familyIndex, horizonDays: 90, rules: [], survivor: familyIndex < passes ? { rule: plan.gate.family[0], exposureBps: 5000 } : null,
}));

test('a registered endpoint accepts up to ten false passes', () => {
  for (const passes of [1, 10, 11]) {
    const summary = summarize(plan, rows(200, passes), 90);
    expect(summary.iid).toMatchObject({ complete: true, overLimit: passes > 10, accepted: passes <= 10 });
    expect(receiptExitCode(summary)).toBe(passes > 10 ? 1 : 0);
  }
});

test('partial shards fail only over the limit and cannot pass as receipts', () => {
  for (const passes of [0, 11]) {
    const summary = summarize(plan, rows(passes || 10, passes), 90);
    expect(summary.iid).toMatchObject({ complete: false, accepted: false });
    expect(shardExitCode(summary)).toBe(passes ? 1 : 0);
    expect(receiptExitCode(summary)).toBe(1);
  }
  expect(receiptExitCode({})).toBe(1);
});

test('families must match the exact integer index set once per process', () => {
  for (const familyIndex of [1, -1, 200, 0.5, '0']) {
    const input = rows();
    input[0].familyIndex = familyIndex as number;
    expect(summarize(plan, input, 90).iid).toMatchObject({ complete: false, accepted: false });
  }
  expect(summarize(plan, [...rows(), ...rows(1)], 90).iid.complete).toBe(false);
});

test('both the reported and measured horizons must match', () => {
  const input = rows();
  expect(summarize(plan, input, 1827).iid.accepted).toBe(false);
  input[0].horizonDays = 91;
  expect(summarize(plan, input, 90).iid.accepted).toBe(false);
});
