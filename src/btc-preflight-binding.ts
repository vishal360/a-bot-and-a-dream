/** BTC evaluator protocol binding and input preflight (docs/BTC_PREFLIGHT_BINDING.md).
 *
 *  Pure and offline. It maps one validated prospective holdout protocol plus a separately hashed
 *  evaluator binding document onto the current BTC execution evaluator configuration, and it
 *  qualifies the exact input bytes a future runner would score. Every value the protocol cannot
 *  express exactly is REJECTED with its field, value and reason; nothing is rounded, widened or
 *  defaulted.
 *
 *  It never scores. It does not run the evaluator lanes, compute signals, positions, P&L or
 *  statistics, touch a registry, admit or consume a holdout, read files, read the clock or use
 *  the network. The caller supplies bytes, the current engine identity and an explicit `now`. */
import { createHash } from 'node:crypto';
import { units } from './paper-math';
import { feeBpsToPpm } from './fee-rate';
import { iocOpeningBudget, iocQuoteAtPrice } from './paper-ioc-budget';
import { strictJsonParse } from './paper-release-manifest';
import { FUNDING_HOUR_SECONDS, validateFundingHistory, type FundingHistoryInput } from './replay-funding';
import { aggregateCompleteHours, BTC_HOURLY_BREAKOUT } from './btc-hourly-breakout';
import { BTC_EXECUTION_EVALUATOR_VERSION, BTC_VENUE_MARK_EVALUATOR_VERSION, BTC_IDENTITY, EVALUATOR_LIMITS, canonicalEvaluatorJson, evaluatorDigest, normalizeBtcObservations, validateBtcEvaluatorConfig, type BookObservation, type EvaluatorConfig, type EvaluatorInput, type evaluateBtcExecution } from './btc-execution-evaluator';
import { BTC_VENUE_MARK_POLICY, validateBtcVenueMarkGrid, type BtcVenueMarkGrid } from './btc-venue-marks';
import { LIGHTER_REGULAR_IOC_TIERS, verifyLighterBtcFeeBinding } from './lighter-fee-schedule';
import { parseUtcSecond, parseUtcWindow, validateHoldoutProtocol, type HoldoutProtocol } from './research-holdouts';
import { researchHash } from './research-lab';
import { FINALITY_MARGIN_MS } from './lighter-candles';
import type { Kline } from './backtest-klines';
import type { TrialEngine } from './research-trials';
import type { BtcBootstrapPlan } from './btc-statistics-input';
import { btcTrialThresholds, type BtcDecisionThresholds } from './btc-trial-decision';

export { BTC_HOURLY_BREAKOUT };
export const BTC_BINDING_SCHEMA = 'algory-btc-evaluator-binding-v1';
export const BTC_PREFLIGHT_SCHEMA = 'algory-btc-input-preflight-v1';
const HOUR = 3_600_000;
const WARMUP_HOURS = Math.max(BTC_HOURLY_BREAKOUT.entryLookback, BTC_HOURLY_BREAKOUT.exitLookback);
export function btcHoldoutTradeCapacity(windowHours: number) {
  // Completed bars become actionable at close. The final boundary admits no subsequent receipt.
  const executableDecisionHours = Math.max(0, windowHours - WARMUP_HOURS - 1);
  // A round trip needs separate buy and sell decisions, with no forced terminal exit.
  return { windowHours, warmupHours: WARMUP_HOURS, executableDecisionHours,
    theoreticalMaximumClosedRoundTrips: Math.floor(executableDecisionHours / 2) };
}
/** Engine sources a frozen BTC trial must lock: evaluator, rule and statistics worker. */
export const REQUIRED_ENGINE_SOURCES = Object.freeze([
  'src/btc-preflight-binding.ts', 'src/btc-execution-evaluator.ts', 'src/btc-hourly-breakout.ts',
  'src/lighter-fee-schedule.ts', 'src/btc-statistics-input.ts', 'src/btc-valuation.ts', 'src/btc-venue-marks.ts', 'research/btc_trial_statistics.py',
]);
export const BTC_FROZEN_PLAN_ENGINE_SOURCES = Object.freeze(['src/btc-input-snapshot.ts', 'src/btc-frozen-evaluation.ts', 'src/btc-trial-decision.ts',
  'src/btc-trial-scenarios.ts', 'src/btc-statistics-worker.ts']);
/** Bounds of research/btc_trial_statistics.py, mirrored so an unrunnable plan is refused here. */
const STATS = Object.freeze({ minConfidenceBps: 8000, maxConfidenceBps: 9990, minReplications: 100, maxReplications: 5000, maxPoints: 10_001, maxSeed: 2 ** 32 - 1 });
/** Written to every result. None of them is satisfied by this module. */
export const BINDING_PREREQUISITES = Object.freeze([
  'Scoring runner: no entrypoint admits a holdout and scores it; this preflight enables neither.',
  'Freeze: confirm the registered protocol pins the evaluator plan before the window begins.',
  'Candidate evidence: a committed plan binds the fixed BTC rule to the current engine source. Eligibility and qualified evidence are still required for scoring.',
  'Rejection rule: apply the frozen thresholds to hash-bound worker results in the reviewed runner.',
  'Capture provenance: verify immutable snapshot-rooted observations, clock and publication evidence, and protocol.data.minimumCoverageFraction from independent capture facts.',
  'Risk and stress cases: establish reference-price provenance and any hard quote-notional cap before scoring.',
  'Statistics environment: the Python interpreter and its package versions are not part of the engine identity.',
  'Market precision and minimums: sizeDecimals, priceDecimals, minBaseAmount and minQuoteAmount must match recorded venue metadata.',
]);

