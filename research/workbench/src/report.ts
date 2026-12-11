import type { TrialGroup } from '../../../src/research-trials';
import { FIXTURE_LABEL, type BacktestResult, type ReviewCheck } from './agents';
import type { SyntheticHypothesis } from './hypothesis';
import type { Workspace } from './workspace';
import { verifyRoleEvidence } from './role-workflow';

export type RunReport = ReturnType<typeof reportFor>;
/** Fresh, read-only view of a run from the stores. */
export function reportFor(ws: Workspace, name: string, extra: { resumed?: boolean; leaseTakenOverFrom?: unknown; checkpoint?: unknown; error?: string } = {}) {
  const run = ws.run(name);
  if (!run) throw new Error(`Unknown run ${name}`);
  const artifacts = (['research-proposal', 'backtest-result', 'review'] as const).map(kind => ws.artifact(run.runId, kind)).filter(a => a !== null);
  let group: TrialGroup | null = null;
  try { group = ws.registry.get(run.trialId); } catch { group = null; }
  // Artifact bodies pass their digest check but are still rendered defensively: shape is not trusted.
  const rawReview = ws.artifact(run.runId, 'review')?.body, rawResult = ws.artifact(run.runId, 'backtest-result')?.body;
  const review = rawReview && rawReview.kind === 'review' && Array.isArray(rawReview.checks) && ['fixture-consistent', 'fixture-inconsistent'].includes(rawReview.verdict) ? rawReview as { verdict: string; checks: ReviewCheck[] }
    : rawReview ? { verdict: 'malformed-review-artifact', checks: [{ check: 'review artifact has the reviewer stub shape', passed: false }] } : undefined;
  const result = rawResult && rawResult.kind === 'backtest-result' && rawResult.metrics && typeof rawResult.metrics === 'object' ? rawResult as BacktestResult : undefined;
  const holdouts = ws.registry.schema === 'v2' ? ws.registry.summary({ limit: 1 }).holdouts : null;
  const roleEvidence = ws.evidenceRolesEnabled(run.runId) ? (['researcher', 'reviewer'] as const).map(role => {
    try {
      const receipt = verifyRoleEvidence(ws, run, role);
      return receipt ? { role, status: 'verified' as const, sha256: receipt.sha256, claims: receipt.claims, asOf: receipt.asOf }
        : { role, status: 'pending' as const };
    } catch { return { role, status: 'invalid' as const }; }
  }) : null;
  const roleFailure = roleEvidence?.some(stage => stage.status === 'invalid' || (!!review && stage.status !== 'verified'));
  const status = extra.error || roleFailure ? 'failed-closed' : !group ? 'not-admitted' : review?.verdict === 'fixture-consistent' ? 'completed' : review ? 'review-inconsistent'
    : group.status === 'started' ? 'incomplete-resumable' : group.status === 'completed' ? 'incomplete-resumable' : `trial-${group.status}`;
  return {
    version: 1, kind: 'algory-agent-workbench-run', synthetic: true, approval: false, label: FIXTURE_LABEL, status,
    workspace: { dir: ws.dir, id: ws.id }, run: { name: run.name, runId: run.runId, threadId: run.runId, trialId: run.trialId, inputSha256: run.inputSha256, createdAt: run.createdAt },
    hypothesis: { name: (run.input as SyntheticHypothesis).name, seed: (run.input as SyntheticHypothesis).seed, bars: (run.input as SyntheticHypothesis).bars },
    artifacts: artifacts.map(a => ({ kind: a!.kind, sha256: a!.sha256, bytes: a!.bytes, publishedAt: a!.publishedAt })),
    registry: group ? { lane: group.lane, status: group.status, outcome: group.terminal?.outcome ?? null, resultSha256: group.terminal?.resultSha256 ?? null, evaluationHash: group.evaluationHash } : null,
    roleEvidence,
    syntheticMetrics: result ? { ...result.metrics, note: 'Synthetic integer units from a seeded fixture series; not profit or performance.' } : null,
    review: review ? { verdict: review.verdict, approval: false, failedChecks: review.checks.filter((c: ReviewCheck) => !c.passed).map((c: ReviewCheck) => c.check) } : null,
    holdouts, lease: ws.lease(run.runId), checkpoint: extra.checkpoint ?? { latestCheckpointId: ws.latestCheckpointId(run.runId) },
    recovery: { resumed: extra.resumed ?? false, leaseTakenOverFrom: extra.leaseTakenOverFrom ?? null }, ...(extra.error ? { error: extra.error.slice(0, 500) } : {}),
  };
}
