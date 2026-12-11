/** Offline next-open price model for an already verified long/flat schedule. */
export const HISTORY_HOUR_MS = 3_600_000;
export const HISTORY_COST_BPS = [2, 5, 10] as const;
export const HISTORY_RULES = ['breakout', 'daily-sma', 'pullback'] as const;
export type HistoryBar = { time: number; open: number; close: number };

export function validateHistoryBars(bars: readonly HistoryBar[]) {
  if (!bars.length) throw new Error('Historical bars are empty');
  for (const [i, bar] of bars.entries()) {
    if (!Number.isSafeInteger(bar.time) || bar.time < 0 || bar.time > 8.64e15 - HISTORY_HOUR_MS || bar.time % HISTORY_HOUR_MS ||
        (i && bar.time !== bars[i - 1].time + HISTORY_HOUR_MS) ||
        !Number.isFinite(bar.open) || bar.open <= 0 || !Number.isFinite(bar.close) || bar.close <= 0) {
      throw new Error(`Invalid or discontinuous historical bar at row ${i + 1}`);
    }
  }
}

/** Positions apply at the row's open, based on the previous completed bar. */
export function scoreHistoryPriceOnly(bars: readonly HistoryBar[], positions: readonly number[], capital: number, costBps: number) {
  validateHistoryBars(bars);
  if (positions.length !== bars.length || !Number.isFinite(capital) || capital <= 0 ||
      !Number.isFinite(costBps) || costBps < 0 || costBps >= 10_000) {
    throw new Error('Invalid historical series, capital or cost');
  }
  const cost = costBps / 10_000;
  let cash = capital, quantity = 0, peak = capital, maxDrawdown = 0;
  let turnover = 0, executionCost = 0, exits = 0, entries = 0, longHours = 0;
  const mark = (value: number) => {
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid historical equity');
    peak = Math.max(peak, value);
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak);
    return value;
  };
  let equity = capital;
  let year = new Date(bars[0].time).getUTCFullYear(), yearStartEquity = capital;
  let nextYear = Date.UTC(year + 1, 0, 1);
  const calendarYears: { year: number; netReturn: number }[] = [];
  for (const [i, bar] of bars.entries()) {
    if (bar.time >= nextYear) {
      calendarYears.push({ year, netReturn: equity / yearStartEquity - 1 });
      yearStartEquity = equity;
      year++;
      nextYear = Date.UTC(year + 1, 0, 1);
    }
    const target = positions[i];
    if (target !== 0 && target !== 1) throw new Error(`Invalid target at row ${i + 1}`);
    // Include next-open gaps and the immediate impact of fees in the event grid.
    mark(cash + quantity * bar.open);
    if (target === 1 && quantity === 0) {
      const notional = cash / (1 + cost);
      quantity = notional / bar.open;
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Invalid historical position');
      cash = 0;
      executionCost += notional * cost;
      turnover += notional;
      entries++;
    } else if (target === 0 && quantity > 0) {
      const notional = quantity * bar.open;
      cash = notional * (1 - cost);
      executionCost += notional * cost;
      turnover += notional;
      quantity = 0;
      exits++;
    }
    longHours += target;
    mark(cash + quantity * bar.open);
    equity = mark(cash + quantity * bar.close);
  }
  if (!Number.isFinite(turnover) || !Number.isFinite(executionCost)) throw new Error('Historical accounting overflow');
  calendarYears.push({ year, netReturn: equity / yearStartEquity - 1 });
  return { equity, netReturn: equity / capital - 1, maxDrawdown, entries, closedTrades: exits, calendarYears,
    openAtEnd: quantity > 0, exposure: longHours / bars.length, turnover: turnover / capital, executionCost };
}
