/** Offline role contracts over sealed synthetic artifacts. The provider receives only data. */
import { EVIDENCE_LABEL, evidenceTools, validateRequest, type ArtifactSource, type Claim, type EvidenceFact, type Field } from './evidence-reader';
import type { ArtifactKind } from './workspace';
import { canonicalHash } from './ids';

const packetSchema = 'algory-workbench-role-packet-v1';
export const FIXTURE_ROLE_RESPONSE_SCHEMA = 'algory-workbench-role-response-v1';
const roleFields = {
  researcher: ['proposal.hypothesisSha256', 'proposal.strategyId', 'proposal.lookbackBars', 'proposal.thresholdUnits', 'proposal.ruleSign', 'proposal.planSteps'],
  reviewer: ['proposal.hypothesisSha256', 'result.trialId', 'result.bars', 'result.syntheticScoreUnits', 'result.positionChanges',
    'result.barsInMarket', 'result.maxSyntheticDrawdownUnits', 'binding.resultCitesProposal'],
} as const satisfies Record<string, readonly Field[]>;

export type FixtureRole = keyof typeof roleFields;
type RolePacket = {
  schema: typeof packetSchema; role: FixtureRole; synthetic: true; runId: string; asOf: string;
  requiredFields: Field[]; facts: EvidenceFact[];
};
export type FixtureRoleProvider = (packet: RolePacket) => unknown;

function claimFromFact(fact: EvidenceFact): Claim {
  return { claim: 'value', field: fact.field, value: fact.value, unit: fact.unit,
    citation: { runId: fact.runId, kind: fact.kind, sha256: fact.sha256, field: fact.field } };
}
export const deterministicRoleFixture: FixtureRoleProvider = packet => ({ schema: FIXTURE_ROLE_RESPONSE_SCHEMA, role: packet.role, claims: packet.facts.map(claimFromFact) });

export function rehearseFixtureRole(source: ArtifactSource, rawScope: unknown,
  run: { inputSha256: string; trialId: string }, role: FixtureRole, provider: FixtureRoleProvider = deterministicRoleFixture) {
  if (role !== 'researcher' && role !== 'reviewer') throw new Error('Unsupported fixture role');
  const scope = validateRequest(rawScope);
  const kinds: ArtifactKind[] = role === 'researcher' ? ['research-proposal'] : ['research-proposal', 'backtest-result'];
  if (scope.expected.length !== kinds.length || kinds.some(kind => !scope.expected.some(entry => entry.kind === kind))) {
    throw new Error(`Scope must pin exactly the ${role} artifacts`);
  }
  const tools = evidenceTools(source, scope), projection = tools.project();
  const fields: Field[] = [...roleFields[role]];
  const facts = projection.facts.filter(fact => fields.includes(fact.field));
  const packet: RolePacket = { schema: packetSchema, synthetic: true, role, runId: projection.runId, asOf: projection.asOf, requiredFields: fields, facts };
  const responseBase = { version: 1, synthetic: true as const, approval: false as const, label: EVIDENCE_LABEL, packet, packetSha256: canonicalHash(packet) };
  if (facts.length !== fields.length || facts.find(fact => fact.field === 'proposal.hypothesisSha256')?.value !== run.inputSha256 ||
      (role === 'reviewer' && (facts.find(fact => fact.field === 'result.trialId')?.value !== run.trialId ||
        facts.find(fact => fact.field === 'binding.resultCitesProposal')?.value !== true))) {
    return { ...responseBase, status: 'blocked-evidence', artifacts: projection.artifacts, validation: null } as const;
  }
  let raw: unknown;
  try { raw = provider(structuredClone(packet)); }
  catch { return { ...responseBase, status: 'provider-failed', validation: null } as const; }
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype ||
      Object.keys(raw).length !== 3 || !['schema', 'role', 'claims'].every(key => Object.hasOwn(raw, key))) {
    return { ...responseBase, status: 'invalid-response', validation: null } as const;
  }
  const response = raw as Record<string, unknown>;
  if (response.schema !== FIXTURE_ROLE_RESPONSE_SCHEMA || response.role !== role || !Array.isArray(response.claims) || response.claims.length !== fields.length) {
    return { ...responseBase, status: 'invalid-response', validation: null } as const;
  }
  const validation = tools.validate(response.claims);
  if (!validation.valid || validation.results.some(result => result.status !== 'supported' || result.field === null || !fields.includes(result.field))) {
    return { ...responseBase, status: 'invalid-claims', validation } as const;
  }
  const claims = structuredClone(response.claims) as Claim[];
  return { ...responseBase, status: 'validated-fixture', validation, claims, responseSha256: canonicalHash({ schema: FIXTURE_ROLE_RESPONSE_SCHEMA, role, claims }) } as const;
}
