import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateBtcExecution, type BookObservation, type EvaluatorInput, type TraceEvent } from '../src/btc-execution-evaluator';
import { replayFundingDigest, type FundingHistoryInput } from '../src/replay-funding';
import type { Kline } from '../src/backtest-klines';

const H = 3_600_000, T0 = Date.UTC(2026, 10, 1);
const hour = (i: number, close: number): Kline => ({ openTime: T0 + i * H, open: close, high: close + 1, low: close - 1, close, volume: 1, closeTime: T0 + i * H + H - 1 });
/** 24 flat warmup hours at 100, then a breakout close at 102: signal-long at decision T0 + 25h. */
const breakoutHours = (extra: number[] = []) => [...Array(24).fill(100), 102, ...extra].map((c, i) => hour(i, c));
const decisionOf = (barIndex: number) => T0 + (barIndex + 1) * H;
function funding(fromMs: number, toMs: number, value = '0.50000000', direction: 'long' | 'short' = 'long'): FundingHistoryInput {
  const rows = []; for (let t = fromMs / 1000; t <= toMs / 1000 - 3600; t += 3600) rows.push({ timestamp: t, value, direction });
  const body = { version: 1 as const, market: { marketId: 1, symbol: 'BTC' }, resolution: '1h' as const, from: fromMs / 1000, to: (toMs - H) / 1000,
    observedAt: toMs / 1000, source: 'https://mainnet.zklighter.elliot.ai/api/v1/fundings', rows };
  return { ...body, sourceDigest: replayFundingDigest(body) };
}
let seq = 0;
const obs = (receivedMs: number, asks: [string, string][] = [['100010.0', '1.00000']], bids: [string, string][] = [['100000.0', '1.00000']], publicationMs = receivedMs - 100): BookObservation =>
  ({ seq: ++seq, receivedMs, publicationMs, bids: bids.map(([price, size]) => ({ price, size })), asks: asks.map(([price, size]) => ({ price, size })) });
const reference = (decisionMs: number) => obs(decisionMs - 250);
function base(over: Partial<EvaluatorInput> = {}, config: Partial<EvaluatorInput['config']> = {}): EvaluatorInput {
  const fromMs = T0, toMs = T0 + 30 * H;
  return { identity: { venue: 'lighter', symbol: 'BTC', marketId: 1 }, market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.00100', minQuoteAmount: '10' },
    window: { fromMs, toMs }, hours: breakoutHours(), observations: [], funding: funding(fromMs, toMs),
    config: { capital: '10000', orderQuantity: '0.01000', feeBps: 2, latencyMs: 300, maxQuoteAgeMs: 2000, adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 600_000, maxAttemptsPerIntent: 3, ...config }, ...over };
}
const of = <K extends TraceEvent['kind']>(events: TraceEvent[], kind: K) => events.filter(e => e.kind === kind) as Extract<TraceEvent, { kind: K }>[];

test('refuses unqualified inputs: identity, fee precision or bounds, order, crossing and short coverage', () => {
  const bad: [EvaluatorInput, string][] = [
    [base({ identity: { venue: 'lighter', symbol: 'ETH', marketId: 0 } }), 'identity'],
    [base({}, { feeBps: 2.801 }), 'two decimal places'],
    [base({}, { feeBps: NaN }), 'feeBps'],
    [base({}, { feeBps: 101 }), '0..100'],
    [base({}, { latencyMs: 60_001 }), 'latencyMs'],
    [base({}, { attemptWindowMs: 300 }), 'attemptWindowMs'],
    [base({}, { adverseCapBps: 51 }), 'adverseCapBps'],
    [base({}, { orderQuantity: '0.00050' }), 'below minBaseAmount'],
    [base({}, { orderQuantity: '0.000001' }), 'orderQuantity'],
    [base({ window: { fromMs: T0 + 1, toMs: T0 + 30 * H } }), 'hour-aligned'],
    [base({ window: { fromMs: T0, toMs: T0 + 751 * H } }), '750 hours'],
    [base({ hours: breakoutHours([102, 102, 102, 102, 102, 102]) }), 'inside the window'],
    [base({ funding: undefined as any }), 'funding history is required'],
    [base({ funding: { ...funding(T0, T0 + 30 * H), rows: funding(T0, T0 + 30 * H).rows.slice(1) } }), 'funding'],
    [base({ funding: funding(T0 + H, T0 + 30 * H) }), 'funding'],
    [base({ observations: [obs(T0 + 26 * H), { ...obs(T0 + 27 * H), seq: 1 }] }), 'strictly increase'],
    [base({ observations: [obs(T0 + 27 * H), obs(T0 + 26 * H)] }), 'strictly increase'],
    [base({ observations: [obs(T0 + 26 * H, [['100000.0', '1.00000']], [['100000.0', '1.00000']])] }), 'crossed'],
    [base({ observations: [obs(T0 + 26 * H, [['100010.05', '1.00000']])] }), 'precision'],
    [base({ observations: [obs(T0 + 26 * H, [['100020.0', '1.00000'], ['100010.0', '1.00000']])] }), 'ascending'],
    [base({ observations: [obs(T0 + 31 * H)] }), 'outside the window'],
  ];
  for (const [input, message] of bad) expect(() => evaluateBtcExecution(input)).toThrow(message);
});

