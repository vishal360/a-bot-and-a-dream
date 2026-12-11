import { expect, test } from 'bun:test';
import { fixture } from '../scripts/btc-evaluator-smoke';
import { evaluateBtcExecution } from '../src/btc-execution-evaluator';
import { btcStatisticsInput } from '../src/btc-statistics-input';

const plan = { confidenceBps: 9500, meanBlockPeriods: 4, replications: 200, seed: 7, minimumPeriods: 24, minimumTrades: 1 };

test('joins candidate, flat cash and funded benchmark by exact UTC hour', () => {
  const report = evaluateBtcExecution(fixture());
  const bridge = btcStatisticsInput(report, plan);
  expect(bridge.status).toBe('ready');
  if (bridge.status === 'ready') {
    expect(bridge.payload.points).toHaveLength(37);
    expect(bridge.payload.points[0]).toEqual({ timeMs: report.window.fromMs, candidateMicros: 10_000_000_000,
      flatMicros: 10_000_000_000, fundedHoldMicros: 10_000_000_000 });
    expect(bridge.payload.closedRoundTrips).toBe(1);
    expect(bridge.payload.bootstrap).toEqual(plan);
  }
});

test('reports unknown marks and refuses mismatched sample times or unsafe numbers', () => {
  const report = evaluateBtcExecution(fixture());
  const point = report.baselines.fundedLong.equityGrid[2];
  point.equityMicros = null;
  expect(btcStatisticsInput(report, plan)).toEqual({ status: 'inconclusive', reason: 'missing-equity-marks',
    missing: [{ timeMs: point.t, lane: 'fundedHold' }] });
  point.equityMicros = '9007199254740992';
  expect(() => btcStatisticsInput(report, plan)).toThrow('integer range');
  point.t++;
  expect(() => btcStatisticsInput(report, plan)).toThrow('differ in time');
});
