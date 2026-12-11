/** Pure BTC execution evaluator, P1A (docs/BTC_EXECUTION_EVALUATOR.md).
 *
 *  Research core only: no network, database, registry, HTTP route, clock or order path. It
 *  turns already-qualified inputs (complete hourly bars, observed order-book snapshots and
 *  validated public funding history) into a deterministic, auditable trace for the draft
 *  hourly breakout and for two baselines that use the same fill and funding model.
 *
 *  Fill authority is the existing exact matcher (`matchIOC` in src/paper-math.ts). Funding is
 *  validated by `validateFundingHistory` and paid with `fundingPayment`. Signals are targets;
 *  filled exposure changes only through modeled IOC fills on observed depth. Nothing here
 *  prices a fill from candles, invents depth, or closes a position at the window end. */
import { createHash } from 'node:crypto';
import type { Kline } from './backtest-klines';
import { units } from './paper-math';
import { matchIocWithFee } from './paper-fee-matching';
import { feeBpsToPpm } from './fee-rate';
import { fundingPayment } from './paper-ledger';
import { FUNDING_HOUR_SECONDS, validateFundingHistory, type FundingHistoryInput, type FundingCoverage } from './replay-funding';
import { BTC_HOURLY_BREAKOUT, evaluateHourlyBreakout, type SignalTarget } from './btc-hourly-breakout';
import { clearedByOppositeQuote } from './book-liquidity';
import { iocOpeningBudget, iocQuoteAtPrice, PAPER_IOC_RETRY_INTERVAL_MS } from './paper-ioc-budget';
import { btcMarkedValueMicros, btcPriceAt } from './btc-valuation';
import { BTC_VENUE_MARK_POLICY, validateBtcVenueMarkGrid, type BtcVenueMark, type BtcVenueMarkGrid } from './btc-venue-marks';

export const BTC_EXECUTION_EVALUATOR_VERSION = 'btc-execution-evaluator/v5';
export const BTC_VENUE_MARK_EVALUATOR_VERSION = 'btc-execution-evaluator/v6';
export const BTC_IDENTITY = Object.freeze({ venue: 'lighter', symbol: 'BTC', marketId: 1 });
const HOUR = 3_600_000;
export const EVALUATOR_LIMITS = Object.freeze({
  maxWindowHours: 750, maxObservations: 200_000, maxLevelsPerSide: 200,
  maxLatencyMs: 60_000, maxQuoteAgeMs: 5000, maxAdverseCapBps: 50, maxDepthLevels: 100, maxAttemptsPerIntent: 10,
});
/** Declared policies, recorded in every result. */
export const POLICIES = Object.freeze({
  tie: 'An IOC may use an observation only if publicationMs > submittedMs and receivedMs >= submittedMs + latencyMs. The reservation quote must already be observable at submission.',
  freshness: 'Eligible only if 0 <= receivedMs - publicationMs <= maxQuoteAgeMs; publication after receipt is not eligible.',
  attempts: 'Each submitted IOC takes a fresh reservation quote and its own latency. After a terminal attempt, a retry waits at least 1000 ms and uses the next eligible quote to reserve. Minimums, the attempt cap and the exclusive intent deadline apply.',
  reconciliation: 'At each closed-hour decision the desired position is orderQuantity when the target is long, else zero; any difference becomes one intent. Partial or missed fills leave exposure in place until a later decision.',
  consumption: 'A fresh book must have been published after the last consuming receipt and show the opposite best quote at or through the price before depth there can be reused. Missing or truncated levels and repeated snapshots do not release depth.',
  depth: 'Levels beyond adverseCapBps from the best level, or beyond maxDepthLevels, are excluded before matchIOC (which also applies its own 50 bps band).',
  funding: 'Hourly funding settles before any decision or fill at the same timestamp, on inventory held immediately before it, including through bar gaps.',
  cash: 'A buy reserves the full request and fee using Paper’s 50 bps opening collar. Settlement must fit that reservation and available cash. Both submission and settlement check the requested quote minimum. Reductions reserve no opening cash.',
  terminal: 'No synthetic terminal fill: open positions are reported with the last observed quote and its freshness.',
  marks: 'A mark at boundary B uses the latest observation with publicationMs <= receivedMs <= B, and only if B - publicationMs <= maxQuoteAgeMs. Open exposure without such a mark has unknown equity (null). Repricing is exact position x best bid, not an executable exit.',
  benchmark: 'The funded long benchmark stays flat during initial warmup. It first targets long when the candidate can first decide, independent of the candidate’s target, then stays long with the same quantity and execution rules.',
  grid: 'One equity point per UTC hour boundary from fromMs to toMs. The first point precedes all events and equals initial cash. Each later point follows all funding, decisions and receipts at or before its timestamp. The final point at toMs closes the half-open window: funding at toMs belongs to the next window and is excluded.',
  roundTrips: 'A round trip opens with the first fill from zero position and closes when the position returns fully to zero; its cash change includes fills, fees and funding settled in between.',
});

