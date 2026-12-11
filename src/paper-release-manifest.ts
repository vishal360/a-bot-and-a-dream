import { createHash } from 'node:crypto';
import { canonicalParams, configId } from './promotion';
import { BTC_EXECUTION_EVALUATOR_VERSION } from './btc-execution-evaluator';
import { policyDefaults } from './operations';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_STANDARD_IOC_TIER } from './lighter-fee-schedule';

/**
 * OFFLINE BTC paper release qualification manifest and strict verifier.
 *
 * A manifest is an approval CANDIDATE, never an approval. The verifier is pure: it gets exact
 * bytes plus an explicit `now`, and returns read-only review facts or blocked reasons. It has
 * no issuer, signature, attestation, network, clock, database, order control or activation
 * path. Hashes prove that supplied bytes are unchanged, not that their claims are true; the
 * remaining trust steps are listed as explicit external prerequisites in every result.
 */
export const RELEASE_MANIFEST_SCHEMA = 'algory.btc-paper-release.manifest.v1';
export const RELEASE_REVIEW_SCHEMA = 'algory.btc-paper-release.review.v1';
const DAY = 86400000, MiB = 1024 * 1024;
export const RELEASE_POLICY = Object.freeze({
  version: 1, minForwardDays: 30, minEffectiveObservations: 30, maxEvidenceAgeDays: 7, maxValidityDays: 14, maxForwardAgeAtUseDays: 21, maxMetadataAgeDays: 7,
  maxManifestBytes: 256 * 1024, maxEvidenceBytes: 16 * MiB, maxTotalEvidenceBytes: 64 * MiB, maxEvidenceEntries: 64, maxLeverage: 20,
  // Application ceilings from the existing paper risk defaults (src/operations.ts policyDefaults).
  maxOrderNotionalMicros: (BigInt(policyDefaults.maxOrderNotional) * 1000000n).toString(),
  maxGrossNotionalMicros: (BigInt(policyDefaults.maxGrossNotional) * 1000000n).toString(),
  maxDailyLossMicros: (BigInt(policyDefaults.dailyLoss) * 1000000n).toString(),
  maxJsonDepth: 64,
});
export const PAPER_RELEASE_FEE = Object.freeze({
  model: 'flat-taker-bps',
  scope: 'paper-simulated-taker-ioc',
  orderPath: LIGHTER_FEE_SCHEDULE.orderPath,
  scheduleVersion: LIGHTER_FEE_SCHEDULE.version,
  feeTier: LIGHTER_STANDARD_IOC_TIER.id,
  makerBps: LIGHTER_STANDARD_IOC_TIER.makerBps,
  takerBps: LIGHTER_STANDARD_IOC_TIER.takerBps,
  venueTakerDelayMs: LIGHTER_STANDARD_IOC_TIER.venueTakerDelayMs,
} as const);
/** Trust steps this offline verifier cannot perform. Always returned, never marked satisfied. */
export const EXTERNAL_PREREQUISITES = Object.freeze([
  'Authenticity: an access-controlled immutable store or attestation must establish that each evidence file was produced by its declared tool; matching SHA-256 only proves unchanged bytes.',
  'Chain head: the expected previous-release digest (or "none") must come from the authoritative release log, not from the manifest under review.',
  'Reproducibility: rebuild the candidate from sourceRevision with the bound dependency lock and confirm buildSha256 and artifactSha256.',
  'Locator semantics: a reviewer must confirm that every non-pinned JSON Pointer locator selects the producer\'s authoritative field. Whoever controls evidence bytes can fabricate unmarked evidence; only authenticity checks address that.',
  'Reviewer identity and authority must be verified out of band; reviewer reports are bound by digest only.',
  'Current venue rules: re-confirm Lighter BTC market metadata, fee tier and funding semantics on the activation date.',
  'Human capital and risk authorization, then activation only through the existing central paper risk/reservation/executor path. This verifier activates nothing.',
]);

export type EvidenceKind = 'market-metadata' | 'protocol' | 'input' | 'evaluation' | 'parity' | 'forward' | 'review';
export type FactValue = number | string | boolean | string[];
export type EvidenceEntry = { id: string; kind: EvidenceKind; schema: string; file: string; sha256: string; bytes: number; locators: Record<string, string>; facts: Record<string, FactValue> };
export type ReleaseManifest = {
  schema: typeof RELEASE_MANIFEST_SCHEMA; purpose: 'candidate' | 'fixture'; releaseId: string; sequence: number;
  scope: { mode: 'paper'; account: 'paper-mainnet'; liveExecution: false; venueOrders: false; programmaticActivation: false };
  market: { venue: 'lighter'; network: 'mainnet'; marketId: 1; symbol: 'BTC'; marketType: 'perp'; sizeDecimals: number; priceDecimals: number; metadataSha256: string };
  candidate: { strategyId: string; params: Record<string, number>; configId: string; artifactSha256: string; sourceRevision: string; buildSha256: string; dependencyLockSha256: string; simulatorVersion: string };
  bindings: { protocolSha256: string; inputSha256s: string[]; evaluationSha256: string; paritySha256: string; forwardSha256: string; reviewSha256s: string[] };
  costs: {
    fee: typeof PAPER_RELEASE_FEE;
    /** sourceDigest: funding history used by forward paper; evaluationSourceDigest: history used by the evaluation. */
    funding: { model: 'lighter-hourly-history'; resolution: '1h'; sourceDigest: string; evaluationSourceDigest: string; coverageFrom: string; coverageTo: string; scope: 'paper-hourly-settlement' };
  };
  limits: { maxOrderNotionalMicros: string; maxGrossNotionalMicros: string; maxDailyLossMicros: string; maxLeverage: number; maxOrdersPerHour: number };
  measured: { evidenceId: string; from: string; to: string; effectiveObservations: number; maxObservedOrderNotionalMicros: string; maxObservedGrossNotionalMicros: string; maxObservedOrdersPerHour: number; maxObservedLeverage: number };
  validity: { issuedAt: string; expiresAt: string };
  previous: null | { releaseId: string; sequence: number; manifestSha256: string };
  evidence: EvidenceEntry[];
};
export type Blocked = { code: string; path: string; detail: string };
export type ReleaseReview = {
  schema: typeof RELEASE_REVIEW_SCHEMA; policyVersion: number;
  status: 'blocked' | 'prequalified-pending-external-prerequisites';
  structurallyQualified: boolean; manifestSha256: string | null; blocked: Blocked[];
  facts: Record<string, unknown> | null; externalPrerequisites: readonly string[];
  authority: { releaseApproved: false; paperActivation: false; liveExecution: false; orderControl: false; databaseWrites: false };
  scope: string;
};
export type VerifyInput = {
  manifestBytes: Uint8Array; expectedManifestSha256: string; now: string;
  /** Exact evidence bytes keyed by the manifest's `file` names. */
  evidence: Readonly<Record<string, Uint8Array>>;
  previousManifestBytes?: Uint8Array | null;
  /** Pinned head of the authoritative release chain: null when no release exists yet. Never taken from the manifest. */
  expectedChainHead: string | null;
};

