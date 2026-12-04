import { expect, test } from 'bun:test';
import { measureBtcDisplayedCosts } from '../src/btc-displayed-costs';

function quote(seq: number, receivedMs: number, bid: string, ask: string, askSize = '0.01') {
  return { seq, receivedMs, publicationMs: receivedMs, bids: [{ price: bid, size: '0.02' }],
    asks: [{ price: ask, size: askSize }, { price: '100.4', size: '0.02' }] };
}

const projection = {
  request: { fromMs: 500, toMs: 4500, sizeDecimals: 3, priceDecimals: 1, levels: 2, maxObservations: 10 },
  sha256: 'a'.repeat(64), archiveAuditSha256: 'b'.repeat(64),
  observations: [quote(1, 900, '95.0', '100.3'), quote(2, 1100, '95.0', '100.3'), quote(3, 1900, '99.9', '100.1'),
    quote(4, 3300, '99.8', '100.2', '0.02'), quote(5, 4300, '95.0', '100.3')],
};

test('uses the last actual book in complete seconds and reports side-specific depth and spread without carrying gaps', () => {
  const report = measureBtcDisplayedCosts(projection, ['0.015', '0.025']);
  expect(report).toMatchObject({ sampledSeconds: 2, unsampledSeconds: 1, executionQualified: false,
    projectionSha256: projection.sha256, archiveAuditSha256: projection.archiveAuditSha256 });
  expect(report.spreadBps?.p50).toBeCloseTo(20, 8);
  expect(report.spreadBps?.p95).toBeCloseTo(40, 8);
  expect(report.sizes[0].buy.conditionalCostFromMidBps?.p50).toBeCloseTo(20, 8);
  expect(report.sizes[0].sell.conditionalCostFromMidBps?.p50).toBeCloseTo(10, 8);
  expect(report.sizes[1].sell).toEqual({ fullDisplayed: 0, shortDisplayed: 2, conditionalCostFromMidBps: null });
  expect(report.sizes[1].buy.fullDisplayed).toBe(2);
  expect(report.sizes[1].buy.conditionalCostFromMidBps?.p95).toBeCloseTo(28, 8);
});

test('rejects invalid sizing and empty complete-second coverage', () => {
  expect(() => measureBtcDisplayedCosts(projection, ['0.01', '0.010'])).toThrow('distinct positive');
  expect(() => measureBtcDisplayedCosts(projection, ['0.0001'])).toThrow('violates precision');
  expect(() => measureBtcDisplayedCosts({ ...projection, observations: [projection.observations[0]] }, ['0.01'])).toThrow('No displayed BTC books');
});
