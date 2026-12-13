// Isolation: synthetic tapes only; no venue, network or live data. Measures the unchanged production gate.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { evaluateStageA, stageAConfidenceBps } from '../src/btc-stage-a';
import { FUNDED_DEVELOPMENT_RULES } from '../src/btc-stage-a-candidates';
import { NULL_DGPS, nullTape, wilson95, type NullCalibrationPlan, type NullDgp } from './stage-a-null-dgp';

/** LF-normalized sha256 of research/stage_a_null_calibration_plan.json as committed in its own pre-registration commit. */
export const PLAN_LF_SHA256 = '0aee8d2de9bd4b1357c0603e3cb02a7170a1b3a87ea8866e7180665f6e085e1b';
const ROOT = resolve(import.meta.dir, '..');
const SHARD_SCHEMA = 'algory-stage-a-null-calibration-shard-v1', RECEIPT_SCHEMA = 'algory-stage-a-null-calibration-receipt-v1';
const GATES = ['base'] as const;
const USAGE = 'Usage: stage-a-null-calibration.ts run --plan <path> --seed-set <name> [--dgp <name>]... [--families <from>-<to>] ' +
  '[--horizon-days N] [--gate base] [--shard i/n] --out <path> | merge --merge <shard>... --plan <path> --out <receipt>';

class Refusal extends Error {}
const refuse = (reason: string): never => { throw new Refusal(reason); };

export const lfSha256 = (bytes: Uint8Array) =>
  createHash('sha256').update(Buffer.from(Buffer.from(bytes).toString('latin1').replaceAll('\r\n', '\n'), 'latin1')).digest('hex');

/** Byte-stable JSON: sorted keys, two-space indent, LF line endings. */
export function stableJson(value: unknown) {
  const sort = (item: unknown): unknown => Array.isArray(item) ? item.map(sort) : item !== null && typeof item === 'object'
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sort((item as Record<string, unknown>)[key])])) : item;
  return JSON.stringify(sort(value), null, 2) + '\n';
}

/** Refuse unless the plan bytes and every pinned source file match their registered hashes. */
export function loadPlan(path: string) {
  const bytes = readFileSync(resolve(path));
  if (lfSha256(bytes) !== PLAN_LF_SHA256) refuse('plan bytes differ from the pre-registered PLAN_LF_SHA256');
  const plan = JSON.parse(Buffer.from(bytes).toString('utf8')) as NullCalibrationPlan;
  if (plan.schema !== 'algory-stage-a-null-calibration-plan-v1' || plan.gate.entry !== 'evaluateStageA' || plan.gate.module !== 'src/btc-stage-a.ts') {
    refuse('plan does not register the production Stage A gate');
  }
  if (JSON.stringify(plan.gate.family) !== JSON.stringify(FUNDED_DEVELOPMENT_RULES)) refuse('plan family is not FUNDED_DEVELOPMENT_RULES');
  const sourceLfPins: Record<string, string> = {};
  for (const [file, pin] of Object.entries(plan.sourceLfPins)) {
    const actual = existsSync(resolve(ROOT, file)) ? lfSha256(readFileSync(resolve(ROOT, file))) : 'missing';
    if (actual !== pin) refuse(`source pin mismatch for ${file}`);
    sourceLfPins[file] = actual;
  }
  if (stageAConfidenceBps(plan.gate.family.length, plan.gate.priorSelectableCount) !== plan.gate.expectedConfidenceBps) {
    refuse('Stage A confidence differs from the registered expectedConfidenceBps');
  }
  return { plan, sourceLfPins };
}

const realpath = (path: string) => {
  let probe = path;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  try { return resolve(realpathSync.native(probe), relative(probe, path)); } catch { return path; }
};
const inside = (path: string, folder: string) => {
  const fold = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const [child, parent] = [fold(path), fold(folder)];
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
};
/** Receipts never land in curated evidence directories, through any alias of the path. */
function outputPath(path: string) {
  const out = resolve(path), evidence = resolve(ROOT, 'data', 'verified-evidence');
  if ([out, realpath(out)].some(candidate => [evidence, realpath(evidence)].some(folder => inside(candidate, folder)))) {
    refuse('--out must not be inside data/verified-evidence');
  }
  return out;
}

