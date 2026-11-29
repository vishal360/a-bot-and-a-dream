import { createHash } from 'node:crypto';

/**
 * Offline P2 paper-versus-research execution parity comparator.
 *
 * Pure: no Store, Paper, network, clock or filesystem access. Accepts two sanitized,
 * normalized traces (expected = declarative research expectation, observed = adapter
 * output from a real engine) and compares them fact by fact in exact integer atoms at
 * the declared venue precision. A report is NEVER a release or acceptance pass.
 *
 * Units:
 * - size atoms: 10^-sizeDecimals base units (venue size precision)
 * - price atoms: 10^-priceDecimals quote per base unit (venue price precision)
 * - micros: 10^-6 USDC (quote, fee, funding)
 * - funding value atoms: 10^-8 USDC per base unit (Lighter hourly funding `value`)
 * - requestedQuantity: canonical decimal string exactly as requested, because a
 *   request may itself violate venue precision (that is a rejection fact).
 */
export const PARITY_TRACE_SCHEMA = 'algory.paper-parity.trace.v1';
export const PARITY_REPORT_SCHEMA = 'algory.paper-parity.report.v1';

export type Unknown = { unknown: string };
export type Known<T> = T | Unknown;
export type Outcome = 'filled' | 'partial' | 'no-fill' | 'canceled' | 'rejected';
export type ExecutionLeg = { priceAtoms: string; sizeAtoms: string };
export type ParityVenue = { venue: 'lighter'; marketId: number; symbol: string; sizeDecimals: number; priceDecimals: number; quoteDecimals: 6; fundingValueDecimals: 8 };
export type AttemptFacts = {
  side: 'buy' | 'sell'; orderType: 'market' | 'limit'; requestedQuantity: string; limitPriceAtoms: Known<string | null>;
  outcome: Known<Outcome>; rejectCategory: Known<string | null>; effect: Known<'open' | 'reduce' | null>; leverage: Known<number | null>;
  filledSizeAtoms: Known<string>; canceledSizeAtoms: Known<string | null>; quoteMicros: Known<string>; feeMicros: Known<string>;
  executions: Known<ExecutionLeg[]>;
};
export type ParityAttempt = AttemptFacts & {
  intentId: string; attempt: number; clientOrderId: string;
  /** Observed-side evidence for traced policy explanations. Never compared directly. */
  policyEvidence?: { consumedLiquidityBefore?: Known<ExecutionLeg[]> };
};
export type LifecycleEvent =
  | { kind: 'claim' | 'reserve' | 'fill' | 'terminal'; intentId: string; attempt: number }
  | { kind: 'funding'; ordinal: number };
export type FundingFacts = { positionSizeAtoms: Known<string>; valuePerUnitAtoms: Known<string>; direction: Known<'long' | 'short'>; paymentMicros: Known<string> };
export type ParityFunding = FundingFacts & { ordinal: number };
export type ParityTotals = { feeMicros: Known<string>; fundingMicros: Known<string>; positionSizeAtoms: Known<string> };
export type IntegrityCheck = { check: string; ok: boolean; detail: string };
export type PolicyKind = 'persistent-consumed-liquidity';
export type PolicyDifference = {
  id: string; policy: PolicyKind; rationale: string;
  evidence: { intentId: string; attempt: number; consumedLiquidityBefore: ExecutionLeg[] };
  overrides: {
    attempts?: { intentId: string; attempt: number; facts: Partial<AttemptFacts> }[];
    funding?: { ordinal: number; facts: Partial<FundingFacts> }[];
    totals?: Partial<ParityTotals>;
    lifecycle?: LifecycleEvent[];
  };
};
export type ParityTrace = {
  schema: typeof PARITY_TRACE_SCHEMA; role: 'expected' | 'observed';
  source: { kind: 'declarative' | 'paper' | 'replay'; description: string };
  venue: ParityVenue; openingPositionSizeAtoms: Known<string>;
  attempts: ParityAttempt[]; lifecycle: Known<LifecycleEvent[]>; funding: Known<ParityFunding[]>; totals: ParityTotals;
  integrity?: IntegrityCheck[];
  /** Expected side only: named, evidence-gated alternative values. */
  policyDifferences?: PolicyDifference[];
};
export type Category = 'venue' | 'alignment' | 'order' | 'outcome' | 'execution' | 'lifecycle' | 'funding' | 'totals' | 'integrity' | 'consistency';
export type Resolution = 'explained' | 'unexplained' | 'unknown';
export type Divergence = { seq: number; category: Category; key: string; fact: string; expected: unknown; observed: unknown; resolution: Resolution; policyId: string | null; note: string };
export type PolicyStatus = { id: string; policy: PolicyKind; status: 'verified' | 'unverifiable' | 'refuted' | 'absent'; reason: string };
export type ParityStatus = 'exact-match' | 'explained-divergence' | 'inconclusive' | 'fail';
export type ParityReport = {
  schema: typeof PARITY_REPORT_SCHEMA; status: ParityStatus; parityPass: boolean;
  release: { eligible: false; acceptancePass: false; note: string };
  firstDivergence: (Divergence & { classification: string }) | null;
  divergences: Divergence[]; policies: PolicyStatus[];
  counts: { comparedFacts: number; equal: number; explained: number; unexplained: number; unknown: number };
  digests: { expected: string; observed: string };
};
export class ParityInputError extends Error {}

