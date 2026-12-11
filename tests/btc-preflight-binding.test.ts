import { test, expect, setSystemTime } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { btcEvaluatorPlanDigest, checkBtcEvaluatorPlanAtFreeze, preflightBtcInputs, verifyEvaluatorReportBinding, REQUIRED_ENGINE_SOURCES,
  BTC_FROZEN_PLAN_ENGINE_SOURCES, BTC_BINDING_SCHEMA, type PreflightInput } from '../src/btc-preflight-binding';
import { canonicalEvaluatorJson, evaluateBtcExecution, evaluatorDigest, BTC_EXECUTION_EVALUATOR_VERSION, BTC_VENUE_MARK_EVALUATOR_VERSION } from '../src/btc-execution-evaluator';
import { aggregateCompleteHours, BTC_HOURLY_BREAKOUT } from '../src/btc-hourly-breakout';
import { HOLDOUT_VENUE, validateHoldoutProtocol } from '../src/research-holdouts';
import { replayFundingDigest, type FundingHistoryInput } from '../src/replay-funding';
import { engineIdentity, ResearchTrials, sha256Hex } from '../src/research-trials';
import { evaluateFrozenBtcTrial } from '../src/btc-frozen-evaluation';
import { BTC_PAIRED_STATISTIC, btcStatisticsInput, type BtcStatisticsPayload } from '../src/btc-statistics-input';
import { btcStatisticsRequestSha256, runBtcStatisticsWorker } from '../src/btc-statistics-worker';
import { describePublicFundingBundle } from '../src/lighter-funding-bundle';
import { createBtcHoldoutRehearsal } from '../src/btc-holdout-rehearsal';
import { describeBtcInputSnapshot, verifyBtcInputSnapshot } from '../src/btc-input-snapshot';
import { researchHash } from '../src/research-lab';
import { fixture as smokeFixture } from '../scripts/btc-evaluator-smoke';
import { collectCandles } from '../src/lighter-candles';
import { preflightBtcInputsWithCandleBundle } from '../src/btc-candle-provenance';
import { DataEngine } from '../src/data-engine';
import { LighterEvidence } from '../src/lighter-evidence';
import { Store } from '../src/store';
import { canonicalJson, extractBtcArchiveDepth } from '../src/archive-audit';
import { verifyBtcHoldoutArchive } from '../src/btc-holdout-archive';
import { projectBtcVenueMarks } from '../src/btc-venue-mark-provenance';
import { markedMicros, type FundingEvent } from '../src/paper-ledger';
import type { Fill } from '../src/ledger';
import { reconcileBtcPaperValuationAt } from '../src/btc-paper-valuation-parity';
import { describeBtcInputLineage, verifyBtcInputLineage, verifyRecordedBtcMarketMetadata } from '../src/btc-input-lineage';
import { acceptanceSourceFiles, hashAcceptanceSources } from '../scripts/lighter-acceptance-evidence';
import { materialChecks } from '../scripts/research-holdouts';
import { acceptanceCriteria } from '../src/lighter-acceptance';
import { fixture as acceptanceFixture } from './fixtures/acceptance-inspection';
import { settlementFixture } from './fixtures/btc-holdout-review';
import { CONFIRM, DEV, setup as setupStageA, tape as stageATape } from './fixtures/btc-stage-a';
import { qualifyStageA, runStageA } from '../scripts/btc-stage-a';
import { verifyBtcCandidateReview } from '../src/btc-holdout-qualification';
import { BTC_HOLDOUT_ENTRY, draftBtcHoldoutReview, inspectBtcHoldoutResult, prepareBtcHoldout } from '../src/btc-holdout-runner';
import { inspectBtcForwardPaperEvidence, recheckPassingBtcScenarios } from '../src/btc-forward-paper-evidence';
import { evaluateBtcTrialScenarios } from '../src/btc-trial-scenarios';
import { BTC_VENUE_MARK_POLICY } from '../src/btc-venue-marks';
import { critiqueBtcPlan } from '../scripts/critique-btc-plan';

// SYNTHETIC ONLY: no network or real data. The rehearsal uses a temporary registry and a fake clock.
const root = resolve('.'), HOUR = 3_600_000, T0 = Date.parse('2026-06-01T00:00:00Z');
const START = T0 + HOUR, HOURS = 36, END = START + HOURS * HOUR, NOW = new Date(END + 4 * HOUR).toISOString();
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const engineEntries = [...REQUIRED_ENGINE_SOURCES, ...BTC_FROZEN_PLAN_ENGINE_SOURCES, 'src/btc-input-lineage.ts', 'src/btc-holdout-rehearsal.ts'];
const engine = engineIdentity(root, engineEntries);
const ruleSha = engine.sources.find(s => s.file === 'src/btc-hourly-breakout.ts')!.sha256;
const feeBytes = new Uint8Array(readFileSync(resolve(root, 'research/lighter-btc-standard-fee.json')));
const feeSha = new Bun.CryptoHasher('sha256').update(feeBytes).digest('hex');

function protocol(over: Record<string, any> = {}): any {
  return {
    version: 'algory-holdout-protocol-v1', title: 'Synthetic BTC preflight fixture', hypothesis: 'Fixture only; not a research hypothesis.',
    frozenAt: iso(T0), venue: { ...HOLDOUT_VENUE }, window: `${iso(START)}/${iso(END)}`, data: { minimumCoverageFraction: 0.9 },
    candidates: [{ strategyId: BTC_HOURLY_BREAKOUT.id, params: {}, artifactHash: ruleSha }],
    config: { capital: 10000, notionalPerOrderUsd: 1500, leverage: 1 }, engine: { hash: engine.hash, entries: engineEntries },
    benchmarks: { flat: { kind: 'flat-cash' }, fundingInclusive: { kind: 'perp-hold-long', notionalUsd: 1500 } },
    costs: { feeTier: 'standard', makerFeeBps: 0, takerFeeBps: 0, executionDelayMs: 300, maxDepthLevels: 5, worstPriceBps: 10, fillModel: 'recorded-book-walk' },
    funding: { model: 'lighter-hourly-public-history', coverage: 'complete-window', onMissing: 'reject' },
    uncertainty: { method: 'stationary-block-bootstrap', alpha: 0.05, replications: 200, meanBlockSeconds: 14400, minimumTrades: 1 },
    rejection: { minimumExcessVsFlatUsd: 0, minimumExcessVsFundingBenchmarkUsd: 0, maximumDrawdownUsd: 500, onInsufficientData: 'reject', onIncompleteCoverage: 'reject', onEvaluationFailure: 'reject' },
    gates: { 'sustained-feed': { status: 'open', reason: 'fixture' }, 'funding-semantics': { status: 'open', reason: 'fixture' },
      'fee-tier': { status: 'satisfied', evidence: [{ ref: 'research/lighter-btc-standard-fee.json', sha256: feeSha }] }, 'evaluation-runner': { status: 'open', reason: 'fixture' } },
    ...over,
  };
}
function binding(p: any, over: Record<string, any> = {}): any {
  return { schema: BTC_BINDING_SCHEMA, protocolSha256: validateHoldoutProtocol(p).protocolSha256, feeArtifactSha256: feeSha,
    evaluator: { version: BTC_EXECUTION_EVALUATOR_VERSION, ruleId: BTC_HOURLY_BREAKOUT.id, ruleVersion: BTC_HOURLY_BREAKOUT.version },
    market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.001', minQuoteAmount: '10' }, sizing: { referencePrice: '100000.0', orderQuantity: '0.015' },
    execution: { latencyMs: 300, maxQuoteAgeMs: 1500, attemptWindowMs: 5000, maxAttemptsPerIntent: 2 }, statistics: { seed: 20261129, minimumPeriods: 6 },
    warmup: { mode: 'in-window' }, engine: { hash: engine.hash, runtime: engine.runtime, platform: engine.platform, arch: engine.arch }, ...over };
}
const closes = Array.from({ length: HOURS }, (_, i) => i < 24 ? 100_000 : i < 29 ? 103_000 : 96_000);
function candles() {
  return closes.flatMap((close, h) => Array.from({ length: 12 }, (_, k) => {
    const openTime = START + h * HOUR + k * 300_000;
    return { openTime, closeTime: openTime + 299_999, open: close, high: close + 10, low: close - 10, close, volume: 1 };
  }));
}
function observations() {
  const out: any[] = [];
  const add = (receivedMs: number, bid: number) => out.push({ seq: out.length + 1, receivedMs, publicationMs: receivedMs - 80,
    bids: [{ price: bid.toFixed(1), size: '0.25' }], asks: [{ price: (bid + 5).toFixed(1), size: '0.25' }] });
  closes.forEach((close, h) => { const s = START + h * HOUR, prev = h ? closes[h - 1] : close; add(s + 410, prev); add(s + 850, prev); add(s + HOUR - 250, close); });
  return out;
}
function funding(over: { to?: number; observedAt?: number; rows?: number } = {}) {
  const to = over.to ?? END / 1000 - 3600, rows = Array.from({ length: Math.floor((to - START / 1000) / 3600) + 1 }, (_, i) => ({ timestamp: START / 1000 + i * 3600, value: '0.10', direction: 'long' as const }));
  const unsigned: Omit<FundingHistoryInput, 'sourceDigest'> = { version: 1, market: { marketId: 1, symbol: 'BTC' }, resolution: '1h', from: START / 1000, to, observedAt: over.observedAt ?? END / 1000 + 3600,
    source: 'https://example.invalid/synthetic-btc-funding', rows };
  return { ...unsigned, sourceDigest: replayFundingDigest(unsigned) };
}
function input(over: Partial<PreflightInput> & { p?: any; b?: any } = {}): PreflightInput {
  const p = over.p ?? protocol();
  return { protocolBytes: bytes(p), bindingBytes: bytes(over.b ?? binding(p)), feeArtifactBytes: feeBytes, candleBytes: bytes(candles()), candlesObservedAtMs: END + 2 * HOUR,
    observationBytes: bytes(observations()), fundingBytes: bytes(funding()), currentEngine: engine, now: NOW, ...over };
}
const fields = (r: ReturnType<typeof preflightBtcInputs>) => r.rejected.map(x => x.field);

