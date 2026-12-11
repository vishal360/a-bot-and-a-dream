import { expect, test } from 'bun:test';
import { BAR_MS, boundaryReclaims, screenBoundaryDevelopment } from '../src/btc-funding-boundary-screen';
import { fundingBoundaryPlan, verifyFundingBoundaryPlan } from '../scripts/btc-funding-boundary-screen';
import { researchHash, researchJson } from '../src/research-lab';
import { sha256Hex } from '../src/research-trials';

function fixture(count: number) {
  return Array.from({ length: count }, (_, index) => ({ openTime: index * BAR_MS, closeTime: (index + 1) * BAR_MS - 1,
    open: 100, high: 200, low: 50, close: 100, volume: 1 }));
}

test('waits for the reclaim bar, uses the next opening proxy and never exits on the exclusive end', () => {
  const bars = fixture(21);
  bars[11].close = 99.9;
  bars[12].close = 99.94;
  bars[17].close = 99.9;
  bars[18].close = 99.94;
  expect(boundaryReclaims(bars, 0, 0)).toEqual([{ entryIndex: 13, exitIndex: 16 }]);
  expect(boundaryReclaims(bars, 0, 30)).toEqual([]);
  expect(boundaryReclaims(bars.slice(0, 16), 0, 0)).toEqual([]);
  const extraBars = fixture(23);
  extraBars.splice(0, 21, ...bars);
  expect(boundaryReclaims(extraBars, 0, 30)).toEqual([{ entryIndex: 19, exitIndex: 22 }]);
  expect(boundaryReclaims(extraBars.map((bar, ladder) => ladder >= 13 ? { ...bar, close: 150 } : bar), 0, 0))
    .toEqual([{ entryIndex: 13, exitIndex: 16 }]);
});

test('refuses a gap even when it is outside the signal lookback and requires the positive move', () => {
  const bars = fixture(30);
  bars[11].close = 99.9;
  bars[12].close = 99.93;
  expect(boundaryReclaims(bars, 0, 0)).toEqual([]);
  bars[26].openTime++;
  expect(() => boundaryReclaims(bars, 0, 0)).toThrow('Invalid BTC five-minute bar');
});

test('separates frequency from price and costs, and charges both sides of the cycle', () => {
  const bars = fixture(90 * 24 * 12);
  bars[11].close = 99.9;
  bars[12].close = 99.94;
  bars[16].open = 100.15;
  const report = screenBoundaryDevelopment(bars, 0);
  const results = report.blocks[0].scenarios.map(row => row.candidate);
  expect(results.map(row => row.cycles)).toEqual([1, 1, 1]);
  expect(results[0].meanGrossCycleBps).toBeCloseTo(15, 10);
  expect(results[0].meanNetCycleBps).toBeCloseTo(54985 / 5001, 10);
  expect(results[2].meanNetCycleBps).toBeLessThan(0);
  expect(report.blocks[1].trips.candidate).toEqual([]);
  expect(report.verdict).toBe('park');
  expect(report.reasons).toContain('insufficient-opportunities');
});

test('keeps a sealed campaign readable while blocking a fresh run on different engine sources', () => {
  const { hash: _hash, ...engine } = fundingBoundaryPlan().engine;
  const older = { ...engine, runtime: 'bun:1.3.0' };
  const plan = fundingBoundaryPlan({ ...older, hash: researchHash(older) });
  const bytes = Buffer.from(`${researchJson(plan)}\n`), pin = sha256Hex(bytes);
  expect(verifyFundingBoundaryPlan(bytes, pin, 'inspect')).toEqual(plan);
  expect(() => verifyFundingBoundaryPlan(bytes, pin, 'run')).toThrow('differs from the freeze');
  expect(() => verifyFundingBoundaryPlan(bytes, 'c'.repeat(64), 'inspect')).toThrow('plan pin mismatch');
});
