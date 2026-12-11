/** Link rederived market evidence to a registered, reproducible input snapshot. */
import { createHash } from 'node:crypto';
import { canonicalEvaluatorJson } from './btc-execution-evaluator';
import { reconstructBtcInputsWithProvenance } from './btc-depth-provenance';
import { describeBtcInputSnapshot, verifyBtcInputSnapshot } from './btc-input-snapshot';
import { units } from './paper-math';
import { strictJsonParse } from './paper-release-manifest';
import { verifyPublicFundingBundle } from './lighter-funding-bundle';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const verifiedVenueMarkLineage = new WeakSet<object>();
type Metadata = { bytes: Uint8Array; expectedSha256: string };
type FundingBundle = { manifestBytes: Uint8Array; expectedManifestSha256: string; responseBytes: Uint8Array };
type Sources = [...Parameters<typeof reconstructBtcInputsWithProvenance>, marketMetadata: Metadata, fundingBundle?: FundingBundle];
type Registration = Parameters<typeof describeBtcInputSnapshot>[1];
type Reconstruction = Awaited<ReturnType<typeof reconstructBtcInputsWithProvenance>>;

export function hasVerifiedBtcVenueMarkLineage(snapshot: object) {
  return verifiedVenueMarkLineage.has(snapshot);
}

export function verifyRecordedBtcMarketMetadata({ bytes, expectedSha256 }: Metadata) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 4 * 1024 * 1024 || !hex.test(expectedSha256) || digest(bytes) !== expectedSha256) {
    throw new Error('Recorded BTC market metadata did not match its pinned digest');
  }
  const raw = strictJsonParse(bytes) as { code?: unknown; order_book_details?: unknown[] } | null;
  const rows = raw?.code === 200 && Array.isArray(raw.order_book_details)
    ? raw.order_book_details.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && (row as Record<string, unknown>).market_id === 1) : [];
  const row = rows[0];
  const precision = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 8;
  const priceDecimals = row?.price_decimals, sizeDecimals = row?.size_decimals, quoteDecimals = row?.supported_quote_decimals;
  const minBaseAmount = row?.min_base_amount, minQuoteAmount = row?.min_quote_amount;
  if (rows.length !== 1 || row.symbol !== 'BTC' || row.market_type !== 'perp' || row.status !== 'active' ||
      !precision(priceDecimals) || !precision(sizeDecimals) || !precision(quoteDecimals) ||
      priceDecimals !== row.supported_price_decimals || sizeDecimals !== row.supported_size_decimals ||
      typeof minBaseAmount !== 'string' || typeof minQuoteAmount !== 'string' ||
      units(minBaseAmount, sizeDecimals) <= 0n || units(minQuoteAmount, quoteDecimals) <= 0n) {
    throw new Error('Expected one active Lighter BTC perpetual market 1 with declared precision and minimums');
  }
  return { sha256: expectedSha256, priceDecimals, sizeDecimals, quoteDecimals, minBaseAmount, minQuoteAmount } as const;
}

