/** Read-only P2 handoff from the production one-use BTC holdout. */
import { resolve } from 'node:path';
import { materialChecks } from '../scripts/research-holdouts';
import { assertSafePath } from './path-safety';
import { BTC_IDENTITY, BTC_VENUE_MARK_EVALUATOR_VERSION, canonicalEvaluatorJson, evaluatorDigest } from './btc-execution-evaluator';
import { inspectBtcHoldoutResult } from './btc-holdout-runner';
import { btcRestCandleTiming } from './btc-paper-candle-clock';
import { BTC_PREFLIGHT_INPUT_LIMITS, type BtcEvaluatorBinding } from './btc-preflight-binding';
import { btcStatisticsInput, type BtcBootstrapPlan, type BtcStatisticsPayload } from './btc-statistics-input';
import { runBtcStatisticsWorker, verifyBtcStatisticsResponse } from './btc-statistics-worker';
import { btcTrialThresholds, decideBtcWorkerResult } from './btc-trial-decision';
import { combineBtcScenarioDecisions } from './btc-trial-scenarios';
import { BTC_VENUE_MARK_POLICY } from './btc-venue-marks';
import { LIGHTER_REGULAR_IOC_TIERS } from './lighter-fee-schedule';
import { strictJsonParse } from './paper-release-manifest';
import { units } from './paper-math';
import { ResearchTrials } from './research-trials';
import { parseUtcWindow, type HoldoutProtocol } from './research-holdouts';

type Inspection = ReturnType<typeof inspectBtcHoldoutResult>;
type Evaluation = NonNullable<Inspection['report']>['evaluation'];
type Input = { repositoryRoot: string; registryPath: string; resultsDirectory: string; registrationId: string;
  protocolSha256: string; resultSha256: string; bindingBytes: Uint8Array };
const schema = 'algory-btc-forward-paper-evidence-v1';
const authority = Object.freeze({ scoringAuthorized: false, paperAuthorized: false, ordersAuthorized: false, promotionAuthorized: false });
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scenarios = ['standard', 'higher-latency', 'plus-fee', 'top-level-depth'] as const;
const plus = LIGHTER_REGULAR_IOC_TIERS.find(tier => tier.id === 'plus')!;
const same = (left: unknown, right: unknown) => canonicalEvaluatorJson(left) === canonicalEvaluatorJson(right);

/** Rebuild the exact paired request and its decision from the archived scenario grid. */
export function recheckPassingBtcScenarios(protocol: HoldoutProtocol, binding: BtcEvaluatorBinding, evaluation: Evaluation,
  replay?: (payload: BtcStatisticsPayload) => unknown) {
  const { costs, config, uncertainty } = protocol;
  const { execution, market, sizing, statistics } = binding;
  const bootstrap: BtcBootstrapPlan = {
    confidenceBps: 10_000 - Number(units(uncertainty.alpha, 4)), meanBlockPeriods: uncertainty.meanBlockSeconds / 3600,
    replications: uncertainty.replications, seed: statistics.seed, minimumPeriods: statistics.minimumPeriods, minimumTrades: uncertainty.minimumTrades,
  };
  const thresholds = btcTrialThresholds(protocol, statistics.minimumPeriods);
  const window = parseUtcWindow(protocol.window);
  if (!window || binding.evaluator.version !== BTC_VENUE_MARK_EVALUATOR_VERSION || evaluation.scenarios.length !== scenarios.length ||
      !Number.isSafeInteger(binding.stressLatencyMs)) throw new Error('A complete v6 BTC scenario set is required');
  const first = evaluation.scenarios[0].report;
  const { capital, orderQuantity } = first.config;
  if (typeof capital !== 'string' || units(capital, 6) !== units(config.capital, 6) || typeof orderQuantity !== 'string' ||
      units(orderQuantity, market.sizeDecimals) !== units(sizing.orderQuantity, market.sizeDecimals)) {
    throw new Error('BTC scenario order size or capital differs from the frozen binding');
  }
  const standard = {
    capital, orderQuantity,
    feeBps: costs.takerFeeBps, latencyMs: execution.latencyMs, maxQuoteAgeMs: execution.maxQuoteAgeMs,
    adverseCapBps: costs.worstPriceBps, maxDepthLevels: costs.maxDepthLevels,
    attemptWindowMs: execution.attemptWindowMs, maxAttemptsPerIntent: execution.maxAttemptsPerIntent,
  };
  const configurations = {
    standard,
    'higher-latency': { ...standard, latencyMs: binding.stressLatencyMs },
    'plus-fee': { ...standard, feeBps: plus.takerBps },
    'top-level-depth': { ...standard, maxDepthLevels: 1 },
  };
  const decisions: Parameters<typeof combineBtcScenarioDecisions>[0] = {};
  const evidence = scenarios.map((id, index) => {
    const scenario = evaluation.scenarios[index];
    if (scenario.id !== id) throw new Error('BTC scenario identity or order differs from the frozen matrix');
    const { resultSha256, ...body } = scenario.report;
    if (resultSha256 !== evaluatorDigest(body) || body.version !== BTC_VENUE_MARK_EVALUATOR_VERSION ||
        !same(body.identity, BTC_IDENTITY) || !same(body.market, market) || !same(body.inputs, first.inputs) ||
        body.inputs.valuation?.policy !== BTC_VENUE_MARK_POLICY || body.inputs.funding.status !== 'complete' ||
        body.scoringStartMs !== first.scoringStartMs || body.window.fromMs !== window.startMs || body.window.toMs !== window.endMs ||
        body.rule.id !== binding.evaluator.ruleId || body.rule.version !== binding.evaluator.ruleVersion ||
        !same(body.config, configurations[id])) throw new Error(`BTC ${id} report differs from its frozen scenario`);
    const rebuilt = btcStatisticsInput(scenario.report, bootstrap);
    if (rebuilt.status !== 'ready') throw new Error(`BTC ${id} has no complete causal statistics grid`);
    const worker = verifyBtcStatisticsResponse(rebuilt.payload, scenario.workerResult);
    if (scenario.inputSha256 !== worker.inputSha256) throw new Error(`BTC ${id} statistics input differs from its receipt`);
    if (replay && !same(verifyBtcStatisticsResponse(rebuilt.payload, replay(rebuilt.payload)), worker)) {
      throw new Error(`BTC ${id} archived statistics differ from the offline replay`);
    }
    const decision = decideBtcWorkerResult(thresholds, rebuilt.payload, worker);
    if (!same(decision, scenario.decision)) throw new Error(`BTC ${id} decision differs from the archived response`);
    decisions[id] = decision;
    return { id, resultSha256, statisticsInputSha256: scenario.inputSha256, decision: decision.verdict };
  });
  const combined = combineBtcScenarioDecisions(decisions);
  if (combined.verdict !== 'passed-criteria' || !same(combined, evaluation.combined)) throw new Error('Mandatory BTC scenarios did not all pass');
  return { policy: standard, scenarios: evidence, restCandleTiming: btcRestCandleTiming(standard.latencyMs, standard.attemptWindowMs) };
}

