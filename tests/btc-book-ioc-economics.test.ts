import { expect, test } from 'bun:test';
import { prepareBookIocEconomics } from '../src/btc-book-ioc-economics';
import { bookIocEconomicsFixture, FIXTURE_CAPITAL } from './fixtures/btc-book-ioc-economics';

test('reconciles cash, conservative funding, fees and causal inventory marks on a common UTC grid', () => {
  const fixture = bookIocEconomicsFixture(2, 1);
  const result = prepareBookIocEconomics(fixture);
  expect(result.status).toBe('ready');
  if (result.status !== 'ready') throw new Error('Synthetic model should reconcile');
  expect(result.candidate).toEqual({ closed: 1, fullSizeClosed: 1, feesMicros: '220', fundingMicros: '-15000' });
  expect(result.payload.points.map(p => [p.candidateMicros, p.flatMicros, p.fundedHoldMicros])).toEqual([
    [FIXTURE_CAPITAL, FIXTURE_CAPITAL, FIXTURE_CAPITAL],
    [FIXTURE_CAPITAL - 15_100, FIXTURE_CAPITAL, FIXTURE_CAPITAL - 15_100],
    [FIXTURE_CAPITAL + 984_780, FIXTURE_CAPITAL, FIXTURE_CAPITAL - 1_015_220],
  ]);
  const optimistic = prepareBookIocEconomics({ ...fixture, fundingScenario: 'high' });
  expect(optimistic).toMatchObject({ status: 'ready', candidate: { fundingMicros: '15000' } });
});

test('missing marks, unresolved legs and unsupported holding paths produce no statistics payload', () => {
  const fixture = bookIocEconomicsFixture(2, 1);
  expect(prepareBookIocEconomics({ ...fixture, marks: [] })).toMatchObject({
    status: 'unscorable', blockers: [{ reason: 'missing-causal-daily-mark' }, { reason: 'missing-causal-daily-mark' }],
  });
  const [candidate] = fixture.candidate;
  for (const testCase of [
    { cycle: { ...candidate, exit: null }, reason: 'unresolved-exit' },
    { cycle: { ...candidate, holdingPathProven: false }, reason: 'unproven-holding-path' },
  ]) {
    const result = prepareBookIocEconomics({ ...fixture, candidate: [testCase.cycle] });
    expect(result).toMatchObject({ status: 'unscorable', blockers: [{ lane: 'candidate', reason: testCase.reason }] });
    expect('payload' in result).toBe(false);
  }
  if (candidate.exit?.state !== 'fill') throw new Error('Expected a fixture exit fill');
  const residual = { ...candidate, exit: { ...candidate.exit, fill: { ...candidate.exit.fill, filledAtoms: '1499' } } };
  expect(prepareBookIocEconomics({ ...fixture, candidate: [residual] })).toMatchObject({
    status: 'unscorable', blockers: [{ reason: 'residual-inventory' }],
  });
});

test('rejects substituted hours and post-boundary marks and blocks unfunded positions', () => {
  const fixture = bookIocEconomicsFixture(2, 1);
  expect(() => prepareBookIocEconomics({ ...fixture, settlementBounds: fixture.settlementBounds.slice(1) })).toThrow('every interior hour');
  const mark = fixture.marks[0];
  expect(() => prepareBookIocEconomics({ ...fixture, marks: [{ ...mark, receiptNs: String(BigInt(mark.timeMs) * 1_000_000n) }] }))
    .toThrow('noncausal');
  expect(prepareBookIocEconomics({ ...fixture, initialCapitalMicros: 1_499_999_999 })).toMatchObject({
    status: 'unscorable', blockers: [{ reason: 'insufficient-capital-or-inventory' }, { reason: 'insufficient-capital-or-inventory' }],
  });
});

test('includes accounted partial cycles in equity without crediting them against the full-size sample floor', () => {
  const fixture = bookIocEconomicsFixture(2, 1);
  const [cycle] = fixture.candidate;
  if (cycle.entry.state !== 'fill' || cycle.exit?.state !== 'fill') throw new Error('Expected fixture fills');
  const half = { ...cycle, entry: { ...cycle.entry, fill: { ...cycle.entry.fill, filledAtoms: '750', quoteMicros: '750000000' } },
    exit: { ...cycle.exit, fill: { ...cycle.exit.fill, filledAtoms: '750', quoteMicros: '750500000' } } };
  const result = prepareBookIocEconomics({ ...fixture, candidate: [half] });
  expect(result).toMatchObject({ status: 'ready', candidate: { closed: 1, fullSizeClosed: 0, fundingMicros: '-7500' },
    payload: { closedRoundTrips: 0 } });
  if (result.status !== 'ready') throw new Error('The partial cycle was fully reconciled');
  expect(result.payload.points.at(-1)?.candidateMicros).toBe(FIXTURE_CAPITAL + 492_280);
});
