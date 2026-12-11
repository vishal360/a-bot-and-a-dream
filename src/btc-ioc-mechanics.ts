/** Same-capture, fixed-order mechanics. This module cannot submit orders. */
import { LighterBook } from './lighter-book';
import { replayCapture, type ReplayCapture } from './lighter-evidence';
import { matchIOC, units } from './paper-math';
import { researchHash, researchJson } from './research-lab';

export const btcIocMechanicsPolicy = Object.freeze({
  decisionOffsetsMs: [5000, 10000, 20000, 30000, 40000, 50000] as const,
  delayMs: 300, deadlineMs: 2500, maxPublicationAgeMs: 1500,
  sizeLots: [500, 1500, 10000] as const, topLevels: 8, collarBps: 50, feeBps: 0,
});

type Side = 'buy' | 'sell';
type Level = { priceTicks: number; lots: number };
type Book = { receiptMs: number; publicationMs: number; nonce: number; sequence: number; bids: Level[]; asks: Level[] };
type Probe = { id: string; side: Side; lots: number; collarTicks: number; book: Book };
type Prepared = { frameCount: number; captureStateSha256: string; missingOffsetsMs: number[]; native: Probe[]; replay: Probe[] };
const sides: Side[] = ['buy', 'sell'];
const p = btcIocMechanicsPolicy;

function observed(raw: ReturnType<LighterBook['view']>, receiptMs: number, sequence: number): Book {
  if (raw.status !== 'healthy' || raw.nonce === null || raw.publicationTimeMs === null || !raw.bids.length || !raw.asks.length) throw new Error('Fixed IOC observation lacks a fresh, rooted book');
  const levels = (rows: typeof raw.bids) => rows.map(row => ({ priceTicks: Number(units(row.price, 1)), lots: Number(units(row.quantity, 5)) }));
  return { receiptMs, sequence, publicationMs: raw.publicationTimeMs, nonce: raw.nonce, bids: levels(raw.bids), asks: levels(raw.asks) };
}

function probe(book: Book, offset: number, side: Side, lots: number): Probe {
  const best = (side === 'buy' ? book.asks : book.bids)[0].priceTicks;
  const distance = Number(BigInt(best) * BigInt(p.collarBps) / 10_000n);
  return { id: `${offset}-${side}-${lots}`, side, lots, collarTicks: side === 'buy' ? best + distance : best - distance, book };
}

export function prepareBtcIocMechanics(capture: ReplayCapture): Prepared {
  const { manifest, frames } = capture, [market] = manifest.markets;
  if (manifest.state !== 'closed' || manifest.markets.length !== 1 || market.symbol !== 'BTC' || market.market_id !== 1 ||
      market.supported_price_decimals !== 1 || market.supported_size_decimals !== 5 || !Number.isSafeInteger(manifest.startedMs)) {
    throw new Error('Expected a closed Lighter BTC market 1 capture with fixed precision');
  }
  const full = replayCapture(capture);
  if (!full.snapshotRooted || !full.statsCovered || full.books[0].status !== 'healthy') throw new Error('Capture did not replay to a rooted, healthy state');
  const nativeBook = new LighterBook(market, manifest.staleMs);
  const native: Probe[] = [], replay: Probe[] = [], remaining = new Set<number>(p.decisionOffsetsMs);
  let lastReceipt = manifest.startedMs;
  for (const entry of frames) {
    if (entry.clock.wall < lastReceipt) throw new Error('Capture wall receipt times regress inside the fixed schedule');
    lastReceipt = entry.clock.wall;
    const frame = JSON.parse(entry.raw);
    if (frame.type !== 'subscribed/order_book' && frame.type !== 'update/order_book') continue;
    nativeBook.apply(frame, entry.clock);
    const age = entry.clock.wall - frame.timestamp;
    if (age < 0 || age > p.maxPublicationAgeMs) continue;
    for (const offset of remaining) {
      const decisionMs = manifest.startedMs + offset;
      if (entry.clock.wall < decisionMs + p.delayMs || entry.clock.wall >= decisionMs + p.deadlineMs || frame.timestamp <= decisionMs) continue;
      const nativeState = observed(nativeBook.view(entry.clock, p.topLevels), entry.clock.wall, entry.sequence);
      const prefix = frames.slice(0, entry.sequence);
      const clipped = { manifest: { ...manifest, frames: prefix.length, endedMs: entry.clock.wall,
        bytes: prefix.reduce((total, event) => total + Buffer.byteLength(event.raw), 0) }, frames: prefix };
      // ReplayCapture's digest is the byte hash of its insertion-ordered JSON wire payload.
      const prefixResult = replayCapture({ ...clipped, sha256: new Bun.CryptoHasher('sha256').update(JSON.stringify(clipped)).digest('hex') });
      const replayState = observed(prefixResult.books[0], entry.clock.wall, entry.sequence);
      for (const side of sides) for (const lots of p.sizeLots) {
        native.push(probe(nativeState, offset, side, lots));
        replay.push(probe(replayState, offset, side, lots));
      }
      remaining.delete(offset);
    }
  }
  return { frameCount: frames.length, captureStateSha256: full.stateSha256, missingOffsetsMs: [...remaining], native, replay };
}

export function nautilusBtcIocRequests(prepared: Prepared) {
  return { schema: 'algory-btc-ioc-mechanics-worker-v1', probes: prepared.replay };
}