export type BtcEvaluatorBinding = {
  schema: typeof BTC_BINDING_SCHEMA; protocolSha256: string; feeArtifactSha256: string;
  evaluator: { version: string; ruleId: string; ruleVersion: string };
  market: EvaluatorInput['market'];
  sizing: { referencePrice: string; orderQuantity: string };
  execution: { latencyMs: number; maxQuoteAgeMs: number; attemptWindowMs: number; maxAttemptsPerIntent: number };
  stressLatencyMs?: number;
  statistics: { seed: number; minimumPeriods: number };
  warmup: { mode: 'in-window' };
  engine: { hash: string; runtime: string; platform: string; arch: string };
};
export type Rejection = { field: string; value: unknown; reason: string };
export type PreflightInput = {
  protocolBytes: Uint8Array; bindingBytes: Uint8Array; feeArtifactBytes: Uint8Array;
  /** JSON array of 5-minute Kline candles; hours are derived with aggregateCompleteHours. */
  candleBytes: Uint8Array; candlesObservedAtMs: number;
  /** JSON array of BookObservation (e.g. the `observations` of scripts/extract-btc-depth.ts output). */
  observationBytes: Uint8Array;
  /** JSON FundingHistoryInput, exactly as it will be passed to the evaluator. */
  fundingBytes: Uint8Array;
  /** Exact normalized venue mark grid bytes, required by a v6 binding. */
  venueMarkBytes?: Uint8Array;
  currentEngine: TrialEngine; now: string;
};
export type InputDigest = { role: 'protocol' | 'binding' | 'fee-artifact' | 'candles-5m' | 'observations' | 'funding-history' | 'venue-marks'; bytes: number; sha256: string };
export type PreflightResult = {
  schema: typeof BTC_PREFLIGHT_SCHEMA; status: 'blocked' | 'structure-checked';
  rejected: Rejection[];
  protocol: { sha256: string | null; draft: boolean; openGates: string[] };
  mapped: { identity: typeof BTC_IDENTITY; market: EvaluatorInput['market']; window: EvaluatorInput['window']; config: EvaluatorConfig; bootstrap: BtcBootstrapPlan; configSha256: string;
    planSha256: string | null; stressLatencyMs: number | null; thresholds: BtcDecisionThresholds | null } | null;
  inputs: InputDigest[];
  /** Digests the evaluator records in its own report, for the same-input check. */
  evaluatorDigests: { hoursSha256: string; observationsSha256: string; observations: number; fundingSourceDigest: string;
    venueMarksSha256?: string } | null;
  facts: {
    warmup: { mode: 'in-window'; hours: number; firstPossibleDecisionMs: number | null };
    hours: number; incompleteHours: number; unmarkableBoundaries: number; unmarkableVenueBoundaries?: number;
    declaredCandlesObservedAtMs: number | null;
    funding: { envelopeFrom: number; envelopeTo: number; observedAt: number; scoredRows: { from: number; to: number } | null;
      coversLastScoredHour: boolean; finalThroughEnvelopeTo: boolean } | null;
  };
  qualification: { bindingFrozen: false; depthProvenanceBound: false; candleProvenanceBound: false; coverageQualified: false };
  prerequisites: readonly string[];
  authority: { scoring: false; holdoutAdmission: false; registryWrite: false; orders: false; promotion: false; economicClaim: false };
};

// ---------- helpers ----------
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const BTC_PREFLIGHT_INPUT_LIMITS = Object.freeze({ protocol: 128 * 1024, binding: 16 * 1024, 'fee-artifact': 16 * 1024, 'candles-5m': 4 * 1024 * 1024,
  observations: 64 * 1024 * 1024, 'funding-history': 256 * 1024, 'venue-marks': 512 * 1024 });
const HEX = /^[a-f0-9]{64}$/, DECIMAL = /^\d{1,16}(?:\.\d{1,8})?$/;
/** Commit to the entire binding except its reverse pointer to the protocol. */
export function btcEvaluatorPlanDigest(binding: Omit<BtcEvaluatorBinding, 'protocolSha256'> & { protocolSha256?: string }) {
  const { protocolSha256: _reverseLink, ...settings } = binding;
  return researchHash({ schema: 'algory-btc-evaluator-plan-v1', settings });
}
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const toDecimal = (atoms: bigint, decimals: number) => {
  const s = atoms.toString().padStart(decimals + 1, '0');
  return decimals ? `${s.slice(0, -decimals)}.${s.slice(-decimals)}`.replace(/\.?0+$/, '') : s;
};
function exactUnits(value: unknown, decimals: number): bigint | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && DECIMAL.test(value))) return null;
  try { return units(value, decimals); } catch { return null; }
}
function strictKeys(v: unknown, keys: string[], path: string, reject: (field: string, value: unknown, reason: string) => void, optional: string[] = []): v is Record<string, any> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) { reject(path, v === undefined ? null : typeof v, 'object required'); return false; }
  for (const k of Object.keys(v)) if (!keys.includes(k) && !optional.includes(k)) reject(`${path}.${k}`, null, 'unknown field');
  for (const k of keys) if (!Object.hasOwn(v, k)) reject(`${path}.${k}`, null, 'missing field');
  return true;
}
function parse(bytes: Uint8Array | undefined, role: InputDigest['role'], reject: (field: string, value: unknown, reason: string) => void): unknown {
  if (!(bytes instanceof Uint8Array)) { reject(role, null, 'exact bytes required'); return undefined; }
  if (bytes.byteLength > BTC_PREFLIGHT_INPUT_LIMITS[role]) { reject(role, bytes.byteLength, `input exceeds ${BTC_PREFLIGHT_INPUT_LIMITS[role]} bytes`); return undefined; }
  // Observation arrays nest deeper than release manifests (observation -> side -> level).
  try { return strictJsonParse(bytes, 16); } catch (e) { reject(role, null, `not strict UTF-8 JSON: ${(e as Error).message}`); return undefined; }
}

