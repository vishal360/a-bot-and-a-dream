// Isolation: synthetic tapes only; no venue, network or live data.
import { createHash } from 'node:crypto';
import type { StageAPolicy, StageARule, StageATape } from '../src/btc-stage-a';

/** Generation uses only float64 multiply/add/compare and integer arithmetic, so tapes are byte-identical on every OS. */
export const NULL_DGPS = ['iid', 'dependent-residual', 'volatility-regimes'] as const;
export type NullDgp = typeof NULL_DGPS[number];
type Purpose = 'price' | 'regime' | 'funding';

/** The fields of research/stage_a_null_calibration_plan.json that the harness reads. */
export type NullCalibrationPlan = {
  schema: 'algory-stage-a-null-calibration-plan-v1';
  gate: { entry: 'evaluateStageA'; module: string; market: 'lighter-btc-1'; family: StageARule[]; priorSelectableCount: number;
    expectedConfidenceBps: number; policy: StageAPolicy; horizonDays: number; windowFromMs: number };
  sourceLfPins: Record<string, string>;
  prng: { streamKey: string; purposes: Purpose[] };
  pricePath: { substepsPerHour: number; initialPrice: number };
  dgps: {
    iid: { substepReturn: number };
    'dependent-residual': { substepReturn: number; burnInDays: number; residualTaps: number; fundingMicrosPerBtcPerUnit: number };
    'volatility-regimes': { substepReturnLow: number; substepReturnHigh: number; switchThresholdUint32: number };
  };
  seedSets: Record<string, { familyIndexes: [number, number] }>;
  endpoints: { primary: { families: number; acceptanceMaxFalsePasses: number } };
};

const HOUR = 3_600_000, DAY = 24 * HOUR;

/** Keyed SHA-256 counter stream: block i is sha256(key + '|' + i), read most-significant bit first. */
export function signStream(key: string) {
  let block = 0, buffer = Buffer.alloc(32), offset = 256;
  const bit = () => {
    if (offset === 256) { buffer = createHash('sha256').update(`${key}|${block++}`, 'utf8').digest(); offset = 0; }
    const value = (buffer[offset >> 3] >> (7 - (offset & 7))) & 1;
    offset++;
    return value;
  };
  const uint32 = () => {
    let value = 0;
    for (let k = 0; k < 32; k++) value = value * 2 + bit();
    return value;
  };
  return { bit, uint32 };
}

const price = (value: number) => {
  if (!(value >= 1 && value < 10_000_000)) throw new Error('Synthetic null price left the Stage A quote range');
  return value.toFixed(2);
};

/** Build one edge-free null tape exactly as the pinned plan's prng, pricePath and dgps sections specify. */
export function nullTape(plan: NullCalibrationPlan, dgp: NullDgp, seedSet: string, familyIndex: number,
  horizonDays = plan.gate.horizonDays): StageATape {
  if (!NULL_DGPS.includes(dgp)) throw new Error(`Unknown null process ${String(dgp)}`);
  const range = Object.hasOwn(plan.seedSets, seedSet) ? plan.seedSets[seedSet].familyIndexes : undefined;
  if (!range) throw new Error(`Unknown seed set ${seedSet}`);
  if (!Number.isSafeInteger(familyIndex) || familyIndex < range[0] || familyIndex > range[1]) throw new Error(`Family ${familyIndex} is outside seed set ${seedSet}`);
  if (!Number.isSafeInteger(horizonDays) || horizonDays < 90 || horizonDays > 1827) throw new Error('Invalid null horizon');
  const stream = (purpose: Purpose) => {
    if (!plan.prng.purposes.includes(purpose)) throw new Error(`Purpose ${purpose} is not registered`);
    return signStream(plan.prng.streamKey.replace('<seedSet>', seedSet).replace('<dgp>', dgp)
      .replace('<familyIndex>', String(familyIndex)).replace('<purpose>', purpose));
  };
  const hours = horizonDays * 24, substeps = plan.pricePath.substepsPerHour;
  const prices = stream('price');

  let step: (hour: number) => number;
  if (dgp === 'volatility-regimes') {
    const { substepReturnLow, substepReturnHigh, switchThresholdUint32 } = plan.dgps[dgp];
    const regime = stream('regime');
    let high = regime.bit() === 1, current = -1;
    step = hour => {
      for (; current < hour; current++) if (current >= 0 && regime.uint32() < switchThresholdUint32) high = !high;
      return high ? substepReturnHigh : substepReturnLow;
    };
  } else {
    const substep = plan.dgps[dgp].substepReturn;
    step = () => substep;
  }

  let funding = (_day: number) => '0';
  if (dgp === 'dependent-residual') {
    const { burnInDays, residualTaps, fundingMicrosPerBtcPerUnit } = plan.dgps[dgp];
    if (burnInDays !== residualTaps - 1) throw new Error('The residual burn-in must cover the moving sum');
    const signs = stream('funding');
    const daily = Array.from({ length: burnInDays + horizonDays }, () => signs.bit() === 1 ? 1 : -1);
    const values = Array.from({ length: horizonDays }, (_, day) => {
      let sum = 0;
      for (let k = day; k < day + residualTaps; k++) sum += daily[k];
      return String(fundingMicrosPerBtcPerUnit * sum);
    });
    funding = day => values[day];
  }

  let level = plan.pricePath.initialPrice;
  const from = plan.gate.windowFromMs;
  const bars = Array.from({ length: hours }, (_, hour) => {
    const s = step(hour), open = level;
    let high = open, low = open;
    for (let k = 0; k < substeps; k++) {
      level = prices.bit() === 1 ? level * (1 + s) : level * (1 - s);
      if (level > high) high = level;
      if (level < low) low = level;
    }
    const value = funding(Math.floor(hour / 24));
    return { time: from + hour * HOUR, open: price(open), high: price(high), low: price(low), close: price(level),
      funding: { lowMicrosPerBtc: value, highMicrosPerBtc: value } };
  });
  return { schema: 'algory-btc-stage-a-tape-v1', market: plan.gate.market, window: { fromMs: from, toMs: from + horizonDays * DAY }, bars };
}

/** Wilson score 95% interval for successes out of n (z = 1.959964), clipped to [0, 1]. */
export function wilson95(successes: number, n: number): [number, number] {
  if (!Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(successes) || successes < 0 || successes > n) throw new Error('Invalid Wilson count');
  const z = 1.959964, p = successes / n, den = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / den;
  const radius = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
  return [successes === 0 ? 0 : Math.max(0, center - radius), successes === n ? 1 : Math.min(1, center + radius)];
}