const ATTEMPT_FACTS = ['side', 'orderType', 'requestedQuantity', 'limitPriceAtoms', 'outcome', 'rejectCategory', 'effect', 'leverage',
  'filledSizeAtoms', 'canceledSizeAtoms', 'quoteMicros', 'feeMicros', 'executions'] as const satisfies readonly (keyof AttemptFacts)[];
const FUNDING_FACTS = ['positionSizeAtoms', 'valuePerUnitAtoms', 'direction', 'paymentMicros'] as const satisfies readonly (keyof FundingFacts)[];
const TOTAL_FACTS = ['feeMicros', 'fundingMicros', 'positionSizeAtoms'] as const satisfies readonly (keyof ParityTotals)[];
const OUTCOMES: Outcome[] = ['filled', 'partial', 'no-fill', 'canceled', 'rejected'];
const LIMITS = { attempts: 10000, legs: 5000, lifecycle: 60000, funding: 750, policies: 100, text: 500 };
const UNSIGNED = /^(0|[1-9]\d{0,30})$/, SIGNED = /^(0|-?[1-9]\d{0,30})$/, POSITIVE = /^[1-9]\d{0,30}$/;
const DECIMAL = /^(0|[1-9]\d{0,15})(\.\d{0,17}[1-9])?$/;
const INTENT = /^[a-z0-9][a-z0-9-]{0,47}$/, CLIENT = /^[a-zA-Z0-9-]{8,80}$/, POLICY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Stable JSON with sorted object keys; the only serialization used for equality and digests. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new ParityInputError('Non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).filter(k => (value as any)[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson((value as any)[k])}`).join(',')}}`;
}
export const parityDigest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
export const isUnknown = (v: unknown): v is Unknown => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as any).unknown === 'string';
export const unknown = (reason: string): Unknown => ({ unknown: reason.slice(0, LIMITS.text) });

