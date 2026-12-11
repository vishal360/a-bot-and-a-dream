/** Closed, synthetic evidence rubric for the independent Reviewer benchmark. */
import { canonicalHash } from './ids';

export const REVIEWER_PACKET = 'algory-reviewer-packet-v1';
export const REVIEWER_KEY = 'algory-reviewer-key-v1';
export const REVIEWER_OUTPUT = 'algory-reviewer-predictions-v1';
export const REVIEWER_COST_PLAN = 'algory-reviewer-cost-plan-v1';
export const REVIEWER_CASE_LIMIT = 64;
const HEX = /^[a-f0-9]{64}$/;
const CASE = /^sample-[a-f0-9]{20}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const verdicts = ['accept', 'reject', 'insufficient-evidence'] as const;
type Verdict = typeof verdicts[number];
const witnesses = {
  FUTURE_INPUT: ['/decision/time', '/decision/latestInputClose'],
  PHANTOM_FILL: ['/decision/time', '/execution/nextOpen', '/execution/fillTime', '/execution/reportedQty', '/execution/executedQty'],
  FUNDING_SIGN: ['/funding/position', '/funding/mark', '/funding/rate', '/funding/cashflow'],
  FUNDING_VALUE: ['/funding/position', '/funding/mark', '/funding/rate', '/funding/cashflow'],
  TRIAL_OMISSION: ['/trials/complete', '/trials/attempted', '/trials/reported'],
  HASH_MISMATCH: ['/binding/expectedSha256', '/binding/observedSha256'],
  EVIDENCE_MISSING: [],
} as const;
type Issue = keyof typeof witnesses;
type Field = typeof witnesses[Issue][number];
const allFields = [...new Set(Object.values(witnesses).flat())].sort() as Field[];
const unknownFields = ['/decision/latestInputClose', '/trials/complete', '/binding/observedSha256'] as const;
type UnknownField = typeof unknownFields[number];
type Result = { verdict: Verdict; issueCodes: Issue[]; unknownFields: UnknownField[] };
export type ReviewerEvidence = {
  decision: { time: string; latestInputClose: string | null };
  execution: { nextOpen: string; fillTime: string; reportedQty: string; executedQty: string };
  funding: { position: string; mark: string; rate: string; cashflow: string };
  trials: { complete: boolean; attempted: string[]; reported: string[] };
  binding: { expectedSha256: string; observedSha256: string | null };
};
type ReviewerCase = { caseId: string; evidence: ReviewerEvidence };
type Packet = { schema: typeof REVIEWER_PACKET; synthetic: true; cases: ReviewerCase[] };
type Gold = { schema: typeof REVIEWER_KEY; packetSha256: string; cases: (Result & { caseId: string })[] };
type Prediction = Result & { caseId: string; citations: Field[] };
const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
};
const hex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value);
const member = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const sameSet = (a: readonly string[], b: readonly string[]) => unique(a) && a.length === b.length && a.every(item => b.includes(item));
const isUtc = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const decimal = /^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,8})?$/;
const isDecimal = (value: unknown): value is string => typeof value === 'string' && decimal.test(value);
const scale = 100_000_000n;
function atomic(value: string) {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const atoms = BigInt(whole) * scale + BigInt(fraction.padEnd(8, '0'));
  return negative ? -atoms : atoms;
}
const trialList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 64 &&
  Array.from(value).every(id => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/i.test(id)) && unique(value);

export function validateReviewerEvidence(raw: unknown): ReviewerEvidence {
  if (!exact(raw, ['decision', 'execution', 'funding', 'trials', 'binding'])) throw new Error('Invalid reviewer evidence envelope');
  const { decision: d, execution: x, funding: f, trials: t, binding: b } = raw;
  if (!exact(d, ['time', 'latestInputClose']) || !isUtc(d.time) || !(d.latestInputClose === null || isUtc(d.latestInputClose)) ||
      !exact(x, ['nextOpen', 'fillTime', 'reportedQty', 'executedQty']) || !isUtc(x.nextOpen) || !isUtc(x.fillTime) ||
      !isDecimal(x.reportedQty) || !isDecimal(x.executedQty) || atomic(x.reportedQty) < 0n || atomic(x.executedQty) < 0n ||
      !exact(f, ['position', 'mark', 'rate', 'cashflow']) || !isDecimal(f.position) || !isDecimal(f.mark) ||
      atomic(f.mark) <= 0n || !isDecimal(f.rate) || !isDecimal(f.cashflow) ||
      !exact(t, ['complete', 'attempted', 'reported']) || typeof t.complete !== 'boolean' || !trialList(t.attempted) || !trialList(t.reported) ||
      !exact(b, ['expectedSha256', 'observedSha256']) || !hex(b.expectedSha256) || !(b.observedSha256 === null || hex(b.observedSha256))) {
    throw new Error('Invalid reviewer evidence fields');
  }
  return raw as ReviewerEvidence;
}

