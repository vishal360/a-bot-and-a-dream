/** Offline executable reproducers for Carbon 4 code-audit findings (C4-1 through C4-5). */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extractBtcArchiveDepth } from '../../upstream/src/archive-audit';
import {
  BTC_EXECUTION_EVALUATOR_VERSION,
  BTC_IDENTITY,
  evaluateBtcExecution,
  type BookObservation,
  type EvaluatorInput,
} from '../../upstream/src/btc-execution-evaluator';
import { evaluateFrozenBtcTrial } from '../../upstream/src/btc-frozen-evaluation';
import { BTC_HOURLY_BREAKOUT } from '../../upstream/src/btc-hourly-breakout';
import { describeBtcInputSnapshot, verifyBtcInputSnapshot } from '../../upstream/src/btc-input-snapshot';
import {
  BTC_BINDING_SCHEMA,
  BTC_FROZEN_PLAN_ENGINE_SOURCES,
  REQUIRED_ENGINE_SOURCES,
  btcEvaluatorPlanDigest,
  checkBtcEvaluatorPlanAtFreeze,
  preflightBtcInputs,
  type BtcEvaluatorBinding,
} from '../../upstream/src/btc-preflight-binding';
import { Store } from '../../upstream/src/store';
import { Operations } from '../../upstream/src/operations';
import { ExecutionRisk } from '../../upstream/src/execution-risk';
import { Paper } from '../../upstream/src/paper';
import { replayFundingDigest, type FundingHistoryInput } from '../../upstream/src/replay-funding';
import { HOLDOUT_VENUE, type HoldoutProtocol } from '../../upstream/src/research-holdouts';
import { researchHash } from '../../upstream/src/research-lab';
import { engineIdentity } from '../../upstream/src/research-trials';
import { StrategyRegistry, artifactHash } from '../../upstream/src/strategies/registry';
import type { Kline } from '../../upstream/src/backtest-klines';

const repoRoot = resolve(import.meta.dir, '../../upstream');
const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const HOUR = 3_600_000;
const FIVE_MIN = 300_000;
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

function makeCandles5m(fromMs: number, hours: number, hourlyCloses: number[]): Kline[] {
  const out: Kline[] = [];
  for (let h = 0; h < hours; h++) {
    const close = hourlyCloses[h]!;
    const prev = h === 0 ? close : hourlyCloses[h - 1]!;
    const low = Math.min(prev, close) - 10;
    const high = Math.max(prev, close) + 10;
    for (let m = 0; m < 12; m++) {
      const openTime = fromMs + h * HOUR + m * FIVE_MIN;
      out.push({
        openTime,
        closeTime: openTime + FIVE_MIN - 1,
        open: m === 0 ? prev : close,
        high: m === 6 ? high : Math.max(prev, close),
        low: m === 3 ? low : Math.min(prev, close),
        close,
        volume: 1,
      });
    }
  }
  return out;
}

