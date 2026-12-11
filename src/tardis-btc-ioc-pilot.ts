/** Same-venue historical IOC diagnostics using a third-party receipt clock. */
import { LighterBook } from './lighter-book';
import { LIGHTER_STANDARD_IOC_TIER } from './lighter-fee-schedule';
import { matchIocWithFee } from './paper-fee-matching';
import { units } from './paper-math';
import { canonicalBytes, sha256Hex, strictJsonParse } from './paper-release-manifest';

export const TARDIS_SLICE_MAX_BYTES = 32 * 1024 * 1024;
const minute = 60_000, ticksPerMs = 10_000n, candleMs = 5 * minute;
const policy = Object.freeze({
  identity: Object.freeze({ exchange: 'lighter', marketId: 1, symbol: 'BTC' }),
  timingSource: 'tardis-capture-location', priceDecimals: 1, sizeDecimals: 5,
  decisionCadenceMs: 15_000, maxCoverageGapMs: 5000, maxQuoteAgeMs: 1500, deadlineAfterDecisionMs: 2500,
  levels: 8, latencyMs: Object.freeze([LIGHTER_STANDARD_IOC_TIER.venueTakerDelayMs, 700, 1500]),
  orderQuantities: Object.freeze(['0.005', '0.015', '0.100']), sides: Object.freeze(['buy', 'sell'] as const),
  feeBps: LIGHTER_STANDARD_IOC_TIER.takerBps,
} as const);

type Source = { line: number; nonce: number; receivedAt: string; publishedMs: number };
type Reference = Source & { bid: number; ask: number };
type Fill = {
  side: typeof policy.sides[number]; requested: string; status: 'filled' | 'partial' | 'no-depth';
  filledAtoms: string; quoteMicros: string; feeMicros: string; costVsMidMilliBps: number | null; costVsCandleMilliBps: number | null;
};
type Decision = { timeMs: number; reference: Reference | null; candleOpen: number | null;
  scenarios: { delayMs: number; source: Source | null; fills: Fill[] }[] };
type Candle = { openTime: number; closeTime: number; open: number };

function receiptTicks(value: string) {
  const parsed = value.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z$/);
  if (!parsed) throw new Error('Invalid Tardis UTC receipt');
  const second = Date.parse(`${parsed[1]}Z`);
  if (!Number.isSafeInteger(second) || second < 0 || new Date(second).toISOString().slice(0, 19) !== parsed[1]) {
    throw new Error('Invalid Tardis UTC receipt');
  }
  return BigInt(second) * ticksPerMs + BigInt((parsed[2] ?? '').padEnd(7, '0'));
}

function milliBps(quote: bigint, filled: bigint, twiceBenchmarkPrice: bigint, side: Fill['side']) {
  const expected = filled * twiceBenchmarkPrice * 1_000_000n;
  const actual = quote * 2n * 10n ** BigInt(policy.sizeDecimals + 8);
  const scaled = (side === 'buy' ? actual - expected : expected - actual) * 10_000_000n;
  return Number(scaled < 0n ? -((-scaled + expected / 2n) / expected) : (scaled + expected / 2n) / expected);
}

function quoteProbes(reference: Reference, candleOpen: number | null, book: ReturnType<LighterBook['view']>): Fill[] {
  const mid = units(reference.bid, 8) + units(reference.ask, 8);
  const mark = candleOpen === null ? null : 2n * units(candleOpen, 8);
  return policy.sides.flatMap(side => policy.orderQuantities.map(requested => {
    let match: ReturnType<typeof matchIocWithFee>;
    try {
      match = matchIocWithFee(side, Number(requested), side === 'buy' ? book.asks : book.bids, policy.sizeDecimals, policy.priceDecimals, policy.feeBps);
    } catch (error) {
      if ((error as Error).message !== 'No executable depth') throw error;
      return { side, requested, status: 'no-depth' as const, filledAtoms: '0', quoteMicros: '0', feeMicros: '0',
        costVsMidMilliBps: null, costVsCandleMilliBps: null };
    }
    const filled = units(match.filled, policy.sizeDecimals), quote = BigInt(match.quoteMicros);
    const status = filled === units(requested, policy.sizeDecimals) ? 'filled' as const : 'partial' as const;
    const cash = quote + (side === 'buy' ? 1n : -1n) * BigInt(match.feeMicros);
    return { side, requested, status, filledAtoms: filled.toString(), quoteMicros: match.quoteMicros, feeMicros: match.feeMicros,
      costVsMidMilliBps: milliBps(cash, filled, mid, side),
      costVsCandleMilliBps: mark === null ? null : milliBps(cash, filled, mark, side) };
  }));
}

