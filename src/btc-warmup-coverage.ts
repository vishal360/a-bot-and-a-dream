/** Read-only research comparison of candle warmup and continuous executable-depth coverage. */
import { createHash } from 'node:crypto';
import type { Kline } from './backtest-klines';
import { EVALUATOR_LIMITS, evaluatorDigest, type EvaluatorInput } from './btc-execution-evaluator';
import { BTC_HOURLY_BREAKOUT, aggregateCompleteHours, evaluateHourlyBreakout } from './btc-hourly-breakout';
import { verifyBtcHoldoutArchive } from './btc-holdout-archive';
import { MAX_BODY_BYTES } from './lighter-candles';
import { strictJsonParse } from './paper-release-manifest';

type Window = EvaluatorInput['window'];
const { barMs } = BTC_HOURLY_BREAKOUT;
export const BTC_WARMUP_CANDLE_LIMIT = 8 * MAX_BODY_BYTES;

export function btcWarmupDepthRequirement(window: Window, hours: Kline[], maxQuoteAgeMs: number) {
  const { fromMs, toMs } = window;
  const count = (toMs - fromMs) / barMs;
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || toMs > 8.64e15 ||
      fromMs % barMs || !Number.isInteger(count) || count < 1 || count > EVALUATOR_LIMITS.maxWindowHours ||
      !Array.isArray(hours) || hours.length !== count) {
    throw new Error('BTC warmup coverage requires a full aligned UTC candle window');
  }
  if (!Number.isSafeInteger(maxQuoteAgeMs) || maxQuoteAgeMs < 1 || maxQuoteAgeMs > EVALUATOR_LIMITS.maxQuoteAgeMs) {
    throw new Error('Invalid BTC quote age for warmup coverage');
  }
  const signals = evaluateHourlyBreakout(hours);
  if (signals.some((signal, index) => signal.openTime !== fromMs + index * barMs)) {
    throw new Error('BTC warmup candle sequence has a gap or differs from the requested window');
  }
  const firstEligible = signals.find(signal => signal.entryLevel !== null);
  const scoringStartMs = firstEligible ? firstEligible.openTime + barMs : toMs;
  if (scoringStartMs >= toMs) throw new Error('BTC warmup window ends before any candidate-eligible IOC can execute');
  const depthFromMs = scoringStartMs - maxQuoteAgeMs;
  return {
    scoringStartMs, candleWindow: { fromMs, toMs }, hoursSha256: evaluatorDigest(hours),
    exactDepthWindow: { fromMs: depthFromMs, toMs },
    // The existing archive witness accepts hour-aligned windows. Round outward so a
    // quote at the inclusive freshness limit is covered, including its receipt.
    archiveWindow: { fromMs: Math.floor(depthFromMs / barMs) * barMs, toMs },
    maxQuoteAgeMs,
  };
}

export function inspectBtcWarmupCoverage(input: {
  archiveRoot: string; expectedIndexSha256: string; window: Window; candleBytes: Uint8Array;
  maxQuoteAgeMs: number; expectedCandleSha256: string;
}) {
  if (!/^[a-f0-9]{64}$/.test(input.expectedCandleSha256) || !(input.candleBytes instanceof Uint8Array) ||
      input.candleBytes.byteLength > BTC_WARMUP_CANDLE_LIMIT) throw new Error('Bounded candle bytes and an independent SHA-256 are required');
  const bytes = Uint8Array.from(input.candleBytes);
  if (createHash('sha256').update(bytes).digest('hex') !== input.expectedCandleSha256) {
    throw new Error('BTC warmup candles differ from their pinned digest');
  }
  const { bars } = aggregateCompleteHours(strictJsonParse(bytes) as Kline[]);
  const hours = bars.filter(bar => bar.openTime >= input.window.fromMs && bar.openTime < input.window.toMs);
  const requirement = btcWarmupDepthRequirement(input.window, hours, input.maxQuoteAgeMs);
  const proof = verifyBtcHoldoutArchive(input.archiveRoot, requirement.archiveWindow, input.expectedIndexSha256);
  const body = {
    schema: 'algory-btc-warmup-coverage-v1',
    rule: { id: BTC_HOURLY_BREAKOUT.id, version: BTC_HOURLY_BREAKOUT.version },
    requirement,
    evidence: { candleSha256: input.expectedCandleSha256, indexSha256: input.expectedIndexSha256, archiveReceiptSha256: proof.sha256 },
    archive: proof,
    scope: { researchOnly: true, executionQualified: false, admissionAuthorized: false, scoringAuthorized: false },
  } as const;
  return { ...body, sha256: evaluatorDigest(body) };
}
