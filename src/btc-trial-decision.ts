/** Pure economic decision over verified, common-window paired statistics. */
import { BTC_PAIRED_STATISTIC, type BtcStatisticsPayload } from './btc-statistics-input';
import type { HoldoutProtocol } from './research-holdouts';
import { units } from './paper-math';

const comparisons = ['flat', 'fundedHold'] as const;
type Comparison = typeof comparisons[number];
export type BtcDecisionThresholds = {
  minimumExcessMicros: Record<Comparison, number>;
  maximumDrawdownMicros: number;
  minimumPeriods: number;
  minimumTrades: number;
};

/** Use the frozen protocol's absolute quote-dollar floors without rounding. */
export function btcTrialThresholds(protocol: Pick<HoldoutProtocol, 'rejection' | 'uncertainty'>, minimumPeriods: number): BtcDecisionThresholds {
  const { rejection } = protocol;
  if (!safeCount(minimumPeriods, 1) || !safeCount(protocol.uncertainty.minimumTrades, 1)) {
    throw new Error('Invalid frozen BTC sample floors');
  }
  const maximumDrawdownMicros = Number(units(rejection.maximumDrawdownUsd, 6));
  if (maximumDrawdownMicros <= 0) throw new Error('Invalid frozen BTC drawdown limit');
  return {
    minimumExcessMicros: {
      flat: Number(units(rejection.minimumExcessVsFlatUsd, 6)),
      fundedHold: Number(units(rejection.minimumExcessVsFundingBenchmarkUsd, 6)),
    },
    maximumDrawdownMicros, minimumTrades: protocol.uncertainty.minimumTrades, minimumPeriods,
  };
}
type Interval = { lower: number; upper: number };
export type BtcDecisionInput =
  | { status: 'invalid-data' }
  | { status: 'unavailable' }
  | { status: 'missing-marks' }
  | {
    status: 'estimated' | 'inconclusive';
    capitalMicros: number;
    periods: number;
    closedTrades: number;
    drawdownMicros: number;
    /** Mean paired change in equity over initial capital per period. */
    intervals: Record<Comparison, Interval> | null;
  };

function safeCount(value: number, minimum: number) {
  return Number.isSafeInteger(value) && value >= minimum;
}

export function decideBtcTrial(thresholds: BtcDecisionThresholds, input: BtcDecisionInput) {
  if (!safeCount(thresholds.minimumPeriods, 1) || !safeCount(thresholds.minimumTrades, 1) ||
      !safeCount(thresholds.maximumDrawdownMicros, 1) ||
      comparisons.some(key => !safeCount(thresholds.minimumExcessMicros[key], 0))) {
    throw new Error('Invalid frozen BTC trial thresholds');
  }
  if (input.status === 'invalid-data') return { verdict: 'void', reason: 'invalid-data' } as const;
  if (input.status === 'unavailable') return { verdict: 'unresolved', reason: 'evaluation-unavailable' } as const;
  if (input.status === 'missing-marks') return { verdict: 'inconclusive', reason: 'missing-equity-marks' } as const;
  if (!safeCount(input.capitalMicros, 1) || !safeCount(input.periods, 1) ||
      !safeCount(input.closedTrades, 0) || !safeCount(input.drawdownMicros, 0)) {
    return { verdict: 'void', reason: 'invalid-statistics' } as const;
  }
  const insufficient = input.periods < thresholds.minimumPeriods || input.closedTrades < thresholds.minimumTrades;
  if (input.status === 'inconclusive') {
    if (input.intervals !== null || !insufficient) return { verdict: 'void', reason: 'invalid-statistics' } as const;
    return { verdict: 'inconclusive', reason: 'insufficient-sample' } as const;
  }
  if (insufficient || !input.intervals) return { verdict: 'void', reason: 'invalid-statistics' } as const;
  const lanes = comparisons.map(key => ({
    key,
    i: input.intervals![key],
    // Total quote micros correspond to periods × capital × the worker's per-period statistic.
    floor: thresholds.minimumExcessMicros[key] / input.capitalMicros / input.periods,
  }));
  if (lanes.some(({ i }) => !i || !Number.isFinite(i.lower) || !Number.isFinite(i.upper) || i.lower > i.upper)) {
    return { verdict: 'void', reason: 'invalid-statistics' } as const;
  }
  if (input.drawdownMicros > thresholds.maximumDrawdownMicros) {
    return { verdict: 'not-promoted', reason: 'drawdown-limit' } as const;
  }
  const misses = lanes.filter(({ i, floor }) => i.upper < floor).map(({ key }) => key);
  if (misses.length) return { verdict: 'not-promoted', reason: 'effect-below-floor', comparisons: misses } as const;
  if (lanes.every(({ i, floor }) => i.lower > floor)) return { verdict: 'passed-criteria', reason: 'both-floors-cleared' } as const;
  return { verdict: 'inconclusive', reason: 'interval-overlaps-floor' } as const;
}

/** Reconcile the worker's metadata with the same input whose byte hash the caller verified. */
export function decideBtcWorkerResult(thresholds: BtcDecisionThresholds, payload: BtcStatisticsPayload, result: unknown) {
  const invalid = () => decideBtcTrial(thresholds, { status: 'invalid-data' });
  if (!result || typeof result !== 'object') return invalid();
  const worker = result as Record<string, unknown>;
  const start = payload.points[0], last = payload.points.at(-1);
  const periods = payload.points.length - 1;
  if (!start || !last || worker.schema !== payload.schema ||
      worker.periodMs !== payload.periodMs || worker.periods !== periods || worker.statistic !== BTC_PAIRED_STATISTIC ||
      worker.closedRoundTrips !== payload.closedRoundTrips ||
      thresholds.minimumPeriods !== payload.bootstrap.minimumPeriods ||
      thresholds.minimumTrades !== payload.bootstrap.minimumTrades ||
      (worker.status !== 'estimated' && worker.status !== 'inconclusive')) return invalid();
  const expectedPlan = Object.entries(payload.bootstrap), plan = worker.bootstrap as Record<string, unknown> | null;
  if (!plan || typeof plan !== 'object' || Object.keys(plan).length !== expectedPlan.length ||
      expectedPlan.some(([key, expected]) => plan[key] !== expected)) return invalid();
  const reasons: string[] = [];
  if (periods < payload.bootstrap.minimumPeriods) reasons.push('minimum-periods');
  if (payload.closedRoundTrips < payload.bootstrap.minimumTrades) reasons.push('minimum-trades');
  const reportedReasons = worker.reasons;
  if (!Array.isArray(reportedReasons) || reportedReasons.length !== reasons.length || reasons.some((reason, index) => reportedReasons[index] !== reason)) return invalid();
  const excess = worker.excessMicros as Record<string, unknown> | null;
  if (excess?.flat !== (BigInt(last.candidateMicros) - BigInt(last.flatMicros)).toString() ||
      excess?.fundedHold !== (BigInt(last.candidateMicros) - BigInt(last.fundedHoldMicros)).toString()) return invalid();
  let peak = BigInt(start.candidateMicros), drawdown = 0n;
  for (const point of payload.points) {
    const equity = BigInt(point.candidateMicros);
    if (equity > peak) peak = equity;
    const loss = peak - equity;
    if (loss > drawdown) drawdown = loss;
  }
  return decideBtcTrial(thresholds, { status: worker.status, capitalMicros: payload.capitalMicros,
    periods, closedTrades: payload.closedRoundTrips, drawdownMicros: Number(drawdown),
    intervals: worker.intervals as Record<Comparison, Interval> | null });
}
