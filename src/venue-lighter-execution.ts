/**
 * Optional testnet execution only; never imported by src/server.ts (closure test) and never reads credentials.
 * Nonces come only from ExecutionCoordinator: this module passes the allocated nonce through and never chooses one.
 *
 * An `unknown` outcome is never retried. `reconcileUnknowns` looks up each unresolved signed hash, and every submit is
 * refused until each one has been looked up once; the lookups run before ExecutionCoordinator.submit(), never inside
 * its lease. The gate is rebuilt from the durable reader on every call: the order is never resent, and openings stay
 * blocked while the coordinator reports any unresolved order, found or not. Lookup results are only a cache.
 *
 * Every deterministic local refusal lives in `validate`, which the coordinator signing adapter runs as `preflight`
 * before ExecutionCoordinator claims a nonce. A refusal therefore never leaves an `unknown` order or a nonce claim.
 */
import { assertTestnetMarketBinding, LighterTestnetAdapter, LIGHTER_TESTNET_CHAIN_ID, LIGHTER_TESTNET_ORIGIN, type TestnetAdapterOptions, type TestnetMarket } from './lighter-testnet-adapter';
import type { AccountBinding, ExecutionIntent, VenueSigningAdapter } from './execution-coordinator';
import type { ExecutionOutcome, ExecutionVerdict, TransactionLookup, UnknownGateReport, Venue, VenueCapabilityMap, VenueCapabilityName, VenueExecutionClient, VenueOrderCheck, VenueOrderRequest } from './venue';
import { ceilAtoms, floorAtoms, INSTRUMENT_MAX_AGE_MS, roundOrder, type LighterInstrument } from './venue-precision';

/** Durable unresolved order as ExecutionCoordinator reports it; a null hash means signing never completed. */
export type UnresolvedSignedTransaction = Readonly<{ clientId: string; signedTxHash: string | null; reduceOnly: boolean }>;

/** Instruments by symbol, parsed through the venue. */
export type ExecutionInstruments = Readonly<Record<string, LighterInstrument>>;

export type LighterExecutionOptions = {
  adapter: TestnetAdapterOptions;
  /** Current instruments, re-read and re-validated on every validate and submit so a refresh takes effect. */
  instruments: () => ExecutionInstruments;
  now: () => number;
  /** Durable gate seed, bound to ExecutionCoordinator.unresolvedSignedTransactions() in production; read on every submit. */
  unresolved: () => readonly UnresolvedSignedTransaction[];
};

/** A venue with an execution client attached; `executionBinding` lets the coordinator signing adapter check its account. */
export type LighterExecutionVenue = Venue & {
  readonly executionBinding: Readonly<{ accountIndex: number; keyIndex: number; instruments: () => ExecutionInstruments }>;
};

/** Only for a lookup that returned `not-found`; unreachable while LIGHTER_TX_NOT_FOUND_CODES is empty. */
export const GATE_NOT_FOUND = 'Unknown outcome unresolved; lookup did not find the transaction';
/** Presence is not established: these two never claim the transaction is absent. */
export const GATE_NOT_LOOKED_UP = 'Unknown outcome unresolved; transaction not looked up yet by this client';
export const GATE_UNREADABLE = 'Unknown outcome unresolved; lookup unreadable, transaction presence unknown';
export const GATE_FOUND = 'Transaction found; nonce consumed; reconcile through ExecutionCoordinator evidence';
export const GATE_NO_HASH = 'Unknown outcome has no signed hash; reconcile through ExecutionCoordinator evidence';
export const GATE_OWN = 'Order has an unresolved unknown outcome and is never resent';
export const GATE_LOOKUP_PENDING = 'Unresolved signed transaction not looked up yet; run reconcileUnknowns before any submit';
export const CLIENT_BUSY = 'Execution client busy; reconcile or submit in progress';

