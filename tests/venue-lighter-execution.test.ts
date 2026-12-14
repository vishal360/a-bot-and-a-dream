// Isolation: fake signer, scripted injected fetch and mkdtemp coordinator databases only; no network, no real key.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { ExecutionCoordinator, type AccountBinding } from '../src/execution-coordinator';
import { createLighterTestnetVenue, lighterPaperVenue } from '../src/venue-lighter';
import { INSTRUMENT_MAX_AGE_MS } from '../src/venue-precision';
import { attachLighterExecution, CLIENT_BUSY, createLighterVenueSigningAdapter, GATE_FOUND, GATE_NO_HASH, GATE_LOOKUP_PENDING, GATE_NOT_FOUND, GATE_NOT_LOOKED_UP, GATE_OWN, GATE_UNREADABLE, type LighterExecutionVenue } from '../src/venue-lighter-execution';
import { EXEC_NOW, FAKE_KEY, TESTNET_BTC_ROW, executionHarness, lookupUrl, reply, testnetInstrument, type HarnessOptions, type Reply } from './fixtures/lighter-execution';

const T = 30_000;
const UNKNOWN = 'Transaction outcome unknown; reconcile before any further action';
const SEND = 'https://api.testnet.lighter.xyz/api/v1/sendTx';
const noRequest = (async () => { throw new Error('unexpected request'); }) as unknown as typeof fetch;
const binding: AccountBinding = { environment: 'testnet', chainId: '300', accountId: '7', apiKeyId: '4', generation: 'g1' };
const limits = { maxNotional: 1_000_000_000, maxTotalNotional: 2_000_000_000, maxPendingOrders: 5, snapshotMaxAgeMs: 60_000, leaseTtlMs: 10_000 };
const snapshot = (nextNonce = 40, sequence = 1) => ({ ...binding, verified: true as const, sequence, observedAt: EXEC_NOW, nextNonce,
  equity: 1_000_000_000, available: 1_000_000_000, grossNotional: 0, positions: { BTC: 1000 }, dailyLoss: { day: '2026-12-09', startEquity: 1_000_000_000, netCashFlow: 0 } });
const intent = (clientId: string, patch: object = {}) => ({ clientId, symbol: 'BTC', side: 'buy' as const, quantity: 100, worstPrice: 1_000_000, margin: 5_000_000, reduceOnly: false, ...patch });
const noKey = (h: { http: unknown[] }) => expect(JSON.stringify(h.http)).not.toContain(FAKE_KEY);

const cleanup: (() => void)[] = [];
afterEach(() => { for (const run of cleanup.splice(0).reverse()) run(); });
function diskPath() {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'venue-execution-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'oms.sqlite');
}
/** Coordinator over `file` using a fresh execution harness whose gate reads this coordinator's durable state. */
function coordinated(file: string, replies: Reply[] = [], options: HarnessOptions = {}) {
  let coordinator: ExecutionCoordinator | undefined;
  const h = executionHarness({ ...options, replies, unresolved: () => coordinator!.unresolvedSignedTransactions() });
  coordinator = new ExecutionCoordinator(file, binding, limits, createLighterVenueSigningAdapter(binding, h.venue), () => EXEC_NOW);
  const c = coordinator;
  let closed = false;
  const close = () => { if (!closed) { closed = true; c.close(); } };
  cleanup.push(close);
  return { h, c, close };
}

