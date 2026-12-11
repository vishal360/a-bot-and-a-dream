import { BTC_HOURLY_BREAKOUT, evaluateHourlyBreakout } from './btc-hourly-breakout';
import { reproduceBtcHistorySchedule } from './btc-history-schedule';
import { btcStatisticsRequestSha256, runBtcStatisticsWorker } from './btc-statistics-worker';
import type { BtcStatisticsPayload } from './btc-statistics-input';
import { decideBtcWorkerResult } from './btc-trial-decision';
import { units } from './paper-math';
import { fundedDevelopmentSchedule, FUNDED_DEVELOPMENT_RULES } from './btc-stage-a-candidates';
import { BREAKOUT3_RULES, breakout3Schedule, BREAKOUT6_RULES, breakout6Schedule, DIP_RULES, dipSchedule, RELIEF_RULES, reliefSchedule, SQUEEZE_RULES, squeezeSchedule, STRONG_CLOSE_RULES, strongCloseSchedule } from './btc-stage-a-hypotheses';

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const STAGE_A_RULES = [BTC_HOURLY_BREAKOUT.id, 'daily-sma', 'pullback', ...FUNDED_DEVELOPMENT_RULES, ...DIP_RULES, ...RELIEF_RULES, ...BREAKOUT6_RULES, ...BREAKOUT3_RULES, ...SQUEEZE_RULES, ...STRONG_CLOSE_RULES] as const;
export type StageARule = typeof STAGE_A_RULES[number];
export const STAGE_A_MARKETS = { 'binance-btcusdt': 8, 'lighter-btc-1': 1 } as const;
type Market = keyof typeof STAGE_A_MARKETS;
type Window = { fromMs: number; toMs: number };
type Row = { time: number; open: string; high: string; low: string; close: string;
  funding: { lowMicrosPerBtc: string; highMicrosPerBtc: string } | null };
export type StageATape = { schema: 'algory-btc-stage-a-tape-v1'; market: Market; window: Window; bars: Row[] };
export type StageAPolicy = { capitalMicros: number; minimumExcessBps: number; maximumDrawdownBps: number; seed: number;
  /** Optional frozen limit on |candidate - benchmark| mean open exposure in any 30-day-or-longer block. */
  maximumBlockExposureDriftBps?: number };
const ATOMS = 100_000_000n, BPS = 10_000n;
const PAIRED_BLOCKS = [7, 14] as const;
const MINIMUM_DAYS = 90, MINIMUM_CYCLES = 25;
const keys = (value: unknown, expected: string[]) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
const safeInt = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;
const ceil = (value: bigint, scale: bigint) => (value + scale - 1n) / scale;
const floor = (value: bigint, scale: bigint) => value < 0n ? -ceil(-value, scale) : value / scale;

export function validateStageAWindow(window: Window) {
  if (!keys(window, ['fromMs', 'toMs']) || !safeInt(window.fromMs, 0, 8.64e15) || !safeInt(window.toMs, 0, 8.64e15) ||
      window.fromMs % DAY || window.toMs % DAY || !safeInt((window.toMs - window.fromMs) / DAY, MINIMUM_DAYS, 1827)) {
    throw new Error('Stage A requires a UTC-day-aligned window of 90–1827 complete days');
  }
}

export function validateStageAPolicy(policy: StageAPolicy) {
  const fields = ['capitalMicros', 'minimumExcessBps', 'maximumDrawdownBps', 'seed'];
  const drift = policy !== null && typeof policy === 'object' && Object.hasOwn(policy, 'maximumBlockExposureDriftBps');
  if (!keys(policy, drift ? [...fields, 'maximumBlockExposureDriftBps'] : fields) ||
      (drift && !safeInt(policy.maximumBlockExposureDriftBps!, 1, 9500)) ||
      !safeInt(policy.capitalMicros, 1_000_000, 100_000_000_000) || !safeInt(policy.minimumExcessBps, 1, 5000) ||
      !safeInt(policy.maximumDrawdownBps, 1, 9500) || !safeInt(policy.seed, 0, 2 ** 32 - 1)) throw new Error('Invalid Stage A policy');
}