const SYMBOL = /^[A-Z0-9-]{1,32}$/;
/** Phase 2 execution scope: BTC on testnet market 4096 only. Generalizing markets is Phase 3. */
const EXECUTION_SCOPE = Object.freeze({ symbol: 'BTC', marketId: 4096 });
const decimals = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 8;
/** Re-checks the fields a hand-built instrument could omit, so a malformed one is refused before any order exists. */
function wellFormed(instrument: LighterInstrument) {
  const p = instrument.precision, q = p?.minQuote;
  return !!p && decimals(p.sizeDecimals) && decimals(p.priceDecimals) && typeof p.minBaseAtoms === 'bigint' && p.minBaseAtoms > 0n
    && !!q && typeof q.digits === 'bigint' && q.digits >= 0n && Number.isInteger(q.scale) && q.scale >= 0 && q.scale <= 18
    && typeof instrument.signingMatchesSupported === 'boolean' && Number.isSafeInteger(instrument.fetchedAt);
}
type GateEntry = { txHash: string | null; reduceOnly: boolean };
type Checked = { ok: true; instrument: LighterInstrument; quantity: string; worstPrice: string } | { ok: false; reason: string };

function signingMarket(instrument: LighterInstrument): TestnetMarket {
  return Object.freeze({ market_id: instrument.marketId, size_decimals: instrument.signing.sizeDecimals, price_decimals: instrument.signing.priceDecimals });
}
/** True when the decimal string carries no digits beyond `decimals`; coordinator-reserved orders are never resized. */
function exactAt(value: string, decimals: number) { return floorAtoms(value, decimals) === ceilAtoms(value, decimals); }
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Reads the live instruments and re-checks each one; throws on anything outside the execution scope. */
function instrumentReader(source: () => ExecutionInstruments): () => ExecutionInstruments {
  return () => {
    let current: ExecutionInstruments;
    try { current = source(); } catch { throw new Error('Execution instruments unavailable'); }
    if (!current || typeof current !== 'object') throw new Error('Execution instruments required');
    return Object.freeze(Object.fromEntries(Object.entries(current).map(([symbol, instrument]) => {
      if (!SYMBOL.test(symbol) || instrument?.symbol !== symbol) throw new Error('Invalid execution market symbol');
      assertTestnetMarketBinding(symbol, signingMarket(instrument));
      if (symbol !== EXECUTION_SCOPE.symbol || instrument.marketId !== EXECUTION_SCOPE.marketId) throw new Error('Execution scope is BTC on testnet market 4096 only');
      if (!wellFormed(instrument)) throw new Error('Invalid execution instrument precision');
      return [symbol, instrument];
    })));
  };
}