export type BookLevel = { price: string; size: string };
export type BookObservation = { seq: number; receivedMs: number; publicationMs: number; bids: BookLevel[]; asks: BookLevel[]; source?: string };
export type EvaluatorConfig = {
  capital: string; orderQuantity: string; feeBps: number; latencyMs: number; maxQuoteAgeMs: number;
  adverseCapBps: number; maxDepthLevels: number; attemptWindowMs: number; maxAttemptsPerIntent: number;
};
export type EvaluatorInput = {
  identity: { venue: string; symbol: string; marketId: number };
  market: { sizeDecimals: number; priceDecimals: number; minBaseAmount: string; minQuoteAmount: string };
  window: { fromMs: number; toMs: number };
  hours: Kline[]; observations: BookObservation[]; funding: FundingHistoryInput; config: EvaluatorConfig;
  valuation?: BtcVenueMarkGrid;
};
type Side = 'buy' | 'sell';
export type TraceEvent =
  | { kind: 'funding'; t: number; positionAtoms: string; valuePerUnit: string; direction: 'long' | 'short'; paymentMicros: string; cashMicros: string }
  | { kind: 'decision'; t: number; action: string; target: SignalTarget; positionAtoms: string; desiredAtoms: string; intent: { side: Side; atoms: string } | null; note?: string }
  | { kind: 'skip'; t: number; seq: number; reason: 'not-after-decision' | 'publication-after-receipt' | 'stale' }
  | { kind: 'reservation'; t: number; seq: number; side: Side; requestedAtoms: string; notionalMicros: string; chargeMicros: string }
  | { kind: 'liquidity-release'; t: number; seq: number; side: Side; price: string; atoms: string }
  | { kind: 'attempt'; t: number; seq: number; side: Side; requestedAtoms: string; filledAtoms: string; quoteMicros: string; feeMicros: string;
      stage: 'admission' | 'settlement'; outcome: 'filled' | 'partial' | 'no-eligible-depth' | 'insufficient-cash' | 'below-minimum-quote' | 'reservation-exceeded';
      executions: { price: string; atoms: string }[]; positionAtoms: string; cashMicros: string }
  | { kind: 'intent-end'; t: number; side: Side; remainingAtoms: string; attempts: number; reason: 'complete' | 'below-minimum' | 'attempt-limit' | 'deadline' | 'next-decision' | 'window-end' };
type QuoteView = { seq: number; receivedMs: number; publicationMs: number; bestBid: string; bestAsk: string };
export type MarkStatus = 'flat' | 'observed-within-freshness' | 'unknown';
export type EquityPoint = { t: number; cashMicros: string; positionAtoms: string; markStatus: MarkStatus; markBid: string | null; markPublicationMs: number | null; equityMicros: string | null;
  venueMark?: BtcVenueMark | null; indicativeBidEquityMicros?: string | null; indicativeBidPublicationMs?: number | null };
export type RoundTrip = { openedMs: number; closedMs: number | null; boughtAtoms: string; soldAtoms: string; buyQuoteMicros: string; sellQuoteMicros: string;
  feesMicros: string; fundingMicros: string; cashChangeMicros: string | null };
export type LaneResult = {
  events: TraceEvent[];
  terminal: { positionAtoms: string; cashMicros: string; lastQuote: QuoteView | null; markFreshness: MarkStatus; indicativeBidValueMicros: string | null; note: string;
    scoringEquityMicros?: string | null; scoringMark?: BtcVenueMark | null };
  equityGrid: EquityPoint[];
  roundTrips: RoundTrip[];
  openRoundTrip: RoundTrip | null;
  summary: { decisions: number; intents: number; attempts: number; filled: number; partial: number; noDepth: number; insufficientCash: number;
    belowMinimumQuote: number; reservationExceeded: number; skips: Record<string, number>;
    fundingMicros: string; feesMicros: string; boughtAtoms: string; soldAtoms: string };
};

// ---------- validation ----------
const int = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const DECIMAL = /^\d{1,16}(?:\.\d{1,8})?$/;
function fail(message: string): never { throw new Error(`btc-execution-evaluator: ${message}`); }
function decimal(text: unknown, decimals: number, what: string): bigint {
  if (typeof text !== 'string' || !DECIMAL.test(text)) fail(`${what} must be a decimal string`);
  try { return units(text, decimals); } catch (e) { fail(`${what}: ${(e as Error).message}`); }
}
/** matchIOC takes JS numbers; refuse any value whose number form does not round-trip exactly. */
function asNumber(atoms: bigint, decimals: number, what: string): number {
  const n = Number(atoms) / 10 ** decimals;
  if (units(n, decimals) !== atoms) fail(`${what} cannot be represented exactly for the matcher`);
  return n;
}
const toDecimal = (atoms: bigint, decimals: number) => {
  const s = atoms.toString().padStart(decimals + 1, '0');
  return decimals ? `${s.slice(0, -decimals)}.${s.slice(-decimals)}` : s;
};