function parseArgs(args: string[]) {
  const options: Record<string, string[]> = {};
  const allowed: Record<string, string[]> = {
    run: ['--plan', '--seed-set', '--dgp', '--families', '--horizon-days', '--gate', '--shard', '--out'],
    merge: ['--merge', '--plan', '--out'],
  };
  const [command, ...rest] = args;
  if (!command || !Object.hasOwn(allowed, command)) refuse(`unknown command; ${USAGE}`);
  let current: string | null = null, pending = false;
  for (const arg of rest) {
    if (arg.startsWith('--')) {
      if (!allowed[command].includes(arg)) refuse(`unknown argument ${arg}`);
      if (pending) refuse(`missing value for ${current}`);
      if (arg !== '--merge' && arg !== '--dgp' && options[arg]) refuse(`duplicate argument ${arg}`);
      current = arg; pending = true;
      options[arg] ??= [];
    } else if (current && (pending || current === '--merge')) { options[current].push(arg); pending = false; }
    else refuse(`unexpected value ${arg}`);
  }
  if (pending) refuse(`missing value for ${current}`);
  const one = (key: string) => options[key]?.[0];
  return { command, options, one };
}

const integer = (value: string, name: string) => /^(0|[1-9][0-9]{0,8})$/.test(value) ? Number(value) : refuse(`invalid ${name}`);

type Interval = { mean: number; lower: number; upper: number } | null;
export type NullRow = {
  dgp: NullDgp; familyIndex: number; horizonDays: number; survivor: { rule: string; exposureBps: number } | null;
  rules: { rule: string; passed: boolean; cost10Passed: boolean;
    cost5: { failure: string | null; closedCycles: number; excessCashMicros: string | null; excessMatchedMicros: string | null;
      drawdownMicros: string; exposureBps: number; intervals: { meanBlockPeriods: number; periods: number; inputSha256: string;
        flat: Interval; fundedHold: Interval; verdict: string }[] } }[];
};
type WorkerRuntime = { python: string; arch: string; numpy: string } | null;

function measure(plan: NullCalibrationPlan, dgp: NullDgp, seedSet: string, familyIndex: number, horizonDays: number) {
  const tape = nullTape(plan, dgp, seedSet, familyIndex, horizonDays);
  const result = evaluateStageA(tape, plan.gate.family, plan.gate.policy, undefined, plan.gate.priorSelectableCount);
  let runtime: WorkerRuntime = null;
  const row: NullRow = { dgp, familyIndex, horizonDays, survivor: result.survivor, rules: result.trials.map(trial => {
    const cost5 = trial.scenarios.find(s => s.cost === 5)!, cost10 = trial.scenarios.find(s => s.cost === 10)!;
    return { rule: trial.rule, passed: trial.passed, cost10Passed: cost10.passed, cost5: {
      failure: cost5.failure, closedCycles: cost5.closedCycles, excessCashMicros: cost5.excessCashMicros,
      excessMatchedMicros: cost5.excessMatchedMicros, drawdownMicros: cost5.drawdownMicros, exposureBps: cost5.exposureBps,
      intervals: cost5.intervals.map(({ inputSha256, worker, verdict }) => {
        const record = worker as { periods: number; bootstrap: { meanBlockPeriods: number };
          intervals: { flat: Interval; fundedHold: Interval } | null; runtime?: WorkerRuntime };
        runtime ??= record.runtime ?? null;
        return { meanBlockPeriods: record.bootstrap.meanBlockPeriods, periods: record.periods, inputSha256,
          flat: record.intervals?.flat ?? null, fundedHold: record.intervals?.fundedHold ?? null, verdict: verdict.verdict };
      }) } };
  }) };
  return { row, runtime };
}

/** Pre-registered secondary endpoint: both cost-5 interval verdicts pass, ignoring the point, cycle, exposure and drawdown conditions. */
const statisticalPass = (rule: NullRow['rules'][number]) =>
  rule.cost5.intervals.length === 2 && rule.cost5.intervals.every(interval => interval.verdict === 'passed-criteria');

export function completeFamilies(plan: NullCalibrationPlan, rows: NullRow[], seedSet?: string) {
  const count = plan.endpoints.primary.families;
  if (rows.length !== count || new Set(rows.map(row => row.familyIndex)).size !== count) return false;
  return Object.entries(plan.seedSets).some(([name, { familyIndexes: [from, to] }]) =>
    (seedSet === undefined || name === seedSet) && to - from + 1 === count &&
    rows.every(({ familyIndex: i }) => Number.isInteger(i) && i >= from && i <= to));
}

