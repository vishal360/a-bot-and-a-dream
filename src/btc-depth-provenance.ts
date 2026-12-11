/** Rebuild the preflight book slice from a retained, independently anchored archive. */
import { canonicalJson, extractBtcArchiveDepth, type BtcDepthRequest } from './archive-audit';
import { preflightBtcInputs, type PreflightInput } from './btc-preflight-binding';
import { reconstructBtcInputsWithCandleBundle } from './btc-candle-provenance';
import { verifyBtcHoldoutArchive } from './btc-holdout-archive';
import { projectBtcVenueMarks } from './btc-venue-mark-provenance';

export function verifyBtcDepthProjection(root: string, request: BtcDepthRequest, expectedProjectionSha256: string, expectedIndexSha256?: string) {
  if (!/^[a-f0-9]{64}$/.test(expectedProjectionSha256)) throw new Error('A trusted BTC depth projection hash is required');
  const report = extractBtcArchiveDepth(root, structuredClone(request));
  if (report.sha256 !== expectedProjectionSha256) throw new Error('Retained archive did not reproduce the trusted BTC depth projection');
  if (report.observations.length === 0) throw new Error('BTC depth projection has no validated observations');
  const archive = expectedIndexSha256 === undefined ? null :
    verifyBtcHoldoutArchive(root, { fromMs: report.request.fromMs, toMs: report.request.toMs }, expectedIndexSha256);
  if (archive) {
    const files = new Map(archive.members.map(({ raw }) => [raw.captureId, raw.fileSha256]));
    if (report.fragments.some(fragment => fragment.segmentId !== archive.continuity.segmentId ||
        files.get(fragment.captureId) !== fragment.fileSha256)) {
      throw new Error('BTC depth projection contains a fragment outside the verified holdout archive');
    }
  }
  return { report, archive, observationBytes: Buffer.from(canonicalJson(report.observations), 'utf8') };
}

export async function reconstructBtcInputsWithProvenance(
  inputs: Omit<PreflightInput, 'candleBytes' | 'candlesObservedAtMs' | 'observationBytes' | 'venueMarkBytes'>,
  candles: Parameters<typeof reconstructBtcInputsWithCandleBundle>[1],
  depth: { archiveRoot: string; request: BtcDepthRequest; expectedProjectionSha256: string; expectedIndexSha256?: string;
    venueMarks?: { maxAgeMs: number; expectedProjectionSha256: string } },
) {
  const { archiveRoot, venueMarks: marksRequest } = depth;
  const { report, archive, observationBytes } = verifyBtcDepthProjection(archiveRoot, depth.request, depth.expectedProjectionSha256, depth.expectedIndexSha256);
  let venueMarks: ReturnType<typeof projectBtcVenueMarks> | null = null;
  if (marksRequest) {
    if (!archive || !/^[a-f0-9]{64}$/.test(marksRequest.expectedProjectionSha256)) {
      throw new Error('Venue marks require the independently pinned projection and continuous BTC archive');
    }
    venueMarks = projectBtcVenueMarks(archiveRoot, archive, marksRequest.maxAgeMs);
    if (venueMarks.sha256 !== marksRequest.expectedProjectionSha256) throw new Error('Retained archive did not reproduce the pinned venue mark projection');
  }
  const venueMarkBytes = venueMarks ? Buffer.from(canonicalJson(venueMarks.grid), 'utf8') : undefined;
  const verified = await reconstructBtcInputsWithCandleBundle({ ...inputs, observationBytes, venueMarkBytes }, candles);
  const preflight = preflightBtcInputs(verified.inputs), mapped = preflight.mapped;
  if (mapped && venueMarks && venueMarks.maxAgeMs !== mapped.config.maxQuoteAgeMs) {
    throw new Error('Venue mark projection age differs from the committed evaluator');
  }
  const { request } = report;
  if (mapped && (request.fromMs !== mapped.window.fromMs || request.toMs !== mapped.window.toMs ||
      request.priceDecimals !== mapped.market.priceDecimals || request.sizeDecimals !== mapped.market.sizeDecimals ||
      request.levels < mapped.config.maxDepthLevels ||
      (request.hourlyWindows && (request.hourlyWindows.markLookbackMs < mapped.config.maxQuoteAgeMs ||
        request.hourlyWindows.attemptWindowMs < mapped.config.attemptWindowMs)))) {
    throw new Error('BTC depth projection bounds, captured precision or projection windows do not match preflight');
  }
  return { ...verified, preflight, depth: { sha256: report.sha256, archiveAuditSha256: report.archiveAuditSha256,
    observations: report.observations.length, coverageQualified: report.coverageQualified }, archive, venueMarks };
}

export async function preflightBtcInputsWithProvenance(
  ...args: Parameters<typeof reconstructBtcInputsWithProvenance>
) {
  const { candles, depth, preflight } = await reconstructBtcInputsWithProvenance(...args);
  return { candles, depth, preflight };
}
