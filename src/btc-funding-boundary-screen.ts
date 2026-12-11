/** Research-only test of a public-candle hypothesis about the hour boundary. */
import { units } from './paper-math';
import type { Kline } from './backtest-klines';

export const BAR_MS = 300_000;
export const HOUR_MS = 12 * BAR_MS;
export const BOUNDARY_POLICY = {
  id: 'btc-post-boundary-reclaim-v1', controlId: 'btc-half-hour-reclaim-control-v1',
  anchorMinutes: [0, 30], lookbackBars: 2, minimumDropBps: 10, minimumReclaimNumerator: 1,
  minimumReclaimDenominator: 3, holdBars: 3, costBpsOneWay: [2, 5, 10],
  daysPerBlock: 30, blocks: 3, cycleCompletionPct: 75, minimumCyclesPerBlock: 25,
  baselineBps: 2, stressBps: 5, score: 'descriptive-next-open-price-only',
} as const;

export function validateBoundaryCandles(bars: readonly Kline[], start: number) {
  if (!Array.isArray(bars) || !bars.length || !Number.isSafeInteger(start) || start < 0 || start % HOUR_MS !== 0) {
    throw new Error('Expected a candle series beginning on the UTC hour');
  }
  return Array.from(bars, (bar, index) => {
    const time = start + index * BAR_MS;
    if (!bar || bar.openTime !== time || bar.closeTime !== time + BAR_MS - 1 ||
        ![bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite) ||
        bar.low <= 0 || bar.volume < 0 || bar.open < bar.low || bar.open > bar.high ||
        bar.close < bar.low || bar.close > bar.high) throw new Error(`Invalid BTC five-minute bar at index ${index}`);
    return units(bar.close, 8);
  });
}

export function boundaryReclaims(bars: readonly Kline[], start: number, anchorMinutes: 0 | 30) {
  const closes = validateBoundaryCandles(bars, start);
  const { lookbackBars, minimumDropBps, holdBars, minimumReclaimNumerator, minimumReclaimDenominator } = BOUNDARY_POLICY;
  const trips: { entryIndex: number; exitIndex: number }[] = [];
  // i is the candle starting at the boundary. Its close is observable before i + 1.
  for (let i = anchorMinutes / 5; i + 1 + holdBars < bars.length; i += 12) {
    const prior = closes[i - 1 - lookbackBars];
    if (prior === undefined) continue;
    const atBoundary = closes[i - 1], drop = prior - atBoundary;
    if (drop * 10_000n >= prior * BigInt(minimumDropBps) &&
        (closes[i] - atBoundary) * BigInt(minimumReclaimDenominator) >= drop * BigInt(minimumReclaimNumerator)) {
      trips.push({ entryIndex: i + 1, exitIndex: i + 1 + holdBars });
    }
  }
  return trips;
}

type Trips = ReturnType<typeof boundaryReclaims>;
function priceOnly(bars: readonly Kline[], trips: Trips, costBps: number) {
  const costRatio = (10_000 - costBps) / (10_000 + costBps);
  let equity = 1, peak = 1, maxDrawdown = 0, grossSum = 0, netSum = 0;
  const mark = (value: number) => {
    peak = Math.max(value, peak);
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak);
  };
  for (const { entryIndex, exitIndex } of trips) {
    const entry = bars[entryIndex].open, exit = bars[exitIndex].open;
    for (let index = entryIndex; index < exitIndex; index++) {
      mark(equity * (bars[index].open / entry) / (1 + costBps / 10_000));
      mark(equity * (bars[index].close / entry) / (1 + costBps / 10_000));
    }
    mark(equity * (exit / entry) / (1 + costBps / 10_000));
    const factor = exit / entry * costRatio;
    grossSum += exit / entry - 1;
    netSum += factor - 1;
    equity *= factor;
    mark(equity);
  }
  const exposure = trips.length * BOUNDARY_POLICY.holdBars / bars.length;
  const holdReturn = bars.at(-1)!.close / bars[0].open / (1 + costBps / 10_000) - 1;
  const matchedReturn = exposure * holdReturn;
  return {
    cycles: trips.length, exposure, netReturn: equity - 1, maxDrawdown, holdReturn, matchedReturn,
    excessVsMatched: equity - 1 - matchedReturn,
    meanGrossCycleBps: trips.length ? grossSum * 10_000 / trips.length : null,
    meanNetCycleBps: trips.length ? netSum * 10_000 / trips.length : null,
  };
}

export function screenBoundaryDevelopment(bars: readonly Kline[], start: number) {
  const { blocks: blockCount, daysPerBlock, anchorMinutes, costBpsOneWay, cycleCompletionPct,
    minimumCyclesPerBlock, baselineBps, stressBps } = BOUNDARY_POLICY;
  const blockBars = daysPerBlock * 24 * 12;
  if (bars.length !== blockBars * blockCount) throw new Error('Expected all three sealed Lighter development blocks');
  const blocks = Array.from({ length: blockCount }, (_, block) => {
    const slice = bars.slice(block * blockBars, (block + 1) * blockBars);
    const fromMs = start + block * blockBars * BAR_MS;
    const [candidate, control] = anchorMinutes.map(anchor => boundaryReclaims(slice, fromMs, anchor));
    return {
      fromMs, toMs: fromMs + blockBars * BAR_MS,
      trips: { candidate, control },
      completedCyclesAtAssumedRate: Math.floor(candidate.length * cycleCompletionPct / 100),
      scenarios: costBpsOneWay.map(cost => ({ costBpsOneWay: cost, candidate: priceOnly(slice, candidate, cost),
        control: priceOnly(slice, control, cost) })),
    };
  });
  const baseline = blocks.map(block => block.scenarios.find(row => row.costBpsOneWay === baselineBps)!);
  const stressed = blocks.map(block => block.scenarios.find(row => row.costBpsOneWay === stressBps)!);
  const candidateCycles = baseline.reduce((sum, row) => sum + row.candidate.cycles, 0);
  const controlCycles = baseline.reduce((sum, row) => sum + row.control.cycles, 0);
  const weighted = (lane: 'candidate' | 'control', cycles: number) => cycles ? baseline.reduce((sum, row) =>
    sum + (row[lane].meanNetCycleBps ?? 0) * row[lane].cycles, 0) / cycles : null;
  const candidateMean = weighted('candidate', candidateCycles), controlMean = weighted('control', controlCycles);
  const reasons: string[] = [];
  if (blocks.some(block => block.completedCyclesAtAssumedRate < minimumCyclesPerBlock)) reasons.push('insufficient-opportunities');
  if (baseline.some(row => row.candidate.netReturn <= 0 || row.candidate.excessVsMatched <= 0)) reasons.push('baseline-economics');
  if (stressed.some(row => row.candidate.netReturn <= 0 || row.candidate.excessVsMatched <= 0)) reasons.push('stress-economics');
  if (candidateMean === null || controlMean === null || candidateMean <= controlMean) reasons.push('timing-control-not-beaten');
  return { blocks, candidateCycles, controlCycles, candidateMeanNetCycleBpsAtBaseline: candidateMean,
    controlMeanNetCycleBpsAtBaseline: controlMean, verdict: reasons.length ? 'park' : 'development-screen-passed', reasons };
}
