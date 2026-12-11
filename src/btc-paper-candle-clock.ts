/** Offline reconstruction of what the forward runner could have known at each close. */
import type { Kline } from './backtest-klines';
import { verifyBtcCandleBundle } from './btc-candle-provenance';
import { EVALUATOR_LIMITS, evaluatorDigest } from './btc-execution-evaluator';
import { aggregateCompleteHours, BTC_HOURLY_BREAKOUT, evaluateHourlyBreakout } from './btc-hourly-breakout';
import { FINALITY_MARGIN_MS, MAX_BODY_BYTES } from './lighter-candles';
import { LIGHTER_STANDARD_IOC_TIER } from './lighter-fee-schedule';
import { strictJsonParse } from './paper-release-manifest';

type CandleReceipt = Omit<Parameters<typeof verifyBtcCandleBundle>[0], 'verifiedAtMs'>;
export type BtcPaperCandleSchedule = {
  window: { fromMs: number; toMs: number };
  checkedAtMs: number;
  latencyMs: number;
  attemptWindowMs: number;
  receipts: { closeMs: number; manifestSha256: string }[];
};

const { barMs: hour, id, version } = BTC_HOURLY_BREAKOUT;
const timestamp = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15;

export function btcRestCandleTiming(latencyMs: number, attemptWindowMs: number) {
  if (!Number.isSafeInteger(latencyMs) || latencyMs < LIGHTER_STANDARD_IOC_TIER.venueTakerDelayMs ||
      latencyMs > EVALUATOR_LIMITS.maxLatencyMs || !Number.isSafeInteger(attemptWindowMs) ||
      attemptWindowMs <= latencyMs || attemptWindowMs > hour) throw new Error('Invalid BTC Paper attempt timing');
  return {
    source: 'lighter-sealed-rest-5m', finalityMarginMs: FINALITY_MARGIN_MS,
    earliestReceiptAfterLatencyMs: FINALITY_MARGIN_MS + latencyMs, attemptWindowMs,
    canFitExclusiveDeadline: FINALITY_MARGIN_MS + latencyMs < attemptWindowMs,
    // The historical evaluator decides at the close. An honest REST receipt is always later.
    matchesHistoricalDecisionClock: false,
  } as const;
}

function readPlan(raw: BtcPaperCandleSchedule) {
  const plan = structuredClone(raw);
  if (!plan || Object.keys(plan).length !== 5 || !plan.window || Object.keys(plan.window).length !== 2) {
    throw new Error('Invalid BTC Paper candle schedule');
  }
  const { fromMs, toMs } = plan.window;
  const hours = (toMs - fromMs) / hour;
  if (!timestamp(fromMs) || !timestamp(toMs) || fromMs % hour || !Number.isInteger(hours) ||
      hours <= BTC_HOURLY_BREAKOUT.entryLookback + 1 || hours > EVALUATOR_LIMITS.maxWindowHours ||
      !timestamp(plan.checkedAtMs) || plan.checkedAtMs < fromMs || !Array.isArray(plan.receipts) || plan.receipts.length > hours) {
    throw new Error('Invalid UTC candle schedule window, observation time or receipt count');
  }
  const byClose = new Map<number, string>();
  let previous = fromMs;
  for (const receipt of plan.receipts) {
    if (!receipt || Object.keys(receipt).length !== 2 || !timestamp(receipt.closeMs) || receipt.closeMs % hour ||
        receipt.closeMs <= previous || receipt.closeMs > toMs || receipt.closeMs > plan.checkedAtMs ||
        typeof receipt.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.manifestSha256)) {
      throw new Error('BTC candle receipts must be unique, pinned, chronological hourly closes inside the window');
    }
    previous = receipt.closeMs;
    byClose.set(receipt.closeMs, receipt.manifestSha256);
  }
  return { plan, byClose };
}

/** Verify each close from its original one-hour candle bundle. Later evidence cannot
 * repair an earlier decision or change an already recorded target. No orders are emitted. */
export async function inspectBtcPaperCandleSchedule(raw: BtcPaperCandleSchedule,
  load: (closeMs: number, manifestSha256: string) => CandleReceipt | Promise<CandleReceipt>) {
  const { plan, byClose } = readPlan(raw);
  const { fromMs, toMs } = plan.window;
  const timing = btcRestCandleTiming(plan.latencyMs, plan.attemptWindowMs);
  const hours: Kline[] = [];
  const rows = [];
  for (let closeMs = fromMs + hour; closeMs <= toMs && closeMs <= plan.checkedAtMs; closeMs += hour) {
    const deadlineMs = Math.min(closeMs + plan.attemptWindowMs, toMs);
    const manifestSha256 = byClose.get(closeMs);
    const slot = { closeMs, deadlineMs };
    if (!manifestSha256) {
      rows.push({ ...slot, status: plan.checkedAtMs + plan.latencyMs < deadlineMs ? 'awaiting-candles' : 'missing-at-deadline',
        evidence: null, signal: null });
      continue;
    }
    const provided = await load(closeMs, manifestSha256);
    if (!(provided.candleBytes instanceof Uint8Array) || provided.candleBytes.byteLength > MAX_BODY_BYTES ||
        !Array.isArray(provided.pages) || provided.pages.length !== 1) throw new Error('A bounded single-page candle receipt is required');
    const candleBytes = Uint8Array.from(provided.candleBytes);
    const verified = await verifyBtcCandleBundle({ ...provided, candleBytes, expectedManifestSha256: manifestSha256, verifiedAtMs: plan.checkedAtMs });
    if (verified.fromMs !== closeMs - hour || verified.toMs !== closeMs) throw new Error('Candle receipt does not cover exactly the scheduled hour');
    const observedAtMs = verified.candlesObservedAtMs;
    const earliestSettlementMs = observedAtMs + plan.latencyMs;
    const evidence = { manifestSha256, candleSha256: verified.candleSha256, observedAtMs, earliestSettlementMs,
      canFitDeadline: earliestSettlementMs < deadlineMs };
    if (observedAtMs >= closeMs + hour) {
      rows.push({ ...slot, status: 'missed-hour', evidence, signal: null });
      continue;
    }
    const { bars } = aggregateCompleteHours(strictJsonParse(candleBytes) as Kline[]);
    if (bars.length !== 1) throw new Error('Candle receipt does not reproduce one complete hour');
    hours.push(bars[0]);
    const signal = evaluateHourlyBreakout(hours).at(-1)!;
    const status = closeMs === toMs ? 'window-ended' : signal.action === 'warmup' ? 'warmup' :
      evidence.canFitDeadline ? 'available-before-deadline' : 'missed-execution-deadline';
    rows.push({ ...slot, status, evidence, signal });
  }
  const body = {
    schema: 'algory-btc-paper-candle-clock-v1', planSha256: evaluatorDigest(plan), window: plan.window,
    checkedAtMs: plan.checkedAtMs, rule: { id, version }, timing, rows,
    scope: { orderAuthority: false, scoringAuthorized: false, forwardParityProven: false },
  } as const;
  return { ...body, sha256: evaluatorDigest(body) };
}