// ---------- canonical bytes ----------
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite number');
    if (value === undefined || typeof value === 'function' || typeof value === 'bigint') throw new Error('Unsupported JSON value');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson((value as any)[k])}`).join(',')}}`;
}
export const canonicalBytes = (value: unknown) => new TextEncoder().encode(canonicalJson(value));
export const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

// ---------- strict shape ----------
const HEX = /^[a-f0-9]{64}$/, REV = /^[a-f0-9]{40}$/, ID = /^[a-z0-9][a-z0-9-]{1,63}$/, FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\.json$/;
const SCHEMA = /^[a-z0-9][a-z0-9.-]{2,95}$/, UINT = /^(0|[1-9]\d{0,24})$/, POSITIVE = /^[1-9]\d{0,24}$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const isIso = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && Number.isFinite(Date.parse(v)) && new Date(Date.parse(v)).toISOString() === v;
const isInt = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
type FactType = 'int' | 'str' | 'iso' | 'hex' | 'micros' | 'bool' | 'hexList' | 'configId';
const COMMON = { marketId: 'int', symbol: 'str', synthetic: 'bool', producedAt: 'iso' } as const;
const FEE_FACTS = { feeTier: 'str', feeScheduleVersion: 'str', feeTakerBps: 'int' } as const;
export const KIND_FACTS: Record<EvidenceKind, Record<string, FactType>> = {
  'market-metadata': { ...COMMON, marketType: 'str', sizeDecimals: 'int', priceDecimals: 'int' },
  protocol: { ...COMMON, ...FEE_FACTS },
  input: { ...COMMON, from: 'iso', to: 'iso' },
  evaluation: { ...COMMON, ...FEE_FACTS, candidateArtifactSha256: 'hex', configId: 'configId', simulatorVersion: 'str', protocolSha256: 'hex', inputSha256s: 'hexList', fundingSourceDigest: 'hex', verdict: 'str', failureCount: 'int', releaseEligible: 'bool' },
  parity: { ...COMMON, candidateArtifactSha256: 'hex', configId: 'configId', status: 'str', unexplained: 'int', unknown: 'int', releaseEligible: 'bool' },
  forward: { ...COMMON, ...FEE_FACTS, candidateArtifactSha256: 'hex', configId: 'configId', simulatorVersion: 'str', from: 'iso', to: 'iso', effectiveObservations: 'int', unexplainedReconciliations: 'int', riskBreaches: 'int', unknownOrders: 'int',
    fundingSourceDigest: 'hex', maxObservedOrderNotionalMicros: 'micros', maxObservedGrossNotionalMicros: 'micros', maxObservedOrdersPerHour: 'int', maxObservedLeverage: 'int', verdict: 'str', releaseEligible: 'bool' },
  review: { ...COMMON, candidateArtifactSha256: 'hex', releaseId: 'str', limitsSha256: 'hex', reviewer: 'str', reviewedEvidenceSha256s: 'hexList', verdict: 'str', openFindings: 'int', releaseEligible: 'bool' },
};
const CARDINALITY: Record<EvidenceKind, [number, number]> = { 'market-metadata': [1, 1], protocol: [1, 1], input: [1, 32], evaluation: [1, 1], parity: [1, 1], forward: [1, 1], review: [1, 8] };
const KINDS = Object.keys(KIND_FACTS) as EvidenceKind[];
function factTypeOk(type: FactType, v: unknown) {
  switch (type) {
    case 'int': return isInt(v);
    case 'str': return typeof v === 'string' && v.length >= 1 && v.length <= 128 && !/[\u0000-\u001f]/.test(v);
    case 'iso': return isIso(v);
    case 'hex': return typeof v === 'string' && HEX.test(v);
    case 'micros': return typeof v === 'string' && UINT.test(v);
    case 'bool': return typeof v === 'boolean';
    case 'configId': return typeof v === 'string' && /^[a-z0-9-]{2,60}:[a-f0-9]{8}$/.test(v);
    case 'hexList': return Array.isArray(v) && v.length <= 64 && v.every(x => typeof x === 'string' && HEX.test(x)) && v.every((x, i) => i === 0 || v[i - 1] < x);
  }
}
/**
 * Producer formats the verifier knows. Their locators are fixed here, so a manifest cannot
 * redirect a fact to a convenient field. `null` means the format does not expose the fact.
 * The release fixture schema is ALWAYS synthetic, whatever its bytes say.
 */
export const PINNED_SCHEMAS: Record<string, { kinds: EvidenceKind[]; locator: (fact: string) => string | null; forced: Record<string, FactValue> }> = {
  'algory.release-fixture.evidence.v1': { kinds: KINDS, locator: f => f === 'synthetic' ? '/synthetic' : `/facts/${f}`, forced: { synthetic: true } },
  'algory.paper-parity.fixture-run.v1': { kinds: ['parity'], forced: { synthetic: true }, locator: f => ({ marketId: '/observed/venue/marketId', symbol: '/observed/venue/symbol', status: '/report/status',
    unexplained: '/report/counts/unexplained', unknown: '/report/counts/unknown', releaseEligible: '/report/release/eligible' } as Record<string, string>)[f] ?? null },
  'algory.paper-parity.report.v1': { kinds: ['parity'], forced: {}, locator: f => ({ status: '/status', unexplained: '/counts/unexplained', unknown: '/counts/unknown', releaseEligible: '/release/eligible' } as Record<string, string>)[f] ?? null },
};