test('BTC evaluator applies Standard and fractional published taker fees to exact fills', () => {
  const d = decisionOf(24);
  for (const [rate, feeMicros] of [[0, '0'], [0.5, '50005'], [2.8, '280028']] as const) {
    const report = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 500)] }, { feeBps: rate }));
    const [attempt] = of(report.strategy.events, 'attempt');
    expect(attempt).toMatchObject({ outcome: 'filled', quoteMicros: '1000100000', feeMicros });
    expect(report.config.feeBps).toBe(rate);
  }
});

test('no lookahead and explicit tie policy: only books published after the decision and received after decision + latency are used', () => {
  const d = decisionOf(24);
  const run = (observations: BookObservation[], latencyMs = 300) => evaluateBtcExecution(base({ observations }, { latencyMs })).strategy;
  // Received before the decision, received within latency, and published exactly at the decision: none used.
  const early = run([obs(d - 1000, undefined, undefined, d - 1100), obs(d + 200, undefined, undefined, d + 100), obs(d + 400, undefined, undefined, d)]);
  expect(of(early.events, 'attempt')).toHaveLength(0);
  expect(of(early.events, 'skip').map(s => s.reason)).toEqual(['not-after-decision']);
  expect(early.terminal.positionAtoms).toBe('0');
  // Zero latency: a book received at the decision instant is still not eligible.
  const zero = run([reference(d), obs(d, undefined, undefined, d), obs(d + 50, undefined, undefined, d + 10)], 0);
  expect(of(zero.events, 'skip')[0]).toMatchObject({ t: d, reason: 'not-after-decision' });
  expect(of(zero.events, 'attempt')[0]).toMatchObject({ t: d + 50, outcome: 'filled', filledAtoms: '1000' });
  // Prefix invariance: books after the fill do not change earlier events.
  const books = [reference(d), obs(d + 400), obs(d + 2 * H)], full = run(books), prefix = run(books.slice(0, 2));
  const cut = prefix.events.findIndex(e => e.kind === 'intent-end') + 1;
  expect(cut).toBeGreaterThan(0);
  expect(full.events.slice(0, cut)).toEqual(prefix.events.slice(0, cut));
});

test('a partial entry retains exposure and later intents reuse only depth exceeding cumulative consumption', () => {
  const d = decisionOf(24);
  const r = evaluateBtcExecution(base({ hours: breakoutHours([103]), observations: [
    reference(d),
    obs(d + 400, [['100010.0', '0.00600']]),           // partial 0.006
    obs(d + 800, [['100010.0', '0.00600']]),           // still cooling down
    obs(d + 1400, [['100010.0', '0.00600']]),          // second reservation
    obs(d + 1800, [['100010.0', '0.00600']]),          // same level, already consumed: no eligible depth
    reference(d + H),
    obs(d + H + 400, [['100010.0', '0.00600']]),       // the next intent cannot reuse the consumed 0.006
    obs(d + H + 1400, [['100010.0', '0.00600']]),      // retry reservation at the same tick
    obs(d + H + 1800, [['100010.0', '0.01000']]),      // cumulative available depth increases by 0.004
  ] })).strategy;
  const attempts = of(r.events, 'attempt');
  expect(attempts.map(a => [a.outcome, a.filledAtoms])).toEqual([['partial', '600'], ['no-eligible-depth', '0'], ['no-eligible-depth', '0'], ['filled', '400']]);
  expect(of(r.events, 'reservation').slice(0, 2).map(r => r.t)).toEqual([d, d + 1400]);
  expect(of(r.events, 'decision').find(e => e.t === d + H)).toMatchObject({ positionAtoms: '600', intent: { side: 'buy', atoms: '400' } });
  expect(attempts[0].quoteMicros).toBe('600060000'); // 0.006 * 100010.0 USDC
  expect(attempts[0].feeMicros).toBe('120012');      // 2 bps, rounded up
  expect(r.terminal.positionAtoms).toBe('1000');
});

