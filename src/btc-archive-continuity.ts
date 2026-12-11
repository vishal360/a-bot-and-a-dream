/** Prove a long BTC window using the existing auditor without changing historical audit hashes. */
import { auditArchive, canonicalJson } from './archive-audit';
import { createHash } from 'node:crypto';

const HOUR = 3_600_000;
type Window = { fromMs: number; toMs: number };
type Segment = { id: string; integrity: string; observedStartMs: number | null; observedEndMs: number | null };
const hex = /^[0-9a-f]{64}$/;
const hash = (body: unknown) => createHash('sha256').update(canonicalJson(body)).digest('hex');

/** Each slice fits the existing audit contract and overlaps the next by one complete hour. */
export function btcArchiveContinuityWindows({ fromMs, toMs }: Window) {
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || toMs > 8.64e15 ||
      fromMs % HOUR || toMs % HOUR || toMs <= fromMs || toMs - fromMs > 31 * 24 * HOUR) {
    throw new Error('BTC continuity requires an aligned UTC window of 1 hour to 31 days');
  }
  const slices: Window[] = [];
  for (let cursor = fromMs; cursor < toMs;) {
    const end = Math.min(toMs, cursor + 24 * HOUR);
    slices.push({ fromMs: cursor, toMs: end });
    if (end === toMs) break;
    cursor = end - HOUR;
  }
  return slices;
}

type ArchiveAudit = ReturnType<typeof auditArchive>;
type AuditShape = { version: string; reportSha256: string; scope: { market: string }; inputs: { indexSha256: string };
  integrity: { refused: number; legacyInternalHashOnly: number; unrootedSuccessors: number }; auditEngine: unknown;
  coverage: { identity: string; coverageWindow: Window & { coveredByOneQualifiedRun: boolean }; frames: { clockBreaks: number };
    segments: { count: number; truncated: boolean; list: Segment[] } }[] };

/** A covered slice has one unambiguous candidate segment. One common segment plus
 * overlapping, independently covered slices proves continuity across their union. */
export function verifyBtcArchiveContinuity(root: string, window: Window, expectedIndexSha256: string,
  audit: (options: Parameters<typeof auditArchive>[0]) => ArchiveAudit = auditArchive) {
  const slices = btcArchiveContinuityWindows(window);
  if (!hex.test(expectedIndexSha256)) throw new Error('A separately pinned BTC archive index digest is required');
  let commonSegment: string | null = null, sourceIdentity: string | null = null;
  const results = slices.map(bounds => {
    const report = audit({ root, market: 'BTC', coverageWindow: bounds }) as unknown as AuditShape;
    const source = report.coverage[0];
    if (report.version !== 'archive-audit/v1' || report.scope.market !== 'BTC' || !hex.test(report.reportSha256) ||
        report.coverage.length !== 1 || !source?.identity.startsWith('BTC:1:') || report.inputs.indexSha256 !== expectedIndexSha256 ||
        source.coverageWindow.fromMs !== bounds.fromMs || source.coverageWindow.toMs !== bounds.toMs) {
      throw new Error('BTC continuity audit differs from the pinned index, market, or requested slice');
    }
    const identity = hash({ engine: report.auditEngine, segments: source.segments });
    if (sourceIdentity && sourceIdentity !== identity) throw new Error('BTC archive or replay sources changed between continuity slices');
    sourceIdentity = identity;
    const segmentIds = source.segments.list.filter(segment => segment.integrity === 'qualified' && segment.observedStartMs !== null &&
      segment.observedEndMs !== null && segment.observedStartMs <= bounds.fromMs && segment.observedEndMs >= bounds.toMs).map(segment => segment.id);
    let issue: string | null = null;
    if (report.integrity.refused || report.integrity.legacyInternalHashOnly || report.integrity.unrootedSuccessors || source.frames.clockBreaks ||
        source.segments.truncated || source.segments.count !== source.segments.list.length) issue = 'incomplete-integrity-evidence';
    else if (!source.coverageWindow.coveredByOneQualifiedRun) issue = 'no-continuous-run';
    else if (segmentIds.length !== 1) issue = 'segment-not-unique';
    else if (commonSegment !== null && commonSegment !== segmentIds[0]) issue = 'different-segment';
    else commonSegment = segmentIds[0];
    return { ...bounds, auditSha256: report.reportSha256, segmentId: issue ? null : commonSegment, issue };
  });
  const continuous = results.every(result => result.issue === null);
  const body = { schema: 'algory-btc-archive-continuity-v1', market: { venue: 'lighter', symbol: 'BTC', marketId: 1 },
    window: { ...window }, indexSha256: expectedIndexSha256, continuous, segmentId: continuous ? results[0].segmentId : null, slices: results,
    scope: { publicFeedOnly: true, executionQualified: false, settlementVerified: false, scoringAuthorized: false } } as const;
  return { ...body, sha256: hash(body) };
}

/** Short probes retain their historical audit format. Extended probes bind the same
 * first audit plus a separate proof over every slice. Reuse the first scan. */
export function auditBtcProbeArchive(root: string, window?: Window) {
  const firstSlice = window ? btcArchiveContinuityWindows(window)[0] : undefined;
  const audit = auditArchive({ root, coverageWindow: firstSlice });
  if (!window || !firstSlice || firstSlice.toMs === window.toMs) return { audit, continuity: null };
  const { indexSha256 } = audit.inputs as AuditShape['inputs'];
  const continuity = verifyBtcArchiveContinuity(root, window, indexSha256, options =>
    options.coverageWindow?.fromMs === firstSlice.fromMs ? audit : auditArchive(options));
  return { audit, continuity };
}
