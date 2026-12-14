// Reusable Venue conformance suite. Registers tests only when venueConformance() is called; no top-level side effects.
import { describe, test, expect } from 'bun:test';
import type { Venue, VenueCapabilityName, VenueOrderRequest } from '../../src/venue';
import { INSTRUMENT_MAX_AGE_MS, atomsToDecimal } from '../../src/venue-precision';

const NAMES: VenueCapabilityName[] = ['instruments', 'marketData', 'funding', 'fees', 'paperFill', 'execution'];
const T = 30_000;
const NOW = Date.parse('2026-12-09T13:31:01Z');

/** Recorded inputs and expectations for one venue under test. */
export type VenueFixtures = {
  /** orderBookDetails body holding exactly one row for `marketId`. */
  metadataBody: unknown;
  marketId: number;
  /** Identity pairs that must not construct. */
  badPairs: [unknown, unknown][];
  /** Builds the venue for an arbitrary pair; used for the identity checks. */
  makeFor: (restBase: unknown, chainId: unknown) => Venue;
  /** Every URL the injected request of `make()` received, in order. */
  requests: string[];
  /** Pinned objects the fees capability must return by reference. */
  fees?: { schedule: unknown; regularIocTiers: unknown; version: string };
  /** Emits scripted frames through the venue; `expected` reads the same frames from a directly built stream. */
  marketData?: { emit: (venue: Venue) => void; expected: () => unknown; normalize?: (read: unknown) => unknown };
  /** Declared capabilities expected to return null in this fixture's mode; only 'marketData' is allowed. */
  inactive?: VenueCapabilityName[];
  /** Funding ledger run through the venue versus the same run against the pinned module directly. */
  funding?: { run: (venue: Venue) => Promise<unknown>; expected: () => Promise<unknown> };
  /** Paper fill model through the venue versus the recorded expectation. */
  fill?: { run: (venue: Venue) => unknown; expected: unknown };
  /** Execution-attached venue over a scripted fetch and a fake signer; required whenever the venue's execution client is attached. */
  execution?: ExecutionFixture;
};

/** Scripted execution harness. `events` is shared: the harness logs `http:<METHOD> <path>`, the suite's hooks log `record:<hash>`. */
export type ExecutionFixture = {
  scripted: (replies: unknown[]) => { venue: Venue; http: { url: string; method: string }[]; signerNonces: number[]; events: string[];
    /** The client's durable gate seed; the suite records each unknown here, standing in for the coordinator. */
    durable: { clientId: string; signedTxHash: string | null; reduceOnly: boolean }[] };
  /** A valid in-scope opening order for this venue, without hooks. */
  order: Omit<VenueOrderRequest, 'assertCurrentLease' | 'recordSignedTransaction'>;
  /** Venue-specific reply bodies for the outcomes the client must map. */
  replies: { accepted: (txHash: string) => unknown; rejected: unknown; unknown: unknown; notFound: unknown };
  /** The hash the fake signer produces for the n-th signature, counting from 1. */
  signedHash: (n: number) => string;
  /** The exact lookup URL for a signed hash. */
  lookupUrl: (txHash: string) => string;
  /** Patch that moves the order outside the venue's market scope. */
  outOfScope: Partial<VenueOrderRequest>;
};

