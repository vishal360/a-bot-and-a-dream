/** Completed-candle opportunity counts for two fixed, research-only BTC hypotheses. */
import { createHash } from 'node:crypto';
import type { Kline } from './backtest-klines';
import { BTC_HOURLY_BREAKOUT, aggregateCompleteHours } from './btc-hourly-breakout';
import { MAX_BODY_BYTES } from './lighter-candles';
import { units } from './paper-math';
import { strictJsonParse } from './paper-release-manifest';
import { researchHash } from './research-lab';

const HOUR = BTC_HOURLY_BREAKOUT.barMs;
const DAY = 24 * HOUR;
export const BTC_FEASIBILITY_CANDLE_LIMIT = 8 * MAX_BODY_BYTES;
const shockReversion = Object.freeze({
  id: 'hourly-shock-reversion-v1', minimumHourlyDropBps: 35, maximumHourlyDropBps: 150,
  minimumCloseInRangePct: 60, holdHours: 4,
});
const rangeRelease = Object.freeze({
  id: 'hourly-range-release-v1', compressionHours: 4, referenceHours: 12,
  maximumCompressedRangePct: 80, minimumBreakoutRangePct: 125, holdHours: 4,
});
export const BTC_SIGNAL_FEASIBILITY_PLAN = Object.freeze({
  schema: 'algory-btc-signal-feasibility-plan-v1',
  market: Object.freeze({ venue: 'lighter', marketId: 1, symbol: 'BTC', product: 'perpetual', executionAssumption: 'standard-regular-ioc' }),
  sample: Object.freeze({
    fromMs: Date.UTC(2026, 7, 30), toMs: Date.UTC(2026, 10, 28), blockDays: 30, warmupHours: 24,
    candleSha256: '2ec8ff3ba133a22c4f66ed586df6daeff63228839d0e82d4c99ffed762c13b9a',
    candleManifestSha256: 'c3b43f029b9bd683675db69165354330253761bc3a72830594dac0f2136e9f24',
  }),
  assumptions: Object.freeze({ completionPct: Object.freeze([50, 75, 100]), screenAtPct: 75, minimumCompletedCyclesPerBlock: 25,
    referenceQuoteUsd: 1000, frictionBpsOneWay: Object.freeze([2, 5, 10]) }),
  candidates: Object.freeze([shockReversion, rangeRelease]),
  scope: Object.freeze({ developmentOnly: true, modeledFills: false, scoredReturns: false, holdoutAuthority: false, orderAuthority: false }),
} as const);
const sample = BTC_SIGNAL_FEASIBILITY_PLAN.sample;
const assumptions = BTC_SIGNAL_FEASIBILITY_PLAN.assumptions;

type Prices = { close: bigint; high: bigint; low: bigint };
type Candidate = { id: string; holdHours: number; entry: (prices: Prices[], index: number) => boolean };
const range = (bar: Prices) => bar.high - bar.low;
const rangeSum = (bars: Prices[]) => bars.reduce((sum, bar) => sum + range(bar), 0n);
const candidates: readonly Candidate[] = [
  { ...shockReversion, entry: (prices, i) => {
    const bar = prices[i], prior = prices[i - 1].close;
    const scaledDrop = (prior - bar.close) * 10_000n;
    return scaledDrop >= prior * BigInt(shockReversion.minimumHourlyDropBps) &&
      scaledDrop <= prior * BigInt(shockReversion.maximumHourlyDropBps) && range(bar) > 0n &&
      (bar.close - bar.low) * 100n >= range(bar) * BigInt(shockReversion.minimumCloseInRangePct);
  } },
  { ...rangeRelease, entry: (prices, i) => {
    const cut = i - rangeRelease.compressionHours, recent = prices.slice(cut, i);
    const recentRange = rangeSum(recent), priorRange = rangeSum(prices.slice(cut - rangeRelease.referenceHours, cut));
    return recentRange > 0n && priorRange > 0n &&
      recentRange * BigInt(rangeRelease.referenceHours) * 100n <= priorRange * BigInt(rangeRelease.compressionHours * rangeRelease.maximumCompressedRangePct) &&
      range(prices[i]) * BigInt(rangeRelease.compressionHours) * 100n >= recentRange * BigInt(rangeRelease.minimumBreakoutRangePct) &&
      recent.every(bar => prices[i].close > bar.high);
  } },
];

