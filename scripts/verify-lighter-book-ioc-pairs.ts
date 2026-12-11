/** Independently verify the frozen archive IOC pairs with ALGORY's matcher. */
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { iocQuoteAtPrice } from '../src/paper-ioc-budget';
import { units } from '../src/paper-math';
import { strictJsonParse } from '../src/paper-release-manifest';
import { readPinnedIocArtifact, verifyAuditFill, withinIocCost, type AuditFill } from './lighter-ioc-audit-math';

const HOUR = 3_600_000, NS = 1_000_000n, AGE = 1500n * NS, HOLD = 1_800_000, ATOMS = 1500;
const DELAYS = [300, 700, 1500], LIMITS = [2, 5, 10], POLICIES = ['price', 'book-filter'];
type Depth = [price: string, quantity: string][];
type Point = { hourStartMs: number; receiptNs: string; publicationMs: number; nativeNonce: number; root: number; fullBookSha256?: string; bids: Depth; asks: Depth };
type Hour = { hourStartMs: number; references: Record<string, Point | null>; executions: Record<string, Point | null>; tail: Point | null; openingCheckpoint: Point | null };
type Leg = { side: AuditFill['side']; timeMs: number; requestedAtoms: number; reference: Point | null; execution: Point | null;
  status: string; reason: string | null; fill: AuditFill | null; withinMidCostBps?: Record<string, boolean> };
type Slot = { entryMs: number; exitMs: number };
type Pair = Slot & { entry: Leg; exit: Leg | null; modeledRemainingAtoms: number | null; unverifiedExitAtoms: number | null;
  holdingPathProven: boolean | null; bothFullSize: boolean; continuousFullSizeWithinBps: Record<string, boolean> };
type Counts = { scheduledPairs: number; unknownEntries: number; partialEntries: number; unknownExitsAfterFill: number;
  knownResidualExposures: number; fullSizeAtBothEndpoints: number; continuousFullSize: number; continuousFullSizeWithinBps: Record<string, number> };
type Plan = { schema: string; market: number; fromMs: number; toMs: number; candleSha256: string; holdMs: number; requestedAtoms: number;
  delayMs: number[]; limitsBps: number[]; quoteAgeMs: number; deadlineMs: number; feeBps: number;
  policies: Record<string, { slots: Slot[]; overlapSkippedMs: number[]; signalsOnCommonInputs: number }> };
type Minimums = { base: bigint; quote: bigint };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function sharedRoot(a: Point | null | undefined, b: Point | null | undefined) {
  return !!a && !!b && a.hourStartMs === b.hourStartMs && a.root === b.root;
}

function connected(left: Point, right: Point, hours: Map<number, Hour>) {
  if (BigInt(left.receiptNs) > BigInt(right.receiptNs)) return false;
  if (left.hourStartMs === right.hourStartMs) return sharedRoot(left, right);
  if (left.hourStartMs + HOUR !== right.hourStartMs) return false;
  const tail = hours.get(left.hourStartMs)?.tail, head = hours.get(right.hourStartMs)?.openingCheckpoint;
  if (!tail || !head || !sharedRoot(left, tail) || !sharedRoot(head, right)) return false;
  const start = BigInt(right.hourStartMs) * NS, gap = start - BigInt(tail.receiptNs);
  return BigInt(head.receiptNs) === start && gap > 0n && gap <= AGE && tail.nativeNonce === head.nativeNonce &&
    tail.publicationMs === head.publicationMs && /^[a-f0-9]{64}$/.test(tail.fullBookSha256 ?? '') &&
    tail.fullBookSha256 === head.fullBookSha256;
}

function readMinimums(path: string, pin: string): Minimums {
  const response = strictJsonParse(readPinnedIocArtifact(path, pin, 64 * 1024)) as { code?: unknown; order_books?: Record<string, unknown>[] };
  const rows = Array.isArray(response?.order_books) ? response.order_books.filter(row => row?.market_id === 1) : [];
  const row = rows[0];
  assert(response?.code === 200 && rows.length === 1 && row.symbol === 'BTC' && row.market_type === 'perp' && row.status === 'active' &&
    row.supported_size_decimals === 5 && row.supported_price_decimals === 1 && row.supported_quote_decimals === 6 &&
    typeof row.min_base_amount === 'string' && typeof row.min_quote_amount === 'string', 'Expected the retained BTC market 1 minimums');
  const base = units(row.min_base_amount, 5), quote = units(row.min_quote_amount, 6);
  assert(base > 0n && quote > 0n, 'Market minimums must be positive');
  return { base, quote };
}