function candleOpens(raw: Uint8Array, from: number, to: number) {
  if (raw.byteLength > 32 * 1024 * 1024) throw new Error('Oversized candle input');
  const rows = strictJsonParse(raw) as Candle[];
  if (!Array.isArray(rows)) throw new Error('Expected completed Lighter candles');
  const selected = rows.filter(row => row.openTime >= from && row.openTime + candleMs <= to);
  const expected = Math.floor((to - from) / candleMs);
  if (selected.length !== expected || selected.some((row, i) => row.openTime !== from + i * candleMs ||
      row.closeTime !== row.openTime + candleMs - 1 || typeof row.open !== 'number' || units(row.open, 8) <= 0n)) {
    throw new Error('Missing or invalid pinned Lighter candle open');
  }
  return new Map(selected.map(row => [row.openTime, row.open]));
}

function summarize(decisions: Decision[]) {
  return policy.latencyMs.flatMap((delayMs, index) => policy.sides.flatMap(side => policy.orderQuantities.map(requested => {
    const matched = decisions.flatMap(decision => decision.scenarios[index].fills.filter(fill => fill.side === side && fill.requested === requested));
    const costs = matched.flatMap(fill => fill.costVsMidMilliBps === null ? [] : [fill.costVsMidMilliBps]).sort((a, b) => a - b);
    const percentile = (p: number) => costs.length ? costs[Math.ceil(costs.length * p) - 1] : null;
    return { delayMs, side, requested, decisions: decisions.length, unavailable: decisions.length - matched.length,
      filled: matched.filter(fill => fill.status === 'filled').length, partial: matched.filter(fill => fill.status === 'partial').length,
      noDepth: matched.filter(fill => fill.status === 'no-depth').length, medianCostMilliBps: percentile(0.5), p95CostMilliBps: percentile(0.95) };
  })));
}

