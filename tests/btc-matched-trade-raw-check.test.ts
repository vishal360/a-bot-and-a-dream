import { expect, test } from 'bun:test';
import { selectTradeRawChecks } from '../scripts/btc-matched-trade-raw-check';

function proposal() {
  return Object.fromEntries(['2026-06-01', '2026-07-01', '2026-08-01'].map(date => {
    const startUs = Date.parse(`${date}T00:00:00.000Z`) * 1000;
    const decisions = Array.from({ length: 287 }, (_, index) => {
      const kept = index !== 1;
      return {
        timeUs: startUs + (index + 1) * 300_000_000,
        priceOpportunity: index < 4,
        filteredOpportunity: kept,
        costProxies: [{ delayMs: 700, worstLegCostMilliBps: index === 0 ? null : 4999 }],
        tradeFlow: { status: 'observed', buyAtoms: kept ? '5' : '1', sellAtoms: '2', timelyCorroboratedTrades: 3 },
      };
    });
    return [date, { decisions }];
  }));
}

test('takes the first fully modeled cost-bounded kept and removed case on each fixed UTC day', () => {
  const checks = selectTradeRawChecks(proposal());
  expect(checks).toHaveLength(6);
  expect(checks.map(({ offset, minutes, kept }) => [offset, minutes, kept])).toEqual([
    [9, 1, false], [14, 1, true], [9, 1, false], [14, 1, true], [9, 1, false], [14, 1, true],
  ]);
});

test('rejects changed decision schedules and contradictions in selected flow evidence', () => {
  const schedule = proposal();
  schedule['2026-07-01'].decisions[3].timeUs += 1;
  expect(() => selectTradeRawChecks(schedule)).toThrow('fixed decision grid');
  const direction = proposal();
  direction['2026-06-01'].decisions[2].tradeFlow.buyAtoms = '1';
  expect(() => selectTradeRawChecks(direction)).toThrow('inconsistent');
});