type Book = { seq: number; receivedMs: number; publicationMs: number; bids: [bigint, bigint][]; asks: [bigint, bigint][] };
function validate(input: EvaluatorInput) {
  if (!input || typeof input !== 'object') fail('input must be an object');
  const id = input.identity;
  if (!id || id.venue !== BTC_IDENTITY.venue || id.symbol !== BTC_IDENTITY.symbol || id.marketId !== BTC_IDENTITY.marketId) fail('identity must be lighter / BTC / market 1');
  const m = input.market;
  const w = input.window;
  if (!w || !int(w.fromMs, 0, 8.64e15) || !int(w.toMs, 0, 8.64e15) || w.fromMs % HOUR || w.toMs % HOUR || w.toMs <= w.fromMs) fail('window must be hour-aligned UTC milliseconds with fromMs < toMs');
  if ((w.toMs - w.fromMs) / HOUR > EVALUATOR_LIMITS.maxWindowHours) fail(`window exceeds ${EVALUATOR_LIMITS.maxWindowHours} hours`);
  const economics = validateBtcEvaluatorConfig(m, input.config);

  // Bars: strict complete-hour validation comes from the breakout module; window bounds here.
  if (!Array.isArray(input.hours) || input.hours.length === 0) fail('hours must be a non-empty array');
  const signals = evaluateHourlyBreakout(input.hours);
  for (const s of signals) if (s.openTime < w.fromMs || s.openTime + HOUR > w.toMs) fail('every bar must lie inside the window');

  // Funding: full required coverage of [fromMs, toMs), validated by the existing admission.
  if (!input.funding) fail('funding history is required; unknown funding is refused');
  let funding: { coverage: FundingCoverage; rows: { timestamp: number; value: string; direction: 'long' | 'short' }[] };
  try { funding = validateFundingHistory(input.funding, { market_id: BTC_IDENTITY.marketId, symbol: BTC_IDENTITY.symbol }, w.fromMs / 1000, w.toMs / 1000 - FUNDING_HOUR_SECONDS); }
  catch (e) { fail(`funding: ${(e as Error).message}`); }

  const books = normalizeBtcObservations(input.observations, m, w);
  return { signals, funding, books, ...economics };
}

/** Shared validation of the exact values consumed by the matcher. */
export function validateBtcEvaluatorConfig(m: EvaluatorInput['market'], c: EvaluatorConfig) {
  if (!m || !int(m.sizeDecimals, 0, 8) || !int(m.priceDecimals, 0, 8)) fail('market sizeDecimals and priceDecimals must be integers 0..8');
  const minBase = decimal(m.minBaseAmount, m.sizeDecimals, 'minBaseAmount');
  const minQuote = decimal(m.minQuoteAmount, 6, 'minQuoteAmount');
  if (minBase <= 0n) fail('minBaseAmount must be positive');
  if (!c || typeof c !== 'object') fail('config required');
  let feePpm: number;
  try { feePpm = feeBpsToPpm(c.feeBps); }
  catch (error) { fail(`feeBps: ${(error as Error).message}`); }
  if (!int(c.latencyMs, 0, EVALUATOR_LIMITS.maxLatencyMs)) fail(`latencyMs must be 0..${EVALUATOR_LIMITS.maxLatencyMs}`);
  if (!int(c.maxQuoteAgeMs, 1, EVALUATOR_LIMITS.maxQuoteAgeMs)) fail(`maxQuoteAgeMs must be 1..${EVALUATOR_LIMITS.maxQuoteAgeMs}`);
  if (!int(c.adverseCapBps, 0, EVALUATOR_LIMITS.maxAdverseCapBps)) fail(`adverseCapBps must be 0..${EVALUATOR_LIMITS.maxAdverseCapBps}`);
  if (!int(c.maxDepthLevels, 1, EVALUATOR_LIMITS.maxDepthLevels)) fail(`maxDepthLevels must be 1..${EVALUATOR_LIMITS.maxDepthLevels}`);
  if (!int(c.attemptWindowMs, c.latencyMs + 1, HOUR)) fail('attemptWindowMs must exceed latencyMs and be at most one hour');
  if (!int(c.maxAttemptsPerIntent, 1, EVALUATOR_LIMITS.maxAttemptsPerIntent)) fail(`maxAttemptsPerIntent must be 1..${EVALUATOR_LIMITS.maxAttemptsPerIntent}`);
  const capital = decimal(c.capital, 6, 'capital'), quantity = decimal(c.orderQuantity, m.sizeDecimals, 'orderQuantity');
  if (capital <= 0n) fail('capital must be positive');
  if (quantity < minBase) fail('orderQuantity is below minBaseAmount');
  asNumber(quantity, m.sizeDecimals, 'orderQuantity');
  return { capital, quantity, minBase, minQuote, feePpm };
}

