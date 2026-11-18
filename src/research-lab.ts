import { replayKlines, type Kline, type KlineReplayResult } from './backtest-klines';
import { artifactHash, StrategyRegistry } from './strategies/registry';
import { validateParams } from './strategies/types';
import { readFileSync } from 'node:fs';

/** Stable JSON identity, independent of object key insertion order; arrays retain supplied order. */
export function researchJson(value: unknown): string {
  const sort = (x: any): any => Array.isArray(x) ? x.map(sort) : x && typeof x === 'object'
    ? Object.fromEntries(Object.keys(x).sort().map(key => [key, sort(x[key])])) : x;
  return JSON.stringify(sort(value));
}
export const researchHash = (value: unknown) => new Bun.CryptoHasher('sha256').update(researchJson(value)).digest('hex');
export type ResearchEngineIdentity = { hash: string; version: 'research-evidence-v1'; runtime: string; platform: string; arch: string; sources: { file: string; sha256: string }[] };
export function researchEngineIdentity(): ResearchEngineIdentity {
  const sources = ['research-lab.ts', 'backtest-klines.ts', 'research-worker.ts', 'research-jobs.ts', 'strategies/types.ts', 'strategies/builtin.ts', 'strategies/registry.ts', 'strategies/research.ts'].map(file => ({
    file, sha256: new Bun.CryptoHasher('sha256').update(readFileSync(new URL(file, import.meta.url))).digest('hex'),
  }));
  const identity = { version: 'research-evidence-v1' as const, runtime: `bun:${Bun.version}`, platform: process.platform, arch: process.arch, sources };
  return { ...identity, hash: researchHash(identity) };
}

export type ResearchLabRequest = {
  klines: Kline[];
  dataset: { name: string; venue: string; symbol: string; product: 'spot' | 'perpetual'; declared: string };
  strategyId: string; params: Record<string, number>; capital: number; feeBps: number;
  spreadBps: number; notionalPerOrderUsd: number; mode: 'quick' | 'walk-forward' | 'stress'; demo?: boolean;
};
export type ResearchStatus = 'insufficient' | 'rejected' | 'screen-positive';
export type ResearchDataQuality = {
  count: number; start: string | null; end: string | null; duplicates: number; outOfOrder: number;
  overlaps: number; gaps: number; missingTimeMs: number;
  cadenceMs: { min: number | null; median: number | null; max: number | null };
};
export type ResearchEvaluation = {
  status: ResearchStatus; count: number; start: string; end: string; capital: number; finalEquity: number;
  netPnl: number; maxDrawdown: number; winRate: number; profitFactor: number | null;
  tradeCount: number; trades: KlineReplayResult['trades']; tradesTruncated: boolean;
  equity: { time: string; value: number }[]; equityCount: number; equityTruncated: boolean;
  diagnostics: {
    expectancyUsd: number | null; averageWinUsd: number | null; averageLossUsd: number | null;
    turnoverUsd: number; turnoverOverCapital: number; exposureFraction: number; averageDurationMs: number | null;
    costs: { feesUsd: number; spreadBps: number; feeBps: number; spreadCostUsd: null; fundingUsd: null };
    evaluationErrors: number; warmupDecisions: number; unknowns: string[];
  };
  monthlyPnl: { month: string; pnl: number }[];
  uncertainty: { method: 'descriptive-only'; independentSampleCount: null; confidenceInterval: null; warnings: string[] };
  warnings: string[];
};
export type ResearchLabResult = {
  kind: 'research-lab'; version: 1; mode: ResearchLabRequest['mode']; status: ResearchStatus;
  label: 'screen-only'; liveApproved: false; demo: boolean;
  dataset: ResearchLabRequest['dataset'] & { provenance: 'user-supplied-unverified' | 'user-declared-synthetic-or-demo' };
  evidenceLabel: 'unverified-upload' | 'synthetic-or-demo';
  requestHash: string; engineHash: string;
  datasetHash: string; strategyHash: string; configHash: string; strategyId: string; params: Record<string, number>;
  quality: ResearchDataQuality; baseline: ResearchEvaluation | null;
  folds: { index: number; train: { count: number; start: string; end: string; qualification: 'not-performed' }; test: ResearchEvaluation }[];
  stress: { scenario: 'baseline' | 'adverse-costs' | 'extra-candle-delay'; available: boolean; reason?: string; evaluation: ResearchEvaluation | null }[];
  warnings: string[];
};

