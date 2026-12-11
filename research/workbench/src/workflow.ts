/** Researcher -> Backtest Worker -> Independent Reviewer as a LangGraph StateGraph
 *  (docs/AGENT_WORKBENCH.md). Durable truth lives in the workspace stores, not in the graph:
 *  every node is idempotent against them, so a resumed node after any crash reaches the same
 *  registry group, the same artifacts and the same terminal, or fails closed on a conflict.
 *  Checkpoints (SqliteSaver, durability 'sync') decide where to resume and are cross-checked
 *  against the stores on every resume and after every run. */
import { engineIdentity, type TrialAdmission, type TrialGroup } from '../../../src/research-trials';
import { backtestStub, researcherStub, reviewerStub, syntheticSeries, stubRule, STUB_STRATEGY_ID, type ResearchProposal, type BacktestResult, type ReviewCheck } from './agents';
import { auctionProposal, auctionResult, isAuctionFixture, verifyAuctionResult } from './archived-auction-fixture';
import { validateHypothesis, type SyntheticHypothesis } from './hypothesis';
import { canonicalHash, canonicalJson, deterministicUuid, sha256 } from './ids';
import { REPO_ROOT, WORKBENCH_ENTRY, Workspace, checkCheckpointDb, type ArtifactKind } from './workspace';
import { disableTracing, openSqliteSaver, requirePinned } from './checkpointer';
import { isSelf } from './process-identity';
import { JobStore, jobHost } from './job-store';
import { reportFor } from './report';
import { completeRoleEvidence, verifyRoleEvidence, type RunIdentity } from './role-workflow';

export { reportFor, type RunReport } from './report';

export const WORKBENCH_LANE = 'research-lab' as const;
export const ENGINE_ENTRIES = Object.freeze(['research/workbench/src/agents.ts']);
export type CrashPoint = 'after-proposal-artifact' | 'after-researcher-evidence' | 'after-admission' | 'after-backtest-artifact' |
  'after-terminal' | 'after-reviewer-evidence' | 'after-review-artifact';
/** Test seams only: `at` may stop the process (or throw WorkbenchAbort) at a point; never skip work. */
export type WorkbenchHooks = { at?: (point: CrashPoint) => void | Promise<void> };
export type WorkbenchOptions = { checkpointer?: { saver: any; label: 'injected-test' }; hooks?: WorkbenchHooks };
/** Thrown by test hooks to simulate an abort in-process: nothing is recorded as failed. */
export class WorkbenchAbort extends Error {}

// Reserve the fixture namespace: malformed or unsigned auction requests must never silently run the stub.
export function assertAuctionRequest(hypothesis: SyntheticHypothesis, signed: boolean, maxAttempts?: number) {
  if (!isAuctionFixture(hypothesis)) return;
  const inputIds = hypothesis.references.slice(0, -3).map(ref => ref.id);
  const expected = ['fixture:auction-spec', 'fixture:auction-source', 'fixture:auction-bars'];
  if (!signed || maxAttempts !== 1 || inputIds.length !== expected.length || !expected.every(id => inputIds.includes(id)))
    throw new Error('Archived auction execution requires the exact signed references and a single-attempt approved job');
}

export const runIdFor = (workspaceId: string, name: string) => deterministicUuid('algory-workbench-run-v1', { workspaceId, name });
export const trialIdFor = (runId: string, inputSha256: string) => deterministicUuid('algory-workbench-trial-v1', { runId, inputSha256 });
const artifactRef = (runId: string, kind: ArtifactKind) => `workbench:${runId}/${kind}`;
/** Candidate artifact identity: the exact source text of the stub generator and rule. */
export const agentsSourceHash = () => sha256(`${String(syntheticSeries)}\n${String(stubRule)}`);

type State = { runId: string; trialId: string; inputSha256: string; hypothesis: SyntheticHypothesis; proposalSha256: string | null; backtestSha256: string | null; reviewSha256: string | null; verdict: string | null };

