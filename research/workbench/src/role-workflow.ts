/** Durable evidence-role receipts bound to the graph's immutable artifacts and trial. */
import { auctionProposal, isAuctionFixture, verifyAuctionResult } from './archived-auction-fixture';
import { validateHypothesis, type SyntheticHypothesis } from './hypothesis';
import { JobStore } from './job-store';
import { canonicalHash, canonicalJson } from './ids';
import { FIXTURE_ROLE_RESPONSE_SCHEMA, rehearseFixtureRole } from './role-rehearsal';
import type { ArtifactKind, EvidenceRole, RoleReceipt, RunRecord, Workspace } from './workspace';

export type RunIdentity = Pick<RunRecord, 'runId' | 'trialId' | 'inputSha256' | 'name'>;
type Pins = { proposalSha256: string | null; backtestSha256?: string | null };

export function verifiedFixtureSeal(ws: Workspace, run: Pick<RunIdentity, 'trialId' | 'runId'>, resultSha256: string, asOf?: string) {
  const trial = ws.registry.get(run.trialId);
  const seal = trial.terminal, sealedAt = Date.parse(seal?.recordedAt ?? ''), cutoff = asOf === undefined ? sealedAt : Date.parse(asOf);
  if (trial.status !== 'completed' || seal?.outcome !== 'synthetic-fixture' || seal.resultSha256 !== resultSha256 ||
      seal.resultRef !== `workbench:${run.runId}/backtest-result` || !ws.registry.verify(run.trialId) ||
      !Number.isFinite(sealedAt) || !Number.isFinite(cutoff) || sealedAt > cutoff) {
    throw new Error('No matching sealed synthetic result at the requested cutoff');
  }
  return { recordedAt: seal.recordedAt, evaluationHash: trial.evaluationHash };
}

/** Reopen the signed job independently of the worker. requestForRun authenticates
 * the stored signature and submission time and reconstructs all approval references. */
function reviewerApproval(ws: Workspace, run: RunIdentity) {
  const jobs = JobStore.open(ws, { readonly: true });
  if (!jobs) throw new Error('Missing approved job store');
  try {
    const request = jobs.requestForRun(run.name);
    if (canonicalHash(request.hypothesis) !== run.inputSha256)
      throw new Error('Reviewer input differs from the approved hypothesis');
    const refs = request.hypothesis.references;
    const admitted = ws.registry.get(run.trialId).inputs.filter(input => input.role === 'reference');
    if (refs.length !== admitted.length || !refs.every(ref =>
      admitted.some(input => input.ref === 'reference:' + ref.id && input.sha256 === ref.sha256)))
      throw new Error('Reviewer found different approved and registered references');
    const [hypothesis, plan, decision] = refs.slice(-3);
    return { hypothesisSha256: hypothesis.sha256, planSha256: plan.sha256, decisionSha256: decision.sha256 };
  } finally { jobs.close(); }
}

// Unlike stub metrics, auction role facts are a frozen rule and an independently computed
// position vector. Reconstruct these claims from their sources for every receipt readback.
function auctionRoleEvidence(ws: Workspace, run: RunIdentity, h: SyntheticHypothesis, role: EvidenceRole,
    proposalSha256: string, asOf: string) {
  const proposal = auctionProposal(ws, h);
  if (!ws.sentinel.approvalKey || run.inputSha256 !== proposal.hypothesisSha256 || canonicalHash(proposal) !== proposalSha256)
    throw new Error('Auction role proposal differs from the signed fixture');
  const claims = [
    { field: 'proposal.strategyId', value: proposal.candidate.strategyId, artifactSha256: proposalSha256 },
    { field: 'proposal.specSha256', value: proposal.specSha256, artifactSha256: proposalSha256 },
    { field: 'proposal.sourceSha256', value: proposal.sourceSha256, artifactSha256: proposalSha256 },
    { field: 'proposal.barsSha256', value: proposal.barsSha256, artifactSha256: proposalSha256 },
  ];
  if (role === 'reviewer') {
    const result = ws.artifact(run.runId, 'backtest-result');
    if (!result || result.body.trialId !== run.trialId || result.body.proposalSha256 !== proposalSha256 ||
        !verifyAuctionResult(ws, h, result.body))
      throw new Error('Independent reviewer could not reproduce the sealed archived auction positions');
    const trial = ws.registry.get(run.trialId), [candidate] = trial.candidates;
    if (trial.candidates.length !== 1 || candidate.strategyId !== proposal.candidate.strategyId ||
        candidate.artifactHash !== proposal.sourceSha256 || canonicalJson(candidate.params) !== canonicalJson(proposal.candidate.params) ||
        !trial.inputs.some(i => i.role === 'synthetic-bars' && i.sha256 === proposal.barsSha256 && i.count === h.bars) ||
        !trial.inputs.some(i => i.role === 'research-proposal' && i.sha256 === proposalSha256))
      throw new Error('Admitted archived auction candidate or inputs differ from the signed proposal');
    claims.push({ field: 'result.positionsSha256', value: result.body.positionsSha256, artifactSha256: result.sha256 });
  }
  const packet = { schema: 'btc-archived-auction-role-packet-v1', runId: run.runId, trialId: run.trialId, asOf, role, claims };
  return { status: 'validated-fixture' as const, claims, packetSha256: canonicalHash(packet),
    responseSha256: canonicalHash({ schema: 'btc-archived-auction-role-response-v1', role, claims }) };
}

