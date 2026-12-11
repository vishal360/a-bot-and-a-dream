/** Draft BTC hourly breakout hypothesis (docs/BTC_PREREGISTRATION_DRAFT.md).
 *
 *  Research-only and intentionally UNREGISTERED: it is not a Strategy, is not in the
 *  strategy registry, Fleet, UI, Research Lab or any scored entrypoint, and computes no
 *  fills, prices, costs or P&L. It turns strictly complete, aligned hourly bars into a
 *  long/flat SIGNAL TARGET so the rule can be reviewed and frozen before any scored test.
 *
 *  Rule (fixed parameters, no recursive indicators):
 *  - Bars are complete UTC hours built only from 12 consecutive 5-minute candles.
 *  - Target flat -> signal long when an hour closes above the highest high of the
 *    previous ENTRY_LOOKBACK hours.
 *  - Target long -> signal flat when an hour closes below the lowest low of the previous
 *    EXIT_LOOKBACK hours.
 *  - A missing hour resets history. While the target is long, the first completed bar after
 *    the gap signals flat ("data gap"), and warmup restarts from that bar.
 *
 *  The target is not a position. Actual exposure, and the funding it pays or receives,
 *  persist until a later modeled fill. This module does not price that fill: candle
 *  ranges and next-bar opens alone cannot do so. A screening scenario may use an explicitly
 *  labeled provisional open proxy with declared costs; the execution-evidence holdout must
 *  price fills from qualified quotes observed after the decision plus latency.
 *  No system clock is read; output depends only on the supplied bars. */
import type { Kline } from './backtest-klines';

export const BTC_HOURLY_BREAKOUT = Object.freeze({
  id: 'btc-hourly-breakout-draft', version: 'draft-2', status: 'research-only-unregistered',
  market: { marketId: 1, symbol: 'BTC', product: 'perpetual' }, side: 'long-flat',
  sourceBarMs: 300_000, barMs: 3_600_000, entryLookback: 24, exitLookback: 12,
});
const { sourceBarMs: FIVE, barMs: HOUR, entryLookback: ENTRY, exitLookback: EXIT } = BTC_HOURLY_BREAKOUT;
const WARMUP = Math.max(ENTRY, EXIT);

export type SignalAction = 'warmup' | 'stay-flat' | 'signal-long' | 'stay-long' | 'signal-flat';
export type SignalTarget = 'flat' | 'long';
export type BreakoutSignal = {
  openTime: number; closeTime: number; action: SignalAction; target: SignalTarget; reason: string;
  close: number; entryLevel: number | null; exitLevel: number | null;
  /** Actual length of the current contiguous run of complete hours, including this bar. */
  contiguousRunBars: number;
};

function checkBar(k: Kline, size: number, label: string) {
  const fields = [k?.openTime, k?.closeTime, k?.open, k?.high, k?.low, k?.close, k?.volume];
  if (!k || typeof k !== 'object' || fields.some(v => typeof v !== 'number' || !Number.isFinite(v))) throw new Error(`${label}: non-finite or missing field`);
  if (!Number.isSafeInteger(k.openTime) || k.openTime < 0 || k.openTime % size) throw new Error(`${label}: openTime ${k.openTime} is not aligned`);
  if (!Number.isSafeInteger(k.closeTime) || !Number.isSafeInteger(k.openTime + size - 1)) throw new Error(`${label}: closeTime is not a safe integer timestamp`);
  if (k.closeTime !== k.openTime + size - 1) throw new Error(`${label}: closeTime must be openTime + ${size - 1}`);
  if (k.open <= 0 || k.high <= 0 || k.low <= 0 || k.close <= 0 || k.volume < 0) throw new Error(`${label}: prices must be positive and volume nonnegative`);
  if (k.high < Math.max(k.open, k.close) || k.low > Math.min(k.open, k.close) || k.high < k.low) throw new Error(`${label}: invalid OHLC range`);
}
function checkSeries(bars: Kline[], size: number, label: string) {
  if (!Array.isArray(bars)) throw new Error(`${label}: bars must be an array`);
  // Index every slot: array methods skip holes, so sparse inputs are refused explicitly.
  for (let i = 0; i < bars.length; i++) {
    if (!(i in bars)) throw new Error(`${label} ${i}: sparse array hole`);
    checkBar(bars[i], size, `${label} ${i}`);
    if (i && bars[i].openTime <= bars[i - 1].openTime) throw new Error(`${label} ${i}: bars must be strictly increasing (no duplicates)`);
  }
}