test('a consumed ask reopens only after a causal opposite quote and a newer revisit', () => {
  const d = decisionOf(24), atOld = [['100010.0', '0.00600']] as [string, string][];
  const higher = [['100030.0', '0.00100']] as [string, string][];
  const crossed = [['100010.0', '1.00000']] as [string, string][];
  const confirmed = obs(d + 5400, higher, crossed);
  const lane = evaluateBtcExecution(base({ observations: [
    { ...reference(d), seq: 0 },
    { ...obs(d + 400, atOld), seq: 1 },
    { ...obs(d + 1400, higher), seq: 2 },                 // missing ask without an opposite crossing
    { ...obs(d + 1800, atOld), seq: 3 },                  // still consumed
    { ...obs(d + 3100, higher, crossed, d + 950), seq: 4 }, // stale crossing
    { ...confirmed, seq: 5 },                             // confirmed crossing
    { ...obs(d + 5800, atOld, undefined, confirmed.publicationMs), seq: 6 }, // older than submission
    { ...obs(d + 5900, atOld), seq: 7 },
  ] }, { maxAttemptsPerIntent: 10 })).strategy;
  expect(of(lane.events, 'liquidity-release')).toEqual([{ kind: 'liquidity-release', t: d + 5400, seq: 5, side: 'buy', price: '100010.0', atoms: '600' }]);
  expect(of(lane.events, 'attempt').find(x => x.seq === 3)?.outcome).toBe('no-eligible-depth');
  expect(of(lane.events, 'skip').find(x => x.seq === 6)?.reason).toBe('not-after-decision');
  expect(of(lane.events, 'attempt').at(-1)).toMatchObject({ seq: 7, outcome: 'filled', filledAtoms: '400' });
});

test('missed and stale quotes: retries only on later eligible books, bounded by attempts and deadline', () => {
  const d = decisionOf(24);
  const r = evaluateBtcExecution(base({ observations: [
    reference(d),
    obs(d + 2500, undefined, undefined, d + 100),           // published after the decision but 2.4 s old: stale
    obs(d + 2600, undefined, undefined, d + 2700),          // publication after receipt
    obs(d + 2800),                                          // first eligible book: one attempt
  ] })).strategy;
  expect(of(r.events, 'skip').map(s => s.reason)).toEqual(['stale', 'publication-after-receipt']);
  expect(of(r.events, 'attempt')).toHaveLength(1);
  const missed = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400, [['100010.0', '0.00100']]), obs(d + 1400, [['100010.0', '0.00100']]), obs(d + 1800, [['100010.0', '0.00100']]), obs(d + 2800, [['100020.0', '1.00000']])] },
    { maxAttemptsPerIntent: 2 })).strategy;
  expect(of(missed.events, 'attempt').map(a => a.outcome)).toEqual(['partial', 'no-eligible-depth']);
  expect(of(missed.events, 'intent-end')[0]).toMatchObject({ reason: 'attempt-limit', remainingAtoms: '900', attempts: 2 });
  const late = evaluateBtcExecution(base({ observations: [obs(d + 600_001)] })).strategy;
  expect(of(late.events, 'attempt')).toHaveLength(0);
  expect(of(late.events, 'intent-end')[0]).toMatchObject({ reason: 'deadline', t: d + 600_000, remainingAtoms: '1000' });
  expect(late.terminal.positionAtoms).toBe('0');
});

test('depth cap and insufficient cash refuse fills without inventing liquidity', () => {
  const d = decisionOf(24);
  const capped = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400, [['100010.0', '0.00500'], ['100200.0', '1.00000']])] }, { adverseCapBps: 10, maxAttemptsPerIntent: 1 })).strategy;
  expect(of(capped.events, 'attempt')[0]).toMatchObject({ outcome: 'partial', filledAtoms: '500', executions: [{ price: '100010.0', atoms: '500' }] });
  const poor = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400)] }, { capital: '100' })).strategy;
  expect(of(poor.events, 'attempt')[0]).toMatchObject({ stage: 'admission', outcome: 'insufficient-cash', filledAtoms: '0' });
  expect(poor.terminal).toMatchObject({ positionAtoms: '0', cashMicros: '100000000' });
});