async function loadGraph(ws: Workspace, run: RunIdentity, hypothesis: SyntheticHypothesis, hooks: WorkbenchHooks) {
  disableTracing();
  const auction = isAuctionFixture(hypothesis);
  const evidenceRoles = ws.evidenceRolesEnabled(run.runId);
  const { Annotation, StateGraph, START, END } = await import('@langchain/langgraph');
  const last = <T>(fallback: T) => Annotation<T>({ reducer: (_a: T, b: T) => b, default: () => fallback });
  const StateAnnotation = Annotation.Root({
    runId: last<string>(''), trialId: last<string>(''), inputSha256: last<string>(''), hypothesis: last<SyntheticHypothesis | null>(null),
    proposalSha256: last<string | null>(null), backtestSha256: last<string | null>(null), reviewSha256: last<string | null>(null), verdict: last<string | null>(null),
    researcherEvidenceSha256: last<string | null>(null), reviewerEvidenceSha256: last<string | null>(null),
  });
  const at = async (point: CrashPoint) => { await hooks.at?.(point); };
  const guard = (state: any) => {
    if (state.runId !== run.runId || state.trialId !== run.trialId || state.inputSha256 !== run.inputSha256 || canonicalHash(state.hypothesis) !== run.inputSha256)
      throw new Error('Graph state does not match the immutable run record; refusing to continue');
  };

  const researcher = async (state: any) => {
    guard(state);
    const proposal = auction ? await auctionProposal(ws, hypothesis) : researcherStub(hypothesis, run.inputSha256);
    const artifact = ws.publish(run.runId, 'research-proposal', proposal);
    await at('after-proposal-artifact');
    const receipt = evidenceRoles ? completeRoleEvidence(ws, run, 'researcher', { proposalSha256: artifact.sha256 }) : null;
    if (receipt) await at('after-researcher-evidence');
    return { proposalSha256: artifact.sha256, researcherEvidenceSha256: receipt?.sha256 ?? null };
  };

  const backtest = async (state: any) => {
    guard(state);
    const proposalArtifact = ws.artifact(run.runId, 'research-proposal');
    if (!proposalArtifact || proposalArtifact.sha256 !== state.proposalSha256) throw new Error('Research proposal artifact missing or differs from the checkpointed digest');
    checkRoleCheckpoint(ws, run, 'researcher', evidenceRoles, state.proposalSha256, state.researcherEvidenceSha256);
    // Prepare and register the exact candidate and inputs before evaluating any positions.
    let admission: TrialAdmission;
    let evaluate: () => unknown;
    if (auction) {
      const proposal = await auctionProposal(ws, hypothesis);
      if (canonicalHash(proposal) !== proposalArtifact.sha256) throw new Error('Archived rule proposal differs from the approved inputs');
      admission = auctionAdmission(run, hypothesis, proposal, proposalArtifact.sha256);
      evaluate = () => auctionResult(ws, hypothesis, run.trialId, proposalArtifact.sha256);
    } else {
      const proposal = proposalArtifact.body as ResearchProposal;
      const series = syntheticSeries(hypothesis), seriesSha256 = sha256(series.join('\n'));
      admission = admissionFor(run, hypothesis, proposal, proposalArtifact.sha256, seriesSha256, series.length);
      evaluate = () => backtestStub({ trialId: run.trialId, proposalSha256: proposalArtifact.sha256, proposal, series, seriesSha256 });
    }
    const group = ws.registry.admit(admission);
    await at('after-admission');
    if (group.status !== 'started') return { backtestSha256: alreadySealed(ws, run, group) };
    let artifactSha: string;
    try {
      const result = await evaluate();
      artifactSha = ws.publish(run.runId, 'backtest-result', result).sha256;
    } catch (error) {
      if (!(error instanceof WorkbenchAbort)) ws.registry.finish(run.trialId, { status: 'failed', error, errorKind: 'workbench-backtest-failed', recordedBy: 'workbench' });
      throw error;
    }
    await at('after-backtest-artifact');
    ws.registry.finish(run.trialId, { status: 'completed', outcome: 'synthetic-fixture', resultSha256: artifactSha, resultRef: artifactRef(run.runId, 'backtest-result'), recordedBy: 'workbench' });
    await at('after-terminal');
    return { backtestSha256: artifactSha };
  };

  const reviewer = async (state: any) => {
    guard(state);
    const { checks, evidence } = await independentFacts(ws, run, hypothesis);
    if (state.proposalSha256 !== evidence[0]?.sha256 || state.backtestSha256 !== evidence[1]?.sha256) checks.push({ check: 'checkpointed digests equal the stored artifacts', passed: false });
    else checks.push({ check: 'checkpointed digests equal the stored artifacts', passed: true });
    const receipt = evidenceRoles ? completeRoleEvidence(ws, run, 'reviewer', {
      proposalSha256: state.proposalSha256, backtestSha256: state.backtestSha256,
    }) : null;
    if (receipt) await at('after-reviewer-evidence');
    const review = ws.publish(run.runId, 'review', reviewerStub({ checks, evidence }));
    await at('after-review-artifact');
    return { reviewSha256: review.sha256, verdict: review.body.verdict, reviewerEvidenceSha256: receipt?.sha256 ?? null };
  };

  const graph = new StateGraph(StateAnnotation)
    .addNode('researcher', researcher).addNode('backtest', backtest).addNode('reviewer', reviewer)
    .addEdge(START, 'researcher').addEdge('researcher', 'backtest').addEdge('backtest', 'reviewer').addEdge('reviewer', END);
  return graph;
}

