import type { evaluateBtcExecution } from './btc-execution-evaluator';

const hourMs = 3_600_000;
type Report = ReturnType<typeof evaluateBtcExecution>;
export type BtcBootstrapPlan = {
  confidenceBps: number;
  meanBlockPeriods: number;
  replications: number;
  seed: number;
  minimumPeriods: number;
  minimumTrades: number;
};
export const BTC_PAIRED_STATISTIC = 'mean-paired-equity-change-over-initial-capital-per-period';

function safeMicros(value: string): number {
  if (!/^-?(0|[1-9]\d{0,15})$/.test(value)) throw new Error('Invalid exact equity micros');
  const micros = Number(value);
  if (!Number.isSafeInteger(micros)) throw new Error('Equity micros exceed the statistics integer range');
  return micros;
}

export function btcStatisticsInput(report: Report, bootstrap: BtcBootstrapPlan) {
  const { strategy, baselines, window } = report;
  const candidate = strategy.equityGrid;
  const cash = baselines.flat.equityGrid;
  const funded = baselines.fundedLong.equityGrid;
  const expected = (window.toMs - window.fromMs) / hourMs + 1;
  if (!Number.isSafeInteger(expected) || expected < 2 || expected > 10_001 ||
      candidate.length !== expected || cash.length !== expected || funded.length !== expected) {
    throw new Error('BTC statistics require a complete common hourly grid');
  }
  const missing: { timeMs: number; lane: 'candidate' | 'flat' | 'fundedHold' }[] = [];
  const points = candidate.flatMap((point, index) => {
    const timeMs = window.fromMs + index * hourMs;
    const flat = cash[index], hold = funded[index];
    if (point.t !== timeMs || flat?.t !== timeMs || hold?.t !== timeMs) {
      throw new Error('BTC statistics grids differ in time or cadence');
    }
    const candidateMicros = point.equityMicros, flatMicros = flat.equityMicros, fundedHoldMicros = hold.equityMicros;
    if (candidateMicros === null) missing.push({ timeMs, lane: 'candidate' });
    if (flatMicros === null) missing.push({ timeMs, lane: 'flat' });
    if (fundedHoldMicros === null) missing.push({ timeMs, lane: 'fundedHold' });
    if (candidateMicros === null || flatMicros === null || fundedHoldMicros === null) return [];
    return [{ timeMs, candidateMicros: safeMicros(candidateMicros), flatMicros: safeMicros(flatMicros), fundedHoldMicros: safeMicros(fundedHoldMicros) }];
  });
  if (missing.length) return { status: 'inconclusive' as const, reason: 'missing-equity-marks', missing };
  return { status: 'ready' as const, payload: { schema: 'algory-btc-trial-statistics-v1', capitalMicros: safeMicros(baselines.flat.cashMicros),
    periodMs: hourMs, closedRoundTrips: strategy.roundTrips.length, bootstrap, points } };
}

export type BtcStatisticsPayload = Extract<ReturnType<typeof btcStatisticsInput>, { status: 'ready' }>['payload'];