class Shape {
  errors: Blocked[] = [];
  err(path: string, detail: string) { this.errors.push({ code: 'shape', path, detail }); return false; }
  obj(v: unknown, path: string, keys: string[]): v is Record<string, any> {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return this.err(path, 'object required');
    for (const k of Object.keys(v)) if (!keys.includes(k)) this.err(`${path}.${k}`, 'unknown field');
    for (const k of keys) if (!(k in (v as object))) this.err(`${path}.${k}`, 'missing field');
    return true;
  }
  is(ok: boolean, path: string, detail: string) { return ok || this.err(path, detail); }
  lit(v: unknown, path: string, value: unknown) { return this.is(v === value, path, `must be ${JSON.stringify(value)}`); }
}
/** Structural validation only. An empty list means the manifest is well-formed, not qualified. */
export function manifestShapeErrors(raw: unknown): Blocked[] {
  const s = new Shape(), m = raw as any;
  if (!s.obj(m, 'manifest', ['schema', 'purpose', 'releaseId', 'sequence', 'scope', 'market', 'candidate', 'bindings', 'costs', 'limits', 'measured', 'validity', 'previous', 'evidence'])) return s.errors;
  s.lit(m.schema, 'schema', RELEASE_MANIFEST_SCHEMA);
  s.is(m.purpose === 'candidate' || m.purpose === 'fixture', 'purpose', 'candidate or fixture required');
  s.is(typeof m.releaseId === 'string' && ID.test(m.releaseId), 'releaseId', 'lowercase id required');
  s.is(isInt(m.sequence, 1, 1000000), 'sequence', 'integer >= 1 required');
  if (s.obj(m.scope, 'scope', ['mode', 'account', 'liveExecution', 'venueOrders', 'programmaticActivation'])) {
    s.lit(m.scope.mode, 'scope.mode', 'paper'); s.lit(m.scope.account, 'scope.account', 'paper-mainnet');
    for (const k of ['liveExecution', 'venueOrders', 'programmaticActivation']) s.lit(m.scope[k], `scope.${k}`, false);
  }
  if (s.obj(m.market, 'market', ['venue', 'network', 'marketId', 'symbol', 'marketType', 'sizeDecimals', 'priceDecimals', 'metadataSha256'])) {
    s.lit(m.market.venue, 'market.venue', 'lighter'); s.lit(m.market.network, 'market.network', 'mainnet');
    s.lit(m.market.marketId, 'market.marketId', 1); s.lit(m.market.symbol, 'market.symbol', 'BTC'); s.lit(m.market.marketType, 'market.marketType', 'perp');
    s.is(isInt(m.market.sizeDecimals, 0, 8), 'market.sizeDecimals', 'integer 0..8'); s.is(isInt(m.market.priceDecimals, 0, 8), 'market.priceDecimals', 'integer 0..8');
    s.is(HEX.test(m.market.metadataSha256 ?? ''), 'market.metadataSha256', 'sha256 hex');
  }
  if (s.obj(m.candidate, 'candidate', ['strategyId', 'params', 'configId', 'artifactSha256', 'sourceRevision', 'buildSha256', 'dependencyLockSha256', 'simulatorVersion'])) {
    const c = m.candidate;
    s.is(typeof c.strategyId === 'string' && /^[a-z0-9-]{2,60}$/.test(c.strategyId), 'candidate.strategyId', 'strategy id required');
    let paramsOk = false;
    try { canonicalParams(c.params); paramsOk = Object.keys(c.params).length <= 32; } catch { /* reported below */ }
    s.is(paramsOk, 'candidate.params', 'object of at most 32 finite numbers');
    s.is(factTypeOk('configId', c.configId), 'candidate.configId', 'strategyId:8hex');
    for (const k of ['artifactSha256', 'buildSha256', 'dependencyLockSha256']) s.is(HEX.test(c[k] ?? ''), `candidate.${k}`, 'sha256 hex');
    s.is(REV.test(c.sourceRevision ?? ''), 'candidate.sourceRevision', '40-hex git revision');
    s.is(typeof c.simulatorVersion === 'string' && c.simulatorVersion.length <= 64 &&
      /^[a-z0-9.-]+(?:\/v[1-9]\d*)?$/.test(c.simulatorVersion), 'candidate.simulatorVersion', 'version string');
  }
  if (s.obj(m.bindings, 'bindings', ['protocolSha256', 'inputSha256s', 'evaluationSha256', 'paritySha256', 'forwardSha256', 'reviewSha256s'])) {
    for (const k of ['protocolSha256', 'evaluationSha256', 'paritySha256', 'forwardSha256']) s.is(HEX.test(m.bindings[k] ?? ''), `bindings.${k}`, 'sha256 hex');
    for (const k of ['inputSha256s', 'reviewSha256s']) s.is(factTypeOk('hexList', m.bindings[k]) && m.bindings[k].length > 0, `bindings.${k}`, 'non-empty sorted unique sha256 list');
  }
  if (s.obj(m.costs, 'costs', ['fee', 'funding'])) {
    if (s.obj(m.costs.fee, 'costs.fee', Object.keys(PAPER_RELEASE_FEE))) {
      for (const [key, value] of Object.entries(PAPER_RELEASE_FEE)) s.lit(m.costs.fee[key], `costs.fee.${key}`, value);
    }
    if (s.obj(m.costs.funding, 'costs.funding', ['model', 'resolution', 'sourceDigest', 'evaluationSourceDigest', 'coverageFrom', 'coverageTo', 'scope'])) {
      const f = m.costs.funding;
      s.lit(f.model, 'costs.funding.model', 'lighter-hourly-history'); s.lit(f.resolution, 'costs.funding.resolution', '1h'); s.lit(f.scope, 'costs.funding.scope', 'paper-hourly-settlement');
      for (const k of ['sourceDigest', 'evaluationSourceDigest']) s.is(HEX.test(f[k] ?? ''), `costs.funding.${k}`, 'sha256 hex');
      s.is(isIso(f.coverageFrom), 'costs.funding.coverageFrom', 'canonical ISO time'); s.is(isIso(f.coverageTo), 'costs.funding.coverageTo', 'canonical ISO time');
    }
  }
  if (s.obj(m.limits, 'limits', ['maxOrderNotionalMicros', 'maxGrossNotionalMicros', 'maxDailyLossMicros', 'maxLeverage', 'maxOrdersPerHour'])) {
    for (const k of ['maxOrderNotionalMicros', 'maxGrossNotionalMicros', 'maxDailyLossMicros']) s.is(typeof m.limits[k] === 'string' && POSITIVE.test(m.limits[k]), `limits.${k}`, 'positive integer micro-USDC string');
    s.is(isInt(m.limits.maxLeverage, 1, 100), 'limits.maxLeverage', 'integer >= 1'); s.is(isInt(m.limits.maxOrdersPerHour, 1, 3600), 'limits.maxOrdersPerHour', 'integer 1..3600');
  }
  if (s.obj(m.measured, 'measured', ['evidenceId', 'from', 'to', 'effectiveObservations', 'maxObservedOrderNotionalMicros', 'maxObservedGrossNotionalMicros', 'maxObservedOrdersPerHour', 'maxObservedLeverage'])) {
    s.is(typeof m.measured.evidenceId === 'string' && ID.test(m.measured.evidenceId), 'measured.evidenceId', 'evidence id');
    s.is(isIso(m.measured.from), 'measured.from', 'canonical ISO time'); s.is(isIso(m.measured.to), 'measured.to', 'canonical ISO time');
    for (const k of ['effectiveObservations', 'maxObservedOrdersPerHour', 'maxObservedLeverage']) s.is(isInt(m.measured[k]), `measured.${k}`, 'nonnegative integer');
    for (const k of ['maxObservedOrderNotionalMicros', 'maxObservedGrossNotionalMicros']) s.is(factTypeOk('micros', m.measured[k]), `measured.${k}`, 'integer micro-USDC string');
  }
  if (s.obj(m.validity, 'validity', ['issuedAt', 'expiresAt'])) {
    s.is(isIso(m.validity.issuedAt), 'validity.issuedAt', 'canonical ISO time'); s.is(isIso(m.validity.expiresAt), 'validity.expiresAt', 'canonical ISO time');
  }
  if (m.previous !== null && s.obj(m.previous, 'previous', ['releaseId', 'sequence', 'manifestSha256'])) {
    s.is(typeof m.previous.releaseId === 'string' && ID.test(m.previous.releaseId), 'previous.releaseId', 'release id');
    s.is(isInt(m.previous.sequence, 1, 1000000), 'previous.sequence', 'integer >= 1'); s.is(HEX.test(m.previous.manifestSha256 ?? ''), 'previous.manifestSha256', 'sha256 hex');
  }
  if (!Array.isArray(m.evidence) || m.evidence.length > RELEASE_POLICY.maxEvidenceEntries) { s.err('evidence', `array of at most ${RELEASE_POLICY.maxEvidenceEntries} entries required`); return s.errors; }
  let totalEvidenceBytes = 0;
  m.evidence.forEach((e: any, i: number) => {
    const p = `evidence[${i}]`;
    if (!s.obj(e, p, ['id', 'kind', 'schema', 'file', 'sha256', 'bytes', 'locators', 'facts'])) return;
    s.is(typeof e.id === 'string' && ID.test(e.id), `${p}.id`, 'evidence id'); s.is(KINDS.includes(e.kind), `${p}.kind`, `one of ${KINDS.join('|')}`);
    s.is(typeof e.schema === 'string' && SCHEMA.test(e.schema), `${p}.schema`, 'schema id'); s.is(typeof e.file === 'string' && FILE.test(e.file), `${p}.file`, 'plain .json file name');
    s.is(HEX.test(e.sha256 ?? ''), `${p}.sha256`, 'sha256 hex');
    if (s.is(isInt(e.bytes, 2, RELEASE_POLICY.maxEvidenceBytes), `${p}.bytes`, 'byte length within bound')) totalEvidenceBytes += e.bytes;
    const spec = Object.hasOwn(KIND_FACTS, e.kind) ? KIND_FACTS[e.kind as EvidenceKind] : undefined;
    if (!spec) return;
    if (s.obj(e.locators, `${p}.locators`, Object.keys(spec))) for (const [k, v] of Object.entries(e.locators))
      s.is(typeof v === 'string' && v.length <= 256 && (v === '' || v.startsWith('/')) && v.split('/').length <= 17, `${p}.locators.${k}`, 'RFC 6901 JSON Pointer');
    if (s.obj(e.facts, `${p}.facts`, Object.keys(spec))) for (const [k, v] of Object.entries(e.facts))
      if (spec[k]) s.is(factTypeOk(spec[k], v), `${p}.facts.${k}`, `${spec[k]} fact required`);
  });
  s.is(totalEvidenceBytes <= RELEASE_POLICY.maxTotalEvidenceBytes, 'evidence', `total byte length at most ${RELEASE_POLICY.maxTotalEvidenceBytes}`);
  return s.errors;
}

