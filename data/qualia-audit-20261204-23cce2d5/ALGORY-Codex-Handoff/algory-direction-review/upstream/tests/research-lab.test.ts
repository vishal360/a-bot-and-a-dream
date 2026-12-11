import { describe, expect, test } from 'bun:test';
import { ResearchLab, runResearch, validateResearchRequest } from '../src/research-lab';
import { StrategyRegistry } from '../src/strategies/registry';
import type { Kline } from '../src/backtest-klines';
import { channelTrendResearchV1 } from '../src/strategies/research';

function registry() {
  const r = new StrategyRegistry();
  r.register({ id: 'fixture-cycle', name: 'Cycle fixture', description: 'Deterministic fixture; no network', params: [],
    evaluate: ctx => ctx.position ? { action: 'close', fraction: 1, rationale: 'exit' } : { action: 'open', side: 'buy', rationale: 'entry' } });
  r.register(channelTrendResearchV1);
  return r;
}
function bars(n = 1000, step = 1000): Kline[] {
  return Array.from({ length: n }, (_, i) => ({ openTime: 1704067200000 + i * step, closeTime: 1704067200000 + (i + 1) * step - 1,
    open: 100 + i * .01, high: 101 + i * .01, low: 99 + i * .01, close: 100.005 + i * .01, volume: 10 }));
}
function request(n = 1000) {
  return { klines: bars(n), dataset: { name: 'fixture', venue: 'Unverified venue', symbol: 'BTCUSDT', product: 'spot' as const, declared: 'User fixture, not independently verified' },
    strategyId: 'fixture-cycle', params: {}, capital: 1000, feeBps: 0, spreadBps: 0, notionalPerOrderUsd: 100, mode: 'quick' as 'quick' | 'walk-forward' | 'stress' };
}

