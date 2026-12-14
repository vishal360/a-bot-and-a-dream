import { Database } from 'bun:sqlite';
import { dailyLossLimitReached } from './execution-risk';
import { accountKey, executionHaltSchema, readExecutionHalt, recordExecutionHaltClear, type ExecutionHalt } from './execution-account-halt';

/** Standalone fixture/testnet OMS. No Paper dependency, signer, HTTP, or server routes. */
export type ExecutionEnvironment = 'fixture' | 'testnet';
export type OrderState = 'prepared' | 'submitting' | 'unknown' | 'acknowledged' | 'partial' | 'filled' | 'canceled' | 'rejected';
export interface AccountBinding { environment: ExecutionEnvironment; accountId: string; apiKeyId: string; chainId: string; generation: string }
export interface TrustedAccountSnapshot extends AccountBinding {
  verified: true; sequence: number; observedAt: number; nextNonce: number;
  equity: number; available: number; grossNotional: number;
  /** Verified UTC opening equity and cumulative external cash flows, in the equity scale. */
  dailyLoss?: { day: string; startEquity: number; netCashFlow: number };
  /** Net external flows since the account's fixed equity reference, never reset at midnight. */
  drawdown?: { cumulativeNetCashFlow: number };
  /** Signed quantities, in the same integer units as orders. */
  positions: Record<string, number>;
  /** Complete venue working-order count from the trusted adapter, required to clear a halt. */
  openOrderCount?: number;
}
export interface ExecutionLimits {
  maxNotional: number; maxTotalNotional: number; maxPendingOrders: number;
  snapshotMaxAgeMs: number; leaseTtlMs: number;
  maxOpeningSubmissionsPerHour?: number;
}
export interface ExecutionIntent {
  clientId: string; symbol: string; side: 'buy' | 'sell'; quantity: number;
  /** Conservative worst execution price; adapter MUST enforce as a limit. */
  worstPrice: number; margin: number; reduceOnly: boolean;
}
export interface DurableOrder extends ExecutionIntent {
  binding: AccountBinding; fingerprint: string; state: OrderState; nonce: number | null;
  filledQuantity: number; reservedNotional: number; reservedMargin: number;
  snapshotSequence: number; createdAt: number; updatedAt: number;
  haltRevision?: number;
  /** Set with durable nonce ownership, before attempting any dispatch. */
  dispatchAttemptAt?: number;
  fence: number | null; leaseOwner: string | null; venueOrderId?: string; transactionId?: string; conflict?: string;
  /** Signed venue transaction hash, recorded before dispatch so an unknown outcome can be looked up; never a fill or order ID. */
  signedTxHash?: string;
  /** Restarted un-dispatched preparations may only be canceled locally. */
  localCancelOnly?: boolean;
}
export interface SendRequest {
  order: Readonly<DurableOrder>; nonce: number; fence: number; leaseOwner: string;
  /** Signing adapter must recheck lease, authorization and risk before signing and dispatch. */
  assertCurrentLease: () => void;
  /** Durable before effect: adapters that sign must call this before sending; it runs under the current lease. */
  recordSignedTransaction?: (txHash: string) => void;
}
export interface VenueSigningAdapter {
  /**
   * Optional local pre-flight with no I/O, run by prepare() before any reservation and by submit() before the lease and
   * nonce claim. A throw refuses the intent with nothing claimed, so a deterministic refusal never becomes 'unknown'.
   */
  preflight?(intent: Readonly<ExecutionIntent>, now: number): void;
  /** HTTP acceptance is NOT execution. Any error is ambiguous; no automatic resend. */
  send(request: SendRequest): Promise<{ accepted: true; transactionId: string }>;
}
export interface VerifiedExecutionEvidence extends AccountBinding {
  verified: true; evidenceId: string; clientId: string; nonce: number; venueOrderId: string;
  kind: 'acknowledged' | 'partial' | 'filled' | 'canceled' | 'rejected';
  /** At least one explicit venue transaction or order reference is mandatory. */
  transactionId?: string; orderEvidenceId?: string; observedAt: number;
  /** Complete cumulative fill set, not a delta; unique venue fill IDs. */
  fills: { fillId: string; quantity: number }[];
}
const terminal = (state: OrderState) => ['filled', 'canceled', 'rejected'].includes(state);
const HOUR_MS = 3_600_000;
// Same hard opening and account ceilings as ExecutionRisk, in the coordinator's consistent fixture units.
const MAX_LEVERAGE = 20n;
function projectedGross(snapshot: TrustedAccountSnapshot, accountOrders: readonly DurableOrder[], additionalNotional: number) {
  return accountOrders.reduce((gross, order) => gross + BigInt(order.reservedNotional),
    BigInt(snapshot.grossNotional) + BigInt(additionalNotional));
}
function checkOpeningLimits(notional: number, margin: number, gross: bigint, equity: number, limits: ExecutionLimits) {
  if (notional > limits.maxNotional || gross > BigInt(limits.maxTotalNotional)) throw new Error('Conservative notional cap');
  if (BigInt(notional) > BigInt(margin) * MAX_LEVERAGE) throw new Error('Order leverage exceeds 20x margin');
  if (gross > BigInt(equity) * MAX_LEVERAGE) throw new Error('Account gross leverage exceeds 20x equity');
}
const integer = (n: number, name: string, positive = false) => {
  if (!Number.isSafeInteger(n) || n < (positive ? 1 : 0)) throw new Error(`Invalid ${name}`);
};
const bindingKey = (b: AccountBinding) => JSON.stringify([b.environment, b.accountId, b.apiKeyId, b.chainId, b.generation]);
const keyId = (b: AccountBinding) => JSON.stringify([b.environment, b.chainId, b.accountId, b.apiKeyId]);
const snapshotKey = (b: AccountBinding) => accountKey(b);
const fingerprint = (i: ExecutionIntent, b: AccountBinding) => JSON.stringify([bindingKey(b), i.clientId, i.symbol, i.side, i.quantity, i.worstPrice, i.margin, i.reduceOnly]);
const openingAttempts = (orders: readonly DurableOrder[], now: number) => orders.filter(order =>
  !order.reduceOnly && order.nonce !== null && (order.dispatchAttemptAt ?? order.updatedAt) > now - HOUR_MS).length;