function admissionFor(run: { runId: string; trialId: string; inputSha256: string }, hypothesis: SyntheticHypothesis, proposal: ResearchProposal, proposalSha256: string, seriesSha256: string, bars: number): TrialAdmission {
  return {
    id: run.trialId, lane: WORKBENCH_LANE, kind: 'execution', entry: WORKBENCH_ENTRY,
    candidates: [{ strategyId: STUB_STRATEGY_ID, params: proposal.candidate.params, artifactHash: agentsSourceHash() }],
    inputs: [{ role: 'synthetic-series', ref: `generated:${hypothesis.name}:seed-${hypothesis.seed}`, sha256: seriesSha256, count: bars },
      { role: 'research-proposal', ref: artifactRef(run.runId, 'research-proposal'), sha256: proposalSha256 },
      ...hypothesis.references.map(r => ({ role: 'reference', ref: `reference:${r.id}`, sha256: r.sha256 }))],
    membership: { mode: 'single' },
    config: { workbench: 'algory-agent-workbench-v1', synthetic: true, runId: run.runId, hypothesis: hypothesis.name, seed: hypothesis.seed, bars, rule: hypothesis.rule },
    inputDigest: canonicalHash({ hypothesis: run.inputSha256, proposal: proposalSha256, series: seriesSha256 }),
    engine: engineIdentity(REPO_ROOT, [...ENGINE_ENTRIES], { workbench: 'algory-agent-workbench-v1' }),
  };
}

function auctionAdmission(run: RunIdentity, hypothesis: SyntheticHypothesis,
    proposal: Awaited<ReturnType<typeof auctionProposal>>, proposalSha256: string): TrialAdmission {
  const { candidate, sourceSha256, barsSha256 } = proposal;
  const bars = hypothesis.bars;
  return {
    id: run.trialId, lane: WORKBENCH_LANE, kind: 'execution', entry: WORKBENCH_ENTRY,
    candidates: [{ ...candidate, artifactHash: sourceSha256 }],
    inputs: [{ role: 'synthetic-bars', ref: 'fixture:auction-bars', sha256: barsSha256, count: bars },
      { role: 'research-proposal', ref: artifactRef(run.runId, 'research-proposal'), sha256: proposalSha256 },
      ...hypothesis.references.map(r => ({ role: 'reference', ref: `reference:${r.id}`, sha256: r.sha256 }))],
    membership: { mode: 'single' },
    config: { workbench: 'algory-agent-workbench-v1', synthetic: true, developmentOnly: true, runId: run.runId,
      market: 'lighter-btc-1', rule: candidate.strategyId, bars },
    inputDigest: canonicalHash({ hypothesis: run.inputSha256, proposal: proposalSha256, sourceSha256, barsSha256 }),
    engine: engineIdentity(REPO_ROOT, ['research/workbench/src/archived-auction-fixture.ts'], { archivedSourceSha256: sourceSha256 }),
  };
}