/** Shared structural book checks. Market precision and window have already been validated. */
export function normalizeBtcObservations(observations: unknown, m: EvaluatorInput['market'], w: EvaluatorInput['window']): Book[] {
  if (!Array.isArray(observations) || observations.length > EVALUATOR_LIMITS.maxObservations) fail(`observations must be an array of at most ${EVALUATOR_LIMITS.maxObservations}`);
  const books: Book[] = [];
  for (let i = 0; i < observations.length; i++) {
    if (!(i in observations)) fail(`observation ${i}: sparse array hole`);
    const o = observations[i], prev = books.at(-1);
    if (!o || !int(o.seq, 0, Number.MAX_SAFE_INTEGER) || !int(o.receivedMs, 0, 8.64e15) || !int(o.publicationMs, 0, 8.64e15)) fail(`observation ${i}: seq, receivedMs and publicationMs must be safe integers`);
    if (prev && (o.seq <= prev.seq || o.receivedMs < prev.receivedMs)) fail(`observation ${i}: seq must strictly increase and receivedMs must not decrease`);
    if (o.receivedMs < w.fromMs || o.receivedMs >= w.toMs) fail(`observation ${i}: receivedMs outside the window`);
    const side = (rows: unknown, name: string, descending: boolean): [bigint, bigint][] => {
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > EVALUATOR_LIMITS.maxLevelsPerSide) fail(`observation ${i}: ${name} must have 1..${EVALUATOR_LIMITS.maxLevelsPerSide} levels`);
      const out = rows.map((r: any, k: number): [bigint, bigint] => {
        const p = decimal(r?.price, m.priceDecimals, `observation ${i} ${name}[${k}].price`), q = decimal(r?.size, m.sizeDecimals, `observation ${i} ${name}[${k}].size`);
        if (p <= 0n || q <= 0n) fail(`observation ${i}: ${name} levels must be positive`);
        asNumber(p, m.priceDecimals, 'price'); asNumber(q, m.sizeDecimals, 'size');
        return [p, q];
      });
      for (let k = 1; k < out.length; k++) if (descending ? out[k][0] >= out[k - 1][0] : out[k][0] <= out[k - 1][0]) fail(`observation ${i}: ${name} must be strictly ${descending ? 'descending' : 'ascending'} by price`);
      return out;
    };
    const bids = side(o.bids, 'bids', true), asks = side(o.asks, 'asks', false);
    if (bids[0][0] >= asks[0][0]) fail(`observation ${i}: crossed or locked book`);
    books.push({ seq: o.seq, receivedMs: o.receivedMs, publicationMs: o.publicationMs, bids, asks });
  }
  return books;
}

// ---------- engine ----------
type Decision = { t: number; action: string; target: SignalTarget };
type Intent = { side: Side; remaining: bigint; deadlineMs: number; attempts: number;
  reservation: { submittedMs: number; notional: bigint; charge: bigint } | null };
type Trip = { openedMs: number; cashBefore: bigint; bought: bigint; sold: bigint; buyQuote: bigint; sellQuote: bigint; fees: bigint; funding: bigint };

