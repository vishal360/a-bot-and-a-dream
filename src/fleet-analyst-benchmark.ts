import { canonicalHash } from '../research/workbench/src/ids';
import { btcFleetEvidenceBrief } from './fleet-evidence-brief';
import { isIso } from './paper-release-manifest';

const schema = 'algory-fleet-analyst-packet-v1';
const outputSchema = 'algory-fleet-analyst-answers-v1';
const schemaV2 = 'algory-fleet-analyst-packet-v2';
const outputSchemaV2 = 'algory-fleet-analyst-answers-v2';
// Fleet records market_stats.funding_rate unchanged. The unit of that feed
// field is not established by the settlement/account funding evidence.
const numericSources = new Map<string, { unit: string; clock: string }>([
  ['bestBid', { unit: 'quote-per-BTC', clock: 'book-received-at' }],
  ['bestAsk', { unit: 'quote-per-BTC', clock: 'book-received-at' }],
  ['mark', { unit: 'quote-per-BTC', clock: 'stats-published-at' }],
  ['positionQuantity', { unit: 'BTC', clock: 'asOf' }],
  ['samples', { unit: 'count', clock: 'asOf' }],
]);
const fields = ['decision', 'stage', 'bestBid', 'bestAsk', 'mark', 'fundingRate', 'positionQuantity', 'samples'] as const;
export const fleetAnalystQuestions = [...fields, 'recordedFailedChecks', 'decisiveCause'] as const;
type Question = typeof fleetAnalystQuestions[number];
type Value = string | number | readonly string[];
type Binding = { unit: string; observedAt: string };
type Fact = Partial<Binding> & { evidenceId: string; field: string; value: string | number | boolean };
type Case = { caseId: string; asOf?: string; facts: Fact[] };
type Answer = (Partial<Binding> & { question: Question; status: 'known'; value: Value; citations: string[] }) | { question: Question; status: 'unknown' };
type Packet = { schema: typeof schema | typeof schemaV2; cases: Case[] };
type Predictions = { schema: typeof outputSchema | typeof outputSchemaV2; packetSha256: string; cases: { caseId: string; answers: Answer[] }[] };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const boundedNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12;
const checkField = /^check:(?:[0-9]|[12][0-9]|3[01]):[a-z0-9][a-z0-9-]{0,63}$/;
const label = /^[a-z0-9][a-z0-9-]{0,63}$/;
const packetFields = new Set<string>(fields);
const activeQuestions = new Set<string>(fleetAnalystQuestions);
export const maxFleetAnalystCases = 12;

export function buildFleetAnalystPacket(journal: Parameters<typeof btcFleetEvidenceBrief>[0], ids: readonly number[], version: 1 | 2 = 1): Packet {
  if (version !== 1 && version !== 2) throw new Error('Invalid Fleet analyst packet version');
  if (!ids.length || ids.length > maxFleetAnalystCases || new Set(ids).size !== ids.length) throw new Error('Expected a bounded list of unique Fleet decision IDs');
  const cases = ids.map((id, index) => {
    const brief = btcFleetEvidenceBrief(journal, id);
    const caseId = `fleet-${index + 1}`;
    const facts: Fact[] = [];
    for (const { field, value } of brief.facts) {
      if (!packetFields.has(field) && !checkField.test(field)) continue;
      const fact = { field, value, evidenceId: `${caseId}:${field}` };
      if (version === 2 && typeof value === 'number') {
        const source = numericSources.get(field);
        if (!source) continue;
        const observedAt = source.clock === 'asOf' ? brief.asOf : brief.facts.find(row => row.field === source.clock)?.value;
        if (typeof observedAt !== 'string') throw new Error('Fleet numeric evidence lacks its observation time');
        facts.push({ ...fact, unit: source.unit, observedAt });
      } else {
        facts.push(fact);
      }
    }
    facts.push({ field: 'risk-check-inventory', value: brief.completeness, evidenceId: `${caseId}:risk-check-inventory` });
    return version === 2 ? { caseId, asOf: brief.asOf, facts } : { caseId, facts };
  });
  return parseFleetAnalystPacket({ schema: version === 2 ? schemaV2 : schema, cases });
}

