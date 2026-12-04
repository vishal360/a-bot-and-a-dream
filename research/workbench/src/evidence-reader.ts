/** Read-only evidence projection and typed claim validator for Agent Workbench run artifacts
 *  (docs/AGENT_WORKBENCH_EVIDENCE.md). Pure: no files, SQL, network, clock, model or secrets.
 *  The only input is an injected `artifact(runId, kind)` reader with the shape of
 *  Workspace.artifact, plus a caller-fixed scope: one exact run ID, an explicit asOf and the
 *  expected immutable digest of every artifact kind that may be cited.
 *  Facts are synthetic fixture values in literal units. Nothing here scores, approves, promotes
 *  or authorizes anything. */
import type { BacktestResult, ResearchProposal, Review } from './agents';
import type { Artifact, ArtifactKind } from './workspace';
import { HEX64, UUID, canonicalJson, sha256 } from './ids';

export const EVIDENCE_SCHEMA = 'algory-workbench-evidence-v1';
export const CLAIMS_SCHEMA = 'algory-workbench-claims-v1';
export const EVIDENCE_LABEL = 'Synthetic Workbench fixture evidence: not market data, performance, approval or authority.';
export const EVIDENCE_KINDS = Object.freeze(['research-proposal', 'backtest-result', 'review'] as const satisfies readonly ArtifactKind[]);
export const EVIDENCE_LIMITS = Object.freeze({ artifactBytes: 256 * 1024, claims: 64, planSteps: 16, reviewChecks: 64, reviewEvidence: 16, text: 300, claimText: 128 });

export const UNITS = Object.freeze(['sha256', 'uuid', 'identifier', 'label', 'bars', 'synthetic-units', 'count', 'direction-sign', 'boolean'] as const);
export type Unit = typeof UNITS[number];

/** The closed field enumeration. `kind` is the artifact a citation must name; binding fields
 *  are cross-artifact facts cited against the artifact that holds the reference. */
export const FIELDS = Object.freeze({
  'proposal.hypothesisSha256': { kind: 'research-proposal', unit: 'sha256' },
  'proposal.strategyId': { kind: 'research-proposal', unit: 'identifier' },
  'proposal.lookbackBars': { kind: 'research-proposal', unit: 'bars' },
  'proposal.thresholdUnits': { kind: 'research-proposal', unit: 'synthetic-units' },
  'proposal.ruleSign': { kind: 'research-proposal', unit: 'direction-sign' },
  'proposal.planSteps': { kind: 'research-proposal', unit: 'count' },
  'result.trialId': { kind: 'backtest-result', unit: 'uuid' },
  'result.proposalSha256': { kind: 'backtest-result', unit: 'sha256' },
  'result.seriesSha256': { kind: 'backtest-result', unit: 'sha256' },
  'result.bars': { kind: 'backtest-result', unit: 'bars' },
  'result.syntheticScoreUnits': { kind: 'backtest-result', unit: 'synthetic-units' },
  'result.positionChanges': { kind: 'backtest-result', unit: 'count' },
  'result.barsInMarket': { kind: 'backtest-result', unit: 'bars' },
  'result.maxSyntheticDrawdownUnits': { kind: 'backtest-result', unit: 'synthetic-units' },
  'binding.resultCitesProposal': { kind: 'backtest-result', unit: 'boolean' },
  'review.verdict': { kind: 'review', unit: 'label' },
  'review.checksTotal': { kind: 'review', unit: 'count' },
  'review.checksPassed': { kind: 'review', unit: 'count' },
  'review.checksFailed': { kind: 'review', unit: 'count' },
  'review.citedProposalSha256': { kind: 'review', unit: 'sha256' },
  'review.citedResultSha256': { kind: 'review', unit: 'sha256' },
  'binding.reviewCitesProposal': { kind: 'review', unit: 'boolean' },
  'binding.reviewCitesResult': { kind: 'review', unit: 'boolean' },
} as const satisfies Record<string, { kind: ArtifactKind; unit: Unit }>);
export type Field = keyof typeof FIELDS;
const FIELD_NAMES = Object.keys(FIELDS) as Field[];
for (const field of FIELD_NAMES) Object.freeze(FIELDS[field]);
const isField = (v: unknown): v is Field => typeof v === 'string' && Object.hasOwn(FIELDS, v);
const isKind = (v: unknown): v is ArtifactKind => typeof v === 'string' && (EVIDENCE_KINDS as readonly string[]).includes(v);

