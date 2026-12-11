/** The old half of Lighter's documented two-candle rollover is the closed row. */
import { evaluatorDigest } from './btc-execution-evaluator';
import { BUCKET_MS, validateRow } from './lighter-candles';

type Envelope = { channel: string; type: string; timestamp: number; candles: unknown[] };
export const LIGHTER_BTC_CANDLE_SPANS = { '5m': BUCKET_MS, '1h': 12 * BUCKET_MS } as const;
export type LighterBtcCandleResolution = keyof typeof LIGHTER_BTC_CANDLE_SPANS;
const epochMs = (n: number) => Number.isSafeInteger(n) && n >= 1e12 && n <= 8.64e15;

// Single-row publications never finalize a candle. The venue may still publish
// the last known bucket just after the boundary, before its explicit rollover.
export const BTC_CANDLE_PUBLICATION_POLICY = 'bounded-pre-rollover/v2';
export function readBtcCandlePublication(raw: unknown, timestamp: number, receivedMs: number,
  resolution: LighterBtcCandleResolution, lastOpenMs?: number) {
  const row = validateRow(raw), span = LIGHTER_BTC_CANDLE_SPANS[resolution];
  const closeMs = row.t + span;
  const pendingRollover = row.t === lastOpenMs && timestamp < closeMs + 30_000;
  if (!epochMs(timestamp) || !epochMs(receivedMs) || timestamp > receivedMs || row.t % span || row.t > timestamp ||
      (lastOpenMs !== undefined && row.t < lastOpenMs) || (timestamp >= closeMs && !pendingRollover)) {
    throw new Error('Invalid BTC forming candle bucket or publication clock');
  }
  return row;
}

export function readLighterBtcCandleRollover(raw: unknown, receivedMs: number, resolution: LighterBtcCandleResolution = '5m') {
  const frame = raw as Envelope;
  if (frame?.channel !== `candle:1:${resolution}` || frame.type !== 'update/candle') return null;
  if (!Array.isArray(frame.candles) || frame.candles.length < 1 || frame.candles.length > 2 ||
      !epochMs(frame.timestamp) || !epochMs(receivedMs) || frame.timestamp > receivedMs) throw new Error('Invalid BTC candle update or clocks');
  if (frame.candles.length === 1) return null;
  const [closed, next] = frame.candles.map(validateRow);
  const span = LIGHTER_BTC_CANDLE_SPANS[resolution], closeMs = closed.t + span;
  if (closed.t % span || next.t !== closeMs || frame.timestamp < closeMs || frame.timestamp >= closeMs + span ||
      closed.i >= next.i) throw new Error('Invalid BTC candle rollover chronology');
  return { closeMs, venueTimestampMs: frame.timestamp, receivedMs, arrivalAfterCloseMs: receivedMs - closeMs,
    closed, nextOpenMs: next.t, frameSha256: evaluatorDigest(raw) };
}
