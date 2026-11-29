import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { applicableFacts, canonicalJson, compareParity, parityDigest, ParityInputError, type ParityTrace } from '../src/paper-parity';
import { researchExpectation, persistentLiquidityExpectation, PERSISTENT_LIQUIDITY_POLICY } from '../src/paper-parity-fixture';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
/** The declarative expectation re-labelled as an observation, with Paper-style evidence attached. */
function observedFrom(expected: ParityTrace, evidence: unknown = [{ priceAtoms: '10000000', sizeAtoms: '3000' }, { priceAtoms: '10000555', sizeAtoms: '2001' }]): any {
  const { policyDifferences: _p, ...rest } = clone(expected);
  return { ...rest, role: 'observed', source: { kind: 'paper', description: 'synthetic observation for comparator tests' },
    attempts: rest.attempts.map(a => a.intentId === 'add-long' && evidence !== null ? { ...a, policyEvidence: { consumedLiquidityBefore: evidence } } : a) };
}
const reverseKeys = (v: any): any => Array.isArray(v) ? v.map(reverseKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map(k => [k, reverseKeys(v[k])])) : v;
const deepFreeze = (v: any): any => { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };
const at = (t: any, intentId: string, attempt = 1) => t.attempts.find((a: any) => a.intentId === intentId && a.attempt === attempt);

test('exact integer equality is an exact match, never a release or acceptance pass', () => {
  for (const make of [researchExpectation, persistentLiquidityExpectation]) {
    const expected = make(), { policyDifferences: _p, ...plain } = expected;
    const report = compareParity(make === researchExpectation ? plain : expected, observedFrom(expected));
    expect(report.status).toBe('exact-match'); expect(report.parityPass).toBe(true);
    expect(report.firstDivergence).toBeNull(); expect(report.divergences).toEqual([]);
    expect(report.release).toEqual({ eligible: false, acceptancePass: false, note: expect.stringContaining('No comparator output') });
    expect(report.counts.unexplained + report.counts.unknown + report.counts.explained).toBe(0);
  }
});

test('comparison is repeatable, key-order independent and does not mutate its inputs', () => {
  const expected = deepFreeze(researchExpectation()), observed = deepFreeze(observedFrom(persistentLiquidityExpectation()));
  const a = compareParity(expected, observed), b = compareParity(expected, observed);
  expect(canonicalJson(a)).toBe(canonicalJson(b));
  const reordered = reverseKeys(observed);
  expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(observed));
  expect(parityDigest(reordered)).toBe(parityDigest(observed));
  expect(compareParity(expected, reordered).digests).toEqual(a.digests);
  expect(a.digests.expected).toMatch(/^[a-f0-9]{64}$/);
});

test('verified persistent consumed liquidity explains every downstream difference but is not a pass', () => {
  const report = compareParity(researchExpectation(), observedFrom(persistentLiquidityExpectation()));
  expect(report.status).toBe('explained-divergence'); expect(report.parityPass).toBe(false);
  expect(report.policies).toEqual([expect.objectContaining({ status: 'verified' })]);
  expect(report.firstDivergence).toMatchObject({ seq: 1, category: 'outcome', key: 'add-long#1', fact: 'outcome', expected: 'filled', observed: 'partial',
    classification: 'outcome/explained:add-long-persistent-consumed-liquidity' });
  expect(report.divergences.map(d => `${d.key}:${d.fact}`)).toEqual(['add-long#1:outcome', 'add-long#1:filledSizeAtoms', 'add-long#1:canceledSizeAtoms', 'add-long#1:quoteMicros',
    'add-long#1:feeMicros', 'add-long#1:executions', 'funding#1:positionSizeAtoms', 'funding#1:paymentMicros', 'totals:feeMicros', 'totals:fundingMicros', 'totals:positionSizeAtoms']);
  expect(report.divergences.every(d => d.resolution === 'explained')).toBe(true);
  expect(report.counts).toMatchObject({ explained: 11, unexplained: 0, unknown: 0 });
});

