import { floorDiv } from './paper-ledger';

export type ReceivedPrice = { receivedMs: number; publicationMs: number };

/** Causal cutoff for a recorded price. The freshness limit includes the endpoint. */
export function btcPriceAt<T extends ReceivedPrice>(price: T | null, boundaryMs: number, maxAgeMs: number): T | null {
  if (!price || price.publicationMs > price.receivedMs || price.receivedMs > boundaryMs ||
      boundaryMs - price.publicationMs > maxAgeMs) return null;
  return price;
}

/** Use Paper's integer flooring rule with the position and market price precisions. */
export function btcMarkedValueMicros(baseAtoms: bigint, sizeDecimals: number, priceAtoms: bigint, priceDecimals: number) {
  return floorDiv(baseAtoms * priceAtoms * 1_000_000n, 10n ** BigInt(sizeDecimals + priceDecimals));
}