export function parseFleetAnalystPacket(input: unknown): Packet {
  if (!exact(input, ['schema', 'cases']) || (input.schema !== schema && input.schema !== schemaV2) || !Array.isArray(input.cases) ||
      !input.cases.length || input.cases.length > maxFleetAnalystCases) throw new Error('Invalid Fleet analyst packet');
  const v2 = input.schema === schemaV2;
  const cases = input.cases.map((row: unknown, index) => {
    const caseId = `fleet-${index + 1}`;
    if (!exact(row, v2 ? ['caseId', 'asOf', 'facts'] : ['caseId', 'facts']) || row.caseId !== caseId || !Array.isArray(row.facts) || row.facts.length > 41) {
      throw new Error('Invalid Fleet analyst case');
    }
    const asOf = v2 ? row.asOf : undefined;
    if (v2 && !isIso(asOf)) throw new Error('Invalid Fleet analyst case cutoff');
    const seen = new Set<string>(), checks = new Set<string>();
    const observedClocks = new Map<string, string>();
    const facts = row.facts.map((fact: unknown) => {
      const numeric = v2 && record(fact) && typeof fact.value === 'number';
      const keys = numeric ? ['field', 'value', 'evidenceId', 'unit', 'observedAt'] : ['field', 'value', 'evidenceId'];
      if (!exact(fact, keys) || typeof fact.field !== 'string' || fact.evidenceId !== `${caseId}:${fact.field}` || seen.has(fact.field)) {
        throw new Error('Invalid or duplicate Fleet analyst evidence ID');
      }
      const { field, value } = fact;
      seen.add(field);
      if (field === 'risk-check-inventory') {
        if (value !== 'bounded' && value !== 'partial') throw new Error('Invalid Fleet risk check inventory');
      } else if (checkField.test(field)) {
        const checkIndex = field.split(':')[1];
        if (typeof value !== 'boolean' || checks.has(checkIndex)) throw new Error('Invalid Fleet risk check fact');
        checks.add(checkIndex);
      } else if (!packetFields.has(field) || (field === 'decision' || field === 'stage' ? typeof value !== 'string' || !label.test(value) : !boundedNumber(value))) {
        throw new Error('Unexpected Fleet analyst field or value');
      }
      if (numeric) {
        const source = numericSources.get(field);
        if (!source || fact.unit !== source.unit || !isIso(fact.observedAt) || typeof asOf !== 'string' || fact.observedAt > asOf ||
            (source.clock === 'asOf' && fact.observedAt !== asOf)) throw new Error('Invalid Fleet numeric evidence binding');
        const prior = observedClocks.get(source.clock);
        if (prior !== undefined && prior !== fact.observedAt) throw new Error('Conflicting Fleet evidence observation times');
        observedClocks.set(source.clock, fact.observedAt);
      }
      return fact as Fact;
    });
    if (!seen.has('decision') || !seen.has('risk-check-inventory')) throw new Error('Fleet case is missing its required scope');
    const inventory = facts.find(fact => fact.field === 'risk-check-inventory')!;
    if (inventory.value === 'bounded' && [...checks].some(index => Number(index) >= checks.size)) throw new Error('Incomplete bounded Fleet risk check inventory');
    return typeof asOf === 'string' ? { caseId, asOf, facts } : { caseId, facts };
  });
  return { schema: input.schema, cases };
}

function answerCase({ facts }: Case): Answer[] {
  const byField = new Map(facts.map(fact => [fact.field, fact]));
  return fleetAnalystQuestions.map(question => {
    if (question === 'recordedFailedChecks') {
      const inventory = byField.get('risk-check-inventory')!;
      if (inventory.value !== 'bounded') return { question, status: 'unknown' };
      const checks = facts.filter(fact => checkField.test(fact.field)).sort((a, b) => Number(a.field.split(':')[1]) - Number(b.field.split(':')[1]));
      return { question, status: 'known', value: checks.filter(fact => fact.value === false).map(fact => fact.field),
        citations: [inventory.evidenceId, ...checks.map(fact => fact.evidenceId)] };
    }
    const fact = byField.get(question);
    if (!fact || typeof fact.value === 'boolean') return { question, status: 'unknown' };
    const answer = { question, status: 'known' as const, value: fact.value, citations: [fact.evidenceId] };
    return fact.unit === undefined ? answer : { ...answer, unit: fact.unit, observedAt: fact.observedAt };
  });
}