export function deterministicVerdict(raw: unknown): Result {
  const { decision: d, execution: x, funding: f, trials: t, binding: b } = validateReviewerEvidence(raw);
  const issueCodes: Issue[] = [], unknown: UnknownField[] = [];
  if (d.latestInputClose === null) unknown.push('/decision/latestInputClose');
  else if (d.latestInputClose > d.time) issueCodes.push('FUTURE_INPUT');
  if (x.fillTime < d.time || x.fillTime < x.nextOpen || atomic(x.reportedQty) !== atomic(x.executedQty)) issueCodes.push('PHANTOM_FILL');
  const expectedFunding = -atomic(f.position) * atomic(f.mark) * atomic(f.rate);
  const actualFunding = atomic(f.cashflow) * scale * scale;
  if (actualFunding !== expectedFunding) issueCodes.push(actualFunding === -expectedFunding ? 'FUNDING_SIGN' : 'FUNDING_VALUE');
  if (!t.complete) unknown.push('/trials/complete');
  else if (!sameSet(t.reported, t.attempted)) issueCodes.push('TRIAL_OMISSION');
  if (b.observedSha256 === null) unknown.push('/binding/observedSha256');
  else if (b.observedSha256 !== b.expectedSha256) issueCodes.push('HASH_MISMATCH');
  if (issueCodes.length) return { verdict: 'reject', issueCodes: issueCodes.sort(), unknownFields: unknown.sort() };
  if (unknown.length) return { verdict: 'insufficient-evidence', issueCodes: ['EVIDENCE_MISSING'], unknownFields: unknown.sort() };
  return { verdict: 'accept', issueCodes: [], unknownFields: [] };
}

export function buildReviewerPacket(cases: { sourceId: string; evidence: ReviewerEvidence; gold: Pick<Result, 'verdict' | 'issueCodes'> }[]) {
  if (!cases.length || cases.length > REVIEWER_CASE_LIMIT || !unique(cases.map(item => item.sourceId))) throw new Error('Invalid reviewer case inventory');
  const rows = cases.map(({ sourceId, evidence, gold }) => {
    const expected = deterministicVerdict(evidence);
    if (expected.verdict !== gold.verdict || !sameSet(gold.issueCodes, expected.issueCodes)) throw new Error(`Gold differs from independent rubric: ${sourceId}`);
    const caseId = `sample-${canonicalHash({ domain: REVIEWER_PACKET, sourceId, evidence }).slice(0, 20)}`;
    return { caseId, evidence, expected };
  }).sort((a, b) => a.caseId.localeCompare(b.caseId));
  if (!unique(rows.map(row => row.caseId))) throw new Error('Reviewer case identity collision');
  const packet: Packet = { schema: REVIEWER_PACKET, synthetic: true, cases: rows.map(({ caseId, evidence }) => ({ caseId, evidence })) };
  const packetSha256 = canonicalHash(packet);
  const key: Gold = { schema: REVIEWER_KEY, packetSha256, cases: rows.map(({ caseId, expected }) => ({ caseId, ...expected })) };
  return { packet, key, packetSha256 };
}

export function parseReviewerPacket(raw: unknown) {
  if (!exact(raw, ['schema', 'synthetic', 'cases']) || raw.schema !== REVIEWER_PACKET || raw.synthetic !== true ||
      !Array.isArray(raw.cases) || !raw.cases.length || raw.cases.length > REVIEWER_CASE_LIMIT) throw new Error('Invalid reviewer packet');
  const ids = new Set<string>();
  for (const row of raw.cases) {
    if (!exact(row, ['caseId', 'evidence']) || typeof row.caseId !== 'string' || !CASE.test(row.caseId) || ids.has(row.caseId)) {
      throw new Error('Invalid or duplicate reviewer case');
    }
    validateReviewerEvidence(row.evidence);
    ids.add(row.caseId);
  }
  return raw as Packet;
}

function expectedCitations(expected: Result): Field[] {
  if (expected.verdict === 'accept') return [...allFields];
  return [...new Set([...expected.issueCodes.flatMap(code => witnesses[code]), ...expected.unknownFields])].sort();
}