export class ExecutionCoordinator {
  private readonly db: Database;
  private snapshot?: TrustedAccountSnapshot;
  private authorizedRevision: number | null = null;
  private authorizationEpoch = 0;
  private readonly owner = crypto.randomUUID();
  private readonly binding: AccountBinding;
  private readonly limits: ExecutionLimits;
  constructor(path: string, binding: AccountBinding, limits: ExecutionLimits, private readonly adapter: VenueSigningAdapter, private readonly clock: () => number = Date.now) {
    // Runtime check deliberately ignores all other flags and case variants.
    if (!['fixture', 'testnet'].includes(binding.environment)) throw new Error('MAINNET/unsupported environment denied');
    if ([binding.accountId, binding.apiKeyId, binding.chainId, binding.generation].some(x => typeof x !== 'string' || !x.trim())) throw new Error('Invalid account binding');
    if (binding.environment === 'testnet' && binding.chainId !== '300') throw new Error('Only testnet chain 300 allowed; MAINNET denied');
    for (const k of ['maxNotional','maxTotalNotional','maxPendingOrders','snapshotMaxAgeMs','leaseTtlMs'] as const) integer(limits[k], k, true);
    if (limits.maxOpeningSubmissionsPerHour !== undefined) integer(limits.maxOpeningSubmissionsPerHour, 'maxOpeningSubmissionsPerHour', true);
    this.binding = { ...binding }; this.limits = { ...limits };
    this.db = new Database(path, { create: true });
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS oms_orders (client_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS oms_leases (key_id TEXT PRIMARY KEY, owner TEXT, fence INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS oms_nonces (key_id TEXT NOT NULL, nonce INTEGER NOT NULL, client_id TEXT NOT NULL UNIQUE, PRIMARY KEY(key_id,nonce));
      CREATE TABLE IF NOT EXISTS oms_observed_nonces (
        key_id TEXT PRIMARY KEY, next_nonce INTEGER NOT NULL CHECK(next_nonce BETWEEN 0 AND 281474976710655)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS oms_highwater (key_id TEXT PRIMARY KEY, nonce INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS oms_fills (key_id TEXT NOT NULL, fill_id TEXT NOT NULL, client_id TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY(key_id,fill_id));
      CREATE TABLE IF NOT EXISTS oms_evidence (evidence_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS oms_snapshots (binding TEXT PRIMARY KEY, sequence INTEGER NOT NULL, observed INTEGER NOT NULL, fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS oms_account_caps (
        account_key TEXT PRIMARY KEY, max_total_notional INTEGER NOT NULL CHECK(max_total_notional > 0),
        max_pending_orders INTEGER NOT NULL CHECK(max_pending_orders > 0)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS oms_opening_rate_limits (account_key TEXT PRIMARY KEY, per_hour INTEGER NOT NULL CHECK(per_hour > 0)) STRICT;
      CREATE TABLE IF NOT EXISTS oms_drawdown_peaks (
        account_key TEXT PRIMARY KEY, adjusted_equity INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS oms_daily_loss (
        account_key TEXT NOT NULL, day TEXT NOT NULL, start_equity INTEGER NOT NULL CHECK(start_equity > 0),
        breached INTEGER NOT NULL CHECK(breached IN (0,1)), PRIMARY KEY(account_key, day)
      ) STRICT;
      ${executionHaltSchema}`);
    try {
      this.atomic(() => {
        const account = accountKey(this.binding);
        const caps = this.db.query('SELECT max_total_notional, max_pending_orders FROM oms_account_caps WHERE account_key=?')
          .get(account) as { max_total_notional: number; max_pending_orders: number } | null;
        if (!caps) {
          this.db.query('INSERT INTO oms_account_caps (account_key, max_total_notional, max_pending_orders) VALUES (?,?,?)')
            .run(account, this.limits.maxTotalNotional, this.limits.maxPendingOrders);
        } else if (caps.max_total_notional !== this.limits.maxTotalNotional || caps.max_pending_orders !== this.limits.maxPendingOrders) {
          throw new Error('Account notional or pending-order cap differs from the durable policy');
        }
        if (limits.maxOpeningSubmissionsPerHour !== undefined) {
          const current = this.openingRateLimit();
          if (current === null) this.db.query('INSERT INTO oms_opening_rate_limits VALUES (?,?)').run(accountKey(this.binding), limits.maxOpeningSubmissionsPerHour);
          else if (current !== limits.maxOpeningSubmissionsPerHour) throw new Error('Account opening-rate policy differs from the durable policy');
        }
        // Startup is fail-closed, including overlapping process startup. No old callback can write.
        const keys = new Set<string>();
        for (const o of this.accountOrders()) {
          if (o.state === 'submitting') {
            o.state = 'unknown'; o.updatedAt = this.now(); this.save(o); keys.add(keyId(o.binding));
          } else if (o.state === 'prepared') { o.localCancelOnly = true; this.save(o); }
        }
        for (const key of keys) this.db.query('UPDATE oms_leases SET owner=NULL, fence=fence+1, expires=0 WHERE key_id=?').run(key);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() { this.revokeSession(); this.snapshot = undefined; this.db.close(); }
  private now() { const n = this.clock(); integer(n, 'clock'); return n; }
  private atomic<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }
  private save(o: DurableOrder) { this.db.query('INSERT INTO oms_orders VALUES (?,?) ON CONFLICT(client_id) DO UPDATE SET payload=excluded.payload').run(o.clientId, JSON.stringify(o)); }
  get(clientId: string): DurableOrder | null {
    const row = this.db.query('SELECT payload FROM oms_orders WHERE client_id=?').get(clientId) as { payload: string } | null;
    if (!row) return null;
    const o = JSON.parse(row.payload) as DurableOrder;
    if (o.clientId !== clientId || o.fingerprint !== fingerprint(o, o.binding) || !['prepared','submitting','unknown','acknowledged','partial','filled','canceled','rejected'].includes(o.state)) throw new Error('Corrupt durable order');
    for (const [name, value] of Object.entries({ quantity: o.quantity, worstPrice: o.worstPrice, margin: o.margin, filledQuantity: o.filledQuantity, reservedNotional: o.reservedNotional, reservedMargin: o.reservedMargin })) integer(value, name);
    if (!o.quantity || !o.worstPrice || !o.symbol?.trim() || !['buy','sell'].includes(o.side) || typeof o.reduceOnly !== 'boolean' || !['fixture','testnet'].includes(o.binding.environment) || (o.binding.environment === 'testnet' && o.binding.chainId !== '300')) throw new Error('Corrupt intent/binding');
    integer(o.snapshotSequence, 'snapshot sequence'); integer(o.createdAt, 'createdAt'); integer(o.updatedAt, 'updatedAt');
    if (o.haltRevision !== undefined) integer(o.haltRevision, 'prepared halt revision');
    if (o.nonce !== null) integer(o.nonce, 'nonce');
    if (o.dispatchAttemptAt !== undefined) {
      integer(o.dispatchAttemptAt, 'dispatch attempt time');
      if (o.nonce === null || o.dispatchAttemptAt < o.createdAt) throw new Error('Corrupt dispatch attempt');
    }
    if (o.filledQuantity > o.quantity || (o.state === 'filled' && o.filledQuantity !== o.quantity) || (o.state === 'partial' && (!o.filledQuantity || o.filledQuantity >= o.quantity)) || (o.state === 'prepared' && o.nonce !== null) || (terminal(o.state) && (o.reservedNotional !== 0 || o.reservedMargin !== 0)) || (!terminal(o.state) && (o.reservedNotional !== o.quantity * o.worstPrice || o.reservedMargin !== o.margin))) throw new Error('Corrupt reservation');
    return o;
  }
  orders(): DurableOrder[] { return (this.db.query('SELECT client_id FROM oms_orders').all() as { client_id: string }[]).map(r => this.get(r.client_id)!); }
  private accountOrders() {
    const account = accountKey(this.binding);
    return this.orders().filter(order => accountKey(order.binding) === account);
  }
  /**
   * Read-only gate seed for an execution client: every bound-account order in 'unknown', plus 'submitting' orders whose
   * lease is gone or expired (submit() already treats those as unknown). SELECT queries only; no state or nonce changes.
   */
  unresolvedSignedTransactions(): { clientId: string; signedTxHash: string | null; reduceOnly: boolean }[] {
    const now = this.now();
    return this.accountOrders().filter(order => {
      if (order.state === 'unknown') return true;
      if (order.state !== 'submitting') return false;
      const lease = this.db.query('SELECT owner, fence, expires FROM oms_leases WHERE key_id=?').get(keyId(order.binding)) as { owner: string | null; fence: number; expires: number } | null;
      return !lease || lease.owner !== order.leaseOwner || lease.fence !== order.fence || lease.expires <= now;
    }).map(order => ({ clientId: order.clientId, signedTxHash: order.signedTxHash ?? null, reduceOnly: order.reduceOnly }));
  }
  private matching(b: AccountBinding) { if (bindingKey(b) !== bindingKey(this.binding)) throw new Error('Account/chain/generation binding mismatch'); }
  private validateSnapshot(s: TrustedAccountSnapshot) {
    this.matching(s);
    if (s.verified !== true) throw new Error('Verified snapshot required');
    for (const name of ['sequence','observedAt','nextNonce','equity','available','grossNotional'] as const) integer(s[name], name);
    if (s.environment === 'testnet' && s.nextNonce >= 2 ** 48) throw new Error('Testnet nonce exceeds uint48');
    if (s.available > s.equity || s.observedAt > this.now() || this.now() - s.observedAt > this.limits.snapshotMaxAgeMs) throw new Error('Stale/invalid account snapshot');
    if (!s.positions || typeof s.positions !== 'object' || Array.isArray(s.positions)) throw new Error('Missing positions');
    for (const q of Object.values(s.positions)) if (!Number.isSafeInteger(q)) throw new Error('Invalid position');
    if (s.drawdown !== undefined && !Number.isSafeInteger(s.drawdown?.cumulativeNetCashFlow)) {
      throw new Error('Invalid cumulative drawdown cash flow');
    }
    if (s.dailyLoss !== undefined) {
      const loss = s.dailyLoss;
      if (!loss || loss.day !== new Date(s.observedAt).toISOString().slice(0, 10) || !Number.isSafeInteger(loss.netCashFlow)) {
        throw new Error('Invalid daily loss reconciliation');
      }
      integer(loss.startEquity, 'daily loss opening equity', true);
    }
    if (s.openOrderCount !== undefined) integer(s.openOrderCount, 'complete venue working-order count');
  }
  reconcileAccount(s: TrustedAccountSnapshot) {
    this.validateSnapshot(s);
    this.atomic(() => {
      // Account economics are shared across API keys; nextNonce remains key-specific.
      const b = snapshotKey(s);
      const facts = [s.sequence, s.observedAt, s.equity, s.available, s.grossNotional, Object.entries(s.positions).sort(([a], [z]) => a.localeCompare(z))];
      if (s.openOrderCount !== undefined) facts.push(s.openOrderCount);
      const loss = s.dailyLoss;
      const economics = loss ? [...facts, [loss.day, loss.startEquity, loss.netCashFlow]] : facts;
      const f = JSON.stringify(s.drawdown ? [...economics, ['drawdown', s.drawdown.cumulativeNetCashFlow]] : economics);
      const old = this.db.query('SELECT * FROM oms_snapshots WHERE binding=?').get(b) as { sequence: number; observed: number; fingerprint: string } | null;
      if (old && (s.sequence < old.sequence || s.observedAt < old.observed || (s.sequence === old.sequence && f !== old.fingerprint))) throw new Error('Snapshot rollback/conflict');
      if (s.environment === 'testnet') {
        // A key's reported next nonce may advance without any change to the account economics.
        const saved = this.db.query(`INSERT INTO oms_observed_nonces (key_id,next_nonce) VALUES (?,?)
          ON CONFLICT(key_id) DO UPDATE SET next_nonce=excluded.next_nonce
          WHERE excluded.next_nonce>=oms_observed_nonces.next_nonce`).run(keyId(this.binding), s.nextNonce);
        if (!saved.changes) throw new Error('Testnet reported nonce rollback');
      }
      if (loss) {
        const reached = dailyLossLimitReached(loss.startEquity, loss.netCashFlow, s.equity);
        const saved = this.db.query(`INSERT INTO oms_daily_loss VALUES (?,?,?,?)
          ON CONFLICT(account_key,day) DO UPDATE SET breached=MAX(breached,excluded.breached)
          WHERE start_equity=excluded.start_equity`).run(b, loss.day, loss.startEquity, Number(reached));
        if (!saved.changes) throw new Error('UTC daily loss opening equity cannot change');
      }
      if (s.drawdown) {
        const adjustedEquity = BigInt(s.equity) - BigInt(s.drawdown.cumulativeNetCashFlow);
        this.db.query(`INSERT INTO oms_drawdown_peaks VALUES (?,?)
          ON CONFLICT(account_key) DO UPDATE SET adjusted_equity=MAX(adjusted_equity,excluded.adjusted_equity)`)
          .run(b, adjustedEquity);
      }
      this.db.query('INSERT INTO oms_snapshots VALUES (?,?,?,?) ON CONFLICT(binding) DO UPDATE SET sequence=excluded.sequence, observed=excluded.observed, fingerprint=excluded.fingerprint').run(b, s.sequence, s.observedAt, f);
    });
    this.snapshot = structuredClone(s);
  }
  authorizeSession(binding: AccountBinding) {
    this.matching(binding);
    this.db.transaction(() => {
      this.fresh();
      const halt = readExecutionHalt(this.db, this.binding);
      if (halt.halted) throw new Error('Account exposure is halted');
      this.authorizationEpoch++;
      this.authorizedRevision = halt.revision;
    }).deferred();
  }
  revokeSession() { this.authorizationEpoch++; this.authorizedRevision = null; }
  private recoverySnapshot(halt: ExecutionHalt, expectedRevision: number) {
    if (!halt.halted || halt.revision !== expectedRevision || halt.changedAt === null) throw new Error('Expected current halted revision required');
    const s = this.fresh();
    if (s.observedAt <= halt.changedAt || (halt.snapshotSequence !== null && s.sequence <= halt.snapshotSequence)) {
      throw new Error('Fresh reconciliation after the account halt required');
    }
    return s;
  }
  authorizeHaltRecovery(binding: AccountBinding, expectedRevision: number) {
    this.matching(binding);
    this.db.transaction(() => {
      const halt = readExecutionHalt(this.db, this.binding);
      this.recoverySnapshot(halt, expectedRevision);
      this.authorizationEpoch++;
      this.authorizedRevision = halt.revision;
    }).deferred();
  }
  clearHalt(expectedRevision: number) {
    const result = this.atomic(() => {
      const halt = readExecutionHalt(this.db, this.binding);
      const s = this.recoverySnapshot(halt, expectedRevision);
      if (s.grossNotional !== 0 || Object.values(s.positions).some(quantity => quantity !== 0)) throw new Error('Verified flat account required');
      if (s.openOrderCount !== 0) throw new Error('Verified empty venue working-order inventory required');
      if (this.accountOrders().some(order => !terminal(order.state) || order.conflict)) {
        throw new Error('Unresolved orders or conflicts block halt clearance');
      }
      return recordExecutionHaltClear(this.db, this.binding, halt, this.now(), s.sequence);
    });
    this.revokeSession();
    return result;
  }
  private requireAuthorization(reduceOnly: boolean) {
    const halt = readExecutionHalt(this.db, this.binding);
    if (!reduceOnly) {
      if (this.dailyLossHalted()) throw new Error('Account daily loss limit reached');
      if (!this.hasCurrentDailyLossEvidence()) {
        throw new Error('Current UTC daily loss reconciliation required');
      }
    }
    if (halt.halted && !reduceOnly) throw new Error('Account exposure is halted');
    if (this.authorizedRevision !== halt.revision) throw new Error('Current session authorization required after account halt changes');
    return halt.revision;
  }
  private hasCurrentDailyLossEvidence() {
    return this.snapshot?.dailyLoss?.day === new Date(this.now()).toISOString().slice(0, 10);
  }
  private dailyLossHalted() {
    return !!this.db.query('SELECT 1 FROM oms_daily_loss WHERE account_key=? AND breached=1 LIMIT 1').get(accountKey(this.binding));
  }
  private openingRateLimit() {
    const row = this.db.query('SELECT per_hour FROM oms_opening_rate_limits WHERE account_key=?').get(accountKey(this.binding)) as { per_hour: number } | null;
    if (row) integer(row.per_hour, 'durable account opening-rate policy', true);
    return row?.per_hour ?? null;
  }
  private fresh() {
    if (!this.snapshot) throw new Error('Verified account reconciliation required');
    this.validateSnapshot(this.snapshot);
    const latest = this.db.query('SELECT sequence FROM oms_snapshots WHERE binding=?').get(snapshotKey(this.binding)) as { sequence: number } | null;
    if (!latest || latest.sequence !== this.snapshot.sequence) throw new Error('Stale reconciliation generation/sequence');
    if (this.binding.environment === 'testnet') {
      const observed = this.db.query('SELECT next_nonce FROM oms_observed_nonces WHERE key_id=?')
        .get(keyId(this.binding)) as { next_nonce: number } | null;
      if (observed?.next_nonce !== this.snapshot.nextNonce) throw new Error('Stale testnet nonce; reconcile this API key');
    }
    return this.snapshot;
  }
  prepare(intent: ExecutionIntent): DurableOrder {
    return this.atomic(() => {
      const old = this.get(intent.clientId);
      if (old) { if (old.fingerprint !== fingerprint(intent, this.binding)) throw new Error('Immutable client ID fingerprint mismatch'); return old; }
      const s = this.fresh();
      if (!intent.clientId?.trim() || !intent.symbol?.trim() || !['buy','sell'].includes(intent.side) || typeof intent.reduceOnly !== 'boolean') throw new Error('Invalid intent');
      const haltRevision = this.requireAuthorization(intent.reduceOnly);
      integer(intent.quantity, 'quantity', true); integer(intent.worstPrice, 'worstPrice', true); integer(intent.margin, 'margin');
      const notional = intent.quantity * intent.worstPrice; integer(notional, 'notional', true);
      const all = this.accountOrders();
      const pending = all.filter(o => !terminal(o.state));
      if (all.some(o => o.conflict) || pending.some(o => bindingKey(o.binding) !== bindingKey(this.binding))) throw new Error('Unresolved prior generation/conflicting evidence');
      if (!intent.reduceOnly && pending.some(o => o.state === 'unknown')) throw new Error('Unresolved unknown blocks opens');
      if (pending.length >= this.limits.maxPendingOrders) throw new Error('Pending order cap');
      if (notional > this.limits.maxNotional) throw new Error('Conservative notional cap');
      if (!intent.reduceOnly) {
        const gross = projectedGross(s, pending, notional);
        checkOpeningLimits(notional, intent.margin, gross, s.equity, this.limits);
      }
      if (pending.reduce((n,o) => n + o.reservedMargin, 0) + intent.margin > Math.min(s.available, s.equity)) throw new Error('Insufficient equity/available reservation');
      if (intent.reduceOnly) {
        const position = s.positions[intent.symbol] ?? 0;
        const already = pending.filter(o => o.reduceOnly && o.symbol === intent.symbol).reduce((n,o) => n + o.quantity, 0);
        if (!position || (position > 0 ? intent.side !== 'sell' : intent.side !== 'buy') || intent.quantity + already > Math.abs(position)) throw new Error('reduceOnly exceeds position/pending reductions; no flip');
      }
      this.adapter.preflight?.(intent, this.now());
      const o: DurableOrder = { ...intent, binding: { ...this.binding }, fingerprint: fingerprint(intent, this.binding), state: 'prepared', nonce: null, filledQuantity: 0, reservedNotional: notional, reservedMargin: intent.margin, snapshotSequence: s.sequence, haltRevision, createdAt: this.now(), updatedAt: this.now(), fence: null, leaseOwner: null };
      this.save(o); return o;
    });
  }
  private assertLease(o: DurableOrder) {
    const lease = this.db.query('SELECT * FROM oms_leases WHERE key_id=?').get(keyId(o.binding)) as { owner: string; fence: number; expires: number } | null;
    const current = this.get(o.clientId);
    if (!lease || lease.owner !== o.leaseOwner || lease.fence !== o.fence || lease.expires <= this.now() || current?.state !== 'submitting' || current.fence !== o.fence || current.leaseOwner !== o.leaseOwner) throw new Error('Stale lease/fencing token');
  }
  private assertDispatchAllowed(order: DurableOrder, epoch: number) {
    this.db.transaction(() => {
      this.assertLease(order);
      if (this.authorizationEpoch !== epoch) throw new Error('Submission session was revoked or replaced');
      if (this.requireAuthorization(order.reduceOnly) !== (order.haltRevision ?? 0)) throw new Error('Prepared intent predates the account halt revision');
      const snapshot = this.fresh();
      if (snapshot.environment === 'testnet' && snapshot.nextNonce !== order.nonce) throw new Error('Testnet nonce changed before dispatch');
      if (snapshot.sequence !== order.snapshotSequence) throw new Error('Risk reconciliation changed before dispatch');
      const related = this.accountOrders();
      if (related.some(candidate => candidate.conflict)) throw new Error('Unresolved conflicting evidence');
      if (!order.reduceOnly && related.some(candidate => candidate.state === 'unknown')) throw new Error('Unresolved unknown blocks opens');
      if (!order.reduceOnly) checkOpeningLimits(order.reservedNotional, order.reservedMargin, projectedGross(snapshot, related, 0), snapshot.equity, this.limits);
    }).deferred();
  }
  async submit(clientId: string): Promise<DurableOrder> {
    let acquired = false;
    const o = this.atomic(() => {
      const order = this.get(clientId); if (!order) throw new Error('Unknown client ID'); this.matching(order.binding);
      // Never retransmit a nonce, including unknown, rejected, or acknowledged orders.
      if (order.state !== 'prepared') return order;
      if (order.localCancelOnly) throw new Error('Recovered preparation may only be locally canceled');
      if (this.requireAuthorization(order.reduceOnly) !== (order.haltRevision ?? 0)) throw new Error('Prepared intent predates the account halt revision');
      const s = this.fresh();
      const related = this.accountOrders();
      if (related.some(x => x.conflict)) throw new Error('Unresolved conflicting evidence');
      if (!order.reduceOnly && related.some(x => x.state === 'unknown')) throw new Error('Unresolved unknown blocks opens');
      // Changed positions/baseline require a new explicit intent instead of sending stale risk decisions.
      if (s.sequence !== order.snapshotSequence) throw new Error('Prepared intent requires original fresh reconciliation');
      const key = keyId(this.binding), now = this.now();
      if (now < order.createdAt) throw new Error('Submission clock precedes the prepared intent');
      const lease = this.db.query('SELECT * FROM oms_leases WHERE key_id=?').get(key) as { fence: number; expires: number } | null;
      if (lease && lease.expires > now) throw new Error('API key lease busy');
      // An expired submitting send remains ambiguous and blocks further opens.
      const expired = related.filter(x => keyId(x.binding) === key && x.state === 'submitting');
      for (const x of expired) { x.state = 'unknown'; x.updatedAt = now; this.save(x); }
      if (expired.length) return order; // recovery commits; caller must reconcile before trying any send
      // This order is already fully reserved; include it exactly once.
      if (!order.reduceOnly) checkOpeningLimits(order.reservedNotional, order.reservedMargin, projectedGross(s, related, 0), s.equity, this.limits);
      const maxOpening = this.openingRateLimit();
      if (!order.reduceOnly && maxOpening !== null && openingAttempts(related, now) >= maxOpening) throw new Error('Account opening submission rate cap');
      // Local refusals run here, before the lease and nonce claim; the order stays 'prepared' and cancelPrepared() works.
      this.adapter.preflight?.(order, now);
      const fence = (lease?.fence ?? 0) + 1;
      this.db.query('INSERT INTO oms_leases VALUES (?,?,?,?) ON CONFLICT(key_id) DO UPDATE SET owner=excluded.owner,fence=excluded.fence,expires=excluded.expires').run(key, this.owner, fence, now + this.limits.leaseTtlMs);
      const high = this.db.query('SELECT nonce FROM oms_highwater WHERE key_id=?').get(key) as { nonce: number } | null;
      // skipNonce=0: local ownership prevents reuse but does not prove venue consumption.
      if (s.environment === 'testnet' && high && s.nextNonce <= high.nonce) {
        throw new Error('Testnet next nonce has not advanced past the durable claim; reconcile this API key');
      }
      const nonce = s.environment === 'testnet' ? s.nextNonce : Math.max(s.nextNonce, (high?.nonce ?? -1) + 1);
      integer(nonce, 'nonce');
      this.db.query('INSERT INTO oms_nonces VALUES (?,?,?)').run(key, nonce, order.clientId);
      this.db.query('INSERT INTO oms_highwater VALUES (?,?) ON CONFLICT(key_id) DO UPDATE SET nonce=excluded.nonce').run(key, nonce);
      order.state = 'submitting'; order.nonce = nonce; order.fence = fence; order.leaseOwner = this.owner; order.dispatchAttemptAt = now; order.updatedAt = now;
      this.save(order); acquired = true; return order;
    });
    if (!acquired) return o;
    const epoch = this.authorizationEpoch;
    try {
      const assertCurrentLease = () => this.assertDispatchAllowed(o, epoch);
      const recordSignedTransaction = (txHash: string) => this.atomic(() => {
        this.assertLease(o);
        if (typeof txHash !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(txHash)) throw new Error('Invalid signed transaction hash');
        const current = this.get(o.clientId);
        if (!current || current.state !== 'submitting' || current.fence !== o.fence || current.leaseOwner !== o.leaseOwner) throw new Error('Stale lease/fencing token');
        if (current.signedTxHash !== undefined && current.signedTxHash !== txHash) throw new Error('Signed transaction hash already recorded');
        current.signedTxHash = txHash; current.updatedAt = this.now(); this.save(current);
        o.signedTxHash = txHash; o.updatedAt = current.updatedAt; // later saves of o must keep the recorded hash
      });
      assertCurrentLease();
      const response = await this.adapter.send({ order: structuredClone(o), nonce: o.nonce!, fence: o.fence!, leaseOwner: this.owner, assertCurrentLease, recordSignedTransaction });
      this.atomic(() => {
        this.assertLease(o);
        if (response.accepted !== true || !response.transactionId?.trim()) throw new Error('Ambiguous adapter response');
        o.state = 'acknowledged'; o.transactionId = response.transactionId; o.updatedAt = this.now(); this.save(o);
      });
    } catch {
      this.atomic(() => {
        const current = this.get(o.clientId)!;
        if (current.state === 'submitting' && current.fence === o.fence && current.leaseOwner === this.owner) { current.state = 'unknown'; current.updatedAt = this.now(); this.save(current); }
      });
    } finally {
      this.db.query('UPDATE oms_leases SET owner=NULL,expires=0 WHERE key_id=? AND owner=? AND fence=?').run(keyId(this.binding), this.owner, o.fence!);
    }
    return this.get(clientId)!;
  }
  cancelPrepared(clientId: string) {
    return this.atomic(() => {
      const o = this.get(clientId); if (!o) throw new Error('Unknown client ID'); this.matching(o.binding);
      if (o.state !== 'prepared' || o.nonce !== null || this.db.query('SELECT client_id FROM oms_nonces WHERE client_id=?').get(clientId)) throw new Error('Cannot prove never dispatched');
      o.state = 'canceled'; o.reservedMargin = 0; o.reservedNotional = 0; o.updatedAt = this.now(); this.save(o); return o;
    });
  }
  reconcileOrder(e: VerifiedExecutionEvidence, snapshot: TrustedAccountSnapshot): DurableOrder {
    this.matching(e); this.validateSnapshot(snapshot);
    if (e.verified !== true || !e.evidenceId?.trim() || !e.venueOrderId?.trim() || !(e.transactionId?.trim() || e.orderEvidenceId?.trim()) || !['acknowledged','partial','filled','canceled','rejected'].includes(e.kind)) throw new Error('Explicit verified venue evidence required');
    integer(e.observedAt, 'evidence time');
    if (e.observedAt > this.now() || this.now() - e.observedAt > this.limits.snapshotMaxAgeMs || snapshot.observedAt < e.observedAt) throw new Error('Stale evidence/snapshot');
    const result = this.atomic((): DurableOrder | Error => {
      const o = this.get(e.clientId); if (!o) throw new Error('Unknown client ID'); this.matching(o.binding);
      const fail = (message: string) => { o.conflict = message; this.save(o); this.revokeSession(); return new Error(message); };
      if (o.conflict) return new Error('Conflicting evidence latch requires operator investigation');
      if (o.nonce === null || e.nonce !== o.nonce || (o.venueOrderId && o.venueOrderId !== e.venueOrderId) || (o.transactionId && e.transactionId !== o.transactionId)) return fail('Contradictory venue order/nonce/transaction');
      const priorEvidence = this.db.query('SELECT fingerprint FROM oms_evidence WHERE evidence_id=?').get(e.evidenceId) as { fingerprint: string } | null;
      const ef = JSON.stringify(e);
      if (priorEvidence) return priorEvidence.fingerprint === ef ? o : fail('Contradictory evidence ID');
      const dispatchedAt = o.dispatchAttemptAt ?? o.createdAt;
      if (snapshot.sequence <= o.snapshotSequence || e.observedAt < dispatchedAt || snapshot.observedAt <= dispatchedAt) {
        throw new Error('Post-order snapshot must advance past dispatch');
      }
      let filled = 0; const ids = new Set<string>();
      for (const f of e.fills) {
        integer(f.quantity, 'fill quantity', true);
        if (!f.fillId?.trim() || ids.has(f.fillId)) return fail('Duplicate fill IDs in cumulative evidence');
        ids.add(f.fillId); filled += f.quantity; integer(filled, 'filled quantity');
        const prior = this.db.query('SELECT client_id,quantity FROM oms_fills WHERE key_id=? AND fill_id=?').get(keyId(this.binding), f.fillId) as { client_id: string; quantity: number } | null;
        if (prior && (prior.client_id !== o.clientId || prior.quantity !== f.quantity)) return fail('Contradictory fill identity');
      }
      const existingFills = this.db.query('SELECT fill_id FROM oms_fills WHERE client_id=?').all(o.clientId) as { fill_id: string }[];
      if (existingFills.some(f => !ids.has(f.fill_id)) || filled > o.quantity || filled < o.filledQuantity || (e.kind === 'filled' && filled !== o.quantity) || (e.kind === 'partial' && (filled <= 0 || filled >= o.quantity)) || (['acknowledged','rejected'].includes(e.kind) && filled !== 0) || (terminal(o.state) && (o.state !== e.kind || o.filledQuantity !== filled))) return fail('Contradictory terminal/fill evidence');
      if (o.state === 'partial' && e.kind === 'acknowledged') return fail('Order lifecycle regression');
      // Store snapshot and order/fills in one outer SQLite transaction.
      this.reconcileAccount(snapshot);
      for (const f of e.fills) this.db.query('INSERT OR IGNORE INTO oms_fills VALUES (?,?,?,?)').run(keyId(this.binding), f.fillId, o.clientId, f.quantity);
      this.db.query('INSERT INTO oms_evidence VALUES (?,?)').run(e.evidenceId, ef);
      if (e.transactionId?.trim()) o.transactionId = e.transactionId;
      o.state = e.kind; o.filledQuantity = filled; o.venueOrderId = e.venueOrderId; o.updatedAt = this.now(); o.snapshotSequence = snapshot.sequence;
      if (terminal(o.state)) { o.reservedMargin = 0; o.reservedNotional = 0; }
      this.save(o); return o;
    });
    if (result instanceof Error) throw result;
    return result;
  }
  status() {
    const orders = this.accountOrders();
    const accountHalt = readExecutionHalt(this.db, this.binding);
    const authorized = this.authorizedRevision === accountHalt.revision;
    // The difference of two safe integers fits in SQLite INTEGER but can exceed JS number precision.
    const peak = this.db.query<{ equity: string }, [string]>(
      'SELECT CAST(adjusted_equity AS TEXT) AS equity FROM oms_drawdown_peaks WHERE account_key=?'
    ).get(accountKey(this.binding));
    const dailyLossHalted = this.dailyLossHalted();
    const reduceOnly = accountHalt.halted || dailyLossHalted || !this.hasCurrentDailyLossEvidence();
    return { environment: this.binding.environment, authorized, accountHalt, dailyLossHalted,
      drawdownPeakAdjustedEquity: peak?.equity ?? null,
      authorizationScope: !authorized ? 'none' : reduceOnly ? 'reduce-only' : 'normal', orders,
      openingSubmissionRate: { limit: this.openingRateLimit(), attempts: openingAttempts(orders, this.now()) },
      pendingCount: orders.filter(o => !terminal(o.state)).length,
      reservedMargin: orders.reduce((n,o) => n + o.reservedMargin, 0),
      alerts: ['NATIVE_PROTECTION_GAP: no verified venue-native stop/protection management; not a production OMS',
        ...orders.filter(o => o.state === 'unknown' || o.conflict).map(o => `RECONCILIATION_REQUIRED:${o.clientId}${o.conflict ? ':CONFLICT' : ''}`)] };
  }
}
