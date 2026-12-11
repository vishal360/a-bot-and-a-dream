import type { BookIocEconomicsInput, EconomicCycle } from '../../src/btc-book-ioc-economics';

const DAY = 86_400_000, HOUR = 3_600_000;
export const FIXTURE_FROM = Date.UTC(2026, 0, 1);
export const FIXTURE_CAPITAL = 10_000_000_000;
const timeNs = (ms: number) => String(BigInt(ms) * 1_000_000n);

export function bookIocEconomicsFixture(days = 90, cycles = 30): BookIocEconomicsInput {
  const build = (i: number, control: boolean): EconomicCycle => {
    const entryDecisionMs = FIXTURE_FROM + (i + 1) * DAY - 900_000;
    const exitDecisionMs = entryDecisionMs + 1_800_000;
    return {
      entryDecisionMs, exitDecisionMs, holdingPathProven: true,
      entry: { state: 'fill', fill: { receiptNs: timeNs(entryDecisionMs + 700), filledAtoms: '1500', quoteMicros: '1500000000', feeMicros: '100' } },
      exit: { state: 'fill', fill: { receiptNs: timeNs(exitDecisionMs + 700), filledAtoms: '1500',
        quoteMicros: String((control ? 1_499_000_000 : 1_501_000_000) + (i % 5) * 1000), feeMicros: '120' } },
    };
  };
  return {
    fromMs: FIXTURE_FROM, toMs: FIXTURE_FROM + days * DAY, initialCapitalMicros: FIXTURE_CAPITAL,
    candidate: Array.from({ length: cycles }, (_, i) => build(i, false)),
    control: Array.from({ length: cycles }, (_, i) => build(i, true)),
    marks: Array.from({ length: cycles }, (_, i) => {
      const timeMs = FIXTURE_FROM + (i + 1) * DAY;
      return { timeMs, publicationNs: timeNs(timeMs - 100), receiptNs: timeNs(timeMs - 50), bidPriceAtoms: '1000000' };
    }),
    settlementBounds: Array.from({ length: days * 24 - 1 }, (_, i) => ({
      timeMs: FIXTURE_FROM + (i + 1) * HOUR, lowMicrosPerBtc: i % 24 === 23 ? '-1000000' : '0',
      highMicrosPerBtc: i % 24 === 23 ? '1000000' : '0',
    })),
    fundingScenario: 'low',
    bootstrap: { confidenceBps: 9500, meanBlockPeriods: 7, replications: 2000, seed: 20261205,
      minimumPeriods: Math.min(90, days), minimumTrades: Math.min(25, cycles) },
  };
}
