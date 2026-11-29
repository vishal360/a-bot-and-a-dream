/** Offline, built-in fixture only. This command accepts no market data or credentials. */
import { evaluateBtcExecution, type BookObservation, type EvaluatorInput } from '../src/btc-execution-evaluator';
import { btcStatisticsInput } from '../src/btc-statistics-input';
import { replayFundingDigest, type FundingHistoryInput } from '../src/replay-funding';
import { LIGHTER_FEE_SCHEDULE, LIGHTER_REGULAR_IOC_TIERS, LIGHTER_STANDARD_IOC_TIER } from '../src/lighter-fee-schedule';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const hour = 3_600_000;
const fromMs = Date.UTC(2024, 0, 1);
const hoursInFixture = 36;

export function fixture(): EvaluatorInput {
  const closes = Array.from({ length: hoursInFixture }, (_, index) => index < 24 ? 100_000 : index < 29 ? 103_000 : 96_000);
  const hours = closes.map((close, index) => {
    const openTime = fromMs + index * hour;
    return { openTime, closeTime: openTime + hour - 1, open: close, high: close + 10, low: close - 10, close, volume: 2 };
  });
  const observations: BookObservation[] = [];
  const append = (receivedMs: number, bid: number) => {
    observations.push({ seq: observations.length + 1, receivedMs, publicationMs: receivedMs - 80,
      bids: [{ price: bid.toFixed(1), size: '0.25' }], asks: [{ price: (bid + 5).toFixed(1), size: '0.25' }] });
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
  return { identity: { venue: 'lighter', symbol: 'BTC', marketId: 1 }, market: { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.001' },
    hours, observations, window: { fromMs, toMs }, funding: { ...unsigned, sourceDigest: replayFundingDigest(unsigned) },
    config: { capital: '10000', orderQuantity: '0.015', feeBps: LIGHTER_STANDARD_IOC_TIER.takerBps, latencyMs: 300, maxQuoteAgeMs: 1500,
      adverseCapBps: 10, maxDepthLevels: 5, attemptWindowMs: 5000, maxAttemptsPerIntent: 2 } };
}

function runStatistics(report: ReturnType<typeof evaluateBtcExecution>, quantstats: boolean) {
  const bridge = btcStatisticsInput(report, { confidenceBps: 9500, meanBlockPeriods: 4, replications: 200, seed: 20261129, minimumPeriods: 24, minimumTrades: 1 });
  if (bridge.status === 'inconclusive') return bridge;
  const python = process.env.ALGORY_RESEARCH_PYTHON ?? Bun.which('python');
  if (!python) throw new Error('Install Python research dependencies and set ALGORY_RESEARCH_PYTHON to that interpreter');
  const input = Buffer.from(JSON.stringify(bridge.payload), 'utf8');
  const worker = Bun.spawnSync([python, resolve(import.meta.dir, '../research/btc_trial_statistics.py'), ...(quantstats ? ['--quantstats'] : [])], {
    stdin: input, stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
  });
  if (!worker.success) throw new Error(`Statistics worker failed (${worker.exitCode}): ${worker.stderr.toString().trim()}`);
  const result = JSON.parse(worker.stdout.toString());
  if (result.schema !== bridge.payload.schema || result.inputSha256 !== createHash('sha256').update(input).digest('hex')) {
    throw new Error('Statistics worker result does not match its exact input');
  }
  return result;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (new Set(args).size !== args.length || args.some(arg => !['--statistics', '--quantstats', '--fee-matrix'].includes(arg)) ||
      (args.includes('--statistics') && args.includes('--quantstats'))) {
    throw new Error('Usage: bun run scripts/btc-evaluator-smoke.ts [--fee-matrix] [--statistics | --quantstats]');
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
  const withStatistics = args.includes('--statistics') || args.includes('--quantstats');
  const casesWithStatistics = withStatistics ? reports.map(testCase => ({ ...testCase, statistics: runStatistics(testCase.report, args.includes('--quantstats')) })) : reports;
  console.log(JSON.stringify({ mode: 'synthetic-fixture', acceptanceEvidence: false, suitableForPromotion: false,
    feeSchedule: LIGHTER_FEE_SCHEDULE, reports: casesWithStatistics }, null, 2));
}
