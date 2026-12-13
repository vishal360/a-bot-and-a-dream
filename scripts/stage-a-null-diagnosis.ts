// Isolation: reads a committed null-calibration receipt and the pre-registered plan; no venue, network, live data or worker.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { completeFamilies, lfSha256, loadPlan, PLAN_LF_SHA256, stableJson, type NullRow } from './stage-a-null-calibration';
import { NULL_DGPS, wilson95, type NullCalibrationPlan, type NullDgp } from './stage-a-null-dgp';

/** Normal quantile for the 0.625% lower tail of the 9875 two-sided interval, as written in the plan's secondary endpoints. */
export const NORMAL_QUANTILE_9875 = 2.4977;
/** Pre-registered cadence threshold: a full 600-family serial runtime over 10 minutes moves the CI job off every push. */
export const CADENCE_THRESHOLD_MS = 600_000;
const RECEIPT_SCHEMA = 'algory-stage-a-null-calibration-receipt-v1', DECISION_SCHEMA = 'algory-stage-a-null-calibration-decision-v1';
const LANES = ['flat', 'fundedHold'] as const;
const BLOCKS = [7, 14] as const;

export type NullReceipt = { schema: string; planLfSha256: string; gate: string; seedSet: string; horizonDays: number;
  sourceLfPins: Record<string, string>; computeMs: number; wallMs: number; rows: NullRow[]; summary: Record<string, unknown>; runtime?: unknown };
export type SdRatioCell = { families: number; excluded: number; medianIntervalSd: number | null; acrossFamilySd: number | null;
  ratio: number | null };
export type DgpDiagnosis = { families: number; falsePasses: number; rate: number; wilson95: [number, number];
  perRule: Record<string, { passes: number; rate: number; inconclusive: number }>;
  statisticalCriterionPasses: number; statisticalCriterionRate: number;
  bootstrapSdRatio: Record<string, Partial<Record<typeof LANES[number], Record<string, SdRatioCell>>>> };
export type Decision = { decision: 'no-gate-change' | 'tighten'; exceedingDgps: NullDgp[] };

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
const sampleSd = (values: number[]) => {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1));
};
/** Same definition as the receipt's statisticalCriterionPasses: both cost-5 interval verdicts passed. */
const statisticalPass = (rule: NullRow['rules'][number]) =>
  rule.cost5.intervals.length === 2 && rule.cost5.intervals.every(interval => interval.verdict === 'passed-criteria');
const inconclusive = (rule: NullRow['rules'][number]) =>
  !rule.cost5.intervals.some(interval => interval.flat !== null || interval.fundedHold !== null);

/** Pre-registered secondary diagnostics per dgp, computed from receipt rows only. Never an acceptance criterion. */
export function diagnose(receipt: NullReceipt, plan: NullCalibrationPlan) {
  const out: Partial<Record<NullDgp, DgpDiagnosis>> = {};
  for (const dgp of NULL_DGPS) {
    const rows = receipt.rows.filter(row => row.dgp === dgp);
    if (!rows.length) continue;
    const falsePasses = rows.filter(row => row.survivor !== null).length;
    const statisticalCriterionPasses = rows.filter(row => row.rules.some(statisticalPass)).length;
    const perRule: DgpDiagnosis['perRule'] = {}, bootstrapSdRatio: DgpDiagnosis['bootstrapSdRatio'] = {};
    for (const name of plan.gate.family) {
      const trials = rows.map(row => row.rules.find(r => r.rule === name) ?? null);
      const passes = trials.filter(t => t?.passed).length;
      perRule[name] = { passes, rate: passes / rows.length, inconclusive: trials.filter(t => !t || inconclusive(t)).length };
      bootstrapSdRatio[name] = {};
      for (const lane of LANES) {
        const cells: Record<string, SdRatioCell> = {};
        for (const block of BLOCKS) {
          const estimated = trials.map(t => t?.cost5.intervals.find(i => i.meanBlockPeriods === block)?.[lane] ?? null)
            .filter((i): i is { mean: number; lower: number; upper: number } => i !== null);
          const medianIntervalSd = median(estimated.map(i => (i.mean - i.lower) / NORMAL_QUANTILE_9875));
          const acrossFamilySd = sampleSd(estimated.map(i => i.mean));
          cells[String(block)] = { families: estimated.length, excluded: rows.length - estimated.length, medianIntervalSd, acrossFamilySd,
            ratio: medianIntervalSd !== null && acrossFamilySd !== null && acrossFamilySd > 0 ? medianIntervalSd / acrossFamilySd : null };
        }
        bootstrapSdRatio[name]![lane] = cells;
      }
    }
    out[dgp] = { families: rows.length, falsePasses, rate: falsePasses / rows.length, wilson95: wilson95(falsePasses, rows.length),
      perRule, statisticalCriterionPasses, statisticalCriterionRate: statisticalCriterionPasses / rows.length, bootstrapSdRatio };
  }
  return out;
}

