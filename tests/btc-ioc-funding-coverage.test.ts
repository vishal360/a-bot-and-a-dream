import { expect, test } from 'bun:test';
import { fundingExposure } from '../src/btc-ioc-funding-coverage';

const hour = Date.UTC(2026, 11, 1, 9);
const order = (decision: number, delay: number, amount = '1500') => ({
  status: 'filled', fill: { filledAtoms: amount },
  execution: { receiptNs: String(BigInt(decision + delay) * 1_000_000n) },
});

test('retains strict and uncertain funding boundary ordering separately', () => {
  const entryMs = hour - 20 * 60_000, exitMs = hour + 10 * 60_000;
  const crossing = { entryMs, exitMs, entry: order(entryMs, 700), exit: order(exitMs, 700) };
  expect(fundingExposure(crossing, hour + 3_600_000)).toEqual({
    disposition: 'closed-in-model', boundaries: [{ timestamp: hour / 1000, coverage: 'modeled-holding' }],
  });
  const same = fundingExposure({ ...crossing, entryMs: hour - 700, entry: order(hour - 700, 700) }, hour + 3_600_000);
  expect(same.boundaries).toEqual([{ timestamp: hour / 1000, coverage: 'same-observation-time' }]);
  expect(() => fundingExposure({ ...crossing, entry: order(entryMs, 2500) }, hour + 3_600_000)).toThrow('outside the IOC window');
});

test('keeps partially closed and missing exit exposure unresolved through the tape', () => {
  const entryMs = hour - 20 * 60_000, exitMs = hour + 10 * 60_000;
  const pair = { entryMs, exitMs, entry: order(entryMs, 700), exit: order(exitMs, 700, '1000') };
  expect(fundingExposure(pair, hour + 3_600_000)).toMatchObject({ disposition: 'exit-unresolved', boundaries: [
    { timestamp: hour / 1000, coverage: 'modeled-holding' },
    { timestamp: hour / 1000 + 3600, coverage: 'unresolved-exit' },
  ] });
  expect(fundingExposure({ ...pair, exit: { status: 'unavailable', fill: null, execution: null } }, hour + 3_600_000).boundaries)
    .toEqual([{ timestamp: hour / 1000, coverage: 'unresolved-exit' }, { timestamp: hour / 1000 + 3600, coverage: 'unresolved-exit' }]);
  expect(fundingExposure({ ...pair, entry: { status: 'unavailable', fill: null, execution: null } }, hour + 3_600_000))
    .toEqual({ disposition: 'entry-unavailable', boundaries: [] });
});
