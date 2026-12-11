/** Offline, built-in fixture only. This command accepts no market data or credentials. */
import { evaluateBtcExecution, type BookObservation, type EvaluatorInput } from '../src/btc-execution-evaluator';
import { btcStatisticsInput } from '../src/btc-statistics-input';
import { runBtcStatisticsWorker } from '../src/btc-statistics-worker';
import { decideBtcTrial, decideBtcWorkerResult } from '../src/btc-trial-decision';
import { combineBtcScenarioDecisions, evaluateBtcTrialScenarios } from '../src/btc-trial-scenarios';
import { replayFundingDigest, type FundingHistoryInput } from '../src/replay-funding';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS, LIGHTER_STANDARD_IOC_TIER } from '../src/lighter-fee-schedule';

const hour = 3_600_000;
const fromMs = Date.UTC(2024, 0, 1);
const hoursInFixture = 36;

export function fixture({ constrainTopLevel = false } = {}): EvaluatorInput {
  const closes = Array.from({ length: hoursInFixture }, (_, index) => index < 24 ? 100_000 : index < 29 ? 103_000 : 96_000);
  const hours = closes.map((close, index) => {
    const openTime = fromMs + index * hour;
    return { openTime, closeTime: openTime + hour - 1, open: close, high: close + 10, low: close - 10, close, volume: 2 };
  });
  const observations: BookObservation[] = [];
  const append = (receivedMs: number, bid: number) => {
    const topSize = constrainTopLevel ? '0.005' : '0.25';
    const bids = [{ price: bid.toFixed(1), size: topSize }];
    const asks = [{ price: (bid + 5).toFixed(1), size: topSize }];
    if (constrainTopLevel) {
      bids.push({ price: (bid - 1).toFixed(1), size: '0.25' });
      asks.push({ price: (bid + 6).toFixed(1), size: '0.25' });
    }
    observations.push({ seq: observations.length + 1, receivedMs, publicationMs: receivedMs - 80,
      bids, asks });
  };
  for (const [index, close] of closes.entries()) {
    const start = fromMs + index * hour;
    const previousClose = index === 0 ? close : closes[index - 1];
    append(start + 410, previousClose);
    append(start + 850, previousClose);
    append(start + hour - 250, close);
  }
  const toMs = fromMs + hoursInFixture * hour;
  const unsigned: Omit<FundingHistoryInput, 'sourceDigest'> = {
    version: 1, market: { marketId: 1, symbol: 'BTC' }, resolution: '1h', from: fromMs / 1000,
    to: toMs / 1000 - 1, observedAt: toMs / 1000 + 7200,
    source: 'https://example.invalid/synthetic-btc-funding',
    rows: hours.map(bar => ({ timestamp: bar.openTime / 1000, value: '0.10', direction: 'long' })),
  };
  return { identity: { venue: 'lighter', symbol: 'BTC', marketId: 1 }, market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.001', minQuoteAmount: '10' },
    hours, observations, window: { fromMs, toMs }, funding: { ...unsigned, sourceDigest: replayFundingDigest(unsigned) },
    config: { capital: '10000', orderQuantity: '0.015', feeBps: LIGHTER_STANDARD_IOC_TIER.takerBps, latencyMs: 300, maxQuoteAgeMs: 1500,
      adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 5000, maxAttemptsPerIntent: 2 } };
}

function runStatistics(report: ReturnType<typeof evaluateBtcExecution>, quantstats: boolean, decision: boolean): Record<string, unknown> & { decision?: ReturnType<typeof decideBtcTrial> } {
  const bridge = btcStatisticsInput(report, { confidenceBps: 9500, meanBlockPeriods: 4, replications: 200, seed: 20261129, minimumPeriods: 6, minimumTrades: 1 });
  // Illustrative thresholds for this fixture only.
  const thresholds = { minimumExcessMicros: { flat: 0, fundedHold: 0 }, maximumDrawdownMicros: 200_000_000,
    minimumPeriods: 6, minimumTrades: 1 };
  if (bridge.status === 'inconclusive') {
    return decision ? { ...bridge, decision: decideBtcTrial(thresholds, { status: 'invalid-data' }) } : bridge;
  }
  const result = runBtcStatisticsWorker(bridge.payload, { quantstats });
  return decision ? { ...result, decision: decideBtcWorkerResult(thresholds, bridge.payload, result) } : result;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (new Set(args).size !== args.length || args.some(arg => !['--statistics', '--quantstats', '--fee-matrix', '--decision', '--stress-rehearsal'].includes(arg)) ||
      (args.includes('--statistics') && args.includes('--quantstats')) || (args.includes('--stress-rehearsal') && args.length !== 1)) {
    throw new Error('Usage: bun run scripts/btc-evaluator-smoke.ts [--stress-rehearsal | [--fee-matrix] [--statistics | --quantstats] [--decision]]');
  }
  if (args.includes('--stress-rehearsal')) {
    const decisions: Parameters<typeof combineBtcScenarioDecisions>[0] = {};
    const scenarios = evaluateBtcTrialScenarios(fixture({ constrainTopLevel: true }), 700).map(({ id, report }) => {
      const statistics = runStatistics(report, false, true);
      decisions[id] = statistics.decision;
      return { id, inputs: report.inputs, config: report.config, statistics };
    });
    console.log(JSON.stringify({ mode: 'synthetic-fixture', acceptanceEvidence: false, suitableForPromotion: false,
      combined: combineBtcScenarioDecisions(decisions), scenarios }, null, 2));
    process.exit(0);
  }
  const data = fixture();
  const tiers = args.includes('--fee-matrix') ? LIGHTER_REGULAR_IOC_TIERS : [LIGHTER_STANDARD_IOC_TIER];
  const reports = tiers.map(tier => ({ name: tier.id, tier, report: evaluateBtcExecution({ ...data, config: { ...data.config, feeBps: tier.takerBps } }) }));
  const widerQuotes = data.observations.map(observation => ({ ...observation, asks: observation.asks.map(ask => ({ ...ask, price: (Number(ask.price) + 10).toFixed(1) })) }));
  reports.push({ name: 'standard-adverse', tier: LIGHTER_STANDARD_IOC_TIER,
    report: evaluateBtcExecution({ ...data, observations: widerQuotes, config: { ...data.config, latencyMs: 700 } }) });
  if (reports.some(({ report }) => report.strategy.summary.filled < 2 || report.baselines.fundedLong.summary.filled === 0)) {
    throw new Error('The built-in fixture failed to exercise entry, exit and funded benchmark fills');
  }
  const withDecision = args.includes('--decision');
  const withStatistics = withDecision || args.includes('--statistics') || args.includes('--quantstats');
  const casesWithStatistics = withStatistics ? reports.map(testCase => ({ ...testCase, statistics: runStatistics(testCase.report, args.includes('--quantstats'), withDecision) })) : reports;
  console.log(JSON.stringify({ mode: 'synthetic-fixture', acceptanceEvidence: false, suitableForPromotion: false,
    feeSchedule: LIGHTER_FEE_SCHEDULE, reports: casesWithStatistics }, null, 2));
}