test('a delayed first quote starts a reservation and cannot satisfy its own latency', () => {
  const d = decisionOf(24), first = obs(d + 400), early = obs(d + 650), next = obs(d + 800);
  const lane = evaluateBtcExecution(base({ observations: [first, early, next] })).strategy;
  expect(of(lane.events, 'reservation')).toEqual([expect.objectContaining({ t: d + 400, seq: first.seq })]);
  expect(of(lane.events, 'attempt')).toEqual([expect.objectContaining({ t: d + 800, seq: next.seq, outcome: 'filled' })]);
});

test('funding settles on pre-fill inventory at equal timestamps, through bar gaps and across an attempted exit', () => {
  const d = decisionOf(24);
  // Bars 0..24 then a gap (bars 25-26 missing) and bar 27: the first bar after the gap signals flat.
  const hours = [...breakoutHours(), hour(27, 103)];
  const exitDecision = decisionOf(27);
  const r = evaluateBtcExecution(base({ hours, observations: [
    reference(d),
    obs(d + 400),                                                     // entry 0.01
    reference(exitDecision),
    obs(exitDecision, [['100010.0', '1.00000']], [['100000.0', '0.00400']], exitDecision + 0), // same ms as funding and decision: not eligible
    obs(exitDecision + 400, undefined, [['100000.0', '0.00400']]),    // partial exit 0.004
  ] })).strategy;
  const fund = of(r.events, 'funding');
  const at = (t: number) => fund.find(f => f.t === t)!;
  expect(at(d).positionAtoms).toBe('0');                 // settlement at the entry decision is before the fill
  expect(at(d + H).positionAtoms).toBe('1000');          // held through the next hour
  expect(at(d + 2 * H).positionAtoms).toBe('1000');      // gap hours still settle
  expect(at(exitDecision).positionAtoms).toBe('1000');   // same-timestamp settlement uses pre-exit inventory
  expect(at(exitDecision).paymentMicros).toBe('-5000');  // 0.01 BTC * 0.5 USDC, paid by longs
  expect(of(r.events, 'decision').find(e => e.t === exitDecision)).toMatchObject({ action: 'signal-flat', target: 'flat', intent: { side: 'sell', atoms: '1000' } });
  expect(of(r.events, 'attempt').at(-1)).toMatchObject({ side: 'sell', outcome: 'partial', filledAtoms: '400' });
  expect(at(exitDecision + H).positionAtoms).toBe('600'); // residual exposure keeps paying
  expect(r.terminal.positionAtoms).toBe('600');
});

test('baselines use the same window and fill model; open positions are reported without a terminal fill', () => {
  const d0 = decisionOf(0), d = decisionOf(24);
  const result = evaluateBtcExecution(base({ observations: [obs(d0 + 400), reference(d), obs(d + 400)] }));
  expect(result.baselines.flat).toMatchObject({ cashMicros: '10000000000', positionAtoms: '0' });
  expect(result.baselines.flat.equityGrid).toHaveLength(31);
  expect(result.baselines.flat.equityGrid.every(p => p.equityMicros === '10000000000')).toBe(true);
  const long = result.baselines.fundedLong;
  expect(of(long.events, 'attempt')[0]).toMatchObject({ t: d + 400, outcome: 'filled', filledAtoms: '1000' });
  expect(of(long.events, 'funding').filter(event => event.t <= d).every(event => event.paymentMicros === '0')).toBe(true);
  expect(of(long.events, 'decision').every(e => e.target === 'long')).toBe(true);
  expect(long.terminal).toMatchObject({ positionAtoms: '1000', markFreshness: 'unknown' });
  expect(Number(long.summary.fundingMicros)).toBeLessThan(0);
  // The last book is hours old at the window end: no valid mark, so no indicative value.
  expect(result.strategy.terminal).toMatchObject({ positionAtoms: '1000', markFreshness: 'unknown', indicativeBidValueMicros: null });
  expect(of(result.strategy.events, 'attempt')).toHaveLength(1);
  // Strategy and benchmark traces are separate objects.
  expect(result.strategy.events).not.toBe(long.events);
});