describe('attachLighterExecution', () => {
  test('testnet gains an execution client; every other capability delegates to the base venue', () => {
    const h = executionHarness();
    expect(typeof h.client.submitIoc).toBe('function'); expect(typeof h.client.lookupTransaction).toBe('function');
    expect(Object.isFrozen(h.venue)).toBe(true);
    expect(h.venue.identity).toBe(h.base.identity); expect(h.venue.capabilities).toBe(h.base.capabilities); expect(h.venue.rest).toBe(h.base.rest);
    expect(h.venue.capability('fees')).toBe(h.base.capability('fees'));
    expect(h.venue.capability('instruments')).toBe(h.base.capability('instruments'));
    expect(() => h.venue.capability('funding')).toThrow('Venue capability funding not declared for https://api.testnet.lighter.xyz#300');
    expect(h.venue.executionBinding).toMatchObject({ accountIndex: 7, keyIndex: 4 });
    expect(h.http).toEqual([]); expect(h.signerCalls).toEqual([]);
  }, T);

  test('mainnet, forged identities and a second attachment are refused', () => {
    const h = executionHarness(), options = { adapter: h.adapter, instruments: () => ({ BTC: testnetInstrument() }), now: () => EXEC_NOW, unresolved: () => [] };
    const mainnet = lighterPaperVenue({ request: noRequest });
    expect(() => attachLighterExecution(mainnet, options)).toThrow('Venue capability execution not declared for https://mainnet.zklighter.elliot.ai#304');
    const forged = { ...mainnet, capabilities: { ...mainnet.capabilities, execution: true } };
    expect(() => attachLighterExecution(forged, options)).toThrow('Execution requires the Lighter testnet identity');
    expect(() => attachLighterExecution(h.venue, options)).toThrow('Execution client already attached');
    expect(() => attachLighterExecution(createLighterTestnetVenue({ request: noRequest }), { ...options, unresolved: undefined as any })).toThrow('unresolved reader required');
  }, T);

  test('market 1 is refused on testnet; BTC must be 4096 with signing decimals 5/1', () => {
    const btc = testnetInstrument();
    expect(btc.marketId).toBe(4096);
    expect(() => executionHarness({ instruments: { ETH: { ...btc, symbol: 'ETH', marketId: 1 } } })).toThrow('Testnet market 1 is not bound');
    expect(() => executionHarness({ instruments: { BTC: { ...btc, marketId: 1 } } })).toThrow('Testnet BTC market binding mismatch');
    expect(() => executionHarness({ instruments: { BTC: { ...btc, signing: { sizeDecimals: 4, priceDecimals: 2 } } } })).toThrow('Testnet BTC market binding mismatch');
    expect(() => executionHarness({ instruments: { ETH: btc } })).toThrow('Invalid execution market symbol');
  }, T);

  test('execution scope is BTC on market 4096 only, and hand-built instruments must carry valid precision', () => {
    const btc = testnetInstrument();
    expect(() => executionHarness({ instruments: { ETH: { ...btc, symbol: 'ETH', marketId: 2048 } } })).toThrow('Execution scope is BTC on testnet market 4096 only');
    expect(() => executionHarness({ instruments: { BTC: btc, SOL: { ...btc, symbol: 'SOL', marketId: 2049 } } })).toThrow('Execution scope is BTC');
    const bad = (precision: object) => ({ BTC: { ...btc, precision: { ...btc.precision, ...precision } } as any });
    for (const precision of [{ minQuote: undefined }, { minQuote: { digits: 10, scale: 0 } }, { minQuote: { digits: 1n, scale: 19 } }, { minBaseAtoms: 0n },
      { minBaseAtoms: 20 }, { sizeDecimals: 9 }, { priceDecimals: -1 }, { sizeDecimals: 1.5 }])
      expect(() => executionHarness({ instruments: bad(precision) })).toThrow('Invalid execution instrument precision');
    expect(() => executionHarness({ instruments: { BTC: { ...btc, fetchedAt: Number.NaN } } })).toThrow('Invalid execution instrument precision');
    expect(() => executionHarness({ instruments: { BTC: { ...btc, signingMatchesSupported: 'yes' as any } } })).toThrow('Invalid execution instrument precision');
  }, T);

  test('a later instrument read outside the scope refuses in validate, before any coordinator claim', async () => {
    let instruments: Record<string, ReturnType<typeof testnetInstrument>> = { BTC: testnetInstrument() };
    const { h, c } = coordinated(diskPath(), [], { instruments: () => instruments });
    c.reconcileAccount(snapshot()); c.authorizeSession(binding); c.prepare(intent('A'));
    instruments = { BTC: { ...testnetInstrument(), precision: { ...testnetInstrument().precision, minQuote: undefined as any } } };
    await expect(c.submit('A')).rejects.toThrow('Execution pre-flight refused: Invalid execution instrument precision');
    expect(c.get('A')).toMatchObject({ state: 'prepared', nonce: null });
    expect(h.signerCalls).toEqual([]); expect(h.http).toEqual([]);
  }, T);
});

