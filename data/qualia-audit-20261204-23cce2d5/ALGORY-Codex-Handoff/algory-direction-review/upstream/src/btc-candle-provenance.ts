/** Verify a sealed screening bundle from the retained bytes and a separately trusted manifest hash. */
import { createHash } from 'node:crypto';
import { canonicalJson } from './archive-audit';
import { BUCKET_MS, CANDLE_BUNDLE_VERSION, collectCandles, MAX_BODY_BYTES, MAX_REQUESTS, planPages } from './lighter-candles';
import { strictJsonParse } from './paper-release-manifest';
import { preflightBtcInputs, type PreflightInput } from './btc-preflight-binding';

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export async function verifyBtcCandleBundle(input: {
  expectedManifestSha256: string;
  manifestBytes: Uint8Array;
  candleBytes: Uint8Array;
  /** Retained response bodies in planned page order. */
  pages: readonly Uint8Array[];
  verifiedAtMs: number;
}) {
  const manifestSha256 = input.expectedManifestSha256;
  if (!/^[a-f0-9]{64}$/.test(manifestSha256) || input.manifestBytes.byteLength > MAX_BODY_BYTES ||
      sha256(input.manifestBytes) !== manifestSha256) throw new Error('Candle manifest anchor mismatch');
  if (!Number.isSafeInteger(input.verifiedAtMs) || input.pages.length > MAX_REQUESTS ||
      input.pages.some(page => !page.byteLength || page.byteLength > MAX_BODY_BYTES) ||
      input.candleBytes.byteLength > 8 * MAX_BODY_BYTES) throw new Error('Invalid candle evidence bounds');
  const manifest = strictJsonParse(input.manifestBytes) as {
    version: string; status: string; allExpectedPresent: boolean;
    range: { fromMs: number; toMs: number }; collectedAtUtc: string; bundleSha256: string;
  };
  if (manifest?.version !== CANDLE_BUNDLE_VERSION || manifest.status !== 'sealed' ||
      manifest.allExpectedPresent !== true) throw new Error('A sealed contiguous candle bundle is required');
  const observedAt = Date.parse(manifest.collectedAtUtc);
  if (!Number.isSafeInteger(observedAt) || new Date(observedAt).toISOString() !== manifest.collectedAtUtc ||
      observedAt > input.verifiedAtMs) throw new Error('Invalid candle collection time');
  const { fromMs, toMs } = manifest.range;
  const plan = planPages(fromMs, toMs, observedAt);
  if (plan.length !== input.pages.length) throw new Error('Candle page count differs from the fixed query plan');
  // Give the existing collector immutable local responses and a fixed clock. Its query,
  // pagination, boundary/deduplication and normalization rules are shared byte for byte.
  const pages = input.pages.map(page => Buffer.from(page));
  const candleSha256 = sha256(input.candleBytes);
  let cursor = 0;
  const request: typeof fetch = Object.assign(async (requested: string | URL | Request) => {
    const page = plan[cursor];
    if (String(requested) !== page?.url) throw new Error('Unexpected candle query during reconstruction');
    return new Response(pages[cursor++], { status: 200 });
  }, { preconnect: () => {} });
  const derived = await collectCandles({ fromMs, toMs, request, now: () => observedAt, sleep: async () => {} });
  if (derived.klines?.length !== (toMs - fromMs) / BUCKET_MS ||
      canonicalJson(derived.manifest) !== canonicalJson(manifest)) throw new Error('Retained pages do not reproduce the candle manifest');
  if (sha256(JSON.stringify(derived.klines)) !== candleSha256) throw new Error('Normalized candle bytes do not match the retained pages');
  return { status: 'verified-screening-bundle' as const, manifestSha256,
    bundleSha256: manifest.bundleSha256, candleSha256, candlesObservedAtMs: observedAt,
    fromMs, toMs, pages: cursor, candles: derived.klines.length };
}

/** Reconstruct an owned evaluator-input envelope from the verified candle bytes. */
export async function reconstructBtcInputsWithCandleBundle(
  input: Omit<PreflightInput, 'candleBytes' | 'candlesObservedAtMs'>,
  evidence: Omit<Parameters<typeof verifyBtcCandleBundle>[0], 'verifiedAtMs'>,
) {
  const snapshot = structuredClone(input);
  const candleBytes = Uint8Array.from(evidence.candleBytes);
  const candles = await verifyBtcCandleBundle({ ...evidence, candleBytes, verifiedAtMs: Date.parse(snapshot.now) });
  return { candles, inputs: { ...snapshot, candleBytes, candlesObservedAtMs: candles.candlesObservedAtMs } };
}

/** Pass the same verified candle bytes and anchored observation time into structural preflight. */
export async function preflightBtcInputsWithCandleBundle(
  input: Parameters<typeof reconstructBtcInputsWithCandleBundle>[0],
  evidence: Parameters<typeof reconstructBtcInputsWithCandleBundle>[1],
) {
  const { candles, inputs } = await reconstructBtcInputsWithCandleBundle(input, evidence);
  return { candles, preflight: preflightBtcInputs(inputs) };
}