test('policy explanations are evidence-gated: refuted fails, missing or unknown evidence is inconclusive', () => {
  const refuted = compareParity(researchExpectation(), observedFrom(persistentLiquidityExpectation(), [{ priceAtoms: '10000000', sizeAtoms: '3000' }]));
  expect(refuted.status).toBe('fail'); expect(refuted.policies[0].status).toBe('refuted');
  expect(refuted.firstDivergence?.resolution).toBe('unexplained');
  const unknownEvidence = compareParity(researchExpectation(), observedFrom(persistentLiquidityExpectation(), { unknown: 'earlier execution has no exact legs' }));
  expect(unknownEvidence.status).toBe('inconclusive'); expect(unknownEvidence.policies[0].status).toBe('unverifiable');
  expect(unknownEvidence.divergences.every(d => d.resolution === 'unknown')).toBe(true);
  const noEvidence = compareParity(researchExpectation(), observedFrom(persistentLiquidityExpectation(), null));
  expect(noEvidence.status).toBe('inconclusive');
  const absent = observedFrom(persistentLiquidityExpectation());
  absent.attempts = absent.attempts.filter((a: any) => a.intentId !== 'add-long');
  const absentReport = compareParity(researchExpectation(), absent);
  expect(absentReport.policies[0].status).toBe('absent'); expect(absentReport.status).toBe('fail');
});

test('a verified policy cannot hide unrelated or contradictory changes', () => {
  // Evidence present but the predicted partial fill did not happen: contradiction.
  const contradicted = compareParity(researchExpectation(), observedFrom(researchExpectation()));
  expect(contradicted.status).toBe('fail');
  expect(contradicted.firstDivergence).toMatchObject({ key: 'add-long#1', fact: 'outcome', resolution: 'unexplained', note: expect.stringContaining('contradicts') });
  // Observed differs from both research and policy values.
  const neither = observedFrom(persistentLiquidityExpectation()); at(neither, 'add-long').quoteMicros = '1999110946';
  const n = compareParity(researchExpectation(), neither);
  expect(n.status).toBe('fail');
  expect(n.divergences.find(d => d.fact === 'quoteMicros')).toMatchObject({ resolution: 'unexplained', policyId: 'add-long-persistent-consumed-liquidity' });
  // Unrelated one-micro fee drift on another attempt still fails, even with the policy verified.
  const drift = observedFrom(persistentLiquidityExpectation()); at(drift, 'trim-long', 2).feeMicros = '800092'; drift.totals.feeMicros = '2200138';
  const d = compareParity(researchExpectation(), drift);
  expect(d.status).toBe('fail'); expect(d.policies[0].status).toBe('verified');
  expect(d.divergences.filter(x => x.resolution === 'unexplained').map(x => `${x.key}:${x.fact}`)).toEqual(['trim-long#2:feeMicros', 'totals:feeMicros']);
});

test('deliberate divergences fail with the first divergence classified', () => {
  const expected = persistentLiquidityExpectation();
  const cases: [string, (o: any) => void, string][] = [
    ['fee', o => { at(o, 'open-long').feeMicros = '1000224'; }, 'execution/unexplained open-long#1 feeMicros'],
    ['execution price', o => { at(o, 'open-long').executions[1].priceAtoms = '10000556'; }, 'execution/unexplained open-long#1 executions'],
    ['no-fill became reject', o => { Object.assign(at(o, 'add-long-limit'), { outcome: 'rejected', rejectCategory: 'risk-limit', canceledSizeAtoms: null }); }, 'outcome/unexplained add-long-limit#1 outcome'],
    ['reject category', o => { at(o, 'trim-long').rejectCategory = 'venue-minimum-size'; }, 'outcome/unexplained trim-long#1 rejectCategory'],
    ['effect', o => { at(o, 'trim-long', 2).effect = 'open'; }, 'order/unexplained trim-long#2 effect'],
    ['limit price', o => { at(o, 'add-long-limit').limitPriceAtoms = '9999501'; }, 'order/unexplained add-long-limit#1 limitPriceAtoms'],
    ['missing attempt', o => { o.attempts.splice(1, 1); }, 'alignment/unexplained add-long-limit#1 presence'],
    ['extra attempt', o => { o.attempts.push({ ...clone(at(o, 'trim-long')), attempt: 3, clientOrderId: 'pp-trim-long-3' }); }, 'alignment/unexplained trim-long#3 presence'],
    ['rebound order id', o => { at(o, 'open-long').clientOrderId = 'pp-open-long-9'; }, 'alignment/unexplained open-long#1 clientOrderId'],
    ['lifecycle order', o => { [o.lifecycle[1], o.lifecycle[2]] = [o.lifecycle[2], o.lifecycle[1]]; }, 'lifecycle/unexplained lifecycle[1] event'],
    ['funding missing', o => { o.funding = []; }, 'funding/unexplained funding#1 presence'],
    ['funding payment', o => { o.funding[0].paymentMicros = '-37024'; }, 'funding/unexplained funding#1 paymentMicros'],
    ['position', o => { o.totals.positionSizeAtoms = '3000'; }, 'totals/unexplained totals positionSizeAtoms'],
    ['integrity', o => { o.integrity = [{ check: 'liquidity-ledger', ok: false, detail: 'mismatch' }]; }, 'integrity/unexplained observed liquidity-ledger'],
  ];
  for (const [name, mutate, expectedFirst] of cases) {
    const observed = observedFrom(expected); mutate(observed);
    const report = compareParity(expected, observed), f = report.firstDivergence!;
    expect({ name, status: report.status, first: `${f.classification} ${f.key} ${f.fact}` }).toEqual({ name, status: 'fail', first: expectedFirst });
  }
});

