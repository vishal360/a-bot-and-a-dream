import { expect, test } from 'bun:test';
import { feeBpsToPpm, feeFromQuoteMicros } from '../src/fee-rate';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS, LIGHTER_STANDARD_IOC_TIER, lighterBtcFeeBinding, verifyLighterBtcFeeBinding } from '../src/lighter-fee-schedule';
import { matchIocWithFee } from '../src/paper-fee-matching';
import { matchIOC } from '../src/paper-math';

test('published Lighter regular IOC tiers preserve exact maker and taker rates', () => {
  expect(LIGHTER_FEE_SCHEDULE).toMatchObject({ marketId: 1, orderPath: 'regular-ioc' });
  expect(LIGHTER_STANDARD_IOC_TIER).toMatchObject({ id: 'standard', makerBps: 0, takerBps: 0, venueTakerDelayMs: 300 });
  expect(LIGHTER_REGULAR_IOC_TIERS.map(tier => [feeBpsToPpm(tier.makerBps), feeBpsToPpm(tier.takerBps)])).toEqual([
    [0, 0], [50, 50], [40, 280], [39, 273], [38, 266], [36, 252], [34, 238], [32, 224], [30, 210], [28, 196],
  ]);
  expect(feeFromQuoteMicros(20_001n, 1n, 50)).toBe(2n);
  for (const bad of [-0.01, 0.001, 2.8001, 100.01, Infinity, '2.8']) expect(() => feeBpsToPpm(bad)).toThrow();
});

test('research fee binding refuses changed rates, order path, market and extra account assertions', () => {
  const binding = lighterBtcFeeBinding(LIGHTER_STANDARD_IOC_TIER);
  expect(() => verifyLighterBtcFeeBinding(binding, binding)).not.toThrow();
  expect(() => verifyLighterBtcFeeBinding(binding, { ...binding, takerFeeBps: 0.5 })).toThrow('rates differ');
  for (const patch of [{ orderPath: 'rfq' }, { marketId: 2 }, { accountVerified: true }, { version: 'superseded' }]) {
    expect(() => verifyLighterBtcFeeBinding({ ...binding, ...patch }, binding)).toThrow('Fee evidence');
  }
});

test('fractional IOC fees round up once from exact filled notional without changing depth or quote rules', () => {
  const tail = [{ price: 1.00001, quantity: 0.02 }];
  const sell = matchIocWithFee('sell', 0.02, tail, 5, 5, 0.5);
  expect(sell).toMatchObject({ quoteMicros: '20000', feeMicros: '2' }); // 20,000.2 micros before rounding.
  const depths = [{ price: 1, quantity: 0.01 }, { price: 1.00001, quantity: 0.01 }];
  const buy = matchIocWithFee('buy', 0.03, depths, 5, 5, 2.8);
  expect(buy).toMatchObject({ filled: 0.02, canceled: 0.01, quoteMicros: '20001', feeMicros: '6' });
  for (const rate of [0, 2, 100]) {
    expect(matchIocWithFee('buy', 0.03, depths, 5, 5, rate)).toEqual(matchIOC('buy', 0.03, depths, 5, 5, rate));
  }
});