export function validateStageAFamily(family: readonly StageARule[]) {
  if (!Array.isArray(family) || !safeInt(family.length, 1, 3) || new Set(family).size !== family.length ||
      family.some(rule => !STAGE_A_RULES.includes(rule))) throw new Error('Declare a unique, supported Stage A attempt family');
}

function fundingValue(value: string) {
  if (typeof value !== 'string' || !/^(0|-?[1-9][0-9]{0,13})$/.test(value)) throw new Error('Invalid signed funding bound');
  return BigInt(value);
}

/** Converts normalized, pinned bytes. Quotes are fixed-point; funding bounds are cash flow to a long per BTC. */
function normalizeTape(tape: StageATape) {
  if (!keys(tape, ['schema', 'market', 'window', 'bars']) || tape.schema !== 'algory-btc-stage-a-tape-v1' ||
      !Object.hasOwn(STAGE_A_MARKETS, tape.market) || !Array.isArray(tape.bars)) throw new Error('Invalid Stage A tape');
  validateStageAWindow(tape.window);
  if (tape.bars.length !== (tape.window.toMs - tape.window.fromMs) / HOUR) throw new Error('Incomplete Stage A tape');
  return tape.bars.map((row, i) => {
    const time = tape.window.fromMs + i * HOUR;
    if (!keys(row, ['time', 'open', 'high', 'low', 'close', 'funding']) || row.time !== time) throw new Error(`Stage A bar discontinuity at ${time}`);
    const [open, high, low, close] = [row.open, row.high, row.low, row.close].map(price => {
      if (typeof price !== 'string' || !/^[1-9]\d{0,6}(\.\d{1,6})?$/.test(price)) throw new Error(`Invalid Stage A BTC price at ${time}`);
      return units(price, 6);
    });
    if (open < low || open > high || close < low || close > high) throw new Error(`Invalid Stage A OHLC at ${time}`);
    const boundary = time % (STAGE_A_MARKETS[tape.market] * HOUR) === 0;
    if (boundary !== (row.funding !== null) || (boundary && !keys(row.funding, ['lowMicrosPerBtc', 'highMicrosPerBtc']))) {
      throw new Error(`Missing or unexpected Stage A funding bounds at ${time}`);
    }
    const lowFunding = row.funding ? fundingValue(row.funding.lowMicrosPerBtc) : 0n;
    const highFunding = row.funding ? fundingValue(row.funding.highMicrosPerBtc) : 0n;
    if (highFunding < lowFunding) throw new Error(`Inverted Stage A funding bounds at ${time}`);
    return { time, open, high, low, close, lowFunding, highFunding };
  });
}
type Bar = ReturnType<typeof normalizeTape>[number];

/** Check the complete clock and funding fields without loading signals or running the worker. */
export function validateStageATape(tape: StageATape) {
  const hours = normalizeTape(tape).length;
  return { market: tape.market, window: tape.window, hours };
}

