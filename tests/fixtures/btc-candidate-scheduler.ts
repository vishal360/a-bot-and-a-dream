/** Manual, synthetic BTC fixture ticks only. No startup hook, registry or retry worker. */
import type { Store } from '../../src/store';
import type { Fill } from '../../src/ledger';
import { units } from '../../src/paper-math';
import type { Paper } from '../../src/paper';
import type { LighterStream } from '../../src/lighter-stream';
import { evaluatorDigest } from '../../src/btc-execution-evaluator';
import { BTC_HOURLY_BREAKOUT, type SignalTarget } from '../../src/btc-hourly-breakout';
import { BTC_NATIVE_RECEIPT_POLICY_VERSION, replayNativeReceiptSlot, type NativeReceiptEvent } from '../../src/btc-native-receipt-policy';
import { assertPaperOpeningCurrent, capturePaperOpeningAuthorization } from '../../src/paper-automation-authorization';
import { parsePaperBtcExecution, verifyPaperBtcReceipts, type PaperBtcExecution } from '../../src/paper-btc-execution';
import { BTC_FIXTURE_MARKET } from '../../src/paper-parity-fixture';
import { fixtureBot as botId, installReductionFixture, issueReduction } from './btc-scheduler-reduction';

const hour = BTC_HOURLY_BREAKOUT.barMs;
const policy = Object.freeze({
  latencyMs: 300, maxQuoteAgeMs: 1500, adverseCapBps: 10, maxDepthLevels: 1, maximumQuantity: '0.01',
  sizeDecimals: BTC_FIXTURE_MARKET.supported_size_decimals, priceDecimals: BTC_FIXTURE_MARKET.supported_price_decimals,
  minBaseAmount: BTC_FIXTURE_MARKET.min_base_amount, minQuoteAmount: BTC_FIXTURE_MARKET.min_quote_amount,
} satisfies Omit<PaperBtcExecution, 'deadlineMs'>);
const candidate = Object.freeze({ botId, version: 1, availability: BTC_NATIVE_RECEIPT_POLICY_VERSION,
  execution: policy, attemptWindowMs: 5000, maxDecisionAgeMs: 4000, maxAttempts: 1, leverage: 1 });
type Binding = { candidateSha256: string; firstCloseMs: number; epoch: string; generation: string;
  authorization: ReturnType<typeof capturePaperOpeningAuthorization> };
export type FixtureSignal = { receivedMs: number; candleSha256: string; target: SignalTarget };
type BtcPosition = { quantity: number; openingFillId: string | null; openedAtMs: number | null; ageMs: number | null };
type Status = 'awaiting' | 'missed' | 'late' | 'no-trade' | 'blocked' | 'unknown' | 'paper-terminal';
type Result = { decisionId: string; attemptKey: string | null; status: Status; reason: string; paperStatus?: string };
function openingIntent(deadlineMs: number) {
  return { symbol: 'BTC', side: 'buy', quantity: Number(policy.maximumQuantity), leverage: 1,
    botId, reason: 'Single-candidate synthetic fixture', btcExecution: { ...policy, deadlineMs } } as const;
}
function reductionIntent(deadlineMs: number, quantity: number) {
  return { ...openingIntent(deadlineMs), side: 'sell', quantity } as const;
}
type Claim = { nonce: string; reductionGrant?: string; intent: ReturnType<typeof openingIntent | typeof reductionIntent> };
type DecisionRow = { decision_id: string; attempt_key: string | null; context_sha256: string; context_json: string; result_json: string };
type Admission = { result: Result; dispatch?: Claim['intent'] & { id: string } };
const bindingKey = 'btcFixtureSchedulerBindingV1';
const invalidationKey = 'btcFixtureSchedulerInvalidationV1';
const watermarkKey = 'btcFixtureSchedulerWatermarkV1';

