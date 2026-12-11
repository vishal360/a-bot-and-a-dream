/** Evidence intake only. This synthetic portfolio reader has no allocation or execution path. */
import { canonicalHash, sha256 } from '../../src/ids';
import { JobStore, runEvidence } from '../../src/jobs';
import { Workspace } from '../../src/workspace';

export type PortfolioPins = {
  trialId: string; trialSha256: string; proposalSha256: string; specSha256: string;
  resultSha256: string; reviewSha256: string; reviewerReceiptSha256: string;
};

export function inspectPortfolioHandoff(dir: string, jobId: string, pins: PortfolioPins,
    proposalBytes: Uint8Array, specBytes: Uint8Array) {
  const ws = Workspace.open(dir, { readonly: true });
  try {
    const jobs = JobStore.open(ws, { readonly: true });
    if (!jobs) throw new Error('Missing job store');
    try {
      const job = jobs.view(jobId), request = jobs.request(jobId);
      const run = ws.run(request.run);
      if (job?.state !== 'succeeded' || !run || run.trialId !== pins.trialId ||
          !ws.evidenceRolesEnabled(run.runId) || !runEvidence(ws, request).complete)
        throw new Error('No matching completed and independently reviewed job');

      const trial = ws.registry.get(run.trialId);
      const generated = ws.artifact(run.runId, 'research-proposal')!;
      const result = ws.artifact(run.runId, 'backtest-result')!, review = ws.artifact(run.runId, 'review')!;
      const reviewer = ws.roleReceipt(run.runId, 'reviewer')!;
      if (trial.evaluationHash !== pins.trialSha256 || result.sha256 !== pins.resultSha256 ||
          review.sha256 !== pins.reviewSha256 || reviewer.sha256 !== pins.reviewerReceiptSha256)
        throw new Error('Portfolio trial, result or review pin mismatch');

      const refs = [{ id: 'fixture:btc-proposal', sha256: pins.proposalSha256 },
        { id: 'fixture:btc-spec', sha256: pins.specSha256 }];
      const admitted = trial.inputs.filter(i => i.role === 'reference');
      if (canonicalHash(request.hypothesis.references) !== canonicalHash(refs) || admitted.length !== refs.length ||
          !refs.every(ref => admitted.some(i => i.ref === 'reference:' + ref.id && i.sha256 === ref.sha256)) ||
          sha256(proposalBytes) !== pins.proposalSha256 || sha256(specBytes) !== pins.specSha256)
        throw new Error('Portfolio proposal or spec pin mismatch');

      const proposal = JSON.parse(Buffer.from(proposalBytes).toString()), spec = JSON.parse(Buffer.from(specBytes).toString());
      if (proposal.synthetic !== true || proposal.market !== 'lighter-btc-1' || proposal.hypothesis !== request.hypothesis.name ||
          spec.proposalSha256 !== pins.proposalSha256 || spec.bars !== result.body.bars || spec.seed !== request.hypothesis.seed ||
          trial.candidates.length !== 1 || canonicalHash(spec.candidate) !== canonicalHash(generated.body.candidate) ||
          canonicalHash(spec.candidate) !== canonicalHash({ strategyId: trial.candidates[0].strategyId, params: trial.candidates[0].params }))
        throw new Error('Frozen BTC documents differ from the completed job');

      return { disposition: 'synthetic-evidence-only', jobId, runId: run.runId, pins: { ...pins },
        authority: { allocationAuthorized: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false } };
    } finally { jobs.close(); }
  } finally { ws.close(); }
}