// ---------- strict input validation (trust boundary) ----------
const fail = (path: string, message: string): never => { throw new ParityInputError(`${path}: ${message}`); };
function record(v: unknown, path: string, keys: string[], optional: string[] = []) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, 'object required');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!keys.includes(k) && !optional.includes(k)) fail(path, `unknown field ${JSON.stringify(k)}`);
  for (const k of keys) if (!(k in o)) fail(path, `missing field ${k}`);
  return o;
}
function text(v: unknown, path: string, max = LIMITS.text) {
  if (typeof v !== 'string' || !v.length || v.length > max) fail(path, `string of 1..${max} characters required`);
  if (/https?:\/\//i.test(v as string)) fail(path, 'URLs are not allowed in sanitized traces');
  return v as string;
}
function int(v: unknown, path: string, min: number, max: number) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) fail(path, `integer ${min}..${max} required`);
  return v as number;
}
function pattern(v: unknown, path: string, re: RegExp, what: string) {
  if (typeof v !== 'string' || !re.test(v)) fail(path, `${what} required`);
  return v as string;
}
function maybe<T>(v: unknown, path: string, check: (v: unknown, path: string) => T): Known<T> {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'unknown' in (v as object)) {
    record(v, path, ['unknown']); text((v as any).unknown, `${path}.unknown`);
    return v as Unknown;
  }
  return check(v, path);
}
const oneOf = <T extends string>(values: readonly T[]) => (v: unknown, path: string) => {
  if (!values.includes(v as T)) fail(path, `one of ${values.join('|')} required`);
  return v as T;
};
const nullable = <T>(check: (v: unknown, path: string) => T) => (v: unknown, path: string) => v === null ? null : check(v, path);
const unsigned = (v: unknown, path: string) => pattern(v, path, UNSIGNED, 'canonical unsigned integer atom string');
const signed = (v: unknown, path: string) => pattern(v, path, SIGNED, 'canonical signed integer atom string');
function legs(v: unknown, path: string): ExecutionLeg[] {
  if (!Array.isArray(v) || v.length > LIMITS.legs) fail(path, `array of at most ${LIMITS.legs} legs required`);
  return (v as unknown[]).map((leg, i) => {
    const o = record(leg, `${path}[${i}]`, ['priceAtoms', 'sizeAtoms']);
    pattern(o.priceAtoms, `${path}[${i}].priceAtoms`, POSITIVE, 'positive price atoms');
    pattern(o.sizeAtoms, `${path}[${i}].sizeAtoms`, POSITIVE, 'positive size atoms');
    return o as ExecutionLeg;
  });
}
const FACT_CHECKS: { [K in keyof AttemptFacts]: (v: unknown, path: string) => unknown } = {
  side: oneOf(['buy', 'sell'] as const), orderType: oneOf(['market', 'limit'] as const),
  requestedQuantity: (v, p) => { const s = pattern(v, p, DECIMAL, 'canonical positive decimal'); if (s === '0') fail(p, 'positive quantity required'); return s; },
  limitPriceAtoms: (v, p) => maybe(v, p, nullable((x, q) => pattern(x, q, POSITIVE, 'positive price atoms'))),
  outcome: (v, p) => maybe(v, p, oneOf(OUTCOMES)),
  rejectCategory: (v, p) => maybe(v, p, nullable((x, q) => pattern(x, q, /^[a-z0-9][a-z0-9-]{0,63}$/, 'reject category'))),
  effect: (v, p) => maybe(v, p, nullable(oneOf(['open', 'reduce'] as const))),
  leverage: (v, p) => maybe(v, p, nullable((x, q) => int(x, q, 1, 100))),
  filledSizeAtoms: (v, p) => maybe(v, p, unsigned), canceledSizeAtoms: (v, p) => maybe(v, p, nullable(unsigned)),
  quoteMicros: (v, p) => maybe(v, p, unsigned), feeMicros: (v, p) => maybe(v, p, unsigned), executions: (v, p) => maybe(v, p, legs),
};
const FUNDING_CHECKS: { [K in keyof FundingFacts]: (v: unknown, path: string) => unknown } = {
  positionSizeAtoms: (v, p) => maybe(v, p, signed), valuePerUnitAtoms: (v, p) => maybe(v, p, unsigned),
  direction: (v, p) => maybe(v, p, oneOf(['long', 'short'] as const)), paymentMicros: (v, p) => maybe(v, p, signed),
};
const TOTAL_CHECKS: { [K in keyof ParityTotals]: (v: unknown, path: string) => unknown } = {
  feeMicros: (v, p) => maybe(v, p, unsigned), fundingMicros: (v, p) => maybe(v, p, signed), positionSizeAtoms: (v, p) => maybe(v, p, signed),
};
function lifecycleEvents(v: unknown, path: string): LifecycleEvent[] {
  if (!Array.isArray(v) || v.length > LIMITS.lifecycle) fail(path, 'bounded lifecycle array required');
  return (v as unknown[]).map((e, i) => {
    const p = `${path}[${i}]`;
    if ((e as any)?.kind === 'funding') { const o = record(e, p, ['kind', 'ordinal']); int(o.ordinal, `${p}.ordinal`, 1, LIMITS.funding); return o as LifecycleEvent; }
    const o = record(e, p, ['kind', 'intentId', 'attempt']);
    oneOf(['claim', 'reserve', 'fill', 'terminal'] as const)(o.kind, `${p}.kind`);
    pattern(o.intentId, `${p}.intentId`, INTENT, 'intent id'); int(o.attempt, `${p}.attempt`, 1, 999);
    return o as LifecycleEvent;
  });
}
function partial(v: unknown, path: string, checks: Record<string, (v: unknown, p: string) => unknown>) {
  const o = record(v, path, [], Object.keys(checks));
  if (!Object.keys(o).length) fail(path, 'at least one override fact required');
  for (const [k, value] of Object.entries(o)) checks[k](value, `${path}.${k}`);
  return o;
}
const attemptKey = (a: { intentId: string; attempt: number }) => `${a.intentId}#${a.attempt}`;

