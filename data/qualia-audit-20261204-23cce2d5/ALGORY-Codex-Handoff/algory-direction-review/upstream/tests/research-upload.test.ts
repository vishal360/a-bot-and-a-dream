import { test, expect } from 'bun:test';
import { parseDataset } from '../src/web/ResearchLab';
const legacy = (minutes: number[]) => minutes.map(minute => ({ time: new Date(1700000000000 + minute * 60000).toISOString(), open: 100, high: 101, low: 99, close: 100 }));
test('legacy upload preserves missing intervals instead of stretching fictitious observed candles', () => {
  const parsed = parseDataset(legacy([0,1,2,4,5]));
  expect(parsed.klines.every(k => k.closeTime - k.openTime === 59999)).toBe(true);
  expect(parsed.klines.slice(1).filter((k,i) => k.openTime > parsed.klines[i].closeTime + 1)).toHaveLength(1);
  expect(parsed.notes).toContain('unknown');
});
test('ambiguous legacy cadence overlap is rejected and explicit timestamp candles retain gaps', () => {
  expect(() => parseDataset(legacy([0,1,3,5]))).toThrow();
  const parsed = parseDataset(legacy([0,1,2,4,5]));
  expect(parseDataset(parsed.klines).klines).toEqual(parsed.klines);
});