/** Age of the shared Paper BTC position since it last left flat, regardless of actor. */
function readBtcPosition(store: Store, paper: Paper, now: number): BtcPosition {
  if (store.get('paperOrderRecovery')?.status !== 'reconciled') {
    throw new Error('Paper order reconciliation required for BTC position snapshot');
  }
  const quantity = paper.summary().positions.find(p => p.symbol === 'BTC-USD')?.quantity ?? 0;
  if (quantity === 0) return { quantity, openingFillId: null, openedAtMs: null, ageMs: null };
  // Walk back from the reconciled balance to the opening fill. Additions and
  // partial exits do not restart the clock; signal, order and restart times are irrelevant.
  let remaining = units(Math.abs(quantity), 8) * (quantity > 0 ? 1n : -1n);
  const fills = store.db.query<{ payload: string }, []>(
    `SELECT payload FROM fills WHERE account='paper-mainnet' AND json_extract(payload,'$.symbol')='BTC-USD'
     ORDER BY julianday(time) DESC, time DESC, rowid DESC`).all();
  for (const row of fills) {
    const fill: Fill = JSON.parse(row.payload);
    const filledAtMs = Date.parse(fill.time);
    if (!Number.isSafeInteger(filledAtMs) || filledAtMs > now) throw new Error('Invalid BTC position fill time');
    remaining -= units(fill.quantity, 8) * (fill.side === 'buy' ? 1n : -1n);
    if (remaining === 0n) return { quantity, openingFillId: fill.id, openedAtMs: filledAtMs, ageMs: now - filledAtMs };
  }
  throw new Error('Unable to reconcile BTC position with Paper fills');
}

export class BtcFixtureScheduler {
  constructor(private store: Store, private paper: Paper, private stream: LighterStream, firstCloseMs: number) {
    if (!Number.isSafeInteger(firstCloseMs) || firstCloseMs < 0 || firstCloseMs % hour) throw new Error('Expected UTC hourly close');
    store.db.transaction(() => {
      store.db.exec(`CREATE TABLE IF NOT EXISTS btc_fixture_decisions (
        close_ms INTEGER PRIMARY KEY, decision_id TEXT UNIQUE NOT NULL, attempt_key TEXT UNIQUE,
        context_sha256 TEXT NOT NULL, context_json TEXT NOT NULL, result_json TEXT NOT NULL)`);
      installReductionFixture(store);
      const previous: Binding | null = store.get(bindingKey);
      const candidateSha256 = evaluatorDigest(candidate);
      if (previous) {
        if (previous.candidateSha256 !== candidateSha256 || previous.firstCloseMs !== firstCloseMs) throw new Error('Fixture binding changed');
        return; // Never mint fresh authority on reopen.
      }
      const quote = stream.read(1, 1);
      const authorization = capturePaperOpeningAuthorization(store, 'fleet');
      assertPaperOpeningCurrent(store, authorization);
      const generation = store.get('paperOrderGeneration');
      if (!quote?.stats || !authorization.token || !authorization.activation || !generation ||
          store.get('paperOrderRecovery')?.status !== 'reconciled') throw new Error('Missing fixture binding');
      store.set(bindingKey, { candidateSha256, firstCloseMs, epoch: quote.epoch, generation, authorization } satisfies Binding);
      store.set(watermarkKey, Date.now());
    }).immediate();
  }

  /** A read-only snapshot, available even when a new Paper session cannot dispatch. */
  position(): BtcPosition {
    return this.store.db.transaction(() => readBtcPosition(this.store, this.paper, Date.now()))();
  }

