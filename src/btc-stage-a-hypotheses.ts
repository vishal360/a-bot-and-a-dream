/** Fixed hourly dip hypothesis for the June-August Lighter development tape, with its price-only control. */
export const DIP_RULES = ['btc-hourly-dip-funding-v1', 'btc-hourly-dip-price-v1'] as const;
export type DipRule = typeof DIP_RULES[number];
type Hour = { high: bigint; close: bigint; lowFunding: bigint };

const WARMUP = 24, HOLD_HOURS = 3, DROP_BPS = 50n;

/**
 * At an hour's close, a flat target turns long after a close-to-close fall of at least 50 bps.
 * The funding variant also requires the hour's opening boundary to have cost a long nothing
 * under the conservative funding bound. That boundary settles before the decision. The
 * target holds for three opens; the exit consumes its decision, so there is no same-close re-entry.
 */
export function dipSchedule(bars: readonly Hour[], rule: DipRule) {
  let entry = -1, target = false;
  const positions = bars.map((bar, i) => {
    const atOpen = target;
    if (target) {
      if (i >= entry + HOLD_HOURS) target = false;
    } else if (i >= WARMUP) {
      const fell = bar.close * 10_000n <= bars[i - 1].close * (10_000n - DROP_BPS);
      target = fell && (rule === 'btc-hourly-dip-price-v1' || bar.lowFunding >= 0n);
      if (target) entry = i;
    }
    return atOpen;
  });
  return { positions, first: WARMUP + 1 };
}

/** Second fixed hypothesis on the same tape, frozen after the dip preview parked on trade counts. */
export const RELIEF_RULES = ['btc-hourly-dip-funding-relief-v1', 'btc-hourly-dip-shallow-price-v1'] as const;
export type ReliefRule = typeof RELIEF_RULES[number];
const RELIEF_DROP_BPS = 25n;

/**
 * A flat target turns long after a close-to-close fall of at least 25 bps. The funding variant
 * also requires the conservative long cash flow at this hour's opening boundary to be no worse
 * than the median of the 24 preceding boundaries: a selloff without rising cost to hold longs.
 * Same three-open hold, consumed exit close and 24-hour warmup as the dip rules.
 */
export function reliefSchedule(bars: readonly Hour[], rule: ReliefRule) {
  let entry = -1, target = false;
  const positions = bars.map((bar, i) => {
    const atOpen = target;
    if (target) {
      if (i >= entry + HOLD_HOURS) target = false;
    } else if (i >= WARMUP) {
      const fell = bar.close * 10_000n <= bars[i - 1].close * (10_000n - RELIEF_DROP_BPS);
      let relief = true;
      if (rule === 'btc-hourly-dip-funding-relief-v1') {
        const prior = bars.slice(i - WARMUP, i).map(row => row.lowFunding).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
        // Twice the value against the sum of the two middle values keeps the even-count median exact.
        relief = bar.lowFunding * 2n >= prior[WARMUP / 2 - 1] + prior[WARMUP / 2];
      }
      target = fell && relief;
      if (target) entry = i;
    }
    return atOpen;
  });
  return { positions, first: WARMUP + 1 };
}

/** Third fixed hypothesis, the first on the March-May tape. */
export const BREAKOUT6_RULES = ['btc-hourly-breakout6-funding-v1', 'btc-hourly-breakout6-price-v1'] as const;
export type Breakout6Rule = typeof BREAKOUT6_RULES[number];
const BREAKOUT_LOOKBACK = 6;

/**
 * A flat target turns long when an hour closes above the highest high of the six prior hours.
 * The funding variant also requires the conservative long cash flow at this hour's opening
 * boundary to be no worse than the median of the 24 preceding boundaries: a breakout without
 * rising cost to hold longs. Same three-open hold, consumed exit close and 24-hour warmup.
 */
export function breakout6Schedule(bars: readonly Hour[], rule: Breakout6Rule) {
  return breakoutSchedule(bars, BREAKOUT_LOOKBACK, rule === 'btc-hourly-breakout6-funding-v1');
}

/** Fourth fixed hypothesis: the same rule with a three-hour lookback, frozen after the six-hour preview parked. */
export const BREAKOUT3_RULES = ['btc-hourly-breakout3-funding-v1', 'btc-hourly-breakout3-price-v1'] as const;
export type Breakout3Rule = typeof BREAKOUT3_RULES[number];

