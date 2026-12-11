/** Chart projection of the fixed BTC development week and the retained recovery diagnostics. */
import { resolve } from 'node:path';
import { readPinnedBtcDatasetRecord } from './btc-dataset-catalog';

export const BTC_RESEARCH_REPLAY_ANCHORS = {
  candles: { path: 'btc-roadmap/btc-5m-20261128-20261205-week-development/klines.json', sha256: '47861590e08cdd855f24d52bcc4e4e72fe8aaa4ef13c7e8028add58c6d53d593' },
  weekly: { path: 'lighter-exit-trade-activity-20261205/weekly-recovery-coverage.json', sha256: 'ba1fe456a587aad4741472ca25832bc9761d5d1d2cba02cc3416dacc7c8fd026' },
  exits: { path: 'lighter-exit-trade-activity-20261205/recovery-matrix.json', sha256: 'a5a20871114aca92554d48ef34b1dfd8730a11dd16833d9facb98563c8f86785' },
  holding: { path: 'lighter-exit-trade-activity-20261205/dec1-holding-source-reconciliation.json', sha256: '31ab9909174cc0ced8e8c146766825f8e9f569a69496e70405e411d044afc106' },
};

const INTERVAL = 300_000, DAY = 86_400_000, DAYS = 7;
function check(test: unknown): asserts test {
  if (!test) throw new Error('Invalid BTC research replay evidence');
}
function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function integer(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max);
  return value;
}
function rows(value: unknown, max: number): unknown[] {
  check(Array.isArray(value) && value.length <= max);
  return value;
}
function price(value: unknown): number {
  check(typeof value === 'number' && Number.isFinite(value) && value > 0);
  return value;
}
function clock(text: unknown): number {
  check(typeof text === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(text));
  check(new Date(Date.parse(text.slice(0, 10) + 'T00:00:00Z')).toISOString().slice(0, 10) === text.slice(0, 10));
  return integer(Date.parse(text), 8.64e15);
}
const allowedReasons = new Set(['anchor:no-earlier-receipt', 'anchor:unrooted', 'anchor:stale', 'decision:no-earlier-receipt',
  'decision:unrooted', 'decision:stale', 'receipt-gap', 'different-snapshot-roots']);
type Event = { timeMs: number; category: 'recovery-candidate' | 'endpoints-only' | 'missing-endpoint'; reasons: string[]; longestGapNs: number };

function verifyWeek(raw: unknown) {
  const week = record(raw), authority = record(week.authority), daily = record(week.daily);
  check(week.schema === 'algory-lighter-week-recovery-diagnostic-v1' && week.market === 1 && authority.developmentOnly === true &&
    authority.independentlyCorroborated === false && authority.originalCoverageRevised === false && authority.strategyScored === false && authority.ordersAuthorized === false);
  const days = Object.keys(daily).sort();
  check(days.length === DAYS && days.every(date => /^\d{4}-\d{2}-\d{2}$/.test(date)));
  const fromMs = clock(`${days[0]}T00:00:00Z`), toMs = fromMs + DAYS * DAY;
  check(days.every((date, index) => new Date(fromMs + index * DAY).toISOString().slice(0, 10) === date));
  const scheduled = DAYS * (DAY / INTERVAL), exclusions = rows(week.decisions, scheduled);
  const officialCovered = integer(week.originalCovered, scheduled);
  check(week.scheduledDecisions === scheduled && week.originalExclusions === exclusions.length && officialCovered + exclusions.length === scheduled);
  let previous = fromMs;
  const events = exclusions.map((value): Event => {
    const row = record(value), timeMs = integer(row.timeMs, toMs);
    check(timeMs > previous && (timeMs - fromMs) % INTERVAL === 0 &&
      row.date === new Date(timeMs - 1).toISOString().slice(0, 10));
    previous = timeMs;
    const reasons = rows(row.originalReasons, allowedReasons.size);
    check(reasons.length > 0 && reasons.every(reason => typeof reason === 'string' && allowedReasons.has(reason)));
    check(typeof row.bothEndpointsReconstructed === 'boolean' && typeof row.freshSameRootThroughoutLookback === 'boolean' &&
      (!row.freshSameRootThroughoutLookback || row.bothEndpointsReconstructed));
    const category = row.freshSameRootThroughoutLookback ? 'recovery-candidate' : row.bothEndpointsReconstructed ? 'endpoints-only' : 'missing-endpoint';
    return { timeMs, category, reasons: reasons as string[], longestGapNs: integer(row.largestGapNs) };
  });
  check(week.freshSameRootThroughoutLookback === events.filter(row => row.category === 'recovery-candidate').length &&
    week.bothEndpointsReconstructed === events.filter(row => row.category !== 'missing-endpoint').length);
  return { fromMs, toMs, days, officialCovered, scheduled, events };
}