test('venue precision mismatch stops comparison: atoms at different precision are not comparable', () => {
  const observed = observedFrom(persistentLiquidityExpectation()); observed.venue.sizeDecimals = 4;
  const report = compareParity(persistentLiquidityExpectation(), observed);
  expect(report.status).toBe('fail'); expect(report.divergences).toHaveLength(1);
  expect(report.firstDivergence).toMatchObject({ category: 'venue', fact: 'sizeDecimals', expected: 5, observed: 4 });
});

test('unexposed facts stay explicit unknowns and make the result inconclusive, never inferred', () => {
  const expected = persistentLiquidityExpectation();
  const observed = observedFrom(expected);
  at(observed, 'trim-long').rejectCategory = { unknown: 'unmapped Paper reject message' };
  observed.lifecycle = { unknown: 'lifecycle not reconstructible from audit' };
  const report = compareParity(expected, observed);
  expect(report.status).toBe('inconclusive'); expect(report.parityPass).toBe(false);
  expect(report.divergences.map(d => [d.fact, d.resolution])).toEqual([['rejectCategory', 'unknown'], ['sequence', 'unknown']]);
  // Unknown never masks an unexplained difference: fail dominates.
  at(observed, 'open-long').feeMicros = '1';
  expect(compareParity(expected, observed).status).toBe('fail');
  // Expected side may itself declare a fact unknown.
  const declared = clone(expected); at(declared, 'open-long').leverage = { unknown: 'research model has no leverage' };
  expect(compareParity(declared, observedFrom(expected)).status).toBe('inconclusive');
});

test('fact applicability follows the outcome; inapplicable facts are not compared', () => {
  expect(applicableFacts('rejected')).toContain('rejectCategory'); expect(applicableFacts('rejected')).not.toContain('effect');
  expect(applicableFacts('partial')).toContain('canceledSizeAtoms'); expect(applicableFacts('partial')).not.toContain('rejectCategory');
  const expected = persistentLiquidityExpectation(), observed = observedFrom(expected);
  at(observed, 'trim-long').leverage = 1; at(observed, 'trim-long').effect = 'reduce'; // Paper detail on a rejected attempt
  expect(compareParity(expected, observed).status).toBe('exact-match');
});

test('arithmetic identities catch declarative fixture typos on both the base and policy views', () => {
  const typo = researchExpectation(); typo.totals.feeMicros = '2800338';
  const report = compareParity(typo, observedFrom(persistentLiquidityExpectation()));
  expect(report.divergences.find(d => d.category === 'consistency')).toMatchObject({ key: 'expected', fact: 'totals:fee-sum', expected: '2800338', observed: '2800337' });
  expect(report.status).toBe('fail');
  const policyTypo = researchExpectation(); policyTypo.policyDifferences![0].overrides.totals!.positionSizeAtoms = '3000';
  const p = compareParity(policyTypo, observedFrom(persistentLiquidityExpectation()));
  expect(p.divergences.some(d => d.category === 'consistency' && d.key === 'expected+add-long-persistent-consumed-liquidity' && d.fact === 'totals:position-sum')).toBe(true);
  const legs = persistentLiquidityExpectation(); at(legs, 'open-long').executions[0].sizeAtoms = '2999';
  expect(compareParity(legs, observedFrom(persistentLiquidityExpectation())).divergences.some(d => d.fact === 'open-long#1:executions-sum')).toBe(true);
});