function targets(tape: StageATape, bars: Bar[], rule: StageARule) {
  if (rule === BTC_HOURLY_BREAKOUT.id) {
    const decisions = evaluateHourlyBreakout(bars.map(row => ({ openTime: row.time, closeTime: row.time + HOUR - 1,
      open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close), volume: 0 })));
    return { positions: bars.map((_, i) => decisions[i - 1]?.target === 'long'), first: BTC_HOURLY_BREAKOUT.entryLookback + 1 };
  }
  if (rule === 'btc-hourly-trend-breadth-v1' || rule === 'btc-hourly-failed-auction-v1') return fundedDevelopmentSchedule(bars, rule);
  if ((BREAKOUT6_RULES as readonly string[]).includes(rule)) {
    if (tape.market !== 'lighter-btc-1') throw new Error('The hourly breakout6 rules require Lighter hourly funding');
    return breakout6Schedule(bars, rule as typeof BREAKOUT6_RULES[number]);
  }
  if ((STRONG_CLOSE_RULES as readonly string[]).includes(rule)) {
    if (tape.market !== 'lighter-btc-1') throw new Error('The hourly strong-close rules require Lighter hourly funding');
    return strongCloseSchedule(bars, rule as typeof STRONG_CLOSE_RULES[number]);
  }
  if ((SQUEEZE_RULES as readonly string[]).includes(rule)) {
    if (tape.market !== 'lighter-btc-1') throw new Error('The hourly squeeze rules require Lighter hourly funding');
    return squeezeSchedule(bars, rule as typeof SQUEEZE_RULES[number]);
  }
  if ((BREAKOUT3_RULES as readonly string[]).includes(rule)) {
    if (tape.market !== 'lighter-btc-1') throw new Error('The hourly breakout3 rules require Lighter hourly funding');
    return breakout3Schedule(bars, rule as typeof BREAKOUT3_RULES[number]);
  }
  if ((DIP_RULES as readonly string[]).includes(rule) || (RELIEF_RULES as readonly string[]).includes(rule)) {
    // Hourly funding boundaries exist only on the Lighter tape.
    if (tape.market !== 'lighter-btc-1') throw new Error('The hourly dip rules require Lighter hourly funding');
    return (DIP_RULES as readonly string[]).includes(rule)
      ? dipSchedule(bars, rule as typeof DIP_RULES[number]) : reliefSchedule(bars, rule as typeof RELIEF_RULES[number]);
  }
  const column = rule === 'daily-sma' ? 8 : 12;
  const positions = reproduceBtcHistorySchedule(tape.bars).slice(1).map(line => line.split(',')[column] === '1');
  return { positions, first: 100 * 24 };
}

/** Within each block, begin flat and count only completed next-open cycles. */
export function stageAOpportunityScreen(tape: StageATape, family: readonly StageARule[]) {
  validateStageAFamily(family);
  const bars = normalizeTape(tape), blockHours = 30 * 24;
  const blocks = [];
  for (let offset = 0; offset + blockHours <= bars.length; offset += blockHours) {
    const slice = bars.slice(offset, offset + blockHours);
    const blockTape = { ...tape, bars: tape.bars.slice(offset, offset + blockHours) };
    const candidates = family.map(rule => {
      const { positions } = targets(blockTape, slice, rule);
      const cycles = positions.filter((long, i) => i > 0 && !long && positions[i - 1]).length;
      return { rule, closedCycles: cycles, at75Percent: Math.floor(cycles * 3 / 4) };
    });
    blocks.push({ fromMs: slice[0].time, toMs: slice.at(-1)!.time + HOUR, candidates });
  }
  return blocks;
}

function simulate(bars: Bar[], enter: (i: number) => number, policy: StageAPolicy, costBps: number, favorableFunding: boolean,
  hourlyExposure?: bigint[]) {
  const initial = BigInt(policy.capitalMicros), cost = BigInt(costBps);
  let cash = initial, size = 0n, peak = initial, drawdown = 0n, exposure = 0n, cycles = 0, failure: string | null = null;
  const marks = [policy.capitalMicros];
  const mark = (price: bigint, terminal = false) => {
    const equity = cash + (terminal ? size * price * (BPS - cost) / (ATOMS * BPS) : size * price / ATOMS);
    if (equity > peak) peak = equity;
    if (peak - equity > drawdown) drawdown = peak - equity;
    if (cash < 0n || equity <= 0n || equity > BigInt(Number.MAX_SAFE_INTEGER)) failure = 'funding-reserve-or-equity-limit';
    return equity;
  };
  for (let i = 0; i < bars.length && !failure; i++) {
    const { open, close, lowFunding, highFunding } = bars[i];
    cash += floor(size * (favorableFunding ? highFunding : lowFunding), ATOMS);
    mark(open);
    if (failure) break;
    if (size !== 0n && !enter(i)) {
      cash += size * open * (BPS - cost) / (ATOMS * BPS);
      size = 0n;
      cycles++;
    } else if (size === 0n && enter(i)) {
      const budget = cash * BigInt(enter(i)) / BPS;
      size = budget * ATOMS * BPS / (open * (BPS + cost));
      if (size === 0n) { failure = 'size-rounded-to-zero'; break; }
      cash -= ceil(size * open * (BPS + cost), ATOMS * BPS);
    }
    const opening = mark(open);
    if (failure) break;
    const openExposure = size * open * BPS / (ATOMS * opening);
    exposure += openExposure;
    hourlyExposure?.push(openExposure);
    const closing = mark(close, i === bars.length - 1);
    if ((i + 1) % 24 === 0 && !failure) marks.push(Number(closing));
  }
  const exposureBps = Number(exposure / BigInt(bars.length));
  return { marks, drawdown: drawdown.toString(), cycles, exposureBps,
    openAtEnd: size !== 0n, failure };
}

