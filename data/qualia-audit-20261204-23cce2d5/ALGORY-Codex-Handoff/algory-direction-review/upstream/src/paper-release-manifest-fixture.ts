import { configId } from './promotion';
import { BTC_EXECUTION_EVALUATOR_VERSION } from './btc-execution-evaluator';
import { canonicalBytes, limitsDigest, sha256Hex, PAPER_RELEASE_FEE, PINNED_SCHEMAS, RELEASE_MANIFEST_SCHEMA, type EvidenceEntry, type EvidenceKind, type FactValue, type ReleaseManifest } from './paper-release-manifest';

/**
 * SYNTHETIC structural fixture for the BTC paper release manifest verifier.
 * Every evidence document uses the pinned `algory.release-fixture.evidence.v1` schema, which
 * the verifier always treats as synthetic, and both manifests have purpose "fixture". The
 * chain therefore can never be eligible, whatever is edited. Values are invented for shape
 * only; they are not measurements, research results or review outcomes.
 */
export const FIXTURE_EVIDENCE_SCHEMA = 'algory.release-fixture.evidence.v1';
export const FIXTURE_NOTICE = 'SYNTHETIC STRUCTURAL FIXTURE - invented values, not evidence, never release-eligible';
export const FIXTURE_NOW = Object.freeze({ genesis: '2026-02-20T00:00:00.000Z', next: '2026-03-25T00:00:00.000Z' });

/** Fact placeholders resolved by the assembler once the referenced documents are hashed. `@releaseId` and
 *  `@limitsSha256` bind a review to the header it reviewed. */
export const SHA_OF = (kind: EvidenceKind) => `@sha:${kind}`;
export const SHAS_OF = (kind: EvidenceKind | 'non-review') => `@shas:${kind}`;
export type SpecEntry = { id: string; kind: EvidenceKind; file: string; facts: Record<string, FactValue> };
export type ReleaseSpec = {
  header: Omit<ReleaseManifest, 'bindings' | 'evidence' | 'market'> & { market: Omit<ReleaseManifest['market'], 'metadataSha256'> };
  entries: SpecEntry[];
};
export type Encoder = (entry: SpecEntry) => { schema: string; document: Record<string, unknown>; locators: Record<string, string> };
export type AssembledRelease = { manifest: ReleaseManifest; manifestBytes: Uint8Array; manifestSha256: string; evidence: Record<string, Uint8Array> };

/** Fixture encoding: pinned schema, pinned locators, always-synthetic document. */
export const fixtureEncoder: Encoder = entry => {
  const pinned = PINNED_SCHEMAS[FIXTURE_EVIDENCE_SCHEMA];
  const { synthetic, ...facts } = entry.facts;
  return { schema: FIXTURE_EVIDENCE_SCHEMA, document: { schema: FIXTURE_EVIDENCE_SCHEMA, notice: FIXTURE_NOTICE, kind: entry.kind, synthetic, facts },
    locators: Object.fromEntries(Object.keys(entry.facts).map(k => [k, pinned.locator(k)!])) };
};

const ORDER: EvidenceKind[] = ['market-metadata', 'protocol', 'input', 'evaluation', 'parity', 'forward', 'review'];
/**
 * Authoring helper only: serializes documents, computes digests, fills bindings and writes the
 * canonical manifest bytes. It signs nothing, attests nothing and grants nothing; its output
 * must still pass verifyPaperReleaseManifest and the external prerequisites.
 */
export function assembleReleaseCandidate(spec: ReleaseSpec, encode: Encoder = fixtureEncoder): AssembledRelease {
  const evidence: Record<string, Uint8Array> = {}, entries: EvidenceEntry[] = [];
  const shaByKind = (kind: string) => entries.filter(e => kind === 'non-review' ? e.kind !== 'review' : e.kind === kind).map(e => e.sha256).sort();
  const resolve = (v: FactValue): FactValue => {
    if (typeof v !== 'string') return v;
    if (v.startsWith('@sha:')) { const s = shaByKind(v.slice(5)); if (s.length !== 1) throw new Error(`${v} must name exactly one hashed document`); return s[0]; }
    if (v.startsWith('@shas:')) return shaByKind(v.slice(6));
    if (v === '@releaseId') return spec.header.releaseId;
    if (v === '@limitsSha256') return limitsDigest(spec.header.limits);
    return v;
  };
  for (const kind of ORDER) for (const entry of spec.entries.filter(e => e.kind === kind)) {
    const facts = Object.fromEntries(Object.entries(entry.facts).map(([k, v]) => [k, resolve(v)]));
    const encoded = encode({ ...entry, facts }), bytes = canonicalBytes(encoded.document);
    if (evidence[entry.file] && sha256Hex(evidence[entry.file]) !== sha256Hex(bytes)) throw new Error(`file ${entry.file} reused for different bytes`);
    evidence[entry.file] = bytes;
    entries.push({ id: entry.id, kind, schema: encoded.schema, file: entry.file, sha256: sha256Hex(bytes), bytes: bytes.byteLength, locators: encoded.locators, facts });
  }
  const single = (kind: EvidenceKind) => shaByKind(kind)[0] ?? '';
  const manifest: ReleaseManifest = {
    ...spec.header, schema: RELEASE_MANIFEST_SCHEMA, market: { ...spec.header.market, metadataSha256: single('market-metadata') },
    bindings: { protocolSha256: single('protocol'), inputSha256s: shaByKind('input'), evaluationSha256: single('evaluation'), paritySha256: single('parity'), forwardSha256: single('forward'), reviewSha256s: shaByKind('review') },
    evidence: spec.entries.map(s => entries.find(e => e.id === s.id)!),
  };
  const manifestBytes = canonicalBytes(manifest);
  return { manifest, manifestBytes, manifestSha256: sha256Hex(manifestBytes), evidence };
}