// ---------- protocol + binding -> evaluator configuration ----------
type Reject = ((field: string, value: unknown, reason: string) => void) & { count: () => number };
function validateBinding(raw: unknown, reject: Reject): BtcEvaluatorBinding | null {
  const before = reject.count();
  if (!strictKeys(raw, ['schema', 'protocolSha256', 'feeArtifactSha256', 'evaluator', 'market', 'sizing', 'execution', 'statistics', 'warmup', 'engine'], 'binding', reject, ['stressLatencyMs'])) return null;
  const b = raw as any;
  if (b.schema !== BTC_BINDING_SCHEMA) reject('binding.schema', b.schema, `must be ${BTC_BINDING_SCHEMA}`);
  if (Object.hasOwn(b, 'stressLatencyMs') && !int(b.stressLatencyMs, 1, EVALUATOR_LIMITS.maxLatencyMs)) {
    reject('binding.stressLatencyMs', b.stressLatencyMs, `integer 1..${EVALUATOR_LIMITS.maxLatencyMs} required`);
  }
  for (const k of ['protocolSha256', 'feeArtifactSha256']) if (typeof b[k] !== 'string' || !HEX.test(b[k])) reject(`binding.${k}`, b[k], 'lowercase sha256 required');
  if (strictKeys(b.evaluator, ['version', 'ruleId', 'ruleVersion'], 'binding.evaluator', reject)) {
    if (![BTC_EXECUTION_EVALUATOR_VERSION, BTC_VENUE_MARK_EVALUATOR_VERSION].includes(b.evaluator.version)) {
      reject('binding.evaluator.version', b.evaluator.version, `supported evaluators are ${BTC_EXECUTION_EVALUATOR_VERSION} and ${BTC_VENUE_MARK_EVALUATOR_VERSION}`);
    }
    if (b.evaluator.ruleId !== BTC_HOURLY_BREAKOUT.id || b.evaluator.ruleVersion !== BTC_HOURLY_BREAKOUT.version) reject('binding.evaluator.rule', `${b.evaluator.ruleId}@${b.evaluator.ruleVersion}`, `the current rule is ${BTC_HOURLY_BREAKOUT.id}@${BTC_HOURLY_BREAKOUT.version}`);
  }
  if (strictKeys(b.market, ['sizeDecimals', 'priceDecimals', 'minBaseAmount', 'minQuoteAmount'], 'binding.market', reject)) {
    if (!int(b.market.sizeDecimals, 0, 8)) reject('binding.market.sizeDecimals', b.market.sizeDecimals, 'integer 0..8 required');
    if (!int(b.market.priceDecimals, 0, 8)) reject('binding.market.priceDecimals', b.market.priceDecimals, 'integer 0..8 required');
    if (typeof b.market.minQuoteAmount !== 'string' || (exactUnits(b.market.minQuoteAmount, 6) ?? 0n) <= 0n) {
      reject('binding.market.minQuoteAmount', b.market.minQuoteAmount, 'positive decimal string in USDC micros required');
    }
  }
  if (strictKeys(b.sizing, ['referencePrice', 'orderQuantity'], 'binding.sizing', reject)) {
    for (const k of ['referencePrice', 'orderQuantity']) if (typeof b.sizing[k] !== 'string' || !DECIMAL.test(b.sizing[k])) reject(`binding.sizing.${k}`, b.sizing[k], 'decimal string required (no floats)');
  }
  if (strictKeys(b.execution, ['latencyMs', 'maxQuoteAgeMs', 'attemptWindowMs', 'maxAttemptsPerIntent'], 'binding.execution', reject)) {
    if (!int(b.execution.maxQuoteAgeMs, 1, EVALUATOR_LIMITS.maxQuoteAgeMs)) reject('binding.execution.maxQuoteAgeMs', b.execution.maxQuoteAgeMs, `integer 1..${EVALUATOR_LIMITS.maxQuoteAgeMs} required by the evaluator`);
    if (!int(b.execution.maxAttemptsPerIntent, 1, EVALUATOR_LIMITS.maxAttemptsPerIntent)) reject('binding.execution.maxAttemptsPerIntent', b.execution.maxAttemptsPerIntent, `integer 1..${EVALUATOR_LIMITS.maxAttemptsPerIntent} required by the evaluator`);
    if (!int(b.execution.latencyMs, 0, EVALUATOR_LIMITS.maxLatencyMs)) reject('binding.execution.latencyMs', b.execution.latencyMs, `integer 0..${EVALUATOR_LIMITS.maxLatencyMs} required by the evaluator`);
    if (!int(b.execution.attemptWindowMs, 1, HOUR) || (int(b.execution.latencyMs, 0, EVALUATOR_LIMITS.maxLatencyMs) && b.execution.attemptWindowMs <= b.execution.latencyMs))
      reject('binding.execution.attemptWindowMs', b.execution.attemptWindowMs, 'must exceed latencyMs and be at most one hour');
  }
  if (strictKeys(b.statistics, ['seed', 'minimumPeriods'], 'binding.statistics', reject)) {
    if (!int(b.statistics.seed, 0, STATS.maxSeed)) reject('binding.statistics.seed', b.statistics.seed, 'integer 0..2^32-1 required by the statistics worker');
    if (!int(b.statistics.minimumPeriods, 2, STATS.maxPoints - 1)) reject('binding.statistics.minimumPeriods', b.statistics.minimumPeriods, 'integer 2..10000 required');
  }
  if (strictKeys(b.warmup, ['mode'], 'binding.warmup', reject) && b.warmup.mode !== 'in-window')
    reject('binding.warmup.mode', b.warmup.mode, 'only in-window warmup is supported; pre-window bars need a separately hashed warmup contract (not implemented)');
  if (strictKeys(b.engine, ['hash', 'runtime', 'platform', 'arch'], 'binding.engine', reject)) {
    if (typeof b.engine.hash !== 'string' || !HEX.test(b.engine.hash)) reject('binding.engine.hash', b.engine.hash, 'lowercase sha256 required');
    for (const k of ['runtime', 'platform', 'arch']) if (typeof b.engine[k] !== 'string' || !b.engine[k] || b.engine[k].length > 60) reject(`binding.engine.${k}`, b.engine[k], 'string required');
  }
  return reject.count() === before ? b as BtcEvaluatorBinding : null;
}