export function stageAConfidenceBps(familySize: number, priorSelectableCount: number) {
  if (!Number.isSafeInteger(familySize) || familySize < 1) throw new Error('Invalid Stage A family size');
  if (!Number.isSafeInteger(priorSelectableCount) || priorSelectableCount < 0) throw new Error('Invalid Stage A prior selectable count');
  const confidenceBps = 10_000 - Math.floor(500 / (familySize + priorSelectableCount));
  if (confidenceBps > 9990) throw new Error('Stage A bootstrap confidence exceeds the worker limit of 9990 bps');
  return confidenceBps;
}

/** Whole UTC days split as evenly as possible into floor(days / 30) blocks. */
function exposureBlocks(tape: StageATape, candidate: bigint[], benchmark: bigint[], limit: number) {
  const days = candidate.length / 24, count = Math.floor(days / 30);
  if (!Number.isSafeInteger(days) || count < 1 || benchmark.length !== candidate.length) throw new Error('Incomplete Stage A exposure trace');
  const blocks = Array.from({ length: count }, (_, k) => {
    const from = Math.floor(k * days / count) * 24, to = Math.floor((k + 1) * days / count) * 24;
    const mean = (hours: bigint[]) => Number(hours.slice(from, to).reduce((sum, value) => sum + value, 0n) / BigInt(to - from));
    const candidateBps = mean(candidate), benchmarkBps = mean(benchmark);
    return { fromMs: tape.window.fromMs + from * HOUR, toMs: tape.window.fromMs + to * HOUR, candidateBps, benchmarkBps,
      differenceBps: candidateBps - benchmarkBps };
  });
  return { maximumBps: limit, blocks, withinLimit: blocks.every(block => Math.abs(block.differenceBps) <= limit) };
}