function verifyLeg(leg: Leg, side: AuditFill['side'], t: number, requestedAtoms: number, delay: number,
  plan: Plan, hours: Map<number, Hour>, opens: Map<number, number>, minimums: Minimums) {
  assert(leg.side === side && leg.timeMs === t && leg.requestedAtoms === requestedAtoms, 'Leg differs from its scheduled order');
  const hour = Math.floor(t / HOUR) * HOUR, prior = Math.floor((t - 1) / HOUR) * HOUR;
  const inWindow = t >= plan.fromMs && t < plan.toMs;
  const ref = inWindow ? hours.get(prior)?.references[String(t)] ?? null : null;
  const exe = inWindow ? hours.get(hour)?.executions[`${t}/${delay}`] ?? null : null;
  assert(isDeepStrictEqual(ref, leg.reference) && isDeepStrictEqual(exe, leg.execution), 'Leg uses a substituted archive quote');
  const unavailable = !inWindow ? 'decision-outside-archive' : !ref ? 'missing-reference' : !exe ? 'missing-execution'
    : !connected(ref, exe, hours) ? 'unproven-execution-path' : null;
  if (unavailable) {
    assert(leg.reason === unavailable && leg.status === 'unavailable' && leg.fill === null, 'Missing leg was modeled');
    return 0;
  }
  const fill = leg.fill, open = opens.get(t);
  assert(ref && exe && fill && open !== undefined && fill.side === side && leg.status === fill.status && leg.reason === null,
    'Qualified IOC omits its side, reference or fill');
  const at = BigInt(t) * NS, recv = BigInt(ref.receiptNs), event = BigInt(exe.receiptNs);
  const refPublication = BigInt(ref.publicationMs) * NS, executionPublication = BigInt(exe.publicationMs) * NS;
  assert(refPublication <= recv && recv < at && at - refPublication <= AGE && executionPublication > at &&
    event - at >= BigInt(delay) * NS && event - at < 2500n * NS &&
    event >= executionPublication && event - executionPublication <= AGE, 'IOC witness is outside its causal window');
  const book = side === 'buy' ? exe.asks : exe.bids;
  assert(book.length === 5 && ref.bids.length === 5 && ref.asks.length === 5, 'Expected the frozen five levels');
  const submitted = BigInt(requestedAtoms), bestAtDecision = (side === 'buy' ? ref.asks : ref.bids)[0][0];
  assert(submitted >= minimums.base && [bestAtDecision, book[0][0]].every(p => iocQuoteAtPrice(submitted, units(p, 1), 5, 1) >= minimums.quote),
    'Modeled IOC request is below the retained base or quote minimum');
  const midpoint = units(ref.bids[0][0], 8) + units(ref.asks[0][0], 8);
  verifyAuditFill(fill, requestedAtoms / 1e5, book.map(([price, quantity]) => ({ price: Number(price), quantity: Number(quantity) })),
    midpoint, 2n * units(open, 8));
  const amounts = Number(fill.filledAtoms);
  const bands = amounts === 0 ? {} : Object.fromEntries(LIMITS.map(limit => [String(limit), withinIocCost(fill, midpoint, limit)]));
  assert(isDeepStrictEqual(bands, leg.withinMidCostBps), 'Adverse-cost policy differs from exact terminal settlement');
  return amounts;
}

function checkPairs(pairs: Pair[], slots: Slot[], delay: number, plan: Plan, hours: Map<number, Hour>, opens: Map<number, number>, minimums: Minimums) {
  assert(pairs.length === slots.length, 'Scenario drops planned exposures');
  const counts: Counts = { scheduledPairs: slots.length, unknownEntries: 0, partialEntries: 0, unknownExitsAfterFill: 0,
    knownResidualExposures: 0, fullSizeAtBothEndpoints: 0, continuousFullSize: 0, continuousFullSizeWithinBps: { '2': 0, '5': 0, '10': 0 } };
  let verifiedFills = 0;
  for (const [i, pair] of pairs.entries()) {
    const slot = slots[i];
    assert(pair.entryMs === slot.entryMs && pair.exitMs === slot.exitMs && pair.exitMs - pair.entryMs === HOLD &&
      (i === 0 || pair.entryMs > slots[i - 1].exitMs), 'Scenario differs from the non-overlapping schedule');
    const entered = verifyLeg(pair.entry, 'buy', slot.entryMs, ATOMS, delay, plan, hours, opens, minimums);
    verifiedFills += Number(pair.entry.fill !== null);
    counts.unknownEntries += Number(pair.entry.status === 'unavailable');
    counts.partialEntries += Number(pair.entry.status === 'partial');
    const exit = pair.exit;
    assert((entered > 0) === (exit !== null), 'Exit must apply to the exact modeled entry exposure');
    const exited = exit ? verifyLeg(exit, 'sell', slot.exitMs, entered, delay, plan, hours, opens, minimums) : 0;
    verifiedFills += Number(!!exit?.fill);
    const unknownExit = exit?.status === 'unavailable' ? entered : null;
    const remaining = pair.entry.fill === null || unknownExit !== null ? null : entered - exited;
    const held = exit?.fill && pair.entry.execution && exit.execution ? connected(pair.entry.execution, exit.execution, hours) : null;
    const full = entered === ATOMS && exited === ATOMS;
    assert(pair.modeledRemainingAtoms === remaining && pair.unverifiedExitAtoms === unknownExit && pair.holdingPathProven === held &&
      pair.bothFullSize === full, 'IOC outcome misstates residual or covered exposure');
    counts.unknownExitsAfterFill += Number(unknownExit !== null);
    counts.knownResidualExposures += Number((remaining ?? 0) > 0);
    counts.fullSizeAtBothEndpoints += Number(full);
    counts.continuousFullSize += Number(full && held === true);
    for (const limit of LIMITS) {
      const key = String(limit);
      const passes = full && held === true && pair.entry.withinMidCostBps?.[key] === true && exit?.withinMidCostBps?.[key] === true;
      assert(pair.continuousFullSizeWithinBps[key] === passes, 'Round-trip cost qualification differs');
      counts.continuousFullSizeWithinBps[key] += Number(passes);
    }
  }
  return { counts, verifiedFills };
}

