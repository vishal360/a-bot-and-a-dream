/** Deterministic agent stubs (docs/AGENT_WORKBENCH.md). No LLM, network, market data or real
 *  strategy: these exist to exercise the graph, registry, artifact store and recovery path.
 *  Integer arithmetic only, so outputs are byte-identical on every platform and every retry.
 *  This file and ./hypothesis.ts are the hashed engine closure of the backtest worker. */
import type { SyntheticHypothesis } from './hypothesis';

export const FIXTURE_LABEL = 'SYNTHETIC FIXTURE: not market data, not a strategy, not evidence, not profit and not approval.';
export const STUB_STRATEGY_ID = 'synthetic-fixture-v1';

export type ResearchProposal = {
  kind: 'research-proposal'; version: 1; synthetic: true; label: string; agent: 'researcher-stub-v1';
  hypothesisSha256: string; candidate: { strategyId: string; params: { lookback: number; thresholdUnits: number; rule: number } };
  plan: string[];
};
export type BacktestResult = {
  kind: 'backtest-result'; version: 1; synthetic: true; label: string; agent: 'backtest-worker-stub-v1';
  trialId: string; proposalSha256: string; seriesSha256: string; bars: number;
  metrics: { syntheticScoreUnits: number; positionChanges: number; barsInMarket: number; maxSyntheticDrawdownUnits: number };
};
export type ReviewCheck = { check: string; passed: boolean };
export type Review = {
  kind: 'review'; version: 1; synthetic: true; label: string; agent: 'independent-reviewer-stub-v1';
  verdict: 'fixture-consistent' | 'fixture-inconsistent'; approval: false; checks: ReviewCheck[];
  evidence: { ref: string; sha256: string }[];
};

/** Researcher stub: derives fixed candidate params from the hypothesis seed. */
export function researcherStub(hypothesis: SyntheticHypothesis, hypothesisSha256: string): ResearchProposal {
  const lookback = 5 + (hypothesis.seed % 20), thresholdUnits = 100 + (hypothesis.seed % 7) * 50;
  return { kind: 'research-proposal', version: 1, synthetic: true, label: FIXTURE_LABEL, agent: 'researcher-stub-v1', hypothesisSha256,
    candidate: { strategyId: STUB_STRATEGY_ID, params: { lookback, thresholdUnits, rule: hypothesis.rule === 'trend' ? 1 : -1 } },
    plan: ['Generate the seeded synthetic series named by the hypothesis.', 'Score the fixed stub rule once; no search, fitting or parameter selection.',
      'Hand the sealed result to an independent reviewer that re-reads every artifact from its store.'] };
}

/** Seeded xorshift32 integer walk. Never market data. */
export function syntheticSeries(hypothesis: SyntheticHypothesis): number[] {
  const g = hypothesis.generator;
  let state = (hypothesis.seed ^ 0x9e3779b9) >>> 0 || 1, value = g.startUnits;
  const out: number[] = [];
  for (let i = 0; i < hypothesis.bars; i++) {
    state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
    const shock = (state % (2 * g.volatilityUnits + 1)) - g.volatilityUnits;
    const pull = Math.trunc(((g.startUnits - value) * g.reversionPermille) / 1000);
    value = Math.max(1, value + g.driftUnits + shock + pull);
    out.push(value);
  }
  return out;
}

/** The stub rule: long/short/flat by the sign of a lookback change beyond a threshold. */
export function stubRule(series: number[], params: ResearchProposal['candidate']['params']): BacktestResult['metrics'] {
  let position = 0, score = 0, peak = 0, maxDrawdown = 0, changes = 0, inMarket = 0;
  for (let i = params.lookback; i < series.length - 1; i++) {
    const change = series[i] - series[i - params.lookback];
    const signal = change > params.thresholdUnits ? params.rule : change < -params.thresholdUnits ? -params.rule : 0;
    if (signal !== position) { changes++; position = signal; }
    if (position) inMarket++;
    score += position * (series[i + 1] - series[i]);
    peak = Math.max(peak, score); maxDrawdown = Math.max(maxDrawdown, peak - score);
  }
  return { syntheticScoreUnits: score, positionChanges: changes, barsInMarket: inMarket, maxSyntheticDrawdownUnits: maxDrawdown };
}

export function backtestStub(input: { trialId: string; proposalSha256: string; proposal: ResearchProposal; series: number[]; seriesSha256: string }): BacktestResult {
  return { kind: 'backtest-result', version: 1, synthetic: true, label: FIXTURE_LABEL, agent: 'backtest-worker-stub-v1', trialId: input.trialId,
    proposalSha256: input.proposalSha256, seriesSha256: input.seriesSha256, bars: input.series.length, metrics: stubRule(input.series, input.proposal.candidate.params) };
}

/** Independent reviewer stub: judges only facts the caller re-derived from the stores. */
export function reviewerStub(facts: { checks: ReviewCheck[]; evidence: { ref: string; sha256: string }[] }): Review {
  return { kind: 'review', version: 1, synthetic: true, label: FIXTURE_LABEL, agent: 'independent-reviewer-stub-v1',
    verdict: facts.checks.length > 0 && facts.checks.every(c => c.passed) ? 'fixture-consistent' : 'fixture-inconsistent', approval: false,
    checks: facts.checks.map(c => ({ check: c.check, passed: c.passed })), evidence: facts.evidence.map(e => ({ ref: e.ref, sha256: e.sha256 })) };
}