function lineageFor(raw: Reconstruction, metadata: ReturnType<typeof verifyRecordedBtcMarketMetadata>, funding: FundingBundle | undefined,
  registration: Registration, snapshotSha256: string) {
  if (!raw.inputs.currentEngine.sources.some(source => source.file === 'src/btc-input-lineage.ts')) {
    throw new Error('Frozen engine does not include the BTC lineage source closure');
  }
  if (raw.archive) {
    const required = ['src/btc-depth-provenance.ts', 'src/btc-holdout-archive.ts', 'src/btc-archive-continuity.ts', 'src/archive-audit.ts'];
    const missing = required.find(file => !raw.inputs.currentEngine.sources.some(source => source.file === file));
    if (missing) throw new Error(`Frozen engine does not include the BTC archive source ${missing}`);
  }
  const market = raw.preflight.mapped?.market;
  if (!market || market.priceDecimals !== metadata.priceDecimals || market.sizeDecimals !== metadata.sizeDecimals || metadata.quoteDecimals !== 6 ||
      units(market.minBaseAmount, metadata.sizeDecimals) !== units(metadata.minBaseAmount, metadata.sizeDecimals) ||
      units(market.minQuoteAmount, 6) !== units(metadata.minQuoteAmount, 6)) {
    throw new Error('Recorded BTC market metadata does not match the preflight precision and minimum size or quote');
  }
  if (raw.preflight.mapped?.planSha256 && !funding) throw new Error('The committed BTC plan requires a pinned public funding bundle in the input lineage');
  const verifiedFunding = funding ? verifyPublicFundingBundle(funding.manifestBytes, funding.expectedManifestSha256, funding.responseBytes, raw.inputs.fundingBytes) : null;
  if (verifiedFunding && (verifiedFunding.manifest.request.marketId !== 1 || verifiedFunding.manifest.request.symbol !== 'BTC')) throw new Error('Funding bundle must identify BTC market 1');
  const body = { schema: 'algory-btc-input-lineage-v1', registrationId: registration.id, snapshotSha256,
    candles: { rawPageManifestSha256: raw.candles.manifestSha256, bundleSha256: raw.candles.bundleSha256, normalizedSha256: raw.candles.candleSha256 },
    depth: { projectionSha256: raw.depth.sha256, archiveAuditSha256: raw.depth.archiveAuditSha256,
      ...(raw.archive && { holdoutArchiveSha256: raw.archive.sha256 }) },
    ...(raw.venueMarks && { venueMarks: { projectionSha256: raw.venueMarks.sha256, archiveSha256: raw.venueMarks.archiveSha256,
      indexSha256: raw.venueMarks.indexSha256, policy: raw.venueMarks.grid.policy } }),
    marketMetadata: metadata,
    ...(verifiedFunding ? { funding: { manifestSha256: verifiedFunding.manifestSha256, responseSha256: verifiedFunding.manifest.responseSha256,
      historySha256: verifiedFunding.manifest.historySha256, sourceDigest: verifiedFunding.history.sourceDigest } } : {}),
    scope: { executionCoverageQualified: false, fundingSettlementVerified: false, priorAccessVerified: false, scoringAuthorized: false } } as const;
  const lineageBytes = new TextEncoder().encode(`${canonicalEvaluatorJson(body)}\n`);
  return { lineageBytes, lineageSha256: digest(lineageBytes) };
}

export async function describeBtcInputLineage(sources: Sources, registration: Registration) {
  const fixed = { ...registration };
  const [inputs, candles, depth, venue, funding] = sources;
  const metadata = verifyRecordedBtcMarketMetadata(venue);
  const raw = await reconstructBtcInputsWithProvenance(inputs, candles, depth);
  const snapshot = describeBtcInputSnapshot(raw.inputs, fixed);
  return { ...lineageFor(raw, metadata, funding, fixed, snapshot.manifestSha256), snapshot };
}

export async function verifyBtcInputLineage(sources: Sources, registration: Registration, retained: {
  lineageBytes: Uint8Array; lineageSha256: string; snapshotBytes: Uint8Array; snapshotSha256: string;
}) {
  if (!(retained.lineageBytes instanceof Uint8Array) || retained.lineageBytes.length > 16 * 1024 ||
      typeof retained.lineageSha256 !== 'string' || !hex.test(retained.lineageSha256) || digest(retained.lineageBytes) !== retained.lineageSha256) {
    throw new Error('BTC input lineage does not match its pinned digest');
  }
  const pinnedLineage = retained.lineageSha256, pinnedSnapshot = retained.snapshotSha256;
  const fixed = { ...registration };
  if (!(retained.snapshotBytes instanceof Uint8Array) || retained.snapshotBytes.length > 16 * 1024) throw new Error('Invalid retained BTC input snapshot');
  const snapshotBytes = new Uint8Array(retained.snapshotBytes);
  const [inputs, candles, depth, venue, funding] = sources;
  const metadata = verifyRecordedBtcMarketMetadata(venue);
  const raw = await reconstructBtcInputsWithProvenance(inputs, candles, depth);
  if (lineageFor(raw, metadata, funding, fixed, pinnedSnapshot).lineageSha256 !== pinnedLineage) throw new Error('Raw BTC sources do not reproduce the pinned input lineage');
  const verified = { ...verifyBtcInputSnapshot(raw.inputs, fixed, snapshotBytes, pinnedSnapshot), lineageSha256: pinnedLineage,
    archiveCaptures: raw.archive?.members.map(({ capture }) => capture) ?? null };
  if (raw.venueMarks) verifiedVenueMarkLineage.add(verified);
  return verified;
}