export function summarize(plan: NullCalibrationPlan, rows: NullRow[], horizonDays: number, seedSet?: string) {
  const acceptanceMax = plan.endpoints.primary.acceptanceMaxFalsePasses;
  const summary: Record<string, unknown> = {};
  for (const dgp of NULL_DGPS) {
    const mine = rows.filter(row => row.dgp === dgp);
    if (!mine.length) continue;
    const falsePasses = mine.filter(row => row.survivor !== null).length;
    const complete = completeFamilies(plan, mine, seedSet), overLimit = falsePasses > acceptanceMax;
    const registeredHorizon = horizonDays === plan.gate.horizonDays && mine.every(row => row.horizonDays === horizonDays);
    summary[dgp] = { families: mine.length, falsePasses, rate: falsePasses / mine.length, wilson95: wilson95(falsePasses, mine.length),
      acceptanceMax, complete, overLimit, accepted: complete && registeredHorizon && !overLimit,
      perRulePasses: Object.fromEntries(plan.gate.family.map(rule => [rule, mine.filter(row => row.rules.some(r => r.rule === rule && r.passed)).length])),
      statisticalCriterionPasses: mine.filter(row => row.rules.some(statisticalPass)).length };
  }
  return summary as Record<string, { complete: boolean; overLimit: boolean; accepted: boolean; falsePasses: number }>;
}

// Counts only grow when shards merge, so a shard already over the limit cannot be accepted.
export const shardExitCode = (summary: ReturnType<typeof summarize>) => Object.values(summary).some(item => item.overLimit) ? 1 : 0;
export const receiptExitCode = (summary: ReturnType<typeof summarize>) =>
  Object.keys(summary).length && Object.values(summary).every(item => item.accepted) ? 0 : 1;

function run(one: (key: string) => string | undefined, options: Record<string, string[]>) {
  const planPath = one('--plan') ?? refuse('--plan is required');
  const seedSet = one('--seed-set') ?? refuse('--seed-set is required');
  const out = outputPath(one('--out') ?? refuse('--out is required'));
  const { plan, sourceLfPins } = loadPlan(planPath);
  if (!Object.hasOwn(plan.seedSets, seedSet)) refuse(`unknown seed set ${seedSet}`);
  const gate = one('--gate') ?? 'base';
  if (!(GATES as readonly string[]).includes(gate)) refuse(`unsupported gate ${gate}; only base is available`);
  const requested = options['--dgp'] ?? [...NULL_DGPS];
  for (const dgp of requested) if (!(NULL_DGPS as readonly string[]).includes(dgp)) refuse(`unknown dgp ${dgp}`);
  if (new Set(requested).size !== requested.length) refuse('duplicate --dgp');
  const dgps = NULL_DGPS.filter(dgp => requested.includes(dgp));
  const [lowest, highest] = plan.seedSets[seedSet].familyIndexes;
  const familiesArg = one('--families');
  const match = familiesArg === undefined ? null : /^([0-9]+)-([0-9]+)$/.exec(familiesArg) ?? refuse('invalid --families');
  const [from, to] = match ? [integer(match[1], '--families'), integer(match[2], '--families')] : [lowest, highest];
  if (from > to || from < lowest || to > highest) refuse(`--families must lie within ${lowest}-${highest} for ${seedSet}`);
  const horizonDays = one('--horizon-days') === undefined ? plan.gate.horizonDays : integer(one('--horizon-days')!, '--horizon-days');
  if (horizonDays < 90 || horizonDays > 1827) refuse('--horizon-days must be 90-1827');
  const shardMatch = one('--shard') === undefined ? null : /^([0-9]+)\/([0-9]+)$/.exec(one('--shard')!) ?? refuse('invalid --shard');
  const [index, count] = shardMatch ? [integer(shardMatch[1], '--shard'), integer(shardMatch[2], '--shard')] : [0, 1];
  if (count < 1 || index >= count) refuse('--shard must be i/n with 0 <= i < n');

  const pairs = dgps.flatMap(dgp => Array.from({ length: to - from + 1 }, (_, k) => ({ dgp, familyIndex: from + k })))
    .filter((_, k) => k % count === index);
  const startedAtMs = Date.now(), started = performance.now();
  const rows: NullRow[] = [];
  let worker: WorkerRuntime = null;
  for (const { dgp, familyIndex } of pairs) {
    const measured = measure(plan, dgp, seedSet, familyIndex, horizonDays);
    rows.push(measured.row);
    worker ??= measured.runtime;
    process.stderr.write(`\r${rows.length}/${pairs.length}${rows.length === pairs.length ? '\n' : ''}`);
  }
  const computeMs = Math.round(performance.now() - started);
  const shard = { schema: SHARD_SCHEMA, planLfSha256: PLAN_LF_SHA256, gate, seedSet, horizonDays, dgps, families: { from, to },
    shard: { index, count }, sourceLfPins, runtime: { bun: Bun.version, platform: process.platform, worker },
    startedAtMs, finishedAtMs: Date.now(), computeMs, rows };
  writeFileSync(out, stableJson(shard));
  const summary = summarize(plan, rows, horizonDays, seedSet);
  console.log(`RESULT ${JSON.stringify({ kind: 'shard', out, families: rows.length, computeMs, summary })}`);
  return shardExitCode(summary);
}

