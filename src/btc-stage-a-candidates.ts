/** Fixed candle-only hypotheses for the first funded Lighter development family. */
export const FUNDED_DEVELOPMENT_RULES = ['btc-hourly-trend-breadth-v1', 'btc-hourly-failed-auction-v1'] as const;
export type FundedDevelopmentRule = typeof FUNDED_DEVELOPMENT_RULES[number];
type Hour = { high: bigint; low: bigint; close: bigint };

export function fundedDevelopmentSchedule(bars: readonly Hour[], rule: FundedDevelopmentRule) {
  const lookback = rule === 'btc-hourly-trend-breadth-v1' ? 8 : 6;
  let entry = -1, target = false;
  const positions = bars.map((bar, i) => {
    const atOpen = target;
    if (target) {
      // This close schedules the exit at the following open. An exit consumes this decision.
      if (i >= entry + 4 || (rule === 'btc-hourly-trend-breadth-v1' && bar.close <= bars[i - 1].close && bars[i - 1].close <= bars[i - 2].close)) target = false;
    } else if (i >= lookback) {
      const prior = bars.slice(i - lookback, i);
      if (rule === 'btc-hourly-trend-breadth-v1') {
        const rising = prior.filter((b, j) => b.close < bars[i - lookback + j + 1].close).length;
        target = rising >= 6 && bar.close * 10_000n >= prior[0].close * 10_035n;
      } else {
        const floor = prior.reduce((lowest, b) => b.low < lowest ? b.low : lowest, prior[0].low);
        target = bar.low < floor && bar.close > floor && (bar.close - bar.low) * 4n >= (bar.high - bar.low) * 3n;
      }
      if (target) entry = i;
    }
    return atOpen;
  });
  return { positions, first: lookback + 1 };
}
