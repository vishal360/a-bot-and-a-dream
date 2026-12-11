import { createHash } from 'node:crypto';
import type { Store } from './store';
import type { Fill } from './ledger';
import { units } from './paper-math';
import { paperBalance } from './paper-ledger';
import { readPaperEvents } from './paper-funding';
import { paperBookPublication, paperLiquidityWitnessKey, verifyPaperLiquidityReleases } from './paper-liquidity';
import { paperLevelsWithinCollar, parsePaperBtcExecution, verifyPaperBtcReceipts } from './paper-btc-execution';
import {
  PARITY_TRACE_SCHEMA, unknown, isUnknown, type ExecutionLeg, type IntegrityCheck, type Known, type LifecycleEvent,
  type Outcome, type ParityAttempt, type ParityFunding, type ParityTrace, type ParityVenue,
} from './paper-parity';

/**
 * Read-only adapter: normalizes EXISTING persisted Paper records (paper_orders, fills,
 * paper_observations, paper_liquidity, paper_funding, audit) into a sanitized parity trace.
 * It never submits, settles, cancels or mutates. Anything the records do not expose is an
 * explicit unknown; economic facts are never inferred.
 */
export const PAPER_ACCOUNT = 'paper-mainnet';
const ID = /^pp-([a-z0-9][a-z0-9-]{0,47})-([1-9]\d{0,2})$/;
/** Deterministic Paper order id for a stable client intent plus attempt identity. */
export function parityOrderId(intentId: string, attempt: number) {
  const id = `pp-${intentId}-${attempt}`;
  if (!ID.test(id) || id.length > 80) throw new Error('Invalid parity intent/attempt');
  return id;
}
export function parseParityOrderId(id: string): { intentId: string; attempt: number } | null {
  const m = ID.exec(id);
  return m ? { intentId: m[1], attempt: Number(m[2]) } : null;
}
/** Exact Paper error-message prefixes. Unlisted messages stay unknown rather than guessed. */
export const PAPER_REJECT_CATEGORIES: [string, string][] = [
  ['Quantity/price violates precision', 'venue-precision'],
  ['Quantity violates venue precision/minimum', 'venue-minimum-size'],
  ['Quantity violates venue minimum quote amount', 'venue-minimum-quote'],
  ['Paper risk limit:', 'risk-limit'],
  ['No unused Lighter liquidity', 'no-unused-liquidity'],
  ['No executable depth', 'no-executable-depth'],
  ['Paper activation required or risk halt latched', 'halt-or-inactive'],
  ['Interrupted by restart', 'restart-interrupted'],
  ['Stale depth', 'stale-depth'],
  ['Paper reservation exceeded after latency', 'reservation-exceeded'],
  ['Leverage exceeds', 'leverage-limit'],
  ['One order cannot flip a position', 'position-flip'],
  ['Close the position before changing leverage', 'leverage-change'],
  ['Position effect changed during latency', 'effect-drift'],
];
export type PaperProvenance = {
  orders: { intentId: string; attempt: number; table: 'paper_orders'; rowid: number; payloadSha256: string;
    fill: { table: 'fills'; rowid: number; payloadSha256: string } | null; observationId: string | null }[];
  lifecycleAudit: { auditId: number; action: string; event: LifecycleEvent }[];
  funding: { table: 'paper_funding'; rowid: number; ordinal: number; eventSha256: string; timestamp: number; recordedAt: string }[];
  liquidity: { table: 'paper_liquidity'; key: string; consumed: string }[];
  liquidityReleases?: { key: string; throughFill: number; consumed: string; observationId: string; observationSha256: string }[];
};
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Decimal number/string -> exact atoms at `decimals`, or an explicit unknown. */
function atoms(value: unknown, decimals: number, what: string): Known<string> {
  if (typeof value !== 'number' && typeof value !== 'string') return unknown(`${what} not recorded`);
  try { return units(value, decimals).toString(); } catch (e) { return unknown(`${what} not representable at ${decimals} decimals: ${(e as Error).message}`); }
}
/** 8-decimal ledger atoms -> venue size atoms, exact or unknown. */
function venueSize(ledgerAtoms: bigint, venue: ParityVenue, what: string): Known<string> {
  const scale = 10n ** BigInt(8 - venue.sizeDecimals);
  return ledgerAtoms % scale === 0n ? (ledgerAtoms / scale).toString() : unknown(`${what} ${ledgerAtoms} ledger atoms not representable at venue size precision`);
}
/** Canonical decimal of a requested quantity (<= 8 decimals, Paper ledger precision). */
function canonicalQuantity(value: unknown): string | null {
  if (typeof value !== 'number') return null;
  try {
    const n = units(value, 8), whole = n / 100000000n, fraction = (n % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch { return null; }
}

export function observedTraceFromPaperStore(store: Store, venue: ParityVenue): { trace: ParityTrace; provenance: PaperProvenance } {
  const integrity: IntegrityCheck[] = [];
  const check = (id: string, ok: boolean, detail: string) => integrity.push({ check: id, ok, detail: detail.slice(0, 500) });
  const symbol = `${venue.symbol}-USD`;
  const orderRows = store.db.query('SELECT rowid, id, payload FROM paper_orders ORDER BY rowid').all() as { rowid: number; id: string; payload: string }[];
  const fillRows = store.db.query('SELECT rowid, id, payload FROM fills WHERE account=? ORDER BY time,rowid').all(PAPER_ACCOUNT) as { rowid: number; id: string; payload: string }[];
  const fills = new Map(fillRows.map(r => [r.id, { rowid: r.rowid, payload: r.payload, fill: JSON.parse(r.payload) as Fill }]));
  const provenance: PaperProvenance = { orders: [], lifecycleAudit: [], funding: [], liquidity: [] };
  const attempts: ParityAttempt[] = [];
  const consumed = new Map<string, bigint>(); // `${side}:${priceAtoms}` -> venue size atoms consumed so far
  let consumedKnown = { buy: true as boolean | string, sell: true as boolean | string };
  const unbound: string[] = [], economics: string[] = [], metadata: string[] = [];
  const releases = new Map<string, ReturnType<typeof verifyPaperLiquidityReleases>[number]>();
  let releaseError: string | null = null;
  try {
    const witnesses = verifyPaperLiquidityReleases(store);
    for (const witness of witnesses) releases.set(paperLiquidityWitnessKey(witness.key, witness.through_fill), witness);
    if (witnesses.length) provenance.liquidityReleases = witnesses.map(row => ({ key: row.key, throughFill: row.through_fill,
      consumed: row.consumed, observationId: row.observation_id, observationSha256: row.observation_sha256 }));
  } catch (error) { releaseError = (error as Error).message; }

  for (const row of orderRows) {
    const order = JSON.parse(row.payload), bound = parseParityOrderId(row.id);
    if (!bound) { unbound.push(row.id); continue; }
    const fillRow = fills.get(row.id) ?? null, fill = fillRow?.fill ?? null, settlement = fill?.settlement;
    const observation = order.observationId ? store.db.query('SELECT payload FROM paper_observations WHERE id=?').get(order.observationId) as { payload: string } | null : null;
    const quoteEvidence = observation ? JSON.parse(observation.payload) : null;
    const market = quoteEvidence?.market ?? null;
    if (market && (market.market_id !== venue.marketId || market.symbol !== venue.symbol || market.supported_size_decimals !== venue.sizeDecimals || market.supported_price_decimals !== venue.priceDecimals))
      metadata.push(`${row.id}: recorded market ${market.market_id}/${market.symbol} ${market.supported_size_decimals}/${market.supported_price_decimals}`);
    const side: 'buy' | 'sell' = order.side;
    // Outcome strictly from the terminal record plus fill presence (Paper's own recovery invariant).
    let outcome: Known<Outcome>;
    if (order.status === 'filled') outcome = 'filled';
    else if (order.status === 'partial-canceled') outcome = 'partial';
    else if (order.status === 'canceled') outcome = typeof order.error === 'string' && order.error.startsWith('Canceled locally') ? 'canceled' : 'no-fill';
    else if (order.status === 'rejected') outcome = 'rejected';
    else outcome = unknown(`Paper order status ${String(order.status)} is not terminal`);
    const executed = outcome === 'filled' || outcome === 'partial';
    if (!isUnknown(outcome) && executed !== !!fill) { economics.push(`${row.id}: terminal/fill mismatch`); outcome = unknown('terminal status contradicts fill presence'); }
    if (fill && (fill.symbol !== symbol || fill.side !== side)) economics.push(`${row.id}: fill symbol/side mismatch`);
    if (fill && (order.reservationObservationId || order.intent?.btcExecution !== undefined)) {
      try {
        const policy = parsePaperBtcExecution(order.intent?.btcExecution);
        const reservation = store.db.query('SELECT payload FROM paper_observations WHERE id=?').get(order.reservationObservationId ?? '') as { payload: string } | null;
        if (!reservation || !observation) throw new Error('Frozen BTC book receipts are incomplete');
        verifyPaperBtcReceipts(policy, order, reservation.payload, observation.payload, fill.time);
        const depth = paperLevelsWithinCollar(side === 'buy' ? quoteEvidence.asks : quoteEvidence.bids, policy.priceDecimals, policy.adverseCapBps);
        if (order.source !== 'bot' || order.type !== 'market' || order.leverage !== 1 || settlement?.feeMicros !== '0' ||
            !Array.isArray(order.executions) || order.executions.length > policy.maxDepthLevels ||
            order.executions.some((leg: { price: number }) => !depth.some(level => level.price === leg.price))) throw new Error('Frozen BTC fill violates execution policy');
      } catch (error) { economics.push(`${row.id}: ${(error as Error).message}`); }
    }
    const feeOf = (): Known<string> => {
      if (!executed) return isUnknown(outcome) ? unknown('outcome unknown') : '0';
      if (!settlement || !/^\d+$/.test(settlement.feeMicros)) return unknown('fill has no integer settlement fee');
      return (BigInt(settlement.feeMicros) + BigInt(settlement.liquidationFeeMicros ?? '0')).toString();
    };
    const quote: Known<string> = !executed ? (isUnknown(outcome) ? unknown('outcome unknown') : '0') : settlement && /^\d+$/.test(settlement.quoteMicros) ? settlement.quoteMicros : unknown('fill has no integer settlement quote');
    if (executed && settlement && (order.quoteMicros !== settlement.quoteMicros || order.feeMicros !== settlement.feeMicros)) economics.push(`${row.id}: order/fill settlement mismatch`);
    const filled: Known<string> = !executed ? (isUnknown(outcome) ? unknown('outcome unknown') : '0')
      : settlement && /^\d+$/.test(settlement.quantityAtoms) ? venueSize(BigInt(settlement.quantityAtoms), venue, 'filled size') : unknown('fill has no settlement quantity atoms');
    let executions: Known<ExecutionLeg[]> = executed ? unknown('order record has no execution legs') : isUnknown(outcome) ? unknown('outcome unknown') : [];
    if (executed && Array.isArray(order.executions) && order.executions.length) {
      const legs = order.executions.map((l: any) => ({ priceAtoms: atoms(l?.price, venue.priceDecimals, 'execution price'), sizeAtoms: atoms(l?.quantity, venue.sizeDecimals, 'execution size') }));
      const bad = legs.find((l: any) => isUnknown(l.priceAtoms) || isUnknown(l.sizeAtoms));
      executions = bad ? unknown(`execution leg: ${(isUnknown(bad.priceAtoms) ? bad.priceAtoms : bad.sizeAtoms).unknown}`) : legs as ExecutionLeg[];
    }
    // Reconstruct the prior consumption applied to the execution legs. If a rejected
    // attempt has no bound quote, there is no evidence of the release used for that attempt.
    const applied = new Map<string, bigint>();
    const references = order.liquidityWitnesses ?? [];
    if (!Array.isArray(references)) releaseError = `${row.id}: invalid liquidity release references`;
    for (const witness of Array.isArray(references) ? references : []) {
      if (!witness || typeof witness.key !== 'string') { releaseError = `${row.id}: invalid liquidity release reference`; continue; }
      const release = releases.get(paperLiquidityWitnessKey(witness.key, witness.throughFill));
      const published = quoteEvidence && paperBookPublication(quoteEvidence);
      const [marketId, releaseSide, price] = witness.key.split(':');
      const atomPrice = atoms(Number(price), venue.priceDecimals, 'liquidity release price');
      const available = release && venueSize(BigInt(release.consumed), venue, 'liquidity release size');
      if (!release || !fillRow || release.through_fill >= fillRow.rowid || !published || published <= release.published ||
          release.observation_id !== witness.observationId || Number(marketId) !== venue.marketId || releaseSide !== side ||
          isUnknown(atomPrice) || !available || isUnknown(available) || !Array.isArray(executions) ||
          !executions.some(leg => leg.priceAtoms === atomPrice) || applied.has(`${side}:${atomPrice}`) ||
          BigInt(available) > (consumed.get(`${side}:${atomPrice}`) ?? 0n)) {
        releaseError = `${row.id}: unverified liquidity release reference`;
      } else applied.set(`${side}:${atomPrice}`, BigInt(available));
    }
    const noAttemptWitness = !quoteEvidence && provenance.liquidityReleases?.some(witness =>
      witness.key.startsWith(`${venue.marketId}:${side}:`) && consumed.has(`${side}:${atoms(Number(witness.key.split(':')[2]), venue.priceDecimals, 'release price')}`));
    const known = consumedKnown[side];
    const before: Known<ExecutionLeg[]> = releaseError || noAttemptWitness ? unknown(releaseError ?? 'attempt has no quote bound to the liquidity release')
      : known === true
      ? [...consumed].filter(([k]) => k.startsWith(`${side}:`)).map(([k, q]) => ({ priceAtoms: k.split(':')[1], sizeAtoms: (q - (applied.get(k) ?? 0n)).toString() }))
          .filter(row => row.sizeAtoms !== '0')
          .sort((a, b) => (BigInt(a.priceAtoms) < BigInt(b.priceAtoms) ? -1 : 1))
      : unknown(known as string);
    if (executed) {
      if (isUnknown(executions)) consumedKnown[side] = `earlier execution ${row.id} has no exact legs`;
      else {
        const observed = side === 'buy' ? quoteEvidence?.asks : quoteEvidence?.bids;
        for (const leg of executions) {
          const key = `${side}:${leg.priceAtoms}`, before = consumed.get(key) ?? 0n;
          const level = Array.isArray(observed) && observed.find(item => atoms(item?.price, venue.priceDecimals, 'observed depth price') === leg.priceAtoms);
          const shown = atoms(level?.quantity, venue.sizeDecimals, 'observed depth size');
          const after = before + BigInt(leg.sizeAtoms);
          if (isUnknown(shown) || after - (applied.get(key) ?? 0n) > BigInt(shown)) {
            economics.push(`${row.id}: execution exceeds observed depth after verified consumption`);
          }
          consumed.set(key, after);
        }
      }
    }
    const canceled: Known<string | null> = outcome === 'rejected' ? null : order.canceled === undefined && outcome === 'filled' ? '0'
      : order.canceled === undefined ? unknown('order record has no canceled remainder') : atoms(order.canceled, venue.sizeDecimals, 'canceled remainder');
    let rejectCategory: Known<string | null> = null;
    if (outcome === 'rejected') {
      const message = typeof order.error === 'string' ? order.error : '';
      const hit = PAPER_REJECT_CATEGORIES.find(([prefix]) => message.startsWith(prefix));
      rejectCategory = hit ? hit[1] : unknown('unmapped Paper reject message');
    }
    const requestedQuantity = canonicalQuantity(order.quantity);
    if (requestedQuantity === null) { economics.push(`${row.id}: requested quantity not representable at 8 decimals`); continue; }
    attempts.push({
      intentId: bound.intentId, attempt: bound.attempt, clientOrderId: row.id,
      side, orderType: order.type === 'limit' ? 'limit' : 'market', requestedQuantity,
      limitPriceAtoms: order.type === 'limit' ? atoms(order.limitPrice, venue.priceDecimals, 'limit price') : null,
      outcome, rejectCategory,
      effect: outcome === 'rejected' ? (order.effect ?? null) : order.effect === 'open' || order.effect === 'reduce' ? order.effect : unknown('order record has no admitted position effect'),
      leverage: Number.isInteger(order.leverage) ? order.leverage : unknown('order record has no leverage'),
      filledSizeAtoms: filled, canceledSizeAtoms: canceled, quoteMicros: quote, feeMicros: feeOf(), executions,
      policyEvidence: { consumedLiquidityBefore: before },
    });
    provenance.orders.push({ intentId: bound.intentId, attempt: bound.attempt, table: 'paper_orders', rowid: row.rowid, payloadSha256: sha(row.payload),
      fill: fillRow ? { table: 'fills', rowid: fillRow.rowid, payloadSha256: sha(fillRow.payload) } : null, observationId: order.observationId ?? null });
  }
  check('order-ids-bound', !unbound.length, unbound.length ? `unbound Paper orders: ${unbound.join(', ')}` : 'every Paper order id encodes a stable intent/attempt');
  const orphanFills = fillRows.filter(r => !orderRows.some(o => o.id === r.id)).map(r => r.id);
  check('fills-have-orders', !orphanFills.length, orphanFills.length ? `fills without order evidence: ${orphanFills.join(', ')}` : 'every fill has a terminal order record');
  check('fill-economics', !economics.length, economics.length ? economics.join('; ') : 'order terminal records agree with fill settlements');
  check('market-metadata', !metadata.length, metadata.length ? metadata.join('; ') : 'recorded observation metadata equals the declared venue precision');
  const pending = orderRows.filter(r => JSON.parse(r.payload).status === 'pending').map(r => r.id);
  check('no-pending-orders', !pending.length, pending.length ? `pending: ${pending.join(', ')}` : 'no pending Paper orders');
  const reservations = (store.db.query('SELECT COUNT(*) AS n FROM paper_reservations').get() as { n: number }).n;
  check('no-open-reservations', reservations === 0, `${reservations} open paper reservations`);
  check('recovery-not-blocked', !store.get('paperRecoveryHalt'), store.get('paperRecoveryHalt') ? 'paperRecoveryHalt latched' : 'paper recovery not halted');
  const fundingState = store.get('paperFundingState');
  check('funding-not-blocked', fundingState?.blocked !== true, fundingState?.blocked ? `funding blocked: ${fundingState.error}` : 'funding reconciliation not blocked');

  // Liquidity ledger must equal the cumulative recorded execution legs.
  const liquidityRows = store.db.query('SELECT key, consumed FROM paper_liquidity ORDER BY key').all() as { key: string; consumed: string }[];
  provenance.liquidity = liquidityRows.map(r => ({ table: 'paper_liquidity', key: r.key, consumed: r.consumed }));
  const ledgerConsumed = new Map<string, bigint>();
  const liquidityIssues: string[] = [];
  for (const r of liquidityRows) {
    const [market, side, price] = r.key.split(':');
    if (Number(market) !== venue.marketId) continue;
    const p = atoms(Number(price), venue.priceDecimals, 'liquidity price'), q = /^\d+$/.test(r.consumed) ? venueSize(BigInt(r.consumed), venue, 'consumed') : unknown('non-integer consumption');
    if (isUnknown(p) || isUnknown(q)) { liquidityIssues.push(`${r.key}: unparseable`); continue; }
    ledgerConsumed.set(`${side}:${p}`, BigInt(q));
  }
  if (consumedKnown.buy === true && consumedKnown.sell === true) {
    for (const key of new Set([...consumed.keys(), ...ledgerConsumed.keys()]))
      if ((consumed.get(key) ?? 0n) !== (ledgerConsumed.get(key) ?? 0n)) liquidityIssues.push(`${key}: legs ${consumed.get(key) ?? 0n} vs paper_liquidity ${ledgerConsumed.get(key) ?? 0n}`);
  } else liquidityIssues.push(`cannot verify paper_liquidity: ${[consumedKnown.buy, consumedKnown.sell].filter(v => v !== true).join('; ')}`);
  check('liquidity-ledger', !liquidityIssues.length, liquidityIssues.length ? liquidityIssues.join('; ') : 'paper_liquidity equals cumulative recorded execution legs');
  if (provenance.liquidityReleases?.length || releaseError) {
    check('liquidity-release-witnesses', !releaseError, releaseError ?? 'Every liquidity release replays against the retained quote and prior executions');
  }

  // Lifecycle from the append-only audit table (autoincrement id order).
  let lifecycle: Known<LifecycleEvent[]>;
  let fundingEvents: ReturnType<typeof readPaperEvents>['funding'] = [];
  let fundingError: string | null = null;
  try { fundingEvents = (readPaperEvents(store).funding ?? []).filter(e => e.marketId === venue.marketId && e.symbol === symbol).sort((a, b) => a.timestamp - b.timestamp); }
  catch (e) { fundingError = (e as Error).message; }
  try {
    const audit = store.db.query("SELECT id, action, detail FROM audit WHERE action IN ('PAPER_ORDER_CLAIM','PAPER_ORDER_RESERVED','MAINNET_PAPER_FILL','PAPER_ORDER_TERMINAL','PAPER_FUNDING_SETTLED') ORDER BY id").all() as { id: number; action: string; detail: string }[];
    const events: LifecycleEvent[] = [];
    let fundingOrdinal = 0;
    for (const a of audit) {
      if (a.action === 'PAPER_FUNDING_SETTLED') {
        const m = /^(.+): (\d+) delayed hourly records$/.exec(a.detail);
        if (!m) throw new Error(`unparseable funding audit ${a.id}`);
        if (m[1] !== symbol) continue;
        for (let i = 0; i < Number(m[2]); i++) { const event = { kind: 'funding' as const, ordinal: ++fundingOrdinal }; events.push(event); provenance.lifecycleAudit.push({ auditId: a.id, action: a.action, event }); }
        continue;
      }
      const id = a.action === 'PAPER_ORDER_RESERVED' || a.action === 'MAINNET_PAPER_FILL' ? JSON.parse(a.detail).id : /^([a-zA-Z0-9-]{8,80}): /.exec(a.detail)?.[1];
      const bound = typeof id === 'string' ? parseParityOrderId(id) : null;
      if (!bound) throw new Error(`audit ${a.id} references an unbound order`);
      const kind = ({ PAPER_ORDER_CLAIM: 'claim', PAPER_ORDER_RESERVED: 'reserve', MAINNET_PAPER_FILL: 'fill', PAPER_ORDER_TERMINAL: 'terminal' } as const)[a.action as 'PAPER_ORDER_CLAIM'];
      const event = { kind, ...bound };
      events.push(event); provenance.lifecycleAudit.push({ auditId: a.id, action: a.action, event });
    }
    if (fundingError === null && fundingOrdinal !== fundingEvents.length) throw new Error(`audit announces ${fundingOrdinal} funding records but paper_funding holds ${fundingEvents.length}`);
    lifecycle = events;
  } catch (e) { lifecycle = unknown(`lifecycle not reconstructible from audit: ${(e as Error).message}`); }

  let funding: Known<ParityFunding[]>;
  if (fundingError !== null) funding = unknown(`paper_funding evidence invalid: ${fundingError}`);
  else {
    const rowids = new Map((store.db.query('SELECT rowid, market_id, timestamp FROM paper_funding').all() as { rowid: number; market_id: number; timestamp: number }[]).map(r => [`${r.market_id}:${r.timestamp}`, r.rowid]));
    funding = fundingEvents.map((e, i) => {
      provenance.funding.push({ table: 'paper_funding', rowid: rowids.get(e.id) ?? -1, ordinal: i + 1, eventSha256: e.sha256, timestamp: e.timestamp, recordedAt: e.recordedAt });
      return { ordinal: i + 1, positionSizeAtoms: venueSize(BigInt(e.positionAtoms), venue, 'funding position'),
        valuePerUnitAtoms: atoms(e.valuePerUnit, 8, 'funding value'), direction: e.direction, paymentMicros: e.paymentMicros };
    });
  }

  // Totals from the authoritative ledger replay (paperBalance), never from the adapter's own sums.
  let totals: ParityTrace['totals'];
  const symbols = new Set(fillRows.map(r => JSON.parse(r.payload).symbol));
  try {
    const b = paperBalance(fillRows.map(r => JSON.parse(r.payload)), store.get('paperSession').capital, readPaperEvents(store));
    check('ledger-replays', true, 'paperBalance replays every persisted fill and funding event');
    if ([...symbols].some(s => s !== symbol)) {
      const reason = 'account holds other markets; paperBalance does not expose per-market fee/funding totals';
      totals = { feeMicros: unknown(reason), fundingMicros: unknown(reason), positionSizeAtoms: venueSize(b.inventory.get(symbol)?.quantity ?? 0n, venue, 'position') };
    } else totals = { feeMicros: b.fees.toString(), fundingMicros: b.funding.toString(), positionSizeAtoms: venueSize(b.inventory.get(symbol)?.quantity ?? 0n, venue, 'position') };
  } catch (e) {
    check('ledger-replays', false, `paperBalance rejected the persisted ledger: ${(e as Error).message}`);
    const reason = 'ledger does not replay';
    totals = { feeMicros: unknown(reason), fundingMicros: unknown(reason), positionSizeAtoms: unknown(reason) };
  }
  return {
    trace: {
      schema: PARITY_TRACE_SCHEMA, role: 'observed',
      source: { kind: 'paper', description: 'Persisted Paper records (paper_orders, fills, paper_liquidity, paper_funding, audit) normalized read-only' },
      venue, openingPositionSizeAtoms: orphanFills.length ? unknown('fills exist outside the bound attempts') : '0',
      attempts, lifecycle, funding, totals, integrity,
    },
    provenance,
  };
}