test('deterministic, non-mutating, and isolated from runtime paths', () => {
  const d = decisionOf(24), input = base({ observations: [reference(d), obs(d + 400), obs(d + 800)] }), copy = structuredClone(input);
  const a = evaluateBtcExecution(input), b = evaluateBtcExecution(input);
  expect(input).toEqual(copy);
  expect(a.resultSha256).toBe(b.resultSha256);
  expect(a.resultSha256).toMatch(/^[a-f0-9]{64}$/);
  const changed = evaluateBtcExecution({ ...input, config: { ...input.config, feeBps: 3 } });
  expect(changed.resultSha256).not.toBe(a.resultSha256);
  const source = readFileSync(resolve(import.meta.dir, '..', 'src', 'btc-execution-evaluator.ts'), 'utf8');
  for (const banned of ['fetch(', 'Date.now', 'performance', 'bun:sqlite', "from './store'", "from './paper'", 'WebSocket']) expect(source).not.toContain(banned);
});

// ---------- review regressions ----------

test('review 1: attempts log the pre-fill request, stop below the venue minimum, and the deadline is exclusive', () => {
  const d = decisionOf(24);
  const partial = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400, [['100010.0', '0.00600']]), obs(d + 1400), obs(d + 1800, [['100020.0', '1.00000']])] })).strategy;
  expect(of(partial.events, 'attempt').map(a => [a.requestedAtoms, a.filledAtoms])).toEqual([['1000', '600'], ['400', '400']]);
  const tiny = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400, [['100010.0', '0.00950']]), obs(d + 800, [['100020.0', '1.00000']])] })).strategy;
  expect(of(tiny.events, 'attempt')).toHaveLength(1);
  expect(of(tiny.events, 'intent-end')[0]).toMatchObject({ reason: 'below-minimum', remainingAtoms: '50', attempts: 1 });
  const edge = evaluateBtcExecution(base({ observations: [obs(d + 600_000), obs(d + 600_001)] })).strategy;
  expect(of(edge.events, 'attempt')).toHaveLength(0);
  expect(of(edge.events, 'intent-end')[0]).toMatchObject({ reason: 'deadline', t: d + 600_000 });
  const before = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 599_999)] })).strategy;
  expect(of(before.events, 'attempt')[0]).toMatchObject({ t: d + 599_999, outcome: 'filled' });
});

test('review 2: marks need publication <= receipt <= boundary and freshness at the boundary; otherwise unknown and null', () => {
  const d = decisionOf(24), g = d + H, toMs = T0 + 30 * H;
  const grid = (books: BookObservation[]) => evaluateBtcExecution(base({ observations: [{ ...reference(d), seq: 0 }, ...books] })).strategy.equityGrid;
  const point = (pts: ReturnType<typeof grid>, t: number) => pts.find(p => p.t === t)!;
  // Fresh book received exactly at the boundary is used, after the same-timestamp funding.
  const fresh = grid([obs(d + 400), obs(g, [['100010.0', '1.00000']], [['100005.0', '1.00000']], g - 100)]);
  expect(point(fresh, g)).toMatchObject({ positionAtoms: '1000', markStatus: 'observed-within-freshness', markBid: '100005.0', markPublicationMs: g - 100 });
  const at = point(fresh, g);
  expect(BigInt(at.equityMicros!) - BigInt(at.cashMicros)).toBe(1000050000n); // 0.01 * 100005.0
  // Received before the boundary but published too long before it.
  const old = grid([obs(d + 400), obs(g - 1000, undefined, undefined, g - 2500)]);
  expect(point(old, g)).toMatchObject({ markStatus: 'unknown', markBid: null, equityMicros: null });
  // Publication after receipt is never a mark, even when it is the latest book.
  const future = grid([obs(d + 400), obs(g - 1500, undefined, undefined, g - 1600), obs(g - 100, undefined, undefined, g)]);
  expect(point(future, g)).toMatchObject({ markStatus: 'observed-within-freshness', markPublicationMs: g - 1600 });
  // Terminal: no fresh book at toMs means unknown exposure value.
  const end = evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400), obs(toMs - 500, undefined, undefined, toMs - 600)] })).strategy;
  expect(end.terminal).toMatchObject({ markFreshness: 'observed-within-freshness', indicativeBidValueMicros: '1000000000' });
  expect(evaluateBtcExecution(base({ observations: [reference(d), obs(d + 400), obs(toMs - 500, undefined, undefined, toMs - 2600)] })).strategy.terminal)
    .toMatchObject({ markFreshness: 'unknown', indicativeBidValueMicros: null });
});

