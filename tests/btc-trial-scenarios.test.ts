import { expect, test } from 'bun:test';
import { fixture } from '../scripts/btc-evaluator-smoke';
import { combineBtcScenarioDecisions, evaluateBtcTrialScenarios } from '../src/btc-trial-scenarios';

test('required scenarios change one cost each and use the same benchmark rules and evidence', () => {
  const input = fixture({ constrainTopLevel: true });
  const before = structuredClone(input);
  const scenarios = evaluateBtcTrialScenarios(input, 700);
  expect(scenarios.map(x => x.id)).toEqual(['standard', 'higher-latency', 'plus-fee', 'top-level-depth']);
  const [base, latency, fee, depth] = scenarios.map(x => x.report);
  for (const { report } of scenarios) {
    expect(report.inputs).toEqual(base.inputs);
    expect(report.window).toEqual(base.window);
    expect(report.baselines.flat).toEqual(base.baselines.flat);
    expect(report.rule).toEqual(base.rule);
  }
  expect(base.config).toEqual(input.config);
  expect(latency.config).toEqual({ ...input.config, latencyMs: 700 });
  expect(fee.config).toEqual({ ...input.config, feeBps: 0.5 });
  expect(depth.config).toEqual({ ...input.config, maxDepthLevels: 1 });
  const firstAttempt = (report: typeof base) => report.strategy.events.find(event => event.kind === 'attempt')!;
  expect(firstAttempt(latency).t).toBeGreaterThan(firstAttempt(base).t);
  expect(firstAttempt(base)).toMatchObject({ outcome: 'filled', feeMicros: '0' });
  expect(BigInt(firstAttempt(fee).feeMicros)).toBeGreaterThan(0n);
  expect(firstAttempt(depth)).toMatchObject({ outcome: 'partial', filledAtoms: '500' });
  expect(input).toEqual(before);
  expect(evaluateBtcTrialScenarios(input, 700)).toEqual(scenarios);
});

test('refuses ambiguous or unsupported scenario plans', () => {
  const input = fixture();
  for (const latency of [299, 300, 700.5, 60_001, NaN]) expect(() => evaluateBtcTrialScenarios(input, latency)).toThrow('Stress latency');
  for (const config of [{ feeBps: 0.5 }, { latencyMs: 299 }]) {
    expect(() => evaluateBtcTrialScenarios({ ...input, config: { ...input.config, ...config } }, 700)).toThrow('Standard IOC');
  }
  expect(() => evaluateBtcTrialScenarios({ ...input, config: { ...input.config, maxDepthLevels: 1 } }, 700)).toThrow('Depth stress');
});

test('every mandatory scenario must clear its criteria', () => {
  const pass = { verdict: 'passed-criteria', reason: 'both-floors-cleared' } as const;
  const all = { standard: pass, 'higher-latency': pass, 'plus-fee': pass, 'top-level-depth': pass };
  expect(combineBtcScenarioDecisions(all).verdict).toBe('passed-criteria');
  for (const id of Object.keys(all) as (keyof typeof all)[]) {
    expect(combineBtcScenarioDecisions({ ...all, [id]: undefined })).toMatchObject({ verdict: 'unresolved', scenarios: [id] });
    expect(combineBtcScenarioDecisions({ ...all, [id]: { verdict: 'unresolved', reason: 'evaluation-unavailable' } })).toMatchObject({ verdict: 'unresolved', scenarios: [id] });
    expect(combineBtcScenarioDecisions({ ...all, [id]: { verdict: 'inconclusive', reason: 'insufficient-sample' } })).toMatchObject({ verdict: 'inconclusive', scenarios: [id] });
    expect(combineBtcScenarioDecisions({ ...all, [id]: { verdict: 'not-promoted', reason: 'drawdown-limit' } })).toMatchObject({ verdict: 'not-promoted', scenarios: [id] });
  }
  expect(combineBtcScenarioDecisions({ ...all, 'plus-fee': { verdict: 'void', reason: 'invalid-data' },
    'higher-latency': { verdict: 'not-promoted', reason: 'drawdown-limit' } })).toMatchObject({ verdict: 'void', scenarios: ['plus-fee'] });
});
