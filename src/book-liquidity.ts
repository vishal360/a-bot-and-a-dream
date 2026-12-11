/** A valid best quote on the opposite side proves an old level cleared.
 * Neither a changed snapshot ID nor omission from a depth-limited view proves that. */
export function clearedByOppositeQuote(side: 'buy' | 'sell', price: bigint, bid: bigint, ask: bigint) {
  return bid > 0n && bid < ask && (side === 'buy' ? bid >= price : ask <= price);
}