describe('execution client outcomes and hooks', () => {
  test('200 with the signed hash is accepted; the signer gets exactly the coordinator nonce', async () => {
    const h = executionHarness({ replies: [reply.accepted('0xsignedhash01'), reply.accepted('0xsignedhash02')] });
    expect(await h.client.submitIoc(h.order())).toEqual({ status: 'accepted', txHash: '0xsignedhash01' });
    expect(await h.client.submitIoc(h.order({ clientId: 'B', nonce: 977 }))).toEqual({ status: 'accepted', txHash: '0xsignedhash02' });
    expect(h.signerNonces).toEqual([40, 977]);
    expect(h.signerCalls.map(args => args[1])).toEqual([40, 977]);
    expect(h.signerCalls[0].slice(0, 8)).toEqual([4096, 40, 100, 1_000_000, 0, 0, 0, 0]);
    expect(h.http.map(r => [r.method, r.url])).toEqual([['POST', SEND], ['POST', SEND]]);
    noKey(h);
  }, T);

  test('an integer code other than 200 is rejected and does not gate later orders', async () => {
    const h = executionHarness({ replies: [reply.rejected, reply.accepted('0xsignedhash02')] });
    expect(await h.client.submitIoc(h.order())).toEqual({ status: 'rejected', reason: 'Venue rejected transaction' });
    expect((await h.client.submitIoc(h.order({ clientId: 'B', nonce: 41 }))).status).toBe('accepted');
    expect(h.http.map(r => r.method)).toEqual(['POST', 'POST']);
  }, T);

  for (const [name, script] of [['timeout', 'timeout'], ['non-JSON', 'non-json'], ['missing hash', reply.missingHash], ['hash mismatch', reply.accepted('0xother')]] as const) {
    test(`${name} is unknown and carries the signed hash`, async () => {
      const h = executionHarness({ replies: [script] });
      expect(await h.client.submitIoc(h.order())).toEqual({ status: 'unknown', reason: UNKNOWN, txHash: '0xsignedhash01' });
      noKey(h);
    }, T);
  }

  test('the signed hash is recorded before sendTx; a missing hook refuses before signing', async () => {
    const h = executionHarness({ replies: [reply.accepted('0xsignedhash01')] });
    await h.client.submitIoc(h.order());
    expect(h.events).toEqual(['sign:0xsignedhash01', 'record:0xsignedhash01', 'http:POST /api/v1/sendTx']);
    const bare = executionHarness();
    await expect(bare.client.submitIoc(h.order({ recordSignedTransaction: undefined as any }))).rejects.toThrow('Signed transaction hook required');
    expect(bare.signerCalls).toEqual([]); expect(bare.http).toEqual([]);
    const refusing = executionHarness();
    await expect(refusing.client.submitIoc(refusing.order({ recordSignedTransaction: () => { throw new Error('stale lease'); } }))).rejects.toThrow('signing failed');
    expect(refusing.http).toEqual([]);
  }, T);
});