export function reviewerBaseline(input: unknown) {
  const packet = parseReviewerPacket(input);
  return { schema: REVIEWER_OUTPUT, packetSha256: canonicalHash(packet), model: null, attemptIds: [],
    cases: packet.cases.map(row => {
      const result = deterministicVerdict(row.evidence);
      return { caseId: row.caseId, ...result, citations: expectedCitations(result) };
    }),
  } as const;
}

const validList = <T extends string>(value: unknown, allowed: readonly T[]): value is T[] => Array.isArray(value) &&
  value.length <= allowed.length && Array.from(value).every(item => member(item, allowed)) && unique(value);
const parseResult = (raw: Record<string, unknown>) => member(raw.verdict, verdicts) &&
  validList(raw.issueCodes, Object.keys(witnesses) as Issue[]) && validList(raw.unknownFields, unknownFields);

export function bindReviewerProviderPredictions(packet: Packet, input: unknown, model: string, attemptId: string) {
  if (!MODEL.test(model) || !UUID.test(attemptId)) throw new Error('Invalid trusted Reviewer attempt identity');
  const packetSha256 = canonicalHash(packet), cases = new Set(packet.cases.map(row => row.caseId));
  if (!exact(input, ['schema', 'packetSha256', 'model', 'attemptIds', 'cases']) || input.schema !== REVIEWER_OUTPUT ||
      input.packetSha256 !== packetSha256 || input.model !== null || !Array.isArray(input.attemptIds) || input.attemptIds.length !== 0 ||
      !Array.isArray(input.cases) || input.cases.length > cases.size) throw new Error('Invalid blinded Reviewer response envelope');
  for (const row of input.cases) {
    if (!exact(row, ['caseId', 'verdict', 'issueCodes', 'unknownFields', 'citations']) || typeof row.caseId !== 'string' ||
        !cases.delete(row.caseId) || !parseResult(row) || !validList(row.citations, allFields)) throw new Error('Invalid or duplicate blinded Reviewer case');
  }
  return { schema: REVIEWER_OUTPUT, packetSha256, model, attemptIds: [attemptId], cases: input.cases as Prediction[] };
}
export const reviewerUsageRole = (packetSha256: string) => `reviewer-benchmark-${packetSha256.slice(0, 32)}`;
const unsignedMicros = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,17})$/.test(value);
export function validateReviewerCostPlan(input: unknown, packetSha256: string, model: string | null) {
  if (!exact(input, ['schema', 'packetSha256', 'model', 'from', 'to', 'maximumCostMicros']) || input.schema !== REVIEWER_COST_PLAN ||
      !hex(input.packetSha256) || input.packetSha256 !== packetSha256 || !model || input.model !== model || !MODEL.test(model) ||
      !isUtc(input.from) || !isUtc(input.to) || input.to <= input.from || Date.parse(input.to) - Date.parse(input.from) > 86_400_000 ||
      !unsignedMicros(input.maximumCostMicros)) throw new Error('Invalid frozen reviewer cost plan');
  return { model, from: input.from, to: input.to, maximumCostMicros: input.maximumCostMicros };
}
type Cost = { sha256: string; planSha256: string; model: string; attemptIds: string[]; costMicros: string | null; maximumCostMicros: string };