function verifyCandles(raw: unknown, fromMs: number, toMs: number) {
  let previous = -1;
  const candles = rows(raw, 3000).flatMap(value => {
    const candle = record(value), timeMs = integer(candle.openTime, 8.64e15);
    check(timeMs > previous && timeMs % INTERVAL === 0 && candle.closeTime === timeMs + INTERVAL - 1);
    previous = timeMs;
    if (timeMs < fromMs || timeMs >= toMs) return [];
    const open = price(candle.open), high = price(candle.high), low = price(candle.low), close = price(candle.close);
    check(high >= Math.max(open, close) && low <= Math.min(open, close));
    return [{ timeMs, open, high, low, close }];
  });
  check(candles.length > 0);
  return candles;
}

function verifyExits(raw: unknown, fromMs: number, toMs: number) {
  const matrix = record(raw), authority = record(matrix.authority);
  check(matrix.schema === 'algory-lighter-recovery-matrix-v1' && matrix.market === 1 && matrix.delayNs === 700_000_000 && matrix.deadlineNs === 2_500_000_000 &&
    authority.productionPolicyChanged === false && authority.holdingCoverageQualified === false && authority.ordersAuthorized === false && authority.fillsAdded === 0);
  let previous = fromMs;
  return rows(matrix.exits, 16).map(value => {
    const row = record(value), strict = record(row.strict), diagnostic = record(row.diagnostic);
    const timeMs = clock(row.exitUtc);
    check(timeMs > previous && timeMs < toMs && timeMs % INTERVAL === 0 && strict.reference === null && strict.delayedQuote === null);
    previous = timeMs;
    if (diagnostic.reference !== null) {
      const reference = record(diagnostic.reference);
      check(typeof reference.receiptOffsetNs === 'number' && Number.isSafeInteger(reference.receiptOffsetNs) && reference.receiptOffsetNs < 0);
    }
    const delayedOffsetNs = diagnostic.delayedQuote === null ? null : integer(record(diagnostic.delayedQuote).receiptOffsetNs, 2_499_999_999);
    check(delayedOffsetNs === null || delayedOffsetNs >= 700_000_000);
    return { timeMs, reconstructedReference: diagnostic.reference !== null, delayedOffsetNs };
  });
}

function verifyHolding(raw: unknown, fromMs: number, toMs: number) {
  const report = record(raw), authority = record(report.authority), alternate = record(report.alternate), comparison = record(report.comparison);
  const independent = record(report.independent), choices = rows(alternate.decisions, 2).map(record);
  check(report.schema === 'algory-lighter-holding-source-reconciliation-v1' && report.market === 1 &&
    authority.executionCoverageQualified === false && authority.strategyScored === false && authority.ordersAuthorized === false &&
    authority.fillsAdded === 0 && authority.settlementVerified === false && choices.length === 2);
  const entryMs = integer(choices[0].decisionMs, toMs), exitMs = integer(choices[1].decisionMs, toMs);
  check(entryMs >= fromMs && exitMs < toMs && exitMs - entryMs === 1_800_000);
  const exactStates = integer(comparison.exactTopFive), sharedStates = integer(comparison.sharedEndingNonces);
  check(exactStates + integer(comparison.differentTopFive) === sharedStates && typeof independent.sameStrictRoot === 'boolean');
  function limits(rawClocks: unknown) {
    const clocks = record(rawClocks);
    return { receiptGaps: integer(clocks.receiptGapsOverLimit), publicationBreaches: integer(clocks.publicationClocksOutsideTolerance) };
  }
  return { entryMs, exitMs, exactStates, sharedStates, independentSameRoot: independent.sameStrictRoot,
    alternate: limits(alternate.holdingClocks), independent: limits(independent.holdingClocks) };
}

type Anchors = { [K in keyof typeof BTC_RESEARCH_REPLAY_ANCHORS]: { path: string; sha256: string } };
export function readBtcResearchReplay(directory: string, anchors: Anchors = BTC_RESEARCH_REPLAY_ANCHORS) {
  const root = resolve(directory), label = { symbol: 'BTC', marketId: 1, venue: 'Lighter', intervalMs: INTERVAL, executionQualified: false } as const;
  try {
    const read = (key: keyof Anchors) => readPinnedBtcDatasetRecord(root, anchors[key]);
    const week = verifyWeek(read('weekly'));
    const candles = verifyCandles(read('candles'), week.fromMs, week.toMs);
    const exits = verifyExits(read('exits'), week.fromMs, week.toMs);
    const holding = verifyHolding(read('holding'), week.fromMs, week.toMs);
    check(exits.some(exit => exit.timeMs === holding.exitMs));
    return { status: 'verified-record' as const, ...label, ...week, candles, exits, holding,
      evidence: { candles: anchors.candles.sha256, coverage: anchors.weekly.sha256, exits: anchors.exits.sha256, holding: anchors.holding.sha256 } };
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' as const : 'invalid' as const, ...label };
  }
}
export type BtcResearchReplay = ReturnType<typeof readBtcResearchReplay>;
