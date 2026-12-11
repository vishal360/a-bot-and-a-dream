/** Causal receipt coverage for an archived IOC pair, without modeling a fill. */
import type { extractBtcArchiveDepth } from './archive-audit';

const HOLD_MS = 1_800_000, DELAY_MS = 700, DEADLINE_MS = 2500, MAX_AGE_MS = 1500;
type Projection = Pick<ReturnType<typeof extractBtcArchiveDepth>, 'observations' | 'fragments'>;
type Observation = Projection['observations'][number];

export function assessBtcArchiveExitEvidence(projection: Projection, entryMs: number, exitMs: number) {
  if (!Number.isSafeInteger(entryMs) || entryMs < MAX_AGE_MS || entryMs % 300_000 || exitMs - entryMs !== HOLD_MS) {
    throw new Error('Expected the frozen five-minute decision and 30-minute holding window');
  }
  const sources = new Map(projection.fragments.flatMap(fragment => fragment.sourceFrames.map(frame => [frame.seq, {
    segmentId: fragment.segmentId, captureId: fragment.captureId, captureFrame: frame.captureFrame,
    nonce: frame.nonce, receiptMonoMs: frame.receivedMonoMs, sourceSha256: fragment.fileSha256,
  }] as const)));
  const rows = projection.observations;
  const fresh = (row: Observation) => row.receivedMs >= row.publicationMs && row.receivedMs - row.publicationMs <= MAX_AGE_MS &&
    row.bids.length === 5 && row.asks.length === 5;
  const describe = (row: Observation | undefined, decision: number) => {
    if (!row) return null;
    const source = sources.get(row.seq);
    if (!source) throw new Error('Depth observation has no archive lineage');
    return { seq: row.seq, receiptOffsetMs: row.receivedMs - decision, publicationOffsetMs: row.publicationMs - decision, ...source };
  };
  const evidence = (decision: number) => {
    let ref: Observation | undefined;
    for (const row of rows) {
      if (row.receivedMs >= decision) break;
      ref = row;
    }
    const reference = describe(ref && fresh(ref) && decision - ref.publicationMs <= MAX_AGE_MS ? ref : undefined, decision);
    const execution = describe(rows.find(row => row.receivedMs >= decision + DELAY_MS && row.receivedMs < decision + DEADLINE_MS &&
      row.publicationMs > decision && fresh(row)), decision);
    return { decisionMs: decision, reference, execution, sameRoot: !!reference && !!execution && reference.segmentId === execution.segmentId };
  };
  const entry = evidence(entryMs), exit = evidence(exitMs);
  let largestHoldingReceiptGapMs: number | null = null;
  let verdict: 'missing-quote' | 'different-root' | 'holding-clock-or-gap' | 'continuous-same-root' = 'missing-quote';
  if (entry.reference && entry.execution && exit.reference && exit.execution) {
    const segment = entry.reference.segmentId;
    verdict = 'different-root';
    if (entry.sameRoot && exit.sameRoot && segment === exit.reference.segmentId) {
      const span = rows.slice(entry.reference.seq - 1, exit.execution.seq);
      let previous: typeof entry.reference | null = null;
      let valid = true, maximum = 0;
      for (const row of span) {
        const point = describe(row, 0)!;
        if (!fresh(row) || point.segmentId !== segment) valid = false;
        if (previous) {
          const wall = point.receiptOffsetMs - previous.receiptOffsetMs, mono = point.receiptMonoMs - previous.receiptMonoMs;
          maximum = Math.max(maximum, wall, mono);
          if (wall < 0 || mono < 0 || Math.abs(wall - mono) > MAX_AGE_MS || point.nonce < previous.nonce) valid = false;
        }
        previous = point;
      }
      largestHoldingReceiptGapMs = maximum;
      verdict = valid && maximum <= MAX_AGE_MS ? 'continuous-same-root' : 'holding-clock-or-gap';
    }
  }
  return { entry, exit, verdict, largestHoldingReceiptGapMs };
}