export function validateParityTrace(input: unknown, role: 'expected' | 'observed'): ParityTrace {
  const t = record(input, role, ['schema', 'role', 'source', 'venue', 'openingPositionSizeAtoms', 'attempts', 'lifecycle', 'funding', 'totals'], ['integrity', 'policyDifferences']);
  if (t.schema !== PARITY_TRACE_SCHEMA) fail(`${role}.schema`, `${PARITY_TRACE_SCHEMA} required`);
  if (t.role !== role) fail(`${role}.role`, `${role} trace required in this position`);
  const source = record(t.source, `${role}.source`, ['kind', 'description']);
  oneOf(['declarative', 'paper', 'replay'] as const)(source.kind, `${role}.source.kind`); text(source.description, `${role}.source.description`);
  if (role === 'expected' && source.kind !== 'declarative') fail(`${role}.source.kind`, 'expected side must be declarative');
  const venue = record(t.venue, `${role}.venue`, ['venue', 'marketId', 'symbol', 'sizeDecimals', 'priceDecimals', 'quoteDecimals', 'fundingValueDecimals']);
  if (venue.venue !== 'lighter' || venue.quoteDecimals !== 6 || venue.fundingValueDecimals !== 8) fail(`${role}.venue`, 'lighter venue with 6 quote and 8 funding decimals required');
  int(venue.marketId, `${role}.venue.marketId`, 0, Number.MAX_SAFE_INTEGER); pattern(venue.symbol, `${role}.venue.symbol`, /^[A-Z0-9]{1,16}$/, 'symbol');
  int(venue.sizeDecimals, `${role}.venue.sizeDecimals`, 0, 8); int(venue.priceDecimals, `${role}.venue.priceDecimals`, 0, 8);
  maybe(t.openingPositionSizeAtoms, `${role}.openingPositionSizeAtoms`, signed);
  if (!Array.isArray(t.attempts) || t.attempts.length > LIMITS.attempts) fail(`${role}.attempts`, `array of at most ${LIMITS.attempts} required`);
  const keys = new Set<string>(), clients = new Set<string>();
  (t.attempts as unknown[]).forEach((a, i) => {
    const p = `${role}.attempts[${i}]`, o = record(a, p, ['intentId', 'attempt', 'clientOrderId', ...ATTEMPT_FACTS], ['policyEvidence']);
    pattern(o.intentId, `${p}.intentId`, INTENT, 'intent id'); int(o.attempt, `${p}.attempt`, 1, 999); pattern(o.clientOrderId, `${p}.clientOrderId`, CLIENT, 'client order id');
    for (const k of ATTEMPT_FACTS) FACT_CHECKS[k](o[k], `${p}.${k}`);
    if ((o.orderType === 'limit') !== (o.limitPriceAtoms !== null)) fail(`${p}.limitPriceAtoms`, 'limit orders require, and market orders forbid, a limit price');
    if (o.policyEvidence !== undefined) {
      if (role !== 'observed') fail(`${p}.policyEvidence`, 'observed side only');
      const e = record(o.policyEvidence, `${p}.policyEvidence`, [], ['consumedLiquidityBefore']);
      if (e.consumedLiquidityBefore !== undefined) maybe(e.consumedLiquidityBefore, `${p}.policyEvidence.consumedLiquidityBefore`, legs);
    }
    const key = attemptKey(o as any);
    if (keys.has(key)) fail(p, `duplicate intent/attempt ${key}`);
    if (clients.has(o.clientOrderId as string)) fail(p, 'duplicate client order id');
    keys.add(key); clients.add(o.clientOrderId as string);
  });
  maybe(t.lifecycle, `${role}.lifecycle`, lifecycleEvents);
  maybe(t.funding, `${role}.funding`, (v, p) => {
    if (!Array.isArray(v) || v.length > LIMITS.funding) fail(p, 'bounded funding array required');
    return (v as unknown[]).map((f, i) => {
      const o = record(f, `${p}[${i}]`, ['ordinal', ...FUNDING_FACTS]);
      if (int(o.ordinal, `${p}[${i}].ordinal`, 1, LIMITS.funding) !== i + 1) fail(`${p}[${i}].ordinal`, 'consecutive ordinals from 1 required');
      for (const k of FUNDING_FACTS) FUNDING_CHECKS[k](o[k], `${p}[${i}].${k}`);
      return o;
    });
  });
  const totals = record(t.totals, `${role}.totals`, [...TOTAL_FACTS]);
  for (const k of TOTAL_FACTS) TOTAL_CHECKS[k](totals[k], `${role}.totals.${k}`);
  if (t.integrity !== undefined) {
    if (!Array.isArray(t.integrity) || t.integrity.length > 1000) fail(`${role}.integrity`, 'bounded array required');
    (t.integrity as unknown[]).forEach((c, i) => {
      const o = record(c, `${role}.integrity[${i}]`, ['check', 'ok', 'detail']);
      pattern(o.check, `${role}.integrity[${i}].check`, /^[a-z0-9][a-z0-9-]{0,63}$/, 'check id');
      if (typeof o.ok !== 'boolean') fail(`${role}.integrity[${i}].ok`, 'boolean required');
      text(o.detail, `${role}.integrity[${i}].detail`);
    });
  }
  if (t.policyDifferences !== undefined) {
    if (role !== 'expected') fail(`${role}.policyDifferences`, 'expected side only; observed engines cannot explain themselves');
    if (!Array.isArray(t.policyDifferences) || t.policyDifferences.length > LIMITS.policies) fail(`${role}.policyDifferences`, 'bounded array required');
    const ids = new Set<string>();
    (t.policyDifferences as unknown[]).forEach((d, i) => {
      const p = `${role}.policyDifferences[${i}]`, o = record(d, p, ['id', 'policy', 'rationale', 'evidence', 'overrides']);
      const id = pattern(o.id, `${p}.id`, POLICY_ID, 'policy id');
      if (ids.has(id)) fail(`${p}.id`, 'duplicate policy id'); ids.add(id);
      oneOf(['persistent-consumed-liquidity'] as const)(o.policy, `${p}.policy`); text(o.rationale, `${p}.rationale`);
      const e = record(o.evidence, `${p}.evidence`, ['intentId', 'attempt', 'consumedLiquidityBefore']);
      if (!keys.has(attemptKey(e as any))) fail(`${p}.evidence`, 'evidence must reference an expected attempt');
      legs(e.consumedLiquidityBefore, `${p}.evidence.consumedLiquidityBefore`);
      const ov = record(o.overrides, `${p}.overrides`, [], ['attempts', 'funding', 'totals', 'lifecycle']);
      if (ov.attempts !== undefined) {
        if (!Array.isArray(ov.attempts)) fail(`${p}.overrides.attempts`, 'array required');
        (ov.attempts as unknown[]).forEach((a, j) => {
          const q = `${p}.overrides.attempts[${j}]`, x = record(a, q, ['intentId', 'attempt', 'facts']);
          if (!keys.has(attemptKey(x as any))) fail(q, 'override must reference an expected attempt');
          partial(x.facts, `${q}.facts`, FACT_CHECKS);
        });
      }
      if (ov.funding !== undefined) {
        if (!Array.isArray(ov.funding)) fail(`${p}.overrides.funding`, 'array required');
        (ov.funding as unknown[]).forEach((f, j) => {
          const q = `${p}.overrides.funding[${j}]`, x = record(f, q, ['ordinal', 'facts']);
          int(x.ordinal, `${q}.ordinal`, 1, LIMITS.funding); partial(x.facts, `${q}.facts`, FUNDING_CHECKS);
        });
      }
      if (ov.totals !== undefined) partial(ov.totals, `${p}.overrides.totals`, TOTAL_CHECKS);
      if (ov.lifecycle !== undefined) lifecycleEvents(ov.lifecycle, `${p}.overrides.lifecycle`);
    });
  }
  return t as unknown as ParityTrace;
}