/** The pre-registered acceptance rule, applied to survivors counted from rows (never the stored summary). */
export function decide(receipt: NullReceipt, plan: NullCalibrationPlan): Decision {
  if (receipt.seedSet !== 'measurement' || receipt.gate !== 'base') refuse('a decision is derived only from the base gate on the measurement set');
  if (receipt.planLfSha256 !== PLAN_LF_SHA256) refuse('receipt was measured under a different plan hash');
  if (receipt.horizonDays !== plan.gate.horizonDays || receipt.rows.some(row => row.horizonDays !== receipt.horizonDays)) {
    refuse('decision requires the registered horizon');
  }
  if (stableJson(receipt.sourceLfPins) !== stableJson(plan.sourceLfPins)) refuse('receipt source pins differ from the files now');
  if (receipt.rows.some(row => !NULL_DGPS.includes(row.dgp))) refuse('receipt contains an unregistered dgp');
  for (const dgp of NULL_DGPS) {
    if (!completeFamilies(plan, receipt.rows.filter(row => row.dgp === dgp), receipt.seedSet)) {
      refuse(`receipt does not hold the registered ${plan.endpoints.primary.families} measurement families for ${dgp}`);
    }
  }
  const limit = plan.endpoints.primary.acceptanceMaxFalsePasses;
  const exceedingDgps = NULL_DGPS.filter(dgp => receipt.rows.filter(row => row.dgp === dgp && row.survivor !== null).length > limit);
  return { decision: exceedingDgps.length ? 'tighten' : 'no-gate-change', exceedingDgps };
}

/** Summed shard computeMs is the serial runtime the cadence rule uses. */
export const cadence = (receipt: NullReceipt) => receipt.computeMs > CADENCE_THRESHOLD_MS ? 'path-filtered-nightly' : 'every-push';

class Refusal extends Error {}
const refuse = (reason: string): never => { throw new Refusal(reason); };

function main(args: string[]) {
  const options: Record<string, string> = {};
  for (let k = 0; k < args.length; k += 2) {
    const key = args[k]!, value = args[k + 1];
    if (!['--receipt', '--plan', '--out-decision'].includes(key) || value === undefined) refuse(`unknown or incomplete argument ${key}`);
    if (options[key] !== undefined) refuse(`duplicate argument ${key}`);
    options[key] = value!;
  }
  const { plan } = loadPlan(options['--plan'] ?? refuse('--plan is required'));
  const bytes = readFileSync(resolve(options['--receipt'] ?? refuse('--receipt is required')));
  const receipt = JSON.parse(Buffer.from(bytes).toString('utf8')) as NullReceipt;
  if (receipt.schema !== RECEIPT_SCHEMA) refuse('not a null-calibration receipt');
  if (receipt.planLfSha256 !== PLAN_LF_SHA256) refuse('receipt was measured under a different plan hash');
  const receiptLfSha256 = lfSha256(bytes);
  const diagnosis = diagnose(receipt, plan), ci = cadence(receipt);
  const out = options['--out-decision'];
  // Partial runs remain useful for diagnostics, but cannot produce an endpoint decision.
  let outcome: Decision | undefined;
  try { outcome = decide(receipt, plan); } catch (error) {
    if (out !== undefined || !(error instanceof Refusal)) throw error;
  }
  if (out !== undefined && outcome) {
    const decision = { schema: DECISION_SCHEMA, planLfSha256: PLAN_LF_SHA256, measurementReceiptLfSha256: receiptLfSha256,
      decision: outcome.decision, exceedingDgps: outcome.exceedingDgps, cadence: ci, measuredComputeMs: receipt.computeMs,
      measurement: Object.fromEntries(NULL_DGPS.map(dgp => [dgp, { families: diagnosis[dgp]!.families, falsePasses: diagnosis[dgp]!.falsePasses,
        wilson95: diagnosis[dgp]!.wilson95 }])),
      inflation: null, confirmation: null, gateInForce: { gate: 'base', seedSet: 'measurement' } };
    writeFileSync(resolve(out), stableJson(decision));
  }
  console.log(`RESULT ${JSON.stringify({ receiptLfSha256, seedSet: receipt.seedSet, gate: receipt.gate, horizonDays: receipt.horizonDays,
    computeMs: receipt.computeMs, wallMs: receipt.wallMs, ...outcome, cadence: ci, diagnosis })}`);
}

if (import.meta.main) {
  try {
    main(Bun.argv.slice(2));
  } catch (error) {
    console.log(`REFUSED ${(error as Error).message.replaceAll('\n', ' ')}`);
    process.exitCode = 2;
  }
}