/** The injection seam: exactly Workspace.artifact's signature and nothing else. */
export type ArtifactSource = { artifact(runId: string, kind: ArtifactKind): Pick<Artifact, 'runId' | 'kind' | 'sha256' | 'bytes' | 'body' | 'publishedAt'> | null };
export type EvidenceRequest = { runId: string; asOf: string; expected: { kind: ArtifactKind; sha256: string }[] };

export type ArtifactStatus = 'in-scope' | 'not-requested' | 'missing' | 'unreadable' | 'identity-mismatch' | 'oversize' | 'digest-mismatch' | 'after-as-of' | 'unsupported-shape';
export type UnknownReason = Exclude<ArtifactStatus, 'in-scope'> | 'not-recorded' | 'depends-on-unavailable';
export type FactValue = string | number | boolean;
export type EvidenceFact = { evidenceId: string; runId: string; kind: ArtifactKind; sha256: string; field: Field; value: FactValue; unit: Unit };
export type EvidenceProjection = {
  schema: typeof EVIDENCE_SCHEMA; synthetic: true; approval: false; label: string; scope: 'workbench-run-artifacts'; runId: string; asOf: string;
  artifacts: { kind: ArtifactKind; status: ArtifactStatus; expectedSha256: string | null; sha256: string | null; publishedAt: string | null }[];
  facts: EvidenceFact[]; unknown: { field: Field; reason: UnknownReason }[];
};

