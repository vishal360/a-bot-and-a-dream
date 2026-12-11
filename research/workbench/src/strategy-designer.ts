import { isIso } from '../../../src/paper-release-manifest';
import { STUB_STRATEGY_ID } from './agents';
import { advisoryPreview } from './advisory-preview';
import { projectEvidence, validateRequest, type ArtifactSource } from './evidence-reader';
import type { RunRecord } from './workspace';

/** A proposal-only view. The store seam never receives result or review requests. */
export function designStrategyPreview(source: ArtifactSource, rawScope: unknown, run: Pick<RunRecord, 'runId' | 'createdAt' | 'inputSha256'>) {
  const scope = validateRequest(rawScope);
  if (!isIso(run.createdAt) || scope.runId !== run.runId || scope.asOf < run.createdAt || scope.expected.length !== 1 || scope.expected[0].kind !== 'research-proposal') {
    throw new Error('Designer requires one pinned research proposal from the selected run at the cutoff');
  }
  const projection = projectEvidence(source, scope);
  const artifact = projection.artifacts.find(row => row.kind === 'research-proposal')!;
  if (artifact.status === 'in-scope' && artifact.publishedAt! < run.createdAt) throw new Error('Proposal predates the selected run');
  const citations = projection.facts.map(({ evidenceId, field, value, unit }) => ({ evidenceId, field, value, unit, observedAt: artifact.publishedAt! }));
  const fact = (field: string) => citations.find(row => row.field === field)!;
  const missing = projection.unknown.filter(row => row.field.startsWith('proposal.'));
  const available = artifact.status === 'in-scope';
  if (available && (fact('proposal.hypothesisSha256').value !== run.inputSha256 || fact('proposal.strategyId').value !== STUB_STRATEGY_ID)) {
    throw new Error('Designer proposal differs from the supported run hypothesis or strategy');
  }
  const packet = { schema: 'algory-strategy-designer-input-v1', role: 'strategy-designer', synthetic: true, scope, citations, missing };
  const proposal = available ? {
    hypothesis: fact('proposal.hypothesisSha256'), strategy: fact('proposal.strategyId'),
    signal: { change: 'current close minus lookback close', lookback: fact('proposal.lookbackBars'), threshold: fact('proposal.thresholdUnits'),
      aboveThreshold: fact('proposal.ruleSign'), belowNegativeThreshold: 'opposite of ruleSign', insideOrEqual: 'flat' },
    sizingAssumption: 'one signed synthetic unit for the next bar; flat before warmup',
    invalidation: 'abandon the proposed positive-score hypothesis if the fixed rule scores zero or less on its seeded fixture',
    testPlan: 'ask the deterministic worker to score the pinned rule once without tuning; no score is supplied here',
  } : null;
  return advisoryPreview(packet, { schema: 'algory-strategy-spec-preview-v1', status: available ? 'proposed' : 'blocked-evidence',
    proposal, missing: [...missing, { field: 'marketSizing', reason: 'outside-synthetic-fixture' }] });
}
