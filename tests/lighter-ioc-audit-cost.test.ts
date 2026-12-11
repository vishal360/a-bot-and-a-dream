import { expect, test } from 'bun:test';
import { withinIocCost, type AuditFill } from '../scripts/lighter-ioc-audit-math';

test('IOC cost admission applies the exact inclusive adverse-cost bound before display rounding', () => {
  const reference = 2n * 100_000n * 100_000_000n;
  const fill: AuditFill = { side: 'buy', status: 'filled', filledAtoms: '1500', quoteMicros: '1500750000',
    feeMicros: '0', costVsMidMilliBps: 5000, costVsCandleMilliBps: 5000 };
  expect(withinIocCost(fill, reference, 5)).toBe(true);
  expect(withinIocCost({ ...fill, quoteMicros: '1500750001' }, reference, 5)).toBe(false);
  expect(withinIocCost({ ...fill, side: 'sell', quoteMicros: '1499250000' }, reference, 5)).toBe(true);
  expect(withinIocCost({ ...fill, side: 'sell', quoteMicros: '1499249999' }, reference, 5)).toBe(false);
});