async function run() {
  const engineEntries = [...REQUIRED_ENGINE_SOURCES, ...BTC_FROZEN_PLAN_ENGINE_SOURCES];
  const engine = engineIdentity(repoRoot, engineEntries);
  const ruleFileSha = sha256Hex(readFileSync(resolve(repoRoot, 'src/btc-hourly-breakout.ts')));
  const feeBytes = readFileSync(resolve(repoRoot, 'research/lighter-btc-standard-fee.json'));
  const feeSha = sha256Hex(feeBytes);
  const fundingSemSha = sha256Hex(readFileSync(resolve(repoRoot, 'research/funding-semantics.json')));

  // --- C4-1: Freeze Dual-Hash Catch-22 ---
  const dummyStrategy = {
    id: BTC_HOURLY_BREAKOUT.id,
    name: 'BTC Hourly Breakout Draft',
    description: 'Wrapper to test StrategyRegistry hash vs raw file hash',
    params: [],
    researchOnly: true,
    fundingDependent: true,
    evaluate: () => ({ target: 0 }),
  };
  const registry = new StrategyRegistry();
  registry.register(dummyStrategy as any);
  const wrapperArtifactHash = artifactHash(dummyStrategy as any);

  const T0 = Date.parse('2027-01-01T00:00:00Z');
  const fromMs = T0 + HOUR;
  const toMs = fromMs + 27 * HOUR;

  const baseBindingNoProto: Omit<BtcEvaluatorBinding, 'protocolSha256'> = {
    schema: BTC_BINDING_SCHEMA,
    feeArtifactSha256: feeSha,
    evaluator: { version: BTC_EXECUTION_EVALUATOR_VERSION, ruleId: BTC_HOURLY_BREAKOUT.id, ruleVersion: BTC_HOURLY_BREAKOUT.version },
    market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.00007' },
    sizing: { referencePrice: '100000.0', orderQuantity: '0.01000' },
    execution: { latencyMs: 300, maxQuoteAgeMs: 5000, attemptWindowMs: 60000, maxAttemptsPerIntent: 3 },
    stressLatencyMs: 1000,
    statistics: { seed: 42, minimumPeriods: 25 },
    warmup: { mode: 'in-window' },
    engine: { hash: engine.hash, runtime: engine.runtime, platform: engine.platform, arch: engine.arch },
  };
  const planSha = btcEvaluatorPlanDigest(baseBindingNoProto);

  const makeProtocol = (candidateHash: string): HoldoutProtocol => ({
    version: 'algory-holdout-protocol-v1',
    title: 'Carbon 4 dual-hash check',
    hypothesis: 'Test freeze hash compatibility.',
    frozenAt: iso(T0),
    venue: { ...HOLDOUT_VENUE },
    window: `${iso(fromMs)}/${iso(toMs)}`,
    btcEvaluatorPlanSha256: planSha,
    data: { minimumCoverageFraction: 0.99 },
    candidates: [{ strategyId: BTC_HOURLY_BREAKOUT.id, params: {}, artifactHash: candidateHash }],
    config: { capital: 10000, notionalPerOrderUsd: 1000, leverage: 1 },
    engine: { hash: engine.hash, entries: engineEntries },
    benchmarks: { flat: { kind: 'flat-cash' }, fundingInclusive: { kind: 'perp-hold-long', notionalUsd: 1000 } },
    costs: { feeTier: 'standard', makerFeeBps: 0, takerFeeBps: 0, executionDelayMs: 300, maxDepthLevels: 5, worstPriceBps: 10, fillModel: 'recorded-book-walk' },
    funding: { model: 'lighter-hourly-public-history', coverage: 'complete-window', onMissing: 'reject' },
    uncertainty: { method: 'stationary-block-bootstrap', alpha: 0.05, replications: 200, meanBlockSeconds: 3600, minimumTrades: 1 },
    rejection: { minimumExcessVsFlatUsd: 0, minimumExcessVsFundingBenchmarkUsd: 0, maximumDrawdownUsd: 500, onInsufficientData: 'reject', onIncompleteCoverage: 'reject', onEvaluationFailure: 'reject' },
    gates: {
      'sustained-feed': { status: 'satisfied', evidence: [{ ref: 'acceptance:11111111-1111-1111-1111-111111111111', sha256: 'a'.repeat(64) }] },
      'funding-semantics': { status: 'satisfied', evidence: [{ ref: 'research/funding-semantics.json', sha256: fundingSemSha }] },
      'fee-tier': { status: 'satisfied', evidence: [{ ref: 'research/lighter-btc-standard-fee.json', sha256: feeSha }] },
      'evaluation-runner': { status: 'satisfied', evidence: [{ ref: 'src/btc-execution-evaluator.ts', sha256: sha256Hex(readFileSync(resolve(repoRoot, 'src/btc-execution-evaluator.ts'))) }] },
    },
  });

  const protoWithWrapperHash = makeProtocol(wrapperArtifactHash);
  const bindingForWrapper = Buffer.from(JSON.stringify({ ...baseBindingNoProto, protocolSha256: researchHash(protoWithWrapperHash) }));
  const freezeIssuesWithWrapperHash = checkBtcEvaluatorPlanAtFreeze(protoWithWrapperHash, bindingForWrapper, feeBytes, engine);

  const protoWithFileHash = makeProtocol(ruleFileSha);
  const bindingForFileHash = Buffer.from(JSON.stringify({ ...baseBindingNoProto, protocolSha256: researchHash(protoWithFileHash) }));
  const freezeIssuesWithFileHash = checkBtcEvaluatorPlanAtFreeze(protoWithFileHash, bindingForFileHash, feeBytes, engine);
  const registryMatchesFileHash = wrapperArtifactHash === ruleFileSha;

  const c4_1 = {
    wrapperArtifactHash,
    ruleFileSha,
    hashesEqual: registryMatchesFileHash,
    withWrapperHash_preflightPlanIssues: freezeIssuesWithWrapperHash,
    withRuleFileHash_preflightPlanIssues: freezeIssuesWithFileHash,
    withRuleFileHash_failsRegistryCheck: artifactHash(registry.get(BTC_HOURLY_BREAKOUT.id)) !== ruleFileSha,
  };

  // --- C4-2: Unmarkable Boundary Passes Preflight + Snapshot, Then Voids Frozen Evaluation ---
  const closes27 = Array.from({ length: 27 }, (_, i) => i === 24 ? 101_000 : 100_000);
  const candles5m = makeCandles5m(fromMs, 27, closes27);
  const obsWithOneStaleBoundary: BookObservation[] = [];
  let seq = 1;
  // Opening fill observation for fundedLong right after fromMs + 300ms
  obsWithOneStaleBoundary.push({
    seq: seq++,
    publicationMs: fromMs + 100,
    receivedMs: fromMs + 400,
    bids: [{ price: '99995.0', size: '1.00000' }, { price: '99990.0', size: '1.00000' }],
    asks: [{ price: '100000.0', size: '1.00000' }, { price: '100005.0', size: '1.00000' }],
  });
  for (let h = 1; h <= 27; h++) {
    const boundary = fromMs + h * HOUR;
    // At h === 14, make the quote 5,001 ms old at the boundary (> maxQuoteAgeMs=5000)!
    const pubOffset = h === 14 ? 5001 : 500;
    const recOffset = h === 14 ? 4900 : 400;
    if (boundary - recOffset < toMs) {
      obsWithOneStaleBoundary.push({
        seq: seq++,
        publicationMs: boundary - pubOffset,
        receivedMs: boundary - recOffset,
        bids: [{ price: '99995.0', size: '1.00000' }, { price: '99990.0', size: '1.00000' }],
        asks: [{ price: '100000.0', size: '1.00000' }, { price: '100005.0', size: '1.00000' }],
      });
    }
    // Also add an eligible fill observation after hour 25 close if inside window
    if (h === 25) {
      obsWithOneStaleBoundary.push({
        seq: seq++,
        publicationMs: boundary + 100,
        receivedMs: boundary + 400,
        bids: [{ price: '100995.0', size: '1.00000' }, { price: '100990.0', size: '1.00000' }],
        asks: [{ price: '101000.0', size: '1.00000' }, { price: '101005.0', size: '1.00000' }],
      });
    }
  }
  obsWithOneStaleBoundary.sort((a, b) => a.receivedMs - b.receivedMs);
  obsWithOneStaleBoundary.forEach((o, idx) => { o.seq = idx + 1; });

  const makeFunding = (fMs: number, countHours: number): FundingHistoryInput => {
    const rows = Array.from({ length: countHours }, (_, h) => ({
      timestamp: (fMs + h * HOUR) / 1000,
      value: '0.01',
      direction: 'long' as const,
    }));
    const body = {
      version: 1 as const,
      market: { marketId: 1, symbol: 'BTC' },
      resolution: '1h' as const,
      from: fMs / 1000,
      to: (fMs + (countHours - 1) * HOUR) / 1000,
      observedAt: (fMs + (countHours + 2) * HOUR) / 1000,
      source: 'https://fixture.invalid/fundings',
      rows,
    };
    return { ...body, sourceDigest: replayFundingDigest(body) };
  };
  const fundingInput = makeFunding(fromMs, 27);

  const preflightInput = {
    protocolBytes: Buffer.from(JSON.stringify(protoWithFileHash)),
    bindingBytes: bindingForFileHash,
    feeArtifactBytes: feeBytes,
    candleBytes: Buffer.from(JSON.stringify(candles5m)),
    candlesObservedAtMs: toMs + 10 * 60_000,
    observationBytes: Buffer.from(JSON.stringify(obsWithOneStaleBoundary)),
    fundingBytes: Buffer.from(JSON.stringify(fundingInput)),
    currentEngine: engine,
    now: new Date(toMs + 3 * HOUR).toISOString(),
  };
  const pf = preflightBtcInputs(preflightInput);
  const regStub = {
    id: '22222222-2222-4222-8222-222222222222',
    window: protoWithFileHash.window,
    protocolSha256: researchHash(protoWithFileHash),
    engineSha256: engine.hash,
  };
  const snapDesc = describeBtcInputSnapshot(preflightInput, regStub);
  const verifiedSnap = verifyBtcInputSnapshot(preflightInput, regStub, snapDesc.manifestBytes, snapDesc.manifestSha256);
  const frozenEval = evaluateFrozenBtcTrial(verifiedSnap);
  const c4_2 = {
    preflightStatus: pf.status,
    preflightRejectedCount: pf.rejected.length,
    unmarkableBoundaries: pf.facts.unmarkableBoundaries,
    snapshotVerified: verifiedSnap.manifestSha256 === snapDesc.manifestSha256,
    combinedVerdictAfterHoldoutAdmission: frozenEval.combined,
    standardScenarioMissingMarks: frozenEval.scenarios[0]?.missing?.length ?? 0,
  };

  // --- C4-3: Persistent Price-Keyed Depletion Asymmetry Across Days ---
  const hours60 = 60;
  const toMs60 = fromMs + hours60 * HOUR;
  const closes60 = Array.from({ length: hours60 }, (_, h) => {
    if (h < 24) return 99_500;       // warmup range [99490, 99510]
    if (h === 24) return 100_000;   // Hour 25 close > 24h high -> signal LONG #1 at fromMs + 25h
    if (h >= 25 && h < 39) return 101_500; // price rallies away from 100,000!
    if (h === 39) return 99_000;    // Hour 40 close < 12h low -> signal FLAT #1 at fromMs + 40h
    if (h >= 40 && h < 55) return 99_500;  // new 15h consolidation below 100,000
    if (h >= 55 && h < 58) return 99_600;
    if (h === 58) return 102_000;   // Hour 59 close > 24h high (101,510) -> signal LONG #2 at fromMs + 59h!
    return 102_000;
  });
  const hourlyBars60 = makeCandles5m(fromMs, hours60, closes60);
  // Aggregate to hourly bars via evaluator input
  const aggHours60: Kline[] = Array.from({ length: hours60 }, (_, h) => {
    const slice = hourlyBars60.slice(h * 12, (h + 1) * 12);
    return {
      openTime: slice[0]!.openTime,
      closeTime: slice[11]!.closeTime,
      open: slice[0]!.open,
      high: Math.max(...slice.map(x => x.high)),
      low: Math.min(...slice.map(x => x.low)),
      close: slice[11]!.close,
      volume: 12,
    };
  });
  const obs60: BookObservation[] = [];
  let s60 = 1;
  // Opening quote for fundedLong at fromMs + 400ms (at 99,500.0)
  obs60.push({
    seq: s60++, publicationMs: fromMs + 100, receivedMs: fromMs + 400,
    bids: [{ price: '99490.0', size: '0.05000' }], asks: [{ price: '99500.0', size: '0.05000' }],
  });
  for (let h = 1; h <= hours60; h++) {
    const b = fromMs + h * HOUR;
    if (b - 400 < toMs60) {
      obs60.push({
        seq: s60++, publicationMs: b - 500, receivedMs: b - 400,
        bids: [{ price: '99990.0', size: '0.05000' }], asks: [{ price: '100010.0', size: '0.05000' }],
      });
    }
    // At h=25 (LONG #1), ask is 100000.0 with 0.01000 BTC
    if (h === 25) {
      obs60.push({
        seq: s60++, publicationMs: b + 100, receivedMs: b + 400,
        bids: [{ price: '99990.0', size: '0.05000' }], asks: [{ price: '100000.0', size: '0.01000' }],
      });
    }
    // At h=30, market has rallied to 101500 (100000.0 ask is long gone!)
    if (h === 30) {
      obs60.push({
        seq: s60++, publicationMs: b + 100, receivedMs: b + 400,
        bids: [{ price: '101490.0', size: '0.05000' }], asks: [{ price: '101500.0', size: '0.05000' }],
      });
    }
    // At h=40 (FLAT #1), sell 0.01000 BTC at bid 99000.0
    if (h === 40) {
      obs60.push({
        seq: s60++, publicationMs: b + 100, receivedMs: b + 400,
        bids: [{ price: '99000.0', size: '0.05000' }], asks: [{ price: '99010.0', size: '0.05000' }],
      });
    }
    // At h=59 (LONG #2, 34 hours after LONG #1!), market quotes fresh 0.01000 BTC at 100000.0
    if (h === 59) {
      obs60.push({
        seq: s60++, publicationMs: b + 100, receivedMs: b + 400,
        bids: [{ price: '99990.0', size: '0.05000' }], asks: [{ price: '100000.0', size: '0.01000' }],
      });
    }
  }
  obs60.sort((a, b) => a.receivedMs - b.receivedMs);
  obs60.forEach((o, idx) => { o.seq = idx + 1; });
  const funding60 = makeFunding(fromMs, hours60);
  const eval60 = evaluateBtcExecution({
    identity: BTC_IDENTITY,
    market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.00007' },
    window: { fromMs, toMs: toMs60 },
    hours: aggHours60,
    observations: obs60,
    funding: funding60,
    config: {
      capital: '10000.000000', orderQuantity: '0.01000', feeBps: 0, latencyMs: 300,
      maxQuoteAgeMs: 5000, adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 60000, maxAttemptsPerIntent: 3,
    },
  });
  const attempts60 = eval60.strategy.events.filter(e => e.kind === 'attempt');
  const c4_3 = {
    strategyDecisionsWithIntents: eval60.strategy.summary.intents,
    attemptOutcomes: attempts60.map(a => ({ t: a.t, side: a.side, outcome: a.outcome, filledAtoms: a.filledAtoms })),
    fundedLongFilledCount: eval60.baselines.fundedLong.summary.filled,
    fundedLongNoDepthCount: eval60.baselines.fundedLong.summary.noDepth,
  };

  // --- C4-4: P1 Evaluator vs P2 Paper Divergences (minQuoteAmount & 50bps reservation ceiling) ---
  // 4a & 4b on Evaluator: capital = $1000.00 exactly, orderQuantity = 0.00007 BTC ($7.00 < $10 min_quote_amount) and 0.01000 BTC ($1000.00 == capital)
  const runSingleEval = (capital: string, orderQuantity: string) => {
    const res = evaluateBtcExecution({
      identity: BTC_IDENTITY,
      market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.00007' },
      window: { fromMs, toMs: fromMs + 26 * HOUR },
      hours: aggHours60.slice(0, 26),
      observations: [
        { seq: 1, publicationMs: fromMs + 100, receivedMs: fromMs + 400, bids: [{ price: '99990.0', size: '1.0' }], asks: [{ price: '100000.0', size: '1.0' }] },
        { seq: 2, publicationMs: fromMs + 25 * HOUR + 100, receivedMs: fromMs + 25 * HOUR + 400, bids: [{ price: '99990.0', size: '1.0' }], asks: [{ price: '100000.0', size: '1.0' }] },
      ],
      funding: makeFunding(fromMs, 26),
      config: {
        capital, orderQuantity, feeBps: 0, latencyMs: 300,
        maxQuoteAgeMs: 5000, adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 60000, maxAttemptsPerIntent: 1,
      },
    });
    return res.strategy.events.find(e => e.kind === 'attempt');
  };
  const evalSub10Quote = runSingleEval('1000.000000', '0.00007');
  const evalExactCapital = runSingleEval('1000.000000', '0.01000');

  // Compare against real Paper instance with mocked REST fetch in temp SQLite
  const tempDir = mkdtempSync(join(tmpdir(), 'c4-paper-'));
  let paperSub10Error: string | null = null;
  let paperExactCapError: string | null = null;
  try {
    const mockFetch = (async (url: string) => {
      if (url.includes('orderBookDetails')) {
        return new Response(JSON.stringify({
          code: 200,
          order_book_details: [{
            symbol: 'BTC', market_id: 1, status: 'active', market_type: 'perp',
            supported_size_decimals: 5, supported_price_decimals: 1, supported_quote_decimals: 6,
            size_decimals: 5, price_decimals: 1,
            min_base_amount: '0.00007', min_quote_amount: '10.000000', min_initial_margin_fraction: 10000,
          }],
        }), { status: 200 });
      }
      if (url.includes('orderBookOrders')) {
        return new Response(JSON.stringify({
          code: 200,
          bids: [{ price: '99990.0', remaining_base_amount: '1.00000' }],
          asks: [{ price: '100000.0', remaining_base_amount: '1.00000' }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 200, resolution: '1h', fundings: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const store = new Store(join(tempDir, 'terminal.sqlite'));
    new Operations(store, {} as any);
    new ExecutionRisk(store);
    const paper = new Paper(store, mockFetch);
    store.set('allocationPct', 100);
    store.set('paperSession', { ...store.get('paperSession'), capital: 1000, feeBps: 0, latencyMs: 0 });
    paper.configure({ enabled: true });

    try {
      const r1 = await paper.order({ id: 'pp-sub10-1', symbol: 'BTC', side: 'buy', quantity: 0.00007, type: 'market', leverage: 1 });
      paperSub10Error = r1?.error ?? null;
    } catch (e) {
      paperSub10Error = (e as Error).message;
    }
    await Bun.sleep(1050);
    try {
      const r2 = await paper.order({ id: 'pp-exactcap-1', symbol: 'BTC', side: 'buy', quantity: 0.01, type: 'market', leverage: 1 });
      paperExactCapError = r2?.error ?? null;
    } catch (e) {
      paperExactCapError = (e as Error).message;
    }
    store.db.close();
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const c4_4 = {
    sub10DollarOrder_0_00007_BTC_at_100k: {
      evaluatorOutcome: evalSub10Quote?.outcome ?? null,
      evaluatorFilledAtoms: evalSub10Quote?.filledAtoms ?? null,
      paperRejectedError: paperSub10Error,
    },
    exactCapitalOrder_1000_USD_at_0_fee: {
      evaluatorOutcome: evalExactCapital?.outcome ?? null,
      evaluatorFilledAtoms: evalExactCapital?.filledAtoms ?? null,
      paperRejectedError: paperExactCapError,
    },
  };

  // --- C4-5: Depth Projection Cap (levels * maxObservations <= 500_000) ---
  let depthCapError: string | null = null;
  const emptyArch = mkdtempSync(join(tmpdir(), 'c4-arch-'));
  try {
    mkdirSync(emptyArch, { recursive: true });
    writeFileSync(join(emptyArch, 'index.jsonl'), '');
    try {
      extractBtcArchiveDepth(emptyArch, {
        fromMs, toMs: fromMs + HOUR, priceDecimals: 1, sizeDecimals: 5, levels: 5, maxObservations: 100_001,
      });
    } catch (e) {
      depthCapError = (e as Error).message;
    }
  } finally {
    rmSync(emptyArch, { recursive: true, force: true });
  }
  const c4_5 = {
    levels5_maxObservations100001_rejected: depthCapError,
    maxFramesAt5Levels: 100_000,
    azureObservedFramesPerHour: 96_260,
    unslicedMaxHoursAt5Levels: Number((100_000 / 96_260).toFixed(4)),
    sliced65SecPerHourMaxHoursAt5Levels: Number((100_000 / (96_260 * (65 / 3600))).toFixed(4)),
  };

  console.log(JSON.stringify({ c4_1, c4_2, c4_3, c4_4, c4_5 }, null, 2));
}

await run();