  /** Explicit local fixture authority, separate from an opening token or a flat signal. */
  grantReduction(closeMs: number, expiresMs: number): string {
    const { store, paper } = this;
    return store.db.transaction(() => {
      const now = Date.now();
      const binding: Binding = store.get(bindingKey);
      const last = store.db.query<{ last: number | null }, []>('SELECT MAX(close_ms) AS last FROM btc_fixture_decisions').get()!;
      if (closeMs !== (last.last === null ? binding.firstCloseMs : last.last + hour) ||
          now < closeMs || now < store.get(watermarkKey) || !Number.isSafeInteger(expiresMs) ||
          now >= expiresMs || expiresMs > closeMs + candidate.attemptWindowMs) throw new Error('Invalid fixture reduction slot or expiry');
      if (store.get(invalidationKey) || store.get('halted') || store.get('paperOrderGeneration') !== binding.generation ||
          this.stream.read(1, 1)?.epoch !== binding.epoch) throw new Error('Fixture reduction session changed');
      assertPaperOpeningCurrent(store, binding.authorization);
      const auth = capturePaperOpeningAuthorization(store, 'fleet');
      const position = readBtcPosition(store, paper, now);
      if (!position.openingFillId || position.quantity <= 0 || position.quantity > Number(policy.maximumQuantity)) {
        throw new Error('Fixture reduction requires a bounded long position');
      }
      store.set(watermarkKey, now);
      return issueReduction(store, closeMs, now, expiresMs, position.quantity, position.openingFillId,
        binding.generation, auth.activation, auth.token, auth.auditId);
    }).immediate();
  }

