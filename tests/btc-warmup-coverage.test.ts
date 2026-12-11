import { expect, test } from 'bun:test';
import { fixture } from '../scripts/btc-evaluator-smoke';
import { runBtcGapRehearsal } from '../scripts/btc-gap-rehearsal';
import { btcWarmupDepthRequirement } from '../src/btc-warmup-coverage';

const hour = 3_600_000;

test('warmup scope includes the exact reservation lookback and refuses missing or non-executable hours', () => {
  const input = fixture(), start = input.window.fromMs + 25 * hour;
  const requirement = btcWarmupDepthRequirement(input.window, input.hours, 5000);
  expect(requirement.exactDepthWindow).toEqual({ fromMs: start - 5000, toMs: input.window.toMs });
  expect(requirement.archiveWindow.fromMs).toBe(start - hour);
  expect(() => btcWarmupDepthRequirement(input.window, input.hours.slice(1), 1500)).toThrow('full aligned UTC candle window');
  const substituted = input.hours.map((bar, index) => index === 11 ? { ...bar, openTime: bar.openTime + hour, closeTime: bar.closeTime + hour } : bar);
  expect(() => btcWarmupDepthRequirement(input.window, substituted, 1500)).toThrow('strictly increasing');
  expect(() => btcWarmupDepthRequirement({ ...input.window, toMs: start }, input.hours.slice(0, 25), 1500)).toThrow('before any candidate-eligible IOC');
  expect(() => btcWarmupDepthRequirement(input.window, input.hours, 5001)).toThrow('Invalid BTC quote age');
});

test('the interrupted-tape policy preserves the full warmup reference and refuses active gaps even if their observed outcome matches', () => {
  const result = runBtcGapRehearsal();
  expect(runBtcGapRehearsal().sha256).toBe(result.sha256);
  expect(result.scope).toEqual({ syntheticOnly: true, executionQualified: false, scoringAuthorized: false });
  expect(result.results.map(item => item.policy)).toEqual([
    'preserves-required-depth', 'refuse-incomplete-depth', 'refuse-incomplete-depth', 'refuse-incomplete-depth',
    'refuse-incomplete-depth', 'refuse-incomplete-depth', 'refuse-incomplete-depth', 'refuse-incomplete-depth',
  ]);
  expect(result.results.every(item => item.removedObservations > 0 && item.comparisons.length === 4 &&
    item.comparisons.every(comparison => comparison.flatMatches))).toBe(true);
  for (const id of ['all-before-depth-lookback', 'intrahour-open-no-change']) {
    expect(result.results.find(item => item.id === id)?.comparisons.every(comparison =>
      comparison.strategyMatches && comparison.fundedLongMatches)).toBe(true);
  }
  for (const id of ['reservation-lookback', 'opening-ioc', 'intrahour-liquidity-crossing', 'funding-boundary-mark',
    'all-entry-opportunities', 'exit-and-final-mark-cluster']) {
    expect(result.results.find(item => item.id === id)?.comparisons.every(comparison =>
      !comparison.strategyMatches || !comparison.fundedLongMatches)).toBe(true);
  }
  const fundingGap = result.results.find(item => item.id === 'funding-boundary-mark')!;
  expect(fundingGap.comparisons.every(comparison => comparison.fundedUnmarkableHours > 0)).toBe(true);
  const crossing = result.results.find(item => item.id === 'intrahour-liquidity-crossing')!;
  expect(crossing.comparisons[0].firstStrategyTraceDifference?.reference?.kind).toBe('liquidity-release');
  const hiddenTrade = result.results.find(item => item.id === 'all-entry-opportunities')!;
  expect(hiddenTrade.comparisons[0].strategyClosedTrips).toEqual({ reference: 1, retained: 0 });
  expect(BigInt(hiddenTrade.comparisons[0].strategyTerminalCashDeltaMicros)).toBeGreaterThan(0n);
});