export class EvidenceRequestError extends Error {}
const canonicalInstant = (v: unknown): v is string => typeof v === 'string' && v.length === 24 && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (v: unknown, keys: readonly string[]): v is Record<string, any> =>
  plain(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const int = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const text = (v: unknown, max: number = EVIDENCE_LIMITS.text): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const STRATEGY_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const BIG = 1e12;

/** Scope is caller-fixed and validated strictly; a malformed request is a programming error. */
export function validateRequest(raw: unknown): EvidenceRequest {
  if (!exactKeys(raw, ['runId', 'asOf', 'expected'])) throw new EvidenceRequestError('Evidence request must be exactly {runId, asOf, expected}');
  if (typeof raw.runId !== 'string' || !UUID.test(raw.runId)) throw new EvidenceRequestError('runId must be an exact lowercase run UUID');
  if (!canonicalInstant(raw.asOf)) throw new EvidenceRequestError('asOf must be a canonical UTC instant (Date.toISOString form)');
  if (!Array.isArray(raw.expected) || raw.expected.length < 1 || raw.expected.length > EVIDENCE_KINDS.length) throw new EvidenceRequestError('expected must list 1..3 artifact digests');
  const seen = new Set<string>();
  const expected = Array.from(raw.expected as unknown[], (e: unknown) => {
    if (!exactKeys(e, ['kind', 'sha256']) || !isKind(e.kind) || typeof e.sha256 !== 'string' || !HEX64.test(e.sha256)) throw new EvidenceRequestError('Each expected entry must be {kind, sha256} with a known kind and a sha256 hex digest');
    if (seen.has(e.kind)) throw new EvidenceRequestError('Duplicate expected artifact kind');
    seen.add(e.kind);
    return Object.freeze({ kind: e.kind, sha256: e.sha256 });
  });
  Object.freeze(expected);
  return Object.freeze({ runId: raw.runId, asOf: raw.asOf, expected });
}

// v1 body parsers: exact keys and literal values, else null ('unsupported-shape').
const label = (v: unknown) => text(v) && v.startsWith('SYNTHETIC FIXTURE');
function parseProposal(b: unknown): ResearchProposal | null {
  if (!exactKeys(b, ['kind', 'version', 'synthetic', 'label', 'agent', 'hypothesisSha256', 'candidate', 'plan']) || b.kind !== 'research-proposal' || b.version !== 1 ||
      b.synthetic !== true || !label(b.label) || b.agent !== 'researcher-stub-v1' || typeof b.hypothesisSha256 !== 'string' || !HEX64.test(b.hypothesisSha256)) return null;
  const c = b.candidate;
  if (!exactKeys(c, ['strategyId', 'params']) || typeof c.strategyId !== 'string' || !STRATEGY_ID.test(c.strategyId) || !exactKeys(c.params, ['lookback', 'thresholdUnits', 'rule']) ||
      !int(c.params.lookback, 1, 1_000_000) || !int(c.params.thresholdUnits, 0, BIG) || (c.params.rule !== 1 && c.params.rule !== -1)) return null;
  if (!Array.isArray(b.plan) || b.plan.length > EVIDENCE_LIMITS.planSteps || !b.plan.every(s => text(s))) return null;
  return b as ResearchProposal;
}
function parseResult(b: unknown): BacktestResult | null {
  if (!exactKeys(b, ['kind', 'version', 'synthetic', 'label', 'agent', 'trialId', 'proposalSha256', 'seriesSha256', 'bars', 'metrics']) || b.kind !== 'backtest-result' || b.version !== 1 ||
      b.synthetic !== true || !label(b.label) || b.agent !== 'backtest-worker-stub-v1' || typeof b.trialId !== 'string' || !UUID.test(b.trialId) ||
      typeof b.proposalSha256 !== 'string' || !HEX64.test(b.proposalSha256) || typeof b.seriesSha256 !== 'string' || !HEX64.test(b.seriesSha256) || !int(b.bars, 1, 1_000_000)) return null;
  const m = b.metrics;
  if (!exactKeys(m, ['syntheticScoreUnits', 'positionChanges', 'barsInMarket', 'maxSyntheticDrawdownUnits']) || !int(m.syntheticScoreUnits, -BIG, BIG) ||
      !int(m.positionChanges, 0, b.bars) || !int(m.barsInMarket, 0, b.bars) || !int(m.maxSyntheticDrawdownUnits, 0, BIG)) return null;
  return b as BacktestResult;
}
function parseReview(b: unknown): Review | null {
  if (!exactKeys(b, ['kind', 'version', 'synthetic', 'label', 'agent', 'verdict', 'approval', 'checks', 'evidence']) || b.kind !== 'review' || b.version !== 1 ||
      b.synthetic !== true || !label(b.label) || b.agent !== 'independent-reviewer-stub-v1' || b.approval !== false ||
      (b.verdict !== 'fixture-consistent' && b.verdict !== 'fixture-inconsistent')) return null;
  if (!Array.isArray(b.checks) || b.checks.length > EVIDENCE_LIMITS.reviewChecks || !b.checks.every(c => exactKeys(c, ['check', 'passed']) && text(c.check) && typeof c.passed === 'boolean')) return null;
  if (!Array.isArray(b.evidence) || b.evidence.length > EVIDENCE_LIMITS.reviewEvidence ||
      !b.evidence.every(e => exactKeys(e, ['ref', 'sha256']) && text(e.ref) && typeof e.sha256 === 'string' && HEX64.test(e.sha256))) return null;
  if (new Set(b.evidence.map((e: any) => e.ref)).size !== b.evidence.length) return null;
  // Recomputed, not trusted: the stub's verdict rule over its own checks.
  const consistent = b.checks.length > 0 && b.checks.every((c: any) => c.passed);
  if ((b.verdict === 'fixture-consistent') !== consistent) return null;
  return b as Review;
}

type Loaded = { status: ArtifactStatus; expectedSha256: string | null; sha256: string | null; publishedAt: string | null; body: unknown };
function load(source: ArtifactSource, request: EvidenceRequest, kind: ArtifactKind): Loaded {
  const expectedSha256 = request.expected.find(e => e.kind === kind)?.sha256 ?? null;
  const out = (status: ArtifactStatus, rest: Partial<Loaded> = {}): Loaded => ({ status, expectedSha256, sha256: null, publishedAt: null, body: null, ...rest });
  if (expectedSha256 === null) return out('not-requested');
  let a: ReturnType<ArtifactSource['artifact']>;
  try { a = source.artifact(request.runId, kind); } catch { return out('unreadable'); }
  if (a === null || a === undefined) return out('missing');
  if (!plain(a) || a.runId !== request.runId || a.kind !== kind) return out('identity-mismatch');
  // Recompute the digest from the body itself; neither the source's digest nor its byte count is trusted.
  let canonical: string;
  try { canonical = canonicalJson(a.body); } catch { return out('unsupported-shape'); }
  if (typeof canonical !== 'string') return out('unsupported-shape');
  const bytes = Buffer.byteLength(canonical);
  if (bytes > EVIDENCE_LIMITS.artifactBytes) return out('oversize');
  const digest = sha256(canonical);
  if (digest !== a.sha256 || bytes !== a.bytes || digest !== expectedSha256) return out('digest-mismatch', { sha256: digest });
  if (!canonicalInstant(a.publishedAt)) return out('unsupported-shape', { sha256: digest });
  if (Date.parse(a.publishedAt) > Date.parse(request.asOf)) return out('after-as-of', { sha256: digest, publishedAt: a.publishedAt });
  const body = JSON.parse(canonical);
  const parsed = kind === 'research-proposal' ? parseProposal(body) : kind === 'backtest-result' ? parseResult(body) : parseReview(body);
  if (!parsed) return out('unsupported-shape', { sha256: digest, publishedAt: a.publishedAt });
  return out('in-scope', { sha256: digest, publishedAt: a.publishedAt, body: parsed });
}

/** Re-read every requested artifact through the seam and project the closed field set.
 *  Every field appears exactly once, as a fact or as an explicit unknown with a reason. */
export function projectEvidence(source: ArtifactSource, rawRequest: unknown): EvidenceProjection {
  const request = validateRequest(rawRequest);
  const loaded = Object.fromEntries(EVIDENCE_KINDS.map(kind => [kind, load(source, request, kind)])) as Record<ArtifactKind, Loaded>;
  const values = new Map<Field, FactValue>(), reasons = new Map<Field, UnknownReason>();
  const p = loaded['research-proposal'], r = loaded['backtest-result'], v = loaded.review;
  const proposal = p.status === 'in-scope' ? p.body as ResearchProposal : null;
  const result = r.status === 'in-scope' ? r.body as BacktestResult : null;
  const review = v.status === 'in-scope' ? v.body as Review : null;
  if (proposal) {
    values.set('proposal.hypothesisSha256', proposal.hypothesisSha256);
    values.set('proposal.strategyId', proposal.candidate.strategyId);
    values.set('proposal.lookbackBars', proposal.candidate.params.lookback);
    values.set('proposal.thresholdUnits', proposal.candidate.params.thresholdUnits);
    values.set('proposal.ruleSign', proposal.candidate.params.rule);
    values.set('proposal.planSteps', proposal.plan.length);
  }
  if (result) {
    values.set('result.trialId', result.trialId);
    values.set('result.proposalSha256', result.proposalSha256);
    values.set('result.seriesSha256', result.seriesSha256);
    values.set('result.bars', result.bars);
    values.set('result.syntheticScoreUnits', result.metrics.syntheticScoreUnits);
    values.set('result.positionChanges', result.metrics.positionChanges);
    values.set('result.barsInMarket', result.metrics.barsInMarket);
    values.set('result.maxSyntheticDrawdownUnits', result.metrics.maxSyntheticDrawdownUnits);
    if (proposal) values.set('binding.resultCitesProposal', result.proposalSha256 === p.sha256);
    else reasons.set('binding.resultCitesProposal', 'depends-on-unavailable');
  }
  if (review) {
    const passed = review.checks.filter(c => c.passed).length;
    values.set('review.verdict', review.verdict);
    values.set('review.checksTotal', review.checks.length);
    values.set('review.checksPassed', passed);
    values.set('review.checksFailed', review.checks.length - passed);
    const cited = (kind: ArtifactKind) => review.evidence.find(e => e.ref === `workbench:${request.runId}/${kind}`)?.sha256 ?? null;
    for (const [field, binding, kind, target] of [['review.citedProposalSha256', 'binding.reviewCitesProposal', 'research-proposal', p],
      ['review.citedResultSha256', 'binding.reviewCitesResult', 'backtest-result', r]] as const) {
      const digest = cited(kind);
      if (digest === null) { reasons.set(field, 'not-recorded'); reasons.set(binding, 'not-recorded'); continue; }
      values.set(field, digest);
      if (target.status === 'in-scope') values.set(binding, digest === target.sha256);
      else reasons.set(binding, 'depends-on-unavailable');
    }
  }
  const facts: EvidenceFact[] = [], unknown: EvidenceProjection['unknown'] = [];
  for (const field of FIELD_NAMES) {
    const { kind, unit } = FIELDS[field], a = loaded[kind];
    if (values.has(field)) facts.push({ evidenceId: `workbench:${request.runId}/${kind}@${a.sha256}#${field}`, runId: request.runId, kind, sha256: a.sha256!, field, value: values.get(field)!, unit });
    else unknown.push({ field, reason: reasons.get(field) ?? (a.status as UnknownReason) });
  }
  return { schema: EVIDENCE_SCHEMA, synthetic: true, approval: false, label: EVIDENCE_LABEL, scope: 'workbench-run-artifacts', runId: request.runId, asOf: request.asOf,
    artifacts: EVIDENCE_KINDS.map(kind => ({ kind, status: loaded[kind].status, expectedSha256: loaded[kind].expectedSha256, sha256: loaded[kind].sha256, publishedAt: loaded[kind].publishedAt })),
    facts, unknown };
}

export type Citation = { runId: string; kind: ArtifactKind; sha256: string; field: Field };
export type Claim = { claim: 'value'; field: Field; value: FactValue; unit: Unit; citation: Citation } | { claim: 'unknown'; field: Field };
export type ClaimStatus = 'supported' | 'unknown-accepted' | 'unknown-answerable' |
  'malformed' | 'unknown-field' | 'duplicate-claim' | 'unknown-with-citation' | 'cross-run-citation' | 'citation-field-mismatch' | 'citation-kind-mismatch' |
  'future-citation' | 'citation-not-in-scope' | 'citation-digest-mismatch' | 'cited-fact-unknown' | 'wrong-unit' | 'wrong-value';
const ACCEPTED: ReadonlySet<ClaimStatus> = new Set(['supported', 'unknown-accepted', 'unknown-answerable']);
export type ClaimValidation = {
  schema: typeof CLAIMS_SCHEMA; synthetic: true; approval: false; runId: string; asOf: string; valid: boolean; setError: 'not-an-array' | 'empty' | 'too-many-claims' | null;
  counts: { claims: number; supported: number; unknownAccepted: number; unknownAnswerable: number; rejected: number; answerableFields: number };
  results: { index: number; field: Field | null; status: ClaimStatus }[];
};

const claimValue = (v: unknown): v is FactValue => typeof v === 'boolean' || int(v, -BIG, BIG) || text(v, EVIDENCE_LIMITS.claimText);
const fieldOf = (c: unknown): Field | null => plain(c) && isField(c.field) ? c.field : null;

function judge(claim: unknown, projection: EvidenceProjection, seen: Set<Field>): ClaimStatus {
  if (!plain(claim) || (claim.claim !== 'value' && claim.claim !== 'unknown')) return 'malformed';
  if (claim.claim === 'unknown') {
    if (['citation', 'value', 'unit'].some(k => Object.hasOwn(claim, k))) return 'unknown-with-citation';
    if (!exactKeys(claim, ['claim', 'field'])) return 'malformed';
  } else {
    if (!exactKeys(claim, ['claim', 'field', 'value', 'unit', 'citation']) || !claimValue(claim.value) || !(UNITS as readonly string[]).includes(claim.unit as string)) return 'malformed';
    const c = claim.citation;
    if (!exactKeys(c, ['runId', 'kind', 'sha256', 'field']) || typeof c.runId !== 'string' || !UUID.test(c.runId) || !isKind(c.kind) ||
        typeof c.sha256 !== 'string' || !HEX64.test(c.sha256) || typeof c.field !== 'string' || c.field.length > EVIDENCE_LIMITS.claimText) return 'malformed';
  }
  if (!isField(claim.field)) return 'unknown-field';
  const field = claim.field;
  if (seen.has(field)) return 'duplicate-claim';
  seen.add(field);
  const fact = projection.facts.find(f => f.field === field);
  if (claim.claim === 'unknown') return fact ? 'unknown-answerable' : 'unknown-accepted';
  const citation = claim.citation as Citation;
  if (citation.runId !== projection.runId) return 'cross-run-citation';
  if (citation.field !== field) return 'citation-field-mismatch';
  if (citation.kind !== FIELDS[field].kind) return 'citation-kind-mismatch';
  const artifact = projection.artifacts.find(a => a.kind === citation.kind)!;
  if (artifact.status === 'after-as-of') return 'future-citation';
  if (artifact.status !== 'in-scope') return 'citation-not-in-scope';
  if (citation.sha256 !== artifact.sha256) return 'citation-digest-mismatch';
  if (!fact) return 'cited-fact-unknown';
  if (claim.unit !== fact.unit) return 'wrong-unit';
  if (claim.value !== fact.value) return 'wrong-value';
  return 'supported';
}

/** Validate untrusted claims (for example a future model's output) against a projection this
 *  function recomputes itself from the seam. Claims never throw: each one is accepted or
 *  rejected with a closed status, and the set is valid only if every claim is accepted. */
export function validateClaims(source: ArtifactSource, request: unknown, claims: unknown): ClaimValidation {
  const projection = projectEvidence(source, request);
  const base = { schema: CLAIMS_SCHEMA as typeof CLAIMS_SCHEMA, synthetic: true as const, approval: false as const, runId: projection.runId, asOf: projection.asOf };
  const answerableFields = projection.facts.length;
  const setError = !Array.isArray(claims) ? 'not-an-array' : claims.length === 0 ? 'empty' : claims.length > EVIDENCE_LIMITS.claims ? 'too-many-claims' : null;
  if (setError) return { ...base, valid: false, setError, counts: { claims: Array.isArray(claims) ? claims.length : 0, supported: 0, unknownAccepted: 0, unknownAnswerable: 0, rejected: 0, answerableFields }, results: [] };
  const seen = new Set<Field>();
  const results = Array.from(claims as unknown[], (claim, index) => ({ index, field: fieldOf(claim), status: judge(claim, projection, seen) }));
  const n = (s: ClaimStatus) => results.filter(r => r.status === s).length;
  const rejected = results.filter(r => !ACCEPTED.has(r.status)).length;
  return { ...base, valid: rejected === 0, setError: null,
    counts: { claims: results.length, supported: n('supported'), unknownAccepted: n('unknown-accepted'), unknownAnswerable: n('unknown-answerable'), rejected, answerableFields }, results };
}

/** A tool pair bound to one fixed scope, for a later Researcher/Reviewer node: the caller (trusted
 *  orchestrator) fixes run, asOf and digests; the agent can only read this projection and submit
 *  claims, and every validation re-reads the artifacts. */
export function evidenceTools(source: ArtifactSource, request: unknown) {
  const scope = validateRequest(request);
  return Object.freeze({
    project: () => projectEvidence(source, scope),
    validate: (claims: unknown) => validateClaims(source, scope, claims),
  });
}
