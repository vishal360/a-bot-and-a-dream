/** Rebuild the preflight book slice from a retained, independently anchored archive. */
import { canonicalJson, extractBtcArchiveDepth, type BtcDepthRequest } from './archive-audit';
import { preflightBtcInputs, type PreflightInput } from './btc-preflight-binding';
import { reconstructBtcInputsWithCandleBundle } from './btc-candle-provenance';

export function verifyBtcDepthProjection(root: string, request: BtcDepthRequest, expectedProjectionSha256: string) {
  if (!/^[a-f0-9]{64}$/.test(expectedProjectionSha256)) throw new Error('A trusted BTC depth projection hash is required');
  const report = extractBtcArchiveDepth(root, structuredClone(request));
  if (report.sha256 !== expectedProjectionSha256) throw new Error('Retained archive did not reproduce the trusted BTC depth projection');
  if (report.observations.length === 0) throw new Error('BTC depth projection has no validated observations');
  return { report, observationBytes: Buffer.from(canonicalJson(report.observations), 'utf8') };
}

export async function reconstructBtcInputsWithProvenance(
  inputs: Omit<PreflightInput, 'candleBytes' | 'candlesObservedAtMs' | 'observationBytes'>,
  candles: Parameters<typeof reconstructBtcInputsWithCandleBundle>[1],
  depth: { archiveRoot: string; request: BtcDepthRequest; expectedProjectionSha256: string },
) {
  const { report, observationBytes } = verifyBtcDepthProjection(depth.archiveRoot, depth.request, depth.expectedProjectionSha256);
  const verified = await reconstructBtcInputsWithCandleBundle({ ...inputs, observationBytes }, candles);
  const preflight = preflightBtcInputs(verified.inputs), mapped = preflight.mapped;
  const { request } = report;
  if (mapped && (request.fromMs !== mapped.window.fromMs || request.toMs !== mapped.window.toMs ||
      request.priceDecimals !== mapped.market.priceDecimals || request.sizeDecimals !== mapped.market.sizeDecimals ||
      request.levels < mapped.config.maxDepthLevels ||
      (request.hourlyWindows && (request.hourlyWindows.markLookbackMs < mapped.config.maxQuoteAgeMs ||
        request.hourlyWindows.attemptWindowMs < mapped.config.attemptWindowMs)))) {
    throw new Error('BTC depth projection bounds, captured precision or projection windows do not match preflight');
  }
  return { ...verified, preflight, depth: { sha256: report.sha256, archiveAuditSha256: report.archiveAuditSha256,
    observations: report.observations.length, coverageQualified: report.coverageQualified } };
}

export async function preflightBtcInputsWithProvenance(
  ...args: Parameters<typeof reconstructBtcInputsWithProvenance>
) {
  const { candles, depth, preflight } = await reconstructBtcInputsWithProvenance(...args);
  return { candles, depth, preflight };
}
