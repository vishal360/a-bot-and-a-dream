/** Synthetic replay discriminator. Accepts no files, connectors, or trial arguments. */
import { BTC_EXECUTION_EVALUATOR_VERSION, canonicalEvaluatorJson, evaluatorDigest, type EvaluatorInput, type LaneResult } from '../src/btc-execution-evaluator';
import { evaluateBtcTrialScenarios } from '../src/btc-trial-scenarios';
import { btcWarmupDepthRequirement } from '../src/btc-warmup-coverage';
import { fixture } from './btc-evaluator-smoke';

type Window = EvaluatorInput['window'];

function economics(lane: LaneResult) {
  const { positionAtoms, cashMicros, markFreshness, indicativeBidValueMicros } = lane.terminal;
  return { positionAtoms, cashMicros, markFreshness, indicativeBidValueMicros,
    events: lane.events, equity: lane.equityGrid, summary: lane.summary, roundTrips: lane.roundTrips, openRoundTrip: lane.openRoundTrip };
}

function firstTraceDifference(full: LaneResult['events'], interrupted: LaneResult['events']) {
  for (let index = 0; index < Math.max(full.length, interrupted.length); index++) {
    const reference = full[index], retained = interrupted[index];
    if (canonicalEvaluatorJson(reference) !== canonicalEvaluatorJson(retained)) {
      return { index, reference: reference ?? null, retained: retained ?? null };
    }
  }
  return null;
}

export function runBtcGapRehearsal() {
  const input = fixture({ constrainTopLevel: true });
  const requirement = btcWarmupDepthRequirement(input.window, input.hours, input.config.maxQuoteAgeMs);
  const hour = input.hours[0].closeTime + 1 - input.hours[0].openTime;
  const start = requirement.scoringStartMs, end = input.window.toMs;
  const quiet = start + 10_000, crossing = start + 12_000;
  const entryQuote = input.observations.find(observation => observation.receivedMs > start)!;
  const entryBid = Number(entryQuote.bids[0].price), crossingBid = Number(entryQuote.asks.at(-1)!.price);
  for (const [receivedMs, bid] of [[quiet, entryBid], [crossing, crossingBid]]) {
    input.observations.push({ seq: 0, receivedMs, publicationMs: receivedMs - 80,
      bids: [{ price: bid.toFixed(1), size: '0.25' }], asks: [{ price: (bid + 5).toFixed(1), size: '0.25' }] });
  }
  input.observations.sort((a, b) => a.receivedMs - b.receivedMs);
  input.observations.forEach((observation, index) => { observation.seq = index + 1; });

  const cases: { id: string; gaps: Window[] }[] = [
    { id: 'all-before-depth-lookback', gaps: [{ fromMs: input.window.fromMs, toMs: requirement.exactDepthWindow.fromMs }] },
    { id: 'reservation-lookback', gaps: [{ fromMs: start - 1000, toMs: start }] },
    { id: 'opening-ioc', gaps: [{ fromMs: start, toMs: start + input.config.attemptWindowMs }] },
    { id: 'intrahour-open-no-change', gaps: [{ fromMs: quiet, toMs: quiet + 1 }] },
    { id: 'intrahour-liquidity-crossing', gaps: [{ fromMs: crossing, toMs: crossing + 1 }] },
    { id: 'funding-boundary-mark', gaps: [{ fromMs: start + hour - 1000, toMs: start + hour + 1000 }] },
    { id: 'all-entry-opportunities', gaps: [{ fromMs: start, toMs: start + 5 * hour }] },
    { id: 'exit-and-final-mark-cluster', gaps: [{ fromMs: start + 5 * hour, toMs: start + 5 * hour + input.config.attemptWindowMs },
      { fromMs: end - 1000, toMs: end }] },
  ];
  const stressLatencyMs = 700;
  const full = evaluateBtcTrialScenarios(input, stressLatencyMs);
  const reference = full.map(({ id, report }) => ({
    id, strategy: evaluatorDigest(economics(report.strategy)), fundedLong: evaluatorDigest(economics(report.baselines.fundedLong)),
    flat: evaluatorDigest(report.baselines.flat),
  }));
  const results = cases.map(({ id, gaps }) => {
    // This decision uses only declared coverage, candle timing and quote age.
    const policy = gaps.every(gap => gap.toMs <= requirement.exactDepthWindow.fromMs) ? 'preserves-required-depth' : 'refuse-incomplete-depth';
    const observations = input.observations.filter(observation =>
      !gaps.some(gap => observation.receivedMs >= gap.fromMs && observation.receivedMs < gap.toMs));
    const comparisons = evaluateBtcTrialScenarios({ ...input, observations }, stressLatencyMs).map(({ id: scenario, report }, index) => ({
      scenario,
      strategyMatches: evaluatorDigest(economics(report.strategy)) === reference[index].strategy,
      fundedLongMatches: evaluatorDigest(economics(report.baselines.fundedLong)) === reference[index].fundedLong,
      flatMatches: evaluatorDigest(report.baselines.flat) === reference[index].flat,
      firstStrategyTraceDifference: firstTraceDifference(full[index].report.strategy.events, report.strategy.events),
      firstFundedTraceDifference: firstTraceDifference(full[index].report.baselines.fundedLong.events, report.baselines.fundedLong.events),
      strategyClosedTrips: { reference: full[index].report.strategy.roundTrips.length, retained: report.strategy.roundTrips.length },
      strategyTerminalCashDeltaMicros: (BigInt(report.strategy.terminal.cashMicros) - BigInt(full[index].report.strategy.terminal.cashMicros)).toString(),
      strategyUnmarkableHours: report.strategy.equityGrid.filter(point => point.equityMicros === null).length,
      fundedUnmarkableHours: report.baselines.fundedLong.equityGrid.filter(point => point.equityMicros === null).length,
    }));
    return { id, gaps, policy, removedObservations: input.observations.length - observations.length, comparisons };
  });
  const body = {
    schema: 'algory-btc-gap-rehearsal-v1', evaluator: BTC_EXECUTION_EVALUATOR_VERSION, inputSha256: evaluatorDigest(input),
    requirement, reference, results, scope: { syntheticOnly: true, executionQualified: false, scoringAuthorized: false },
  } as const;
  return { ...body, sha256: evaluatorDigest(body) };
}

if (import.meta.main) {
  if (Bun.argv.length !== 2) throw new Error('Usage: bun scripts/btc-gap-rehearsal.ts');
  console.log(JSON.stringify(runBtcGapRehearsal(), null, 2));
}
