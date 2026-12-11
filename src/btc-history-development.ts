import { HISTORY_COST_BPS, HISTORY_HOUR_MS, HISTORY_RULES, scoreHistoryPriceOnly, validateHistoryBars, type HistoryBar } from './btc-history-screen';

export const DEVELOPMENT_WINDOW = Object.freeze({ fromMs: Date.UTC(2021, 0, 1), toMs: Date.UTC(2024, 0, 1) });
export const DEVELOPMENT_HOURS = (DEVELOPMENT_WINDOW.toMs - DEVELOPMENT_WINDOW.fromMs) / HISTORY_HOUR_MS;
export const DEVELOPMENT_POLICY = Object.freeze({
  scope: 'binance-btcusdt-price-only-development',
  market: 'Binance USD-M BTCUSDT perpetual',
  capital: 100_000,
  costsBpsOneWay: HISTORY_COST_BPS,
  rules: HISTORY_RULES,
  baselineCostBps: 5,
  positionSizing: 'fully funded at each next-open entry, fixed quantity until exit',
  terminalPolicy: 'mark at the final close; no forced liquidation',
  funding: 'excluded: exact settlement marks have incomplete historical coverage',
  comparators: ['cash', 'buy-and-hold', 'initial cash and hold mix matched to realized exposure', 'ten fixed breakout placebos'],
  decision: 'descriptive development screen; no candidate selection, p-value or promotion',
} as const);
const SEEDS = Array.from({ length: 10 }, (_, index) => String(20261001 + index));
type Rule = typeof HISTORY_RULES[number];
export type DevelopmentData = {
  bars: HistoryBar[];
  schedules: Record<Rule, number[]>;
  placebos: { seed: string; positions: number[] }[];
};

function profile(positions: number[]) {
  const runs: number[] = [];
  let length = 0;
  for (const position of positions) {
    if (position !== 0 && position !== 1) throw new Error('Historical schedule positions must be binary');
    if (position === 1) length++;
    else if (length) { runs.push(length); length = 0; }
  }
  if (length) runs.push(length);
  return JSON.stringify({
    opening: positions[0] ? runs[0] : 0,
    closing: positions.at(-1) ? length : 0,
    lengths: runs.sort((a, b) => a - b),
  });
}

export function validateDevelopmentData(data: DevelopmentData) {
  if (!data || !Array.isArray(data.bars) || data.bars.length !== DEVELOPMENT_HOURS ||
      data.bars[0]?.time !== DEVELOPMENT_WINDOW.fromMs ||
      data.bars.at(-1)?.time !== DEVELOPMENT_WINDOW.toMs - HISTORY_HOUR_MS) {
    throw new Error('Development sample must contain exactly the completed hours from 2021 through 2023 UTC');
  }
  validateHistoryBars(data.bars);
  for (const rule of HISTORY_RULES) {
    if (!Array.isArray(data.schedules?.[rule]) || data.schedules[rule].length !== DEVELOPMENT_HOURS || data.schedules[rule][0] !== 0) {
      throw new Error(`Misaligned development schedule for ${rule}`);
    }
    profile(data.schedules[rule]);
  }
  if (!Array.isArray(data.placebos) || data.placebos.length !== SEEDS.length) throw new Error('Expected all ten frozen development placebos');
  const breakout = profile(data.schedules.breakout);
  for (const [index, placebo] of data.placebos.entries()) {
    if (placebo?.seed !== SEEDS[index] || !Array.isArray(placebo.positions) ||
        placebo.positions.length !== DEVELOPMENT_HOURS || profile(placebo.positions) !== breakout) {
      throw new Error('Development placebo does not preserve the breakout exposure and holding intervals');
    }
  }
}

export function prepareDevelopmentData(bars: HistoryBar[], positionsCsv: string, placeboCsv: string): DevelopmentData {
  const selected = bars.filter(bar => bar.time >= DEVELOPMENT_WINDOW.fromMs && bar.time < DEVELOPMENT_WINDOW.toMs);
  const [header, ...rows] = positionsCsv.trimEnd().split(/\r?\n/);
  const columns = header.split(',');
  const offsets = HISTORY_RULES.map(rule => columns.indexOf(`${rule.replace('-', '_')}_position`));
  if (offsets.some(offset => offset < 0)) throw new Error('Historical rule schedule columns missing');
  const schedules = { breakout: [], 'daily-sma': [], pullback: [] } as DevelopmentData['schedules'];
  for (const [index, bar] of selected.entries()) {
    const fields = rows[index]?.split(',');
    if (fields?.[0] !== String(bar.time)) throw new Error('Historical rule schedule differs from the development timestamps');
    for (const [ruleIndex, rule] of HISTORY_RULES.entries()) schedules[rule].push(Number(fields[offsets[ruleIndex]]));
  }
  const [placeboHeader, ...placeboRows] = placeboCsv.trimEnd().split(/\r?\n/);
  if (placeboHeader !== ['open_time_ms', 'breakout_position', ...SEEDS.map(seed => `seed_${seed}`)].join(',') ||
      placeboRows.length !== DEVELOPMENT_HOURS) throw new Error('Unexpected historical placebo schema');
  const placebos = SEEDS.map(seed => ({ seed, positions: [] as number[] }));
  for (const [index, row] of placeboRows.entries()) {
    const [time, breakout, ...values] = row.split(',');
    if (time !== String(selected[index]?.time) || breakout !== String(schedules.breakout[index]) ||
        values.length !== SEEDS.length || values.some(value => value !== '0' && value !== '1')) {
      throw new Error(`Misaligned development placebos at row ${index + 1}`);
    }
    for (const [i, value] of values.entries()) placebos[i].positions.push(Number(value));
  }
  const data = { bars: selected, schedules, placebos };
  validateDevelopmentData(data);
  return data;
}

export function scoreDevelopment(data: DevelopmentData) {
  validateDevelopmentData(data);
  const score = (positions: number[], costBps: number) => scoreHistoryPriceOnly(data.bars, positions, DEVELOPMENT_POLICY.capital, costBps);
  return HISTORY_COST_BPS.map(costBps => {
    const hold = score(data.bars.map(() => 1), costBps);
    const placebos = data.placebos.map(({ seed, positions }) => ({ seed, result: score(positions, costBps) }));
    const candidates = HISTORY_RULES.map(rule => {
      const result = score(data.schedules[rule], costBps);
      const exposureMatchedMixReturn = result.exposure * hold.netReturn;
      return { rule, result, exposureMatchedMixReturn, excessVsCash: result.netReturn, excessVsHold: result.netReturn - hold.netReturn,
        excessVsExposureMatchedMix: result.netReturn - exposureMatchedMixReturn,
        breakoutPlaceboExcess: rule === 'breakout' ? placebos.map(({ seed, result: placebo }) => ({ seed, excess: result.netReturn - placebo.netReturn })) : null };
    });
    return { costBps, hold, placebos, candidates };
  });
}