  /** One delivery/check against the actual Paper wall clock. Receipt and target are synthetic upstream assertions. */
  async tick(closeMs: number, signal: FixtureSignal | null, reductionGrant?: string): Promise<Result> {
    const { store, paper, stream } = this;
    const admission = store.db.transaction((): Admission => {
      // Every accepted tick observes the same clock, including replays and early polls.
      const now = Date.now();
      const watermark = store.get(watermarkKey);
      if (now < watermark) store.set(invalidationKey, 'Fixture wall clock regressed');
      else if (now > watermark) store.set(watermarkKey, now);
      const prior = store.db.query<{ context_json: string; context_sha256: string; result_json: string }, [number]>(
        'SELECT context_json, context_sha256, result_json FROM btc_fixture_decisions WHERE close_ms=?').get(closeMs);
      if (prior) {
        const context = JSON.parse(prior.context_json);
        if (evaluatorDigest(context) !== prior.context_sha256) throw new Error('Stored fixture context digest changed');
        if (context.signal && signal && evaluatorDigest(context.signal) !== evaluatorDigest(signal)) {
          throw new Error('Conflicting receipt for sealed fixture slot');
        }
        return { result: JSON.parse(prior.result_json) };
      }
      const binding: Binding = store.get(bindingKey);
      const last = store.db.query<{ last: number | null }, []>('SELECT MAX(close_ms) AS last FROM btc_fixture_decisions').get()!;
      if (closeMs !== (last.last === null ? binding.firstCloseMs : last.last + hour)) {
        throw new Error('Tick each due UTC slot in order');
      }
      const decisionId = evaluatorDigest({ botId, closeMs });
      const context = { candidate, binding, closeMs, checkedAtMs: now, signal, observedBtcQuantity: null as number | null,
        observedBtcPosition: null as BtcPosition | null, claim: null as Claim | null };
      const save = (status: Status, reason: string, attemptKey: string | null = null) => {
        const result: Result = { decisionId, attemptKey, status, reason };
        store.db.query('INSERT INTO btc_fixture_decisions VALUES (?,?,?,?,?,?)')
          .run(closeMs, decisionId, attemptKey, evaluatorDigest(context), JSON.stringify(context), JSON.stringify(result));
        return { result };
      };
      const invalidate = (reason: string) => {
        store.set(invalidationKey, reason);
        return save('blocked', reason);
      };
      if (now < closeMs) {
        // A future slot cannot be consumed, even on a bad clock sample.
        return { result: { decisionId, attemptKey: null, status: 'awaiting', reason: 'Fixture slot is not due' } };
      }
      const invalidation = store.get(invalidationKey);
      if (invalidation) return save('blocked', invalidation);
      if (signal && (Object.keys(signal).length !== 3 || !Number.isSafeInteger(signal.receivedMs) || signal.receivedMs < closeMs || signal.receivedMs > now ||
          !/^[0-9a-f]{64}$/.test(signal.candleSha256) || !['long', 'flat'].includes(signal.target))) throw new Error('Invalid synthetic signal receipt');
      if (store.db.query("SELECT 1 FROM btc_fixture_decisions WHERE json_extract(result_json,'$.status')='unknown' LIMIT 1").get()) {
        return save('blocked', 'Unresolved prior attempt');
      }
      try {
        assertPaperOpeningCurrent(store, binding.authorization);
        const quote = stream.read(1, 1);
        if (!quote?.stats || quote.epoch !== binding.epoch) throw new Error('Fixture book continuity changed');
        if (store.get('paperOrderGeneration') !== binding.generation || store.get('paperSession')?.enabled !== true ||
            store.get('halted') || store.get('paperOrderRecovery')?.status !== 'reconciled') throw new Error('Fixture Paper session changed');
      } catch (error) { return invalidate((error as Error).message); }
      const events: NativeReceiptEvent[] = [];
      if (signal) events.push({ kind: 'confirmed-hour', atMs: signal.receivedMs, nominalCloseMs: closeMs, candleSha256: signal.candleSha256 });
      events.push({ kind: 'decision-check', atMs: now });
      const clock = replayNativeReceiptSlot({ nominalCloseMs: closeMs, windowEndMs: closeMs + hour,
        maxDecisionAgeMs: candidate.maxDecisionAgeMs, attemptWindowMs: candidate.attemptWindowMs, latencyMs: policy.latencyMs }, events, now);
      if (!clock.decision) {
        if (clock.status === 'awaiting-receipt') return { result: { decisionId, attemptKey: null, status: 'awaiting', reason: clock.status } };
        return save(signal ? 'late' : 'missed', clock.status);
      }
      context.observedBtcPosition = readBtcPosition(store, paper, now);
      const held = context.observedBtcPosition.quantity;
      context.observedBtcQuantity = held;
      const exit = held > 0 && signal?.target === 'flat';
      if (held < 0 || (exit && !reductionGrant)) return save('blocked', 'Separate reduction authority required');
      if (reductionGrant) {
        const at = new Date(now).toISOString();
        if (!exit || !store.db.query(`SELECT id FROM btc_fixture_current_reductions
          WHERE id=? AND close_ms=? AND quantity=? AND issued<=? AND expiry>? AND attempt_key IS NULL`)
          .get(reductionGrant, closeMs, held, at, at)) return save('blocked', 'Invalid fixture reduction grant');
      } else if (signal?.target !== 'long' || held > 0) {
        return save('no-trade', held > 0 ? 'Already long' : 'Flat target');
      }
      const intent = exit ? reductionIntent(clock.deadlineMs, held) : openingIntent(clock.deadlineMs);
      context.claim = { nonce: crypto.randomUUID(), intent, ...(reductionGrant && { reductionGrant }) };
      // Paper persists this key: it commits to the complete slot, binding and one fresh claim.
      const id = 'fixture-' + evaluatorDigest(context);
      if (reductionGrant) {
        const linked = store.db.query('UPDATE btc_fixture_reductions SET attempt_key=?,execution=? WHERE id=? AND attempt_key IS NULL')
          .run(id, JSON.stringify(parsePaperBtcExecution(intent.btcExecution)), reductionGrant);
        if (linked.changes !== 1) throw new Error('Fixture reduction grant already claimed');
      }
      // Commit the uncertainty BEFORE Paper can see the intent. Only this transaction's
      // winner may dispatch; even a crash before the call intentionally burns the key.
      return { ...save('unknown', 'Attempt claimed; terminal outcome not recorded', id), dispatch: { id, ...intent } };
    }).immediate();
    if (!admission.dispatch) return admission.result;
    let acknowledged;
    try {
      acknowledged = await paper.botOrder(admission.dispatch);
    } catch { return admission.result; }
    if (acknowledged?.phase !== 'terminal') return admission.result;
    return this.sealTerminal(closeMs, evaluatorDigest(acknowledged));
  }