function executionClient(adapter: LighterTestnetAdapter, options: LighterExecutionOptions, instruments: () => ExecutionInstruments): VenueExecutionClient {
  /** Mirror of the durable unresolved set, rebuilt by seed(); never holds an entry the coordinator no longer reports. */
  const gate = new Map<string, GateEntry>();
  /** clientId -> signed hash this instance saw found; a lookup cache only, pruned with the gate. The order stays unknown. */
  const found = new Map<string, string>();
  /** clientId -> last lookup result this instance obtained for the current hash; pruned with the gate. */
  const looked = new Map<string, TransactionLookup>();
  let busy = false;
  const seed = () => {
    const rows = options.unresolved();
    if (!Array.isArray(rows)) throw new Error('Unresolved transaction reader failed');
    const live = new Map<string, GateEntry>();
    for (const row of rows) {
      if (!row || typeof row.clientId !== 'string' || !row.clientId || typeof row.reduceOnly !== 'boolean'
        || (row.signedTxHash !== null && typeof row.signedTxHash !== 'string')) throw new Error('Invalid unresolved transaction');
      const prior = live.get(row.clientId);
      live.set(row.clientId, { txHash: row.signedTxHash ?? prior?.txHash ?? null, reduceOnly: row.reduceOnly });
    }
    gate.clear();
    for (const [clientId, entry] of live) gate.set(clientId, entry);
    for (const clientId of [...found.keys()]) if (gate.get(clientId)?.txHash !== found.get(clientId)) found.delete(clientId);
    for (const [clientId, lookup] of [...looked]) if (gate.get(clientId)?.txHash !== lookup.txHash) looked.delete(clientId);
  };
  /** Reason one unresolved entry blocks, from the cached lookup state only; never claims absence without a not-found lookup. */
  const entryReason = (clientId: string, entry: GateEntry) => {
    if (entry.txHash === null) return GATE_NO_HASH;
    if (found.has(clientId)) return GATE_FOUND;
    const state = looked.get(clientId)?.state;
    return state === undefined ? GATE_NOT_LOOKED_UP : state === 'not-found' ? GATE_NOT_FOUND : GATE_UNREADABLE;
  };
  /** Reason an unresolved set blocks an opening: the least-established entry wins, found-but-unreconciled last. */
  const blockedReason = () => {
    const reasons = new Set<string>([...gate].map(([clientId, entry]) => entryReason(clientId, entry)));
    return [GATE_NO_HASH, GATE_NOT_LOOKED_UP, GATE_UNREADABLE, GATE_NOT_FOUND].find(reason => reasons.has(reason)) ?? GATE_FOUND;
  };
  /** Every deterministic local refusal, at the instant `at`; no I/O and no throw. */
  const check = (request: VenueOrderCheck, at: number): Checked => {
    try {
      if (!request || typeof request.clientId !== 'string' || !request.clientId || typeof request.symbol !== 'string'
        || typeof request.quantity !== 'string' || typeof request.worstPrice !== 'string' || typeof request.reduceOnly !== 'boolean') return { ok: false, reason: 'Invalid execution order' };
      seed();
      if (gate.has(request.clientId)) return { ok: false, reason: GATE_OWN };
      // Mirrors the coordinator: an unresolved unknown blocks openings, not reductions, until it is reconciled.
      if (!request.reduceOnly && gate.size) return { ok: false, reason: blockedReason() };
      if ([...gate].some(([clientId, entry]) => entry.txHash !== null && !looked.has(clientId))) return { ok: false, reason: GATE_LOOKUP_PENDING };
      const current = instruments();
      const instrument = Object.hasOwn(current, request.symbol) ? current[request.symbol] : undefined;
      if (!instrument) return { ok: false, reason: 'Market outside the execution scope' };
      if (!Number.isFinite(at) || at < instrument.fetchedAt || at - instrument.fetchedAt > INSTRUMENT_MAX_AGE_MS) return { ok: false, reason: 'Instrument metadata stale' };
      if (!instrument.signingMatchesSupported) return { ok: false, reason: 'Instrument signing decimals differ from supported decimals' };
      const { sizeDecimals, priceDecimals } = instrument.precision;
      const rounded = roundOrder({ side: request.side, quantity: request.quantity, limitPrice: request.worstPrice, referencePrice: request.worstPrice }, instrument.precision);
      if (!rounded.ok) return { ok: false, reason: `Order refused: ${rounded.reason}: ${rounded.detail}` };
      if (rounded.limitPrice === undefined || !exactAt(request.quantity, sizeDecimals) || !exactAt(request.worstPrice, priceDecimals)) return { ok: false, reason: 'Order violates venue precision' };
      return { ok: true, instrument, quantity: rounded.quantity, worstPrice: rounded.limitPrice };
    } catch (error) { return { ok: false, reason: `Execution pre-flight failed: ${message(error)}` }; }
  };
  return Object.freeze({
    validate(request: VenueOrderCheck, at: number = options.now()): ExecutionVerdict {
      // submitIoc() would throw while busy; the coordinator pre-flight and send run in one synchronous turn, so refusing
      // here keeps a reconcile or send in flight from turning the next send into a claimed nonce with no venue evidence.
      if (busy) return { ok: false, reason: CLIENT_BUSY };
      const verdict = check(request, at);
      return verdict.ok ? { ok: true } : { ok: false, reason: verdict.reason };
    },
    async submitIoc(request: VenueOrderRequest): Promise<ExecutionOutcome> {
      if (typeof request?.recordSignedTransaction !== 'function') throw new Error('Signed transaction hook required');
      if (typeof request.assertCurrentLease !== 'function') throw new Error('Lease assertion required');
      if (typeof request.clientId !== 'string' || !request.clientId) throw new Error('Invalid client ID');
      if (request.dispatchAt !== undefined && !Number.isSafeInteger(request.dispatchAt)) throw new Error('Invalid dispatch time');
      if (busy) throw new Error('Concurrent execution client call forbidden');
      busy = true;
      try {
        // Gate first, from durable state and cached lookups only: no network I/O runs inside the coordinator lease.
        seed();
        const foundHash = found.get(request.clientId);
        if (foundHash !== undefined) return { status: 'unknown', reason: GATE_FOUND, txHash: foundHash };
        const own = gate.get(request.clientId);
        if (own) return own.txHash === null ? { status: 'unknown', reason: GATE_NO_HASH } : { status: 'unknown', reason: entryReason(request.clientId, own), txHash: own.txHash };
        // Same checks as validate(); through the coordinator they already passed before the nonce claim.
        const verdict = check(request, request.dispatchAt ?? options.now());
        if (!verdict.ok) throw new Error(verdict.reason);

        let signed: string | undefined;
        const result = await adapter.submitIoc({
          market: signingMarket(verdict.instrument), clientOrderIndex: request.nonce, nonce: request.nonce,
          quantity: verdict.quantity, worstPrice: verdict.worstPrice, side: request.side, reduceOnly: request.reduceOnly, orderType: request.orderType,
        }, request.assertCurrentLease, txHash => { request.recordSignedTransaction(txHash); signed = txHash; });
        if (result.status === 'accepted') return { status: 'accepted', txHash: result.txHash };
        if (result.status === 'rejected') return { status: 'rejected', reason: result.reason };
        // The coordinator records the order 'unknown'; the next seed() reads it back from durable state.
        return signed === undefined ? { status: 'unknown', reason: result.reason } : { status: 'unknown', reason: result.reason, txHash: signed };
      } finally { busy = false; }
    },
    async reconcileUnknowns(): Promise<UnknownGateReport> {
      if (busy) throw new Error('Concurrent execution client call forbidden');
      busy = true;
      try {
        seed();
        const report: UnknownGateReport[number][] = [];
        for (const [clientId, entry] of [...gate]) {
          if (entry.txHash === null) { report.push(Object.freeze({ clientId, txHash: null, state: 'no-hash' })); continue; }
          // A found transaction is cached and never looked up again; anything else is looked up afresh.
          let lookup = found.has(clientId) ? looked.get(clientId) : undefined;
          if (lookup?.state !== 'found') {
            try { lookup = await adapter.lookupTransaction(entry.txHash); } catch { lookup = { state: 'unreadable', txHash: entry.txHash }; }
            looked.set(clientId, lookup);
            if (lookup.state === 'found') found.set(clientId, entry.txHash);
          }
          report.push(Object.freeze({ clientId, txHash: entry.txHash, state: lookup.state }));
        }
        return Object.freeze(report);
      } finally { busy = false; }
    },
    lookupTransaction(txHash: string): Promise<TransactionLookup> { return adapter.lookupTransaction(txHash); },
  });
}