test('passes anchored candle bytes and collection time into the same offline preflight', async () => {
  const raw = candles().map(k => ({ t: k.openTime, o: k.open, h: k.high, l: k.low, c: k.close, v: 1, V: k.close, i: 1 }));
  const request = Object.assign(async () => new Response(bytes({ code: 200, r: '5m', c: raw })), { preconnect: () => {} });
  const collectedAt = END + HOUR;
  const bundle = await collectCandles({ fromMs: START, toMs: END, request, now: () => collectedAt });
  const manifestBytes = bytes(bundle.manifest);
  const { candleBytes: _ignoredBytes, candlesObservedAtMs: _ignoredTime, ...otherInputs } = input();
  const result = await preflightBtcInputsWithCandleBundle(otherInputs, {
    manifestBytes, expectedManifestSha256: new Bun.CryptoHasher('sha256').update(manifestBytes).digest('hex'),
    candleBytes: bytes(bundle.klines), pages: bundle.pages.map(page => page.body),
  });
  expect(result.preflight.status).toBe('structure-checked');
  expect(result.preflight.facts.declaredCandlesObservedAtMs).toBe(collectedAt);
  expect(result.preflight.inputs.find(item => item.role === 'candles-5m')?.sha256).toBe(result.candles.candleSha256);
  expect(result.preflight.authority.scoring).toBe(false);
});

test('synthetic inputs map exactly to the current evaluator and grant no authority', () => {
  const r = preflightBtcInputs(input());
  expect(r.rejected).toEqual([]);
  expect(r.status).toBe('structure-checked');
  expect(r.authority).toEqual({ scoring: false, holdoutAdmission: false, registryWrite: false, orders: false, promotion: false, economicClaim: false });
  expect(r.qualification).toEqual({ bindingFrozen: false, depthProvenanceBound: false, candleProvenanceBound: false, coverageQualified: false });
  expect(r.protocol).toMatchObject({ draft: true, openGates: ['sustained-feed', 'funding-semantics', 'evaluation-runner'] });
  expect(r.mapped!.config).toEqual({ capital: '10000', orderQuantity: '0.015', feeBps: 0, latencyMs: 300, maxQuoteAgeMs: 1500, adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 5000, maxAttemptsPerIntent: 2 });
  expect(r.mapped!.bootstrap).toEqual({ confidenceBps: 9500, meanBlockPeriods: 4, replications: 200, seed: 20261129, minimumPeriods: 6, minimumTrades: 1 });
  expect(r.mapped!.window).toEqual({ fromMs: START, toMs: END });
  expect(r.inputs.map(i => i.role)).toEqual(['protocol', 'binding', 'fee-artifact', 'candles-5m', 'observations', 'funding-history']);
  expect(r.facts).toMatchObject({ hours: 36, incompleteHours: 0, unmarkableBoundaries: 0, warmup: { mode: 'in-window', hours: 24, firstPossibleDecisionMs: START + 25 * HOUR } });
  expect(r.prerequisites.length).toBeGreaterThan(5);
  // Deterministic and byte-identical across runs.
  expect(JSON.stringify(preflightBtcInputs(input()))).toBe(JSON.stringify(r));
});

test('same input: the evaluator report on the qualified inputs carries exactly the preflight digests and config', () => {
  const i = input(), r = preflightBtcInputs(i);
  const run = (obs: any[] = JSON.parse(new TextDecoder().decode(i.observationBytes)), config = r.mapped!.config) => evaluateBtcExecution({
    identity: r.mapped!.identity, market: r.mapped!.market, window: r.mapped!.window, hours: aggregateCompleteHours(JSON.parse(new TextDecoder().decode(i.candleBytes))).bars,
    observations: obs, funding: JSON.parse(new TextDecoder().decode(i.fundingBytes)), config });
  const report = run();
  expect(verifyEvaluatorReportBinding(r, report)).toEqual([]);
  expect(report.inputs.hoursSha256).toBe(r.evaluatorDigests!.hoursSha256);
  const altered = observations(); altered[5].bids[0].size = '0.24';
  expect(verifyEvaluatorReportBinding(r, run(altered))).toEqual(['observations']);
  expect(verifyEvaluatorReportBinding(r, run(undefined, { ...r.mapped!.config, latencyMs: 301 }))).toEqual(['config']);
  // The digest helper reproduces the evaluator's own canonical digest on an independent fixture.
  const smoke = smokeFixture();
  expect(evaluatorDigest(smoke.observations)).toBe(evaluateBtcExecution(smoke).inputs.observationsSha256);
  // Different bytes of the same value are different exact inputs.
  const pretty = preflightBtcInputs(input({ observationBytes: new TextEncoder().encode(JSON.stringify(observations(), null, 1)) }));
  expect(pretty.inputs.find(x => x.role === 'observations')!.sha256).not.toBe(r.inputs.find(x => x.role === 'observations')!.sha256);
  expect(pretty.evaluatorDigests!.observationsSha256).toBe(r.evaluatorDigests!.observationsSha256);
  const equivalentQuantity = preflightBtcInputs(input({ b: binding(protocol(), { sizing: { referencePrice: '100000.0', orderQuantity: '0.01500' } }) }));
  expect(equivalentQuantity.mapped?.configSha256).toBe(r.mapped?.configSha256);
});

function fixtureProtocol() {
  // These labels satisfy the schema in a temporary registry only.
  const fakeGate = (key: string) => ({ status: 'satisfied', evidence: [{ ref: `fixture/${key}.json`, sha256: '1'.repeat(64) }] });
  return protocol({ gates: { ...protocol().gates, 'sustained-feed': fakeGate('feed'),
    'funding-semantics': fakeGate('funding'), 'evaluation-runner': fakeGate('runner') } });
}

function plannedFixture(p = fixtureProtocol(), over: Record<string, unknown> = {}) {
  const settings = { ...binding(p), stressLatencyMs: 700, ...over };
  const planned = { ...p, btcEvaluatorPlanSha256: btcEvaluatorPlanDigest(settings) };
  const committed = { ...settings, protocolSha256: validateHoldoutProtocol(planned).protocolSha256 };
  return { planned, committed };
}

function fixtureStatistics(payload: BtcStatisticsPayload) {
  expect(payload.bootstrap.seed).toBe(20261129);
  const last = payload.points.at(-1)!;
  const reasons = payload.closedRoundTrips < payload.bootstrap.minimumTrades ? ['minimum-trades'] : [];
  return { schema: payload.schema, inputSha256: btcStatisticsRequestSha256(payload), bootstrap: payload.bootstrap,
    statistic: BTC_PAIRED_STATISTIC, periodMs: payload.periodMs, periods: payload.points.length - 1, closedRoundTrips: payload.closedRoundTrips,
    status: reasons.length ? 'inconclusive' : 'estimated', reasons,
    intervals: reasons.length ? null : { flat: { lower: -1, upper: 1 }, fundedHold: { lower: -1, upper: 1 } },
    excessMicros: { flat: String(last.candidateMicros - last.flatMicros), fundedHold: String(last.candidateMicros - last.fundedHoldMicros) } };
}

