import { units } from './paper-math';

/** One basis point is 100 parts per million of order notional. */
export function feeBpsToPpm(bps: unknown): number {
  if (typeof bps !== 'number' || !Number.isFinite(bps) || bps < 0 || bps > 100) {
    throw new Error('Fee must be a number in 0..100 bps');
  }
  try { return Number(units(bps, 2)); }
  catch { throw new Error('Fee must have at most two decimal places in basis points'); }
}

export function feeFromQuoteMicros(quoteNumerator: bigint, quoteDenominator: bigint, feePpm: number): bigint {
  const denominator = quoteDenominator * 1_000_000n;
  return (quoteNumerator * BigInt(feePpm) + denominator - 1n) / denominator;
}

export function isValidFeeBps(value: unknown): value is number {
  try { feeBpsToPpm(value); return true; }
  catch { return false; }
}
