/** Offline terminal-matcher replay of the three retained BTC cutoff quote projections. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { matchIOC, units } from '../src/paper-math';
import { readPinnedIocArtifact } from './lighter-ioc-audit-math';

const directory = 'data/lighter-free-depth-20261206-20261208/cutoff-ioc-700ms';
const pins = {
  plan: 'f4def314e76607eb8aad0b44fcc8fd92d4ba7e1f5916900dd519e86f32940604',
  quotes: '4ccb642a6ac1373799bdecdf534ac88a75ed73c64985ae09b4f54ed899af5a34',
  report: 'fe0928aa3f88957196683238747231b211d6a1547d547e2ee9f88c15582e58d6',
};
function read<T>(name: keyof typeof pins): T {
  return JSON.parse(readPinnedIocArtifact(join(directory, name + '.json'), pins[name], 2 << 20).toString());
}

type Side = 'buy' | 'sell';
type Point = { hourStartMs: number; root: number; nativeNonce: number; publicationMs: number;
  receiptNs: string; fullBookSha256?: string; bids: [string, string][]; asks: [string, string][] };
type Hour = { hourStartMs: number; references: Record<string, Point | null>; executions: Record<string, Point | null>;
  tail: Point | null; openingCheckpoint: Point | null };
type Fill = { side: Side; requested: string; status: string; filledAtoms: string; quoteMicros: string; feeMicros: string;
  costVsMidMilliBps: number; costVsCandleMilliBps: null };
type Outcome = { status: string; reason: string | null; within5Bps: boolean | null; fill: Fill | null };
type Observation = { timeMs: number; depthReasons: string[]; sides: Record<Side, Outcome> };

const plan = read<{ fromMs: number; toMs: number; probeTimesMs: number[]; requestBtc: string; levels: number;
  feeBps: number; maxAgeMs: number; deadlineMs: number; adverseMidLimitBps: number; guardBps: number }>('plan');
const quotes = read<{ planSha256: string; hours: Hour[] }>('quotes');
const report = read<{ planSha256: string; quotesSha256: string; observations: Observation[] }>('report');
assert.equal(quotes.planSha256, pins.plan);
assert.equal(report.planSha256, pins.plan);
assert.equal(report.quotesSha256, pins.quotes);
assert.equal(plan.guardBps, 50); // Built into matchIOC.
assert.equal(plan.requestBtc, '0.015');
assert.equal(plan.feeBps, 0);
const calendar = Array.from({ length: 864 }, (_, i) => plan.fromMs + (i + 1) * 300_000);
assert.equal(calendar[863], plan.toMs);
assert.deepEqual(plan.probeTimesMs, calendar);
assert.deepEqual(report.observations.map(r => r.timeMs), calendar);

const HOUR = 3_600_000, NS = 1_000_000n, age = BigInt(plan.maxAgeMs) * NS;
const hours = new Map(quotes.hours.map(h => [h.hourStartMs, h]));
assert.deepEqual(quotes.hours.map(h => h.hourStartMs), Array.from({ length: 72 }, (_, i) => plan.fromMs + i * HOUR));
function connected(ref: Point, exe: Point) {
  if (ref.hourStartMs === exe.hourStartMs) return ref.root === exe.root;
  const tail = hours.get(ref.hourStartMs)?.tail, head = hours.get(exe.hourStartMs)?.openingCheckpoint;
  if (!tail || !head || exe.hourStartMs !== ref.hourStartMs + HOUR) return false;
  const start = BigInt(exe.hourStartMs) * NS, gap = start - BigInt(tail.receiptNs);
  return tail.hourStartMs === ref.hourStartMs && head.hourStartMs === exe.hourStartMs &&
    tail.root === ref.root && head.root === exe.root && BigInt(head.receiptNs) === start && gap > 0n && gap <= age &&
    tail.nativeNonce === head.nativeNonce && tail.publicationMs === head.publicationMs &&
    !!tail.fullBookSha256 && tail.fullBookSha256 === head.fullBookSha256;
}

function refused(reason: string): Outcome {
  return { status: 'unavailable', reason, fill: null, within5Bps: null };
}

function replay(row: Observation, delay: number, side: Side): Outcome {
  if (row.depthReasons.length) return refused('depth-refused');
  const t = row.timeMs;
  if (t < plan.fromMs || t >= plan.toMs) return refused('decision-outside-archive');
  const prior = Math.floor((t - 1) / HOUR) * HOUR, current = Math.floor(t / HOUR) * HOUR;
  const ref = hours.get(prior)?.references[t], exe = hours.get(current)?.executions[`${t}/${delay}`];
  if (!ref) return refused('missing-reference');
  if (!exe) return refused('missing-execution');
  assert.equal(ref.hourStartMs, prior);
  assert.equal(exe.hourStartMs, current);
  const anchor = BigInt(t) * NS, recv = BigInt(ref.receiptNs), event = BigInt(exe.receiptNs);
  const refPub = BigInt(ref.publicationMs) * NS, exePub = BigInt(exe.publicationMs) * NS;
  assert(refPub <= recv && recv < anchor && anchor - refPub <= age);
  assert(anchor < exePub && exePub <= event && event - exePub <= age);
  assert(event - anchor >= BigInt(delay) * NS && event - anchor < BigInt(plan.deadlineMs) * NS);
  if (!connected(ref, exe)) return refused('unproven-execution-path');

  const levels = side === 'buy' ? exe.asks : exe.bids;
  assert.equal(levels.length, plan.levels);
  const result = matchIOC(side, Number(plan.requestBtc),
    levels.map(([p, q]) => ({ price: Number(p), quantity: Number(q) })), 5, 1, plan.feeBps);
  const atoms = units(result.filled, 5), canceled = units(result.canceled, 5);
  assert(atoms > 0n && atoms + canceled === units(plan.requestBtc, 5));
  const status = canceled === 0n ? 'filled' : 'partial';

  // A price tick times a base atom is one quote micro. Double both amounts for half-tick midpoints.
  const benchmark = atoms * (units(ref.bids[0][0], 1) + units(ref.asks[0][0], 1));
  const delta = (2n * BigInt(result.quoteMicros) - benchmark) * (side === 'buy' ? 1n : -1n);
  const within5Bps = delta * 10000n <= benchmark * BigInt(plan.adverseMidLimitBps);
  // Rounded display cost is checked against the baseline but never used for the band test.
  const magnitude = delta < 0n ? -delta : delta;
  const milliBps = Number((2n * magnitude * 10000000n + benchmark) / (2n * benchmark)) * (delta < 0n ? -1 : 1);
  return { status, reason: null, within5Bps, fill: { side, requested: '3/200', status, filledAtoms: String(atoms),
    quoteMicros: result.quoteMicros, feeMicros: result.feeMicros, costVsMidMilliBps: milliBps || 0, costVsCandleMilliBps: null } };
}

for (const delayMs of [300, 700, 1500]) {
  for (const side of ['buy', 'sell'] as const) {
    const counts = { fullWithin5: 0, fullOver5: 0, partial: 0, unavailable: 0 };
    const reasons: Record<string, number> = {};
    let gainedVs700 = 0, lostVs700 = 0;
    for (const row of report.observations) {
      const outcome = replay(row, delayMs, side), prior = row.sides[side];
      if (delayMs === 700) assert.deepEqual(outcome, prior, `Baseline mismatch: ${row.timeMs} ${side}`);
      const pass = outcome.status === 'filled' && outcome.within5Bps === true;
      const oldPass = prior.status === 'filled' && prior.within5Bps === true;
      if (pass && !oldPass) gainedVs700++;
      if (!pass && oldPass) lostVs700++;
      if (outcome.reason) {
        counts.unavailable++;
        reasons[outcome.reason] = (reasons[outcome.reason] ?? 0) + 1;
      } else if (outcome.status === 'partial') counts.partial++;
      else if (pass) counts.fullWithin5++;
      else counts.fullOver5++;
    }
    assert.equal(Object.values(counts).reduce((a, b) => a + b), calendar.length);
    console.log(JSON.stringify({ delayMs, side, ...counts, reasons, gainedVs700, lostVs700 }));
  }
}