  /** Explicit evidence readback; never calls Paper or renews admission. */
  reconcile(closeMs: number): Result {
    return this.sealTerminal(closeMs, null);
  }

  private sealTerminal(closeMs: number, acknowledgmentDigest: string | null): Result {
    const { store } = this;
    return store.db.transaction(() => {
      const row = store.db.query<DecisionRow, [number]>(
        'SELECT * FROM btc_fixture_decisions WHERE close_ms=?').get(closeMs);
      if (!row) throw new Error('No sealed fixture decision');
      const previous: Result = JSON.parse(row.result_json);
      if (previous.status !== 'unknown') return previous;

      let result: Result | null;
      try {
        result = this.terminalEvidence(row, closeMs, previous, acknowledgmentDigest);
      } catch (error) {
        // An unreadable receipt cannot promote an attempt. Surface actual SQLite I/O or locking errors.
        if (error instanceof Error && error.name === 'SQLiteError' && !error.message.includes('malformed JSON')) throw error;
        return previous;
      }
      if (!result) return previous;
      store.db.query('UPDATE btc_fixture_decisions SET result_json=? WHERE attempt_key=?').run(JSON.stringify(result), row.attempt_key);
      return result;
    }).immediate();
  }

  private terminalEvidence(row: DecisionRow, closeMs: number, previous: Result, acknowledgmentDigest: string | null): Result | null {
    const { store } = this;
    const recovering = acknowledgmentDigest === null;
    const id = row.attempt_key;
    const context = JSON.parse(row.context_json);
    const decisionId = evaluatorDigest({ botId, closeMs });
    const binding: Binding = store.get(bindingKey);
    if (!context.claim?.nonce || !id || id !== 'fixture-' + row.context_sha256 ||
        evaluatorDigest(context) !== row.context_sha256 || context.closeMs !== closeMs ||
        previous.attemptKey !== id || previous.decisionId !== decisionId || row.decision_id !== decisionId ||
        evaluatorDigest(binding) !== evaluatorDigest(context.binding) || evaluatorDigest(candidate) !== binding.candidateSha256) return null;
    const reducing = typeof context.claim.reductionGrant === 'string';
    const intent = reducing ? reductionIntent(closeMs + candidate.attemptWindowMs, context.observedBtcQuantity) :
      openingIntent(closeMs + candidate.attemptWindowMs);
    if (evaluatorDigest(context.claim.intent) !== evaluatorDigest(intent)) return null;
    // Only a later Paper startup has replayed the ledger, order economics and consumed depth for a lost return.
    const currentGeneration = store.get('paperOrderGeneration');
    if (typeof currentGeneration !== 'string' || !currentGeneration || store.get('paperOrderRecovery')?.status !== 'reconciled' || store.get('paperRecoveryHalt') ||
        (recovering && currentGeneration === binding.generation)) return null;
    const orders = store.db.query<{ id: string; payload: string }, [string, string]>(
      "SELECT id,payload FROM paper_orders WHERE id=? OR json_extract(payload,'$.id')=?").all(id, id);
    if (orders.length !== 1 || orders[0].id !== id) return null;
    const order = JSON.parse(orders[0].payload);
    if (!order || (!recovering && evaluatorDigest(order) !== acknowledgmentDigest)) return null;
    const submittedMs = Date.parse(order.time);
    const expected = { ...intent, source: 'bot', type: 'market', limitPrice: null };
    if (order.id !== id || order.phase !== 'terminal' || order.generation !== binding.generation ||
        !Number.isSafeInteger(submittedMs) || submittedMs < context.checkedAtMs || submittedMs >= intent.btcExecution.deadlineMs ||
        order.source !== expected.source || order.symbol !== intent.symbol || order.side !== intent.side ||
        order.type !== expected.type || order.quantity !== intent.quantity || order.leverage !== intent.leverage ||
        !order.intent || evaluatorDigest(order.intent) !== evaluatorDigest(expected)) return null;
    if (!['filled', 'partial-canceled', 'rejected', 'canceled'].includes(order.status)) return null;
    if (reducing) {
      const grant = store.db.query<{ consumed_fill: string | null }, [string, string, number]>(
        'SELECT consumed_fill FROM btc_fixture_reductions WHERE id=? AND attempt_key=? AND close_ms=?')
        .get(context.claim.reductionGrant, id, closeMs);
      if (!grant || grant.consumed_fill !== (['filled', 'partial-canceled'].includes(order.status) ? id : null)) return null;
    }
    if (recovering && !this.matchesRecoveredFill(id, order, binding, intent.btcExecution, reducing)) return null;
    return { ...previous, status: 'paper-terminal',
      reason: recovering ? 'Reconciled committed Paper fill' : order.error ?? 'Observed terminal Paper order',
      paperStatus: order.status };
  }

