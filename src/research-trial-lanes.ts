/** Synchronous HTTP scoring lanes of the trials registry (docs/RESEARCH_TRIALS.md):
 *  POST /api/fleet/backtest (recorded-capture strategy replay) and POST /api/backtest
 *  (legacy channel-breakout baseline). Each request is admitted BEFORE scoring; if the
 *  registry is unavailable or admission fails, the replay function is never called.
 *  Behavior of the replays and their persisted runs is otherwise unchanged. */
import { resolve } from 'node:path';
import { feeBpsToPpm } from './fee-rate';
import { backtest, syntheticBars, validateBars, validateConfig, type Bar, type Config, type Result } from './domain';
import { REPLAY_SIMULATOR_VERSION, framesFromCapture, replayStrategy, type ReplayResult } from './backtest-replay';
import type { ReplayCapture } from './lighter-evidence';
import { artifactHash, type StrategyRegistry } from './strategies/registry';
import { validateParams } from './strategies/types';
import { researchHash } from './research-lab';
import { engineIdentity, type ResearchTrials, type TrialEngine } from './research-trials';

const root = resolve(import.meta.dir, '..');
let engines: { fleet: TrialEngine; legacy: TrialEngine } | null = null;
/** Hashed once per process: the code loaded at startup is the code that scores. */
export function laneEngines() {
  return engines ??= {
    fleet: engineIdentity(root, ['src/backtest-replay.ts'], { simulatorVersion: REPLAY_SIMULATOR_VERSION }),
    legacy: engineIdentity(root, ['src/domain.ts'], { model: 'legacy-channel-breakout' }),
  };
}
const need = (trials: ResearchTrials | null) => {
  if (!trials) throw new Error('Research trial registry unavailable; no evaluation started');
  return trials;
};

export function registeredFleetReplay(input: { trials: ResearchTrials | null; registry: StrategyRegistry; capture: ReplayCapture; captureId: string; body: any;
  saveRun: (result: ReplayResult & { source: string }) => string; replay?: typeof replayStrategy }) {
  const { body, capture, captureId, registry } = input;
  const trials = need(input.trials);
  const market = capture.manifest.markets.find((m: any) => m.symbol === body.symbol);
  if (!market) throw new Error('Capture does not include that market');
  const strategy = registry.get(body.strategyId);
  const resolvedParams = validateParams(strategy, body.params ?? {});
  const frames = framesFromCapture(capture);
  const feeBps = body.feeBps === undefined ? 2 : feeBpsToPpm(body.feeBps) / 100;
  const args = { registry, strategyId: body.strategyId, params: body.params ?? {},
    market, frames, staleMs: capture.manifest.staleMs, marketStats: capture.manifest.marketStats,
    capital: body.capital ?? 10000, feeBps,
    leverage: body.leverage ?? 1, notionalPerOrderUsd: body.notionalPerOrderUsd ?? Math.min(1000, (body.capital ?? 10000) - 1), captureId,
    fundingHistory: body.fundingHistory, executionDelayMs: body.executionDelayMs, maxDepthLevels: body.maxDepthLevels, worstPriceBps: body.worstPriceBps };
  const config = { symbol: market.symbol, marketId: market.market_id, staleMs: args.staleMs, marketStats: args.marketStats, capital: args.capital, feeBps: args.feeBps,
    leverage: args.leverage, notionalPerOrderUsd: args.notionalPerOrderUsd, executionDelayMs: args.executionDelayMs ?? null, maxDepthLevels: args.maxDepthLevels ?? null, worstPriceBps: args.worstPriceBps ?? null };
  const inputs = [{ role: 'capture', ref: `capture:${captureId}`, sha256: capture.sha256, count: frames.length }];
  if (body.fundingHistory !== undefined) {
    const digest = typeof body.fundingHistory?.sourceDigest === 'string' && /^[a-f0-9]{64}$/.test(body.fundingHistory.sourceDigest) ? body.fundingHistory.sourceDigest : 'none';
    inputs.push({ role: 'funding-history', ref: `request-body;claimed-source-digest:${digest}`, sha256: researchHash(body.fundingHistory), count: Array.isArray(body.fundingHistory?.rows) ? body.fundingHistory.rows.length : 0 });
  }
  const candidates = [{ strategyId: strategy.id, params: resolvedParams, artifactHash: artifactHash(strategy) }];
  const group = trials.admit({ lane: 'fleet-capture-replay', entry: 'server:/api/fleet/backtest', candidates, inputs, membership: { mode: 'single' }, config,
    inputDigest: researchHash({ config, candidates, inputs }), engine: laneEngines().fleet });
  let result: ReplayResult, id: string;
  try { result = (input.replay ?? replayStrategy)(args); id = input.saveRun({ ...result, source: 'recorded-feed-replay' }); }
  catch (error) { seal(trials, group.id, { status: 'failed', error, errorKind: 'replay-failed' }); throw error; }
  const recorded = seal(trials, group.id, { status: result.fundingIneligible ? 'inconclusive' : 'completed', outcome: result.fundingIneligible ? 'funding-ineligible' : 'replayed',
    resultSha256: researchHash(result), resultRef: `runs:${id}`, metrics: { netPnl: result.netPnl, trades: result.trades.length, maxDrawdown: result.maxDrawdown, frames: result.frames } });
  return { id, result, trial: { id: group.id, terminalRecorded: recorded } };
}

export function registeredLegacyBacktest(input: { trials: ResearchTrials | null; body: any; saveRun: (result: Result) => string; run?: typeof backtest }) {
  const trials = need(input.trials);
  const config = input.body.config as Config;
  const bars: Bar[] = input.body.bars ?? syntheticBars(config?.asset);
  const source = input.body.bars ? 'user-uploaded / unverified' : 'synthetic';
  validateConfig(config); validateBars(bars); // rejected input is not an evaluation
  const engine = laneEngines().legacy;
  const candidates = [{ strategyId: 'legacy-channel-breakout', params: { lookback: config.lookback, stopPct: config.stopPct, riskPct: config.riskPct }, artifactHash: engine.hash }];
  const inputs = [{ role: input.body.bars ? 'uploaded-bars' : 'synthetic-bars', ref: source, sha256: researchHash(bars), count: bars.length }];
  const cfg = { asset: config.asset, capital: config.capital, feeBps: config.feeBps, slippageBps: config.slippageBps };
  const group = trials.admit({ lane: 'legacy-domain-backtest', entry: 'server:/api/backtest', candidates, inputs, membership: { mode: 'single' }, config: cfg,
    inputDigest: researchHash({ config: cfg, candidates, inputs }), engine });
  let result: Result, id: string;
  try { result = (input.run ?? backtest)(bars, config, source); id = input.saveRun(result); }
  catch (error) { seal(trials, group.id, { status: 'failed', error, errorKind: 'backtest-failed' }); throw error; }
  const recorded = seal(trials, group.id, { status: 'completed', outcome: source === 'synthetic' ? 'synthetic-demo' : 'uploaded-unverified', resultSha256: researchHash(result), resultRef: `runs:${id}`,
    metrics: { netPnl: result.netPnl, trades: result.trades.length, maxDrawdown: result.maxDrawdown } });
  return { id, result, trial: { id: group.id, terminalRecorded: recorded } };
}

function seal(trials: ResearchTrials, id: string, terminal: Parameters<ResearchTrials['finish']>[1]): boolean {
  try { trials.finish(id, { recordedBy: 'server', ...terminal }); return true; }
  catch { return false; } // stays started; reconciled as interrupted after this server exits
}
