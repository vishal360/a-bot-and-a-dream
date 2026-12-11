/** Prospective holdout protocol (docs/RESEARCH_TRIALS.md, "Prospective holdout book").
 *
 *  A protocol is a bounded, strictly-typed preregistration for ONE future evaluation of a frozen
 *  BTC candidate set on Lighter mainnet market 1. Core fields are required; invalid or
 *  unknown fields are errors. A gate marked `open` makes the protocol a DRAFT: it is reported with
 *  the remaining gate work and can never be registered, so missing real evidence is never
 *  presented as approved. Validation here is shape and bounds only; material evidence checks
 *  (artifact hashes, engine closure, acceptance inspection) live in scripts/research-holdouts.ts.
 *  Pure module: no I/O, no registry access, no scoring. */
import { researchHash, researchJson } from './research-lab';
import { FUNDING_HOUR_SECONDS, MAX_FUNDING_HOURS, requiredFundingHours } from './replay-funding';

export const HOLDOUT_PROTOCOL_VERSION = 'algory-holdout-protocol-v1';
export const HOLDOUT_LANE = 'prospective-holdout';
export const BTC_PRODUCTION_HOLDOUT_ENTRY = 'src/btc-holdout-runner.ts';
/** BTC research only: the venue block must equal this exactly. */
export const HOLDOUT_VENUE = Object.freeze({ venue: 'lighter-mainnet', symbol: 'BTC', marketId: 1, product: 'perpetual',
  streamSource: 'wss://mainnet.zklighter.elliot.ai/stream?readonly=true', fundingSource: 'https://mainnet.zklighter.elliot.ai/api/v1/fundings' });
export const HOLDOUT_GATES = Object.freeze(['sustained-feed', 'funding-semantics', 'fee-tier', 'evaluation-runner'] as const);
export type HoldoutGate = typeof HOLDOUT_GATES[number];
export const HOLDOUT_GATE_WORK: Readonly<Record<HoldoutGate, string>> = Object.freeze({
  'sustained-feed': 'A verified-completed 24-hour Lighter observation (evidence ref acceptance:<run-uuid>, sha256 of its report.json).',
  'funding-semantics': 'Reviewed funding settlement evidence (eligibility, boundary ordering, rounding) as a hashed local artifact.',
  'fee-tier': 'The declared BTC regular IOC research fee profile as a hashed local JSON artifact. Its tier and public maker/taker rates must match costs.',
  'evaluation-runner': 'A frozen scored evaluation runner; its entry file must be in engine.entries and its hash must match.',
});
export const HOLDOUT_LIMITS = Object.freeze({ protocolBytes: 32 * 1024, candidates: 50, evidence: 10, engineEntries: 20,
  captures: 50_000,
  minWindowSeconds: 3600, maxWindowSeconds: 31 * 86400, maxLeadSeconds: 366 * 86400, maxFreezeAgeSeconds: 7 * 86400 });
export const HOLDOUT_CAPTURE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-r[1-9]\d{0,8})?$/;

export type HoldoutCandidate = { strategyId: string; params: Record<string, number>; artifactHash: string };
export type HoldoutGateEntry = { status: 'satisfied'; evidence: { ref: string; sha256: string }[] } | { status: 'open'; reason: string };
export type HoldoutProtocol = {
  version: typeof HOLDOUT_PROTOCOL_VERSION; title: string; hypothesis: string; frozenAt: string;
  venue: typeof HOLDOUT_VENUE; window: string; data: { minimumCoverageFraction: number };
  candidates: HoldoutCandidate[]; config: { capital: number; notionalPerOrderUsd: number; leverage: number };
  engine: { hash: string; entries: string[] };
  btcEvaluatorPlanSha256?: string;
  btcStageAQualificationSha256?: string;
  benchmarks: { flat: { kind: 'flat-cash' }; fundingInclusive: { kind: 'perp-hold-long' | 'perp-hold-short'; notionalUsd: number } };
  costs: { feeTier: string; makerFeeBps: number; takerFeeBps: number; executionDelayMs: number; maxDepthLevels: number; worstPriceBps: number; fillModel: 'recorded-book-walk' };
  funding: { model: 'lighter-hourly-public-history'; coverage: 'complete-window'; onMissing: 'reject' };
  uncertainty: { method: 'stationary-block-bootstrap'; alpha: number; replications: number; meanBlockSeconds: number; minimumTrades: number };
  rejection: { minimumExcessVsFlatUsd: number; minimumExcessVsFundingBenchmarkUsd: number; maximumDrawdownUsd: number;
    onInsufficientData: 'reject'; onIncompleteCoverage: 'reject'; onEvaluationFailure: 'reject' };
  gates: Record<HoldoutGate, HoldoutGateEntry>;
};
export type HoldoutValidation = { errors: string[]; openGates: { gate: HoldoutGate; reason: string; work: string }[]; draft: boolean; protocol: HoldoutProtocol | null; canonical: string | null; protocolSha256: string | null };

