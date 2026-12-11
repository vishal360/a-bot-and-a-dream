/** Offline Standard IOC stress rehearsal. All scenarios share the same evidence and rule. */
import { EVALUATOR_LIMITS, evaluateBtcExecution, type EvaluatorInput } from './btc-execution-evaluator';
import { LIGHTER_REGULAR_IOC_TIERS, LIGHTER_STANDARD_IOC_TIER } from './lighter-fee-schedule';
import type { decideBtcTrial } from './btc-trial-decision';

const plus = LIGHTER_REGULAR_IOC_TIERS.find(tier => tier.id === 'plus')!;
const scenarioIds = ['standard', 'higher-latency', 'plus-fee', 'top-level-depth'] as const;
type ScenarioId = typeof scenarioIds[number];
type Decision = ReturnType<typeof decideBtcTrial>;

export function evaluateBtcTrialScenarios(input: EvaluatorInput, stressLatencyMs: number) {
  const { config } = input;
  if (config.feeBps !== LIGHTER_STANDARD_IOC_TIER.takerBps || config.latencyMs < LIGHTER_STANDARD_IOC_TIER.venueTakerDelayMs) {
    throw new Error('Primary BTC scenario must use the regular Standard IOC fee and at least its venue latency');
  }
  if (!Number.isSafeInteger(stressLatencyMs) || stressLatencyMs <= config.latencyMs || stressLatencyMs > EVALUATOR_LIMITS.maxLatencyMs) {
    throw new Error('Stress latency must exceed primary latency and fit the evaluator bounds');
  }
  if (config.maxDepthLevels <= 1) throw new Error('Depth stress needs a primary configuration with more than one level');
  const overrides = {
    standard: {},
    'higher-latency': { latencyMs: stressLatencyMs },
    'plus-fee': { feeBps: plus.takerBps },
    'top-level-depth': { maxDepthLevels: 1 },
  } satisfies Record<ScenarioId, Partial<EvaluatorInput['config']>>;
  return scenarioIds.map(id => ({ id, report: evaluateBtcExecution({ ...input, config: { ...config, ...overrides[id] } }) }));
}

/** Require every mandatory scenario. Data and worker failures block an economic verdict. */
export function combineBtcScenarioDecisions(decisions: Partial<Record<ScenarioId, Decision>>) {
  const affected = (verdict: Decision['verdict']) => scenarioIds.filter(id => decisions[id]?.verdict === verdict);
  const invalid = affected('void');
  if (invalid.length) return { verdict: 'void', reason: 'invalid-scenario', scenarios: invalid } as const;
  const unavailable = scenarioIds.filter(id => !decisions[id] || decisions[id]?.verdict === 'unresolved');
  if (unavailable.length) return { verdict: 'unresolved', reason: 'scenario-unavailable', scenarios: unavailable } as const;
  const rejected = affected('not-promoted');
  if (rejected.length) return { verdict: 'not-promoted', reason: 'scenario-failed-criteria', scenarios: rejected } as const;
  const uncertain = affected('inconclusive');
  if (uncertain.length) return { verdict: 'inconclusive', reason: 'scenario-inconclusive', scenarios: uncertain } as const;
  return { verdict: 'passed-criteria', reason: 'all-scenarios-cleared' } as const;
}