function terminalMatch(order: Probe) {
  const levels = order.side === 'buy' ? order.book.asks : order.book.bids;
  const fill = matchIOC(order.side, order.lots / 100_000,
    levels.map(row => ({ price: row.priceTicks / 10, quantity: row.lots / 100_000 })), 5, 1, p.feeBps);
  const filledLots = Number(units(fill.filled, 5)), canceledLots = Number(units(fill.canceled, 5));
  if (filledLots + canceledLots !== order.lots) throw new Error('Terminal IOC lots do not conserve the fixed request');
  const eventNs = (BigInt(order.book.receiptMs) * 1_000_000n).toString();
  const fills = fill.executions.map(row => ({ priceTicks: Number(units(row.price, 1)), lots: Number(units(row.quantity, 5)), eventNs }));
  return { status: canceledLots === 0 ? 'FILLED' : 'CANCELED', filledLots, canceledLots, positionLots: order.side === 'buy' ? filledLots : -filledLots,
    quoteMicros: fill.quoteMicros, feeMicros: fill.feeMicros, fills };
}
type Match = ReturnType<typeof terminalMatch>;
const validUnsigned = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;

function nautilusMatch(raw: unknown, request: Probe) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Nautilus order result');
  const row = raw as Record<string, unknown>;
  if (row.id !== request.id || typeof row.status !== 'string' || !/^[A-Z_]{1,25}$/.test(row.status) ||
      !validUnsigned(row.filledLots, request.lots) || typeof row.positionLots !== 'number' || !Number.isSafeInteger(row.positionLots) ||
      Math.abs(row.positionLots) > request.lots || !Array.isArray(row.fills) || row.fills.length > 32) throw new Error('Nautilus order does not match the fixed request');
  const eventNs = (BigInt(request.book.receiptMs) * 1_000_000n).toString();
  let quote = 0n, fees = 0n, lots = 0, receiptTimeAgrees = true;
  const fills = row.fills.map((fill: unknown) => {
    if (!fill || typeof fill !== 'object' || Array.isArray(fill)) throw new Error('Invalid Nautilus fill row');
    const item = fill as Record<string, unknown>;
    if (!validUnsigned(item.priceTicks, Number.MAX_SAFE_INTEGER) || !item.priceTicks || !validUnsigned(item.lots, request.lots) || !item.lots ||
        typeof item.feeMicros !== 'string' || !/^\d{1,17}$/.test(item.feeMicros) || typeof item.eventNs !== 'string' ||
        !/^\d{1,20}$/.test(item.eventNs) || typeof item.receivedNs !== 'string' || !/^\d{1,20}$/.test(item.receivedNs)) throw new Error('Invalid Nautilus fill economics');
    lots += item.lots;
    quote += BigInt(item.priceTicks) * BigInt(item.lots);
    fees += BigInt(item.feeMicros);
    receiptTimeAgrees &&= item.eventNs === eventNs && item.receivedNs === eventNs;
    return { priceTicks: item.priceTicks, lots: item.lots, eventNs: item.eventNs };
  });
  if (lots !== row.filledLots) throw new Error('Nautilus fill events do not conserve reported lots');
  return { status: row.status, filledLots: row.filledLots, canceledLots: request.lots - row.filledLots, positionLots: row.positionLots,
    quoteMicros: quote.toString(), feeMicros: fees.toString(), fills, receiptTimeAgrees };
}

function firstDifference(native: Probe, replay: Probe, direct: Match, replayed: Match, other: ReturnType<typeof nautilusMatch>) {
  if (researchJson(native) !== researchJson(replay) || researchJson(direct) !== researchJson(replayed)) return 'capture-replay';
  if (other.status !== direct.status) return 'status';
  if (!other.receiptTimeAgrees) return 'receipt-time';
  if (other.filledLots !== direct.filledLots || other.canceledLots !== direct.canceledLots) return 'quantity';
  if (researchJson(other.fills) !== researchJson(direct.fills)) return 'fill-levels';
  if (other.quoteMicros !== direct.quoteMicros || other.feeMicros !== direct.feeMicros) return 'settlement';
  if (other.positionLots !== direct.positionLots) return 'position';
  return null;
}

export function compareBtcIocMechanics(prepared: Prepared, response: unknown) {
  const result = response as { schema?: unknown; engine?: unknown; rows?: unknown } | null;
  if (!result || result.schema !== 'algory-btc-ioc-mechanics-nautilus-v1' || result.engine !== '2.0.0rc9' ||
      !Array.isArray(result.rows) || result.rows.length !== prepared.replay.length) throw new Error('Nautilus response inventory differs from the fixed schedule');
  const engineRows = result.rows;
  const rows = prepared.replay.map((order, index) => {
    const source = prepared.native[index], direct = terminalMatch(source), replayed = terminalMatch(order), nautilus = nautilusMatch(engineRows[index], order);
    return { id: order.id, side: order.side, requestedLots: order.lots, receiptMs: order.book.receiptMs, publicationMs: order.book.publicationMs,
      captureSequence: order.book.sequence, bookSha256: researchHash(order.book), direct, replayed, nautilus,
      firstDivergence: firstDifference(source, order, direct, replayed, nautilus) };
  });
  const differences = rows.filter(row => row.firstDivergence !== null).length;
  return { verdict: prepared.missingOffsetsMs.length ? 'insufficient-coverage' : differences ? 'divergence' : 'mechanics-match',
    comparedOrders: rows.length, divergentOrders: differences, partialOrders: rows.filter(row => row.direct.canceledLots > 0).length, rows };
}