describe('honest unified research lab', () => {
  test('deterministic serializable screen with identities, costs and complete analytics', () => {
    const x = request(), copy = JSON.stringify(x), lab = new ResearchLab(registry());
    const a = lab.run(x), b = lab.run(x);
    expect(a).toEqual(b); expect(JSON.stringify(x)).toBe(copy);
    expect(a.liveApproved).toBe(false); expect(a.label).toBe('screen-only'); expect(a.status).toBe('screen-positive');
    expect(a.dataset.provenance).toBe('user-supplied-unverified'); expect(a.datasetHash).toHaveLength(64); expect(a.strategyHash).toHaveLength(64);
    expect(a.quality).toMatchObject({ count: 1000, gaps: 0, duplicates: 0, cadenceMs: { min: 1000, median: 1000, max: 1000 } });
    expect(a.baseline!.tradeCount).toBe(500);
    expect(a.baseline!.monthlyPnl.reduce((s, m) => s + m.pnl, 0)).toBeCloseTo(a.baseline!.netPnl, 8);
    expect(a.baseline!.diagnostics.expectancyUsd).toBeCloseTo(a.baseline!.netPnl / 500, 8);
    expect(a.baseline!.uncertainty.independentSampleCount).toBeNull(); expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    x.klines[0].close += .1;
    expect(lab.run(x).datasetHash).not.toBe(a.datasetHash);
  });
  test('strict bounds, dates, OHLC, finite params and no implicit synthetic data', () => {
    const r = registry();
    for (const patch of [{ capital: NaN }, { feeBps: 1.501 }, { spreadBps: Infinity }, { notionalPerOrderUsd: 1001 }, { params: { x: NaN } }, { dataset: { ...request().dataset, declared: '' } }, { demo: 'yes' }, { unexpected: true }]) {
      expect(() => runResearch(r, { ...request(2), ...patch })).toThrow();
    }
    expect(() => runResearch(r, { ...request(2), klines: undefined })).toThrow();
    expect(() => runResearch(r, { ...request(2), klines: Array(100001).fill(bars(1)[0]) })).toThrow();
    for (const patch of [{ openTime: '2024-01-01' }, { closeTime: NaN }, { high: 1 }, { volume: -1 }, { low: 0 }]) {
      const x = request(2); Object.assign(x.klines[0], patch); expect(() => runResearch(r, x)).toThrow();
    }
    const empty = runResearch(r, { ...request(0) }); expect(empty.status).toBe('insufficient'); expect(empty.baseline).toBeNull(); expect(empty.demo).toBe(false);
  });
  test('reject chronology without repairing and report gaps honestly', () => {
    const x = request(10); x.klines[3] = { ...x.klines[2] };
    const a = runResearch(registry(), x); expect(a.status).toBe('rejected'); expect(a.quality.duplicates).toBe(1); expect(a.baseline).toBeNull();
    const y = request(10); y.klines.splice(4, 1);
    const b = runResearch(registry(), y); expect(b.quality.gaps).toBe(1); expect(b.quality.missingTimeMs).toBe(1000);
  });
  test('minute research rejects coarse/subsecond sampling and reports genuine warmup', () => {
    for (const step of [500, 6000, 60000]) {
      const a = runResearch(registry(), { ...request(), strategyId: channelTrendResearchV1.id, klines: bars(1000, step) });
      expect(a.status).toBe('insufficient'); expect(a.baseline).toBeNull(); expect(a.warnings.join(' ')).toContain('Unsupported sampling');
    }
    const warm = runResearch(registry(), { ...request(100), strategyId: channelTrendResearchV1.id });
    expect(warm.status).toBe('insufficient'); expect(warm.baseline!.diagnostics.warmupDecisions).toBe(100);
  });
  test('walkforward exactly three frozen-parameter disjoint tests and metadata-only train', () => {
    const x = request(1003); x.mode = 'walk-forward';
    const a = runResearch(registry(), x); expect(a.baseline).toBeNull(); expect(a.folds).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const f = a.folds[i]; expect(f.train.qualification).toBe('not-performed'); expect(f.test.capital).toBe(1000);
      expect(Date.parse(f.train.end)).toBeLessThan(Date.parse(f.test.start));
      if (i) expect(Date.parse(a.folds[i - 1].test.end)).toBeLessThan(Date.parse(f.test.start));
      const standalone = runResearch(registry(), { ...x, mode: 'quick', klines: x.klines.slice(Math.floor(1003 * (i + 1) / 4), Math.floor(1003 * (i + 2) / 4)) });
      expect(f.test).toEqual(standalone.baseline!);
    }
    expect(runResearch(registry(), { ...request(399), mode: 'walk-forward' }).status).toBe('insufficient');
  });
  test('adverse costs real and capped; extra delay explicitly unavailable', () => {
    const a = runResearch(registry(), { ...request(), mode: 'stress', feeBps: 70, spreadBps: 60 });
    expect(a.stress).toHaveLength(3); expect(a.stress[1].evaluation!.diagnostics.costs).toMatchObject({ feeBps: 100, spreadBps: 100 });
    expect(a.stress[1].evaluation!.netPnl).toBeLessThan(a.baseline!.netPnl);
    expect(a.stress[2]).toMatchObject({ available: false, evaluation: null }); expect(a.liveApproved).toBe(false);
  });
  test('bounded output, full analytics and first/last equity preserved', () => {
    const a = runResearch(registry(), request(5000)); const e = a.baseline!;
    expect(e.trades).toHaveLength(1000); expect(e.tradeCount).toBe(2500); expect(e.tradesTruncated).toBe(true);
    expect(e.equity).toHaveLength(2000); expect(e.equityCount).toBe(5000); expect(e.equityTruncated).toBe(true);
    expect(e.equity.at(-1)!.value).toBe(e.finalEquity);
    expect(e.diagnostics.expectancyUsd! * e.tradeCount).toBeCloseTo(e.netPnl, 8);
  });
  test('future extension cannot change earlier trades or equity (except terminal liquidation)', () => {
    const r = registry(), a = runResearch(r, request(100)), b = runResearch(r, request(200));
    expect(a.baseline!.trades.slice(0, -1)).toEqual(b.baseline!.trades.slice(0, 49));
    expect(a.baseline!.equity.slice(0, -1)).toEqual(b.baseline!.equity.slice(0, 99));
  });
  test('evaluation errors and absent funding cannot masquerade as positive evidence', () => {
    const r = registry(); r.register({ id: 'error-fixture', name: 'Error', description: 'throws', params: [], evaluate() { throw new Error('fixture'); } });
    const a = runResearch(r, { ...request(10), strategyId: 'error-fixture' }); expect(a.status).toBe('insufficient'); expect(a.baseline!.diagnostics.evaluationErrors).toBe(10);
    r.register({ id: 'funding-fixture', name: 'Funding', description: 'needs funding', params: [], fundingDependent: true, evaluate: () => ({ action: 'hold', rationale: 'hold' }) });
    expect(runResearch(r, { ...request(10), strategyId: 'funding-fixture' }).baseline).toBeNull();
  });
  test('long minute-research replay keeps the actual observed window within its contract', () => {
    const r = registry();
    r.register({ id: 'research-window-fixture', name: 'Window fixture', description: 'Checks research context size', params: [], evaluate(ctx) {
      if (ctx.window.length > 3600 || ctx.window.some(s => Date.parse(s.time) > Date.parse(ctx.now))) throw new Error('Invalid observed window');
      return ctx.position ? { action: 'close', fraction: 1, rationale: 'exit' } : { action: 'open', side: 'buy', rationale: 'entry' };
    } });
    const a = runResearch(r, { ...request(4100), strategyId: 'research-window-fixture' });
    expect(a.baseline!.diagnostics.evaluationErrors).toBe(0); expect(a.baseline!.tradeCount).toBe(2050);
  });
  test('explicit demo is labeled and never generated; validated copy isolates input', () => {
    const x = request(10), validated = validateResearchRequest(x, registry()); validated.klines[0].open = 2;
    expect(x.klines[0].open).toBe(100);
    const a = runResearch(registry(), { ...x, demo: true }); expect(a.demo).toBe(true); expect(a.warnings.join(' ')).toContain('EXPLICIT DEMO');
    expect(a.dataset.provenance).toBe('user-declared-synthetic-or-demo'); expect(a.evidenceLabel).toBe('synthetic-or-demo');
    expect(a.engineHash).toHaveLength(64); expect(a.requestHash).toHaveLength(64);
    const reordered = Object.fromEntries(Object.entries({ ...x, demo: true }).reverse());
    expect(runResearch(registry(), reordered)).toEqual(a);
  });
});