function executionChecks(fixture: ExecutionFixture) {
  const run = (replies: unknown[]) => {
    const harness = fixture.scripted(replies);
    const client = harness.venue.capability('execution');
    const submit = async (patch: Partial<VenueOrderRequest> = {}) => {
      const request = { ...fixture.order, assertCurrentLease: () => {}, recordSignedTransaction: (txHash: string) => { harness.events.push(`record:${txHash}`); }, ...patch };
      const outcome = await client.submitIoc(request);
      if (outcome.status === 'unknown' && !harness.durable.some(row => row.clientId === request.clientId))
        harness.durable.push({ clientId: request.clientId, signedTxHash: outcome.txHash ?? null, reduceOnly: request.reduceOnly });
      return outcome;
    };
    return { ...harness, client, submit };
  };
  const nonce = fixture.order.nonce;

  test('execution: accepted, rejected and unknown outcomes are explicit', async () => {
    const h = run([fixture.replies.accepted(fixture.signedHash(1)), fixture.replies.rejected, fixture.replies.unknown]);
    expect(await h.submit({ clientId: 'conformance-1', nonce })).toEqual({ status: 'accepted', txHash: fixture.signedHash(1) });
    expect(await h.submit({ clientId: 'conformance-2', nonce: nonce + 1 })).toMatchObject({ status: 'rejected' });
    const unknown = await h.submit({ clientId: 'conformance-3', nonce: nonce + 2 });
    expect(unknown).toMatchObject({ status: 'unknown', txHash: fixture.signedHash(3) });
    expect(typeof (unknown as { reason: unknown }).reason).toBe('string');
  }, T);

  test('execution: after an unknown, a resubmit sends nothing and the next HTTP call is the lookup by signed hash', async () => {
    const h = run([fixture.replies.unknown, fixture.replies.notFound]);
    const first = await h.submit({ clientId: 'conformance-u', nonce });
    expect(first.status).toBe('unknown');
    const sent = h.http.length;
    expect((await h.submit({ clientId: 'conformance-u', nonce })).status).toBe('unknown');
    expect(h.http.length).toBe(sent);
    const report = await h.client.reconcileUnknowns();
    expect(report).toEqual([expect.objectContaining({ clientId: 'conformance-u', txHash: fixture.signedHash(1) })]);
    expect(h.http.length).toBe(sent + 1);
    expect(h.http[sent]).toMatchObject({ method: 'GET', url: fixture.lookupUrl(fixture.signedHash(1)) });
    expect(h.signerNonces).toEqual([nonce]);
  }, T);

  test('execution: the signer sees exactly the requested nonces', async () => {
    const h = run([fixture.replies.accepted(fixture.signedHash(1)), fixture.replies.accepted(fixture.signedHash(2))]);
    await h.submit({ clientId: 'conformance-n1', nonce: 7 });
    await h.submit({ clientId: 'conformance-n2', nonce: 123_456 });
    expect(h.signerNonces).toEqual([7, 123_456]);
  }, T);

  test('execution: recordSignedTransaction happens before the send', async () => {
    const h = run([fixture.replies.accepted(fixture.signedHash(1))]);
    await h.submit({ clientId: 'conformance-r', nonce });
    const record = h.events.indexOf(`record:${fixture.signedHash(1)}`), send = h.events.findIndex(e => e.startsWith('http:POST'));
    expect(record).toBeGreaterThanOrEqual(0); expect(send).toBeGreaterThan(record);
  }, T);

  test('execution: a market outside the venue scope is refused before signing or sending', async () => {
    const h = run([]);
    await expect(h.submit({ clientId: 'conformance-x', nonce, ...fixture.outOfScope })).rejects.toThrow();
    expect(h.http).toEqual([]); expect(h.signerNonces).toEqual([]);
  }, T);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function rowsOf(body: unknown, marketId: number) {
  if (!isRecord(body) || !Array.isArray(body.order_book_details)) throw new Error('metadataBody has no order_book_details');
  const rows = body.order_book_details as unknown[];
  const row = rows.find(r => isRecord(r) && r.market_id === marketId);
  if (!isRecord(row)) throw new Error(`metadataBody has no row for ${marketId}`);
  return { body, rows, row };
}

export function venueConformance(label: string, make: () => Venue, fixtures: VenueFixtures): void {
  describe(label, () => {
    const declared = (venue: Venue) => NAMES.filter(name => venue.capabilities[name]);
    const where = (venue: Venue) => `${venue.identity.restBase}#${venue.identity.chainId}`;

    test('declares exactly the six capability names as booleans', () => {
      const venue = make();
      expect(Object.keys(venue.capabilities).sort()).toEqual([...NAMES].sort());
      for (const name of NAMES) expect(typeof venue.capabilities[name]).toBe('boolean');
      expect(Object.isFrozen(venue.capabilities)).toBe(true);
    }, T);

    test('refuses every undeclared capability and an unattached execution client', () => {
      const venue = make();
      for (const name of NAMES.filter(n => !venue.capabilities[n])) {
        expect(() => venue.capability(name)).toThrow(`Venue capability ${name} not declared for ${where(venue)}`);
      }
      if (venue.capabilities.execution && fixtures.execution === undefined) {
        expect(() => venue.capability('execution')).toThrow(`Venue capability execution not attached for ${where(venue)}`);
      }
    }, T);

    test('only fixture-listed inactive capabilities return null', () => {
      const venue = make(), inactive = fixtures.inactive ?? [];
      for (const name of inactive) { expect(name).toBe('marketData'); expect(venue.capabilities[name]).toBe(true); }
      for (const name of declared(venue).filter(n => n !== 'execution')) {
        if (inactive.includes(name)) expect(venue.capability(name)).toBeNull();
        else expect(venue.capability(name)).not.toBeNull();
      }
    }, T);

    test('identity: the valid pair constructs, bad pairs throw, identity is frozen', () => {
      const venue = make(), again = fixtures.makeFor(venue.identity.restBase, venue.identity.chainId);
      expect(again.identity).toBe(venue.identity);
      expect(Object.isFrozen(venue.identity)).toBe(true); expect(Object.isFrozen(venue)).toBe(true);
      expect(fixtures.badPairs.length).toBeGreaterThan(0);
      for (const [restBase, chainId] of fixtures.badPairs) expect(() => fixtures.makeFor(restBase, chainId)).toThrow('is not a reviewed Lighter pair');
    }, T);

    test('transport: only identity-origin URLs reach the injected request and global fetch is never called', async () => {
      const original = globalThis.fetch;
      let globalCalls = 0;
      globalThis.fetch = Object.assign(async () => { globalCalls++; throw new Error('global fetch forbidden'); }, { preconnect: () => {} }) as unknown as typeof fetch;
      try {
        const venue = make(), before = fixtures.requests.length;
        await venue.rest.get('/api/v1/orderBookDetails');
        for (const path of ['api/v1/x', '//evil.example/x', 'https://evil.example/x']) expect(() => venue.rest.get(path)).toThrow('Venue path refused');
        if (venue.capabilities.funding && fixtures.funding) await fixtures.funding.run(venue);
        expect(fixtures.requests.length).toBeGreaterThan(before);
        for (const url of fixtures.requests) expect(new URL(url).origin).toBe(venue.identity.restBase);
        expect(globalCalls).toBe(0);
      } finally { globalThis.fetch = original; }
    }, T);

    test('instruments: parses the recorded row and refuses inactive, frozen, missing, duplicate and stale rows', () => {
      const venue = make();
      if (!venue.capabilities.instruments) return;
      const instruments = venue.capability('instruments'), { body, rows, row } = rowsOf(fixtures.metadataBody, fixtures.marketId);
      const options = { marketId: fixtures.marketId, now: NOW, fetchedAt: NOW };
      const parsed = instruments.parse(fixtures.metadataBody, options);
      if (!parsed.ok) throw new Error(`expected the recorded row to parse: ${parsed.detail}`);
      expect(parsed.instrument.marketId).toBe(fixtures.marketId); expect(parsed.instrument.symbol).toBe(row.symbol as string);
      expect(Object.isFrozen(parsed.instrument)).toBe(true);
      const others = rows.filter(r => r !== row);
      const withRow = (next: unknown) => ({ ...body, order_book_details: [...others, next] });
      expect(instruments.parse(withRow({ ...row, status: 'inactive' }), options)).toMatchObject({ ok: false, reason: 'market-inactive' });
      expect(instruments.parse(withRow({ ...row, is_frozen: true }), options)).toMatchObject({ ok: false, reason: 'market-inactive' });
      expect(instruments.parse({ ...body, order_book_details: others }, options)).toMatchObject({ ok: false, reason: 'metadata-unavailable' });
      expect(instruments.parse({ ...body, order_book_details: [...rows, { ...row }] }, options)).toMatchObject({ ok: false, reason: 'metadata-unavailable' });
      expect(instruments.parse(fixtures.metadataBody, { ...options, fetchedAt: NOW - INSTRUMENT_MAX_AGE_MS - 1 })).toMatchObject({ ok: false, reason: 'metadata-stale' });
      expect(instruments.parse(fixtures.metadataBody, { ...options, fetchedAt: NOW - INSTRUMENT_MAX_AGE_MS }).ok).toBe(true);
    }, T);

    test('instruments: rounding floors buys, ceils sells, refuses below minimums and never enlarges', () => {
      const venue = make();
      if (!venue.capabilities.instruments) return;
      const instruments = venue.capability('instruments');
      const parsed = instruments.parse(fixtures.metadataBody, { marketId: fixtures.marketId, now: NOW, fetchedAt: NOW });
      if (!parsed.ok) throw new Error(parsed.detail);
      const precision = parsed.instrument.precision, sd = precision.sizeDecimals, pd = precision.priceDecimals;
      expect(pd).toBeGreaterThan(0);
      const limit = `100000.${'1'.repeat(pd)}5`;
      const buy = instruments.round({ side: 'buy', quantity: `1.${'2'.repeat(sd)}9`, limitPrice: limit, referencePrice: '100000' }, precision);
      expect(buy).toMatchObject({ ok: true, quantity: `1.${'2'.repeat(sd)}`, limitPrice: `100000.${'1'.repeat(pd)}` });
      const sell = instruments.round({ side: 'sell', quantity: `1.${'2'.repeat(sd)}9`, limitPrice: limit, referencePrice: '100000' }, precision);
      expect(sell).toMatchObject({ ok: true, quantity: `1.${'2'.repeat(sd)}`, limitPrice: `100000.${'1'.repeat(pd - 1)}2` });
      const belowBase = atomsToDecimal(precision.minBaseAtoms - 1n, sd);
      expect(instruments.round({ side: 'buy', quantity: belowBase, referencePrice: '100000' }, precision)).toMatchObject({ ok: false, reason: 'minimum-quantity' });
      const minBase = atomsToDecimal(precision.minBaseAtoms, sd);
      expect(precision.minQuote.digits).toBeGreaterThan(0n);
      expect(instruments.round({ side: 'sell', quantity: minBase, referencePrice: '1' }, precision)).toMatchObject({ ok: false, reason: 'minimum-notional' });
      const exact = instruments.round({ side: 'sell', quantity: minBase, referencePrice: '100000' }, precision);
      expect(exact).toMatchObject({ ok: true, quantity: minBase, quantityAtoms: precision.minBaseAtoms });
      if (buy.ok) expect(buy.quantityAtoms * 10n).toBeLessThan(BigInt(`1${'2'.repeat(sd)}9`));
    }, T);

    test('market data through the venue matches a directly built stream', () => {
      const venue = make();
      if (!venue.capabilities.marketData || (fixtures.inactive ?? []).includes('marketData')) return;
      if (!fixtures.marketData) throw new Error('declared marketData needs a marketData fixture');
      const { emit, expected, normalize = (read: unknown) => read } = fixtures.marketData;
      emit(venue);
      const read = venue.capability('marketData')!.read(fixtures.marketId), direct = expected();
      expect(read).not.toBeNull(); expect(direct).not.toBeNull();
      expect(normalize(read)).toEqual(normalize(direct));
    }, T);

    test('funding ledger through the venue matches the pinned module', async () => {
      const venue = make();
      if (!venue.capabilities.funding) return;
      if (!fixtures.funding) throw new Error('declared funding needs a funding fixture');
      expect(typeof venue.capability('funding').source).toBe('string');
      expect(await fixtures.funding.run(venue)).toEqual(await fixtures.funding.expected());
    }, T);

    test('fees expose the pinned schedule and regular IOC tiers', () => {
      const venue = make();
      if (!venue.capabilities.fees) return;
      const fees = venue.capability('fees');
      expect(fees.regularIocTiers.length).toBeGreaterThan(0);
      if (fixtures.fees) {
        expect(fees.schedule).toBe(fixtures.fees.schedule as typeof fees.schedule);
        expect(fees.regularIocTiers).toBe(fixtures.fees.regularIocTiers as typeof fees.regularIocTiers);
        expect(fees.schedule.version as string).toBe(fixtures.fees.version);
      }
    }, T);

    test('paper fill model reproduces the recorded legs', () => {
      const venue = make();
      if (!venue.capabilities.paperFill) return;
      if (!fixtures.fill) throw new Error('declared paperFill needs a fill fixture');
      expect(fixtures.fill.run(venue)).toEqual(fixtures.fill.expected);
    }, T);

    // Registered at collection time from the fixture, so a venue without an attached client keeps the 'not attached' check above.
    if (fixtures.execution) {
      const execution = fixtures.execution;
      test('execution: the scripted venue declares execution and returns a client', () => {
        const venue = execution.scripted([]).venue;
        expect(venue.capabilities.execution).toBe(true);
        expect(typeof venue.capability('execution').submitIoc).toBe('function');
      }, T);
      executionChecks(execution);
    }
  });
}