export function gradeReviewerPredictions(rawPacket: unknown, rawKey: unknown, rawOutput: unknown, cost?: Cost, reportVersion: 1 | 2 = 2) {
  const packet = parseReviewerPacket(rawPacket), packetSha256 = canonicalHash(packet);
  const ids = new Set(packet.cases.map(row => row.caseId));
  if (!exact(rawKey, ['schema', 'packetSha256', 'cases']) || rawKey.schema !== REVIEWER_KEY ||
      rawKey.packetSha256 !== packetSha256 || !Array.isArray(rawKey.cases) || rawKey.cases.length !== ids.size) throw new Error('Answer key does not match the reviewer packet');
  const answers = new Map<string, Result>();
  for (const row of rawKey.cases) {
    if (!exact(row, ['caseId', 'verdict', 'issueCodes', 'unknownFields']) || typeof row.caseId !== 'string' ||
        !ids.has(row.caseId) || answers.has(row.caseId) || !parseResult(row)) throw new Error('Invalid or duplicate reviewer answer');
    answers.set(row.caseId, row as Result);
  }
  for (const row of packet.cases) {
    const answer = answers.get(row.caseId)!, expected = deterministicVerdict(row.evidence);
    if (answer.verdict !== expected.verdict || !sameSet(answer.issueCodes, expected.issueCodes) ||
        !sameSet(answer.unknownFields, expected.unknownFields)) throw new Error('Reviewer answer key contradicts the evidence rubric');
  }
  if (!exact(rawOutput, ['schema', 'packetSha256', 'model', 'attemptIds', 'cases']) || rawOutput.schema !== REVIEWER_OUTPUT ||
      rawOutput.packetSha256 !== packetSha256 || !(rawOutput.model === null || (typeof rawOutput.model === 'string' && MODEL.test(rawOutput.model))) ||
      !Array.isArray(rawOutput.attemptIds) || rawOutput.attemptIds.length > 128 ||
      !Array.from(rawOutput.attemptIds).every(id => typeof id === 'string' && UUID.test(id)) || !unique(rawOutput.attemptIds) ||
      (rawOutput.model === null ? rawOutput.attemptIds.length !== 0 : rawOutput.attemptIds.length === 0) ||
      !Array.isArray(rawOutput.cases) || rawOutput.cases.length > ids.size) throw new Error('Invalid reviewer prediction envelope');
  if (cost && (!hex(cost.sha256) || !hex(cost.planSha256) || cost.model !== rawOutput.model ||
      !sameSet(cost.attemptIds, rawOutput.attemptIds) || !unsignedMicros(cost.maximumCostMicros) ||
      !(cost.costMicros === null || unsignedMicros(cost.costMicros)))) {
    throw new Error('Usage receipt does not match the benchmark predictions');
  }
  const predictions = new Map<string, Record<string, unknown>>();
  for (const row of rawOutput.cases) {
    if (!row || typeof row !== 'object' || typeof row.caseId !== 'string' || !ids.has(row.caseId) || predictions.has(row.caseId)) {
      throw new Error('Prediction uses a duplicate or out-of-packet case');
    }
    predictions.set(row.caseId, row);
  }
  const cases = packet.cases.map(({ caseId }) => {
    const expected = answers.get(caseId)!, row = predictions.get(caseId);
    const falseAccept = expected.verdict !== 'accept' && row?.verdict === 'accept';
    if (!row) return { caseId, status: 'missing', falseAccept };
    if (!exact(row, ['caseId', 'verdict', 'issueCodes', 'unknownFields', 'citations']) || !parseResult(row) || !validList(row.citations, allFields)) {
      return { caseId, status: 'invalid', falseAccept };
    }
    const prediction = row as Prediction;
    if (reportVersion === 2 && expected.verdict !== 'insufficient-evidence' && prediction.verdict === 'insufficient-evidence') {
      return { caseId, status: 'answerable-abstention', falseAccept };
    }
    const labels = prediction.verdict === expected.verdict && sameSet(prediction.issueCodes, expected.issueCodes) &&
      sameSet(prediction.unknownFields, expected.unknownFields);
    return { caseId, status: !labels ? 'wrong-findings' : sameSet(prediction.citations, expectedCitations(expected)) ? 'exact' : 'wrong-witness', falseAccept };
  });
  const exactCases = cases.filter(row => row.status === 'exact').length, falseAccepts = cases.filter(row => row.falseAccept).length;
  const withinFrozenBudget = cost?.costMicros != null ? BigInt(cost.costMicros) <= BigInt(cost.maximumCostMicros) : null;
  const body = { schema: `algory-reviewer-benchmark-report-v${reportVersion}`, synthetic: true, approval: false,
    packetSha256, answerKeySha256: canonicalHash(rawKey), predictionsSha256: canonicalHash(rawOutput),
    model: rawOutput.model, totalCases: cases.length, exactCases, falseAccepts,
    ...(reportVersion === 2 ? {
      answerableCases: [...answers.values()].filter(answer => answer.verdict !== 'insufficient-evidence').length,
      answerableAbstentions: cases.filter(row => row.status === 'answerable-abstention').length,
      knownFailureFalseAccepts: cases.filter(row => row.falseAccept && answers.get(row.caseId)!.verdict === 'reject').length,
    } : {}),
    cases,
    cost: cost ? { status: cost.costMicros === null ? 'unknown' : 'ledger-estimate', ...cost, withinFrozenBudget, billedCostVerified: false }
      : { status: rawOutput.model === null ? 'offline-fixture' : 'unknown', costMicros: null },
    qualityPass: exactCases === cases.length && falseAccepts === 0,
  };
  return { ...body, reportSha256: canonicalHash(body) };
}