function runLane(decisions: Decision[], v: ReturnType<typeof validate>, input: EvaluatorInput): LaneResult {
  const { sizeDecimals: sd, priceDecimals: pd } = input.market, c = input.config, { fromMs, toMs } = input.window;
  const timeline: { t: number; order: number; seq: number; run: () => void }[] = [];
  const events: TraceEvent[] = [], equityGrid: EquityPoint[] = [], roundTrips: RoundTrip[] = [];
  const consumed = new Map<string, { atoms: bigint; price: bigint; side: Side; receivedMs: number }>();
  const released = new Map<string, { atoms: bigint; publicationMs: number }>();
  let cash = v.capital, pos = 0n, intent: Intent | null = null, last: Book | null = null, markable: Book | null = null, trip: Trip | null = null;
  let fundingTotal = 0n, fees = 0n, bought = 0n, sold = 0n, availableAt = fromMs;
  const counts = { decisions: 0, intents: 0, attempts: 0, filled: 0, partial: 0, noDepth: 0, insufficientCash: 0,
    belowMinimumQuote: 0, reservationExceeded: 0 }, skips: Record<string, number> = {};
  const endIntent = (t: number, reason: Extract<TraceEvent, { kind: 'intent-end' }>['reason']) => {
    if (!intent) return;
    events.push({ kind: 'intent-end', t, side: intent.side, remainingAtoms: intent.remaining.toString(), attempts: intent.attempts, reason });
    intent = null;
  };
  type Attempt = Extract<TraceEvent, { kind: 'attempt' }>;
  const record = (it: Intent, t: number, seq: number, stage: Attempt['stage'], outcome: Attempt['outcome'],
    requested: bigint, filled = 0n, quote = 0n, fee = 0n, executions: Attempt['executions'] = []) =>
    events.push({ kind: 'attempt', t, seq, stage, side: it.side, requestedAtoms: requested.toString(), filledAtoms: filled.toString(),
      quoteMicros: quote.toString(), feeMicros: fee.toString(), outcome, executions, positionAtoms: pos.toString(), cashMicros: cash.toString() });
  const finishAttempt = (it: Intent, t: number) => {
    it.attempts++; counts.attempts++;
    it.reservation = null;
    availableAt = t + PAPER_IOC_RETRY_INTERVAL_MS;
    if (it.remaining === 0n) endIntent(t, 'complete');
    else if (it.remaining < v.minBase) endIntent(t, 'below-minimum');
    else if (it.attempts >= c.maxAttemptsPerIntent) endIntent(t, 'attempt-limit');
  };
  const reserve = (it: Intent, t: number, quote: Book) => {
    if (t < availableAt || t + c.latencyMs >= it.deadlineMs || quote.publicationMs > quote.receivedMs ||
        quote.receivedMs > t || t - quote.publicationMs > c.maxQuoteAgeMs) return;
    const bestAtoms = (it.side === 'buy' ? quote.asks : quote.bids)[0][0];
    const budget = it.side === 'buy' ? iocOpeningBudget({ baseAtoms: it.remaining, bestAtoms, baseDecimals: sd, priceDecimals: pd, leverage: 1, feePpm: v.feePpm })
      : { notional: 0n, charge: 0n };
    if (iocQuoteAtPrice(it.remaining, bestAtoms, sd, pd) < v.minQuote) {
      counts.belowMinimumQuote++;
      record(it, t, quote.seq, 'admission', 'below-minimum-quote', it.remaining);
      finishAttempt(it, t);
    } else if (it.side === 'buy' && budget.charge > cash) {
      counts.insufficientCash++;
      record(it, t, quote.seq, 'admission', 'insufficient-cash', it.remaining);
      finishAttempt(it, t);
    } else {
      it.reservation = { submittedMs: t, ...budget };
      events.push({ kind: 'reservation', t, seq: quote.seq, side: it.side, requestedAtoms: it.remaining.toString(),
        notionalMicros: budget.notional.toString(), chargeMicros: budget.charge.toString() });
    }
  };
  const tripView = (x: Trip, closedMs: number | null): RoundTrip => ({ openedMs: x.openedMs, closedMs, boughtAtoms: x.bought.toString(), soldAtoms: x.sold.toString(),
    buyQuoteMicros: x.buyQuote.toString(), sellQuoteMicros: x.sellQuote.toString(), feesMicros: x.fees.toString(), fundingMicros: x.funding.toString(),
    cashChangeMicros: closedMs === null ? null : (cash - x.cashBefore).toString() });
  /** Mark at a boundary: latest observation with publication <= receipt <= boundary, fresh at the boundary. */
  const markAt = (boundary: number) => {
    if (pos === 0n) return { status: 'flat' as MarkStatus, bid: null, publicationMs: null, value: 0n };
    const q = btcPriceAt(markable, boundary, c.maxQuoteAgeMs);
    if (!q) return { status: 'unknown' as MarkStatus, bid: null, publicationMs: null, value: null };
    return { status: 'observed-within-freshness' as MarkStatus, bid: q.bids[0][0], publicationMs: q.publicationMs,
      value: btcMarkedValueMicros(pos, sd, q.bids[0][0], pd) };
  };
  const point = (t: number) => {
    const m = markAt(t);
    equityGrid.push({ t, cashMicros: cash.toString(), positionAtoms: pos.toString(), markStatus: m.status, markBid: m.bid === null ? null : toDecimal(m.bid, pd),
      markPublicationMs: m.publicationMs, equityMicros: m.value === null ? null : (cash + m.value).toString() });
  };
  const scale8 = 10n ** BigInt(8 - sd);
  for (const row of v.funding.rows) timeline.push({ t: row.timestamp * 1000, order: 0, seq: 0, run: () => {
    const payment = fundingPayment(pos * scale8, row.value, row.direction);
    cash += payment; fundingTotal += payment;
    if (trip) trip.funding += payment;
    events.push({ kind: 'funding', t: row.timestamp * 1000, positionAtoms: pos.toString(), valuePerUnit: row.value, direction: row.direction, paymentMicros: payment.toString(), cashMicros: cash.toString() });
  } });
  for (const d of decisions) timeline.push({ t: d.t, order: 1, seq: 0, run: () => {
    if (intent) endIntent(d.t, 'next-decision');
    counts.decisions++;
    const desired = d.target === 'long' ? v.quantity : 0n, diff = desired - pos;
    let created: { side: Side; atoms: string } | null = null, note: string | undefined;
    if (diff !== 0n) {
      const side: Side = diff > 0n ? 'buy' : 'sell', atoms = diff > 0n ? diff : -diff;
      if (atoms < v.minBase) note = 'difference below minBaseAmount; exposure retained';
      else {
        intent = { side, remaining: atoms, deadlineMs: d.t + c.attemptWindowMs, attempts: 0, reservation: null };
        created = { side, atoms: atoms.toString() }; counts.intents++;
      }
    }
    events.push({ kind: 'decision', t: d.t, action: d.action, target: d.target, positionAtoms: pos.toString(), desiredAtoms: desired.toString(), intent: created, ...(note ? { note } : {}) });
    if (intent && markable) reserve(intent, d.t, markable);
  } });
  for (const b of v.books) timeline.push({ t: b.receivedMs, order: 2, seq: b.seq, run: () => {
    last = b;
    if (b.publicationMs <= b.receivedMs) markable = b;
    const age = b.receivedMs - b.publicationMs;
    if (age >= 0 && age <= c.maxQuoteAgeMs) {
      for (const [key, lot] of consumed) {
        if (b.publicationMs > lot.receivedMs && clearedByOppositeQuote(lot.side, lot.price, b.bids[0][0], b.asks[0][0])) {
          const previous = released.get(key);
          if (previous && b.publicationMs <= previous.publicationMs) continue;
          consumed.delete(key);
          released.set(key, { atoms: lot.atoms + (previous?.atoms ?? 0n), publicationMs: b.publicationMs });
          events.push({ kind: 'liquidity-release', t: b.receivedMs, seq: b.seq, side: lot.side, price: toDecimal(lot.price, pd), atoms: lot.atoms.toString() });
        }
      }
    }
    const it = intent;
    if (!it) return;
    const reservation = it.reservation;
    if (!reservation) return reserve(it, b.receivedMs, b);
    if (b.receivedMs < reservation.submittedMs + c.latencyMs) return;
    const skip = (reason: Extract<TraceEvent, { kind: 'skip' }>['reason']) => { skips[reason] = (skips[reason] ?? 0) + 1; events.push({ kind: 'skip', t: b.receivedMs, seq: b.seq, reason }); };
    if (b.receivedMs <= reservation.submittedMs || b.publicationMs <= reservation.submittedMs) return skip('not-after-decision');
    if (age < 0) return skip('publication-after-receipt');
    if (age > c.maxQuoteAgeMs) return skip('stale');
    const requested = it.remaining;
    const book = it.side === 'buy' ? b.asks : b.bids, best = book[0][0], cap = BigInt(c.adverseCapBps);
    if (iocQuoteAtPrice(requested, best, sd, pd) < v.minQuote) {
      counts.belowMinimumQuote++;
      record(it, b.receivedMs, b.seq, 'settlement', 'below-minimum-quote', requested);
      return finishAttempt(it, b.receivedMs);
    }
    const levels: { price: number; quantity: number }[] = [];
    for (const [p, q] of book) {
      if (levels.length >= c.maxDepthLevels) break;
      if (it.side === 'buy' ? p * 10000n > best * (10000n + cap) : p * 10000n < best * (10000n - cap)) break;
      const key = `${it.side}:${p}`, clearance = released.get(key);
      const unavailable = (consumed.get(key)?.atoms ?? 0n) + (clearance && b.publicationMs <= clearance.publicationMs ? clearance.atoms : 0n);
      const left = q - unavailable;
      if (left > 0n) levels.push({ price: asNumber(p, pd, 'price'), quantity: asNumber(left, sd, 'size') });
    }
    let matched: ReturnType<typeof matchIocWithFee> | null = null;
    if (levels.length) {
      try { matched = matchIocWithFee(it.side, asNumber(requested, sd, 'quantity'), levels, sd, pd, c.feeBps); }
      catch (e) { if ((e as Error).message !== 'No executable depth') throw e; }
    }
    if (!matched) { counts.noDepth++; record(it, b.receivedMs, b.seq, 'settlement', 'no-eligible-depth', requested); }
    else {
      const filled = units(matched.filled, sd), quote = BigInt(matched.quoteMicros), fee = BigInt(matched.feeMicros);
      const executions = matched.executions.map(x => ({ price: units(x.price, pd), atoms: units(x.quantity, sd) }));
      if (executions.reduce((n, x) => n + x.atoms, 0n) !== filled || filled <= 0n || filled > requested) fail('matcher result is inconsistent');
      if (it.side === 'buy' && (quote > reservation.notional || quote + fee > reservation.charge)) {
        counts.reservationExceeded++; record(it, b.receivedMs, b.seq, 'settlement', 'reservation-exceeded', requested);
      } else if (it.side === 'buy' && quote + fee > cash) {
        counts.insufficientCash++; record(it, b.receivedMs, b.seq, 'settlement', 'insufficient-cash', requested);
      }
      else {
        if (it.side === 'buy' && pos === 0n) trip = { openedMs: b.receivedMs, cashBefore: cash, bought: 0n, sold: 0n, buyQuote: 0n, sellQuote: 0n, fees: 0n, funding: 0n };
        if (it.side === 'buy') { cash -= quote + fee; pos += filled; bought += filled; if (trip) { trip.bought += filled; trip.buyQuote += quote; } }
        else { cash += quote - fee; pos -= filled; sold += filled; if (trip) { trip.sold += filled; trip.sellQuote += quote; } }
        if (trip) trip.fees += fee;
        fees += fee; it.remaining -= filled;
        for (const x of executions) {
          const key = `${it.side}:${x.price}`, previous = consumed.get(key);
          consumed.set(key, { side: it.side, price: x.price, atoms: (previous?.atoms ?? 0n) + x.atoms, receivedMs: b.receivedMs });
        }
        const outcome = it.remaining === 0n ? 'filled' : 'partial';
        if (outcome === 'filled') counts.filled++; else counts.partial++;
        record(it, b.receivedMs, b.seq, 'settlement', outcome, requested, filled, quote, fee, executions.map(x => ({ price: toDecimal(x.price, pd), atoms: x.atoms.toString() })));
        if (pos === 0n && trip) { roundTrips.push(tripView(trip, b.receivedMs)); trip = null; }
      }
    }
    finishAttempt(it, b.receivedMs);
  } });
  timeline.sort((a, b) => a.t - b.t || a.order - b.order || a.seq - b.seq);
  point(fromMs);
  let nextGrid = fromMs + HOUR;
  for (const item of timeline) {
    while (nextGrid < item.t && nextGrid <= toMs) {
      if (intent && (intent as Intent).deadlineMs <= nextGrid) endIntent((intent as Intent).deadlineMs, 'deadline');
      point(nextGrid); nextGrid += HOUR;
    }
    if (intent && item.t >= (intent as Intent).deadlineMs) endIntent((intent as Intent).deadlineMs, 'deadline');
    item.run();
  }
  if (intent) endIntent(Math.min((intent as Intent).deadlineMs, toMs), (intent as Intent).deadlineMs <= toMs ? 'deadline' : 'window-end');
  while (nextGrid <= toMs) { point(nextGrid); nextGrid += HOUR; }
  const lb = last as Book | null;
  const lastQuote: QuoteView | null = lb ? { seq: lb.seq, receivedMs: lb.receivedMs, publicationMs: lb.publicationMs, bestBid: toDecimal(lb.bids[0][0], pd), bestAsk: toDecimal(lb.asks[0][0], pd) } : null;
  const end = markAt(toMs), open = trip as Trip | null;
  return { events, terminal: { positionAtoms: pos.toString(), cashMicros: cash.toString(), lastQuote, markFreshness: end.status,
      indicativeBidValueMicros: pos > 0n && end.value !== null ? end.value.toString() : null,
      note: 'No synthetic terminal fill. Indicative value is the position at a valid best-bid mark only and is not an executable exit.' },
    summary: { ...counts, skips, fundingMicros: fundingTotal.toString(), feesMicros: fees.toString(), boughtAtoms: bought.toString(), soldAtoms: sold.toString() },
    equityGrid, roundTrips, openRoundTrip: open ? tripView(open, null) : null };
}

