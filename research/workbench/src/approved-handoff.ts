/** Read-only evidence intake for a completed, prospectively approved synthetic job. */
import type { SyntheticReference } from './hypothesis';
import { canonicalHash, canonicalJson } from './ids';
import { approvalReferences } from './job-approval';
import { JobStore, runEvidence, type JobRequest } from './jobs';
import { Workspace, type RunRecord } from './workspace';

type ApprovalPins = { hypothesisSha256: string; planSha256: string; decisionSha256: string };

function inspectedReview(ws: Workspace, run: RunRecord, request: JobRequest, pins: ApprovalPins) {
  // For role-enabled runs, completion requires replaying the independent Reviewer
  // receipt against the sealed result, and checking the review artifact's evidence.
  if (!ws.evidenceRolesEnabled(run.runId) || !runEvidence(ws, request).complete)
    throw new Error('Missing completed synthetic result and verified independent Reviewer evidence');
  const artifact = ws.artifact(run.runId, 'review')!;
  const receipt = ws.roleReceipt(run.runId, 'reviewer')!;
  const signedApproval = (receipt.body as { signedApproval?: ApprovalPins }).signedApproval;
  if (!signedApproval || canonicalJson(signedApproval) !== canonicalJson(pins))
    throw new Error('Reviewer receipt does not attest to the authenticated approval pins');
  return {
    role: 'reviewer', status: 'verified', runId: run.runId, trialId: run.trialId, ...pins, signedApproval,
    reviewSha256: artifact.sha256, reviewerReceiptSha256: receipt.sha256,
    resultSha256: ws.artifact(run.runId, 'backtest-result')!.sha256,
    trialSha256: ws.registry.get(run.trialId).evaluationHash,
    verdict: 'fixture-consistent', approval: false,
  } as const;
}

function portfolioIntake(ws: Workspace, run: RunRecord, references: SyntheticReference[],
    review: ReturnType<typeof inspectedReview>) {
  const trial = ws.registry.get(run.trialId);
  const proposal = ws.artifact(run.runId, 'research-proposal')!;
  const admitted = trial.inputs.filter(input => input.role === 'reference')
    .map(({ ref, sha256 }) => ({ ref, sha256 }));
  if (canonicalJson(admitted) !== canonicalJson(references.map(({ id, sha256 }) => ({ ref: 'reference:' + id, sha256 }))))
    throw new Error('Portfolio registry references differ from the authenticated job');
  const [candidate] = trial.candidates;
  if (trial.candidates.length !== 1 ||
      canonicalJson({ strategyId: candidate.strategyId, params: candidate.params }) !== canonicalJson(proposal.body.candidate) ||
      !trial.inputs.some(input => input.role === 'research-proposal' &&
        input.ref === `workbench:${run.runId}/research-proposal` && input.sha256 === proposal.sha256))
    throw new Error('Portfolio registry candidate or proposal differs from the reviewed run');
  if (review.runId !== run.runId || review.trialId !== trial.id || review.trialSha256 !== trial.evaluationHash ||
      review.resultSha256 !== trial.terminal?.resultSha256 || review.reviewSha256 !== ws.artifact(run.runId, 'review')?.sha256 ||
      review.reviewerReceiptSha256 !== ws.roleReceipt(run.runId, 'reviewer')?.sha256)
    throw new Error('Portfolio intake differs from the verified review');
  return {
    disposition: 'synthetic-evidence-only', runId: run.runId, trialId: trial.id,
    proposalSha256: proposal.sha256, resultSha256: review.resultSha256, reviewSha256: review.reviewSha256,
    reviewerReceiptSha256: review.reviewerReceiptSha256, verifiedReviewSha256: canonicalHash(review),
  } as const;
}

export function inspectApprovedHandoff(dir: string, jobId: string, approval: unknown, expected: ApprovalPins) {
  const ws = Workspace.open(dir, { readonly: true });
  try {
    const key = ws.sentinel.approvalKey;
    if (!key) throw new Error('A workspace bound to an approval key is required');
    const jobs = JobStore.open(ws, { readonly: true });
    if (!jobs) throw new Error('Missing job store');
    try {
      const job = jobs.view(jobId);
      if (job?.state !== 'succeeded') throw new Error('Expected a succeeded approved job');
      const request = jobs.request(jobId), run = ws.run(request.run);
      if (!run || !request.maxAttempts) throw new Error('Missing approved run or bounded attempt policy');
      const h = request.hypothesis;
      const references = approvalReferences(key, ws.id, request.run, { ...h, references: h.references.slice(0, -3) },
        request.maxAttempts, approval, job.submittedAt);
      if (canonicalJson(references) !== canonicalJson(h.references) || canonicalJson(approval) !== canonicalJson(request.approval))
        throw new Error('Supplied approval differs from the immutable job request');
      // approvalReferences recomputes and appends these three pins in protocol order.
      const [hypothesis, plan, decision] = references.slice(-3);
      const pins = { hypothesisSha256: hypothesis.sha256, planSha256: plan.sha256, decisionSha256: decision.sha256 };
      if (pins.hypothesisSha256 !== expected.hypothesisSha256 || pins.planSha256 !== expected.planSha256 ||
          pins.decisionSha256 !== expected.decisionSha256)
        throw new Error('Expected approval pins differ from the authenticated decision');
      const review = inspectedReview(ws, run, request, pins);
      const portfolio = portfolioIntake(ws, run, references, review);
      return {
        disposition: 'synthetic-evidence-only', jobId, runId: run.runId, trialId: run.trialId, review, portfolio,
        pins: { ...pins, trialSha256: review.trialSha256, proposalSha256: portfolio.proposalSha256,
          resultSha256: review.resultSha256, reviewSha256: review.reviewSha256, reviewerReceiptSha256: review.reviewerReceiptSha256 },
        authority: { allocationAuthorized: false, promotionAuthorized: false, paperAuthorized: false, ordersAuthorized: false },
      } as const;
    } finally { jobs.close(); }
  } finally { ws.close(); }
}