export function breakout3Schedule(bars: readonly Hour[], rule: Breakout3Rule) {
  return breakoutSchedule(bars, 3, rule === 'btc-hourly-breakout3-funding-v1');
}

function breakoutSchedule(bars: readonly Hour[], lookback: number, funding: boolean) {
  let entry = -1, target = false;
  const positions = bars.map((bar, i) => {
    const atOpen = target;
    if (target) {
      if (i >= entry + HOLD_HOURS) target = false;
    } else if (i >= WARMUP) {
      const ceiling = bars.slice(i - lookback, i).reduce((max, row) => row.high > max ? row.high : max, 0n);
      target = bar.close > ceiling && (!funding || fundingNoWorseThanMedian(bars, i));
      if (target) entry = i;
    }
    return atOpen;
  });
  return { positions, first: WARMUP + 1 };
}

function fundingNoWorseThanMedian(bars: readonly Hour[], i: number) {
  const prior = bars.slice(i - WARMUP, i).map(row => row.lowFunding).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  return bars[i].lowFunding * 2n >= prior[WARMUP / 2 - 1] + prior[WARMUP / 2];
}

/** Fifth fixed family: an up-close out of a compressed range, frozen before any look at the August-November 2025 tape. */
export const SQUEEZE_RULES = ['btc-hourly-squeeze-funding-v1', 'btc-hourly-squeeze-price-v1'] as const;
export type SqueezeRule = typeof SQUEEZE_RULES[number];
type RangeHour = Hour & { low: bigint };

/**
 * At an hour's close, a flat target turns long when the six prior hours spanned at most 40% of
 * the 24 prior hours' high-low range (a compressed market) and this close is above the previous
 * close. The funding variant adds the same no-worse-than-median funding condition as the other
 * funding variants. Three-open hold, consumed exit close and 24-hour warmup, as before.
 */
export function squeezeSchedule(bars: readonly RangeHour[], rule: SqueezeRule) {
  const span = (from: number, to: number) => {
    let high = bars[from].high, low = bars[from].low;
    for (let j = from + 1; j < to; j++) {
      if (bars[j].high > high) high = bars[j].high;
      if (bars[j].low < low) low = bars[j].low;
    }
    return high - low;
  };
  let entry = -1, target = false;
  const positions = bars.map((bar, i) => {
    const atOpen = target;
    if (target) {
      if (i >= entry + HOLD_HOURS) target = false;
    } else if (i >= WARMUP) {
      const compressed = span(i - 6, i) * 10n <= span(i - WARMUP, i) * 4n;
      target = compressed && bar.close > bars[i - 1].close &&
        (rule === 'btc-hourly-squeeze-price-v1' || fundingNoWorseThanMedian(bars, i));
      if (target) entry = i;
    }
    return atOpen;
  });
  return { positions, first: WARMUP + 1 };
}

/** Sixth fixed family: a wide hour that closes near its high, frozen before any look at the May-August 2025 tape. */
export const STRONG_CLOSE_RULES = ['btc-hourly-strong-close-funding-v1', 'btc-hourly-strong-close-price-v1'] as const;
export type StrongCloseRule = typeof STRONG_CLOSE_RULES[number];

/**
 * At an hour's close, a flat target turns long when the close sits in the top fifth of the hour's
 * own high-low range and that range is at least the exact median range of the 24 prior hours.
 * The funding variant adds the same no-worse-than-median funding condition. Three-open hold,
 * consumed exit close and 24-hour warmup, as before.
 */
export function strongCloseSchedule(bars: readonly RangeHour[], rule: StrongCloseRule) {
  let entry = -1, target = false;
  const positions = bars.map((bar, i) => {
    const atOpen = target;
    if (target) {
      if (i >= entry + HOLD_HOURS) target = false;
    } else if (i >= WARMUP) {
      const range = bar.high - bar.low;
      const prior = bars.slice(i - WARMUP, i).map(row => row.high - row.low).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
      const wide = range > 0n && range * 2n >= prior[WARMUP / 2 - 1] + prior[WARMUP / 2];
      const strong = (bar.close - bar.low) * 5n >= range * 4n;
      target = wide && strong && (rule === 'btc-hourly-strong-close-price-v1' || fundingNoWorseThanMedian(bars, i));
      if (target) entry = i;
    }
    return atOpen;
  });
  return { positions, first: WARMUP + 1 };
}