/** RFC 6901 JSON Pointer resolution over parsed JSON. */
export function resolvePointer(doc: unknown, pointer: string): { found: boolean; value?: unknown } {
  if (pointer === '') return { found: true, value: doc };
  let cur: any = doc;
  for (const raw of pointer.slice(1).split('/')) {
    const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(cur)) { if (!/^(0|[1-9]\d*)$/.test(token) || Number(token) >= cur.length) return { found: false }; cur = cur[Number(token)]; }
    else if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, token)) cur = cur[token];
    else return { found: false };
  }
  return { found: true, value: cur };
}

// Compare decimal values without expanding exponents or first rounding the significand.
function normalizedDecimal(token: string): string {
  const [mantissa, exponent] = token.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.replace(/^-/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const coefficient = digits.replace(/0+$/, '');
  // Called for finite, nonzero round trips: the exponent is bounded by the token length and Number range.
  const scale = Number(exponent ?? 0) - fraction.length + (digits.length - coefficient.length);
  return `${mantissa.startsWith('-') ? '-' : ''}${coefficient}e${scale}`;
}

/**
 * Strict JSON: UTF-8 only, duplicate object keys refused (JSON.parse silently keeps the last one,
 * so one file could read differently to different tools), nesting bounded so hostile depth
 * cannot exhaust the stack.
 */
export function strictJsonParse(bytes: Uint8Array, maxDepth: number = RELEASE_POLICY.maxJsonDepth,
  options: { exactNumbers?: boolean } = {}): unknown {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let i = 0;
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const fail = (why: string): never => { throw new Error(`${why} at offset ${i}`); };
  const str = () => {
    const start = i++;
    while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; else if (text.charCodeAt(i) < 0x20) fail('control character in string'); i++; }
    if (text[i] !== '"') fail('unterminated string');
    return JSON.parse(text.slice(start, ++i)) as string;
  };
  const value = (depth: number): unknown => {
    if (depth > maxDepth) fail(`nesting deeper than ${maxDepth}`);
    ws();
    const c = text[i];
    if (c === '{') {
      i++; const out: Record<string, unknown> = Object.create(null), seen = new Set<string>(); ws();
      if (text[i] === '}') { i++; return out; }
      for (;;) {
        ws(); if (text[i] !== '"') fail('object key expected');
        const key = str(); if (seen.has(key)) fail(`duplicate key ${JSON.stringify(key).slice(0, 40)}`); seen.add(key);
        ws(); if (text[i++] !== ':') fail('colon expected');
        out[key] = value(depth + 1); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i++] === '}') return out;
        fail('comma or } expected');
      }
    }
    if (c === '[') {
      i++; const out: unknown[] = []; ws();
      if (text[i] === ']') { i++; return out; }
      for (;;) { out.push(value(depth + 1)); ws(); if (text[i] === ',') { i++; continue; } if (text[i++] === ']') return out; fail('comma or ] expected'); }
    }
    if (c === '"') return str();
    const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 400));
    if (!m) fail('value expected');
    i += m![0].length;
    const token = m![0], parsed = JSON.parse(token);
    if (options.exactNumbers && typeof parsed === 'number' && token !== String(parsed) &&
        (!Number.isFinite(parsed) || normalizedDecimal(token) !== normalizedDecimal(String(parsed)))) {
      fail('JSON number does not round-trip exactly');
    }
    return parsed;
  };
  const result = value(1); ws();
  if (i !== text.length) fail('trailing data');
  return result;
}
const decode = (bytes: Uint8Array) => strictJsonParse(bytes);
/** Digest a reviewer binds to show which risk envelope was reviewed. */
export const limitsDigest = (limits: ReleaseManifest['limits']) => sha256Hex(canonicalBytes(limits));
const safeText = (v: unknown) => { try { return String(JSON.stringify(v)).slice(0, 120); } catch { return '[unprintable]'; } };
/** Markers that identify synthetic/fixture/demo material in ANY evidence document. */
const SYNTHETIC_SCHEMA = /(^|[.-])(fixture|synthetic|demo|test|example|sample)([.-]|$)/;
const SYNTHETIC_KEYS = new Set(['synthetic', 'fixture', 'demo', 'isSynthetic', 'isFixture', 'isDemo', 'simulatedEvidence']);
function syntheticMarker(doc: unknown, path = '', depth = 0): string | null {
  if (depth > RELEASE_POLICY.maxJsonDepth || doc === null || typeof doc !== 'object') return typeof doc === 'string' && /SYNTHETIC|FIXTURE/.test(doc) ? path || '/' : null;
  for (const [k, v] of Object.entries(doc)) {
    const at = `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`;
    if (SYNTHETIC_KEYS.has(k) && v !== false && v !== null) return at;
    const hit = syntheticMarker(v, at, depth + 1);
    if (hit) return hit;
  }
  return null;
}
const same = (a: unknown, b: unknown) => { try { return canonicalJson(a) === canonicalJson(b); } catch { return false; } };
const ms = (iso: string) => Date.parse(iso);