const numberSchema = (minimum: number, maximum: number) => ({ type: 'number', minimum, maximum });
/** Transport bytes must ALSO be limited by the HTTP server before JSON parsing. */
export const researchLabRequestSchema = {
  type: 'object', additionalProperties: false,
  required: ['klines', 'dataset', 'strategyId', 'capital', 'feeBps', 'spreadBps', 'notionalPerOrderUsd', 'mode'],
  properties: {
    klines: { type: 'array', maxItems: 100000, items: { type: 'object', additionalProperties: false,
      required: ['openTime', 'closeTime', 'open', 'high', 'low', 'close', 'volume'], properties: {
        openTime: { type: 'integer', minimum: 0, maximum: 8640000000000000 }, closeTime: { type: 'integer', minimum: 0, maximum: 8640000000000000 },
        open: numberSchema(Number.MIN_VALUE, 1e12), high: numberSchema(Number.MIN_VALUE, 1e12), low: numberSchema(Number.MIN_VALUE, 1e12), close: numberSchema(Number.MIN_VALUE, 1e12), volume: numberSchema(0, 1e18),
      } } },
    dataset: { type: 'object', additionalProperties: false, required: ['name', 'venue', 'symbol', 'product', 'declared'], properties: {
      name: { type: 'string', minLength: 1, maxLength: 160 }, venue: { type: 'string', minLength: 1, maxLength: 160 }, symbol: { type: 'string', minLength: 1, maxLength: 80 },
      product: { enum: ['spot', 'perpetual'] }, declared: { type: 'string', minLength: 1, maxLength: 1000 },
    } },
    strategyId: { type: 'string', pattern: '^[a-z0-9-]{2,60}$' }, params: { type: 'object', maxProperties: 100, additionalProperties: { type: 'number' } },
    capital: numberSchema(100, 1e8), feeBps: { type: 'integer', minimum: 0, maximum: 100 }, spreadBps: numberSchema(0, 100), notionalPerOrderUsd: numberSchema(10, 1e8),
    mode: { enum: ['quick', 'walk-forward', 'stress'] }, demo: { type: 'boolean' },
  },
} as const;
const object = (v: unknown, name: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ![Object.prototype, null].includes(Object.getPrototypeOf(v))) throw new Error(`${name} must be an object`);
  return v as Record<string, unknown>;
};
function keys(v: Record<string, unknown>, allowed: string[], name: string) {
  if (Object.keys(v).some(k => !allowed.includes(k))) throw new Error(`Unknown ${name} field`);
}
function text(v: unknown, max: number, name: string) {
  if (typeof v !== 'string' || !v.trim() || v.length > max || /[\u0000-\u001f]/.test(v)) throw new Error(`Invalid ${name}`);
  return v;
}
function finite(v: unknown, min: number, max: number, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`Invalid ${name}`);
  return v;
}
export function validateResearchRequest(raw: unknown, registry: StrategyRegistry): ResearchLabRequest {
  const x = object(raw, 'request');
  keys(x, Object.keys(researchLabRequestSchema.properties), 'request');
  const dataset = object(x.dataset, 'dataset');
  keys(dataset, ['name', 'venue', 'symbol', 'product', 'declared'], 'dataset');
  if (dataset.product !== 'spot' && dataset.product !== 'perpetual') throw new Error('Invalid dataset product');
  const metadata: ResearchLabRequest['dataset'] = { name: text(dataset.name, 160, 'dataset name'), venue: text(dataset.venue, 160, 'venue'), symbol: text(dataset.symbol, 80, 'symbol'), product: dataset.product, declared: text(dataset.declared, 1000, 'declared source') };
  const strategyId = text(x.strategyId, 60, 'strategyId'), strategy = registry.get(strategyId);
  const supplied = object(x.params ?? {}, 'params');
  if (Object.keys(supplied).length > 100 || Object.values(supplied).some(v => typeof v !== 'number' || !Number.isFinite(v))) throw new Error('Invalid finite strategy params');
  const params = validateParams(strategy, supplied as Record<string, number>);
  const capital = finite(x.capital, 100, 1e8, 'capital');
  const feeBps = finite(x.feeBps, 0, 100, 'feeBps');
  if (!Number.isInteger(feeBps)) throw new Error('feeBps must be an integer');
  const spreadBps = finite(x.spreadBps, 0, 100, 'spreadBps');
  const notionalPerOrderUsd = finite(x.notionalPerOrderUsd, 10, capital, 'notionalPerOrderUsd');
  if (x.mode !== 'quick' && x.mode !== 'walk-forward' && x.mode !== 'stress') throw new Error('Invalid research mode');
  if (x.demo !== undefined && typeof x.demo !== 'boolean') throw new Error('Invalid demo flag');
  if (!Array.isArray(x.klines) || x.klines.length > 100000) throw new Error('klines must be an array of at most 100000 candles; no synthetic fallback');
  const klines = x.klines.map((raw, i) => {
    const k = object(raw, `kline ${i}`);
    keys(k, ['openTime', 'closeTime', 'open', 'high', 'low', 'close', 'volume'], 'kline');
    const openTime = finite(k.openTime, 0, 8.64e15, 'openTime'), closeTime = finite(k.closeTime, openTime, 8.64e15, 'closeTime');
    if (!Number.isSafeInteger(openTime) || !Number.isSafeInteger(closeTime)) throw new Error('Kline dates must be safe integer epoch milliseconds');
    const open = finite(k.open, Number.MIN_VALUE, 1e12, 'open'), high = finite(k.high, Number.MIN_VALUE, 1e12, 'high');
    const low = finite(k.low, Number.MIN_VALUE, 1e12, 'low'), close = finite(k.close, Number.MIN_VALUE, 1e12, 'close');
    const volume = finite(k.volume, 0, 1e18, 'volume');
    if (high < Math.max(open, close) || low > Math.min(open, close) || high < low || high / low > 1e12) throw new Error('Invalid OHLC range');
    return { openTime, closeTime, open, high, low, close, volume };
  });
  return { klines, dataset: metadata, strategyId, params, capital, feeBps, spreadBps, notionalPerOrderUsd, mode: x.mode, demo: x.demo === true };
}
const iso = (ms: number) => new Date(ms).toISOString();
const hash = researchHash;
function quality(ks: Kline[]): ResearchDataQuality {
  const steps: number[] = [], seen = new Set<number>();
  let duplicates = 0, outOfOrder = 0, overlaps = 0, gaps = 0, missingTimeMs = 0;
  for (let i = 0; i < ks.length; i++) {
    if (seen.has(ks[i].openTime)) duplicates++; seen.add(ks[i].openTime);
    if (!i) continue;
    const step = ks[i].openTime - ks[i - 1].openTime;
    steps.push(step);
    if (step < 0) outOfOrder++;
    if (ks[i].openTime <= ks[i - 1].closeTime) overlaps++;
    const gap = ks[i].openTime - ks[i - 1].closeTime - 1;
    if (gap > 0) { gaps++; missingTimeMs += gap; }
  }
  steps.sort((a, b) => a - b);
  return { count: ks.length, start: ks.length ? iso(ks[0].openTime) : null, end: ks.length ? iso(ks.at(-1)!.closeTime) : null,
    duplicates, outOfOrder, overlaps, gaps, missingTimeMs,
    cadenceMs: { min: steps[0] ?? null, median: steps.length ? steps[Math.floor(steps.length / 2)] : null, max: steps.at(-1) ?? null } };
}

