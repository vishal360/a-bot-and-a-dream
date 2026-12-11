import { expect, test } from 'bun:test';
import { btcTrialThresholds, decideBtcTrial, decideBtcWorkerResult, type BtcDecisionInput, type BtcDecisionThresholds } from '../src/btc-trial-decision';
import type { HoldoutProtocol } from '../src/research-holdouts';
import { BTC_PAIRED_STATISTIC } from '../src/btc-statistics-input';

const limits: BtcDecisionThresholds = {
  minimumExcessMicros: { flat: 2_000_000, fundedHold: 4_000_000 }, maximumDrawdownMicros: 8_000_000,
  minimumPeriods: 50, minimumTrades: 8,
};
const good = {
  status: 'estimated', capitalMicros: 100_000_000, periods: 100, closedTrades: 8, drawdownMicros: 8_000_000,
  intervals: { flat: { lower: 0.00021, upper: 0.0008 }, fundedHold: { lower: 0.00041, upper: 0.0009 } },
} as const satisfies BtcDecisionInput;

test('clears both distinct whole-window floors with drawdown equal to its bound', () => {
  expect(decideBtcTrial(limits, good)).toEqual({ verdict: 'passed-criteria', reason: 'both-floors-cleared' });
  expect(decideBtcTrial(limits, { ...good, drawdownMicros: 8_000_001 })).toEqual({ verdict: 'not-promoted', reason: 'drawdown-limit' });
});

test('overlap and exact ties are inconclusive while an upper bound below either floor fails', () => {
  for (const fundedHold of [
    { lower: 0.00038, upper: 0.0005 },
    { lower: 0.04 / 100, upper: 0.0009 },
    { lower: 0.00038, upper: 0.04 / 100 },
  ]) {
    expect(decideBtcTrial(limits, { ...good, intervals: { ...good.intervals, fundedHold } }).verdict).toBe('inconclusive');
  }
  expect(decideBtcTrial(limits, { ...good, intervals: { ...good.intervals, fundedHold: { lower: 0.0001, upper: 0.00039 } } }))
    .toEqual({ verdict: 'not-promoted', reason: 'effect-below-floor', comparisons: ['fundedHold'] });
});

test('separates unavailable evaluation, invalid data, invalid statistics and underpowered results', () => {
  expect(decideBtcTrial(limits, { status: 'unavailable' }).verdict).toBe('unresolved');
  expect(decideBtcTrial(limits, { status: 'invalid-data' }).verdict).toBe('void');
  expect(decideBtcTrial(limits, { status: 'missing-marks' })).toEqual({ verdict: 'inconclusive', reason: 'missing-equity-marks' });
  expect(decideBtcTrial(limits, { ...good, closedTrades: 7, status: 'inconclusive', intervals: null }))
    .toEqual({ verdict: 'inconclusive', reason: 'insufficient-sample' });
  expect(decideBtcTrial(limits, { ...good, closedTrades: 7 }).verdict).toBe('void');
  expect(decideBtcTrial(limits, { ...good, intervals: { ...good.intervals, flat: { lower: 0.01, upper: NaN } } }).verdict).toBe('void');
  expect(() => decideBtcTrial({ ...limits, minimumTrades: 0 }, good)).toThrow('thresholds');
});

test('reconciles a worker result against terminal equity and computes drawdown from the common grid', () => {
  const payload = {
    schema: 'algory-btc-trial-statistics-v1' as const, capitalMicros: 100_000_000, periodMs: 3_600_000, closedRoundTrips: 8,
    bootstrap: { confidenceBps: 9500, meanBlockPeriods: 4, replications: 200, seed: 1, minimumPeriods: 50, minimumTrades: 8 },
    points: Array.from({ length: 101 }, (_, i) => ({ timeMs: i * 3_600_000, candidateMicros: 100_000_000 + i * 100_000,
      flatMicros: 100_000_000, fundedHoldMicros: 100_000_000 })),
  };
  const worker = { schema: payload.schema, periodMs: payload.periodMs, closedRoundTrips: 8, periods: 100,
    status: 'estimated', intervals: good.intervals, excessMicros: { flat: '10000000', fundedHold: '10000000' },
    bootstrap: { ...payload.bootstrap }, statistic: BTC_PAIRED_STATISTIC, reasons: [] };
  expect(decideBtcWorkerResult(limits, payload, worker).verdict).toBe('passed-criteria');
  expect(decideBtcWorkerResult(limits, payload, { ...worker, excessMicros: { ...worker.excessMicros, flat: '1' } }).verdict).toBe('void');
  expect(decideBtcWorkerResult(limits, payload, { ...worker, bootstrap: { ...payload.bootstrap, seed: 2 } }).verdict).toBe('void');
  expect(decideBtcWorkerResult(limits, payload, { ...worker, statistic: 'other' }).verdict).toBe('void');
  expect(decideBtcWorkerResult(limits, payload, { ...worker, reasons: ['minimum-periods'] }).verdict).toBe('void');
  payload.points[90].candidateMicros -= 10_000_000;
  expect(decideBtcWorkerResult(limits, payload, worker)).toEqual({ verdict: 'not-promoted', reason: 'drawdown-limit' });
});

test('converts protocol dollars exactly and refuses fractions of quote micros', () => {
  const protocol = {
    rejection: { minimumExcessVsFlatUsd: 2, minimumExcessVsFundingBenchmarkUsd: 4, maximumDrawdownUsd: 8,
      onInsufficientData: 'reject', onIncompleteCoverage: 'reject', onEvaluationFailure: 'reject' },
    uncertainty: { method: 'stationary-block-bootstrap', alpha: 0.05, replications: 200, meanBlockSeconds: 14400, minimumTrades: 8 },
  } satisfies Pick<HoldoutProtocol, 'rejection' | 'uncertainty'>;
  expect(btcTrialThresholds(protocol, 50)).toEqual(limits);
  protocol.rejection.minimumExcessVsFlatUsd = 0.0000001;
  expect(() => btcTrialThresholds(protocol, 50)).toThrow('violates precision');
});
