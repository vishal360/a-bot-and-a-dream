import { expect, test } from 'bun:test';
import { assessBtcArchiveExitEvidence } from '../src/btc-archive-exit-evidence';

const entry = 3_600_000, exit = entry + 1_800_000;
type Projection = Parameters<typeof assessBtcArchiveExitEvidence>[0];
type Row = { receivedMs: number; publicationMs: number; segment: string; mono: number };
const ladder = Array.from({ length: 5 }, (_, i) => ({ price: String(1000 + i), size: '1' }));
const point = (receivedMs: number, publicationMs = receivedMs - 30, segment = 'root') => ({ receivedMs, publicationMs, segment, mono: receivedMs });

function projection(rows: Row[]): Projection {
  return {
    observations: rows.map(({ receivedMs, publicationMs }, i) => ({ seq: i + 1, receivedMs, publicationMs, bids: ladder, asks: ladder, source: `fixture:${i}` })),
    fragments: rows.map((row, i) => ({ segmentId: row.segment, captureId: row.segment, embeddedSha256: 'a'.repeat(64),
      fileSha256: 'b'.repeat(64), firstSequence: i + 1,
      sourceFrames: [{ seq: i + 1, captureFrame: i + 1, receivedMonoMs: row.mono, nonce: i + 1 }] })),
  };
}

test('the exact boundaries select an earlier reference and the first 700 ms executable receipt', () => {
  const result = assessBtcArchiveExitEvidence(projection([point(entry - 10), point(entry), point(entry + 699),
    point(entry + 700, entry), point(entry + 740), point(exit - 15), point(exit + 2500)]), entry, exit);
  expect(result.entry.reference?.receiptOffsetMs).toBe(-10);
  expect(result.entry.execution?.receiptOffsetMs).toBe(740);
  expect(result.exit.execution).toBeNull();
  expect(result.verdict).toBe('missing-quote');

  const stale = assessBtcArchiveExitEvidence(projection([point(entry - 20), point(entry - 10, entry - 1501), point(entry + 750)]), entry, exit);
  expect(stale.entry.reference).toBeNull();
});

test('two fully quoted endpoints on distinct connections do not establish holding continuity', () => {
  const result = assessBtcArchiveExitEvidence(projection([point(entry - 1), point(entry + 702),
    point(exit - 1, exit - 60, 'new-root'), point(exit + 702, exit + 670, 'new-root')]), entry, exit);
  expect(result.entry.sameRoot).toBe(true);
  expect(result.exit.sameRoot).toBe(true);
  expect(result.verdict).toBe('different-root');
});

test('same-root holdings require a bounded interior and no publication or receipt defect', () => {
  const rows = [point(entry - 1), ...Array.from({ length: 1801 }, (_, i) => point(entry + 710 + i * 1000)), point(exit - 1)]
    .sort((a, b) => a.receivedMs - b.receivedMs);
  expect(assessBtcArchiveExitEvidence(projection(rows), entry, exit)).toMatchObject({ verdict: 'continuous-same-root', largestHoldingReceiptGapMs: 1000 });
  const withGap = rows.filter(row => row.receivedMs !== entry + 2710);
  expect(assessBtcArchiveExitEvidence(projection(withGap), entry, exit)).toMatchObject({ verdict: 'holding-clock-or-gap', largestHoldingReceiptGapMs: 2000 });
  rows[4] = { ...rows[4], publicationMs: rows[4].receivedMs + 1 };
  expect(assessBtcArchiveExitEvidence(projection(rows), entry, exit).verdict).toBe('holding-clock-or-gap');
});