/** Flat baseline: initial cash at every grid point, no events. */
function flatGrid(input: EvaluatorInput, capital: bigint): EquityPoint[] {
  const out: EquityPoint[] = [];
  for (let t = input.window.fromMs; t <= input.window.toMs; t += HOUR)
    out.push({ t, cashMicros: capital.toString(), positionAtoms: '0', markStatus: 'flat', markBid: null, markPublicationMs: null, equityMicros: capital.toString() });
  return out;
}

/** Reprice the completed cash and inventory timeline using one source for both exposed lanes. */
function revalueLane(lane: LaneResult, valuation: BtcVenueMarkGrid, sizeDecimals: number): LaneResult {
  const equityGrid: EquityPoint[] = lane.equityGrid.map((point, index) => {
    const position = BigInt(point.positionAtoms);
    const mark = position === 0n ? null : (valuation.points[index - 1]?.observation ?? null);
    const value = position === 0n ? 0n : mark ? btcMarkedValueMicros(position, sizeDecimals, units(mark.price, 8), 8) : null;
    return { ...point, indicativeBidEquityMicros: point.equityMicros, indicativeBidPublicationMs: point.markPublicationMs,
      venueMark: mark, markStatus: position === 0n ? 'flat' : mark ? 'observed-within-freshness' : 'unknown',
      markPublicationMs: mark?.publicationMs ?? null, equityMicros: value === null ? null : (BigInt(point.cashMicros) + value).toString() };
  });
  const last = equityGrid.at(-1)!;
  return { ...lane, equityGrid, terminal: { ...lane.terminal, scoringEquityMicros: last.equityMicros, scoringMark: last.venueMark ?? null } };
}