const UTC_SECOND = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const HEX64 = /^[a-f0-9]{64}$/, STRATEGY_ID = /^[a-z0-9-]{2,60}$/, REPO_PATH = /^(?:src|scripts|research)\/[A-Za-z0-9_./-]{1,160}\.(?:ts|py)$/;
/** Whole-second UTC instant `YYYY-MM-DDTHH:MM:SSZ` -> epoch ms, or null (no offsets, no millis). */
export function parseUtcSecond(value: unknown): number | null {
  if (typeof value !== 'string' || !UTC_SECOND.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace('Z', '.000Z') ? ms : null;
}
/** ISO 8601 UTC interval `start/end`, half-open [start, end). Both ends are required. */
export function parseUtcWindow(value: unknown): { startMs: number; endMs: number } | null {
  if (typeof value !== 'string' || value.length > 41) return null;
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const startMs = parseUtcSecond(parts[0]), endMs = parseUtcSecond(parts[1]);
  return startMs === null || endMs === null || endMs <= startMs ? null : { startMs, endMs };
}

export function validateHoldoutProtocol(raw: unknown): HoldoutValidation {
  const errors: string[] = [], openGates: HoldoutValidation['openGates'] = [];
  const fail = (path: string, why: string) => { errors.push(`${path}: ${why}`); return undefined as any; };
  const obj = (v: unknown, path: string, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> | undefined => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return fail(path, 'object required');
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!keys.includes(k) && !optional.includes(k)) fail(`${path}.${k}`, 'unknown field');
    for (const k of keys) if (o[k] === undefined || o[k] === null) fail(`${path}.${k}`, 'required field missing');
    return o;
  };
  const text = (v: unknown, path: string, max: number) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : (v == null ? undefined : fail(path, `text of 1-${max} characters required`));
  const num = (v: unknown, path: string, min: number, max: number, { integer = false, exclusiveMin = false } = {}) =>
    typeof v === 'number' && Number.isFinite(v) && (exclusiveMin ? v > min : v >= min) && v <= max && (!integer || Number.isInteger(v)) ? v
      : (v == null ? undefined : fail(path, `${integer ? 'integer' : 'number'} in ${exclusiveMin ? '(' : '['}${min}, ${max}] required`));
  const literal = <T extends string>(v: unknown, path: string, allowed: readonly T[]) => allowed.includes(v as T) ? v as T : (v == null ? undefined : fail(path, `one of ${allowed.join(' | ')} required`));
  const hex = (v: unknown, path: string) => typeof v === 'string' && HEX64.test(v) ? v : (v == null ? undefined : fail(path, 'lowercase sha256 hex required'));

  const p = obj(raw, 'protocol', ['version', 'title', 'hypothesis', 'frozenAt', 'venue', 'window', 'data', 'candidates', 'config', 'engine', 'benchmarks', 'costs', 'funding', 'uncertainty', 'rejection', 'gates'], ['btcEvaluatorPlanSha256', 'btcStageAQualificationSha256']);
  if (!p) return { errors, openGates, draft: false, protocol: null, canonical: null, protocolSha256: null };
  if (p.version !== undefined && p.version !== HOLDOUT_PROTOCOL_VERSION) fail('version', `must be ${HOLDOUT_PROTOCOL_VERSION}`);
  if (Object.hasOwn(p, 'btcEvaluatorPlanSha256') && (typeof p.btcEvaluatorPlanSha256 !== 'string' || !HEX64.test(p.btcEvaluatorPlanSha256))) {
    fail('btcEvaluatorPlanSha256', 'lowercase sha256 hex required');
  }
  if (Object.hasOwn(p, 'btcStageAQualificationSha256') && (typeof p.btcStageAQualificationSha256 !== 'string' || !HEX64.test(p.btcStageAQualificationSha256))) {
    fail('btcStageAQualificationSha256', 'lowercase sha256 hex required');
  }
  text(p.title, 'title', 120); text(p.hypothesis, 'hypothesis', 1000);
  if (p.frozenAt != null && parseUtcSecond(p.frozenAt) === null) fail('frozenAt', 'UTC instant YYYY-MM-DDTHH:MM:SSZ required');
  const venue = obj(p.venue, 'venue', Object.keys(HOLDOUT_VENUE));
  if (venue && researchJson(venue) !== researchJson(HOLDOUT_VENUE)) fail('venue', 'must be exactly Lighter mainnet BTC perpetual market 1 with the fixed public stream and funding sources');
  const window = p.window == null ? null : parseUtcWindow(p.window);
  if (p.window != null && !window) fail('window', 'closed UTC range YYYY-MM-DDTHH:MM:SSZ/YYYY-MM-DDTHH:MM:SSZ with end after start required');
  if (window) {
    const seconds = (window.endMs - window.startMs) / 1000;
    if (seconds < HOLDOUT_LIMITS.minWindowSeconds || seconds > HOLDOUT_LIMITS.maxWindowSeconds) fail('window', 'duration must be 1 hour to 31 days');
    if (window.startMs % 3600000 || window.endMs % 3600000) fail('window', 'start and end must be whole UTC hours (funding boundaries)');
    const frozen = parseUtcSecond(p.frozenAt);
    if (frozen !== null && window.startMs <= frozen) fail('window', 'must start strictly after frozenAt');
  }
  const data = obj(p.data, 'data', ['minimumCoverageFraction']);
  if (data) num(data.minimumCoverageFraction, 'data.minimumCoverageFraction', 0, 1, { exclusiveMin: true });
  if (p.candidates != null) {
    if (!Array.isArray(p.candidates) || !p.candidates.length || p.candidates.length > HOLDOUT_LIMITS.candidates) fail('candidates', `1-${HOLDOUT_LIMITS.candidates} candidates required`);
    else p.candidates.forEach((c, i) => {
      const o = obj(c, `candidates[${i}]`, ['strategyId', 'params', 'artifactHash']);
      if (!o) return;
      if (o.strategyId != null && (typeof o.strategyId !== 'string' || !STRATEGY_ID.test(o.strategyId))) fail(`candidates[${i}].strategyId`, 'strategy id required');
      hex(o.artifactHash, `candidates[${i}].artifactHash`);
      if (o.params != null) {
        if (typeof o.params !== 'object' || Array.isArray(o.params) || Object.keys(o.params).length > 100 ||
            Object.entries(o.params as object).some(([k, v]) => !/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(k) || typeof v !== 'number' || !Number.isFinite(v)))
          fail(`candidates[${i}].params`, 'resolved finite numeric params required');
      }
    });
  }
  const config = obj(p.config, 'config', ['capital', 'notionalPerOrderUsd', 'leverage']);
  if (config) {
    const capital = num(config.capital, 'config.capital', 100, 1e8);
    num(config.notionalPerOrderUsd, 'config.notionalPerOrderUsd', 10, typeof capital === 'number' ? capital : 1e8);
    num(config.leverage, 'config.leverage', 1, 20, { integer: true });
  }
  const engine = obj(p.engine, 'engine', ['hash', 'entries']);
  if (engine) {
    hex(engine.hash, 'engine.hash');
    if (engine.entries != null && (!Array.isArray(engine.entries) || !engine.entries.length || engine.entries.length > HOLDOUT_LIMITS.engineEntries ||
        engine.entries.some(e => typeof e !== 'string' || !REPO_PATH.test(e) || e.split('/').some(x => x === '..' || x === '.')) || new Set(engine.entries).size !== engine.entries.length))
      fail('engine.entries', `1-${HOLDOUT_LIMITS.engineEntries} unique repo paths under src/, scripts/ or research/ required`);
  }
  const benchmarks = obj(p.benchmarks, 'benchmarks', ['flat', 'fundingInclusive']);
  if (benchmarks) {
    const flat = obj(benchmarks.flat, 'benchmarks.flat', ['kind']);
    if (flat) literal(flat.kind, 'benchmarks.flat.kind', ['flat-cash']);
    const fi = obj(benchmarks.fundingInclusive, 'benchmarks.fundingInclusive', ['kind', 'notionalUsd']);
    if (fi) { literal(fi.kind, 'benchmarks.fundingInclusive.kind', ['perp-hold-long', 'perp-hold-short']); num(fi.notionalUsd, 'benchmarks.fundingInclusive.notionalUsd', 10, typeof config?.capital === 'number' ? config.capital : 1e8); }
  }
  const costs = obj(p.costs, 'costs', ['feeTier', 'makerFeeBps', 'takerFeeBps', 'executionDelayMs', 'maxDepthLevels', 'worstPriceBps', 'fillModel']);
  if (costs) {
    text(costs.feeTier, 'costs.feeTier', 60); num(costs.makerFeeBps, 'costs.makerFeeBps', 0, 100); num(costs.takerFeeBps, 'costs.takerFeeBps', 0, 100);
    num(costs.executionDelayMs, 'costs.executionDelayMs', 0, 60000, { integer: true }); num(costs.maxDepthLevels, 'costs.maxDepthLevels', 1, 5000, { integer: true });
    num(costs.worstPriceBps, 'costs.worstPriceBps', 0, 1000, { integer: true }); literal(costs.fillModel, 'costs.fillModel', ['recorded-book-walk']);
  }
  const funding = obj(p.funding, 'funding', ['model', 'coverage', 'onMissing']);
  if (funding) { literal(funding.model, 'funding.model', ['lighter-hourly-public-history']); literal(funding.coverage, 'funding.coverage', ['complete-window']); literal(funding.onMissing, 'funding.onMissing', ['reject']); }
  const uncertainty = obj(p.uncertainty, 'uncertainty', ['method', 'alpha', 'replications', 'meanBlockSeconds', 'minimumTrades']);
  if (uncertainty) {
    literal(uncertainty.method, 'uncertainty.method', ['stationary-block-bootstrap']); num(uncertainty.alpha, 'uncertainty.alpha', 0, 0.5, { exclusiveMin: true });
    num(uncertainty.replications, 'uncertainty.replications', 100, 100000, { integer: true }); num(uncertainty.meanBlockSeconds, 'uncertainty.meanBlockSeconds', 60, 86400, { integer: true });
    num(uncertainty.minimumTrades, 'uncertainty.minimumTrades', 1, 100000, { integer: true });
  }
  const rejection = obj(p.rejection, 'rejection', ['minimumExcessVsFlatUsd', 'minimumExcessVsFundingBenchmarkUsd', 'maximumDrawdownUsd', 'onInsufficientData', 'onIncompleteCoverage', 'onEvaluationFailure']);
  if (rejection) {
    num(rejection.minimumExcessVsFlatUsd, 'rejection.minimumExcessVsFlatUsd', 0, 1e8); num(rejection.minimumExcessVsFundingBenchmarkUsd, 'rejection.minimumExcessVsFundingBenchmarkUsd', 0, 1e8);
    num(rejection.maximumDrawdownUsd, 'rejection.maximumDrawdownUsd', 0, 1e8, { exclusiveMin: true });
    for (const k of ['onInsufficientData', 'onIncompleteCoverage', 'onEvaluationFailure'] as const) literal(rejection[k], `rejection.${k}`, ['reject']);
  }
  const gates = obj(p.gates, 'gates', HOLDOUT_GATES);
  if (gates) for (const gate of HOLDOUT_GATES) {
    const g = gates[gate] as any;
    if (g == null) continue;
    if (g?.status === 'open') {
      const o = obj(g, `gates.${gate}`, ['status', 'reason']);
      if (o) openGates.push({ gate, reason: text(o.reason, `gates.${gate}.reason`, 300) ?? '', work: HOLDOUT_GATE_WORK[gate] });
    } else if (g?.status === 'satisfied') {
      const o = obj(g, `gates.${gate}`, ['status', 'evidence']);
      if (o && (!Array.isArray(o.evidence) || !o.evidence.length || o.evidence.length > HOLDOUT_LIMITS.evidence)) fail(`gates.${gate}.evidence`, `1-${HOLDOUT_LIMITS.evidence} evidence refs required`);
      else if (o) (o.evidence as unknown[]).forEach((e, i) => { const ev = obj(e, `gates.${gate}.evidence[${i}]`, ['ref', 'sha256']); if (ev) { text(ev.ref, `gates.${gate}.evidence[${i}].ref`, 200); hex(ev.sha256, `gates.${gate}.evidence[${i}].sha256`); } });
    } else fail(`gates.${gate}.status`, 'satisfied | open required');
  }
  if (errors.length) return { errors, openGates, draft: openGates.length > 0, protocol: null, canonical: null, protocolSha256: null };
  const canonical = researchJson(p);
  if (Buffer.byteLength(canonical) > HOLDOUT_LIMITS.protocolBytes) return { errors: ['protocol: exceeds 32 KiB'], openGates, draft: openGates.length > 0, protocol: null, canonical: null, protocolSha256: null };
  return { errors, openGates, draft: openGates.length > 0, protocol: JSON.parse(canonical) as HoldoutProtocol, canonical, protocolSha256: researchHash(p) };
}