test('strict sanitized input boundary rejects malformed, ambiguous or unsafe traces', () => {
  const ok = persistentLiquidityExpectation();
  const bad: [string, (e: any, o: any) => void, RegExp][] = [
    ['schema', e => { e.schema = 'v0'; }, /schema/],
    ['role swap', (_e, o) => { o.role = 'expected'; }, /observed trace required/],
    ['unknown field', (_e, o) => { o.apiKey = 'x'; }, /unknown field "apiKey"/],
    ['leading zero atoms', (_e, o) => { at(o, 'open-long').feeMicros = '01'; }, /canonical unsigned/],
    ['decimal atoms', (_e, o) => { at(o, 'open-long').quoteMicros = '1.5'; }, /canonical unsigned/],
    ['numeric atoms', (_e, o) => { at(o, 'open-long').quoteMicros = 5001111056; }, /canonical unsigned/],
    ['negative zero', (_e, o) => { o.totals.fundingMicros = '-0'; }, /canonical signed/],
    ['negative fee', (_e, o) => { o.totals.feeMicros = '-1'; }, /canonical unsigned/],
    ['zero price leg', (_e, o) => { at(o, 'open-long').executions[0].priceAtoms = '0'; }, /positive price/],
    ['non-canonical quantity', (_e, o) => { at(o, 'open-long').requestedQuantity = '0.050010'; }, /canonical positive decimal/],
    ['url', (_e, o) => { o.source.description = 'see https://example.invalid'; }, /URLs are not allowed/],
    ['unknown with extras', (_e, o) => { at(o, 'open-long').feeMicros = { unknown: 'x', value: '1' }; }, /unknown field/],
    ['duplicate attempt', (_e, o) => { o.attempts.push(clone(o.attempts[0])); }, /duplicate intent\/attempt/],
    ['duplicate client id', (_e, o) => { o.attempts[1].clientOrderId = o.attempts[0].clientOrderId; }, /duplicate client order id/],
    ['limit without price', (_e, o) => { at(o, 'add-long-limit').limitPriceAtoms = null; }, /limit price/],
    ['observed explains itself', (_e, o) => { o.policyDifferences = [PERSISTENT_LIQUIDITY_POLICY()]; }, /expected side only/],
    ['expected carries evidence', e => { e.attempts[0].policyEvidence = { consumedLiquidityBefore: [] }; }, /observed side only/],
    ['expected not declarative', e => { e.source.kind = 'paper'; }, /declarative/],
    ['funding ordinals', (_e, o) => { o.funding[0].ordinal = 2; }, /consecutive ordinals/],
    ['attempt range', (_e, o) => { o.attempts[0].attempt = 0; }, /integer 1\.\.999/],
    ['policy on unknown attempt', e => { e.policyDifferences = [{ ...PERSISTENT_LIQUIDITY_POLICY(), evidence: { intentId: 'nope', attempt: 1, consumedLiquidityBefore: [] } }]; }, /reference an expected attempt/],
    ['empty override', e => { const p = PERSISTENT_LIQUIDITY_POLICY(); p.overrides.attempts![0].facts = {}; e.policyDifferences = [p]; }, /at least one override fact/],
    ['oversized', (_e, o) => { o.attempts = Array.from({ length: 10001 }, (_, i) => ({ ...clone(o.attempts[0]), attempt: 1, intentId: `i${i}`, clientOrderId: `pp-i${i}-1` })); }, /at most 10000/],
    ['not an object', (_e, o) => { o.totals = []; }, /object required/],
  ];
  for (const [name, mutate, message] of bad) {
    const e: any = clone(ok), o = observedFrom(ok); mutate(e, o);
    let error: unknown;
    try { compareParity(e, o); } catch (caught) { error = caught; }
    expect({ name, type: error instanceof ParityInputError, message: String((error as Error)?.message) }).toEqual({ name, type: true, message: expect.stringMatching(message) });
  }
});

test('comparator module stays pure: no store, engine, network, filesystem or clock dependencies', () => {
  const source = readFileSync(new URL('../src/paper-parity.ts', import.meta.url), 'utf8');
  expect([...source.matchAll(/from '([^']+)'/g)].map(m => m[1])).toEqual(['node:crypto']);
  for (const forbidden of ['fetch(', 'Date.now', 'new Date', 'Bun.', 'process.', 'readFile', 'Math.random']) expect(source).not.toContain(forbidden);
  const adapter = readFileSync(new URL('../src/paper-parity-paper.ts', import.meta.url), 'utf8');
  for (const forbidden of ['INSERT', 'UPDATE ', 'DELETE', '.run(', 'fetch(', "from './paper'", 'testnet', 'execution-coordinator']) expect(adapter).not.toContain(forbidden);
});