function mapConfig(protocol: HoldoutProtocol, binding: BtcEvaluatorBinding, fee: unknown, engine: TrialEngine, reject: Reject) {
  const before = reject.count();
  const { sizeDecimals: sd, priceDecimals: pd } = binding.market;
  const { hash: claimedEngineHash, ...engineBody } = engine;
  if (researchHash(engineBody) !== claimedEngineHash) reject('engine.hash', claimedEngineHash, 'does not match the supplied engine identity contents');
  // Candidate: exactly the frozen BTC rule, bound to the exact rule source bytes in the engine closure.
  const ruleSource = engine.sources?.find(s => s.file === 'src/btc-hourly-breakout.ts');
  if (protocol.candidates.length !== 1) reject('protocol.candidates', protocol.candidates.length, 'exactly one BTC rule candidate required');
  const c = protocol.candidates[0];
  if (c && c.strategyId !== BTC_HOURLY_BREAKOUT.id) reject('protocol.candidates[0].strategyId', c.strategyId, `must be ${BTC_HOURLY_BREAKOUT.id}`);
  if (c && Object.keys(c.params).length) reject('protocol.candidates[0].params', c.params, 'the BTC rule has fixed parameters; params must be {}');
  if (c && c.artifactHash !== ruleSource?.sha256) reject('protocol.candidates[0].artifactHash', c.artifactHash, 'must equal the sha256 of src/btc-hourly-breakout.ts in the locked engine closure');
  // Engine/runtime lock: the protocol, the binding and the running engine must be one identity.
  for (const file of REQUIRED_ENGINE_SOURCES) if (!engine.sources?.some(s => s.file === file)) reject('engine.sources', file, 'required source missing from the locked engine closure');
  const planSha256 = protocol.btcEvaluatorPlanSha256 ?? null;
  const stressLatencyMs = binding.stressLatencyMs ?? null;
  if (binding.evaluator.version === BTC_VENUE_MARK_EVALUATOR_VERSION) {
    if (!planSha256) reject('protocol.btcEvaluatorPlanSha256', null, 'causal venue valuation requires a committed evaluator plan');
    for (const file of ['src/btc-venue-mark-provenance.ts', 'src/btc-input-lineage.ts']) {
      if (!engine.sources?.some(source => source.file === file)) reject('engine.sources', file, 'venue mark provenance source missing from the locked engine closure');
    }
  }
  let thresholds: BtcDecisionThresholds | null = null;
  if (planSha256) {
    if (btcEvaluatorPlanDigest(binding) !== planSha256) reject('protocol.btcEvaluatorPlanSha256', planSha256, 'does not match the canonical evaluator plan settings');
    if (stressLatencyMs === null || stressLatencyMs <= binding.execution.latencyMs || stressLatencyMs >= binding.execution.attemptWindowMs) {
      reject('binding.stressLatencyMs', stressLatencyMs, 'must exceed base latency and fit inside the attempt window');
    }
    if (protocol.costs.feeTier !== 'standard' || protocol.costs.maxDepthLevels <= 1) reject('protocol.costs', null, 'the four-scenario plan requires Standard IOC and more than one depth level');
    for (const file of BTC_FROZEN_PLAN_ENGINE_SOURCES) if (!engine.sources?.some(s => s.file === file)) reject('engine.sources', file, 'frozen scenario or decision source missing from the engine closure');
    try { thresholds = btcTrialThresholds(protocol, binding.statistics.minimumPeriods); }
    catch (error) { reject('protocol.rejection', null, (error as Error).message); }
  } else if (stressLatencyMs !== null) reject('binding.stressLatencyMs', stressLatencyMs, 'a stress latency requires a plan digest in the protocol');
  if (protocol.engine.hash !== binding.engine.hash) reject('binding.engine.hash', binding.engine.hash, 'differs from protocol.engine.hash');
  if (engine.hash !== protocol.engine.hash) reject('engine.hash', engine.hash, 'current engine identity differs from the frozen protocol (source, runtime, platform or arch changed)');
  for (const k of ['runtime', 'platform', 'arch'] as const) if (engine[k] !== binding.engine[k]) reject(`engine.${k}`, engine[k], `frozen trial requires ${binding.engine[k]}`);
  // Leverage, benchmark and fill model: the evaluator is cash-only, long/flat, recorded-depth IOC.
  if (protocol.config.leverage !== 1) reject('protocol.config.leverage', protocol.config.leverage, 'evaluator is cash collateral only; leverage must be 1');
  if (protocol.benchmarks.fundingInclusive.kind !== 'perp-hold-long') reject('protocol.benchmarks.fundingInclusive.kind', protocol.benchmarks.fundingInclusive.kind, 'evaluator produces only the funded long benchmark');
  // Money: exact micros, never floats.
  const capital = exactUnits(protocol.config.capital, 6), notional = exactUnits(protocol.config.notionalPerOrderUsd, 6), benchmark = exactUnits(protocol.benchmarks.fundingInclusive.notionalUsd, 6);
  if (capital === null) reject('protocol.config.capital', protocol.config.capital, 'not exactly representable in USDC micros');
  if (notional === null) reject('protocol.config.notionalPerOrderUsd', protocol.config.notionalPerOrderUsd, 'not exactly representable in USDC micros');
  if (benchmark === null) reject('protocol.benchmarks.fundingInclusive.notionalUsd', protocol.benchmarks.fundingInclusive.notionalUsd, 'not exactly representable in USDC micros');
  if (notional !== null && benchmark !== null && notional !== benchmark) reject('protocol.benchmarks.fundingInclusive.notionalUsd', protocol.benchmarks.fundingInclusive.notionalUsd, 'evaluator runs the funded long with the same order quantity; notionals must be equal');
  // Declared quantity conversion: the largest size-precision quantity whose notional at the declared
  // reference price does not exceed the frozen per-order notional. Rounds down, never up.
  const ref = int(pd, 0, 8) ? exactUnits(binding.sizing.referencePrice, pd) : null, qty = int(sd, 0, 8) ? exactUnits(binding.sizing.orderQuantity, sd) : null;
  const minBase = int(sd, 0, 8) ? exactUnits(binding.market.minBaseAmount, sd) : null;
  if (ref === null || ref <= 0n) reject('binding.sizing.referencePrice', binding.sizing.referencePrice, `positive price at ${pd} decimals required`);
  if (qty === null) reject('binding.sizing.orderQuantity', binding.sizing.orderQuantity, `quantity at ${sd} decimals required`);
  if (minBase === null || minBase <= 0n) reject('binding.market.minBaseAmount', binding.market.minBaseAmount, `positive amount at ${sd} decimals required`);
  let expectedQuantity: string | null = null;
  if (ref && ref > 0n && qty !== null && notional !== null) {
    const derived = (notional * 10n ** BigInt(sd + pd)) / (ref * 1_000_000n);
    expectedQuantity = toDecimal(derived, sd);
    if (derived !== qty) reject('binding.sizing.orderQuantity', binding.sizing.orderQuantity, `floor(notional / referencePrice) at size precision is ${expectedQuantity}`);
    if (minBase && derived < minBase) reject('binding.sizing.orderQuantity', binding.sizing.orderQuantity, 'below minBaseAmount at the declared reference price');
    const minQuote = exactUnits(binding.market.minQuoteAmount, 6);
    if (minQuote !== null && iocQuoteAtPrice(derived, ref, sd, pd) < minQuote) {
      reject('binding.sizing.orderQuantity', binding.sizing.orderQuantity, 'below minQuoteAmount at the declared reference price');
    }
  }
  // Fees: exact published-schedule artifact for the protocol's tier; taker rate is the evaluator fee.
  const tier = LIGHTER_REGULAR_IOC_TIERS.find(t => t.id === protocol.costs.feeTier);
  try { verifyLighterBtcFeeBinding(fee, protocol.costs); } catch (e) { reject('protocol.costs', { feeTier: protocol.costs.feeTier, takerFeeBps: protocol.costs.takerFeeBps }, (e as Error).message); }
  try {
    const feePpm = feeBpsToPpm(protocol.costs.takerFeeBps);
    if (qty !== null && ref !== null && capital !== null && iocOpeningBudget({
      baseAtoms: qty, bestAtoms: ref, baseDecimals: sd, priceDecimals: pd, leverage: 1, feePpm,
    }).charge > capital) reject('binding.sizing.orderQuantity', binding.sizing.orderQuantity, 'opening reservation at the declared reference price exceeds starting cash');
  } catch (e) { reject('protocol.costs.takerFeeBps', protocol.costs.takerFeeBps, (e as Error).message); }
  // Latency: the tested lane cannot be faster than the tier's published taker delay (Standard: 300 ms).
  if (binding.execution.latencyMs !== protocol.costs.executionDelayMs) reject('binding.execution.latencyMs', binding.execution.latencyMs, `must equal protocol.costs.executionDelayMs (${protocol.costs.executionDelayMs})`);
  if (tier && protocol.costs.executionDelayMs < tier.venueTakerDelayMs) reject('protocol.costs.executionDelayMs', protocol.costs.executionDelayMs, `below the published ${tier.id} regular IOC taker delay of ${tier.venueTakerDelayMs} ms`);
  if (protocol.costs.executionDelayMs > EVALUATOR_LIMITS.maxLatencyMs) reject('protocol.costs.executionDelayMs', protocol.costs.executionDelayMs, `evaluator maximum is ${EVALUATOR_LIMITS.maxLatencyMs} ms`);
  if (protocol.costs.worstPriceBps > EVALUATOR_LIMITS.maxAdverseCapBps) reject('protocol.costs.worstPriceBps', protocol.costs.worstPriceBps, `evaluator adverseCapBps maximum is ${EVALUATOR_LIMITS.maxAdverseCapBps}`);
  if (protocol.costs.maxDepthLevels > EVALUATOR_LIMITS.maxDepthLevels) reject('protocol.costs.maxDepthLevels', protocol.costs.maxDepthLevels, `evaluator maximum is ${EVALUATOR_LIMITS.maxDepthLevels}`);
  // Window and in-window warmup.
  const window = parseUtcWindow(protocol.window)!, hours = (window.endMs - window.startMs) / HOUR;
  const capacity = btcHoldoutTradeCapacity(hours);
  if (hours > EVALUATOR_LIMITS.maxWindowHours) reject('protocol.window', protocol.window, `evaluator maximum is ${EVALUATOR_LIMITS.maxWindowHours} hours`);
  if (capacity.executableDecisionHours === 0) reject('protocol.window', protocol.window, `in-window warmup uses ${WARMUP_HOURS} hours; the window leaves no decision with time to fill`);
  // Uncertainty: alpha -> two-sided percentile confidence in bps; seconds -> whole hourly periods.
  const alphaBps = exactUnits(protocol.uncertainty.alpha, 4), confidenceBps = alphaBps === null ? null : 10_000 - Number(alphaBps);
  if (confidenceBps === null || confidenceBps < STATS.minConfidenceBps || confidenceBps > STATS.maxConfidenceBps) reject('protocol.uncertainty.alpha', protocol.uncertainty.alpha, 'must map exactly to a 4-decimal alpha with confidence 80.00%..99.90%');
  const { replications, meanBlockSeconds, minimumTrades } = protocol.uncertainty;
  if (replications < STATS.minReplications || replications > STATS.maxReplications) reject('protocol.uncertainty.replications', replications, `statistics worker accepts ${STATS.minReplications}..${STATS.maxReplications}`);
  else if (confidenceBps !== null && replications * (1 - confidenceBps / 10_000) / 2 < 1) reject('protocol.uncertainty.replications', replications, 'too few replications for the declared confidence tails');
  if (minimumTrades > STATS.maxPoints - 1) reject('protocol.uncertainty.minimumTrades', minimumTrades, 'statistics worker accepts at most 10000');
  else if (minimumTrades > capacity.theoreticalMaximumClosedRoundTrips) {
    reject('protocol.uncertainty.minimumTrades', minimumTrades, `window permits at most ${capacity.theoreticalMaximumClosedRoundTrips} closed round trips even with perfect fills`);
  }
  const block = meanBlockSeconds % 3600 === 0 ? meanBlockSeconds / 3600 : null;
  if (block === null) reject('protocol.uncertainty.meanBlockSeconds', meanBlockSeconds, 'statistics periods are whole hours; must be a multiple of 3600');
  if (block !== null && binding.statistics.minimumPeriods <= block) reject('binding.statistics.minimumPeriods', binding.statistics.minimumPeriods, 'must exceed the mean block length in periods');
  if (binding.statistics.minimumPeriods > capacity.executableDecisionHours) {
    reject('binding.statistics.minimumPeriods', binding.statistics.minimumPeriods, 'exceeds the hourly return periods remaining after warmup');
  }
  if (reject.count() !== before || capital === null || qty === null || block === null || confidenceBps === null) return null;
  const config: EvaluatorConfig = { capital: toDecimal(capital, 6), orderQuantity: toDecimal(qty, sd), feeBps: protocol.costs.takerFeeBps,
    latencyMs: binding.execution.latencyMs, maxQuoteAgeMs: binding.execution.maxQuoteAgeMs, adverseCapBps: protocol.costs.worstPriceBps,
    maxDepthLevels: protocol.costs.maxDepthLevels, attemptWindowMs: binding.execution.attemptWindowMs, maxAttemptsPerIntent: binding.execution.maxAttemptsPerIntent };
  try { validateBtcEvaluatorConfig(binding.market, config); }
  catch (error) { reject('binding', null, (error as Error).message); return null; }
  const bootstrap: BtcBootstrapPlan = { confidenceBps, meanBlockPeriods: block, replications, seed: binding.statistics.seed, minimumPeriods: binding.statistics.minimumPeriods, minimumTrades };
  return { identity: BTC_IDENTITY, market: { ...binding.market }, window: { fromMs: window.startMs, toMs: window.endMs }, config, bootstrap,
    configSha256: evaluatorDigest(config), planSha256, stressLatencyMs, thresholds };
}