export type HoldoutCapture = { captureId: string; sha256: string; startedMs: number; endedMs: number; frames: number; marketId: number; symbol: string; source: string };
/** Epoch seconds. `observedAt` is the collector's observation time of the exact history the runner
 *  scores (FundingHistoryInput.observedAt); it must satisfy the same one-hour finality policy as
 *  validateFundingHistory for every funding boundary in the supplied history, so a holdout is never burned on funding
 *  the evaluator must later refuse as nonfinal. */
export type HoldoutFunding = { sourceDigest: string; marketId: number; symbol: string; from: number; to: number; rows: number; observedAt: number };
export type HoldoutProvenance = { captures: HoldoutCapture[]; funding: HoldoutFunding };
/** Window/provenance admission facts. The caller must derive every value from the exact capture
 *  exports and funding history it will score (replayCapture / validateFundingHistory); this check
 *  binds them to the frozen window and venue, it does not re-read bytes. */
export function checkHoldoutProvenance(protocol: HoldoutProtocol, provenance: HoldoutProvenance) {
  const errors: string[] = [], window = parseUtcWindow(protocol.window)!;
  if (!Array.isArray(provenance?.captures) || !provenance.captures.length || provenance.captures.length > HOLDOUT_LIMITS.captures) {
    return { errors: [`1-${HOLDOUT_LIMITS.captures} captures required`], coverageFraction: 0, captures: [] };
  }
  const captures = [...provenance.captures];
  const ids = new Set<string>();
  for (const c of captures) {
    if (!c || !HOLDOUT_CAPTURE_ID.test(c.captureId) || ids.has(c.captureId) || !HEX64.test(c.sha256) ||
        !Number.isSafeInteger(c.startedMs) || !Number.isSafeInteger(c.endedMs) || c.endedMs <= c.startedMs || !Number.isSafeInteger(c.frames) || c.frames < 1) { errors.push('malformed, duplicate or open-ended capture'); continue; }
    ids.add(c.captureId);
    if (c.marketId !== HOLDOUT_VENUE.marketId || c.symbol !== HOLDOUT_VENUE.symbol || c.source !== HOLDOUT_VENUE.streamSource) errors.push(`capture ${c.captureId} is not Lighter mainnet BTC market 1`);
    if (c.startedMs < window.startMs || c.endedMs > window.endMs) errors.push(`capture ${c.captureId} lies outside the frozen window`);
  }
  captures.sort((a, b) => a?.startedMs - b?.startedMs);
  let covered = 0;
  for (let i = 0; i < captures.length; i++) {
    const c = captures[i];
    if (!c) continue;
    if (i && captures[i - 1] && c.startedMs < captures[i - 1].endedMs) errors.push('captures overlap');
    covered += Math.max(0, Math.min(c.endedMs, window.endMs) - Math.max(c.startedMs, window.startMs));
  }
  const coverageFraction = covered / (window.endMs - window.startMs);
  if (!(coverageFraction >= protocol.data.minimumCoverageFraction)) errors.push(`coverage ${coverageFraction.toFixed(4)} below frozen minimum ${protocol.data.minimumCoverageFraction}`);
  const f = provenance?.funding;
  const firstHour = window.startMs / 1000, lastHour = window.endMs / 1000 - FUNDING_HOUR_SECONDS;
  if (!f || !HEX64.test(f.sourceDigest) || f.marketId !== HOLDOUT_VENUE.marketId || f.symbol !== HOLDOUT_VENUE.symbol ||
      !Number.isSafeInteger(f.from) || !Number.isSafeInteger(f.to) || f.from < 0 || f.from > firstHour || f.to < lastHour ||
      f.to - f.from > MAX_FUNDING_HOURS * FUNDING_HOUR_SECONDS || !Number.isSafeInteger(f.rows) || f.rows < 1 || f.rows > MAX_FUNDING_HOURS)
    errors.push('funding history must be BTC market 1 and cover every hourly boundary of the window');
  else {
    const suppliedHours = requiredFundingHours(f.from, f.to);
    if (f.rows !== suppliedHours.length) errors.push('funding history row count differs from its hourly coverage');
    if (!Number.isSafeInteger(f.observedAt) || f.observedAt < suppliedHours.at(-1)! + FUNDING_HOUR_SECONDS)
      errors.push('funding history is not final: observedAt must be at least one hour after the last covered boundary');
  }
  return { errors, coverageFraction, captures };
}