describe('unknown outcome gate', () => {
  test('after an unknown, the order is never resent and reconcileUnknowns looks it up by signed hash', async () => {
    const h = executionHarness({ replies: ['timeout', reply.notFound, 'non-json', reply.found('0xsignedhash01')] });
    expect((await h.submit()).status).toBe('unknown');
    expect(h.durable).toEqual([{ clientId: 'A', signedTxHash: '0xsignedhash01', reduceOnly: false }]);
    expect(await h.submit()).toEqual({ status: 'unknown', reason: GATE_NOT_LOOKED_UP, txHash: '0xsignedhash01' });
    expect(h.http).toHaveLength(1); // a resubmit does no network I/O at all
    expect(await h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'unreadable' }]);
    expect(h.http[1]).toMatchObject({ method: 'GET', url: lookupUrl('0xsignedhash01') });
    expect(await h.submit()).toEqual({ status: 'unknown', reason: GATE_UNREADABLE, txHash: '0xsignedhash01' });
    expect(await h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'unreadable' }]);
    expect(await h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'found' }]);
    expect(await h.submit()).toEqual({ status: 'unknown', reason: GATE_FOUND, txHash: '0xsignedhash01' });
    // A found result is cached: no new lookups, and the same client ID is never resent.
    expect(await h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'found' }]);
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET', 'GET', 'GET']);
    expect(h.signerNonces).toEqual([40]);
    noKey(h);
  }, T);

  test('an unresolved unknown blocks openings; a reduction waits for one lookup, then goes through', async () => {
    const h = executionHarness({ replies: ['timeout', reply.notFound, reply.accepted('0xsignedhash02')] });
    await h.submit();
    await expect(h.submit({ clientId: 'B', nonce: 41 })).rejects.toThrow(GATE_NOT_LOOKED_UP);
    const reduction = { clientId: 'B', nonce: 41, side: 'sell' as const, reduceOnly: true, worstPrice: '99000.0' };
    await expect(h.submit(reduction)).rejects.toThrow(GATE_LOOKUP_PENDING);
    expect(h.http.map(r => r.method)).toEqual(['POST']); expect(h.signerNonces).toEqual([40]);
    await h.client.reconcileUnknowns();
    expect(h.http[1]).toMatchObject({ method: 'GET', url: lookupUrl('0xsignedhash01') });
    expect(await h.submit(reduction)).toEqual({ status: 'accepted', txHash: '0xsignedhash02' });
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET', 'POST']);
    expect(h.signerNonces).toEqual([40, 41]);
  }, T);

  test('a found lookup does not unblock openings while the durable order is unknown; reconciliation does', async () => {
    const h = executionHarness({ replies: ['timeout', reply.found('0xsignedhash01'), reply.accepted('0xsignedhash02'), reply.accepted('0xsignedhash03')] });
    await h.submit();
    await h.client.reconcileUnknowns();
    await expect(h.submit({ clientId: 'B', nonce: 41 })).rejects.toThrow(GATE_FOUND);
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET']);
    h.durable.splice(0); // the coordinator reconciled A from venue evidence
    expect((await h.submit({ clientId: 'B', nonce: 41 })).status).toBe('accepted');
    expect((await h.submit({ clientId: 'C', nonce: 42 })).status).toBe('accepted');
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET', 'POST', 'POST']);
    expect(h.signerNonces).toEqual([40, 41, 42]);
  }, T);

  test('an order the coordinator stops reporting leaves the gate, even if its hash was never found', async () => {
    const h = executionHarness({ replies: ['timeout', reply.notFound, reply.accepted('0xsignedhash02')] });
    await h.submit();
    await h.client.reconcileUnknowns();
    await expect(h.submit({ clientId: 'B', nonce: 41 })).rejects.toThrow(GATE_UNREADABLE);
    h.durable.splice(0); // reconciled to rejected or canceled; its hash will never be indexed
    expect(h.client.validate({ clientId: 'B', symbol: 'BTC', side: 'buy', quantity: '0.00100', worstPrice: '100000.0', reduceOnly: false, orderType: 'limit' })).toEqual({ ok: true });
    expect((await h.submit({ clientId: 'B', nonce: 41 })).status).toBe('accepted');
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET', 'POST']);
  }, T);

  test('a seeded unknown without a signed hash blocks openings with no lookup possible', async () => {
    const h = executionHarness({ replies: [reply.accepted('0xsignedhash01')], unresolved: () => [{ clientId: 'A', signedTxHash: null, reduceOnly: false }] });
    expect(await h.client.submitIoc(h.order())).toEqual({ status: 'unknown', reason: GATE_NO_HASH });
    await expect(h.client.submitIoc(h.order({ clientId: 'B', nonce: 41 }))).rejects.toThrow(GATE_NO_HASH);
    expect(await h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: null, state: 'no-hash' }]);
    expect(h.http).toEqual([]); expect(h.signerCalls).toEqual([]);
    expect((await h.client.submitIoc(h.order({ clientId: 'B', nonce: 41, side: 'sell', reduceOnly: true }))).status).toBe('accepted');
    expect(h.http.map(r => r.method)).toEqual(['POST']);
  }, T);

  test('gate reasons follow the cached lookup state and never claim absence without a not-found lookup', async () => {
    const rows = [{ clientId: 'U', signedTxHash: '0xsignedhash09', reduceOnly: false }];
    const h = executionHarness({ replies: ['timeout', reply.notFound, reply.found('0xsignedhash09'), reply.notFound], unresolved: () => rows });
    const { assertCurrentLease, recordSignedTransaction, nonce, ...opening } = h.order({ clientId: 'B', nonce: 41 });
    const reasons: string[] = [];
    const expectReason = async (reason: string) => {
      const verdict = h.client.validate(opening), own = await h.client.submitIoc(h.order({ clientId: 'U', nonce: 40 }));
      expect(verdict).toEqual({ ok: false, reason }); expect(own).toEqual({ status: 'unknown', reason, txHash: '0xsignedhash09' });
      reasons.push(reason);
    };
    await expectReason(GATE_NOT_LOOKED_UP);
    await h.client.reconcileUnknowns(); // the lookup times out and throws
    await expectReason(GATE_UNREADABLE);
    await h.client.reconcileUnknowns(); // HTTP 400: no not-found code is pinned
    await expectReason(GATE_UNREADABLE);
    await h.client.reconcileUnknowns();
    await expectReason(GATE_FOUND);
    // The least-established entry names the reason: a second order nobody has looked up outranks the found one.
    rows.push({ clientId: 'V', signedTxHash: '0xsignedhash10', reduceOnly: true });
    expect(h.client.validate(opening)).toEqual({ ok: false, reason: GATE_NOT_LOOKED_UP });
    await h.client.reconcileUnknowns(); // V reads unreadable; U is cached found and not looked up again
    expect(h.client.validate(opening)).toEqual({ ok: false, reason: GATE_UNREADABLE });
    expect(reasons).not.toContain(GATE_NOT_FOUND);
    expect(h.http.map(r => r.url)).toEqual([lookupUrl('0xsignedhash09'), lookupUrl('0xsignedhash09'), lookupUrl('0xsignedhash09'), lookupUrl('0xsignedhash10')]);
    expect(h.signerCalls).toEqual([]);
  }, T);

  test('submitIoc never looks anything up inside the lease, and a reconcile cannot overlap a submit', async () => {
    const h = executionHarness({ replies: ['timeout'], unresolved: () => [{ clientId: 'U', signedTxHash: '0xsignedhash09', reduceOnly: false }] });
    const leaseChecks: string[] = [];
    await expect(h.client.submitIoc(h.order({ side: 'sell', reduceOnly: true, assertCurrentLease: () => { leaseChecks.push('lease'); } }))).rejects.toThrow(GATE_LOOKUP_PENDING);
    expect(h.http).toEqual([]); expect(h.signerCalls).toEqual([]); expect(leaseChecks).toEqual([]);
    const pending = h.client.reconcileUnknowns();
    const { assertCurrentLease, recordSignedTransaction, nonce, ...close } = h.order({ side: 'sell', reduceOnly: true });
    expect(h.client.validate(close)).toEqual({ ok: false, reason: CLIENT_BUSY });
    await expect(h.client.submitIoc(h.order({ side: 'sell', reduceOnly: true }))).rejects.toThrow('Concurrent execution client call forbidden');
    expect(await pending).toEqual([{ clientId: 'U', txHash: '0xsignedhash09', state: 'unreadable' }]);
  }, T);
});