/** A group terminal before this node ran: only an identical completed result may be reused. */
function alreadySealed(ws: Workspace, run: { runId: string; trialId: string }, group: TrialGroup): string {
  const artifact = ws.artifact(run.runId, 'backtest-result');
  if (group.status === 'completed' && artifact && group.terminal?.resultSha256 === artifact.sha256) return artifact.sha256;
  throw new Error(`Trial ${run.trialId} is already ${group.status}${artifact ? '' : ' without a stored result'}; this run cannot be completed. Start a new run name.`);
}

/** Reviewer facts re-derived from the stores and the registry, never from graph state. */
async function independentFacts(ws: Workspace, run: RunIdentity, hypothesis: SyntheticHypothesis) {
  const checks: ReviewCheck[] = [], add = (check: string, passed: boolean) => checks.push({ check, passed });
  const proposalArtifact = ws.artifact(run.runId, 'research-proposal'), resultArtifact = ws.artifact(run.runId, 'backtest-result');
  const proposal = proposalArtifact?.body as ResearchProposal | undefined, result = resultArtifact?.body as BacktestResult | undefined;
  add('proposal and backtest artifacts exist and pass digest checks', !!proposal && !!result);
  add('proposal is bound to the run input digest', proposal?.hypothesisSha256 === run.inputSha256);
  add('backtest result is bound to the proposal and trial', result?.proposalSha256 === proposalArtifact?.sha256 && result?.trialId === run.trialId);
  const auction = isAuctionFixture(hypothesis);
  const frozen = auction ? await auctionProposal(ws, hypothesis) : null;
  let seriesSha256: string;
  if (frozen) {
    seriesSha256 = frozen.barsSha256;
    add('proposal reproduces the signed archived rule and its inputs', canonicalHash(frozen) === proposalArtifact?.sha256);
    add('independent archived auction position verification passed', !!result &&
      verifyAuctionResult(ws, hypothesis, result));
  } else {
    const series = syntheticSeries(hypothesis);
    seriesSha256 = sha256(series.join('\n'));
    add('independently regenerated synthetic series matches', result?.seriesSha256 === seriesSha256 && result?.bars === series.length);
    add('independently recomputed stub metrics match', !!proposal && canonicalJson(result?.metrics) === canonicalJson(stubRule(series, proposal.candidate.params)));
  }
  let group: (TrialGroup & { candidates: any[]; inputs: any[] }) | null = null;
  try { group = ws.registry.get(run.trialId); } catch { group = null; }
  add('registry trial is completed with this result digest', group?.status === 'completed' && group.terminal?.resultSha256 === resultArtifact?.sha256);
  add('registry candidate and input list digests verify', !!group && ws.registry.verify(run.trialId));
  add('registry candidate equals the proposal candidate', !!group && !!proposal && group.candidates.length === 1 && group.candidates[0].strategyId === proposal.candidate.strategyId &&
    canonicalJson(group.candidates[0].params) === canonicalJson(proposal.candidate.params));
  if (frozen) {
    add('registry candidate binds the verified archived source', group?.candidates[0]?.artifactHash === frozen.sourceSha256);
  }
  add('registry inputs reference the proposal and series digests', !!group && group.inputs.some(i => i.role === 'research-proposal' && i.sha256 === proposalArtifact?.sha256) &&
    group.inputs.some(i => i.role === (auction ? 'synthetic-bars' : 'synthetic-series') && i.sha256 === seriesSha256));
  add('registry trial is a synthetic workbench execution on its own lane', !!group && group.lane === WORKBENCH_LANE && group.kind === 'execution' && (group.identity as any)?.config?.synthetic === true);
  const evidence = [
    { ref: artifactRef(run.runId, 'research-proposal'), sha256: proposalArtifact?.sha256 ?? '0'.repeat(64) },
    { ref: artifactRef(run.runId, 'backtest-result'), sha256: resultArtifact?.sha256 ?? '0'.repeat(64) },
    { ref: `registry:${run.trialId}`, sha256: group?.evaluationHash ?? '0'.repeat(64) },
  ];
  return { checks, evidence };
}