/** Pure pre-window inspection. Reuse the same rules at registration and after capture. */
export function checkBtcEvaluatorPlanAtFreeze(protocol: HoldoutProtocol, bindingBytes: Uint8Array, feeBytes: Uint8Array, engine: TrialEngine) {
  const rejected: Rejection[] = [];
  const reject: Reject = Object.assign((field: string, value: unknown, reason: string) => { rejected.push({ field, value, reason }); }, { count: () => rejected.length });
  if (!protocol.btcEvaluatorPlanSha256) reject('protocol.btcEvaluatorPlanSha256', null, 'a plan digest is required');
  const binding = validateBinding(parse(bindingBytes, 'binding', reject), reject);
  const fee = parse(feeBytes, 'fee-artifact', reject);
  if (binding) {
    if (binding.protocolSha256 !== researchHash(protocol)) reject('binding.protocolSha256', null, 'does not equal the canonical protocol digest');
    if (!(feeBytes instanceof Uint8Array) || binding.feeArtifactSha256 !== sha256(feeBytes)) reject('binding.feeArtifactSha256', null, 'does not equal the supplied fee artifact bytes');
    if (!rejected.length) mapConfig(protocol, binding, fee, engine, reject);
  }
  return rejected;
}

// ---------- input qualification (no lanes, no signals) ----------
const AUTHORITY = Object.freeze({ scoring: false, holdoutAdmission: false, registryWrite: false, orders: false, promotion: false, economicClaim: false } as const);
const QUALIFICATION = Object.freeze({ bindingFrozen: false, depthProvenanceBound: false, candleProvenanceBound: false, coverageQualified: false } as const);