describe('precision and instrument checks', () => {
  test('coordinator-reserved orders are refused, never resized', async () => {
    const h = executionHarness();
    await expect(h.client.submitIoc(h.order({ quantity: '0.001001' }))).rejects.toThrow('Order violates venue precision');
    await expect(h.client.submitIoc(h.order({ worstPrice: '100000.05' }))).rejects.toThrow('Order violates venue precision');
    await expect(h.client.submitIoc(h.order({ side: 'sell', worstPrice: '100000.05' }))).rejects.toThrow('Order violates venue precision');
    await expect(h.client.submitIoc(h.order({ quantity: '0.00010' }))).rejects.toThrow('minimum-quantity');
    await expect(h.client.submitIoc(h.order({ quantity: '0.00020', worstPrice: '1000.0' }))).rejects.toThrow('minimum-notional');
    await expect(h.client.submitIoc(h.order({ symbol: 'ETH' }))).rejects.toThrow('Market outside the execution scope');
    expect(h.signerCalls).toEqual([]); expect(h.http).toEqual([]);
  }, T);

  test('stale instruments and mismatched signing decimals are refused', async () => {
    const stale = executionHarness({ now: () => EXEC_NOW + INSTRUMENT_MAX_AGE_MS + 1 });
    await expect(stale.client.submitIoc(stale.order())).rejects.toThrow('Instrument metadata stale');
    const early = executionHarness({ now: () => EXEC_NOW - 1 });
    await expect(early.client.submitIoc(early.order())).rejects.toThrow('Instrument metadata stale');
    const edge = executionHarness({ now: () => EXEC_NOW + INSTRUMENT_MAX_AGE_MS, replies: [reply.accepted('0xsignedhash01')] });
    expect((await edge.client.submitIoc(edge.order())).status).toBe('accepted');
    const mismatched = testnetInstrument({ ...TESTNET_BTC_ROW, supported_price_decimals: 2 });
    expect(mismatched.signingMatchesSupported).toBe(false);
    const h = executionHarness({ instruments: { BTC: mismatched } });
    await expect(h.client.submitIoc(h.order())).rejects.toThrow('Instrument signing decimals differ');
    for (const x of [stale, early, h]) { expect(x.signerCalls).toEqual([]); expect(x.http).toEqual([]); }
  }, T);
});