/** Pure synchronous screening. Queueing, transport size limits and cancellation belong to the caller. */
export class ResearchLab {
  constructor(private readonly registry: StrategyRegistry) {}
  run(raw: unknown): ResearchLabResult { return runResearch(this.registry, raw); }
}
export function runResearch(registry: StrategyRegistry, raw: unknown): ResearchLabResult {
  const x = validateResearchRequest(raw, registry), strategy = registry.get(x.strategyId), q = quality(x.klines);
  const warnings = [
    'User-supplied dataset metadata and declared provenance are unverified. Dataset hash identifies supplied candle content, not authenticity.',
    'Screen only: no automatic promotion, independent qualification or live approval. Parameters are fixed; no optimization is performed.',
    'Observed candles are not observed order-book execution. Funding, borrow costs, liquidation, depth, queueing and market impact are unknown.',
  ];
  if (x.demo) warnings.push('EXPLICIT DEMO: synthetic or demonstration data cannot provide historical evidence. No data was generated by this backend.');
  const result: ResearchLabResult = { kind: 'research-lab', version: 1, mode: x.mode, status: 'insufficient', label: 'screen-only', liveApproved: false,
    demo: x.demo === true, dataset: { ...x.dataset, provenance: x.demo ? 'user-declared-synthetic-or-demo' : 'user-supplied-unverified' },
    evidenceLabel: x.demo ? 'synthetic-or-demo' : 'unverified-upload', requestHash: hash(x), engineHash: researchEngineIdentity().hash,
    datasetHash: hash(x.klines), strategyHash: artifactHash(strategy),
    configHash: hash({ strategyId: x.strategyId, params: x.params, capital: x.capital, feeBps: x.feeBps, spreadBps: x.spreadBps, notionalPerOrderUsd: x.notionalPerOrderUsd }),
    strategyId: x.strategyId, params: { ...x.params }, quality: q, baseline: null, folds: [], stress: [], warnings };
  if (q.duplicates || q.outOfOrder || q.overlaps) { result.status = 'rejected'; warnings.push('Rejected chronology: duplicates, nonascending or overlapping candles are never sorted or repaired.'); return result; }
  if (x.klines.length < 2) { warnings.push('Insufficient history: at least two actual candles required; no fallback data.'); return result; }
  const minuteResearch = strategy.id.startsWith('research-') || strategy.artifactSources?.includes('src/strategies/research.ts');
  if (minuteResearch && (q.cadenceMs.min! < 1000 || q.cadenceMs.max! > 5000 || x.klines.some(k => k.closeTime - k.openTime + 1 > 5000))) {
    warnings.push('Unsupported sampling for completed-minute research: requires observed roughly 1–5 second samples, no >5 second gap; coarse candles are not expanded into fake bars.'); return result;
  }
  if (strategy.fundingDependent) { warnings.push('Insufficient evidence: funding-dependent strategy has no funding observations or funding cash-flow model in this API.'); return result; }
  const evaluate = (bars: Kline[], feeBps = x.feeBps, spreadBps = x.spreadBps): ResearchEvaluation => {
    let errors = 0, warmups = 0;
    const isolated = new StrategyRegistry();
    isolated.register({ ...strategy, evaluate(ctx) {
      try {
        // Research's explicit context contract caps observed samples at 3600; the shared
        // replay buffer can reach 4000. Keep only the past observed suffix, never invent bars.
        const proposal = strategy.evaluate(minuteResearch && ctx.window.length > 3600 ? { ...ctx, window: ctx.window.slice(-3600) } : ctx);
        if (/warming up|invalid clock or window/i.test(proposal.rationale)) warmups++;
        return proposal;
      } catch { errors++; return { action: 'hold', rationale: 'Evaluation failed' }; }
    } });
    const r = replayKlines({ registry: isolated, strategyId: x.strategyId, params: { ...x.params }, klines: bars,
      symbol: x.dataset.symbol, capital: x.capital, feeBps, spreadBps, notionalPerOrderUsd: x.notionalPerOrderUsd, source: `${x.dataset.venue}: ${x.dataset.declared}` });
    if (![r.netPnl, r.maxDrawdown, r.feesUsd, ...r.equity].every(Number.isFinite) || r.trades.some(t => ![t.entry, t.exit, t.quantity, t.pnl].every(Number.isFinite))) throw new Error('Replay produced non-finite output; dataset economics unsupported');
    const wins = r.trades.filter(t => t.pnl > 0), losses = r.trades.filter(t => t.pnl < 0);
    const sum = (ts: typeof r.trades) => ts.reduce((s, t) => s + t.pnl, 0);
    const months = new Map<string, number>();
    // Mark-to-market monthly changes, including entry costs and open-position movement.
    let previous = x.capital;
    for (let i = 0; i < bars.length; i++) { const m = iso(bars[i].closeTime).slice(0, 7); months.set(m, (months.get(m) ?? 0) + r.equity[i] - previous); previous = r.equity[i]; }
    const intervals = r.trades.map(t => [Date.parse(t.entryTime), Date.parse(t.exitTime)]).sort((a, b) => a[0] - b[0]);
    let exposed = 0, left = -1, right = -1;
    for (const [a, b] of intervals) { if (a > right) { if (right >= 0) exposed += right - left; left = a; right = b; } else right = Math.max(right, b); }
    if (right >= 0) exposed += right - left;
    const turnover = r.trades.reduce((s, t) => s + t.quantity * (t.entry + t.exit), 0);
    const equity: ResearchEvaluation['equity'] = [];
    const target = Math.min(2000, r.equity.length);
    for (let i = 0; i < target; i++) { const j = target === 1 ? 0 : Math.floor(i * (r.equity.length - 1) / (target - 1)); equity.push({ time: iso(bars[j].closeTime), value: r.equity[j] }); }
    return { status: errors || !r.trades.length ? 'insufficient' : r.netPnl > 0 ? 'screen-positive' : 'rejected', count: bars.length, start: iso(bars[0].openTime), end: iso(bars.at(-1)!.closeTime),
      capital: x.capital, finalEquity: x.capital + r.netPnl, netPnl: r.netPnl, maxDrawdown: r.maxDrawdown, winRate: r.winRate, profitFactor: r.profitFactor,
      tradeCount: r.trades.length, trades: r.trades.slice(0, 1000), tradesTruncated: r.trades.length > 1000, equity, equityCount: r.equity.length, equityTruncated: r.equity.length > 2000,
      diagnostics: { expectancyUsd: r.trades.length ? sum(r.trades) / r.trades.length : null, averageWinUsd: wins.length ? sum(wins) / wins.length : null,
        averageLossUsd: losses.length ? sum(losses) / losses.length : null, turnoverUsd: turnover, turnoverOverCapital: turnover / x.capital,
        exposureFraction: Math.min(1, exposed / Math.max(1, bars.at(-1)!.closeTime - bars[0].openTime)),
        averageDurationMs: intervals.length ? intervals.reduce((s, [a, b]) => s + b - a, 0) / intervals.length : null,
        costs: { feesUsd: r.feesUsd, spreadBps, feeBps, spreadCostUsd: null, fundingUsd: null }, evaluationErrors: errors, warmupDecisions: warmups,
        unknowns: ['Spread cost is embedded in fills, not separately measured.', 'Execution timestamps are candle-close labels for next-open fills; exposure and duration are candle-resolution approximations.', 'Partial exits count as trade records, not independent bets.', 'Spot short borrow availability/costs and perpetual funding/liquidation are not modeled.'] },
      monthlyPnl: [...months].map(([month, pnl]) => ({ month, pnl })),
      uncertainty: { method: 'descriptive-only', independentSampleCount: null, confidenceInterval: null, warnings: [
        'Trades and candle returns are temporally dependent; trade record count is not an independent sample size.',
        'No IID confidence interval, annualized Sharpe, statistical significance or live edge is claimed.',
        ...(r.trades.length < 30 ? ['Small observed sample (<30 trade records); insufficient to infer a reliable edge.'] : []),
        'Repeated inspection or parameter selection on this data contaminates any apparent holdout; this service cannot certify untouched data.',
      ] }, warnings: [...r.warnings, ...(errors ? [`${errors} strategy evaluation exception(s); verdict insufficient.`] : []), ...(warmups ? [`${warmups} decision(s) reported warmup or unsupported context.`] : [])] };
  };
  if (x.mode === 'walk-forward') {
    if (x.klines.length < 400) { warnings.push('Insufficient walk-forward history: need >=400 bars for an initial >=100-bar train metadata window and three >=100-bar nonoverlapping tests.'); return result; }
    warnings.push('Three expanding chronological train metadata windows only; no train qualification, fitting, optimization, or fabricated untouched holdout. Each test starts fresh cash and feature warmup. Train windows overlap; test metrics do not.');
    for (let i = 0; i < 3; i++) {
      const a = Math.floor(x.klines.length * (i + 1) / 4), b = Math.floor(x.klines.length * (i + 2) / 4);
      result.folds.push({ index: i + 1, train: { count: a, start: iso(x.klines[0].openTime), end: iso(x.klines[a - 1].closeTime), qualification: 'not-performed' }, test: evaluate(x.klines.slice(a, b)) });
    }
    result.status = result.folds.some(f => f.test.status === 'insufficient') ? 'insufficient' : result.folds.every(f => f.test.status === 'screen-positive') ? 'screen-positive' : 'rejected';
  } else {
    result.baseline = evaluate(x.klines); result.status = result.baseline.status;
    if (x.mode === 'stress') {
      const adverse = evaluate(x.klines, Math.min(100, x.feeBps * 2), Math.min(100, x.spreadBps * 2));
      result.stress = [{ scenario: 'baseline', available: true, evaluation: result.baseline }, { scenario: 'adverse-costs', available: true, evaluation: adverse },
        { scenario: 'extra-candle-delay', available: false, reason: 'Replay engine has no configurable extra-candle order delay; no delayed simulation was performed.', evaluation: null }];
      warnings.push('Adverse costs double fees and spread capped at engine maximum 100bps; zero remains zero. Delay stress unavailable, so stress coverage is incomplete.');
      result.status = result.baseline.status === 'insufficient' || adverse.status === 'insufficient' ? 'insufficient' : result.baseline.status === 'screen-positive' && adverse.status === 'screen-positive' ? 'screen-positive' : 'rejected';
    }
  }
  return result;
}
