/** Reproduce Qualia's predeclared signals from exact historical prices, without scoring. */
import { HISTORY_HOUR_MS } from './btc-history-screen';
import { units } from './paper-math';

const DAY = 24 * HISTORY_HOUR_MS;
const RULES = ['breakout', 'daily_sma', 'pullback'] as const;
const COLUMNS = ['open_time_ms', 'decision_time_ms', 'daily_ready', 'daily_uptrend', ...RULES.flatMap(rule =>
  ['position', 'decision', 'entry_signal', 'exit_signal'].map(suffix => `${rule}_${suffix}`))].join(',');
const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);
type PriceBar = { time: number; open: string; high: string; low: string; close: string };

export function reproduceBtcHistorySchedule(bars: readonly PriceBar[]) {
  if (!bars.length) throw new Error('Historical schedule requires at least one hour');
  const pastHours: { high: bigint; low: bigint; close: bigint }[] = [];
  const dailyCloses: bigint[] = [];
  let hoursThisDay = 0, previousTime: number | undefined;
  let breakout = 0, trend = 0, pullback = 0;
  const rows = bars.map((bar, index) => {
    if (!Number.isSafeInteger(bar.time) || bar.time < 0 || bar.time % HISTORY_HOUR_MS ||
        (previousTime !== undefined && bar.time !== previousTime + HISTORY_HOUR_MS)) {
      throw new Error(`Discontinuous historical schedule at row ${index + 1}`);
    }
    if (bar.time % DAY === 0) hoursThisDay = 0;
    previousTime = bar.time;
    hoursThisDay++;
    const [open, high, low, close] = [bar.open, bar.high, bar.low, bar.close].map(value => units(value, 8));
    if (low <= 0n || open < low || open > high || close < low || close > high) {
      throw new Error(`Invalid historical OHLC at row ${index + 1}`);
    }
    if ((bar.time + HISTORY_HOUR_MS) % DAY === 0 && hoursThisDay === 24) {
      dailyCloses.push(close);
      if (dailyCloses.length > 100) dailyCloses.shift();
    }
    const ready = dailyCloses.length === 100;
    const dailySum = ready ? sum(dailyCloses) : 0n;
    const uptrend = ready && dailyCloses.at(-1)! * 100n > dailySum;
    const opened = [breakout, trend, pullback];
    if (breakout && pastHours.length >= 12 && pastHours.slice(-12).every(previous => close < previous.low)) breakout = 0;
    else if (!breakout && pastHours.length === 24 && pastHours.every(previous => close > previous.high)) breakout = 1;
    trend = Number(ready && sum(dailyCloses.slice(-20)) * 5n > dailySum);
    if (pastHours.length === 24) {
      const closes = pastHours.map(item => item.close);
      const total = sum(closes);
      const distance = total - 24n * close;
      // Compare against two population standard deviations with integer arithmetic.
      const varianceNumerator = 24n * sum(closes.map(value => value * value)) - total * total;
      if (pullback && (!uptrend || distance <= 0n)) pullback = 0;
      else if (!pullback && uptrend && distance > 0n && distance * distance > 4n * varianceNumerator) pullback = 1;
    } else if (pullback && !uptrend) pullback = 0;
    pastHours.push({ high, low, close });
    if (pastHours.length > 24) pastHours.shift();
    const ended = [breakout, trend, pullback];
    return [bar.time, bar.time + HISTORY_HOUR_MS, Number(ready), Number(uptrend), ...opened.flatMap((position, i) =>
      [position, ended[i], Number(position === 0 && ended[i] === 1), Number(position === 1 && ended[i] === 0)])].join(',');
  });
  return [COLUMNS, ...rows];
}

export function verifyBtcHistorySchedule(bars: readonly PriceBar[], archivedCsv: string) {
  const archived = archivedCsv.trimEnd().split(/\r?\n/);
  const expected = reproduceBtcHistorySchedule(bars);
  if (archived.length !== expected.length) throw new Error('Qualia schedule length mismatch');
  const mismatch = expected.findIndex((row, i) => row !== archived[i]);
  if (mismatch >= 0) throw new Error(`Imported Qualia schedule differs from the causal rules at CSV line ${mismatch + 1}`);
}