/** Complete UTC hours only: exactly 12 consecutive 5-minute candles. Partial hours are dropped and counted, never filled. */
export function aggregateCompleteHours(fiveMinute: Kline[]): { bars: Kline[]; incompleteHours: number } {
  checkSeries(fiveMinute, FIVE, '5m bar');
  const groups = new Map<number, Kline[]>();
  for (let i = 0; i < fiveMinute.length; i++) {
    const k = fiveMinute[i], hour = Math.floor(k.openTime / HOUR) * HOUR, group = groups.get(hour);
    if (group) group.push(k); else groups.set(hour, [k]);
  }
  const bars: Kline[] = [];
  let incompleteHours = 0;
  for (const [hour, group] of groups) {
    if (group.length !== HOUR / FIVE || group.some((k, i) => k.openTime !== hour + i * FIVE)) { incompleteHours++; continue; }
    const volume = group.reduce((n, k) => n + k.volume, 0);
    if (!Number.isFinite(volume)) throw new Error(`hour ${hour}: volume sum is not finite`);
    bars.push({ openTime: hour, open: group[0].open, high: Math.max(...group.map(k => k.high)), low: Math.min(...group.map(k => k.low)),
      close: group[group.length - 1].close, volume, closeTime: hour + HOUR - 1 });
  }
  return { bars, incompleteHours };
}

/** Deterministic long/flat signal targets, one per supplied complete hour. Uses only earlier bars. */
export function evaluateHourlyBreakout(hours: Kline[]): BreakoutSignal[] {
  checkSeries(hours, HOUR, 'hour bar');
  const out: BreakoutSignal[] = [];
  let history: Kline[] = [], target: SignalTarget = 'flat', run = 0;
  for (let i = 0; i < hours.length; i++) {
    const bar = hours[i], gap = i > 0 && bar.openTime !== hours[i - 1].openTime + HOUR;
    if (gap) { history = []; run = 0; }
    run++;
    const base = { openTime: bar.openTime, closeTime: bar.closeTime, close: bar.close, contiguousRunBars: run };
    if (gap && target === 'long') {
      target = 'flat';
      out.push({ ...base, action: 'signal-flat', target, reason: 'data gap: missing hour before this bar; propose flatten at this first completed observation; history reset', entryLevel: null, exitLevel: null });
    } else if (history.length < WARMUP) {
      out.push({ ...base, action: 'warmup', target, reason: `warmup ${history.length}/${WARMUP} prior contiguous hours`, entryLevel: null, exitLevel: null });
    } else {
      const entryLevel = Math.max(...history.slice(-ENTRY).map(k => k.high)), exitLevel = Math.min(...history.slice(-EXIT).map(k => k.low));
      let action: SignalAction, reason: string;
      if (target === 'flat') {
        if (bar.close > entryLevel) { target = 'long'; action = 'signal-long'; reason = `close above ${ENTRY}-hour high`; }
        else { action = 'stay-flat'; reason = `close not above ${ENTRY}-hour high`; }
      } else if (bar.close < exitLevel) { target = 'flat'; action = 'signal-flat'; reason = `close below ${EXIT}-hour low`; }
      else { action = 'stay-long'; reason = `close not below ${EXIT}-hour low`; }
      out.push({ ...base, action, target, reason, entryLevel, exitLevel });
    }
    history.push(bar);
    if (history.length > WARMUP) history.shift();
  }
  return out;
}
