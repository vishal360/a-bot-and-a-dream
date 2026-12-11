import { feeFromQuoteMicros } from './fee-rate';

/** Quote micros at the given price, rounded down for a venue minimum check. */
export function iocQuoteAtPrice(baseAtoms: bigint, priceAtoms: bigint, baseDecimals: number, priceDecimals: number) {
  return baseAtoms * priceAtoms * 1_000_000n / 10n ** BigInt(baseDecimals + priceDecimals);
}

/** A full opening request reserves margin and fees at Paper's 50 bps price ceiling. */
export function iocOpeningBudget({ baseAtoms, bestAtoms, baseDecimals, priceDecimals, leverage, feePpm, limitAtoms }: {
  baseAtoms: bigint; bestAtoms: bigint; baseDecimals: number; priceDecimals: number; leverage: number; feePpm: number; limitAtoms?: bigint;
}) {
  const collar = (bestAtoms * 10_050n + 9_999n) / 10_000n;
  const ceiling = limitAtoms !== undefined && limitAtoms < collar ? limitAtoms : collar;
  const scale = 10n ** BigInt(baseDecimals + priceDecimals);
  const notional = (baseAtoms * ceiling * 1_000_000n + scale - 1n) / scale;
  const lev = BigInt(leverage), margin = (notional + lev - 1n) / lev;
  return { notional, charge: margin + feeFromQuoteMicros(notional, 1n, feePpm) };
}

export const PAPER_IOC_RETRY_INTERVAL_MS = 1000;