export function forwardEvidenceStaleAtUse(forwardEndMs: number, decisionMs: number) {
  return decisionMs - forwardEndMs > RELEASE_POLICY.maxForwardAgeAtUseDays * DAY;
}
const AUTHORITY = Object.freeze({ releaseApproved: false, paperActivation: false, liveExecution: false, orderControl: false, databaseWrites: false } as const);
const SCOPE = 'Offline structural verification of an approval candidate only. Not a release approval, promotion, activation, live-readiness or acceptance result.';

/** Parse exact manifest bytes: bounded, UTF-8, JSON, byte-identical to canonical form, well-formed. */
export function parseManifestBytes(bytes: Uint8Array, path = 'manifest'): { manifest: ReleaseManifest | null; sha256: string; blocked: Blocked[] } {
  const sha256 = sha256Hex(bytes);
  if (bytes.byteLength > RELEASE_POLICY.maxManifestBytes) return { manifest: null, sha256, blocked: [{ code: 'manifest-bytes', path, detail: `exceeds ${RELEASE_POLICY.maxManifestBytes} bytes` }] };
  let parsed: unknown;
  try { parsed = decode(bytes); } catch (e) { return { manifest: null, sha256, blocked: [{ code: 'manifest-bytes', path, detail: `not strict UTF-8 JSON: ${(e as Error).message}` }] }; }
  let canonical = false;
  try { canonical = sha256Hex(canonicalBytes(parsed)) === sha256; } catch { /* non-JSON-safe values */ }
  const blocked: Blocked[] = canonical ? [] : [{ code: 'manifest-bytes', path, detail: 'bytes are not the canonical serialization (sorted keys, no whitespace, no duplicates)' }];
  blocked.push(...manifestShapeErrors(parsed).map(b => ({ ...b, path: `${path}.${b.path.replace(/^manifest\.?/, '')}`.replace(/\.$/, '') })));
  return { manifest: blocked.length ? null : parsed as ReleaseManifest, sha256, blocked };
}

export function verifyPaperReleaseManifest(input: VerifyInput): ReleaseReview {
  try { return verifyUnsafe(input); }
  catch (error) {
    // Any unexpected internal failure is a block, never an exception path that a caller might treat as neutral.
    return { schema: RELEASE_REVIEW_SCHEMA, policyVersion: RELEASE_POLICY.version, status: 'blocked', structurallyQualified: false, manifestSha256: null,
      blocked: [{ code: 'internal', path: 'verifier', detail: `verification aborted: ${String((error as Error)?.message ?? error).slice(0, 200)}` }],
      facts: null, externalPrerequisites: EXTERNAL_PREREQUISITES, authority: AUTHORITY, scope: SCOPE };
  }
}