/** Require separate retained report and protocol pins and recheck the current material gates. */
export async function inspectBtcForwardPaperEvidence(input: Input) {
  if (!uuid.test(input.registrationId) || !hex.test(input.protocolSha256) || !hex.test(input.resultSha256)) {
    throw new Error('A registration ID, pinned protocol and sealed result digest are required');
  }
  const root = assertSafePath(resolve(input.repositoryRoot)), registryPath = assertSafePath(resolve(input.registryPath));
  const registry = new ResearchTrials(registryPath, { readonly: true });
  let holdout: ReturnType<ResearchTrials['holdout']>;
  try { holdout = registry.holdout(input.registrationId); } finally { registry.close(); }
  const { registration } = holdout;
  const { protocol } = registration;
  if (registration.protocolSha256 !== input.protocolSha256) throw new Error('BTC protocol differs from the retained forward handoff pin');
  const inspected = inspectBtcHoldoutResult(registryPath, input.resultsDirectory, input.registrationId);
  const base = { schema, authority, registrationId: registration.id, protocolSha256: registration.protocolSha256 };
  if (!inspected.report) return { ...base, status: 'blocked' as const, reason: inspected.state };
  if (inspected.report.protocolSha256 !== registration.protocolSha256 || inspected.trial?.terminal?.resultSha256 !== input.resultSha256) {
    throw new Error('BTC result differs from the retained forward handoff pin');
  }
  const evidence = { ...base, trialId: inspected.report.trialId, evaluationHash: inspected.report.evaluationHash, resultSha256: input.resultSha256 };
  if (inspected.report.evaluation.combined.verdict !== 'passed-criteria') {
    return { ...evidence, status: 'blocked' as const, reason: inspected.report.evaluation.combined.verdict };
  }
  if (!protocol.btcStageAQualificationSha256 || !inspected.report.stageA || !protocol.btcEvaluatorPlanSha256 ||
      protocol.costs.feeTier !== 'standard' || Object.values(protocol.gates).some(gate => gate.status !== 'satisfied')) {
    throw new Error('Forward paper evidence requires the qualified Stage A plan and all material gates');
  }
  if (!(input.bindingBytes instanceof Uint8Array) || !input.bindingBytes.length || input.bindingBytes.length > BTC_PREFLIGHT_INPUT_LIMITS.binding) {
    throw new Error('The frozen evaluator binding must be a bounded file');
  }
  const bindingBytes = Buffer.from(input.bindingBytes);
  const faults = await materialChecks(root, protocol, { evaluatorBindingBytes: bindingBytes, acceptanceBeforeMs: Date.parse(registration.registeredAt) });
  if (faults.length) throw new Error(`Forward paper material verification failed: ${faults[0]}`);
  const binding = strictJsonParse(bindingBytes) as BtcEvaluatorBinding;
  const review = recheckPassingBtcScenarios(protocol, binding, inspected.report.evaluation, runBtcStatisticsWorker);
  return { ...evidence, status: 'holdout-eligible-for-paper-review' as const, candidate: protocol.candidates[0],
    venue: BTC_IDENTITY, market: binding.market, stageA: inspected.report.stageA, evaluationWindow: registration.window, feeTier: 'standard' as const,
    engineSha256: registration.engineSha256, evaluatorPlanSha256: protocol.btcEvaluatorPlanSha256, ...review };
}