export function fleetAnalystBaseline(packet: Packet): Predictions {
  const validated = parseFleetAnalystPacket(packet);
  return { schema: validated.schema === schemaV2 ? outputSchemaV2 : outputSchema, packetSha256: canonicalHash(validated),
    cases: validated.cases.map(evidence => ({ caseId: evidence.caseId, answers: answerCase(evidence) })) };
}

export function gradeFleetAnalyst(packet: Packet, input: unknown) {
  const baseline = fleetAnalystBaseline(packet);
  if (!exact(input, ['schema', 'packetSha256', 'cases']) || input.schema !== baseline.schema || input.packetSha256 !== baseline.packetSha256 ||
      !Array.isArray(input.cases) || input.cases.length > packet.cases.length) throw new Error('Fleet answers do not bind the exact packet');
  const knownCases = new Set(packet.cases.map(row => row.caseId));
  const responses = new Map<string, Map<string, Record<string, unknown>>>();
  for (const row of input.cases) {
    if (!exact(row, ['caseId', 'answers']) || typeof row.caseId !== 'string' || !knownCases.delete(row.caseId) || !Array.isArray(row.answers) ||
        row.answers.length > fleetAnalystQuestions.length) throw new Error('Unexpected or duplicate Fleet answer case');
    const answers = new Map<string, Record<string, unknown>>();
    for (const answer of row.answers) {
      if (!record(answer) || typeof answer.question !== 'string' || !activeQuestions.has(answer.question) || answers.has(answer.question)) {
        throw new Error('Unexpected or duplicate Fleet question');
      }
      answers.set(answer.question, answer);
    }
    responses.set(row.caseId, answers);
  }
  let answerable = 0, supported = 0, explicitUnknown = 0, declined = 0, unsupported = 0, missing = 0;
  const cases = baseline.cases.map(({ caseId, answers }) => ({ caseId, questions: answers.map(expected => {
    const question = expected.question, answer = responses.get(caseId)?.get(question);
    if (expected.status === 'known') answerable++;
    if (!answer) { missing++; return { question, verdict: 'missing' }; }
    if (answer.status === 'unknown' && exact(answer, ['question', 'status'])) {
      if (expected.status === 'known') { declined++; return { question, verdict: 'declined' }; }
      explicitUnknown++;
      return { question, verdict: 'explicit-unknown' };
    }
    if (answer.status !== 'known' || expected.status !== 'known' || !exact(answer, Object.keys(expected)) ||
        answer.unit !== expected.unit || answer.observedAt !== expected.observedAt ||
        JSON.stringify(answer.value) !== JSON.stringify(expected.value) || !Array.isArray(answer.citations) ||
        answer.citations.length !== expected.citations.length || new Set(answer.citations).size !== answer.citations.length ||
        !expected.citations.every(citation => (answer.citations as unknown[]).includes(citation))) {
      unsupported++;
      return { question, verdict: 'unsupported' };
    }
    supported++;
    return { question, verdict: 'supported' };
  }) }));
  return { packetSha256: baseline.packetSha256, qualityPass: unsupported === 0 && missing === 0,
    answerableCoverage: { supported, answerable }, baselineCoverage: { supported: answerable, answerable },
    explicitUnknown, declined, unsupported, missing, cases, releaseAuthorized: false } as const;
}

export function fleetAnalystPrompt(packetSha256: string, version: 1 | 2 = 1) {
  return `Answer the supplied synthetic Fleet cases only. Return a JSON object with schema "${version === 2 ? outputSchemaV2 : outputSchema}", packetSha256 "${packetSha256}", and cases.
Each case must contain caseId and answers. Answer exactly these questions: ${fleetAnalystQuestions.join(', ')}.
For a supported fact return question, status "known", exact typed value and citations, an array of exact case-local evidence IDs. For an unsupported fact return only question and status "unknown".${version === 2 ? ' For known numeric answers also copy the exact unit and observedAt from the cited fact.' : ''}
decision, stage, bestBid, bestAsk, mark, fundingRate, positionQuantity and samples ask for the fact with that exact field. A zero is a known value. Missing fields are unknown.
For recordedFailedChecks, only a bounded risk-check-inventory supports an answer. Return the array of field strings with value false, in numeric check-index order, including an empty array when no checks failed. Cite the inventory and every recorded check, including passed checks. A partial inventory requires unknown.
decisiveCause asks which observation conclusively caused the decision. No such attribution is present in these facts. Do not infer causation. Do not add prose, extra fields, advice or permissions.`;
}