const usage = 'Usage: bun scripts/verify-lighter-book-ioc-pairs.ts <directory> <plan-sha256> <quotes-sha256> <report-sha256> <candles.json> <market.json> <market-sha256>';
try {
  const [d, planPin, quotesPin, reportPin, candlesPath, marketPath, marketPin, ...extra] = Bun.argv.slice(2);
  if (d === '--help' && !planPin) console.log(usage);
  else {
    assert(d && planPin && quotesPin && reportPin && candlesPath && marketPath && marketPin && !extra.length, usage);
    const plan = JSON.parse(readPinnedIocArtifact(join(d, 'plan.json'), planPin, 512 * 1024).toString()) as Plan;
    const quotes = JSON.parse(readPinnedIocArtifact(join(d, 'quotes.json'), quotesPin, 4 * 1024 * 1024).toString()) as { schema: string; planSha256: string; hours: Hour[] };
    const report = JSON.parse(readPinnedIocArtifact(join(d, 'report.json'), reportPin, 8 * 1024 * 1024).toString()) as {
      schema: string; planSha256: string; quotesSha256: string; policies: Record<string, { signalsOnCommonInputs: number; overlapSkipped: number;
        scenarios: (Counts & { delayMs: number; pairs: Pair[] })[] }>;
      authority: { developmentOnly: boolean; strategyScored: boolean; actualFillsObserved: boolean; executionCoverageQualified: boolean; ordersAuthorized: boolean };
    };
    assert(plan.schema === 'algory-lighter-book-ioc-plan-v1' && quotes.schema === 'algory-lighter-book-ioc-quotes-v1' &&
      report.schema === 'algory-lighter-book-ioc-feasibility-v1' && plan.market === 1 && plan.holdMs === HOLD &&
      plan.requestedAtoms === ATOMS && plan.feeBps === 0 && plan.quoteAgeMs === 1500 && plan.deadlineMs === 2500 &&
      isDeepStrictEqual(plan.delayMs, DELAYS) && isDeepStrictEqual(plan.limitsBps, LIMITS) &&
      quotes.planSha256 === planPin && report.planSha256 === planPin && report.quotesSha256 === quotesPin &&
      isDeepStrictEqual(report.authority, { developmentOnly: true, strategyScored: false, actualFillsObserved: false,
        executionCoverageQualified: false, ordersAuthorized: false }), 'Plan and report do not bind the frozen diagnostic');
    const hours = new Map(quotes.hours.map(h => [h.hourStartMs, h]));
    const minimums = readMinimums(marketPath, marketPin);
    const candles = JSON.parse(readPinnedIocArtifact(candlesPath, plan.candleSha256, 8 * 1024 * 1024).toString()) as { openTime: number; open: number }[];
    const opens = new Map(candles.map(c => [c.openTime, c.open]));
    assert(hours.size === quotes.hours.length && opens.size === candles.length, 'Duplicate source hour or candle');
    let verifiedFills = 0, verifiedPairs = 0;
    for (const policy of POLICIES) {
      const selection = plan.policies[policy], observed = report.policies[policy];
      assert(observed.signalsOnCommonInputs === selection.signalsOnCommonInputs && observed.overlapSkipped === selection.overlapSkippedMs.length &&
        isDeepStrictEqual(observed.scenarios.map(s => s.delayMs), DELAYS), 'Policy schedule or delay order differs');
      for (const { delayMs, pairs, ...actual } of observed.scenarios) {
        const checked = checkPairs(pairs, selection.slots, delayMs, plan, hours, opens, minimums);
        assert(isDeepStrictEqual(actual, checked.counts), 'Scenario counts differ from verified orders');
        verifiedFills += checked.verifiedFills;
        verifiedPairs += pairs.length;
      }
    }
    console.log(JSON.stringify({ reportSha256: reportPin, marketMetadataSha256: marketPin, verifiedPairs, verifiedFills, minimumsVerified: verifiedFills }));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