// ---------- comparison ----------
/** Which attempt facts are meaningful for an outcome. Inapplicable facts are not compared. */
export function applicableFacts(outcome: Outcome): (keyof AttemptFacts)[] {
  const order: (keyof AttemptFacts)[] = ['side', 'orderType', 'requestedQuantity', 'limitPriceAtoms', 'outcome'];
  if (outcome === 'rejected') return [...order, 'rejectCategory', 'filledSizeAtoms', 'quoteMicros', 'feeMicros', 'executions'];
  return [...order, 'effect', 'leverage', 'filledSizeAtoms', 'canceledSizeAtoms', 'quoteMicros', 'feeMicros', 'executions'];
}
const CATEGORY: Record<keyof AttemptFacts, Category> = {
  side: 'order', orderType: 'order', requestedQuantity: 'order', limitPriceAtoms: 'order', leverage: 'order', effect: 'order',
  outcome: 'outcome', rejectCategory: 'outcome', filledSizeAtoms: 'execution', canceledSizeAtoms: 'execution',
  quoteMicros: 'execution', feeMicros: 'execution', executions: 'execution',
};
const sortLegs = (l: ExecutionLeg[]) => [...l].sort((a, b) => { const x = BigInt(a.priceAtoms), y = BigInt(b.priceAtoms); return x < y ? -1 : x > y ? 1 : 0; });

