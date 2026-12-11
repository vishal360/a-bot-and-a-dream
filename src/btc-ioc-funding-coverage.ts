/** Identify the public funding records a modeled BTC IOC path would need. */
const HOUR_NS = 3_600_000_000_000n;
const SECOND_NS = 1_000_000_000n;

type ModeledLeg = { status: string; fill: { filledAtoms: string } | null; execution: { receiptNs: string } | null };
export type FundingExposurePair = { entryMs: number; exitMs: number; entry: ModeledLeg; exit: ModeledLeg | null };
type Boundary = { timestamp: number; coverage: 'modeled-holding' | 'same-observation-time' | 'unresolved-exit' };

function received(leg: ModeledLeg, timeMs: number) {
  if (!leg.execution || !/^\d{1,23}$/.test(leg.execution.receiptNs)) throw new Error('Known modeled fill lacks its archive receipt');
  const clock = BigInt(leg.execution.receiptNs), decision = BigInt(timeMs) * 1_000_000n;
  if (clock <= decision || clock >= decision + 2_500_000_000n) throw new Error('Funding exposure references a receipt outside the IOC window');
  return clock;
}

function atoms(leg: ModeledLeg) {
  if (leg.fill === null) return null;
  if (!/^\d{1,8}$/.test(leg.fill.filledAtoms)) throw new Error('Malformed modeled fill size');
  return BigInt(leg.fill.filledAtoms);
}

export function fundingExposure(pair: FundingExposurePair, windowEndMs: number) {
  if (!Number.isSafeInteger(pair.entryMs) || !Number.isSafeInteger(pair.exitMs) || !Number.isSafeInteger(windowEndMs) ||
      pair.entryMs < 0 || pair.exitMs <= pair.entryMs || windowEndMs < pair.entryMs) throw new Error('Invalid modeled funding window');
  const end = BigInt(windowEndMs) * 1_000_000n, entry = atoms(pair.entry);
  if (entry === null) return { disposition: 'entry-unavailable' as const, boundaries: [] as Boundary[] };
  if (entry === 0n) return { disposition: 'no-entry-fill' as const, boundaries: [] as Boundary[] };
  const entered = received(pair.entry, pair.entryMs), exited = pair.exit ? atoms(pair.exit) : null;
  const close = exited === null ? undefined : received(pair.exit!, pair.exitMs);
  if (entered >= end || (exited !== null && exited > entry) || (close !== undefined && (close < entered || close >= end))) {
    throw new Error('Modeled BTC exposure exceeds the retained archive');
  }
  const complete = exited === entry, through = complete ? close! : end;
  const boundaries: Boundary[] = [];
  for (let boundary = ((entered + HOUR_NS - 1n) / HOUR_NS) * HOUR_NS; boundary <= through; boundary += HOUR_NS) {
    boundaries.push({
      timestamp: Number(boundary / SECOND_NS),
      coverage: boundary === entered || boundary === close ? 'same-observation-time'
        : close === undefined || boundary > close ? 'unresolved-exit' : 'modeled-holding',
    });
  }
  return { disposition: complete ? 'closed-in-model' as const : 'exit-unresolved' as const, boundaries };
}