describe('coordinator signing adapter', () => {
  test('binding checks refuse mainnet chain, other accounts and an unattached venue', () => {
    const h = executionHarness();
    for (const bad of [{ chainId: '304' }, { accountId: '8' }, { apiKeyId: '5' }, { environment: 'fixture' as const }]) {
      expect(() => createLighterVenueSigningAdapter({ ...binding, ...bad }, h.venue)).toThrow('binding mismatch');
    }
    expect(() => createLighterVenueSigningAdapter(binding, createLighterTestnetVenue({ request: noRequest }) as LighterExecutionVenue)).toThrow('Execution client not attached');
  }, T);

  test('send without the hook refuses before signing; nonce passes through unchanged', async () => {
    const h = executionHarness({ replies: [reply.accepted('0xsignedhash01')] });
    const adapter = createLighterVenueSigningAdapter(binding, h.venue);
    const order = { binding, clientId: 'A', symbol: 'BTC', side: 'buy', quantity: 100, worstPrice: 1_000_000, reduceOnly: false, nonce: 55 } as any;
    await expect(adapter.send({ order, nonce: 55, fence: 1, leaseOwner: 'x', assertCurrentLease: () => {} })).rejects.toThrow('Signed transaction hook required');
    await expect(adapter.send({ order, nonce: 56, fence: 1, leaseOwner: 'x', assertCurrentLease: () => {}, recordSignedTransaction: () => {} })).rejects.toThrow('Send nonce differs');
    expect(h.signerCalls).toEqual([]);
    const sent = await adapter.send({ order, nonce: 55, fence: 1, leaseOwner: 'x', assertCurrentLease: () => {}, recordSignedTransaction: () => {} });
    expect(sent).toEqual({ accepted: true, transactionId: '0xsignedhash01' });
    expect(h.signerNonces).toEqual([55]);
  }, T);

  test('a real coordinator: stale metadata refuses at submit before the nonce claim; nothing is wedged', async () => {
    let instruments = { BTC: testnetInstrument() };
    const { h, c } = coordinated(diskPath(), [reply.accepted('0xsignedhash01')], { instruments: () => instruments });
    c.reconcileAccount(snapshot()); c.authorizeSession(binding); c.prepare(intent('A'));
    instruments = { BTC: testnetInstrument(TESTNET_BTC_ROW, EXEC_NOW - INSTRUMENT_MAX_AGE_MS - 1) };
    await expect(c.submit('A')).rejects.toThrow('Execution pre-flight refused: Instrument metadata stale');
    expect(c.get('A')).toMatchObject({ state: 'prepared', nonce: null });
    expect(c.get('A')!.dispatchAttemptAt).toBeUndefined();
    expect(c.unresolvedSignedTransactions()).toEqual([]);
    expect(h.signerCalls).toEqual([]); expect(h.http).toEqual([]);
    // No nonce row exists, so the never-dispatched proof holds and the reservation is released.
    expect(c.cancelPrepared('A').state).toBe('canceled');
    // A refreshed instrument read takes effect immediately; the same API key still submits with nonce 40.
    instruments = { BTC: testnetInstrument() };
    c.prepare(intent('R', { side: 'sell', reduceOnly: true }));
    expect(await c.submit('R')).toMatchObject({ state: 'acknowledged', nonce: 40 });
    expect(h.signerNonces).toEqual([40]);
  }, T);

  test('a real coordinator: a below-minimum order is refused at prepare; a reduce-only close then submits', async () => {
    const { h, c } = coordinated(diskPath(), [reply.accepted('0xsignedhash01')]);
    c.reconcileAccount(snapshot()); c.authorizeSession(binding);
    expect(() => c.prepare(intent('A', { quantity: 10 }))).toThrow('Execution pre-flight refused: Order refused: minimum-quantity');
    expect(() => c.prepare(intent('B', { quantity: 20, worstPrice: 10_000 }))).toThrow('minimum-notional');
    expect(() => c.prepare(intent('C', { symbol: 'ETH' }))).toThrow('Market outside the execution scope');
    expect(c.get('A')).toBeNull(); expect(c.get('B')).toBeNull(); expect(c.get('C')).toBeNull();
    c.prepare(intent('R', { side: 'sell', reduceOnly: true }));
    expect(await c.submit('R')).toMatchObject({ state: 'acknowledged', nonce: 40, signedTxHash: '0xsignedhash01' });
    expect(c.unresolvedSignedTransactions()).toEqual([]);
    expect(h.signerNonces).toEqual([40]);
  }, T);

  test('validate reports every local refusal as a verdict without I/O', async () => {
    const h = executionHarness({ replies: [reply.notFound], unresolved: () => [{ clientId: 'U', signedTxHash: '0xsignedhash09', reduceOnly: false }] });
    const check = ({ assertCurrentLease, recordSignedTransaction, nonce, ...rest }: ReturnType<typeof h.order>) => rest;
    expect(h.client.validate(check(h.order()))).toEqual({ ok: false, reason: GATE_NOT_LOOKED_UP });
    expect(h.client.validate(check(h.order({ clientId: 'U', side: 'sell', reduceOnly: true })))).toEqual({ ok: false, reason: GATE_OWN });
    expect(h.client.validate(check(h.order({ side: 'sell', reduceOnly: true })))).toEqual({ ok: false, reason: GATE_LOOKUP_PENDING });
    expect(h.http).toEqual([]);
    await h.client.reconcileUnknowns();
    h.http.splice(0);
    expect(h.client.validate(check(h.order({ side: 'sell', reduceOnly: true })))).toEqual({ ok: true });
    expect(h.client.validate(check(h.order({ side: 'sell', reduceOnly: true })), EXEC_NOW + INSTRUMENT_MAX_AGE_MS + 1)).toEqual({ ok: false, reason: 'Instrument metadata stale' });
    expect(h.client.validate(check(h.order({ side: 'sell', reduceOnly: true, quantity: '0.00010' }))).ok).toBe(false);
    expect(h.client.validate(check(h.order({ side: 'bogus' as any, reduceOnly: true })))).toMatchObject({ ok: false });
    expect(h.http).toEqual([]); expect(h.signerCalls).toEqual([]);
  }, T);

  test('a real coordinator: accepted acknowledges with the signed hash recorded before sendTx', async () => {
    const { h, c } = coordinated(diskPath(), [reply.accepted('0xsignedhash01')]);
    c.reconcileAccount(snapshot()); c.authorizeSession(binding); c.prepare(intent('A'));
    expect(await c.submit('A')).toMatchObject({ state: 'acknowledged', nonce: 40, signedTxHash: '0xsignedhash01', transactionId: '0xsignedhash01' });
    expect(h.signerNonces).toEqual([40]);
    expect(h.events).toEqual(['sign:0xsignedhash01', 'http:POST /api/v1/sendTx']);
    expect(c.unresolvedSignedTransactions()).toEqual([]);
  }, T);

  test('a real coordinator: sendTx timeout leaves the order unknown with the signed hash; the next call is the lookup', async () => {
    const { h, c } = coordinated(diskPath(), ['timeout']);
    c.reconcileAccount(snapshot()); c.authorizeSession(binding); c.prepare(intent('A'));
    expect(await c.submit('A')).toMatchObject({ state: 'unknown', nonce: 40, signedTxHash: '0xsignedhash01' });
    expect(c.unresolvedSignedTransactions()).toEqual([{ clientId: 'A', signedTxHash: '0xsignedhash01', reduceOnly: false }]);
    expect((await c.submit('A')).state).toBe('unknown');
    expect(await h.client.submitIoc(h.order({ nonce: 40 }))).toEqual({ status: 'unknown', reason: GATE_NOT_LOOKED_UP, txHash: '0xsignedhash01' });
    expect(h.http).toHaveLength(1);
    h.replies.push(reply.notFound);
    expect(await h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'unreadable' }]);
    expect(h.http.map(r => [r.method, r.url])).toEqual([['POST', SEND], ['GET', lookupUrl('0xsignedhash01')]]);
    noKey(h);
  }, T);

  test('a real coordinator: after an unknown, a reduce-only close waits for the lookup with no nonce claimed, then submits', async () => {
    const { h, c } = coordinated(diskPath(), ['timeout', reply.notFound, reply.accepted('0xsignedhash02')]);
    c.reconcileAccount(snapshot()); c.authorizeSession(binding); c.prepare(intent('A'));
    expect(await c.submit('A')).toMatchObject({ state: 'unknown', nonce: 40 });
    c.reconcileAccount(snapshot(41, 2)); // the venue consumed nonce 40
    expect(() => c.prepare(intent('R', { side: 'sell', reduceOnly: true }))).toThrow(GATE_LOOKUP_PENDING);
    expect(c.get('R')).toBeNull();
    expect(h.http.map(r => r.method)).toEqual(['POST']);
    await h.client.reconcileUnknowns(); // outside any coordinator lease
    c.prepare(intent('R', { side: 'sell', reduceOnly: true }));
    expect(await c.submit('R')).toMatchObject({ state: 'acknowledged', nonce: 41, signedTxHash: '0xsignedhash02' });
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET', 'POST']);
    expect(h.signerNonces).toEqual([40, 41]);
  }, T);

  test('a real coordinator: a reduce-only close that overlaps reconcileUnknowns claims nothing, then submits after it', async () => {
    const file = diskPath();
    const { h, c } = coordinated(file, ['timeout', reply.notFound, 'timeout', reply.accepted('0xsignedhash02')]);
    const nonceRows = () => { const db = new Database(file, { readonly: true }); try { return db.query('SELECT nonce, client_id FROM oms_nonces ORDER BY nonce').all(); } finally { db.close(); } };
    c.reconcileAccount(snapshot()); c.authorizeSession(binding); c.prepare(intent('A'));
    expect(await c.submit('A')).toMatchObject({ state: 'unknown', nonce: 40 });
    c.reconcileAccount(snapshot(41, 2)); // the venue consumed nonce 40
    await h.client.reconcileUnknowns(); // U has been looked up once, so GATE_LOOKUP_PENDING no longer applies
    c.prepare(intent('R', { side: 'sell', reduceOnly: true }));
    const pending = h.client.reconcileUnknowns(); // in flight: awaiting the lookup of A
    expect(() => c.prepare(intent('R2', { side: 'sell', reduceOnly: true }))).toThrow(`Execution pre-flight refused: ${CLIENT_BUSY}`);
    expect(c.get('R2')).toBeNull();
    await expect(c.submit('R')).rejects.toThrow(`Execution pre-flight refused: ${CLIENT_BUSY}`);
    expect(c.get('R')).toMatchObject({ state: 'prepared', nonce: null });
    expect(c.get('R')!.dispatchAttemptAt).toBeUndefined();
    expect(c.unresolvedSignedTransactions()).toEqual([{ clientId: 'A', signedTxHash: '0xsignedhash01', reduceOnly: false }]);
    expect(nonceRows()).toEqual([{ nonce: 40, client_id: 'A' }]);
    expect(h.signerNonces).toEqual([40]);
    expect(await pending).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'unreadable' }]);
    expect(await c.submit('R')).toMatchObject({ state: 'acknowledged', nonce: 41, signedTxHash: '0xsignedhash02' });
    expect(nonceRows()).toEqual([{ nonce: 40, client_id: 'A' }, { nonce: 41, client_id: 'R' }]);
    expect(c.unresolvedSignedTransactions()).toEqual([{ clientId: 'A', signedTxHash: '0xsignedhash01', reduceOnly: false }]);
    expect(h.http.map(r => r.method)).toEqual(['POST', 'GET', 'GET', 'POST']);
    expect(h.signerNonces).toEqual([40, 41]);
  }, T);

  test('restart: a new client over the same coordinator DB refuses every submit until it has looked up, and openings after', async () => {
    const file = diskPath();
    const first = coordinated(file, ['timeout']);
    first.c.reconcileAccount(snapshot()); first.c.authorizeSession(binding); first.c.prepare(intent('A'));
    expect(await first.c.submit('A')).toMatchObject({ state: 'unknown', signedTxHash: '0xsignedhash01' });
    first.close();

    const second = coordinated(file, [reply.notFound]);
    await expect(second.h.client.submitIoc(second.h.order({ clientId: 'R', nonce: 41, side: 'sell', reduceOnly: true }))).rejects.toThrow(GATE_LOOKUP_PENDING);
    expect(second.h.http).toEqual([]);
    await second.h.client.reconcileUnknowns();
    expect(second.h.http).toEqual([{ method: 'GET', url: lookupUrl('0xsignedhash01'), body: '' }]);
    await expect(second.h.client.submitIoc(second.h.order({ clientId: 'B', nonce: 41 }))).rejects.toThrow(GATE_UNREADABLE);
    expect(await second.h.client.submitIoc(second.h.order({ nonce: 40 }))).toEqual({ status: 'unknown', reason: GATE_UNREADABLE, txHash: '0xsignedhash01' });
    expect(second.h.http).toHaveLength(1);
    expect(second.h.signerCalls).toEqual([]);
  }, T);

  test('restart: a found lookup is not forgotten within an instance and is looked up again by the next one', async () => {
    const file = diskPath();
    const first = coordinated(file, ['timeout']);
    first.c.reconcileAccount(snapshot()); first.c.authorizeSession(binding); first.c.prepare(intent('A'));
    await first.c.submit('A');
    first.close();
    const second = coordinated(file, [reply.found('0xsignedhash01'), reply.accepted('0xsignedhash01')]);
    expect(await second.h.client.reconcileUnknowns()).toEqual([{ clientId: 'A', txHash: '0xsignedhash01', state: 'found' }]);
    expect(await second.h.client.submitIoc(second.h.order())).toEqual({ status: 'unknown', reason: GATE_FOUND, txHash: '0xsignedhash01' });
    // The durable order is still unknown, but this instance saw it found: no second lookup, and a reduction proceeds.
    await second.h.client.reconcileUnknowns();
    expect((await second.h.client.submitIoc(second.h.order({ clientId: 'R', nonce: 41, side: 'sell', reduceOnly: true }))).status).toBe('accepted');
    expect(second.h.http.map(r => r.method)).toEqual(['GET', 'POST']);
    second.close();
    const third = coordinated(file, [reply.notFound]);
    await expect(third.h.client.submitIoc(third.h.order({ clientId: 'C', nonce: 42 }))).rejects.toThrow(GATE_NOT_LOOKED_UP);
    expect(third.h.http).toEqual([]);
    await third.h.client.reconcileUnknowns();
    expect(third.h.http).toEqual([{ method: 'GET', url: lookupUrl('0xsignedhash01'), body: '' }]);
  }, T);
});
