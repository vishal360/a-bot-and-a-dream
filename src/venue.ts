// Types only. This module is reached from src/server.ts, so it must never import execution modules, not even as
// types: the execution shapes below are declared structurally instead.
import type { Store } from './store';
import type { LighterStream } from './lighter-stream';
import type { PaperFunding } from './paper-funding';
import type { InstrumentPrecision, InstrumentVerdict, RoundingIntent, RoundingVerdict } from './venue-precision';
import type { LighterIdentity } from './venue-identity';
import type { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS } from './lighter-fee-schedule';
import type { matchIocWithFee } from './paper-fee-matching';

/** Capabilities a venue can declare. */
export type VenueCapabilityName = 'instruments' | 'marketData' | 'funding' | 'fees' | 'paperFill' | 'execution';

/** Fixed per venue and network; an undeclared capability is refused. */
export type VenueCapabilities = Readonly<Record<VenueCapabilityName, boolean>>;

/** Read-only REST access bound to the venue identity. */
export type VenueRest = {
  /** `path` is a code constant starting with `/`, never request-supplied; the URL is restBase + path. */
  get(path: string, init?: RequestInit): Promise<Response>;
};

/** The stream surface Paper and Fleet read: books, display marks, watch set, health and capture evidence. */
export type VenueMarketData = Pick<LighterStream, 'read' | 'display' | 'watch' | 'status' | 'start' | 'stop' | 'evidence'>;

/** Instrument metadata parsing and order rounding; both return verdicts and fail closed instead of throwing. */
export type VenueInstruments = {
  parse(body: unknown, options: { marketId: number; now: number; fetchedAt: number }): InstrumentVerdict;
  round(intent: RoundingIntent, precision: InstrumentPrecision): RoundingVerdict;
};

export type VenueFunding = {
  /** Where funding rates come from, recorded with every funding event. */
  source: string;
  /** Paper funding ledger over the terminal store. */
  paperLedger(store: Store): PaperFunding;
};

/** Reviewed fee schedule; only regular (Standard) IOC orders are modeled, and those carry the pinned tier fees. */
export type VenueFees = { schedule: typeof LIGHTER_FEE_SCHEDULE; regularIocTiers: typeof LIGHTER_REGULAR_IOC_TIERS };

/** Paper fill model: IOC matching against real book levels with the venue fee applied. */
export type VenuePaperFill = { matchIocWithFee: typeof matchIocWithFee };

/** Result of one venue submission. `unknown` blocks further action on the order until it is reconciled. */
export type ExecutionOutcome =
  | { status: 'accepted'; txHash: string }
  | { status: 'rejected'; reason: string }
  | { status: 'unknown'; reason: string; txHash?: string };

/** Read-only lookup of a signed transaction; `unreadable` is never treated as `not-found`. */
export type TransactionLookup =
  | { state: 'found'; txHash: string; status: number }
  | { state: 'not-found'; txHash: string }
  | { state: 'unreadable'; txHash: string };

/** One order handed to an execution client by the coordinator. */
export type VenueOrderRequest = {
  clientId: string;
  symbol: string;
  side: 'buy' | 'sell';
  /** Decimal string, already rounded to venue precision. */
  quantity: string;
  /** Decimal string; the IOC never fills beyond this price. */
  worstPrice: string;
  reduceOnly: boolean;
  orderType: 'market' | 'limit';
  /** Allocated by ExecutionCoordinator only; the client passes it through and never chooses one. */
  nonce: number;
  /** Throws if the coordinator lease for this order is no longer held; called before the send. */
  assertCurrentLease: () => void;
  /** Durably records the signed transaction hash under the lease before the transaction is sent. */
  recordSignedTransaction: (txHash: string) => void;
  /**
   * Coordinator clock at the nonce claim, set only by the coordinator signing adapter. Metadata freshness is judged at
   * this instant, so the pre-flight and the send cannot disagree; the client clock is used when absent.
   */
  dispatchAt?: number;
};

/** An order as the client checks it before the coordinator claims a nonce. */
export type VenueOrderCheck = Omit<VenueOrderRequest, 'nonce' | 'assertCurrentLease' | 'recordSignedTransaction' | 'dispatchAt'>;

/** Local pre-flight verdict; a refusal carries the reason the send would have thrown. */
export type ExecutionVerdict = { ok: true } | { ok: false; reason: string };

/** Lookup state of every order the coordinator reports unresolved; `no-hash` orders cannot be looked up. */
export type UnknownGateReport = ReadonlyArray<Readonly<{ clientId: string; txHash: string | null; state: TransactionLookup['state'] | 'no-hash' }>>;

/** Execution client for a venue network; declared structurally so the server closure never reaches execution code. */
export type VenueExecutionClient = {
  /**
   * Every deterministic local refusal (scope, stale metadata, decimals, minimums, precision, unknown gate), with no
   * I/O. Callers run it before ExecutionCoordinator claims a nonce, so a refusable order never holds one. It also
   * refuses while a reconcileUnknowns() or submitIoc() call is in flight, because submitIoc() would refuse then.
   */
  validate(request: VenueOrderCheck, at?: number): ExecutionVerdict;
  /**
   * Looks up every unresolved signed hash. The runner calls it before ExecutionCoordinator.submit(), outside any lease;
   * validate() refuses every order until each unresolved hash has been looked up once by this client instance.
   */
  reconcileUnknowns(): Promise<UnknownGateReport>;
  /** Signs and sends one IOC. No lookup or other network I/O precedes the send, so the coordinator lease only covers it. */
  submitIoc(request: VenueOrderRequest): Promise<ExecutionOutcome>;
  lookupTransaction(txHash: string): Promise<TransactionLookup>;
};

/**
 * Implementation returned for each capability. Only `marketData` admits null: the venue is in REST-depth mode with
 * no stream attached. Every other capability is either present or refused by a throw.
 */
export type VenueCapabilityMap = {
  instruments: VenueInstruments;
  marketData: VenueMarketData | null;
  funding: VenueFunding;
  fees: VenueFees;
  paperFill: VenuePaperFill;
  execution: VenueExecutionClient;
};

/**
 * A trading venue on one network. Identity is typed as LighterIdentity for now; other venues add their own identity
 * union to this type in a later phase.
 */
export type Venue = {
  readonly identity: LighterIdentity;
  readonly capabilities: VenueCapabilities;
  readonly rest: VenueRest;
  /**
   * Returns a declared capability. The three results:
   * (1) undeclared capability: throws 'Venue capability <name> not declared for <restBase>#<chainId>';
   * (2) declared but not active in the current mode: returns null, allowed only where the VenueCapabilityMap entry
   *     includes null, which in this phase is marketData alone (REST-depth mode with no stream, as Paper runs in the
   *     parity fixture);
   * (3) declared execution with no client attached: throws 'Venue capability execution not attached for
   *     <restBase>#<chainId>', because a null execution client would invite unchecked fallbacks.
   */
  capability<K extends VenueCapabilityName>(name: K): VenueCapabilityMap[K];
};

/** The venue Paper runs against; Paper requires the Lighter mainnet identity (public reads only). */
export type PaperVenue = Venue;