  private matchesRecoveredFill(id: string, order: any, binding: Binding, execution: PaperBtcExecution, reducing: boolean): boolean {
    if (!['filled', 'partial-canceled'].includes(order.status) || order.effect !== (reducing ? 'reduce' : 'open')) return false;
    const db = this.store.db;
    // This is the matching transaction's own result, independent of the returned acknowledgement.
    // The terminal order preserves every field except its pre-finish phase.
    const audits = db.query<{ detail: string }, [string]>(`SELECT detail FROM audit
      WHERE action='MAINNET_PAPER_FILL' AND json_extract(detail,'$.id')=?`).all(id);
    if (audits.length !== 1) return false;
    const { reservation: held, terminalAt, ...committed } = order;
    if (held?.id !== id || held.generation !== binding.generation ||
        !Number.isSafeInteger(Date.parse(terminalAt)) ||
        evaluatorDigest(JSON.parse(audits[0].detail)) !== evaluatorDigest({ ...committed, phase: 'claimed' })) return false;
    const rows = db.query<{ id: string; time: string; payload: string }, [string, string]>(
      `SELECT id,time,payload FROM fills WHERE account='paper-mainnet' AND (id=? OR json_extract(payload,'$.id')=?)`).all(id, id);
    if (rows.length !== 1 || rows[0].id !== id) return false;
    const fill: Fill = JSON.parse(rows[0].payload);
    if (fill.id !== id || fill.account !== 'paper-mainnet' || fill.botId !== botId || fill.source !== 'paper' ||
        fill.side !== order.side || fill.symbol !== 'BTC-USD' || fill.quantity !== order.filled || fill.time !== rows[0].time ||
        fill.multiplier !== 1 || fill.price !== order.cost / order.filled || fill.fee !== order.fee ||
        fill.settlement?.version !== 2 || fill.settlement.quantityAtoms !== units(order.filled, 8).toString() ||
        fill.settlement.effect !== order.effect || fill.settlement.leverage !== order.leverage ||
        fill.settlement.quoteMicros !== order.quoteMicros || fill.settlement.feeMicros !== order.feeMicros) return false;
    const book = db.query<{ payload: string }, [string]>('SELECT payload FROM paper_observations WHERE id=?');
    if (!order.reservationObservationId || !order.observationId) return false;
    const reservation = book.get(order.reservationObservationId), observed = book.get(order.observationId);
    if (!reservation || !observed) return false;
    try {
      verifyPaperBtcReceipts(execution, order, reservation.payload, observed.payload, fill.time);
      return JSON.parse(reservation.payload).epoch === binding.epoch;
    } catch { return false; }
  }
}
