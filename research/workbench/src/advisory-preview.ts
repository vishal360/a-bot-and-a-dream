/** Both offline roles consume data only. There is no provider, tool callback or execution lane. */
import { canonicalHash, HEX64 } from './ids';

export const offlineCostCap = Object.freeze({ maximumCalls: 0, maximumInputTokens: 0, maximumOutputTokens: 0, maximumCostMicros: '0' });
export const previewAuthority = Object.freeze({ previewOnly: true, backtestAuthorized: false, riskChangesAuthorized: false,
  ordersAuthorized: false, paperAuthorized: false, releaseAuthorized: false });

export function advisoryPreview<P extends object, R extends object>(packet: P, response: R) {
  const input = { ...packet, costCap: offlineCostCap, authority: previewAuthority };
  const output = { ...response, packetSha256: canonicalHash(input), authority: previewAuthority };
  return { packet: input, response: output, responseSha256: canonicalHash(output) };
}

/** Replay compares the entire output, including the pin of its newly reconstructed input. */
export function verifyPreviewDigest(preview: { responseSha256: string }, expected: string | undefined) {
  if (expected !== undefined && (!HEX64.test(expected) || preview.responseSha256 !== expected)) {
    throw new Error('Preview differs from the expected response digest');
  }
}