export function compareParity(expectedInput: unknown, observedInput: unknown): ParityReport {
  const expected = validateParityTrace(expectedInput, 'expected'), observed = validateParityTrace(observedInput, 'observed');
  const divergences: Divergence[] = [];
  let compared = 0, equal = 0;
  const push = (d: Omit<Divergence, 'seq'>) => { divergences.push({ seq: divergences.length + 1, ...d }); };
  const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
  const observedAttempts = new Map(observed.attempts.map(a => [attemptKey(a), a]));

  // Policy verification is evidence-gated: only the observed engine's own trace can verify it.
  const policies: PolicyStatus[] = (expected.policyDifferences ?? []).map(p => {
    const target = observedAttempts.get(attemptKey(p.evidence));
    const evidence = target?.policyEvidence?.consumedLiquidityBefore;
    if (!target) return { id: p.id, policy: p.policy, status: 'absent' as const, reason: `observed attempt ${attemptKey(p.evidence)} absent` };
    if (evidence === undefined || isUnknown(evidence)) return { id: p.id, policy: p.policy, status: 'unverifiable' as const, reason: evidence ? evidence.unknown : 'observed trace exposes no consumed-liquidity evidence' };
    return same(sortLegs(evidence), sortLegs(p.evidence.consumedLiquidityBefore))
      ? { id: p.id, policy: p.policy, status: 'verified' as const, reason: 'observed consumed liquidity before the attempt equals the declared evidence exactly' }
      : { id: p.id, policy: p.policy, status: 'refuted' as const, reason: 'observed consumed liquidity differs from the declared evidence' };
  });
  const policyStatus = new Map(policies.map(p => [p.id, p]));
  type Override = { policyId: string; value: unknown };
  const overrides = new Map<string, Override[]>();
  const addOverride = (location: string, policyId: string, value: unknown) => overrides.set(location, [...(overrides.get(location) ?? []), { policyId, value }]);
  for (const p of expected.policyDifferences ?? []) {
    for (const a of p.overrides.attempts ?? []) for (const [fact, value] of Object.entries(a.facts)) addOverride(`attempt:${attemptKey(a)}:${fact}`, p.id, value);
    for (const f of p.overrides.funding ?? []) for (const [fact, value] of Object.entries(f.facts)) addOverride(`funding:${f.ordinal}:${fact}`, p.id, value);
    for (const [fact, value] of Object.entries(p.overrides.totals ?? {})) addOverride(`totals:${fact}`, p.id, value);
    if (p.overrides.lifecycle) addOverride('lifecycle', p.id, p.overrides.lifecycle);
  }

  const compareFact = (category: Category, key: string, fact: string, location: string, e: unknown, o: unknown) => {
    compared++;
    const candidates = overrides.get(location) ?? [];
    if (isUnknown(e) || isUnknown(o)) {
      push({ category, key, fact, expected: e, observed: o, resolution: 'unknown', policyId: null,
        note: isUnknown(o) ? 'observed engine does not expose this fact; not inferred' : 'expected side declares this fact unknown' });
      return;
    }
    if (same(e, o)) {
      // A verified policy that predicts a different value must actually show up.
      const contradicted = candidates.find(c => policyStatus.get(c.policyId)?.status === 'verified' && !same(c.value, o));
      if (contradicted) push({ category, key, fact, expected: contradicted.value, observed: o, resolution: 'unexplained', policyId: contradicted.policyId,
        note: 'policy evidence verified but its declared effect is absent; observation contradicts the explanation' });
      else equal++;
      return;
    }
    const match = candidates.filter(c => same(c.value, o));
    const verified = match.find(c => policyStatus.get(c.policyId)?.status === 'verified');
    if (verified) { push({ category, key, fact, expected: e, observed: o, resolution: 'explained', policyId: verified.policyId, note: `traced policy difference: ${policyStatus.get(verified.policyId)!.policy}; still a divergence, not a pass` }); return; }
    const unverifiable = match.find(c => policyStatus.get(c.policyId)?.status === 'unverifiable');
    if (unverifiable) { push({ category, key, fact, expected: e, observed: o, resolution: 'unknown', policyId: unverifiable.policyId, note: 'observed value matches a declared policy but its evidence is not exposed' }); return; }
    const named = candidates[0];
    push({ category, key, fact, expected: e, observed: o, resolution: 'unexplained', policyId: named?.policyId ?? null,
      note: named ? `declared policy ${named.policyId} is ${policyStatus.get(named.policyId)!.status} or predicts a different value` : 'no traced policy explains this difference' });
  };

  // 1. Venue precision must agree, otherwise atoms are not comparable at all.
  for (const k of ['venue', 'marketId', 'symbol', 'sizeDecimals', 'priceDecimals', 'quoteDecimals', 'fundingValueDecimals'] as const) {
    compared++;
    if (expected.venue[k] !== observed.venue[k]) push({ category: 'venue', key: 'venue', fact: k, expected: expected.venue[k], observed: observed.venue[k], resolution: 'unexplained', policyId: null, note: 'declared venue precision/identity differs; atoms are not comparable' });
    else equal++;
  }
  if (!divergences.length) {
    compareFact('totals', 'opening', 'openingPositionSizeAtoms', 'opening', expected.openingPositionSizeAtoms, observed.openingPositionSizeAtoms);
    // 2. Attempts aligned by stable client intent plus attempt identity, in expected order.
    for (const e of expected.attempts) {
      const key = attemptKey(e), o = observedAttempts.get(key);
      compared++;
      if (!o) { push({ category: 'alignment', key, fact: 'presence', expected: e.clientOrderId, observed: null, resolution: 'unexplained', policyId: null, note: 'expected attempt has no observed record' }); continue; }
      if (o.clientOrderId !== e.clientOrderId) { push({ category: 'alignment', key, fact: 'clientOrderId', expected: e.clientOrderId, observed: o.clientOrderId, resolution: 'unexplained', policyId: null, note: 'same intent/attempt bound to a different client order id' }); continue; }
      equal++;
      const outcomes = [e.outcome, o.outcome].filter((x): x is Outcome => !isUnknown(x));
      const facts = ATTEMPT_FACTS.filter(f => (outcomes.length ? outcomes : ['filled' as Outcome]).some(x => applicableFacts(x).includes(f)));
      for (const fact of facts) {
        const ev = fact === 'executions' && Array.isArray(e[fact]) ? sortLegs(e[fact] as ExecutionLeg[]) : e[fact];
        const ov = fact === 'executions' && Array.isArray(o[fact]) ? sortLegs(o[fact] as ExecutionLeg[]) : o[fact];
        compareFact(CATEGORY[fact], key, fact, `attempt:${key}:${fact}`, ev, ov);
      }
    }
    for (const o of observed.attempts) if (!expected.attempts.some(e => attemptKey(e) === attemptKey(o))) {
      compared++;
      push({ category: 'alignment', key: attemptKey(o), fact: 'presence', expected: null, observed: o.clientOrderId, resolution: 'unexplained', policyId: null, note: 'observed attempt was not expected (extra execution attempt)' });
    }
    // 3. Lifecycle ordering.
    compared++;
    if (isUnknown(expected.lifecycle) || isUnknown(observed.lifecycle)) {
      push({ category: 'lifecycle', key: 'lifecycle', fact: 'sequence', expected: expected.lifecycle, observed: observed.lifecycle, resolution: 'unknown', policyId: null, note: 'lifecycle ordering not exposed' });
    } else {
      const el = expected.lifecycle, ol = observed.lifecycle, candidates = overrides.get('lifecycle') ?? [];
      const firstDiff = (a: LifecycleEvent[], b: LifecycleEvent[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if (!same(a[i] ?? null, b[i] ?? null)) return i; return -1; };
      const i = firstDiff(el, ol);
      if (i < 0) {
        const contradicted = candidates.find(c => policyStatus.get(c.policyId)?.status === 'verified' && !same(c.value, ol));
        if (contradicted) push({ category: 'lifecycle', key: 'lifecycle', fact: 'sequence', expected: contradicted.value, observed: ol, resolution: 'unexplained', policyId: contradicted.policyId, note: 'verified policy predicts a different lifecycle' });
        else equal++;
      } else {
        const verified = candidates.find(c => policyStatus.get(c.policyId)?.status === 'verified' && same(c.value, ol));
        push({ category: 'lifecycle', key: `lifecycle[${i}]`, fact: 'event', expected: el[i] ?? null, observed: ol[i] ?? null, resolution: verified ? 'explained' : 'unexplained', policyId: verified?.policyId ?? null,
          note: verified ? 'lifecycle difference predicted by verified policy' : `first lifecycle ordering mismatch at index ${i} (expected ${el.length}, observed ${ol.length} events)` });
      }
    }
    // 4. Funding events.
    if (isUnknown(expected.funding) || isUnknown(observed.funding)) {
      compared++;
      push({ category: 'funding', key: 'funding', fact: 'events', expected: expected.funding, observed: observed.funding, resolution: 'unknown', policyId: null, note: 'funding events not exposed' });
    } else {
      const ef = expected.funding, of = observed.funding;
      for (let n = 1; n <= Math.max(ef.length, of.length); n++) {
        const e = ef[n - 1], o = of[n - 1];
        if (!e || !o) { compared++; push({ category: 'funding', key: `funding#${n}`, fact: 'presence', expected: e ?? null, observed: o ?? null, resolution: 'unexplained', policyId: null, note: e ? 'expected funding event missing from observation' : 'unexpected observed funding event' }); continue; }
        for (const fact of FUNDING_FACTS) compareFact('funding', `funding#${n}`, fact, `funding:${n}:${fact}`, e[fact], o[fact]);
      }
    }
    // 5. Totals.
    for (const fact of TOTAL_FACTS) compareFact('totals', 'totals', fact, `totals:${fact}`, expected.totals[fact], observed.totals[fact]);
    // 6. Observed/declared integrity checks.
    for (const [side, trace] of [['expected', expected], ['observed', observed]] as const) for (const c of trace.integrity ?? []) {
      compared++;
      if (!c.ok) push({ category: 'integrity', key: side, fact: c.check, expected: true, observed: false, resolution: 'unexplained', policyId: null, note: c.detail });
      else equal++;
    }
    // 7. Arithmetic identities inside each trace (catches fixture typos and adapter drift).
    const views: [string, ParityTrace][] = [['expected', expected], ...(expected.policyDifferences ?? []).map(p => [`expected+${p.id}`, applyPolicy(expected, p)] as [string, ParityTrace]), ['observed', observed]];
    for (const [side, trace] of views) for (const issue of consistency(trace)) {
      compared++;
      push({ category: 'consistency', key: side, fact: issue.fact, expected: issue.expected, observed: issue.actual, resolution: 'unexplained', policyId: null, note: issue.note });
    }
  }

  const count = (r: Resolution) => divergences.filter(d => d.resolution === r).length;
  const status: ParityStatus = count('unexplained') ? 'fail' : count('unknown') ? 'inconclusive' : count('explained') ? 'explained-divergence' : 'exact-match';
  const first = divergences[0];
  return {
    schema: PARITY_REPORT_SCHEMA, status, parityPass: status === 'exact-match',
    release: { eligible: false, acceptancePass: false, note: 'Offline fixture parity evidence only. No comparator output is a release, promotion, live-readiness or acceptance pass.' },
    firstDivergence: first ? { ...first, classification: `${first.category}/${first.resolution}${first.policyId ? `:${first.policyId}` : ''}` } : null,
    divergences, policies,
    counts: { comparedFacts: compared, equal, explained: count('explained'), unexplained: count('unexplained'), unknown: count('unknown') },
    digests: { expected: parityDigest(expected), observed: parityDigest(observed) },
  };
}

/** The expectation as it would read if one declared policy held (used for arithmetic checks only). */
export function applyPolicy(trace: ParityTrace, policy: PolicyDifference): ParityTrace {
  const o = policy.overrides;
  return {
    ...trace, policyDifferences: undefined,
    attempts: trace.attempts.map(a => ({ ...a, ...(o.attempts?.find(x => attemptKey(x) === attemptKey(a))?.facts ?? {}) })),
    funding: isUnknown(trace.funding) ? trace.funding : trace.funding.map(f => ({ ...f, ...(o.funding?.find(x => x.ordinal === f.ordinal)?.facts ?? {}) })),
    totals: { ...trace.totals, ...(o.totals ?? {}) }, lifecycle: o.lifecycle ?? trace.lifecycle,
  };
}

function consistency(trace: ParityTrace) {
  const issues: { fact: string; expected: string; actual: string; note: string }[] = [];
  const scale = 10n ** BigInt(trace.venue.sizeDecimals);
  const requestedAtoms = (q: string) => {
    const [whole, fraction = ''] = q.split('.');
    if (fraction.length > trace.venue.sizeDecimals) return null; // not representable at venue size precision
    return BigInt(whole) * scale + BigInt(fraction.padEnd(trace.venue.sizeDecimals, '0') || '0');
  };
  let fees: bigint | null = 0n, position: bigint | null = isUnknown(trace.openingPositionSizeAtoms) ? null : BigInt(trace.openingPositionSizeAtoms);
  for (const a of trace.attempts) {
    const key = attemptKey(a);
    if (isUnknown(a.outcome)) { fees = null; position = null; continue; }
    if (isUnknown(a.feeMicros)) fees = null; else if (fees !== null) fees += BigInt(a.feeMicros);
    if (isUnknown(a.filledSizeAtoms)) position = null; else if (position !== null) position += (a.side === 'buy' ? 1n : -1n) * BigInt(a.filledSizeAtoms);
    if (!isUnknown(a.executions) && !isUnknown(a.filledSizeAtoms)) {
      const sum = a.executions.reduce((n, l) => n + BigInt(l.sizeAtoms), 0n);
      if (sum !== BigInt(a.filledSizeAtoms)) issues.push({ fact: `${key}:executions-sum`, expected: a.filledSizeAtoms, actual: sum.toString(), note: 'execution legs must sum to filled size' });
    }
    if ((a.outcome === 'rejected' || a.outcome === 'no-fill' || a.outcome === 'canceled') && !isUnknown(a.filledSizeAtoms) && a.filledSizeAtoms !== '0')
      issues.push({ fact: `${key}:filled-on-${a.outcome}`, expected: '0', actual: a.filledSizeAtoms, note: 'non-executing outcome cannot have filled size' });
    if (a.outcome === 'filled' && !isUnknown(a.canceledSizeAtoms) && a.canceledSizeAtoms !== '0')
      issues.push({ fact: `${key}:canceled-on-filled`, expected: '0', actual: String(a.canceledSizeAtoms), note: 'filled outcome cannot have canceled remainder' });
    if (a.outcome === 'partial' && !isUnknown(a.canceledSizeAtoms) && (a.canceledSizeAtoms === null || a.canceledSizeAtoms === '0'))
      issues.push({ fact: `${key}:partial-remainder`, expected: '>0', actual: String(a.canceledSizeAtoms), note: 'partial outcome requires a canceled remainder' });
    const requested = requestedAtoms(a.requestedQuantity);
    if (a.outcome !== 'rejected' && requested !== null && !isUnknown(a.filledSizeAtoms) && !isUnknown(a.canceledSizeAtoms) && a.canceledSizeAtoms !== null) {
      const sum = BigInt(a.filledSizeAtoms) + BigInt(a.canceledSizeAtoms);
      if (sum !== requested) issues.push({ fact: `${key}:filled-plus-canceled`, expected: requested.toString(), actual: sum.toString(), note: 'filled plus canceled must equal the requested size at venue precision' });
    }
  }
  if (fees !== null && !isUnknown(trace.totals.feeMicros) && fees !== BigInt(trace.totals.feeMicros))
    issues.push({ fact: 'totals:fee-sum', expected: trace.totals.feeMicros, actual: fees.toString(), note: 'total fees must equal the sum of attempt fees' });
  if (position !== null && !isUnknown(trace.totals.positionSizeAtoms) && position !== BigInt(trace.totals.positionSizeAtoms))
    issues.push({ fact: 'totals:position-sum', expected: trace.totals.positionSizeAtoms, actual: position.toString(), note: 'final position must equal opening plus signed fills' });
  if (!isUnknown(trace.funding) && !isUnknown(trace.totals.fundingMicros)) {
    let funding: bigint | null = 0n;
    for (const f of trace.funding) funding = funding === null || isUnknown(f.paymentMicros) ? null : funding + BigInt(f.paymentMicros);
    if (funding !== null && funding !== BigInt(trace.totals.fundingMicros))
      issues.push({ fact: 'totals:funding-sum', expected: trace.totals.fundingMicros, actual: funding.toString(), note: 'total funding must equal the sum of funding events' });
  }
  return issues;
}
