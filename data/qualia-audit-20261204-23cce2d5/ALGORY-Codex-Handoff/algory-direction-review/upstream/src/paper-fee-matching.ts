import { matchIOC, units } from './paper-math';
import { feeBpsToPpm, feeFromQuoteMicros } from './fee-rate';

/** Reuse the paper depth matcher and its original whole-bps contract. For
 * fractional fees use the exact execution legs before quote rounding. */
export function matchIocWithFee(
  side: Parameters<typeof matchIOC>[0], quantity: number, levels: Parameters<typeof matchIOC>[2],
  sizeDecimals: number, priceDecimals: number, feeBps: number,
): ReturnType<typeof matchIOC> {
  const rate = feeBpsToPpm(feeBps);
  if (rate % 100 === 0) return matchIOC(side, quantity, levels, sizeDecimals, priceDecimals, feeBps);
  const match = matchIOC(side, quantity, levels, sizeDecimals, priceDecimals, 0);
  let notional = 0n, totalAtoms = 0n;
  for (const leg of match.executions) {
    const atoms = units(leg.quantity, sizeDecimals);
    totalAtoms += atoms;
    notional += atoms * units(leg.price, priceDecimals);
  }
  // The original matcher returns Number quantities. Refuse an inexact round trip
  // instead of pricing fees on a different number of base atoms.
  const filledAtoms = units(match.filled, sizeDecimals);
  if (filledAtoms !== totalAtoms || filledAtoms + units(match.canceled, sizeDecimals) !== units(quantity, sizeDecimals)) {
    throw new Error('Matching quantities do not reconcile at venue precision');
  }
  const feeMicros = feeFromQuoteMicros(notional * 1_000_000n, 10n ** BigInt(sizeDecimals + priceDecimals), rate);
  if (BigInt(match.quoteMicros) + feeMicros > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Settlement overflow');
  return { ...match, feeMicros: feeMicros.toString(), fee: Number(feeMicros) / 1_000_000 };
}