function verifyUnsafe(input: VerifyInput): ReleaseReview {
  const blocked: Blocked[] = [];
  const block = (code: string, path: string, detail: string) => { blocked.push({ code, path, detail }); };
  const result = (manifestSha256: string | null, facts: Record<string, unknown> | null): ReleaseReview => ({
    schema: RELEASE_REVIEW_SCHEMA, policyVersion: RELEASE_POLICY.version,
    status: blocked.length ? 'blocked' : 'prequalified-pending-external-prerequisites', structurallyQualified: blocked.length === 0,
    manifestSha256, blocked: blocked.map(b => ({ ...b })), facts, externalPrerequisites: EXTERNAL_PREREQUISITES, authority: AUTHORITY, scope: SCOPE });
  if (!(input?.manifestBytes instanceof Uint8Array)) { block('input', 'manifestBytes', 'exact manifest bytes required'); return result(null, null); }
  if (typeof input.expectedManifestSha256 !== 'string' || !HEX.test(input.expectedManifestSha256)) block('input', 'expectedManifestSha256', 'pinned lowercase sha256 required');
  if (!isIso(input.now)) block('input', 'now', 'explicit canonical ISO verification time required');
  if (!(input.expectedChainHead === null || (typeof input.expectedChainHead === 'string' && HEX.test(input.expectedChainHead))))
    block('input', 'expectedChainHead', 'pinned authoritative chain head required: null for no prior release, else its manifest sha256');
  const parsed = parseManifestBytes(input.manifestBytes);
  if (HEX.test(input.expectedManifestSha256 ?? '') && parsed.sha256 !== input.expectedManifestSha256) {
    // Bytes that are not the reviewed manifest are not evaluated further.
    block('manifest-hash', 'manifest', 'supplied bytes do not match the pinned manifest sha256');
    return result(parsed.sha256, null);
  }
  blocked.push(...parsed.blocked);
  const m = parsed.manifest;
  if (!m || blocked.some(b => b.code === 'input')) return result(parsed.sha256, null);
  const supplied = input.evidence && typeof input.evidence === 'object' ? input.evidence : {};

  if (m.purpose === 'fixture') block('fixture-never-eligible', 'purpose', 'fixture manifests are structural examples and can never be eligible');
  // The chain head is pinned by the caller from the authoritative release log, never taken from the manifest.
  if (input.expectedChainHead === null && m.previous !== null) block('chain-head', 'previous', 'caller pinned no prior release, but the manifest names one');
  if (input.expectedChainHead !== null && m.previous?.manifestSha256 !== input.expectedChainHead)
    block('chain-head', 'previous', m.previous ? 'previous pointer is not the pinned chain head (fork or forged predecessor)' : 'a new genesis release cannot replace an existing chain');
  // Candidate identity and simulator currency.
  try { if (configId(m.candidate.strategyId, m.candidate.params) !== m.candidate.configId) block('candidate', 'candidate.configId', 'does not match strategyId and canonical params'); }
  catch (e) { block('candidate', 'candidate.configId', (e as Error).message); }
  if (m.candidate.simulatorVersion !== BTC_EXECUTION_EVALUATOR_VERSION) block('stale', 'candidate.simulatorVersion', `evidence simulator ${m.candidate.simulatorVersion} is not the current ${BTC_EXECUTION_EVALUATOR_VERSION}`);

  // Evidence cardinality, uniqueness and top-level bindings.
  const byKind = new Map<EvidenceKind, EvidenceEntry[]>(KINDS.map(k => [k, m.evidence.filter(e => e.kind === k)]));
  for (const k of KINDS) { const n = byKind.get(k)!.length, [lo, hi] = CARDINALITY[k]; if (n < lo || n > hi) block('evidence-missing', `evidence:${k}`, `${n} ${k} entries; ${lo}..${hi} required`); }
  for (const key of ['id', 'file', 'sha256'] as const) {
    const seen = new Set<string>();
    for (const e of m.evidence) { if (seen.has(e[key])) block('evidence-duplicate', `evidence:${e.id}`, `duplicate ${key}; one document cannot serve two roles`); seen.add(e[key]); }
  }
  const shas = (k: EvidenceKind) => byKind.get(k)!.map(e => e.sha256).sort();
  const one = (k: EvidenceKind) => byKind.get(k)!.length === 1 ? byKind.get(k)![0] : null;
  const bind = (path: string, declared: unknown, actual: unknown) => { if (!same(declared, actual)) block('binding', path, 'does not equal the evidence entry digest(s)'); };
  bind('market.metadataSha256', m.market.metadataSha256, one('market-metadata')?.sha256 ?? null);
  bind('bindings.protocolSha256', m.bindings.protocolSha256, one('protocol')?.sha256 ?? null);
  bind('bindings.inputSha256s', m.bindings.inputSha256s, shas('input'));
  bind('bindings.evaluationSha256', m.bindings.evaluationSha256, one('evaluation')?.sha256 ?? null);
  bind('bindings.paritySha256', m.bindings.paritySha256, one('parity')?.sha256 ?? null);
  bind('bindings.forwardSha256', m.bindings.forwardSha256, one('forward')?.sha256 ?? null);
  bind('bindings.reviewSha256s', m.bindings.reviewSha256s, shas('review'));
  if (one('forward')?.id !== m.measured.evidenceId) block('binding', 'measured.evidenceId', 'must name the forward evidence entry');

  // Exact bytes, then facts resolved from the bytes and compared with the manifest's declarations.
  const verified = new Map<string, Record<string, FactValue>>(), evidenceFacts: Record<string, unknown>[] = [];
  for (const e of m.evidence) {
    const p = `evidence:${e.id}`, bytes = Object.prototype.hasOwnProperty.call(supplied, e.file) ? supplied[e.file] : undefined;
    const row = { id: e.id, kind: e.kind, schema: e.schema, file: e.file, sha256: e.sha256, bytes: e.bytes, bytesVerified: false, factsVerified: [] as string[], factsBlocked: [] as string[] };
    evidenceFacts.push(row);
    if (!(bytes instanceof Uint8Array)) { block('evidence-missing', p, `bytes for ${e.file} not supplied`); continue; }
    if (bytes.byteLength !== e.bytes || sha256Hex(bytes) !== e.sha256) { block('evidence-hash', p, 'supplied bytes do not match the declared length and sha256'); continue; }
    row.bytesVerified = true;
    let doc: any;
    try { doc = decode(bytes); } catch (err) { block('evidence-unreadable', p, `not strict UTF-8 JSON: ${(err as Error).message}`); continue; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.schema !== e.schema) { block('evidence-schema', p, 'document must self-identify with the declared top-level schema'); continue; }
    const pinned = Object.hasOwn(PINNED_SCHEMAS, e.schema) ? PINNED_SCHEMAS[e.schema] : null;
    if (!pinned) {
      // Unpinned producer formats are accepted only without any synthetic/fixture marker.
      const marker = SYNTHETIC_SCHEMA.test(e.schema) ? 'schema name' : syntheticMarker(doc);
      if (marker) { block('synthetic', p, `unpinned evidence carries a synthetic/fixture marker (${marker})`); continue; }
    }
    if (pinned && !pinned.kinds.includes(e.kind)) { block('evidence-schema', p, `schema ${e.schema} cannot serve as ${e.kind} evidence`); continue; }
    const facts: Record<string, FactValue> = {};
    for (const name of Object.keys(KIND_FACTS[e.kind])) {
      const declared = e.facts[name];
      let locator = e.locators[name];
      if (pinned) {
        const fixed = pinned.locator(name);
        if (fixed === null && !Object.hasOwn(pinned.forced, name)) { block('fact-not-exposed', `${p}.${name}`, `schema ${e.schema} does not expose ${name}`); row.factsBlocked.push(name); continue; }
        if (fixed !== null && locator !== fixed) { block('locator', `${p}.${name}`, `pinned schema requires locator ${fixed}`); row.factsBlocked.push(name); continue; }
        if (fixed !== null) locator = fixed;
      }
      let actual: unknown;
      if (pinned && Object.hasOwn(pinned.forced, name)) actual = pinned.forced[name];
      else {
        const hit = resolvePointer(doc, locator);
        if (!hit.found) { block('fact-not-exposed', `${p}.${name}`, `locator ${locator} not present in the evidence bytes`); row.factsBlocked.push(name); continue; }
        actual = hit.value;
      }
      if (!same(actual, declared)) { block('fact-contradiction', `${p}.${name}`, `manifest declares ${JSON.stringify(declared)} but evidence holds ${safeText(actual)}`); row.factsBlocked.push(name); continue; }
      facts[name] = declared; row.factsVerified.push(name);
    }
    verified.set(e.id, facts);
  }
  const fact = (e: EvidenceEntry | null, name: string): any => e ? verified.get(e.id)?.[name] : undefined;
  const has = (e: EvidenceEntry | null, name: string) => fact(e, name) !== undefined;

  // Policy over verified facts only (unverified facts are already blocked above).
  for (const e of m.evidence) {
    const p = `evidence:${e.id}`;
    if (has(e, 'marketId') && fact(e, 'marketId') !== m.market.marketId) block('identity', `${p}.marketId`, 'not Lighter BTC market 1');
    if (has(e, 'symbol') && fact(e, 'symbol') !== m.market.symbol) block('identity', `${p}.symbol`, 'not BTC');
    if (has(e, 'candidateArtifactSha256') && fact(e, 'candidateArtifactSha256') !== m.candidate.artifactSha256) block('identity', `${p}.candidateArtifactSha256`, 'evidence is for a different frozen candidate');
    if (has(e, 'configId') && fact(e, 'configId') !== m.candidate.configId) block('identity', `${p}.configId`, 'evidence is for a different configuration');
    if (has(e, 'simulatorVersion') && fact(e, 'simulatorVersion') !== m.candidate.simulatorVersion) block('stale', `${p}.simulatorVersion`, 'evidence was produced by a different simulator version');
    if (fact(e, 'synthetic') === true) block('synthetic', `${p}.synthetic`, 'synthetic or fixture evidence can never qualify a release');
    if (fact(e, 'releaseEligible') === true) block('authority-claim', `${p}.releaseEligible`, 'evidence producers cannot grant release eligibility; contradictory report');
    if (has(e, 'producedAt') && ms(fact(e, 'producedAt')) > ms(m.validity.issuedAt)) block('temporal', `${p}.producedAt`, 'evidence produced after the manifest was issued');
  }
  const meta = one('market-metadata'), protocol = one('protocol'), evaluation = one('evaluation'), parity = one('parity'), forward = one('forward');
  if (has(meta, 'marketType') && fact(meta, 'marketType') !== 'perp') block('identity', 'evidence:market-metadata.marketType', 'perpetual market required');
  for (const k of ['sizeDecimals', 'priceDecimals'] as const) if (has(meta, k) && fact(meta, k) !== m.market[k]) block('identity', `evidence:${meta!.id}.${k}`, 'market precision differs from the manifest');
  if (has(evaluation, 'protocolSha256') && fact(evaluation, 'protocolSha256') !== protocol?.sha256) block('identity', 'evidence:evaluation.protocolSha256', 'evaluation ran under a different protocol');
  if (has(evaluation, 'inputSha256s') && !same(fact(evaluation, 'inputSha256s'), shas('input'))) block('identity', 'evidence:evaluation.inputSha256s', 'evaluation inputs differ from the bound input evidence');
  const failed = (e: EvidenceEntry | null, name: string, want: unknown, why: string) => { if (has(e, name) && fact(e, name) !== want) block('failed', `evidence:${e!.id}.${name}`, `${why}; got ${JSON.stringify(fact(e, name))}`); };
  failed(evaluation, 'verdict', 'pass', 'evaluation did not pass'); failed(evaluation, 'failureCount', 0, 'evaluation reports failures');
  failed(parity, 'status', 'exact-match', 'paper parity must be an exact match (an explained divergence must be adopted into the expectation and rerun)');
  failed(parity, 'unexplained', 0, 'parity has unexplained divergences'); failed(parity, 'unknown', 0, 'parity has unknown facts');
  failed(forward, 'verdict', 'pass', 'forward evidence did not pass');
  for (const k of ['unexplainedReconciliations', 'riskBreaches', 'unknownOrders']) failed(forward, k, 0, `forward evidence reports ${k}`);
  if (has(forward, 'effectiveObservations') && fact(forward, 'effectiveObservations') < RELEASE_POLICY.minEffectiveObservations) block('insufficient', 'evidence:forward.effectiveObservations', `fewer than ${RELEASE_POLICY.minEffectiveObservations} effective observations`);
  if (has(forward, 'from') && has(forward, 'to') && ms(fact(forward, 'to')) - ms(fact(forward, 'from')) < RELEASE_POLICY.minForwardDays * DAY) block('insufficient', 'evidence:forward', `forward window shorter than ${RELEASE_POLICY.minForwardDays} days`);
  for (const r of byKind.get('review')!) {
    failed(r, 'verdict', 'no-objection', 'reviewer objected'); failed(r, 'openFindings', 0, 'reviewer has open findings');
    if (has(r, 'releaseId') && fact(r, 'releaseId') !== m.releaseId) block('review-scope', `evidence:${r.id}.releaseId`, 'review was written for a different release');
    if (has(r, 'limitsSha256') && fact(r, 'limitsSha256') !== limitsDigest(m.limits)) block('review-scope', `evidence:${r.id}.limitsSha256`, 'review did not cover these limits');
    const scope = m.evidence.filter(e => e.kind !== 'review').map(e => e.sha256).sort();
    if (has(r, 'reviewedEvidenceSha256s') && !same(fact(r, 'reviewedEvidenceSha256s'), scope)) block('review-scope', `evidence:${r.id}.reviewedEvidenceSha256s`, 'review does not cover exactly the bound non-review evidence');
    for (const e of [evaluation, parity, forward]) if (has(r, 'producedAt') && has(e, 'producedAt') && ms(fact(r, 'producedAt')) < ms(fact(e, 'producedAt'))) block('temporal', `evidence:${r.id}.producedAt`, `review predates ${e!.kind} evidence`);
  }
  const reviewers = byKind.get('review')!.map(r => fact(r, 'reviewer')).filter(x => x !== undefined);
  if (new Set(reviewers).size !== reviewers.length) block('review-scope', 'evidence:review', 'reviewer reports must come from distinct reviewers');
  // Fee/funding scope must agree across manifest, evaluation and forward evidence.
  const fee = m.costs.fee;
  const feeFacts = { feeTier: fee.feeTier, feeScheduleVersion: fee.scheduleVersion, feeTakerBps: fee.takerBps };
  for (const entry of [protocol, evaluation, forward]) {
    for (const [key, value] of Object.entries(feeFacts)) {
      if (entry && has(entry, key) && fact(entry, key) !== value) block('costs', `evidence:${entry.id}.${key}`, 'fee scope contradicts the Lighter Standard regular IOC binding');
    }
  }
  for (const [e, digest] of [[evaluation, m.costs.funding.evaluationSourceDigest], [forward, m.costs.funding.sourceDigest]] as const) {
    if (has(e, 'fundingSourceDigest') && fact(e, 'fundingSourceDigest') !== digest) block('costs', `evidence:${e!.id}.fundingSourceDigest`, 'funding source contradicts the manifest scope');
  }
  // Chronology: registered protocol, inputs, frozen evaluation, parity, prospective forward, reviews, issue.
  const t = (e: EvidenceEntry | null, name: string) => has(e, name) ? ms(fact(e, name)) : null;
  const before = (a: number | null, b: number | null, path: string, detail: string) => { if (a !== null && b !== null && a > b) block('temporal', path, detail); };
  before(t(protocol, 'producedAt'), t(evaluation, 'producedAt'), 'evidence:protocol.producedAt', 'protocol registered after the evaluation');
  before(t(protocol, 'producedAt'), t(forward, 'from'), 'evidence:protocol.producedAt', 'protocol registered after forward evidence began');
  for (const i of byKind.get('input')!) {
    before(t(i, 'from'), t(i, 'to'), `evidence:${i.id}.from`, 'input window is reversed');
    before(t(i, 'to'), t(evaluation, 'producedAt'), `evidence:${i.id}.to`, 'input extends past the evaluation');
  }
  before(t(evaluation, 'producedAt'), t(parity, 'producedAt'), 'evidence:parity.producedAt', 'parity predates the frozen evaluation');
  before(t(evaluation, 'producedAt'), t(forward, 'from'), 'evidence:forward.from', 'forward evidence began before the candidate was frozen');
  before(t(forward, 'to'), t(forward, 'producedAt'), 'evidence:forward.producedAt', 'forward report produced before its window ended');
  if (t(forward, 'to') !== null && ms(m.validity.issuedAt) - t(forward, 'to')! > RELEASE_POLICY.maxEvidenceAgeDays * DAY) block('stale', 'evidence:forward.to', `forward evidence ended more than ${RELEASE_POLICY.maxEvidenceAgeDays} days before issue`);
  if (t(meta, 'producedAt') !== null && ms(m.validity.issuedAt) - t(meta, 'producedAt')! > RELEASE_POLICY.maxMetadataAgeDays * DAY) block('stale', 'evidence:market-metadata.producedAt', `market metadata older than ${RELEASE_POLICY.maxMetadataAgeDays} days at issue`);
  if (t(forward, 'to') !== null && isIso(input.now) && forwardEvidenceStaleAtUse(t(forward, 'to')!, ms(input.now))) block('stale', 'evidence:forward.to', `forward evidence older than ${RELEASE_POLICY.maxForwardAgeAtUseDays} days at verification time`);
  const f = m.costs.funding;
  if (ms(f.coverageFrom) >= ms(f.coverageTo)) block('costs', 'costs.funding', 'empty funding coverage window');
  if (ms(f.coverageTo) > ms(m.validity.issuedAt)) block('temporal', 'costs.funding.coverageTo', 'funding coverage claims hours after the manifest was issued');
  if (t(forward, 'from') !== null && t(forward, 'to') !== null && (ms(f.coverageFrom) > t(forward, 'from')! || ms(f.coverageTo) < t(forward, 'to')!)) block('costs', 'costs.funding', 'funding coverage does not span the forward window');
  // Measured limits: the envelope cannot exceed what forward paper actually exercised, nor app caps.
  for (const [k, name] of [['from', 'from'], ['to', 'to'], ['effectiveObservations', 'effectiveObservations'], ['maxObservedOrderNotionalMicros', 'maxObservedOrderNotionalMicros'],
    ['maxObservedGrossNotionalMicros', 'maxObservedGrossNotionalMicros'], ['maxObservedOrdersPerHour', 'maxObservedOrdersPerHour'], ['maxObservedLeverage', 'maxObservedLeverage']] as const)
    if (has(forward, name) && !same(m.measured[k], fact(forward, name))) block('measured', `measured.${k}`, 'does not equal the forward evidence');
  const L = m.limits, M = m.measured, big = (s: string) => BigInt(s);
  const cap = (ok: boolean, path: string, detail: string) => { if (!ok) block('limits', path, detail); };
  cap(big(L.maxOrderNotionalMicros) <= big(L.maxGrossNotionalMicros), 'limits.maxOrderNotionalMicros', 'exceeds gross notional limit');
  cap(big(L.maxDailyLossMicros) <= big(L.maxGrossNotionalMicros), 'limits.maxDailyLossMicros', 'exceeds gross notional limit');
  cap(big(L.maxOrderNotionalMicros) <= big(RELEASE_POLICY.maxOrderNotionalMicros), 'limits.maxOrderNotionalMicros', 'exceeds the paper application per-order cap');
  cap(big(L.maxGrossNotionalMicros) <= big(RELEASE_POLICY.maxGrossNotionalMicros), 'limits.maxGrossNotionalMicros', 'exceeds the paper application gross cap');
  cap(L.maxLeverage <= RELEASE_POLICY.maxLeverage, 'limits.maxLeverage', 'exceeds the 20x application cap');
  cap(big(L.maxDailyLossMicros) <= big(RELEASE_POLICY.maxDailyLossMicros), 'limits.maxDailyLossMicros', 'exceeds the paper application daily-loss default');
  cap(big(L.maxOrderNotionalMicros) <= big(M.maxObservedOrderNotionalMicros), 'limits.maxOrderNotionalMicros', 'exceeds the largest order exercised in forward evidence');
  cap(big(L.maxGrossNotionalMicros) <= big(M.maxObservedGrossNotionalMicros), 'limits.maxGrossNotionalMicros', 'exceeds the largest gross exposure exercised in forward evidence');
  cap(L.maxOrdersPerHour <= M.maxObservedOrdersPerHour, 'limits.maxOrdersPerHour', 'exceeds the order rate exercised in forward evidence');
  cap(L.maxLeverage <= M.maxObservedLeverage, 'limits.maxLeverage', 'exceeds the leverage exercised in forward evidence');
  // Validity window and explicit verification time.
  const issued = ms(m.validity.issuedAt), expires = ms(m.validity.expiresAt), now = ms(input.now);
  if (expires <= issued) block('validity', 'validity.expiresAt', 'must follow issuedAt');
  if (expires - issued > RELEASE_POLICY.maxValidityDays * DAY) block('validity', 'validity.expiresAt', `validity longer than ${RELEASE_POLICY.maxValidityDays} days`);
  if (now < issued) block('not-yet-valid', 'validity.issuedAt', 'verification time precedes issue');
  if (now >= expires) block('expired', 'validity.expiresAt', 'manifest has expired');

  // Previous release pointer: exact bytes, same market, consecutive sequence, no limit increase, no evidence reuse.
  const prevBytes = input.previousManifestBytes ?? null;
  let previousFacts: Record<string, unknown> | null = null;
  if ((m.sequence === 1) !== (m.previous === null)) block('previous', 'previous', 'sequence 1 must have no previous release and later sequences must name one');
  if (m.previous === null) { if (prevBytes) block('previous', 'previous', 'previous manifest bytes supplied for a genesis release'); }
  else if (!(prevBytes instanceof Uint8Array)) block('previous-missing', 'previous', 'previous manifest bytes required to verify the release pointer');
  else {
    const prev = parseManifestBytes(prevBytes, 'previous-manifest');
    previousFacts = { releaseId: m.previous.releaseId, sequence: m.previous.sequence, manifestSha256: prev.sha256, verified: false };
    if (prev.sha256 !== m.previous.manifestSha256) block('previous-hash', 'previous.manifestSha256', 'supplied previous bytes do not match the pointer');
    else if (!prev.manifest) block('previous-invalid', 'previous', `previous manifest is not well-formed (${prev.blocked.length} issues)`);
    else {
      const p = prev.manifest, mk = (x: ReleaseManifest) => canonicalJson({ ...x.market, metadataSha256: null });
      if (p.releaseId !== m.previous.releaseId || p.sequence !== m.previous.sequence) block('previous', 'previous', 'pointer identity does not match the previous manifest');
      if (p.sequence !== m.sequence - 1) block('previous', 'previous.sequence', 'previous release must be the immediately preceding sequence');
      if (p.releaseId === m.releaseId) block('previous', 'releaseId', 'release id reused');
      if (mk(p) !== mk(m)) block('previous', 'market', 'previous release is for a different market');
      if (p.purpose !== m.purpose) block('previous', 'purpose', 'a release chain cannot mix fixture and candidate manifests');
      if (ms(p.validity.issuedAt) >= issued) block('previous', 'validity.issuedAt', 'must be issued after the previous release');
      for (const k of ['maxOrderNotionalMicros', 'maxGrossNotionalMicros', 'maxDailyLossMicros'] as const) if (big(m.limits[k]) > big(p.limits[k])) block('limit-increase', `limits.${k}`, 'limit increase over the previous release requires separate explicit approval outside this verifier');
      for (const k of ['maxLeverage', 'maxOrdersPerHour'] as const) if (m.limits[k] > p.limits[k]) block('limit-increase', `limits.${k}`, 'limit increase over the previous release requires separate explicit approval outside this verifier');
      if (ms(m.measured.from) <= ms(p.measured.to)) block('reuse', 'measured.from', 'forward window overlaps the previous release\'s forward window');
      const old = new Set(p.evidence.filter(e => e.kind === 'forward' || e.kind === 'review').map(e => e.sha256));
      for (const e of m.evidence) if ((e.kind === 'forward' || e.kind === 'review') && old.has(e.sha256)) block('reuse', `evidence:${e.id}`, `${e.kind} evidence reused from the previous release`);
      previousFacts.verified = !blocked.some(b => b.code.startsWith('previous') || b.code === 'limit-increase' || b.code === 'reuse');
    }
  }
  return result(parsed.sha256, {
    releaseId: m.releaseId, sequence: m.sequence, purpose: m.purpose, market: { ...m.market }, candidate: { ...m.candidate, params: { ...m.candidate.params } },
    bindings: { ...m.bindings }, costs: { fee: { ...m.costs.fee }, funding: { ...m.costs.funding } }, limits: { ...m.limits }, measured: { ...m.measured },
    validity: { ...m.validity, verifiedAt: input.now }, previous: m.previous ? { ...m.previous, check: previousFacts } : null, evidence: evidenceFacts,
  });
}