/** Run or resume a named run. Returns the report; throws only for usage/identity refusals. */
export async function runWorkbench(ws: Workspace, name: string, input: { hypothesis?: SyntheticHypothesis; jobId?: string } = {}, options: WorkbenchOptions = {}) {
  // Refuse before recording anything when the production checkpointer cannot be loaded.
  requirePinned(options.checkpointer ? ['@langchain/core', '@langchain/langgraph'] : ['@langchain/core', '@langchain/langgraph', '@langchain/langgraph-checkpoint-sqlite']);
  if (ws.sentinel.approvalKey) {
    if (!input.jobId) throw new Error('Approval-required workspace: use a signed job submission and job worker');
    const jobs = JobStore.open(ws, { readonly: true });
    try {
      if (!jobs) throw new Error('Approved job store is missing');
      const job = jobs.view(input.jobId);
      const request = jobs.request(input.jobId);
      assertAuctionRequest(request.hypothesis, !!request.approval, request.maxAttempts);
      if (!job || !['running', 'cancel-requested'].includes(job.state) || !job.worker || job.worker.host !== jobHost() || !isSelf(job.worker) || job.runName !== name ||
          !input.hypothesis || canonicalHash(request.hypothesis) !== canonicalHash(input.hypothesis))
        throw new Error('Job worker does not hold the approved request for this run');
    } finally { jobs?.close(); }
  }
  const existing = ws.run(name);
  if (!existing && !input.hypothesis) throw new Error(`Unknown run ${name}; start it with run --hypothesis <name>`);
  const hypothesis = validateHypothesis(existing ? existing.input : input.hypothesis);
  if (!ws.sentinel.approvalKey) assertAuctionRequest(hypothesis, false);
  if (existing && input.hypothesis && canonicalHash(validateHypothesis(input.hypothesis)) !== existing.inputSha256)
    throw new Error(`Run ${name} already exists with a different hypothesis; choose a new run name`);
  const inputSha256 = canonicalHash(hypothesis), runId = runIdFor(ws.id, name), trialId = trialIdFor(runId, inputSha256);
  // Immutable, idempotent run record (identity conflict fails closed), then the per-run lease.
  ws.ensureRun({ runId, name, inputSha256, input: hypothesis, trialId }, true);
  const lease = ws.acquireLease(runId);
  let saver: { saver: any; close: () => void } | null = null;
  let checkpoint: Record<string, unknown> = {}, failure: string | null = null;
  try {
    checkCheckpointDb(ws.checkpointPath, ws.id);
    saver = options.checkpointer ? { saver: options.checkpointer.saver, close: () => {} } : await openSqliteSaver(ws.checkpointPath);
    const kind = options.checkpointer ? options.checkpointer.label : 'sqlite-saver';
    const run = { runId, trialId, inputSha256, name };
    const app = (await loadGraph(ws, run, hypothesis, options.hooks ?? {})).compile({ checkpointer: saver.saver });
    const config = { configurable: { thread_id: runId }, durability: 'sync' as const };
    const before = await app.getState(config);
    const hasCheckpoint = !!before?.config?.configurable?.checkpoint_id;
    if (hasCheckpoint) crossCheck(ws, run, before.values);
    if (!hasCheckpoint) await app.invoke({ runId, trialId, inputSha256, hypothesis, proposalSha256: null, backtestSha256: null, reviewSha256: null, verdict: null } as any, config);
    else if (before.next.length) await app.invoke(null, config);
    const after = await app.getState(config);
    crossCheck(ws, run, after.values);
    const verified = await verifyCheckpoint(ws, run, after, options.checkpointer ? null : ws.checkpointPath);
    checkpoint = { kind, durability: 'sync', resumedFromCheckpoint: hasCheckpoint, verified, latestCheckpointId: after?.config?.configurable?.checkpoint_id ?? null };
    if (!verified) throw new Error('Synchronous checkpoint recovery could not be verified from a fresh connection; refusing to report success');
  } catch (error) {
    if (error instanceof WorkbenchAbort) throw error;
    failure = (error as Error).message;
  } finally {
    saver?.close();
    ws.releaseLease(runId, lease.token);
  }
  return reportFor(ws, name, { resumed: !!existing, leaseTakenOverFrom: lease.takenOverFrom, checkpoint, ...(failure === null ? {} : { error: failure }) });
}