// ---------- identity ----------
export const canonicalEvaluatorJson = (value: unknown): string => JSON.stringify(value, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
export const evaluatorDigest = (value: unknown) => createHash('sha256').update(canonicalEvaluatorJson(value)).digest('hex');

/** Deterministic evaluation of the draft breakout and two baselines on identical inputs. Throws on any unqualified input. */
export function evaluateBtcExecution(raw: EvaluatorInput) {
  const input: EvaluatorInput = structuredClone(raw);
  const v = validate(input);
  const valuation = input.valuation === undefined ? null : validateBtcVenueMarkGrid(input.valuation, input.window, input.config.maxQuoteAgeMs);
  const decisions: Decision[] = v.signals.map(s => ({ t: s.openTime + HOUR, action: s.action, target: s.target }));
  const strategy = runLane(decisions, v, input);
  const hourly: Decision[] = [];
  const firstEligible = v.signals.find(signal => signal.entryLevel !== null);
  const scoringStartMs = firstEligible && firstEligible.openTime + HOUR < input.window.toMs ? firstEligible.openTime + HOUR : null;
  if (scoringStartMs !== null) {
    for (let t = scoringStartMs; t < input.window.toMs; t += HOUR) hourly.push({ t, action: 'benchmark-long', target: 'long' });
  }
  const fundedLong = runLane(hourly, v, input);
  const body = {
    version: valuation ? BTC_VENUE_MARK_EVALUATOR_VERSION : BTC_EXECUTION_EVALUATOR_VERSION, purpose: 'research-evaluation-core-not-economic-evidence',
    identity: BTC_IDENTITY, market: input.market, window: input.window, scoringStartMs, config: input.config,
    policies: valuation ? { ...POLICIES, marks: 'Causal Lighter venue mark grid, with open equity unknown when the point has no admissible observation.' } : POLICIES,
    rule: { id: BTC_HOURLY_BREAKOUT.id, version: BTC_HOURLY_BREAKOUT.version },
    inputs: { hoursSha256: evaluatorDigest(input.hours), observationsSha256: evaluatorDigest(input.observations), observations: input.observations.length,
      ...(valuation && { valuation: { policy: BTC_VENUE_MARK_POLICY, sha256: evaluatorDigest(valuation) } }),
      funding: { sourceDigest: v.funding.coverage.sourceDigest, status: v.funding.coverage.status, requiredHours: v.funding.coverage.requiredHours.length,
        independentlyCorroborated: false, venueValidated: false } },
    strategy: valuation ? revalueLane(strategy, valuation, input.market.sizeDecimals) : strategy,
    baselines: { flat: { cashMicros: v.capital.toString(), positionAtoms: '0', equityGrid: flatGrid(input, v.capital) },
      fundedLong: valuation ? revalueLane(fundedLong, valuation, input.market.sizeDecimals) : fundedLong },
    caveats: [
      'Inputs are inert research fixtures or converted captures; this core does not verify their provenance.',
      'Funding inputs are public history. Fee settlement uses the declared modeled rate, rounded up per order in quote micros.',
      'Open positions are not closed; no terminal fill is assumed.',
      'No statistics, benchmark comparison verdict or economic claim is produced here.',
      valuation ? 'Scoring equity uses the causal venue mark. Best-bid equity is a diagnostic. Funding at toMs is excluded.' :
        'Equity points are cash plus best-bid repricing of open exposure, or null when no valid mark exists; they are not executable values. Funding at toMs is excluded.',
    ],
  };
  return { ...body, resultSha256: evaluatorDigest(body) };
}
