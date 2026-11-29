export const LIGHTER_FEE_SCHEDULE = Object.freeze({
  version: 'lighter-public-fees-2026-11-29',
  source: 'https://docs.lighter.xyz/trading/trading-fees',
  checkedOn: '2026-11-29',
  product: 'BTC perpetual',
  marketId: 1,
  orderPath: 'regular-ioc',
} as const);

/** Public scenarios for regular IOC taker orders. Venue latency is the
 * published tier delay. The evaluator separately takes observed receipt delay. */
export const LIGHTER_REGULAR_IOC_TIERS = Object.freeze([
  { id: 'standard', stakedLit: null, makerBps: 0, takerBps: 0, venueTakerDelayMs: 300 },
  { id: 'plus', stakedLit: null, makerBps: 0.5, takerBps: 0.5, venueTakerDelayMs: 300 },
  { id: 'premium-0', stakedLit: 0, makerBps: 0.4, takerBps: 2.8, venueTakerDelayMs: 140 },
  { id: 'premium-1000', stakedLit: 1000, makerBps: 0.39, takerBps: 2.73, venueTakerDelayMs: 140 },
  { id: 'premium-3000', stakedLit: 3000, makerBps: 0.38, takerBps: 2.66, venueTakerDelayMs: 140 },
  { id: 'premium-10000', stakedLit: 10000, makerBps: 0.36, takerBps: 2.52, venueTakerDelayMs: 140 },
  { id: 'premium-30000', stakedLit: 30000, makerBps: 0.34, takerBps: 2.38, venueTakerDelayMs: 140 },
  { id: 'premium-100000', stakedLit: 100000, makerBps: 0.32, takerBps: 2.24, venueTakerDelayMs: 140 },
  { id: 'premium-300000', stakedLit: 300000, makerBps: 0.30, takerBps: 2.10, venueTakerDelayMs: 140 },
  { id: 'premium-500000', stakedLit: 500000, makerBps: 0.28, takerBps: 1.96, venueTakerDelayMs: 140 },
].map(tier => Object.freeze(tier)));

export const LIGHTER_STANDARD_IOC_TIER = LIGHTER_REGULAR_IOC_TIERS[0];
export type LighterRegularIocTier = (typeof LIGHTER_REGULAR_IOC_TIERS)[number];

export function lighterFeeTierLabel(tier: LighterRegularIocTier): string {
  if (tier.stakedLit === null) return tier.id === 'standard' ? 'Standard' : 'Plus';
  return `Premium · ${tier.stakedLit.toLocaleString('en-US')} LIT`;
}

export function lighterBtcFeeBinding(tier: LighterRegularIocTier) {
  return { schema: 'algory-lighter-btc-research-fee-v1', ...LIGHTER_FEE_SCHEDULE, feeTier: tier.id,
    makerFeeBps: tier.makerBps, takerFeeBps: tier.takerBps, basis: 'published-schedule-and-declared-research-tier' } as const;
}

export function verifyLighterBtcFeeBinding(value: unknown, costs: { feeTier: string; makerFeeBps: number; takerFeeBps: number }) {
  const tier = LIGHTER_REGULAR_IOC_TIERS.find(entry => entry.id === costs.feeTier);
  if (!tier || costs.makerFeeBps !== tier.makerBps || costs.takerFeeBps !== tier.takerBps) {
    throw new Error('Protocol fee tier or rates differ from the published BTC regular IOC schedule');
  }
  const expected = lighterBtcFeeBinding(tier);
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, expectedValue]) => Object.hasOwn(value, key) && Reflect.get(value, key) === expectedValue)) {
    throw new Error('Fee evidence must match the published schedule and the protocol’s selected BTC regular IOC tier');
  }
}