test('review 3: the funded benchmark respects delayed warmup without waiting for a buy signal', () => {
  const hours = Array(25).fill(100).map((c, i) => hour(i + 3, c)), first = T0 + 28 * H;
  const r = evaluateBtcExecution(base({ hours, observations: [obs(T0 + 200), reference(first),
    obs(first + 400, [['100010.0', '0.00600']]), reference(first + H), obs(first + H + 400, [['100020.0', '0.00400']])] }));
  const long = r.baselines.fundedLong;
  expect(of(long.events, 'decision')[0]).toMatchObject({ t: first, action: 'benchmark-long', intent: { side: 'buy', atoms: '1000' } });
  expect(of(long.events, 'attempt').map(a => [a.t, a.requestedAtoms, a.filledAtoms])).toEqual([[first + 400, '1000', '600'], [first + H + 400, '400', '400']]);
  expect(of(long.events, 'decision')).toHaveLength(2);
  expect(of(r.strategy.events, 'decision')[0].t).toBe(T0 + 4 * H);
  expect(of(r.strategy.events, 'attempt')).toHaveLength(0);
  expect(long.terminal).toMatchObject({ positionAtoms: '1000', markFreshness: 'unknown', indicativeBidValueMicros: null });
  expect(long.roundTrips).toEqual([]);
  expect(long.openRoundTrip).toMatchObject({ openedMs: first + 400, closedMs: null, boughtAtoms: '1000', cashChangeMicros: null });
});

test('review 4: uniform UTC-hour equity grid and actual closed round trips', () => {
  const d = decisionOf(24), exit = decisionOf(26);
  const hours = breakoutHours([104, 90]);                       // bar 26 closes below the 12-hour low: signal flat
  const r = evaluateBtcExecution(base({ hours, observations: [reference(d), obs(d + 400), reference(exit),
    obs(exit + 400, [['100200.0', '1.00000']], [['100100.0', '1.00000']])] })).strategy;
  const g = r.equityGrid;
  expect(g).toHaveLength(31);
  expect(g.map(p => p.t)).toEqual(Array.from({ length: 31 }, (_, i) => T0 + i * H));
  expect(g[0]).toEqual({ t: T0, cashMicros: '10000000000', positionAtoms: '0', markStatus: 'flat', markBid: null, markPublicationMs: null, equityMicros: '10000000000' });
  // Point at d + H follows the funding settled at d + H on the open position; no fresh mark, so equity is null.
  const afterEntry = g.find(p => p.t === d + H)!;
  const fundAt = of(r.events, 'funding').find(f => f.t === d + H)!;
  expect(afterEntry).toMatchObject({ positionAtoms: '1000', cashMicros: fundAt.cashMicros, markStatus: 'unknown', equityMicros: null });
  expect(r.roundTrips).toHaveLength(1);
  const trip = r.roundTrips[0], entry = of(r.events, 'attempt')[0], close = of(r.events, 'attempt')[1];
  const funding = of(r.events, 'funding').filter(f => f.t > trip.openedMs && f.t <= trip.closedMs!).reduce((n, f) => n + BigInt(f.paymentMicros), 0n);
  expect(trip).toMatchObject({ openedMs: d + 400, closedMs: exit + 400, boughtAtoms: '1000', soldAtoms: '1000', buyQuoteMicros: entry.quoteMicros, sellQuoteMicros: close.quoteMicros });
  expect(BigInt(trip.feesMicros)).toBe(BigInt(entry.feeMicros) + BigInt(close.feeMicros));
  expect(BigInt(trip.fundingMicros)).toBe(funding);
  expect(BigInt(trip.cashChangeMicros!)).toBe(BigInt(close.quoteMicros) - BigInt(entry.quoteMicros) - BigInt(trip.feesMicros) + funding);
  expect(r.openRoundTrip).toBeNull();
  // Flat after the round trip: equity is exact cash at every later point.
  const later = g.filter(p => p.t > exit + 400);
  expect(later.every(p => p.markStatus === 'flat' && p.equityMicros === p.cashMicros)).toBe(true);
  expect(g.at(-1)!.cashMicros).toBe(r.terminal.cashMicros);
  // No verdict or profit fields are emitted.
  const keys = new Set<string>(); const walk = (x: any) => { if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { keys.add(k); walk(y); } };
  walk(evaluateBtcExecution(base({ hours, observations: [obs(d + 400)] })));
  expect([...keys].filter(k => /verdict|profit|pnl|sharpe|winner|pass/i.test(k))).toEqual([]);
});