/** Every digest a checkpoint carries must exist, unchanged, in the artifact store. */
function crossCheck(ws: Workspace, run: RunIdentity, values: any) {
  if (values?.runId !== run.runId || values?.trialId !== run.trialId || values?.inputSha256 !== run.inputSha256) throw new Error('Checkpoint belongs to a different run identity');
  for (const [field, kind] of [['proposalSha256', 'research-proposal'], ['backtestSha256', 'backtest-result'], ['reviewSha256', 'review']] as const) {
    if (values[field] === null || values[field] === undefined) continue;
    const artifact = ws.artifact(run.runId, kind);
    if (!artifact || artifact.sha256 !== values[field]) throw new Error(`Checkpoint references ${kind} ${String(values[field]).slice(0, 12)} that is missing or different in the artifact store`);
  }
  const enabled = ws.evidenceRolesEnabled(run.runId);
  checkRoleCheckpoint(ws, run, 'researcher', enabled, values.proposalSha256, values.researcherEvidenceSha256);
  checkRoleCheckpoint(ws, run, 'reviewer', enabled, values.reviewSha256, values.reviewerEvidenceSha256);
}

function checkRoleCheckpoint(ws: Workspace, run: RunIdentity,
  role: 'researcher' | 'reviewer', enabled: boolean, stageSha256: unknown, roleSha256: unknown) {
  if (!enabled || !stageSha256) {
    if (roleSha256 != null) throw new Error(`Checkpoint references an unexpected ${role} evidence role receipt`);
    return;
  }
  if (typeof roleSha256 !== 'string' || verifyRoleEvidence(ws, run, role)?.sha256 !== roleSha256) {
    throw new Error(`Checkpoint references a missing or different ${role} evidence role receipt`);
  }
}

/** The final state must be readable back: in-graph, and for SqliteSaver through a NEW connection. */
async function verifyCheckpoint(ws: Workspace, run: RunIdentity, state: any, sqlitePath: string | null): Promise<boolean> {
  const review = ws.artifact(run.runId, 'review');
  if (!review || state?.values?.reviewSha256 !== review.sha256 || state.next?.length) return false;
  if (!sqlitePath) return true;
  const fresh = await openSqliteSaver(sqlitePath);
  try {
    const tuple = await fresh.saver.getTuple({ configurable: { thread_id: run.runId } });
    const channels = tuple?.checkpoint?.channel_values;
    if (channels?.reviewSha256 !== review.sha256 || tuple.config?.configurable?.checkpoint_id !== state.config?.configurable?.checkpoint_id ||
        (channels.researcherEvidenceSha256 ?? null) !== (state.values.researcherEvidenceSha256 ?? null) ||
        (channels.reviewerEvidenceSha256 ?? null) !== (state.values.reviewerEvidenceSha256 ?? null)) return false;
    crossCheck(ws, run, channels);
    return true;
  } finally { fresh.close(); }
}