const fx = (label: string) => sha256Hex(`algory release fixture: ${label}`);
const PARAMS = { lookback: 20, stopPct: 0.01 };
const COMMON = (producedAt: string) => ({ marketId: 1, symbol: 'BTC', synthetic: true, producedAt });
const FEE = { feeTier: PAPER_RELEASE_FEE.feeTier, feeScheduleVersion: PAPER_RELEASE_FEE.scheduleVersion, feeTakerBps: PAPER_RELEASE_FEE.takerBps };
const forwardFacts = (from: string, to: string, producedAt: string, effectiveObservations: number) => ({
  ...COMMON(producedAt), ...FEE, candidateArtifactSha256: fx('candidate artifact'), configId: configId('breakout-v1', PARAMS), simulatorVersion: BTC_EXECUTION_EVALUATOR_VERSION, from, to, effectiveObservations,
  unexplainedReconciliations: 0, riskBreaches: 0, unknownOrders: 0, fundingSourceDigest: '',
  maxObservedOrderNotionalMicros: '1200000000', maxObservedGrossNotionalMicros: '3500000000', maxObservedOrdersPerHour: 5, maxObservedLeverage: 3, verdict: 'pass', releaseEligible: false,
});
const measuredFrom = (f: ReturnType<typeof forwardFacts>, evidenceId: string) => ({ evidenceId, from: f.from, to: f.to, effectiveObservations: f.effectiveObservations,
  maxObservedOrderNotionalMicros: f.maxObservedOrderNotionalMicros, maxObservedGrossNotionalMicros: f.maxObservedGrossNotionalMicros, maxObservedOrdersPerHour: f.maxObservedOrdersPerHour, maxObservedLeverage: f.maxObservedLeverage });