test('forward paper readback derives all four decisions and refuses changed scenario and worker identity', () => {
  const raw = smokeFixture();
  raw.valuation = { policy: BTC_VENUE_MARK_POLICY, points: raw.hours.map((bar, index) => {
    const t = bar.openTime + HOUR;
    return { t, observation: { receivedMs: t - 200, publicationMs: t - 300, price: String(bar.close),
      captureId: '3107d824-812c-41f3-b320-91721e1e56a5', fileSha256: 'a'.repeat(64), frame: index + 1 } };
  }) };
  const { planned, committed } = plannedFixture({ ...fixtureProtocol(), frozenAt: iso(raw.window.fromMs - HOUR),
    window: `${iso(raw.window.fromMs)}/${iso(raw.window.toMs)}` }, {
    evaluator: { ...binding(fixtureProtocol()).evaluator, version: BTC_VENUE_MARK_EVALUATOR_VERSION },
  });
  const timingReview = critiqueBtcPlan(bytes(planned), bytes(committed));
  expect(timingReview).toMatchObject({ status: 'changes-required', restCandleTiming: {
    earliestReceiptAfterLatencyMs: 60_300, canFitExclusiveDeadline: false, matchesHistoricalDecisionClock: false,
  } });
  expect(timingReview.findings.map(finding => finding.code)).toContain('rest-candles-miss-ioc-deadline');
  expect(timingReview.findings.map(finding => finding.code)).toContain('rest-candles-decide-after-close');
  expect(() => critiqueBtcPlan(bytes(planned), bytes({ ...committed, execution: { ...committed.execution, attemptWindowMs: 61_000 } }))).toThrow('pinned Standard evaluator binding');
  const wider = plannedFixture(planned, { ...committed, execution: { ...committed.execution, attemptWindowMs: 61_000 } });
  const widerReview = critiqueBtcPlan(bytes(wider.planned), bytes(wider.committed));
  expect(widerReview).toMatchObject({ status: 'changes-required', restCandleTiming: { canFitExclusiveDeadline: true, matchesHistoricalDecisionClock: false } });
  expect(widerReview.findings.map(finding => finding.code)).not.toContain('rest-candles-miss-ioc-deadline');
  const reviewDir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-candle-review-'));
  try {
    const protocolFile = join(reviewDir, 'protocol.json'), bindingFile = join(reviewDir, 'binding.json');
    writeFileSync(protocolFile, bytes(planned));
    writeFileSync(bindingFile, bytes(committed));
    const review = Bun.spawnSync([process.execPath, 'scripts/critique-btc-plan.ts', protocolFile, '--rest-candle-binding', bindingFile]);
    expect(review.exitCode).toBe(1);
    expect(JSON.parse(review.stdout.toString())).toEqual(timingReview);
  } finally { rmSync(reviewDir, { recursive: true, force: true }); }
  const bootstrap = { confidenceBps: 9500, meanBlockPeriods: 4, replications: 200, seed: 20261129, minimumPeriods: 6, minimumTrades: 1 };
  const resultFor = (payload: BtcStatisticsPayload) => {
    if (process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1') return runBtcStatisticsWorker(payload);
    return { ...fixtureStatistics(payload), intervals: { flat: { lower: 0.00001, upper: 0.0003 }, fundedHold: { lower: 0.00001, upper: 0.0003 } } };
  };
  const scenarios = evaluateBtcTrialScenarios(raw, 700).map(({ id, report }) => {
    // Controlled positive paired grids exercise the readback contract, not the fixture rule's economics.
    const { resultSha256: _original, ...body } = report;
    const initial = BigInt(body.baselines.flat.cashMicros);
    const periods = (timeMs: number) => BigInt(Math.max(0, (timeMs - body.scoringStartMs!) / HOUR));
    for (const point of body.strategy.equityGrid) point.equityMicros = String(initial + periods(point.t) * 2_000_000n);
    for (const point of body.baselines.fundedLong.equityGrid) point.equityMicros = String(initial + periods(point.t) * 1_000_000n);
    const retained = { ...body, resultSha256: evaluatorDigest(body) };
    const bridge = btcStatisticsInput(retained, bootstrap);
    expect(bridge.status).toBe('ready');
    if (bridge.status !== 'ready') throw new Error('Fixture requires a complete grid');
    expect(bridge.payload.closedRoundTrips).toBeGreaterThanOrEqual(1);
    return { id, report: retained, inputSha256: btcStatisticsRequestSha256(bridge.payload), workerResult: resultFor(bridge.payload),
      decision: { verdict: 'passed-criteria', reason: 'both-floors-cleared' } };
  });
  const evaluation: Parameters<typeof recheckPassingBtcScenarios>[2] = JSON.parse(canonicalEvaluatorJson({ scenarios,
    planSha256: planned.btcEvaluatorPlanSha256, inputManifestSha256: 'b'.repeat(64), combined: { verdict: 'passed-criteria', reason: 'all-scenarios-cleared' } }));
  expect(recheckPassingBtcScenarios(planned, committed, evaluation, resultFor)).toMatchObject({
    policy: { feeBps: 0, latencyMs: 300, orderQuantity: '0.015' },
    restCandleTiming: { finalityMarginMs: 60_000, earliestReceiptAfterLatencyMs: 60_300,
      canFitExclusiveDeadline: false, matchesHistoricalDecisionClock: false },
    scenarios: ['standard', 'higher-latency', 'plus-fee', 'top-level-depth'].map(id => ({ id, decision: 'passed-criteria' })),
  });
  const swap = structuredClone(evaluation);
  [swap.scenarios[1], swap.scenarios[2]] = [swap.scenarios[2], swap.scenarios[1]];
  expect(() => recheckPassingBtcScenarios(planned, committed, swap)).toThrow('identity or order');
  const substitute = structuredClone(evaluation);
  substitute.scenarios[0].workerResult = { ...substitute.scenarios[0].workerResult, inputSha256: 'c'.repeat(64) };
  expect(() => recheckPassingBtcScenarios(planned, committed, substitute)).toThrow('exact input');
  const changed = structuredClone(evaluation);
  changed.scenarios[0].workerResult = { ...changed.scenarios[0].workerResult, reasons: ['minimum-trades'] };
  expect(() => recheckPassingBtcScenarios(planned, committed, changed, resultFor)).toThrow('offline replay');
}, 45_000);

test('freeze and post-window preflight refuse substituted settings and invalid stress policy', () => {
  const { planned, committed } = plannedFixture();
  expect(btcEvaluatorPlanDigest(committed)).toBe(planned.btcEvaluatorPlanSha256);
  expect(checkBtcEvaluatorPlanAtFreeze(planned, bytes(committed), feeBytes, engine)).toEqual([]);
  const run = (b: unknown) => preflightBtcInputs(input({ p: planned, b }));
  expect(run(committed).mapped).toMatchObject({ planSha256: planned.btcEvaluatorPlanSha256, stressLatencyMs: 700 });
  for (const changed of [{ ...committed, stressLatencyMs: 701 }, { ...committed, statistics: { ...committed.statistics, seed: 1 } },
    { ...committed, sizing: { ...committed.sizing, orderQuantity: '0.01500' } }]) {
    expect(checkBtcEvaluatorPlanAtFreeze(planned, bytes(changed), feeBytes, engine).map(issue => issue.field)).toContain('protocol.btcEvaluatorPlanSha256');
    expect(fields(run(changed))).toContain('protocol.btcEvaluatorPlanSha256');
  }
  expect(checkBtcEvaluatorPlanAtFreeze(planned, bytes({ ...committed, protocolSha256: '0'.repeat(64) }), feeBytes, engine)[0].field).toBe('binding.protocolSha256');
  expect(checkBtcEvaluatorPlanAtFreeze(planned, bytes(committed), bytes({}), engine)[0].field).toBe('binding.feeArtifactSha256');
  const bad = plannedFixture(fixtureProtocol(), { stressLatencyMs: 5000 });
  expect(checkBtcEvaluatorPlanAtFreeze(bad.planned, bytes(bad.committed), feeBytes, engine).map(issue => issue.field)).toContain('binding.stressLatencyMs');
  const p = fixtureProtocol();
  expect(fields(preflightBtcInputs(input({ p, b: { ...binding(p), stressLatencyMs: 700 } })))).toContain('binding.stressLatencyMs');
  expect(preflightBtcInputs(input({ p })).mapped?.planSha256).toBeNull();
});

test('freeze refuses impossible closed trade sample floors before admission', () => {
  const plannedWindow = (hours: number, minimumTrades: number) => {
    const fixture = fixtureProtocol();
    return plannedFixture({ ...fixture, window: `${iso(START)}/${iso(START + hours * HOUR)}`,
      uncertainty: { ...fixture.uncertainty, meanBlockSeconds: 3600, minimumTrades } }, { statistics: { seed: 20261129, minimumPeriods: 2 } });
  };
  const check = (hours: number, minimumTrades: number) => {
    const { planned, committed } = plannedWindow(hours, minimumTrades);
    return checkBtcEvaluatorPlanAtFreeze(planned, bytes(committed), feeBytes, engine).map(rejection => rejection.field);
  };
  expect(check(25, 1)).toEqual(['protocol.window', 'protocol.uncertainty.minimumTrades', 'binding.statistics.minimumPeriods']);
  expect(check(26, 1)).toEqual(['protocol.uncertainty.minimumTrades', 'binding.statistics.minimumPeriods']);
  expect(check(27, 1)).toEqual([]);
  expect(check(84, 30)).toEqual(['protocol.uncertainty.minimumTrades']);
  expect(check(85, 30)).toEqual([]);
});

test('freeze validates the fixed BTC rule against the committed engine closure', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-freeze-'));
  try {
    const report = bytes({ symbols: ['BTC'],
      metadata: [{ symbol: 'BTC', market_id: 1, supported_price_decimals: 1, supported_size_decimals: 5 }],
      markets: [{ marketId: 1, tradesObserved: true }], sources: await hashAcceptanceSources(root), sustainedFeedAccepted: true });
    writeFileSync(join(dir, 'report.json'), report);
    const reportSha256 = sha256Hex(report);
    const localGate = (ref: string) => ({ status: 'satisfied', evidence: [{ ref, sha256: sha256Hex(readFileSync(resolve(root, ref))) }] });
    const p = fixtureProtocol();
    const { planned, committed } = plannedFixture({ ...p, gates: { ...p.gates,
      'sustained-feed': { status: 'satisfied', evidence: [{ ref: `acceptance:${crypto.randomUUID()}`, sha256: reportSha256 }] },
      'funding-semantics': localGate('research/funding-semantics.json'),
      'evaluation-runner': localGate('src/btc-holdout-rehearsal.ts'),
    } });
    const options = { acceptanceDirectory: () => dir, inspect: async () => ({ status: 'verified-completed', sustainedFeedAccepted: true, reportSha256 }) };
    expect(await materialChecks(root, planned, { ...options, evaluatorBindingBytes: bytes(committed) })).toEqual([]);
    for (const [key, value] of [['params', { lookback: 1 }], ['artifactHash', '0'.repeat(64)]] as const) {
      const changed = { ...planned, candidates: [{ ...planned.candidates[0], [key]: value }] };
      const failures = await materialChecks(root, changed, { ...options, evaluatorBindingBytes: bytes({ ...committed, protocolSha256: researchHash(changed) }) });
      expect(failures).toHaveLength(1);
      expect(failures[0]).toStartWith(`protocol.candidates[0].${key}:`);
    }
    expect(await materialChecks(root, planned, options)).toContain('BTC evaluator plan is pinned; supply --binding <file>');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('synthetic freeze, preflight, one-use admission, four scenarios and durable terminal seal', () => {
  const { planned: p, committed: b } = plannedFixture();
  const i = input({ p, b });
  const rawFunding = funding();
  const dir = mkdtempSync(join(tmpdir(), 'algory-btc-trial-rehearsal-'));
  const dbPath = join(dir, 'trials.sqlite');
  const trials = new ResearchTrials(dbPath);
  try {
    setSystemTime(new Date(T0 + 60_000));
    expect(checkBtcEvaluatorPlanAtFreeze(p, bytes(b), feeBytes, engine)).toEqual([]);
    const registration = trials.registerHoldout(p);
    const admission = { entry: 'tests/synthetic-btc-rehearsal', candidates: p.candidates, config: p.config, engine, provenance: {
      captures: [{ captureId: crypto.randomUUID(), sha256: sha256Hex(i.observationBytes), startedMs: START, endedMs: END,
        frames: observations().length, marketId: 1, symbol: 'BTC', source: HOLDOUT_VENUE.streamSource }],
      funding: { sourceDigest: rawFunding.sourceDigest, marketId: 1, symbol: 'BTC', from: rawFunding.from, to: rawFunding.to,
        rows: rawFunding.rows.length, observedAt: rawFunding.observedAt },
    } };
    expect(() => trials.admitHoldoutTrial(registration.id, admission)).toThrow('window has not ended');
    expect(trials.holdout(registration.id).use).toBeNull();
    setSystemTime(new Date(NOW));
    const preflight = preflightBtcInputs(i);
    expect(preflight.rejected).toEqual([]);
    expect(preflight.status).toBe('structure-checked');
    expect(preflight.protocol?.sha256).toBe(registration.protocolSha256);
    expect(preflight.authority.scoring).toBe(false);
    const manifest = describeBtcInputSnapshot(i, registration);
    const withoutClosingMark = { ...i, observationBytes: bytes(observations().slice(0, -1)) };
    expect(preflightBtcInputs(withoutClosingMark).facts.unmarkableBoundaries).toBe(1);
    expect(() => describeBtcInputSnapshot(withoutClosingMark, registration)).toThrow('1 unmarkable hourly boundaries');
    expect(() => verifyBtcInputSnapshot(withoutClosingMark, registration, manifest.manifestBytes, manifest.manifestSha256)).toThrow('1 unmarkable hourly boundaries');
    expect(trials.holdout(registration.id)).toMatchObject({ state: 'available-once', use: null, trial: null });
    expect(trials.list()).toHaveLength(0);
    const manifestPath = join(dir, 'input-manifest.json');
    writeFileSync(manifestPath, manifest.manifestBytes, { flag: 'wx' });
    expect(() => verifyBtcInputSnapshot(i, registration, manifest.manifestBytes, '0'.repeat(64))).toThrow('pinned digest');
    const reformatted = new TextEncoder().encode(JSON.stringify(observations(), null, 1));
    expect(() => verifyBtcInputSnapshot({ ...i, observationBytes: reformatted }, registration, manifest.manifestBytes, manifest.manifestSha256)).toThrow('differs from the pinned manifest');
    expect(() => verifyBtcInputSnapshot(i, { ...registration, id: crypto.randomUUID() }, manifest.manifestBytes, manifest.manifestSha256)).toThrow('differs from the pinned manifest');
    expect(() => verifyBtcInputSnapshot(i, { ...registration, protocolSha256: 'e'.repeat(64) }, manifest.manifestBytes, manifest.manifestSha256)).toThrow('does not match the frozen registration');
    expect(() => verifyBtcInputSnapshot({ ...i, candlesObservedAtMs: i.candlesObservedAtMs + 1 }, registration, manifest.manifestBytes, manifest.manifestSha256)).toThrow('differs from the pinned manifest');
    const verified = verifyBtcInputSnapshot(i, registration, manifest.manifestBytes, manifest.manifestSha256);
    i.observationBytes.fill(0);
    manifest.manifestBytes.fill(0);
    const evaluatorInput = verified.evaluatorInput();
    evaluatorInput.observations[0].bids[0].size = '999';
    evaluatorInput.config.latencyMs = 500;
    expect(verified.evaluatorInput().observations[0].bids[0].size).toBe('0.25');
    expect(verified.evaluatorInput().config.latencyMs).toBe(300);
    expect(() => trials.admitHoldoutTrial(registration.id, { ...admission, inputManifestSha256: 'bad' })).toThrow('holdout input manifest');
    expect(trials.holdout(registration.id).use).toBeNull();
    const { trial } = trials.admitHoldoutTrial(registration.id, { ...admission, inputManifestSha256: verified.manifestSha256 });
    expect(trials.get(trial.id).inputs).toContainEqual(expect.objectContaining({ role: 'input-manifest', sha256: verified.manifestSha256 }));
    // The public inspection view is a copy. Changing it cannot select another policy or worker plan.
    verified.preflight.mapped!.stressLatencyMs = 901;
    verified.preflight.mapped!.bootstrap.seed = 13;
    const evaluation = evaluateFrozenBtcTrial(verified, fixtureStatistics);
    const { scenarios } = evaluation;
    expect(verifyEvaluatorReportBinding(preflight, scenarios[0].report)).toEqual([]);
    expect(evaluation.combined.verdict).toBe('inconclusive');
    expect(scenarios.find(s => s.id === 'higher-latency')?.report.config.latencyMs).toBe(700);
    expect(evaluateFrozenBtcTrial(verified, payload => ({ ...fixtureStatistics(payload), inputSha256: '0'.repeat(64) })).combined.verdict).toBe('void');
    expect(evaluateFrozenBtcTrial(verified, () => { throw new Error('fixture worker unavailable'); }).combined.verdict).toBe('unresolved');
    if (process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1') {
      const realWorker = evaluateFrozenBtcTrial(verified);
      expect(realWorker.scenarios.every(s => s.workerResult?.status === 'estimated')).toBe(true);
      expect(realWorker.scenarios.map(s => s.inputSha256)).toEqual(scenarios.map(s => s.inputSha256));
      // The common post-warmup sample places the upper bound below the flat hurdle.
      expect(realWorker.combined).toMatchObject({ verdict: 'not-promoted', reason: 'scenario-failed-criteria' });
      expect(realWorker.scenarios[0].decision).toEqual({ verdict: 'not-promoted', reason: 'effect-below-floor', comparisons: ['flat'] });
    }
    const result = bytes({ mode: 'synthetic-fixture', suitableForPromotion: false, trialId: trial.id, protocolSha256: registration.protocolSha256,
      inputs: preflight.inputs, inputManifestSha256: evaluation.inputManifestSha256, planSha256: evaluation.planSha256, combined: evaluation.combined,
      scenarios: scenarios.map(({ id, report, inputSha256, decision }) => ({ id, resultSha256: report.resultSha256, inputSha256, decision })) });
    const resultRef = 'synthetic-result.json';
    writeFileSync(join(dir, resultRef), result, { flag: 'wx' });
    const seal = { status: 'completed', outcome: 'synthetic-rehearsal', resultRef, resultSha256: sha256Hex(result) } as const;
    trials.finish(trial.id, seal);
    const reopened = new ResearchTrials(dbPath);
    try {
      expect(reopened.holdout(registration.id)).toMatchObject({ state: 'consumed', trial: { id: trial.id, status: 'completed', outcome: 'synthetic-rehearsal' } });
      expect(reopened.verify(trial.id)).toBe(true);
      const pinned = reopened.get(trial.id).inputs.find(ref => ref.role === 'input-manifest')!;
      const restored = verifyBtcInputSnapshot(input({ p, b }), reopened.holdout(registration.id).registration, readFileSync(manifestPath), pinned.sha256!);
      expect(restored.preflight.mapped!.planSha256).toBe(p.btcEvaluatorPlanSha256);
      expect(restored.manifestSha256).toBe(verified.manifestSha256);
      expect(reopened.finish(trial.id, seal).terminal?.resultSha256).toBe(sha256Hex(readFileSync(join(dir, resultRef))));
      expect(() => reopened.finish(trial.id, { ...seal, resultSha256: 'f'.repeat(64) })).toThrow('terminal status is final');
      expect(() => reopened.admitHoldoutTrial(registration.id, admission)).toThrow('one-use');
      expect(reopened.list()).toHaveLength(1);
    } finally { reopened.close(); }
  } finally {
    setSystemTime();
    trials.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1' ? 130_000 : 10_000);

const recordedMarket = { market_id: 1, symbol: 'BTC', market_type: 'perp', status: 'active', price_decimals: 1, size_decimals: 5,
  supported_price_decimals: 1, supported_size_decimals: 5, supported_quote_decimals: 6, min_base_amount: '0.00100', min_quote_amount: '10.000000' };
function marketEvidence(...marketRows: Record<string, unknown>[]) {
  const body = bytes({ code: 200, order_book_details: marketRows });
  return { bytes: body, expectedSha256: sha256Hex(body) };
}

function continuousVenueFixture(store: Store, archiveRoot: string) {
  const evidence = new LighterEvidence(store), archive = new DataEngine(store, evidence, { root: archiveRoot });
  const market = { market_id: 1, symbol: 'BTC', supported_price_decimals: 1, supported_size_decimals: 5 };
  const quotes = new Map(observations().map(quote => [quote.receivedMs, quote]));
  const times = new Set<number>(quotes.keys());
  for (let wall = START - 250; wall < END + 4000; wall += 4000) times.add(wall);
  const epoch = crypto.randomUUID();
  let id = epoch, roll = 0, nonce = 0, frameCount = 0, bid = '100000.0', ask = '100005.0';
  const level = (price: string, size = '0.25') => ({ price, size });
  for (const wall of [...times].sort((a, b) => a - b)) {
    const clock = { wall, mono: wall - START + 1000 };
    if (!nonce) evidence.begin(id, [market], 5000, true, clock);
    else if (frameCount >= 1800) {
      evidence.finish(id, 'synthetic physical rollover', wall, 'limited');
      expect(archive.tick().archived).toContain(id);
      id = `${epoch}-r${++roll}`;
      evidence.begin(id, [market], 5000, true, clock);
      frameCount = 0;
    }
    const quote = quotes.get(wall), nextBid = quote?.bids[0].price ?? bid, nextAsk = quote?.asks[0].price ?? ask;
    const bids = nonce && nextBid === bid ? [] : [level(nextBid), ...(nonce ? [level(bid, '0')] : [])];
    const asks = nonce && nextAsk === ask ? [] : [level(nextAsk), ...(nonce ? [level(ask, '0')] : [])];
    evidence.append(id, JSON.stringify({ type: nonce ? 'update/order_book' : 'subscribed/order_book', channel: 'order_book:1', timestamp: wall - 30,
      order_book: { code: 0, begin_nonce: nonce, nonce: ++nonce, bids, asks } }), clock, []);
    evidence.append(id, JSON.stringify({ type: 'update/market_stats', channel: 'market_stats:1', timestamp: wall - 40,
      market_stats: { market_id: 1, symbol: 'BTC', mark_price: '100010.12345678', index_price: '100000', last_trade_price: '100000',
        funding_rate: '0.0001', current_funding_rate: '0.0001', funding_timestamp: wall - HOUR } }), clock, []);
    bid = nextBid; ask = nextAsk; frameCount += 2;
  }
  evidence.finish(id, 'synthetic ended root', END + 4000);
  expect(archive.tick().archived).toContain(id);
  return sha256Hex(readFileSync(join(archiveRoot, 'index.jsonl')));
}

(process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1' ? test : test.skip)('production runner verifies the historical audit and signed custody before one-use sealing in a temporary registry', async () => {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-production-test-'));
  const outputDirectory = join(directory, 'results'), archiveRoot = join(directory, 'archive');
  const registryPath = join(directory, 'registry.sqlite'), store = new Store(':memory:');
  try {
    const entries = [...engineEntries, BTC_HOLDOUT_ENTRY], currentEngine = engineIdentity(root, entries);
    for (const file of new Set([...acceptanceSourceFiles, ...currentEngine.sources.map(source => source.file), 'research/lighter-btc-standard-fee.json'])) {
      const target = join(directory, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, file), target);
    }
    mkdirSync(outputDirectory);
    const acceptanceId = crypto.randomUUID(), acceptanceDirectory = join(directory, 'data/acceptance', acceptanceId);
    mkdirSync(acceptanceDirectory, { recursive: true });
    const market = { market_id: 1, symbol: 'BTC', supported_price_decimals: 1, supported_size_decimals: 5 };
    await acceptanceFixture(acceptanceCriteria.sustainedMs, [market], [market], 'win32', {
      directory: acceptanceDirectory, startedAtMs: T0 - 3 * 24 * HOUR, sources: await hashAcceptanceSources(directory),
    });
    const settlement = settlementFixture(), settlementSha256 = sha256Hex(settlement.manifest);
    const settlementRef = 'data/funding-evidence/test-settlement.json';
    mkdirSync(dirname(join(directory, settlementRef)), { recursive: true });
    writeFileSync(join(directory, settlementRef), settlement.manifest);
    setSystemTime(new Date(T0 - HOUR));
    const stageADirectory = join(directory, 'stage-a');
    const stageAPlan = setupStageA(stageADirectory, stageATape(DEV, 'air-gap-breakout'), stageATape(CONFIRM, 'air-gap-breakout'));
    const developed = runStageA(stageADirectory, stageAPlan.planSha256, 'development', registryPath);
    runStageA(stageADirectory, stageAPlan.planSha256, 'confirmation', registryPath, stageAPlan.custody(developed.resultSha256));
    const audited = qualifyStageA(stageADirectory, stageAPlan.planSha256, registryPath);
    const candidate = { bytes: audited.bytes, stageADirectory };
    const frozen = fixtureProtocol();
    frozen.engine = { hash: currentEngine.hash, entries };
    frozen.btcStageAQualificationSha256 = audited.sha256;
    frozen.gates['sustained-feed'].evidence = [{ ref: `acceptance:${acceptanceId}`, sha256: sha256Hex(readFileSync(join(acceptanceDirectory, 'report.json'))) }];
    frozen.gates['funding-semantics'].evidence = [{ ref: settlementRef, sha256: settlementSha256 }];
    frozen.gates['evaluation-runner'].evidence = [{ ref: BTC_HOLDOUT_ENTRY, sha256: currentEngine.sources.find(source => source.file === BTC_HOLDOUT_ENTRY)!.sha256 }];
    const { planned, committed } = plannedFixture(frozen, { engine: { hash: currentEngine.hash, runtime: currentEngine.runtime,
      platform: currentEngine.platform, arch: currentEngine.arch }, evaluator: { ...binding(frozen).evaluator, version: BTC_VENUE_MARK_EVALUATOR_VERSION } });
    const protocolFile = join(directory, 'protocol.json'), bindingFile = join(directory, 'binding.json'), qualificationFile = join(directory, 'qualification.json');
    writeFileSync(protocolFile, bytes(planned));
    writeFileSync(bindingFile, bytes(committed));
    writeFileSync(qualificationFile, audited.bytes);
    const validated = Bun.spawnSync([process.execPath, join(directory, 'scripts/research-holdouts.ts'), 'validate',
      '--protocol', protocolFile, '--binding', bindingFile, '--stage-a', qualificationFile, '--stage-a-dir', stageADirectory, '--db', registryPath],
    { timeout: 30_000, stdout: 'pipe', stderr: 'pipe' });
    expect(JSON.parse(validated.stdout.toString())).toMatchObject({ valid: true, materialFailures: [], registered: false });
    expect(validated.exitCode).toBe(0);
    setSystemTime(new Date(T0 + 60_000));
    const proof = verifyBtcCandidateReview(candidate, planned, registryPath, T0);
    const sourceMismatch = { ...planned, candidates: [{ ...planned.candidates[0], artifactHash: 'e'.repeat(64) }] };
    expect(() => verifyBtcCandidateReview(candidate, sourceMismatch, registryPath, T0)).toThrow('exact rule source');
    const registry = new ResearchTrials(registryPath);
    let registration: ReturnType<ResearchTrials['registerHoldout']>;
    try {
      expect(() => registry.registerHoldout(planned)).toThrow('audited Stage A qualification');
      expect(() => registry.registerHoldout(planned, { stageA: { ...proof, confirmationResultSha256: 'f'.repeat(64) } })).toThrow('registry seal');
      registration = registry.registerHoldout(planned, { stageA: proof });
      const nextWindow = { ...planned, window: `${iso(START + 72 * HOUR)}/${iso(END + 72 * HOUR)}` };
      expect(() => registry.registerHoldout(nextWindow, { stageA: proof })).toThrow('already reserved one prospective holdout');
    } finally { registry.close(); }
    setSystemTime(new Date(NOW));

    const expectedIndexSha256 = continuousVenueFixture(store, archiveRoot), window = { fromMs: START, toMs: END };
    const archive = verifyBtcHoldoutArchive(archiveRoot, window, expectedIndexSha256);
    const projected = projectBtcVenueMarks(archiveRoot, archive, 1500);
    const request = { ...window, priceDecimals: 1, sizeDecimals: 5, levels: 5, maxObservations: 500,
      hourlyWindows: { markLookbackMs: 1500, attemptWindowMs: 5000 } };
    const depth = extractBtcArchiveDepth(archiveRoot, request);
    const raw = candles().map(k => ({ t: k.openTime, o: k.open, h: k.high, l: k.low, c: k.close, v: 1, V: k.close, i: 1 }));
    const fetchPage = Object.assign(async () => new Response(bytes({ code: 200, r: '5m', c: raw })), { preconnect: () => {} });
    const candleBundle = await collectCandles({ ...window, request: fetchPage, now: () => END + 2 * HOUR });
    const manifestBytes = bytes(candleBundle.manifest);
    const history = funding();
    const responseBytes = bytes({ code: 200, resolution: '1h', fundings: history.rows.map(row => ({ ...row, rate: '0.0001' })) });
    const fundingBundle = describePublicFundingBundle({ marketId: 1, symbol: 'BTC', from: history.from, to: history.to }, history.observedAt, responseBytes);
    const sources: Parameters<typeof describeBtcInputLineage>[0] = [input({ p: planned, b: committed, currentEngine, fundingBytes: fundingBundle.historyBytes }),
      { manifestBytes, expectedManifestSha256: sha256Hex(manifestBytes), candleBytes: bytes(candleBundle.klines), pages: candleBundle.pages.map(page => page.body) },
      { archiveRoot, request, expectedProjectionSha256: depth.sha256, expectedIndexSha256,
        venueMarks: { maxAgeMs: 1500, expectedProjectionSha256: projected.sha256 } }, marketEvidence(recordedMarket),
      { manifestBytes: fundingBundle.manifestBytes, expectedManifestSha256: fundingBundle.manifestSha256, responseBytes }];
    const { publicKey, privateKey } = generateKeyPairSync('ed25519'), keyDer = publicKey.export({ format: 'der', type: 'spki' });
    const keySha256 = sha256Hex(keyDer), expires = new Date(Date.parse(NOW) + 3600_000).toISOString();
    const base = { repositoryRoot: directory, registryPath, registrationId: registration.id, sources, settlement, candidate };
    await expect(draftBtcHoldoutReview({ ...base, candidate: { ...candidate, bytes: bytes({ schema: 'algory-btc-stage-a-qualification-v1' }) } },
      keySha256, expires)).rejects.toThrow('pinned before registration');
    const draft = await draftBtcHoldoutReview(base, keySha256, expires);
    const retained = { snapshotBytes: draft.snapshot.manifestBytes, snapshotSha256: draft.snapshot.manifestSha256,
      lineageBytes: draft.lineageBytes, lineageSha256: draft.lineageSha256 };
    expect(draft.facts).toMatchObject({ registrationId: registration.id, settlementSha256, candidateReviewSha256: audited.sha256 });
    const review = { bytes: draft.reviewBytes, keyDer, keySha256, signature: sign(null, draft.reviewBytes, privateKey) };
    const run = { ...base, outputDirectory, retained, review };
    await expect(prepareBtcHoldout({ ...run, review: { ...review, signature: new Uint8Array(64) } })).rejects.toThrow('signature');
    const devTape = join(stageADirectory, 'development-tape.json'), originalTape = readFileSync(devTape);
    writeFileSync(devTape, '\n', { flag: 'a' });
    await expect(prepareBtcHoldout(run)).rejects.toThrow('Stage A tape differs');
    writeFileSync(devTape, originalTape);
    expect(inspectBtcHoldoutResult(registryPath, outputDirectory, registration.id)).toMatchObject({ state: 'available-once', report: null });
    const forward = { repositoryRoot: directory, registryPath, resultsDirectory: outputDirectory, registrationId: registration.id,
      protocolSha256: registration.protocolSha256, resultSha256: '0'.repeat(64), bindingBytes: bytes(committed) };
    expect(await inspectBtcForwardPaperEvidence(forward)).toMatchObject({ status: 'blocked', reason: 'available-once', authority: { paperAuthorized: false } });
    const prepared = await prepareBtcHoldout(run);
    expect(prepared.preview).toMatchObject({ state: 'verified-for-one-use', evidence: { stageA: proof }, authority: { ordersAuthorized: false } });
    expect(Object.isFrozen(prepared.preview.evidence)).toBe(true);
    expect(Object.isFrozen(prepared.preview.evidence.stageA)).toBe(true);
    expect(() => prepared.scoreOnce('CHECK')).toThrow('confirmation');
    setSystemTime(new Date(expires));
    expect(() => prepared.scoreOnce('SCORE-ONCE')).toThrow('expired');
    setSystemTime(new Date(NOW));
    const terminal = prepared.scoreOnce('SCORE-ONCE');
    const inspected = inspectBtcHoldoutResult(registryPath, outputDirectory, registration.id);
    expect(inspected).toMatchObject({ state: 'sealed', report: { trialId: terminal.id, stageA: proof, authority: { paperAuthorized: false, ordersAuthorized: false } } });
    expect(inspected.report!.evaluation.scenarios).toHaveLength(4);
    const resultSha256 = terminal.terminal!.resultSha256!;
    const registryBefore = sha256Hex(readFileSync(registryPath));
    await expect(inspectBtcForwardPaperEvidence(forward)).rejects.toThrow('retained forward handoff pin');
    const handoff = await inspectBtcForwardPaperEvidence({ ...forward, resultSha256 });
    expect(handoff).toMatchObject({ status: 'blocked', reason: terminal.terminal!.outcome, trialId: terminal.id, resultSha256,
      authority: { paperAuthorized: false, ordersAuthorized: false, promotionAuthorized: false } });
    const handoffCli = Bun.spawnSync([process.execPath, resolve(root, 'scripts/btc-forward-paper-evidence.ts'), registryPath,
      outputDirectory, registration.id, registration.protocolSha256, resultSha256, bindingFile],
    { cwd: directory, timeout: 15_000, stdout: 'pipe', stderr: 'pipe' });
    expect(handoffCli.exitCode).toBe(1);
    expect(JSON.parse(handoffCli.stdout.toString())).toEqual(handoff);
    expect(sha256Hex(readFileSync(registryPath))).toBe(registryBefore);
    await expect(prepareBtcHoldout(run)).rejects.toThrow('available-once');
    writeFileSync(join(outputDirectory, terminal.terminal!.resultRef!), '\n', { flag: 'a' });
    expect(() => inspectBtcHoldoutResult(registryPath, outputDirectory, registration.id)).toThrow('differs from its registry seal');
  } finally {
    setSystemTime(); store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 130_000);

test('v6 admits only the pinned continuous archive and uses its venue mark for both exposed lanes', async () => {
  const legacy = binding(fixtureProtocol());
  const { planned: p, committed: b } = plannedFixture(fixtureProtocol(), { evaluator: { ...legacy.evaluator, version: BTC_VENUE_MARK_EVALUATOR_VERSION } });
  expect(checkBtcEvaluatorPlanAtFreeze(p, bytes(b), feeBytes, engine)).toEqual([]);
  expect(fields(preflightBtcInputs(input({ p, b })))).toContain('venue-marks');
  const rawFunding = funding();
  const responseBytes = bytes({ code: 200, resolution: '1h', fundings: rawFunding.rows.map(row => ({ ...row, rate: '0.0001' })) });
  const fundingBundle = describePublicFundingBundle({ marketId: 1, symbol: 'BTC', from: rawFunding.from, to: rawFunding.to }, rawFunding.observedAt, responseBytes);
  const i = input({ p, b, fundingBytes: fundingBundle.historyBytes });
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-v6-'));
  const archiveRoot = join(directory, 'archive'), rehearsal = createBtcHoldoutRehearsal(), store = new Store(':memory:');
  try {
    setSystemTime(new Date(T0 + 60_000));
    const registration = rehearsal.register(p);
    setSystemTime(new Date(NOW));
    const expectedIndexSha256 = continuousVenueFixture(store, archiveRoot);
    const window = { fromMs: START, toMs: END }, maxAgeMs = 1500;
    const archive = verifyBtcHoldoutArchive(archiveRoot, window, expectedIndexSha256);
    const projected = projectBtcVenueMarks(archiveRoot, archive, maxAgeMs);
    expect(archive.members.length).toBeGreaterThan(1);
    expect(projected.grid.points).toHaveLength(HOURS);
    expect(projected.grid.points.every(point => point.observation !== null)).toBe(true);
    const request = { ...window, priceDecimals: 1, sizeDecimals: 5, levels: 5, maxObservations: 500,
      hourlyWindows: { markLookbackMs: 1500, attemptWindowMs: 5000 } };
    const depth = extractBtcArchiveDepth(archiveRoot, request);
    const rawCandles = candles().map(k => ({ t: k.openTime, o: k.open, h: k.high, l: k.low, c: k.close, v: 1, V: k.close, i: 1 }));
    const fetchPage = Object.assign(async () => new Response(bytes({ code: 200, r: '5m', c: rawCandles })), { preconnect: () => {} });
    const candleBundle = await collectCandles({ ...window, request: fetchPage, now: () => i.candlesObservedAtMs });
    const manifestBytes = bytes(candleBundle.manifest);
    const sources: Parameters<typeof describeBtcInputLineage>[0] = [i,
      { manifestBytes, expectedManifestSha256: sha256Hex(manifestBytes), candleBytes: bytes(candleBundle.klines), pages: candleBundle.pages.map(page => page.body) },
      { archiveRoot, request, expectedProjectionSha256: depth.sha256, expectedIndexSha256, venueMarks: { maxAgeMs, expectedProjectionSha256: projected.sha256 } },
      marketEvidence(recordedMarket), { manifestBytes: fundingBundle.manifestBytes, expectedManifestSha256: fundingBundle.manifestSha256, responseBytes }];
    const lineage = await describeBtcInputLineage(sources, registration);
    const retained = { ...lineage, snapshotBytes: lineage.snapshot.manifestBytes, snapshotSha256: lineage.snapshot.manifestSha256 };
    expect(JSON.parse(Buffer.from(lineage.lineageBytes).toString()).venueMarks).toMatchObject({
      projectionSha256: projected.sha256, indexSha256: expectedIndexSha256, archiveSha256: archive.sha256,
    });
    const verified = await verifyBtcInputLineage(sources, registration, retained);
    expect(verified.evaluatorInput().valuation).toEqual(projected.grid);
    const direct = { ...i, candleBytes: sources[1].candleBytes, observationBytes: Buffer.from(canonicalJson(depth.observations)) };
    const altered = structuredClone(projected.grid);
    altered.points.at(-1)!.observation = null;
    expect(() => describeBtcInputSnapshot({ ...direct, venueMarkBytes: bytes(altered) }, registration)).toThrow('unmarkable hourly boundaries');
    expect(() => verifyBtcInputSnapshot({ ...direct, venueMarkBytes: bytes(projected.grid) }, registration,
      retained.snapshotBytes, retained.snapshotSha256)).toThrow('differs from the pinned manifest');
    const structural = verifyBtcInputSnapshot({ ...direct, venueMarkBytes: Buffer.from(canonicalJson(projected.grid)) },
      registration, retained.snapshotBytes, retained.snapshotSha256);
    expect(() => evaluateFrozenBtcTrial(structural, fixtureStatistics)).toThrow('verified venue mark archive lineage');
    const forged = structuredClone(sources);
    forged[2].venueMarks!.expectedProjectionSha256 = 'f'.repeat(64);
    await expect(rehearsal.run({ registrationId: registration.id, sources: forged, retained })).rejects.toThrow('pinned venue mark projection');
    expect(rehearsal.inspect(registration.id).holdout.use).toBeNull();
    const fixtureCaptures = archive.members.map(({ capture }) => capture);
    const mismatched = fixtureCaptures.map((capture, j) => j ? capture : { ...capture, sha256: 'f'.repeat(64) });
    await expect(rehearsal.run({ registrationId: registration.id, sources, retained, fixtureCaptures: mismatched })).rejects.toThrow('differ from the verified');
    expect(rehearsal.inspect(registration.id).holdout.use).toBeNull();
    const v5 = evaluateBtcExecution({ ...verified.evaluatorInput(), valuation: undefined });
    const useRealWorker = process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1';
    await rehearsal.run({ registrationId: registration.id, sources, retained, worker: useRealWorker ? runBtcStatisticsWorker : fixtureStatistics });
    const sealed = rehearsal.inspect(registration.id);
    expect(sealed.report?.evaluation.scenarios).toHaveLength(4);
    const result = sealed.report!.evaluation.scenarios[0].report;
    expect(sealed.report!.evaluation.scenarios.map(({ report }) => report.inputs.valuation))
      .toEqual(Array.from({ length: 4 }, () => result.inputs.valuation));
    expect(result.version).toBe(BTC_VENUE_MARK_EVALUATOR_VERSION);
    expect(result.strategy.events).toEqual(v5.strategy.events);
    expect(result.baselines.fundedLong.events).toEqual(v5.baselines.fundedLong.events);
    expect(verifyEvaluatorReportBinding(verified.preflight, result)).toEqual([]);
    for (const lane of [result.strategy, result.baselines.fundedLong]) {
      const openPoints = lane.equityGrid.filter(point => BigInt(point.positionAtoms) > 0n);
      expect(openPoints.length).toBeGreaterThan(0);
      for (const point of openPoints) {
        const paperValue = markedMicros(BigInt(point.positionAtoms) * 1000n, 100010.12345678);
        expect(point.equityMicros).toBe((BigInt(point.cashMicros) + paperValue).toString());
        expect(point.venueMark?.fileSha256).toMatch(/^[a-f0-9]{64}$/);
      }
    }
    const fills: Fill[] = [], settlements: FundingEvent[] = [];
    for (const [ordinal, event] of result.strategy.events.entries()) {
      const time = new Date(event.t).toISOString();
      if (event.kind === 'funding' && event.positionAtoms !== '0') {
        settlements.push({ version: 1, id: `fixture-funding-${ordinal}`, symbol: 'BTC-USD', marketId: 1,
          timestamp: event.t / 1000, time, rate: '0.0001', direction: event.direction, valuePerUnit: event.valuePerUnit,
          positionAtoms: (BigInt(event.positionAtoms) * 1000n).toString(), paymentMicros: event.paymentMicros,
          source: 'fixture', raw: null, recordedAt: time, sha256: 'a'.repeat(64) });
      } else if (event.kind === 'attempt' && event.filledAtoms !== '0') {
        const quantity = Number(event.filledAtoms) / 100_000;
        fills.push({ id: `fixture-fill-${ordinal}`, account: 'paper-mainnet', botId: 'orion', symbol: 'BTC-USD',
          side: event.side, quantity, price: Number(event.quoteMicros) / 1_000_000 / quantity,
          fee: Number(event.feeMicros) / 1_000_000, time, multiplier: 1, source: 'paper', reason: 'fixture',
          settlement: { version: 2, leverage: 1, effect: event.side === 'buy' ? 'open' : 'reduce',
            quantityAtoms: (BigInt(event.filledAtoms) * 1000n).toString(), quoteMicros: event.quoteMicros, feeMicros: event.feeMicros } });
      }
    }
    expect(fills.length).toBeGreaterThan(1);
    expect(settlements.length).toBeGreaterThan(0);
    const ledger = { capital: 10000, fills, funding: settlements };
    for (const point of result.strategy.equityGrid) {
      expect(reconcileBtcPaperValuationAt(result, 'strategy', point.t, ledger)).toMatchObject({ status: 'matched', differences: [] });
    }
    const alteredFills = structuredClone(fills);
    alteredFills[0].settlement!.feeMicros = (BigInt(alteredFills[0].settlement!.feeMicros) + 1n).toString();
    expect(reconcileBtcPaperValuationAt(result, 'strategy', END, { ...ledger, fills: alteredFills })).toMatchObject({
      status: 'divergent', differences: ['cashMicros', 'feesMicros', 'equityMicros'],
    });
    expect(sealed.holdout.state).toBe('consumed');
    await expect(rehearsal.run({ registrationId: registration.id, sources, retained })).rejects.toThrow('already used');
  } finally {
    setSystemTime();
    store.db.close();
    rmSync(rehearsal.root, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
}, 130_000);

test('pins recorded BTC market identity, precision, and exchange minimums', () => {
  const evidence = marketEvidence(recordedMarket);
  expect(verifyRecordedBtcMarketMetadata(evidence)).toEqual({ sha256: evidence.expectedSha256, priceDecimals: 1, sizeDecimals: 5,
    quoteDecimals: 6, minBaseAmount: '0.00100', minQuoteAmount: '10.000000' });
  expect(() => verifyRecordedBtcMarketMetadata({ ...evidence, expectedSha256: '2'.repeat(64) })).toThrow('pinned digest');
  expect(() => verifyRecordedBtcMarketMetadata(marketEvidence(recordedMarket, recordedMarket))).toThrow('Expected one active');
  expect(() => verifyRecordedBtcMarketMetadata(marketEvidence({ ...recordedMarket, price_decimals: 2 }))).toThrow('declared precision');
  expect(() => verifyRecordedBtcMarketMetadata(marketEvidence({ ...recordedMarket, min_quote_amount: '0' }))).toThrow('minimums');
});

test('raw source lineage passes one-use rehearsal admission and seals the artifact across fresh registry opens', async () => {
  const { planned: p, committed: b } = plannedFixture();
  const raw = funding();
  const responseBytes = bytes({ code: 200, resolution: '1h', fundings: raw.rows.map(row => ({ ...row, rate: '0.0001' })) });
  const fundingBundle = describePublicFundingBundle({ marketId: 1, symbol: 'BTC', from: raw.from, to: raw.to }, raw.observedAt, responseBytes);
  const i = input({ p, b, fundingBytes: fundingBundle.historyBytes });
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-lineage-'));
  const archiveRoot = join(dir, 'archive'), rehearsal = createBtcHoldoutRehearsal();
  const store = new Store(':memory:');
  try {
    setSystemTime(new Date(T0 + 60_000));
    const registration = rehearsal.register(p);
    setSystemTime(new Date(NOW));
    const evidence = new LighterEvidence(store), archive = new DataEngine(store, evidence, { root: archiveRoot });
    const market = { market_id: 1, symbol: 'BTC', supported_price_decimals: 1, supported_size_decimals: 5 };
    for (const quote of observations()) {
      const id = crypto.randomUUID(), clock = { wall: quote.receivedMs, mono: 0 };
      evidence.begin(id, [market], 5000, false, clock);
      evidence.append(id, JSON.stringify({ type: 'subscribed/order_book', channel: 'order_book:1', timestamp: quote.publicationMs,
        order_book: { code: 0, nonce: quote.seq, bids: quote.bids, asks: quote.asks } }), clock, []);
      evidence.finish(id, 'synthetic fragment', clock.wall);
      expect(archive.tick().archived).toEqual([id]);
    }
    const request = { fromMs: START, toMs: END, priceDecimals: 1, sizeDecimals: 5, levels: 5, maxObservations: 200 };
    const projected = extractBtcArchiveDepth(archiveRoot, request);
    const rawCandles = candles().map(k => ({ t: k.openTime, o: k.open, h: k.high, l: k.low, c: k.close, v: 1, V: k.close, i: 1 }));
    const fetchPage = Object.assign(async () => new Response(bytes({ code: 200, r: '5m', c: rawCandles })), { preconnect: () => {} });
    const candleBundle = await collectCandles({ fromMs: START, toMs: END, request: fetchPage, now: () => i.candlesObservedAtMs });
    const manifestBytes = bytes(candleBundle.manifest);
    const sources: Parameters<typeof describeBtcInputLineage>[0] = [i,
      { manifestBytes, expectedManifestSha256: sha256Hex(manifestBytes), candleBytes: bytes(candleBundle.klines), pages: candleBundle.pages.map(page => page.body) },
      { archiveRoot, request, expectedProjectionSha256: projected.sha256 }, marketEvidence(recordedMarket),
      { manifestBytes: fundingBundle.manifestBytes, expectedManifestSha256: fundingBundle.manifestSha256, responseBytes }];
    const lineage = await describeBtcInputLineage(sources, registration);
    const retained = { ...lineage, snapshotBytes: lineage.snapshot.manifestBytes, snapshotSha256: lineage.snapshot.manifestSha256 };
    const verified = await verifyBtcInputLineage(sources, registration, retained);
    expect(verified.evaluatorInput().observations).toEqual(projected.observations);
    expect(verified.preflight.authority.scoring).toBe(false);
    expect(JSON.parse(Buffer.from(lineage.lineageBytes).toString())).toMatchObject({ marketMetadata: { sha256: sources[3].expectedSha256 },
      funding: { manifestSha256: fundingBundle.manifestSha256, sourceDigest: fundingBundle.history.sourceDigest },
      scope: { executionCoverageQualified: false, fundingSettlementVerified: false, priorAccessVerified: false } });
    const differentMinimum = marketEvidence({ ...recordedMarket, min_base_amount: '0.002' });
    await expect(verifyBtcInputLineage([sources[0], sources[1], sources[2], differentMinimum, sources[4]], registration, retained)).rejects.toThrow('preflight precision and minimum size');
    const differentQuoteMinimum = marketEvidence({ ...recordedMarket, min_quote_amount: '11.00' });
    await expect(verifyBtcInputLineage([sources[0], sources[1], sources[2], differentQuoteMinimum, sources[4]], registration, retained))
      .rejects.toThrow('minimum size or quote');
    await expect(verifyBtcInputLineage([sources[0], sources[1], sources[2], sources[3]], registration, retained)).rejects.toThrow('requires a pinned public funding bundle');
    await expect(verifyBtcInputLineage(sources, { ...registration, id: crypto.randomUUID() }, retained)).rejects.toThrow('pinned input lineage');
    const fixtureCaptures = [{ captureId: crypto.randomUUID(), sha256: projected.sha256, startedMs: START, endedMs: END, frames: projected.observations.length,
      marketId: 1, symbol: 'BTC', source: HOLDOUT_VENUE.streamSource }];
    const requestRun = { registrationId: registration.id, sources, retained, fixtureCaptures };
    setSystemTime(new Date(END - 1));
    await expect(rehearsal.run(requestRun)).rejects.toThrow('window has not ended');
    setSystemTime(new Date(NOW));
    await expect(rehearsal.run({ ...requestRun, retained: { ...retained, lineageSha256: '0'.repeat(64) } })).rejects.toThrow('pinned digest');
    expect(rehearsal.inspect(registration.id).holdout.use).toBeNull();
    let worked = 0;
    const useRealWorker = process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1';
    const attempt = () => rehearsal.run({ ...requestRun, worker: payload => {
      worked++;
      // Read through a separate SQLite connection while the attempt is running.
      expect(rehearsal.inspect(registration.id)).toMatchObject({ holdout: { state: 'consumed' }, trial: { status: 'started' }, report: null });
      return useRealWorker ? runBtcStatisticsWorker(payload) : fixtureStatistics(payload);
    } });
    const attempts = await Promise.allSettled([attempt(), attempt()]);
    expect(attempts.map(item => item.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(attempts.find(item => item.status === 'rejected')!.reason.message).toMatch(/one-use|already used/);
    expect(worked).toBe(4);
    const sealed = rehearsal.inspect(registration.id);
    expect(sealed.trial?.inputs).toContainEqual(expect.objectContaining({ role: 'input-lineage', sha256: verified.lineageSha256 }));
    expect(sealed.trial?.inputs).toContainEqual(expect.objectContaining({ role: 'funding-history', sha256: fundingBundle.history.sourceDigest }));
    const verdict = useRealWorker ? 'not-promoted' : 'inconclusive';
    expect(sealed).toMatchObject({ holdout: { state: 'consumed' }, trial: { status: useRealWorker ? 'completed' : 'inconclusive', terminal: { outcome: verdict } },
      report: { authority: { fixtureOnly: true, promotionAuthorized: false, ordersAuthorized: false }, evaluation: { combined: { verdict } } } });
    const readback = () => Bun.spawnSync([process.execPath, resolve('scripts/inspect-btc-holdout-rehearsal.ts'), rehearsal.root, registration.id], { stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
    const external = readback();
    expect(external.exitCode).toBe(0);
    expect(JSON.parse(external.stdout.toString())).toMatchObject({ fixtureOnly: true, artifactVerified: true, resultSha256: sealed.trial!.terminal!.resultSha256 });
    const artifact = join(rehearsal.root, sealed.trial!.terminal!.resultRef!);
    writeFileSync(artifact, `${readFileSync(artifact, 'utf8')}\n`);
    expect(() => rehearsal.inspect(registration.id)).toThrow('differs from its registry seal');
    const changed = readback();
    expect(changed.exitCode).toBe(2);
    expect(changed.stderr.toString()).toContain('differs from its registry seal');
    await expect(rehearsal.run(requestRun)).rejects.toThrow('already used');
    const first = JSON.parse(readFileSync(join(archiveRoot, 'index.jsonl'), 'utf8').split('\n')[0]);
    writeFileSync(first.file, `${readFileSync(first.file, 'utf8')}\n`);
    await expect(verifyBtcInputLineage(sources, registration, retained)).rejects.toThrow('trusted BTC depth projection');
  } finally { setSystemTime(); store.db.close(); rmSync(dir, { recursive: true, force: true }); rmSync(rehearsal.root, { recursive: true, force: true }); }
}, process.env.ALGORY_VERIFY_REAL_BTC_WORKER === '1' ? 150_000 : 30_000);

test('adverse mapping mismatches are rejected with explicit field, value and reason', () => {
  const p = protocol();
  const cases: [string, Partial<PreflightInput> & { p?: any; b?: any }, string, RegExp][] = [
    ['binding latency differs', { b: binding(p, { execution: { ...binding(p).execution, latencyMs: 400 } }) }, 'binding.execution.latencyMs', /executionDelayMs/],
    ['quantity rounded up', { b: binding(p, { sizing: { referencePrice: '100000.0', orderQuantity: '0.01501' } }) }, 'binding.sizing.orderQuantity', /0\.015/],
    ['reference price elsewhere', { b: binding(p, { sizing: { referencePrice: '90000.0', orderQuantity: '0.015' } }) }, 'binding.sizing.orderQuantity', /0\.01666/],
    ['taker fee not Standard', { p: protocol({ costs: { ...protocol().costs, takerFeeBps: 0.5 } }) }, 'protocol.costs', /published BTC regular IOC schedule/],
    ['tier differs from artifact', { p: protocol({ costs: { ...protocol().costs, feeTier: 'plus', makerFeeBps: 0.5, takerFeeBps: 0.5 } }) }, 'protocol.costs', /selected BTC regular IOC tier/],
    ['candidate bytes differ', { p: protocol({ candidates: [{ strategyId: BTC_HOURLY_BREAKOUT.id, params: {}, artifactHash: 'b'.repeat(64) }] }) }, 'protocol.candidates[0].artifactHash', /src\/btc-hourly-breakout\.ts/],
    ['registry candidate', { p: protocol({ candidates: [{ strategyId: 'breakout-v1', params: {}, artifactHash: ruleSha }] }) }, 'protocol.candidates[0].strategyId', /btc-hourly-breakout-draft/],
    ['binding for another protocol', { b: binding(p, { protocolSha256: 'c'.repeat(64) }) }, 'binding.protocolSha256', /canonical protocol digest/],
    ['fee bytes differ', { feeArtifactBytes: new TextEncoder().encode(JSON.stringify(JSON.parse(new TextDecoder().decode(feeBytes)), null, 4)) }, 'binding.feeArtifactSha256', /fee artifact bytes/],
    ['evaluator version', { b: binding(p, { evaluator: { ...binding(p).evaluator, version: 'btc-execution-evaluator/v4' } }) }, 'binding.evaluator.version', /v5/],
  ];
  for (const [name, over, field, reason] of cases) {
    const r = preflightBtcInputs(input(over));
    const hit = r.rejected.find(x => x.field === field);
    expect({ name, status: r.status, mapped: r.mapped, reason: hit && reason.test(hit.reason) }).toEqual({ name, status: 'blocked', mapped: null, reason: true });
  }
});

test('engine and runtime are locked for a frozen trial', () => {
  const upgraded = { ...engine, runtime: 'bun:9.9.9' }, { hash: _h, ...body } = upgraded;
  const rehashed = { ...upgraded, hash: researchHash(body) };
  const r = preflightBtcInputs(input({ currentEngine: rehashed }));
  expect(fields(r)).toEqual(expect.arrayContaining(['engine.hash', 'engine.runtime']));
  const missing = engineIdentity(root, ['src/btc-execution-evaluator.ts']);
  const p = protocol({ engine: { hash: missing.hash, entries: ['src/btc-execution-evaluator.ts'] } });
  const m = preflightBtcInputs(input({ p, b: binding(p, { engine: { hash: missing.hash, runtime: missing.runtime, platform: missing.platform, arch: missing.arch } }), currentEngine: missing }));
  expect(m.rejected.filter(x => x.field === 'engine.sources').map(x => x.value)).toEqual(
    REQUIRED_ENGINE_SOURCES.filter(file => !missing.sources.some(source => source.file === file)));
  const { hash: _original, ...engineBody } = engine;
  const incompleteBody = { ...engineBody, sources: engineBody.sources.filter(source => source.file !== 'src/btc-valuation.ts') };
  const incomplete = { ...incompleteBody, hash: researchHash(incompleteBody) };
  const withoutValuation = preflightBtcInputs(input({ currentEngine: incomplete }));
  expect(withoutValuation.rejected).toContainEqual(expect.objectContaining({ field: 'engine.sources', value: 'src/btc-valuation.ts' }));
  const forged = { ...engine, sources: engine.sources.map(s => s.file === 'src/btc-hourly-breakout.ts' ? { ...s, sha256: 'b'.repeat(64) } : s) };
  const checkedForgery = preflightBtcInputs(input({ currentEngine: forged }));
  expect(checkedForgery.rejected).toContainEqual(expect.objectContaining({ field: 'engine.hash', reason: 'does not match the supplied engine identity contents' }));
});

test('unmappable protocol and binding values are refused, not rounded or widened', () => {
  const cases: [string, any, string][] = [
    ['leverage', protocol({ config: { ...protocol().config, leverage: 2 } }), 'protocol.config.leverage'],
    ['worst price above evaluator cap', protocol({ costs: { ...protocol().costs, worstPriceBps: 100 } }), 'protocol.costs.worstPriceBps'],
    ['depth above evaluator cap', protocol({ costs: { ...protocol().costs, maxDepthLevels: 500 } }), 'protocol.costs.maxDepthLevels'],
    ['short benchmark', protocol({ benchmarks: { ...protocol().benchmarks, fundingInclusive: { kind: 'perp-hold-short', notionalUsd: 1500 } } }), 'protocol.benchmarks.fundingInclusive.kind'],
    ['benchmark notional', protocol({ benchmarks: { ...protocol().benchmarks, fundingInclusive: { kind: 'perp-hold-long', notionalUsd: 1000 } } }), 'protocol.benchmarks.fundingInclusive.notionalUsd'],
    ['capital float drift', protocol({ config: { ...protocol().config, capital: 10000.0000001 } }), 'protocol.config.capital'],
    ['fractional block', protocol({ uncertainty: { ...protocol().uncertainty, meanBlockSeconds: 5400 } }), 'protocol.uncertainty.meanBlockSeconds'],
    ['alpha outside worker range', protocol({ uncertainty: { ...protocol().uncertainty, alpha: 0.3 } }), 'protocol.uncertainty.alpha'],
    ['alpha too precise', protocol({ uncertainty: { ...protocol().uncertainty, alpha: 0.00001 } }), 'protocol.uncertainty.alpha'],
    ['replications above worker', protocol({ uncertainty: { ...protocol().uncertainty, replications: 6000 } }), 'protocol.uncertainty.replications'],
    ['minimum trades above worker', protocol({ uncertainty: { ...protocol().uncertainty, minimumTrades: 10001 } }), 'protocol.uncertainty.minimumTrades'],
    ['Standard latency below 300 ms', protocol({ costs: { ...protocol().costs, executionDelayMs: 299 } }), 'protocol.costs.executionDelayMs'],
    ['window leaves no decision hour', protocol({ window: `${iso(START)}/${iso(START + 24 * HOUR)}` }), 'protocol.window'],
  ];
  for (const [name, p, field] of cases) {
    const b = binding(p, name === 'Standard latency below 300 ms' ? { execution: { ...binding(p).execution, latencyMs: 299 } } : {});
    const r = preflightBtcInputs(input({ p, b }));
    expect({ name, status: r.status, has: fields(r).includes(field) }).toEqual({ name, status: 'blocked', has: true });
  }
  const pre = preflightBtcInputs(input({ b: binding(protocol(), { warmup: { mode: 'pre-window' } }) }));
  expect(pre.rejected).toEqual([expect.objectContaining({ field: 'binding.warmup.mode', reason: expect.stringContaining('separately hashed warmup contract') })]);
  const early = candles(); early.unshift({ ...early[0], openTime: START - 300_000, closeTime: START - 1 });
  expect(fields(preflightBtcInputs(input({ candleBytes: bytes(early) })))).toContain('candles-5m');
  expect(fields(preflightBtcInputs(input({ b: { ...binding(protocol()), extra: 1 } })))).toContain('binding.extra');
});

test('funding freshness at the exclusive end boundary follows the evaluator validator exactly', () => {
  const endSec = END / 1000;
  const run = (f: any) => preflightBtcInputs(input({ fundingBytes: bytes(f) }));
  // The last scored hour is end - 3600 and matures exactly at end.
  const atEnd = run(funding({ observedAt: endSec }));
  expect(atEnd.rejected).toEqual([]);
  expect(atEnd.facts.funding).toEqual({ envelopeFrom: START / 1000, envelopeTo: endSec - 3600, observedAt: endSec, scoredRows: { from: START / 1000, to: endSec - 3600 },
    coversLastScoredHour: true, finalThroughEnvelopeTo: true });
  expect(run(funding({ observedAt: endSec - 1 })).rejected[0].reason).toContain('Nonfinal funding hour');
  expect(run(funding({ to: endSec - 3601, observedAt: endSec })).rejected[0].reason).toContain('coverage');
  // A wider envelope that includes the boundary still has to contain only final rows.
  expect(run(funding({ to: endSec - 1, observedAt: endSec })).rejected).toEqual([]);
  expect(run(funding({ to: endSec, observedAt: endSec + 300 })).rejected[0].reason).toContain('Nonfinal funding hour');
  const inclusive = run(funding({ to: endSec, observedAt: endSec + 3600 }));
  expect(inclusive.rejected).toEqual([]);
  expect(inclusive.facts.funding).toMatchObject({ coversLastScoredHour: true, scoredRows: { to: endSec - 3600 } });
  // Tampered rows break the source digest.
  const tampered = funding(); tampered.rows[3] = { ...tampered.rows[3], value: '0.11' };
  expect(run(tampered).rejected[0].reason).toContain('digest');
});

test('future-dated evidence and incomplete windows are refused against the explicit now', () => {
  const future = preflightBtcInputs(input({ fundingBytes: bytes(funding({ observedAt: Date.parse(NOW) / 1000 + 60 })) }));
  expect(future.rejected).toEqual([expect.objectContaining({ field: 'funding-history.observedAt', reason: 'future-dated relative to now' })]);
  expect(fields(preflightBtcInputs(input({ candlesObservedAtMs: Date.parse(NOW) + 1 })))).toEqual(['candlesObservedAtMs']);
  expect(fields(preflightBtcInputs(input({ candlesObservedAtMs: END + 59_999 })))).toEqual(['candlesObservedAtMs']);
  const before = preflightBtcInputs(input({ now: new Date(T0 - HOUR).toISOString() }));
  expect(fields(before)).toEqual(expect.arrayContaining(['protocol.frozenAt', 'protocol.window']));
  expect(fields(preflightBtcInputs(input({ now: new Date(END - 1).toISOString() })))).toContain('protocol.window');
  expect(fields(preflightBtcInputs(input({ now: 'tomorrow' })))).toEqual(['now']);
  expect(fields(preflightBtcInputs(input({ now: '2026-11-31T00:00:00.000Z' })))).toEqual(['now']);
});

test('rejects empty books, incomplete candles, an oversized binding and an impossible count of return periods', () => {
  expect(fields(preflightBtcInputs(input({ observationBytes: bytes([]) })))).toContain('observations');
  const gappy = preflightBtcInputs(input({ candleBytes: bytes(candles().slice(12)) }));
  expect(gappy.status).toBe('blocked');
  expect(gappy.facts.incompleteHours).toBe(1);
  const oversized = preflightBtcInputs(input({ bindingBytes: new Uint8Array(20 * 1024) }));
  expect(fields(oversized)).toContain('binding');
  expect(oversized.inputs.some(d => d.role === 'binding')).toBe(false);
  const b = binding(protocol(), { statistics: { seed: 0, minimumPeriods: HOURS + 1 } });
  expect(fields(preflightBtcInputs(input({ b })))).toContain('binding.statistics.minimumPeriods');
});

test('observation admission matches the evaluator on every mutated synthetic case', () => {
  const mutations: [string, (o: any[]) => void][] = [
    ['duplicate seq', o => { o[4].seq = o[3].seq; }], ['receipt regresses', o => { o[4].receivedMs = o[3].receivedMs - 1; }],
    ['outside window', o => { o.at(-1).receivedMs = END; }], ['crossed', o => { o[2].asks[0].price = o[2].bids[0].price; }],
    ['precision', o => { o[2].bids[0].price = '100000.05'; }], ['zero size', o => { o[2].asks[0].size = '0'; }],
    ['unordered asks', o => { o[2].asks.push({ price: '99999.0', size: '1' }); }], ['number price', o => { o[2].bids[0].price = 100000; }],
    ['missing publication', o => { delete o[2].publicationMs; }], ['valid extra level', o => { o[2].asks.push({ price: '100100.0', size: '1' }); }],
  ];
  const base = preflightBtcInputs(input());
  for (const [name, mutate] of mutations) {
    const obs = observations(); mutate(obs);
    let evaluatorRefused = false;
    try { evaluateBtcExecution({ identity: base.mapped!.identity, market: base.mapped!.market, window: base.mapped!.window, hours: aggregateCompleteHours(candles() as any).bars, observations: obs, funding: funding() as any, config: base.mapped!.config }); }
    catch { evaluatorRefused = true; }
    const r = preflightBtcInputs(input({ observationBytes: bytes(obs) }));
    expect({ name, preflightRefused: r.status === 'blocked' }).toEqual({ name, preflightRefused: evaluatorRefused });
  }
  const dup = new TextEncoder().encode(JSON.stringify(observations()).replace('"seq":1,', '"seq":1,"seq":1,'));
  expect(preflightBtcInputs(input({ observationBytes: dup })).rejected[0].reason).toContain('duplicate key');
  const gap = observations().filter(o => o.receivedMs < START + 10 * HOUR || o.receivedMs > START + 12 * HOUR);
  expect(preflightBtcInputs(input({ observationBytes: bytes(gap) })).facts.unmarkableBoundaries).toBe(2);
});

test('preflight module is pure: no clock, network, files, database or scoring path', () => {
  const source = readFileSync(resolve(root, 'src/btc-preflight-binding.ts'), 'utf8');
  for (const forbidden of ['Date.now', 'new Date()', 'fetch(', 'readFile', 'writeFile', 'bun:sqlite', 'process.', 'evaluateBtcExecution(', 'evaluateHourlyBreakout', 'admitHoldoutTrial', 'registerHoldout'])
    expect({ forbidden, present: source.includes(forbidden) }).toEqual({ forbidden, present: false });
  expect(source).toContain("import type { TrialEngine } from './research-trials'");
});