/**
 * Attaches the testnet execution client. Refused unless the venue declares execution and carries the adapter's pinned
 * origin and chain, so mainnet (execution: false) can never gain a client. Every other capability delegates unchanged.
 */
export function attachLighterExecution(venue: Venue, options: LighterExecutionOptions): LighterExecutionVenue {
  const label = `${String(venue?.identity?.restBase)}#${String(venue?.identity?.chainId)}`;
  if (venue?.capabilities?.execution !== true) throw new Error(`Venue capability execution not declared for ${label}`);
  if (venue.identity.restBase !== LIGHTER_TESTNET_ORIGIN || venue.identity.chainId !== LIGHTER_TESTNET_CHAIN_ID) throw new Error('Execution requires the Lighter testnet identity');
  let attached = true;
  try { venue.capability('execution'); } catch { attached = false; }
  if (attached) throw new Error('Execution client already attached');
  if (!options || typeof options.now !== 'function' || typeof options.unresolved !== 'function') throw new Error('Execution clock and unresolved reader required');
  if (typeof options.instruments !== 'function') throw new Error('Execution instruments reader required');
  const instruments = instrumentReader(options.instruments);
  instruments(); // attach-time check; every later read is checked again
  const adapter = new LighterTestnetAdapter(options.adapter);
  const client = executionClient(adapter, options, instruments);
  return Object.freeze({
    identity: venue.identity, capabilities: venue.capabilities, rest: venue.rest,
    executionBinding: Object.freeze({ accountIndex: options.adapter.accountIndex, keyIndex: options.adapter.keyIndex, instruments }),
    capability<K extends VenueCapabilityName>(name: K): VenueCapabilityMap[K] {
      return (name === 'execution' ? client : venue.capability(name)) as VenueCapabilityMap[K];
    },
  });
}