type Shard = { schema: string; planLfSha256: string; gate: string; seedSet: string; horizonDays: number; dgps: NullDgp[];
  families: { from: number; to: number }; shard: { index: number; count: number }; sourceLfPins: Record<string, string>;
  runtime: { bun: string; platform: string; worker: WorkerRuntime }; startedAtMs: number; finishedAtMs: number; computeMs: number; rows: NullRow[] };

function merge(one: (key: string) => string | undefined, options: Record<string, string[]>) {
  const files = options['--merge'] ?? refuse('--merge requires shard files');
  const out = outputPath(one('--out') ?? refuse('--out is required'));
  const { plan, sourceLfPins } = loadPlan(one('--plan') ?? refuse('--plan is required'));
  const shards = files.map(file => {
    const shard = JSON.parse(readFileSync(resolve(file), 'utf8')) as Shard;
    if (shard.schema !== SHARD_SCHEMA) refuse(`${file} is not a null-calibration shard`);
    return shard;
  });
  const first = shards[0];
  const same = (pick: (shard: Shard) => unknown, name: string) => {
    if (shards.some(shard => stableJson(pick(shard)) !== stableJson(pick(first)))) refuse(`shards disagree on ${name}`);
  };
  if (first.planLfSha256 !== PLAN_LF_SHA256) refuse('shards were measured under a different plan hash');
  same(s => s.planLfSha256, 'plan hash'); same(s => s.seedSet, 'seed set'); same(s => s.gate, 'gate');
  same(s => s.horizonDays, 'horizon'); same(s => s.dgps, 'dgps'); same(s => s.families, 'families'); same(s => s.shard.count, 'shard count');
  same(s => s.sourceLfPins, 'source pins'); same(s => [s.runtime.bun, s.runtime.platform], 'bun runtime');
  const workers = shards.map(s => s.runtime.worker).filter(Boolean);
  if (workers.some(w => stableJson(w) !== stableJson(workers[0]))) refuse('shards disagree on worker runtime');
  if (stableJson(first.sourceLfPins) !== stableJson(sourceLfPins)) refuse('shard source pins differ from the files now');

  if (first.gate !== 'base' || !Object.hasOwn(plan.seedSets, first.seedSet)) refuse('unregistered gate or seed set');
  if (first.dgps.some(dgp => !NULL_DGPS.includes(dgp))) refuse('unregistered dgp');
  const expected = first.dgps.flatMap(dgp => Array.from({ length: first.families.to - first.families.from + 1 },
    (_, k) => `${dgp}|${first.families.from + k}`));
  const seen = new Set<string>();
  for (const row of shards.flatMap(s => s.rows)) {
    const key = `${row.dgp}|${row.familyIndex}`;
    if (seen.has(key)) refuse(`shards overlap at ${key}`);
    if (row.horizonDays !== first.horizonDays) refuse(`row ${key} has a different horizon`);
    seen.add(key);
  }
  const missing = expected.filter(key => !seen.has(key));
  if (missing.length || seen.size !== expected.length) refuse(`shards miss ${missing.length ? missing[0] : 'families'} or add unexpected rows`);

  const order = (dgp: string) => (NULL_DGPS as readonly string[]).indexOf(dgp);
  const rows = shards.flatMap(s => s.rows).sort((a, b) => order(a.dgp) - order(b.dgp) || a.familyIndex - b.familyIndex);
  const summary = summarize(plan, rows, first.horizonDays, first.seedSet);
  const receipt = { schema: RECEIPT_SCHEMA, planLfSha256: PLAN_LF_SHA256, gate: first.gate, seedSet: first.seedSet,
    horizonDays: first.horizonDays, sourceLfPins, runtime: { bun: first.runtime.bun, platform: first.runtime.platform, worker: workers[0] ?? null },
    wallMs: Math.max(...shards.map(s => s.finishedAtMs)) - Math.min(...shards.map(s => s.startedAtMs)),
    computeMs: shards.reduce((sum, s) => sum + s.computeMs, 0), rows, summary };
  writeFileSync(out, stableJson(receipt));
  console.log(`RESULT ${JSON.stringify({ kind: 'receipt', out, seedSet: first.seedSet, gate: first.gate, horizonDays: first.horizonDays, summary })}`);
  return receiptExitCode(summary);
}

if (import.meta.main) {
  try {
    const { command, options, one } = parseArgs(Bun.argv.slice(2));
    process.exitCode = command === 'run' ? run(one, options) : merge(one, options);
  } catch (error) {
    console.log(`REFUSED ${(error as Error).message.replaceAll('\n', ' ')}`);
    process.exitCode = 2;
  }
}
