/** Typed evidence and claim verification for one sealed, read-only BTC development trial. */
import { isIso } from './paper-release-manifest';
import { researchHash } from './research-lab';
import type { ResearchTrials } from './research-trials';
import { readSealedWorkbenchBtcDevelopment } from './workbench-btc-evidence';

const SCHEMA = 'algory-workbench-btc-development-brief-v1';
const AUTHORITY = { researchOnly: true, approval: false, paperAuthorized: false, ordersAuthorized: false } as const;
type Unit = 'boolean' | 'count' | 'epoch-ms' | 'basis-points' | 'quote-micros' | 'label';
type Value = string | number | boolean;
type Fact = { evidenceId: string; field: string; sha256: string; value: Value; unit: Unit };
type Unknown = { field: string; reason: 'outside-historical-simulation' | 'simulation-result-unavailable' };

export function buildWorkbenchBtcBrief(root: string, registry: ResearchTrials, request: { trialId: string; reportSha256: string; asOf: string }) {
  if (!/^[a-f0-9]{64}$/.test(request.reportSha256) || !isIso(request.asOf)) throw new Error('An independent report digest and canonical UTC cutoff are required');
  const entry = readSealedWorkbenchBtcDevelopment(root, registry, request.trialId);
  if (entry.reportSha256 !== request.reportSha256) throw new Error('Brief report differs from the caller’s retained seal');
  if (entry.sealedAt > request.asOf) throw new Error('Stage A result was sealed after the evidence cutoff');
  return projectWorkbenchBtcBrief(entry, request.asOf);
}

export function projectWorkbenchBtcBrief(entry: ReturnType<typeof readSealedWorkbenchBtcDevelopment>, asOf: string) {
  if (!isIso(asOf) || entry.sealedAt > asOf) throw new Error('Stage A result was sealed after the evidence cutoff');
  const facts: Fact[] = [], unknown: Unknown[] = [];
  const add = (source: 'plan' | 'report', field: string, value: Value, unit: Unit) => {
    const sha256 = source === 'plan' ? entry.planSha256 : entry.reportSha256;
    facts.push({ evidenceId: `stage-a:${entry.trialId}/${source}@${sha256}#${field}`, field, sha256, value, unit });
  };
  add('plan', 'development.window.fromMs', entry.facts.fromMs, 'epoch-ms');
  add('plan', 'development.window.toMs', entry.facts.toMs, 'epoch-ms');
  add('plan', 'policy.capitalMicros', String(entry.facts.capitalMicros), 'quote-micros');
  add('plan', 'policy.minimumExcessBps', entry.facts.minimumExcessBps, 'basis-points');
  add('plan', 'policy.maximumDrawdownBps', entry.facts.maximumDrawdownBps, 'basis-points');
  add('report', 'development.outcome', entry.outcome, 'label');
  for (const candidate of entry.facts.candidates) for (const scenario of candidate.scenarios) {
    const prefix = `candidate.${candidate.rule}.cost.${scenario.cost}`;
    add('report', `${prefix}.closedCycles`, scenario.closedCycles, 'count');
    add('report', `${prefix}.passed`, scenario.passed, 'boolean');
    for (const field of ['excessCashMicros', 'excessMatchedMicros', 'drawdownMicros'] as const) {
      const value = scenario[field];
      if (value !== null) add('report', `${prefix}.${field}`, value, 'quote-micros');
      else unknown.push({ field: `${prefix}.${field}`, reason: 'simulation-result-unavailable' });
    }
  }
  for (const field of ['actualFills', 'accountSettlement', 'prospectiveNetReturn']) unknown.push({ field, reason: 'outside-historical-simulation' });
  const packet = { schema: SCHEMA, trialId: entry.trialId, planSha256: entry.planSha256, reportSha256: entry.reportSha256,
    sealedAt: entry.sealedAt, asOf, facts, unknown, authority: AUTHORITY };
  return { ...packet, packetSha256: researchHash(packet) };
}

export function verifyWorkbenchBtcClaims(packet: Pick<ReturnType<typeof buildWorkbenchBtcBrief>, 'facts' | 'unknown' | 'packetSha256'>, raw: unknown) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 64) throw new Error('Expect a bounded array of BTC development claims');
  const facts = new Map(packet.facts.map(value => [value.evidenceId, value]));
  const unknowns = new Map(packet.unknown.map(value => [value.field, value.reason]));
  const seen = new Set<string>();
  const results = Array.from(raw, (item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { status: 'invalid-claim' as const, field: null };
    const claim = item as Record<string, unknown>;
    const count = Object.keys(claim).length;
    if (count === 4 && claim.claim === 'value' && typeof claim.evidenceId === 'string' && Object.hasOwn(claim, 'value') && Object.hasOwn(claim, 'unit')) {
      const fact = facts.get(claim.evidenceId);
      if (!fact) return { status: 'unbound-citation' as const, field: null };
      if (seen.has(fact.field)) return { status: 'duplicate-field' as const, field: fact.field };
      seen.add(fact.field);
      return { status: fact.value === claim.value && fact.unit === claim.unit ? 'supported' as const : 'wrong-value-or-unit' as const, field: fact.field };
    }
    if (count === 3 && claim.claim === 'unknown' && typeof claim.field === 'string' && typeof claim.reason === 'string') {
      const field = unknowns.has(claim.field) ? claim.field : null;
      if (!field || unknowns.get(field) !== claim.reason) return { status: 'unknown-not-supported' as const, field };
      if (seen.has(field)) return { status: 'duplicate-field' as const, field };
      seen.add(field);
      return { status: 'supported-unknown' as const, field };
    }
    return { status: 'invalid-claim' as const, field: null };
  });
  return { packetSha256: packet.packetSha256, valid: results.every(r => r.status === 'supported' || r.status === 'supported-unknown'), results, authority: AUTHORITY };
}
