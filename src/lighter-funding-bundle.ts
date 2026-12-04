import { createHash } from 'node:crypto';
import { lighterHosts } from './lighter';
import { strictJsonParse } from './paper-release-manifest';
import { FUNDING_HOUR_SECONDS, replayFundingDigest, validateFundingHistory, type ReplayFundingHistory } from './replay-funding';
import { publicFundingRows } from '../scripts/lighter-funding-evidence';

export const FUNDING_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export type FundingHistoryRequest = { marketId: number; symbol: string; from: number; to: number };

export function publicFundingEndpoint({ marketId, symbol, from, to }: FundingHistoryRequest) {
  if (![marketId, from, to].every(n => Number.isSafeInteger(n) && n >= 0) || to < from || to > 8.64e12 || to - from > 30 * 86400 ||
      typeof symbol !== 'string' || !/^[A-Za-z0-9._/-]{1,80}$/.test(symbol)) {
    throw new Error('Invalid market, symbol or bounded timestamps');
  }
  const hour = FUNDING_HOUR_SECONDS;
  const startTimestamp = Math.max(0, Math.ceil(from / hour) * hour - hour), endTimestamp = Math.floor(to / hour) * hour + hour;
  const endpoint = new URL('/api/v1/fundings', lighterHosts.mainnet);
  endpoint.search = new URLSearchParams({ market_id: String(marketId), resolution: '1h', start_timestamp: String(startTimestamp), end_timestamp: String(endTimestamp), count_back: '0' }).toString();
  return { endpoint: endpoint.toString(), startTimestamp, endTimestamp };
}

export function describePublicFundingBundle(request: FundingHistoryRequest, observedAt: number, responseBytes: Uint8Array) {
  if (!(responseBytes instanceof Uint8Array) || responseBytes.length > FUNDING_RESPONSE_MAX_BYTES) throw new Error('History response exceeds 2MiB or is unreadable');
  const { marketId, symbol, from, to } = request;
  const { endpoint } = publicFundingEndpoint(request);
  const rows = publicFundingRows(strictJsonParse(responseBytes)).filter(row => row.timestamp >= from && row.timestamp <= to)
    .map(({ timestamp, value, direction }) => ({ timestamp, value, direction })).sort((a, b) => a.timestamp - b.timestamp);
  const payload = { version: 1 as const, market: { marketId, symbol }, from, to, observedAt, resolution: '1h' as const, source: endpoint, rows };
  const history: ReplayFundingHistory = { ...payload, sourceDigest: replayFundingDigest(payload) };
  validateFundingHistory(history, { market_id: marketId, symbol }, from, to);
  const encode = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  const historyBytes = encode(history);
  const manifest = { schema: 'algory-lighter-public-funding-bundle-v1', request: { marketId, symbol, from, to }, observedAt, source: endpoint,
    responseSha256: sha256(responseBytes), responseBytes: responseBytes.length, historySha256: sha256(historyBytes), sourceDigest: history.sourceDigest,
    rows: rows.length, settlementVerified: false } as const;
  const manifestBytes = encode(manifest);
  return { manifest, manifestBytes, manifestSha256: sha256(manifestBytes), history, historyBytes };
}

export function verifyPublicFundingBundle(manifestBytes: Uint8Array, expectedManifestSha256: string, responseBytes: Uint8Array, historyBytes: Uint8Array) {
  if (!(manifestBytes instanceof Uint8Array) || manifestBytes.length > 8 * 1024 || !/^[a-f0-9]{64}$/.test(expectedManifestSha256) || sha256(manifestBytes) !== expectedManifestSha256) {
    throw new Error('Public funding manifest differs from the pinned digest');
  }
  if (!(historyBytes instanceof Uint8Array) || historyBytes.length > 256 * 1024) throw new Error('Funding history bytes exceed the verifier bound');
  const manifest = strictJsonParse(manifestBytes) as { schema?: unknown; request?: FundingHistoryRequest; observedAt?: number; responseSha256?: string } | null;
  if (manifest?.schema !== 'algory-lighter-public-funding-bundle-v1' || !manifest.request || typeof manifest.observedAt !== 'number') throw new Error('Invalid public funding manifest');
  if (!(responseBytes instanceof Uint8Array) || responseBytes.length > FUNDING_RESPONSE_MAX_BYTES || sha256(responseBytes) !== manifest.responseSha256) throw new Error('Public funding response differs from the manifest');
  const verified = describePublicFundingBundle(manifest.request, manifest.observedAt, responseBytes);
  if (verified.manifestSha256 !== expectedManifestSha256 || !verified.historyBytes.equals(historyBytes)) throw new Error('Public funding bytes do not reproduce the pinned bundle');
  return verified;
}