/** Exactly the listed rules are scored in development. A confirmation receives the one frozen rule and its development exposure. */
export function evaluateStageA(tape: StageATape, family: readonly StageARule[], policy: StageAPolicy,
  selection?: { rule: StageARule; exposureBps: number }, priorSelectableCount = 0) {
  validateStageAFamily(family);
  validateStageAPolicy(policy);
  const confidenceBps = stageAConfidenceBps(family.length, priorSelectableCount);
  if (selection && (!family.includes(selection.rule) || !safeInt(selection.exposureBps, 1, 9500))) throw new Error('Invalid locked Stage A selection');
  const bars = normalizeTape(tape);
  const trials = (selection ? [selection.rule] : family).map(rule => {
    const schedule = targets(tape, bars, rule);
    const driftLimit = policy.maximumBlockExposureDriftBps;
    const baselineHours: bigint[] | undefined = driftLimit === undefined ? undefined : [];
    const baseline = simulate(bars, i => schedule.positions[i] ? 9000 : 0, policy, 5, false, baselineHours);
    const exposureBps = selection?.exposureBps ?? baseline.exposureBps;
    const scenarios = [2, 5, 10].map(cost => {
      const candidateHours = cost === 5 ? baselineHours : driftLimit === undefined ? undefined : [];
      const candidate = cost === 5 ? baseline : simulate(bars, i => schedule.positions[i] ? 9000 : 0, policy, cost, false, candidateHours);
      const matchHours: bigint[] | undefined = driftLimit === undefined ? undefined : [];
      const match = simulate(bars, i => i >= schedule.first ? exposureBps : 0, policy, cost, true, matchHours);
      const failure = candidate.failure ?? match.failure;
      if (failure) return { cost, failure, intervals: [], closedCycles: candidate.cycles, exposureBps,
        excessCashMicros: null, excessMatchedMicros: null, openAtEnd: candidate.openAtEnd, drawdownMicros: candidate.drawdown, passed: false };
      const points = candidate.marks.map((candidateMicros, i) => ({ timeMs: tape.window.fromMs + i * DAY, candidateMicros,
        flatMicros: policy.capitalMicros, fundedHoldMicros: match.marks[i] }));
      // The worker's fundedHold column carries the development-calibrated funded mix here.
      const excessCashMicros = points.at(-1)!.candidateMicros - policy.capitalMicros;
      const excessMatchedMicros = points.at(-1)!.candidateMicros - points.at(-1)!.fundedHoldMicros;
      const minimum = Number(ceil(BigInt(policy.minimumExcessBps) * BigInt(policy.capitalMicros), BPS));
      const maximumDrawdownMicros = Number(BigInt(policy.maximumDrawdownBps) * BigInt(policy.capitalMicros) / BPS);
      const intervals = cost !== 5 ? [] : PAIRED_BLOCKS.map(meanBlockPeriods => {
        const payload: BtcStatisticsPayload = { schema: 'algory-btc-trial-statistics-v1', capitalMicros: policy.capitalMicros,
          periodMs: DAY, closedRoundTrips: candidate.cycles, points,
          bootstrap: { confidenceBps, meanBlockPeriods, replications: 5000,
            seed: policy.seed, minimumPeriods: MINIMUM_DAYS, minimumTrades: MINIMUM_CYCLES } };
        const worker = runBtcStatisticsWorker(payload);
        const verdict = decideBtcWorkerResult({ minimumExcessMicros: { flat: minimum, fundedHold: minimum }, maximumDrawdownMicros,
          minimumPeriods: MINIMUM_DAYS, minimumTrades: MINIMUM_CYCLES }, payload, worker);
        if (verdict.verdict === 'void') throw new Error('Stage A statistics do not reconcile with the sealed equity series');
        return { inputSha256: btcStatisticsRequestSha256(payload), worker, verdict };
      });
      // A frozen drift limit makes a mismatched benchmark inconclusive; the other evidence is still retained.
      const exposureDrift = driftLimit === undefined ? undefined : exposureBlocks(tape, candidateHours!, matchHours!, driftLimit);
      const passed = safeInt(exposureBps, 1, 9500) && candidate.cycles >= MINIMUM_CYCLES && excessCashMicros > minimum && excessMatchedMicros > minimum &&
        BigInt(candidate.drawdown) <= BigInt(maximumDrawdownMicros) && intervals.every(x => x.verdict.verdict === 'passed-criteria') &&
        exposureDrift?.withinLimit !== false;
      return { cost, failure, intervals, closedCycles: candidate.cycles, exposureBps, excessCashMicros: String(excessCashMicros),
        excessMatchedMicros: String(excessMatchedMicros), openAtEnd: candidate.openAtEnd, drawdownMicros: candidate.drawdown,
        ...(exposureDrift && { exposureDrift }), passed };
    });
    return { rule, exposureBps, scenarios, passed: scenarios.every(s => s.cost === 2 || s.passed) };
  });
  const best = trials.filter(row => row.passed).sort((a, b) => Number(BigInt(b.scenarios[1].excessMatchedMicros!) - BigInt(a.scenarios[1].excessMatchedMicros!)))[0];
  return { trials, survivor: best ? { rule: best.rule, exposureBps: best.exposureBps } : null };
}