export function replayTardisBtcIoc(input: {
  from: number; to: number; bookBytes: Uint8Array; bookSha256: string; candleBytes: Uint8Array; candleSha256: string;
}) {
  const { from, to } = input;
  if (!Number.isSafeInteger(from) || from < 0 || from % candleMs || !Number.isSafeInteger(to) || to % minute ||
      to - from < minute || to - from > 10 * minute || !input.bookBytes.byteLength || input.bookBytes.byteLength > TARDIS_SLICE_MAX_BYTES) {
    throw new Error('Invalid historical pilot bounds');
  }
  // Hash private byte copies before parsing. Keep them separate from the live recorder's evidence.
  const raw = Uint8Array.from(input.bookBytes), candleBytes = Uint8Array.from(input.candleBytes);
  if (sha256Hex(raw) !== input.bookSha256 || sha256Hex(candleBytes) !== input.candleSha256) throw new Error('Historical inputs differ from their independent pins');
  const opens = candleOpens(candleBytes, from, to);
  const book = new LighterBook({ market_id: 1, symbol: 'BTC', supported_price_decimals: policy.priceDecimals,
    supported_size_decimals: policy.sizeDecimals }, policy.maxCoverageGapMs);
  const fromTicks = BigInt(from) * ticksPerMs, toTicks = BigInt(to) * ticksPerMs;
  const coverageGap = BigInt(policy.maxCoverageGapMs) * ticksPerMs, fresh = BigInt(policy.maxQuoteAgeMs) * ticksPerMs;
  const clock = (wall: number) => ({ wall, mono: wall - from });
  const initial = new TextDecoder('utf-8', { fatal: true }).decode(raw).split(/\r?\n/);
  if (initial.at(-1) === '') initial.pop();
  if (!initial.length || initial.length > 60_000) throw new Error('Tardis frame count outside pilot bound');
  const decisions: Decision[] = [];
  let nextDecision = from + policy.decisionCadenceMs;
  let previousTicks = fromTicks, previous: Source | null = null, first: Source | null = null, largestGap = 0n;
  let active: Decision | undefined;
  for (const [i, line] of initial.entries()) {
    if (!line) throw new Error(`Tardis disconnect marker at line ${i + 1}`);
    const split = line.indexOf(' ');
    if (split < 1) throw new Error(`Malformed Tardis frame at line ${i + 1}`);
    const receivedAt = line.slice(0, split), ticks = receiptTicks(receivedAt);
    if (ticks < previousTicks || ticks >= toTicks || ticks - previousTicks > coverageGap) throw new Error(`Tardis receipt gap, regression or out-of-window frame at line ${i + 1}`);
    if (ticks - previousTicks > largestGap) largestGap = ticks - previousTicks;
    const wall = Number(ticks / ticksPerMs);
    while (nextDecision < to && BigInt(nextDecision) * ticksPerMs <= ticks) {
      const view = book.view(clock(nextDecision), 1);
      const reference = previous && view.nonce !== null && BigInt(nextDecision - previous.publishedMs) * ticksPerMs <= fresh
        ? { ...previous, bid: view.bids[0].price, ask: view.asks[0].price } : null;
      active = { timeMs: nextDecision, reference, candleOpen: opens.get(nextDecision) ?? null,
        scenarios: policy.latencyMs.map(delayMs => ({ delayMs, source: null, fills: [] })) };
      decisions.push(active);
      nextDecision += policy.decisionCadenceMs;
    }
    const message = JSON.parse(line.slice(split + 1));
    if ((i === 0) !== (message?.type === 'subscribed/order_book')) throw new Error(`Tardis snapshot root or reconnect mismatch at line ${i + 1}`);
    if (!Number.isSafeInteger(message.timestamp) || message.timestamp > wall) throw new Error(`Tardis publication exceeds receipt or is invalid at line ${i + 1}`);
    try { book.apply(message, clock(wall)); }
    catch (error) { throw new Error(`Tardis replay refused at line ${i + 1}: ${(error as Error).message}`); }
    const source = { line: i + 1, nonce: message.order_book.nonce as number, receivedAt, publishedMs: message.timestamp as number };
    if (!first) first = source;
    previous = source; previousTicks = ticks;
    if (!active?.reference || source.publishedMs <= active.timeMs || ticks >= BigInt(active.timeMs + policy.deadlineAfterDecisionMs) * ticksPerMs ||
        ticks - BigInt(source.publishedMs) * ticksPerMs > fresh) continue;
    for (const scenario of active.scenarios) {
      if (!scenario.source && ticks >= BigInt(active.timeMs + scenario.delayMs) * ticksPerMs) {
        scenario.source = source;
        scenario.fills = quoteProbes(active.reference, active.candleOpen, book.view(clock(wall), policy.levels));
      }
    }
  }
  if (toTicks - previousTicks > coverageGap) throw new Error('Tardis slice has an unobserved closing interval');
  if (toTicks - previousTicks > largestGap) largestGap = toTicks - previousTicks;
  const report = { schema: 'algory-tardis-btc-ioc-pilot-v1', policy, from, to,
    bookSha256: input.bookSha256, candleSha256: input.candleSha256, snapshots: 1, frames: initial.length, first, last: previous,
    maximumGap100ns: largestGap.toString(), decisions, summaries: summarize(decisions),
    scope: { developmentOnly: true, isolatedHypotheticalIocs: true, strategyReturnsScored: false,
      actualFillsObserved: false, executionCoverageQualified: false, settlementVerified: false },
  };
  return { ...report, reportSha256: sha256Hex(canonicalBytes(report)) };
}