export function preflightBtcInputs(input: PreflightInput): PreflightResult {
  const rejected: Rejection[] = [];
  const reject: Reject = Object.assign((field: string, value: unknown, reason: string) => {
    if (rejected.length < 100) rejected.push({ field: field.slice(0, 160), value: typeof value === 'string' ? value.slice(0, 160)
      : typeof value === 'number' || typeof value === 'boolean' ? value : null, reason: reason.slice(0, 300) });
  },
    { count: () => rejected.length });
  const digests: InputDigest[] = [];
  const digest = (role: InputDigest['role'], bytes: Uint8Array | undefined) => {
    if (bytes instanceof Uint8Array && bytes.byteLength <= BTC_PREFLIGHT_INPUT_LIMITS[role]) digests.push({ role, bytes: bytes.byteLength, sha256: sha256(bytes) });
  };
  digest('protocol', input.protocolBytes); digest('binding', input.bindingBytes); digest('fee-artifact', input.feeArtifactBytes);
  digest('candles-5m', input.candleBytes); digest('observations', input.observationBytes); digest('funding-history', input.fundingBytes);
  digest('venue-marks', input.venueMarkBytes);
  const sha = (role: InputDigest['role']) => digests.find(d => d.role === role)?.sha256 ?? null;
  const facts: PreflightResult['facts'] = { warmup: { mode: 'in-window', hours: WARMUP_HOURS, firstPossibleDecisionMs: null }, hours: 0, incompleteHours: 0,
    unmarkableBoundaries: 0, declaredCandlesObservedAtMs: null, funding: null };
  const result = (protocolInfo: PreflightResult['protocol'], mapped: PreflightResult['mapped'], evaluatorDigests: PreflightResult['evaluatorDigests']): PreflightResult => ({
    schema: BTC_PREFLIGHT_SCHEMA, status: rejected.length ? 'blocked' : 'structure-checked', rejected, protocol: protocolInfo,
    mapped: rejected.length ? null : mapped, inputs: digests, evaluatorDigests: rejected.length ? null : evaluatorDigests, facts,
    qualification: QUALIFICATION, prerequisites: BINDING_PREREQUISITES, authority: AUTHORITY });
  try {
    const nowMs = typeof input.now === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(input.now) ? Date.parse(input.now) : NaN;
    if (!Number.isFinite(nowMs) || new Date(nowMs).toISOString() !== (input.now.length === 20 ? `${input.now.slice(0, -1)}.000Z` : input.now)) {
      reject('now', input.now, 'explicit canonical UTC verification time required');
      return result({ sha256: null, draft: false, openGates: [] }, null, null);
    }
    // Protocol: the existing validator, exact bytes; drafts are reported, not upgraded.
    const v = validateHoldoutProtocol(parse(input.protocolBytes, 'protocol', reject));
    for (const e of v.errors) reject('protocol', null, e);
    const protocolInfo = { sha256: v.protocolSha256, draft: v.draft, openGates: v.openGates.map(g => g.gate) };
    const binding = validateBinding(parse(input.bindingBytes, 'binding', reject), reject);
    const fee = parse(input.feeArtifactBytes, 'fee-artifact', reject);
    if (!v.protocol || !binding) return result(protocolInfo, null, null);
    const protocol = v.protocol;
    if (binding.protocolSha256 !== v.protocolSha256) reject('binding.protocolSha256', binding.protocolSha256, 'does not equal the canonical protocol digest');
    if (binding.feeArtifactSha256 !== sha('fee-artifact')) reject('binding.feeArtifactSha256', binding.feeArtifactSha256, 'does not equal the supplied fee artifact bytes');
    const feeGate = protocol.gates['fee-tier'];
    if (feeGate.status === 'satisfied' && !feeGate.evidence.some(e => e.sha256 === sha('fee-artifact'))) reject('protocol.gates.fee-tier', feeGate.evidence.map(e => e.sha256), 'satisfied fee gate does not reference the supplied fee artifact bytes');
    // Future-dated evidence and an incomplete window are refused against the explicit `now`.
    const frozenMs = parseUtcSecond(protocol.frozenAt)!, window = parseUtcWindow(protocol.window)!;
    if (frozenMs > nowMs) reject('protocol.frozenAt', protocol.frozenAt, 'future-dated relative to now');
    if (window.endMs > nowMs) reject('protocol.window', protocol.window, 'window has not ended; inputs cannot be complete');
    const mapped = mapConfig(protocol, binding, fee, input.currentEngine, reject);
    if (!mapped) return result(protocolInfo, null, null);
    // Candles: exact 5-minute bytes -> complete hours with the existing aggregator; in-window only.
    if (!int(input.candlesObservedAtMs, 0, 8.64e15)) reject('candlesObservedAtMs', input.candlesObservedAtMs, 'integer epoch milliseconds required');
    else {
      facts.declaredCandlesObservedAtMs = input.candlesObservedAtMs;
      if (input.candlesObservedAtMs > nowMs) reject('candlesObservedAtMs', input.candlesObservedAtMs, 'future-dated relative to now');
      if (input.candlesObservedAtMs < window.endMs + FINALITY_MARGIN_MS) reject('candlesObservedAtMs', input.candlesObservedAtMs, `candles must be observed at least ${FINALITY_MARGIN_MS} ms after the window end`);
    }
    let hours: Kline[] = [];
    const candles = parse(input.candleBytes, 'candles-5m', reject);
    const windowHours = (window.endMs - window.startMs) / HOUR;
    if (Array.isArray(candles) && candles.length <= windowHours * 12) {
      try { hours = aggregateCompleteHours(candles as Kline[]).bars; facts.incompleteHours = windowHours - hours.length; }
      catch (e) { reject('candles-5m', null, (e as Error).message); }
      const outside = (candles as Kline[]).find(k => !k || typeof k.openTime !== 'number' || k.openTime < window.startMs || k.openTime + 300_000 > window.endMs);
      if (outside) reject('candles-5m', outside.openTime, 'candle outside the window; pre-window warmup bars need a separately hashed warmup contract');
      if (facts.incompleteHours) reject('candles-5m', facts.incompleteHours, 'complete 5-minute candle coverage is required for every hour');
    } else if (candles !== undefined) reject('candles-5m', Array.isArray(candles) ? candles.length : typeof candles, 'bounded array of 5-minute candles required');
    facts.hours = hours.length;
    facts.warmup.firstPossibleDecisionMs = hours.length > WARMUP_HOURS ? hours[WARMUP_HOURS].openTime + HOUR : null;
    // Funding: the evaluator's exact admission, at its exact half-open bounds.
    const funding = parse(input.fundingBytes, 'funding-history', reject) as FundingHistoryInput | undefined;
    if (funding !== undefined) {
      const endSec = window.endMs / 1000;
      if (funding && typeof funding === 'object' && int(funding.observedAt, 0, 8.64e12) && int(funding.to, 0, 8.64e12) && int(funding.from, 0, 8.64e12)) {
        if (funding.observedAt * 1000 > nowMs) reject('funding-history.observedAt', funding.observedAt, 'future-dated relative to now');
        const lastRow = Math.floor(funding.to / FUNDING_HOUR_SECONDS) * FUNDING_HOUR_SECONDS;
        facts.funding = { envelopeFrom: funding.from, envelopeTo: funding.to, observedAt: funding.observedAt, scoredRows: null,
          coversLastScoredHour: funding.from <= window.startMs / 1000 && funding.to >= endSec - FUNDING_HOUR_SECONDS,
          finalThroughEnvelopeTo: funding.observedAt >= lastRow + FUNDING_HOUR_SECONDS };
      }
      try {
        const v = validateFundingHistory(funding, { market_id: BTC_IDENTITY.marketId, symbol: BTC_IDENTITY.symbol }, window.startMs / 1000, endSec - FUNDING_HOUR_SECONDS);
        if (facts.funding && v.rows.length) facts.funding.scoredRows = { from: v.rows[0].timestamp, to: v.rows.at(-1)!.timestamp };
      } catch (e) { reject('funding-history', null, (e as Error).message); }
    }
    // Observations: evaluator admission rules, plus mark coverage at every hour boundary (position-independent).
    const rawBooks = parse(input.observationBytes, 'observations', reject);
    let observations: BookObservation[] | null = null;
    if (rawBooks !== undefined) {
      try {
        const books = normalizeBtcObservations(rawBooks, mapped.market, mapped.window);
        if (!books.length) reject('observations', 0, 'an empty observation series cannot support replay');
        else observations = rawBooks as BookObservation[];
      } catch (error) { reject('observations', null, (error as Error).message); }
    }
    if (observations) {
      const maxReceived = observations.reduce((m, o) => Math.max(m, o.receivedMs), 0);
      if (maxReceived > nowMs) reject('observations', maxReceived, 'future-dated relative to now');
      let cursor = 0, markable: BookObservation | null = null;
      for (let t = mapped.window.fromMs + HOUR; t <= mapped.window.toMs; t += HOUR) {
        while (cursor < observations.length && observations[cursor].receivedMs <= t) { if (observations[cursor].publicationMs <= observations[cursor].receivedMs) markable = observations[cursor]; cursor++; }
        if (!markable || t - markable.publicationMs > mapped.config.maxQuoteAgeMs) facts.unmarkableBoundaries++;
      }
    }
    let venueMarks: BtcVenueMarkGrid | null = null;
    if (binding.evaluator.version === BTC_VENUE_MARK_EVALUATOR_VERSION) {
      const rawMarks = parse(input.venueMarkBytes, 'venue-marks', reject);
      if (rawMarks !== undefined) {
        try {
          venueMarks = validateBtcVenueMarkGrid(rawMarks, mapped.window, mapped.config.maxQuoteAgeMs);
          facts.unmarkableVenueBoundaries = venueMarks.points.filter(point => point.observation === null).length;
        } catch (error) { reject('venue-marks', null, (error as Error).message); }
      }
    } else if (input.venueMarkBytes !== undefined) reject('venue-marks', null, 'venue marks require the v6 evaluator binding');
    const evaluatorDigests = observations && funding && hours.length ? { hoursSha256: evaluatorDigest(hours), observationsSha256: evaluatorDigest(observations),
      observations: observations.length, fundingSourceDigest: funding.sourceDigest, ...(venueMarks && { venueMarksSha256: evaluatorDigest(venueMarks) }) } : null;
    return result(protocolInfo, mapped, evaluatorDigests);
  } catch (error) {
    reject('preflight', null, `aborted: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    return result({ sha256: null, draft: false, openGates: [] }, null, null);
  }
}

/** Same-input check for a future runner: the evaluator report must carry exactly the preflight's
 *  version, identity, window, market, configuration and input digests. Returns mismatches. */
export function verifyEvaluatorReportBinding(preflight: PreflightResult, report: ReturnType<typeof evaluateBtcExecution>): string[] {
  if (preflight.status !== 'structure-checked' || !preflight.mapped || !preflight.evaluatorDigests) return ['preflight did not validate the input structure'];
  const m = preflight.mapped, d = preflight.evaluatorDigests, out: string[] = [];
  const same = (a: unknown, b: unknown) => canonicalEvaluatorJson(a) === canonicalEvaluatorJson(b);
  if (report.version !== (d.venueMarksSha256 ? BTC_VENUE_MARK_EVALUATOR_VERSION : BTC_EXECUTION_EVALUATOR_VERSION)) out.push('evaluator version');
  if (!same(report.inputs.valuation, d.venueMarksSha256 ? { policy: BTC_VENUE_MARK_POLICY, sha256: d.venueMarksSha256 } : undefined)) out.push('venue marks');
  if (!same(report.identity, m.identity)) out.push('identity');
  if (!same(report.window, m.window)) out.push('window');
  if (report.scoringStartMs !== preflight.facts.warmup.firstPossibleDecisionMs) out.push('scoring start');
  if (!same(report.market, m.market)) out.push('market');
  if (!same(report.config, m.config)) out.push('config');
  if (report.rule.id !== BTC_HOURLY_BREAKOUT.id || report.rule.version !== BTC_HOURLY_BREAKOUT.version) out.push('rule');
  if (report.inputs.hoursSha256 !== d.hoursSha256) out.push('hours');
  if (report.inputs.observationsSha256 !== d.observationsSha256 || report.inputs.observations !== d.observations) out.push('observations');
  if (report.inputs.funding.sourceDigest !== d.fundingSourceDigest) out.push('funding');
  return out;
}