/** A block starts flat. Orders would follow the close; the exclusive end admits no signal or exit. */
export function countBtcSignalOpportunities(hours: Kline[], fromMs: number) {
  if (!Array.isArray(hours) || hours.length <= sample.warmupHours + 1 || hours.length > sample.blockDays * 24 ||
      !Number.isSafeInteger(fromMs) || fromMs < 0 || fromMs % HOUR ||
      !Number.isSafeInteger(fromMs + hours.length * HOUR)) {
    throw new Error('Feasibility block must contain consecutive completed UTC hours and an executable horizon');
  }
  const toMs = fromMs + hours.length * HOUR;
  const prices = Array.from(hours, (bar, index) => {
    if (!bar || bar.openTime !== fromMs + index * HOUR || bar.closeTime !== bar.openTime + HOUR - 1) {
      throw new Error('Feasibility block must contain consecutive completed UTC hours');
    }
    const close = units(bar.close, 8), high = units(bar.high, 8), low = units(bar.low, 8);
    if (low <= 0n || close < low || close > high) throw new Error('Invalid feasibility OHLC range');
    return { close, high, low };
  });
  return candidates.map(candidate => {
    const entries: number[] = [], exits: number[] = [];
    let exitAt: number | null = null;
    for (let i = sample.warmupHours; i < prices.length - 1; i++) {
      const decisionMs = hours[i].closeTime + 1;
      if (exitAt === decisionMs) { exits.push(decisionMs); exitAt = null; }
      else if (exitAt === null && candidate.entry(prices, i)) {
        entries.push(decisionMs);
        exitAt = decisionMs + candidate.holdHours * HOUR;
      }
    }
    const heldHours = exits.length * candidate.holdHours + (exitAt === null ? 0 : (toMs - entries.at(-1)!) / HOUR);
    const orderIntents = entries.length + exits.length;
    const referenceTurnoverUsd = orderIntents * assumptions.referenceQuoteUsd;
    const activeUtcDays = new Set(entries.map(entry => Math.floor(entry / DAY))).size;
    return { id: candidate.id, entries, exits, heldHours, orderIntents, activeUtcDays,
      openAtWindowEnd: exitAt !== null, completedSignalCycles: exits.length,
      capacity: assumptions.completionPct.map(completionPct => ({
        completionPct, impliedCompletedCycles: Math.floor(exits.length * completionPct / 100),
      })),
      referenceTurnoverUsd, frictionSensitivity: assumptions.frictionBpsOneWay.map(bps =>
        ({ bps, impliedFrictionMicros: (BigInt(referenceTurnoverUsd) * BigInt(bps) * 100n).toString() })),
    };
  });
}

export function evaluateBtcSignalFeasibility(candleBytes: Uint8Array, planSha256: string) {
  if (!/^[a-f0-9]{64}$/.test(planSha256)) throw new Error('A pinned feasibility plan digest is required');
  if (!(candleBytes instanceof Uint8Array) || candleBytes.byteLength > BTC_FEASIBILITY_CANDLE_LIMIT) {
    throw new Error('A bounded Lighter candle bundle is required');
  }
  const snapshot = Uint8Array.from(candleBytes);
  if (createHash('sha256').update(snapshot).digest('hex') !== sample.candleSha256) {
    throw new Error('Candles differ from the fixed Lighter development bundle');
  }
  const candles = strictJsonParse(snapshot) as Kline[];
  const { bars, incompleteHours } = aggregateCompleteHours(candles);
  if (incompleteHours || bars.length !== (sample.toMs - sample.fromMs) / HOUR ||
      bars.some((bar, index) => bar.openTime !== sample.fromMs + index * HOUR)) {
    throw new Error('Candle bundle differs from the declared 90-day development window');
  }
  const blockHours = sample.blockDays * 24;
  const blocks = [0, 1, 2].map(index => {
    const fromMs = sample.fromMs + index * blockHours * HOUR;
    return {
      fromMs, toMs: fromMs + blockHours * HOUR,
      candidates: countBtcSignalOpportunities(bars.slice(index * blockHours, (index + 1) * blockHours), fromMs),
    };
  });
  const decision = candidates.map(({ id }, index) => {
    const capacities = blocks.map(block => block.candidates[index].capacity.find(({ completionPct }) => completionPct === assumptions.screenAtPct)!
      .impliedCompletedCycles);
    return { id, capacities, outcome: capacities.every(count => count >= assumptions.minimumCompletedCyclesPerBlock)
      ? 'passes-opportunity-screen' : 'insufficient-signal-capacity' };
  });
  const body = { schema: 'algory-btc-signal-feasibility-report-v1', planSha256, scope: BTC_SIGNAL_FEASIBILITY_PLAN.scope, blocks, decision };
  return { ...body, reportSha256: researchHash(body) };
}