function decimal(integer: number, places: number) {
  if (!Number.isSafeInteger(integer) || integer <= 0 || !Number.isInteger(places) || places < 0 || places > 8) throw new Error('Invalid scaled execution integer');
  const text = String(integer).padStart(places + 1, '0');
  return places ? `${text.slice(0, -places)}.${text.slice(-places)}` : text;
}

/**
 * ExecutionCoordinator signing adapter over an attached venue. OMS quantity is base atoms and price is venue price atoms
 * at the signing decimals, as in the testnet bridge. `preflight` runs every local refusal before the nonce claim.
 * Rejected and unknown outcomes throw, so the coordinator keeps the order 'unknown' with its reservation (existing
 * fail-closed behavior); acceptance is not a fill.
 */
export function createLighterVenueSigningAdapter(binding: AccountBinding, venue: LighterExecutionVenue): VenueSigningAdapter {
  const execution = venue?.executionBinding;
  if (!execution) throw new Error('Execution client not attached');
  if (binding.environment !== 'testnet' || binding.chainId !== '300'
    || binding.accountId !== String(execution.accountIndex) || binding.apiKeyId !== String(execution.keyIndex)) throw new Error('Testnet signing adapter account/key/chain binding mismatch');
  binding = Object.freeze({ ...binding });
  const moneyScales = new Set(Object.values(execution.instruments()).map(m => m.signing.sizeDecimals + m.signing.priceDecimals));
  if (moneyScales.size > 1) throw new Error('Mixed market product scales require reviewed normalization; signing adapter refused');
  const client = venue.capability('execution');
  /** OMS integers to the client's decimal strings at the instrument's signing decimals. */
  const orderCheck = (order: Readonly<ExecutionIntent>): VenueOrderCheck => {
    const instruments = execution.instruments();
    const instrument = Object.hasOwn(instruments, order.symbol) ? instruments[order.symbol] : undefined;
    if (!instrument) throw new Error('Market outside the execution scope');
    return { clientId: order.clientId, symbol: order.symbol, side: order.side,
      quantity: decimal(order.quantity, instrument.signing.sizeDecimals), worstPrice: decimal(order.worstPrice, instrument.signing.priceDecimals),
      reduceOnly: order.reduceOnly, orderType: 'limit' };
  };
  return {
    preflight(intent, now) {
      let verdict: ExecutionVerdict;
      try { verdict = client.validate(orderCheck(intent), now); } catch (error) { verdict = { ok: false, reason: message(error) }; }
      if (!verdict.ok) throw new Error(`Execution pre-flight refused: ${verdict.reason}`);
    },
    async send(request) {
      const { order, assertCurrentLease, recordSignedTransaction } = request;
      for (const key of ['environment', 'chainId', 'accountId', 'apiKeyId', 'generation'] as const)
        if (order.binding[key] !== binding[key]) throw new Error('Order signing adapter binding mismatch');
      if (request.nonce > 2 ** 48 - 1) throw new Error('Unknown market or client index overflow');
      if (request.nonce !== order.nonce) throw new Error('Send nonce differs from the durable order nonce');
      if (typeof recordSignedTransaction !== 'function') throw new Error('Signed transaction hook required');
      const check = orderCheck(order);
      assertCurrentLease();
      const outcome = await client.submitIoc({ ...check, nonce: request.nonce, dispatchAt: order.dispatchAttemptAt, assertCurrentLease, recordSignedTransaction });
      if (outcome.status === 'accepted') return { accepted: true, transactionId: outcome.txHash };
      if (outcome.status === 'rejected') throw new Error('Venue rejected transaction');
      throw new Error('Transaction outcome unknown; reconcile before any further action');
    },
  };
}