function reproduceReceipt(ws: Workspace, run: RunIdentity, role: EvidenceRole, prior: RoleReceipt | null, pinned?: Pins) {
  const proposal = ws.artifact(run.runId, 'research-proposal');
  if (!proposal || (pinned && proposal.sha256 !== pinned.proposalSha256)) throw new Error('Role proposal differs from the expected artifact');
  const expected: { kind: ArtifactKind; sha256: string }[] = [{ kind: proposal.kind, sha256: proposal.sha256 }];
  let asOf = proposal.publishedAt, trialEvaluationSha256: string | null = null;
  if (role === 'reviewer') {
    const result = ws.artifact(run.runId, 'backtest-result');
    if (!result || (pinned && result.sha256 !== pinned.backtestSha256)) throw new Error('Role result differs from the expected artifact');
    const seal = verifiedFixtureSeal(ws, run, result.sha256);
    asOf = new Date(Math.max(Date.parse(proposal.publishedAt), Date.parse(result.publishedAt), Date.parse(seal.recordedAt))).toISOString();
    trialEvaluationSha256 = seal.evaluationHash;
    expected.push({ kind: result.kind, sha256: result.sha256 });
  }
  const input = validateHypothesis(ws.run(run.name)?.input);
  const auction = isAuctionFixture(input);
  const evaluation = auction ? auctionRoleEvidence(ws, run, input, role, proposal.sha256, asOf) : rehearseFixtureRole(ws, { runId: run.runId, asOf, expected }, run, role,
    prior === null ? undefined : () => ({ schema: FIXTURE_ROLE_RESPONSE_SCHEMA, role, claims: (prior.body as { claims?: unknown })?.claims }));
  if (evaluation.status !== 'validated-fixture') throw new Error(`Evidence role ${role} did not validate: ${evaluation.status}`);
  // Keep pre-existing v1 receipts reproducible; they cannot attest to this new check.
  const legacy = (prior?.body as { schema?: string } | undefined)?.schema === 'algory-workbench-role-receipt-v1';
  const signedApproval = role === 'reviewer' && ws.sentinel.approvalKey && !legacy ? reviewerApproval(ws, run) : undefined;
  const body = {
    schema: auction ? 'btc-archived-auction-role-receipt-v1' : signedApproval ? 'algory-workbench-role-receipt-v2' : 'algory-workbench-role-receipt-v1',
    ...(signedApproval ? { signedApproval } : {}), role, runId: run.runId, trialId: run.trialId, inputSha256: run.inputSha256,
    status: evaluation.status, provider: 'deterministic-fixture-v1', synthetic: true, approval: false,
    asOf, sourceArtifacts: expected, trialEvaluationSha256,
    packetSha256: evaluation.packetSha256, responseSha256: evaluation.responseSha256, claims: evaluation.claims,
  } as const;
  if (prior && prior.sha256 !== canonicalHash(body)) throw new Error(`Evidence role ${role} receipt differs from its artifacts, trial or replay`);
  return body;
}

export function completeRoleEvidence(ws: Workspace, run: RunIdentity, role: EvidenceRole, pins: Pins) {
  const prior = ws.roleReceipt(run.runId, role), body = reproduceReceipt(ws, run, role, prior, pins);
  return prior ?? ws.publishRoleReceipt(run.runId, role, body);
}

export function verifyRoleEvidence(ws: Workspace, run: RunIdentity, role: EvidenceRole) {
  const receipt = ws.roleReceipt(run.runId, role);
  if (!receipt) return null;
  const body = reproduceReceipt(ws, run, role, receipt);
  return { sha256: receipt.sha256, claims: body.claims.length, asOf: body.asOf, body };
}
