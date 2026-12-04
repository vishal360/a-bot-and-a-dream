/** Describe the draft's target decisions on the Binance hourly proxy. No fills or P&L. */
import { readFileSync } from 'node:fs';
import { evaluateHourlyBreakout } from '../src/btc-hourly-breakout';

const bars = JSON.parse(readFileSync(process.argv[2] ?? 'data/qualia-btc-history/bars.json', 'utf8'));
const signals = evaluateHourlyBreakout(bars);
const years = new Map<number, { bars: number; entries: number; exits: number; longTargets: number }>();
for (const signal of signals) {
  const year = new Date(signal.openTime).getUTCFullYear();
  const counts = years.get(year) ?? { bars: 0, entries: 0, exits: 0, longTargets: 0 };
  counts.bars++;
  counts.entries += Number(signal.action === 'signal-long');
  counts.exits += Number(signal.action === 'signal-flat');
  counts.longTargets += Number(signal.target === 'long');
  years.set(year, counts);
}
console.table(Array.from(years, ([year, counts]) => ({
  year, ...counts, longTargetPct: (100 * counts.longTargets / counts.bars).toFixed(1),
})));