/** Plain specs for a two-release synthetic chain; `next` points at `genesis` once assembled. */
export function fixtureReleaseSpecs(): { genesis: ReleaseSpec; next: (genesisSha256: string) => ReleaseSpec } {
  const candidate = { strategyId: 'breakout-v1', params: { ...PARAMS }, configId: configId('breakout-v1', PARAMS), artifactSha256: fx('candidate artifact'),
    sourceRevision: '6a316bb0a55b9a1f56da9b5884867fe9ea141ce6', buildSha256: fx('build'), dependencyLockSha256: fx('bun.lock'), simulatorVersion: BTC_EXECUTION_EVALUATOR_VERSION };
  const base = {
    purpose: 'fixture' as const, scope: { mode: 'paper', account: 'paper-mainnet', liveExecution: false, venueOrders: false, programmaticActivation: false } as const,
    market: { venue: 'lighter', network: 'mainnet', marketId: 1, symbol: 'BTC', marketType: 'perp', sizeDecimals: 5, priceDecimals: 2 } as const, candidate,
    limits: { maxOrderNotionalMicros: '1000000000', maxGrossNotionalMicros: '3000000000', maxDailyLossMicros: '100000000', maxLeverage: 3, maxOrdersPerHour: 4 },
  };
  const shared: SpecEntry[] = [
    { id: 'protocol', kind: 'protocol', file: 'protocol.json', facts: { ...COMMON('2026-01-01T12:00:00.000Z'), ...FEE } },
    { id: 'input-2025h2', kind: 'input', file: 'input-2025h2.json', facts: { ...COMMON('2026-01-02T00:00:00.000Z'), from: '2025-07-01T00:00:00.000Z', to: '2025-12-31T00:00:00.000Z' } },
    { id: 'evaluation', kind: 'evaluation', file: 'evaluation.json', facts: { ...COMMON('2026-01-05T00:00:00.000Z'), ...FEE, candidateArtifactSha256: candidate.artifactSha256, configId: candidate.configId, simulatorVersion: BTC_EXECUTION_EVALUATOR_VERSION,
      protocolSha256: SHA_OF('protocol'), inputSha256s: SHAS_OF('input'), fundingSourceDigest: fx('evaluation funding history'), verdict: 'pass', failureCount: 0, releaseEligible: false } },
    { id: 'parity', kind: 'parity', file: 'parity.json', facts: { ...COMMON('2026-01-06T00:00:00.000Z'), candidateArtifactSha256: candidate.artifactSha256, configId: candidate.configId, status: 'exact-match', unexplained: 0, unknown: 0, releaseEligible: false } },
  ];
  const metadata = (id: string, producedAt: string): SpecEntry => ({ id, kind: 'market-metadata', file: `${id}.json`, facts: { ...COMMON(producedAt), marketType: 'perp', sizeDecimals: 5, priceDecimals: 2 } });
  const review = (id: string, producedAt: string): SpecEntry => ({ id, kind: 'review', file: `${id}.json`, facts: { ...COMMON(producedAt), candidateArtifactSha256: candidate.artifactSha256,
    releaseId: '@releaseId', limitsSha256: '@limitsSha256', reviewer: 'fixture-reviewer-a', reviewedEvidenceSha256s: SHAS_OF('non-review'), verdict: 'no-objection', openFindings: 0, releaseEligible: false } });
  const funding = (to: string, label: string) => ({ model: 'lighter-hourly-history', resolution: '1h', sourceDigest: fx(label), evaluationSourceDigest: fx('evaluation funding history'),
    coverageFrom: '2026-01-07T00:00:00.000Z', coverageTo: to, scope: 'paper-hourly-settlement' } as const);
  const f1 = { ...forwardFacts('2026-01-07T00:00:00.000Z', '2026-02-14T00:00:00.000Z', '2026-02-14T06:00:00.000Z', 42), fundingSourceDigest: fx('forward funding r1') };
  const f2 = { ...forwardFacts('2026-02-15T00:00:00.000Z', '2026-03-20T00:00:00.000Z', '2026-03-20T06:00:00.000Z', 37), fundingSourceDigest: fx('forward funding r2') };
  const genesis: ReleaseSpec = {
    header: { ...base, schema: RELEASE_MANIFEST_SCHEMA, releaseId: 'btc-paper-fixture-r1', sequence: 1,
      costs: { fee: PAPER_RELEASE_FEE, funding: funding('2026-02-14T00:00:00.000Z', 'forward funding r1') },
      measured: measuredFrom(f1, 'forward-r1'), validity: { issuedAt: '2026-02-16T00:00:00.000Z', expiresAt: '2026-03-01T00:00:00.000Z' }, previous: null },
    entries: [metadata('market-metadata-r1', '2026-02-15T00:00:00.000Z'), ...structuredClone(shared), { id: 'forward-r1', kind: 'forward', file: 'forward-r1.json', facts: f1 }, review('review-r1', '2026-02-15T00:00:00.000Z')],
  };
  const next = (genesisSha256: string): ReleaseSpec => ({
    header: { ...base, schema: RELEASE_MANIFEST_SCHEMA, releaseId: 'btc-paper-fixture-r2', sequence: 2,
      costs: { fee: PAPER_RELEASE_FEE, funding: funding('2026-03-20T00:00:00.000Z', 'forward funding r2') },
      measured: measuredFrom(f2, 'forward-r2'), validity: { issuedAt: '2026-03-22T00:00:00.000Z', expiresAt: '2026-04-04T00:00:00.000Z' },
      previous: { releaseId: 'btc-paper-fixture-r1', sequence: 1, manifestSha256: genesisSha256 } },
    entries: [metadata('market-metadata-r2', '2026-03-21T00:00:00.000Z'), ...structuredClone(shared), { id: 'forward-r2', kind: 'forward', file: 'forward-r2.json', facts: f2 }, review('review-r2', '2026-03-21T00:00:00.000Z')],
  });
  return { genesis, next };
}

/** The synthetic chain, assembled. Both manifests always verify as blocked. */
export function syntheticReleaseChain(encode: Encoder = fixtureEncoder, adjust: (spec: ReleaseSpec) => void = () => {}) {
  const specs = fixtureReleaseSpecs();
  const genesisSpec = specs.genesis; adjust(genesisSpec);
  const genesis = assembleReleaseCandidate(genesisSpec, encode);
  const nextSpec = specs.next(genesis.manifestSha256); adjust(nextSpec);
  const next = assembleReleaseCandidate(nextSpec, encode);
  return { genesis, next, now: { ...FIXTURE_NOW } };
}
