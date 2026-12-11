/** Durable synthetic job controls for the Agent Workbench (docs/AGENT_WORKBENCH_JOBS.md).
 *
 *  A job is an immutable, deduplicated request to run one named synthetic workbench run, plus an
 *  append-only event log whose last event is the job state. Jobs live in `jobs.sqlite`, a new
 *  sibling store inside the workspace directory, bound to the workspace UUID. Execution reuses the
 *  existing workflow unchanged: run leases, registry admission, artifact digests and checkpoints.
 *
 *  Cancellation is COOPERATIVE. A running job is marked `cancel-requested`; its worker stops at the
 *  next safe boundary and records `cancelled` with that boundary. Boundaries sit only where the
 *  durable state is coherent; a cancel requested after the last boundary is reported as too late.
 *  Nothing here claims instant cancellation, and nothing grants trading, risk or release authority. */
import { approvalReferences } from './job-approval';
import { holderLiveness, isSelf, selfStart } from './process-identity';
import { HYPOTHESIS_LIMITS, buildHypothesis, type SyntheticReference } from './hypothesis';
import { HEX64, UUID, canonicalHash } from './ids';
import { NAME, Workspace, immediate } from './workspace';
import { BOUNDED_JOB_REQUEST_VERSION, JOB_LIMITS, JOB_REQUEST_VERSION, JobStore, jobHost, jobIdFor, jobIsLive, type JobRequest, type JobState, type JobView, type JobWorker } from './job-store';
import { requirePinned } from './checkpointer';
import { isAuctionFixture } from './archived-auction-fixture';
import { assertAuctionRequest, WorkbenchAbort, reportFor, runIdFor, runWorkbench, trialIdFor, type CrashPoint, type WorkbenchOptions } from './workflow';
import { verifyRoleEvidence } from './role-workflow';

export { JOBS_FILE, JOBS_SCHEMA, JOB_LIMITS, JOB_REQUEST_VERSION, JOB_STATES, JOB_TRANSITIONS, TERMINAL_JOB_STATES, JobStore, isTerminalJobState, jobIdFor, jobIsLive } from './job-store';
export type { JobEvent, JobRequest, JobState, JobView, JobWorker } from './job-store';

/** `cancel-requested` modes. cooperative: a live worker holds the job and stops at its next safe
 *  boundary. finalize: no worker holds the job; the recorded canceller (or, if it died, reconcile or
 *  a repeated cancel) seals any open trial under the run lease and records `cancelled`. */
export type CancelMode = 'cooperative' | 'finalize';
/** Job-level test seams, in addition to the workflow's CrashPoint seams. */
export type JobHookPoint = 'after-job-claim' | 'cancel-after-intent' | 'cancel-after-seal' | 'after-run' | 'before-cancel-finalize';
/** Safe cancellation boundaries. Deliberately NOT between result publication and its terminal
 *  record ('after-backtest-artifact'), and not after the review ('after-review-artifact'). */
export const CANCEL_BOUNDARIES = Object.freeze(['before-start', 'after-proposal-artifact', 'after-admission', 'after-terminal'] as const);
export type CancelBoundary = typeof CANCEL_BOUNDARIES[number] | 'queued' | 'after-failure' | 'after-interruption' | 'worker-exited';
const bounded = (value: unknown, max = 300) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max);

// ---- Typed bounded commands -------------------------------------------------------------------
export type JobCommand =
  | { type: 'submit'; run: string; hypothesis: string; seed?: number; bars?: number; maxAttempts?: number; references?: SyntheticReference[]; approval?: unknown }
  | { type: 'status'; jobId: string }
  | { type: 'list'; limit?: number }
  | { type: 'cancel'; jobId: string; reason?: string }
  | { type: 'retry'; jobId: string }
  | { type: 'work'; jobId?: string; maxJobs?: number }
  | { type: 'reconcile' };
const COMMAND_FIELDS: Record<JobCommand['type'], { required: string[]; optional: string[] }> = {
  submit: { required: ['run', 'hypothesis'], optional: ['seed', 'bars', 'maxAttempts', 'references', 'approval'] }, status: { required: ['jobId'], optional: [] },
  list: { required: [], optional: ['limit'] }, cancel: { required: ['jobId'], optional: ['reason'] }, retry: { required: ['jobId'], optional: [] },
  work: { required: [], optional: ['jobId', 'maxJobs'] }, reconcile: { required: [], optional: [] },
};
/** Strict parser for programmatic callers (one JSON object; unknown fields refused). */
export function parseJobCommand(raw: unknown): JobCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Job command must be an object');
  const c = raw as Record<string, any>;
  if (typeof c.type !== 'string' || !Object.hasOwn(COMMAND_FIELDS, c.type)) throw new Error(`Unknown job command type; expected ${Object.keys(COMMAND_FIELDS).join(' | ')}`);
  const spec = COMMAND_FIELDS[c.type as JobCommand['type']];
  for (const key of Object.keys(c)) if (key !== 'type' && !spec.required.includes(key) && !spec.optional.includes(key)) throw new Error(`Unknown field ${bounded(key, 40)} for ${c.type}`);
  for (const key of spec.required) if (c[key] === undefined) throw new Error(`Missing field ${key} for ${c.type}`);
  const int = (key: string, min: number, max: number) => { if (c[key] !== undefined && (!Number.isSafeInteger(c[key]) || c[key] < min || c[key] > max)) throw new Error(`${key} must be an integer ${min}..${max}`); };
  if (c.jobId !== undefined && (typeof c.jobId !== 'string' || !UUID.test(c.jobId))) throw new Error('jobId must be a job UUID');
  if (c.run !== undefined && (typeof c.run !== 'string' || !NAME.test(c.run))) throw new Error('run must match ^[a-z0-9][a-z0-9-]{0,47}$');
  if (c.hypothesis !== undefined && (typeof c.hypothesis !== 'string' || c.hypothesis.length > 60)) throw new Error('hypothesis must be a catalog name');
  if (c.reason !== undefined && (typeof c.reason !== 'string' || c.reason.length > JOB_LIMITS.reason || /[\u0000-\u001f\u007f]/.test(c.reason))) throw new Error(`reason must be printable text of at most ${JOB_LIMITS.reason} characters`);
  int('seed', 0, HYPOTHESIS_LIMITS.maxSeed); int('bars', HYPOTHESIS_LIMITS.minBars, HYPOTHESIS_LIMITS.maxBars); int('limit', 1, JOB_LIMITS.listMax); int('maxJobs', 1, JOB_LIMITS.workMax);
  int('maxAttempts', 1, Number.MAX_SAFE_INTEGER);
  if (c.references !== undefined && (!Array.isArray(c.references) || c.references.length > HYPOTHESIS_LIMITS.maxReferences)) throw new Error('references must be an array of at most 10 {id, sha256}');
  if (c.references?.some((r: any) => !r || typeof r !== 'object' || Object.keys(r).length !== 2 || typeof r.id !== 'string' || typeof r.sha256 !== 'string' || !HEX64.test(r.sha256))) throw new Error('Each reference must be {id, sha256}');
  return JSON.parse(JSON.stringify(c)) as JobCommand;
}

// ---- Execution ---------------------------------------------------------------------------------
/** Test seams only: `at` may hold or crash at a workflow or job point; `checkpointer` injects a test saver. */
export type JobExecutionOptions = { checkpointer?: WorkbenchOptions['checkpointer']; hooks?: { at?: (point: CrashPoint | JobHookPoint) => void | Promise<void> } };
const isCancelBoundary = (p: string) => (CANCEL_BOUNDARIES as readonly string[]).includes(p);
const at = async (options: JobExecutionOptions, point: CrashPoint | JobHookPoint) => { await options.hooks?.at?.(point); };
const heldByLiveWorker = (error: unknown) => /held by another worker/.test((error as Error)?.message ?? '');

function runForRequest(ws: Workspace, request: JobRequest) {
  const run = ws.run(request.run);
  if (!run) return null;
  const inputSha256 = canonicalHash(request.hypothesis);
  const runId = runIdFor(ws.id, request.run);
  if (run.runId !== runId || run.inputSha256 !== inputSha256 || run.trialId !== trialIdFor(runId, inputSha256) ||
      canonicalHash(run.input) !== inputSha256) throw new Error(`Run ${request.run} does not match the immutable job request`);
  return run;
}

/** Durable phase of a job's run, from the stores in workflow write order:
 *  run record -> proposal artifact -> registry admission (started) -> result artifact ->
 *  registry terminal -> review artifact. `complete` is true only for genuinely completed workflow
 *  evidence: a passing review whose evidence digests bind the current proposal, the current result
 *  and the registry group, and a completed, list-verified trial sealed with that result digest.
 *  Digest-check failures throw (tampered store); callers must not treat them as completion. */
export function runEvidence(ws: Workspace, request: JobRequest) {
  const run = runForRequest(ws, request);
  if (!run) return { phase: 'not-started', complete: false, trialStatus: 'not-admitted' };
  const proposal = ws.artifact(run.runId, 'research-proposal'), result = ws.artifact(run.runId, 'backtest-result'), review = ws.artifact(run.runId, 'review');
  let group: ReturnType<Workspace['registry']['get']> | null = null;
  try { group = ws.registry.get(run.trialId); } catch (error) { if (!/Unknown trial/.test((error as Error).message)) throw error; }
  const phase = !proposal ? 'run-recorded' : !group ? 'proposal' : group.status === 'started' ? (result ? 'result-published-unsealed' : 'admitted')
    : group.status === 'completed' ? (review ? 'reviewed' : 'scored') : `trial-${group.status}`;
  const evidence = Array.isArray(review?.body?.evidence) ? review!.body.evidence as { ref: string; sha256: string }[] : [];
  const reviewed = !!(review && proposal && result && group && group.status === 'completed' && group.terminal?.resultSha256 === result.sha256 &&
    proposal.body?.hypothesisSha256 === run.inputSha256 && result.body?.trialId === run.trialId && result.body?.proposalSha256 === proposal.sha256 && ws.registry.verify(run.trialId) &&
    review.body?.kind === 'review' && review.body.verdict === 'fixture-consistent' && review.body.approval === false &&
    Array.isArray(review.body.checks) && review.body.checks.length > 0 && review.body.checks.every((c: any) => c?.passed === true) &&
    evidence.length === 3 && evidence[0]?.ref === `workbench:${run.runId}/research-proposal` && evidence[0]?.sha256 === proposal.sha256 &&
    evidence[1]?.ref === `workbench:${run.runId}/backtest-result` && evidence[1]?.sha256 === result.sha256 &&
    evidence[2]?.ref === `registry:${run.trialId}` && evidence[2]?.sha256 === group.evaluationHash);
  let complete = reviewed;
  if (isAuctionFixture(request.hypothesis) && !ws.evidenceRolesEnabled(run.runId)) complete = false;
  if (reviewed && ws.evidenceRolesEnabled(run.runId)) {
    try { complete = !!verifyRoleEvidence(ws, run, 'researcher') && !!verifyRoleEvidence(ws, run, 'reviewer'); }
    catch { complete = false; }
  }
  return { phase: reviewed && !complete ? 'review-evidence-invalid' : phase, complete, trialStatus: group?.status ?? 'not-admitted' };
}

/** Seal an admitted-but-unfinished trial as cancelled, under the run lease. Never touches a live
 *  run: a live lease holder makes acquireLease throw and the caller leaves the cancellation pending. */
function sealCancelledTrial(ws: Workspace, request: JobRequest, boundary: CancelBoundary) {
  const run = runForRequest(ws, request);
  if (!run) return { trialStatus: 'not-admitted', sealed: false };
  let group;
  try { group = ws.registry.get(run.trialId); }
  catch (error) {
    if (!/Unknown trial/.test((error as Error).message)) throw error;
    return { trialStatus: 'not-admitted', sealed: false };
  }
  if (group.status !== 'started') return { trialStatus: group.status, sealed: false };
  const lease = ws.acquireLease(run.runId); // refuses a live holder: nobody else may be writing this run
  try {
    // Re-read under the lease: a run that finished in between keeps its own terminal.
    const current = ws.registry.get(run.trialId);
    if (current.status !== 'started') return { trialStatus: current.status, sealed: false };
    ws.registry.finish(run.trialId, { status: 'cancelled', recordedBy: 'workbench-jobs', note: `Job cancelled at ${boundary}; admitted attempt stopped before its result was sealed.` });
    return { trialStatus: 'cancelled', sealed: true };
  } finally { ws.releaseLease(run.runId, lease.token); }
}
function runSummary(ws: Workspace, request: JobRequest) {
  if (!runForRequest(ws, request)) return { runStatus: 'not-started', trialStatus: 'not-admitted', artifacts: [] as { kind: string; sha256: string }[] };
  const r = reportFor(ws, request.run);
  return { runStatus: r.status, trialId: r.run.trialId, trialStatus: r.registry?.status ?? 'not-admitted', artifacts: r.artifacts.map(a => ({ kind: a.kind, sha256: a.sha256 })),
    reviewVerdict: r.review?.verdict ?? null };
}
/** Is a live holder (another worker or a direct CLI run) holding the run lease right now? */
function liveRunHolder(ws: Workspace, request: JobRequest) {
  const holder = ws.leaseHolder(runIdFor(ws.id, request.run));
  if (!holder) return null;
  // Fail closed: another host, this very process, a live holder or an undeterminable one all hold the run.
  return holder.host !== jobHost() || isSelf(holder) || ['alive', 'unknown'].includes(holderLiveness(holder)) ? holder : null;
}
const lastIntent = (view: JobView) => view.state === 'cancel-requested' ? (view.events.at(-1)!.detail as { mode?: CancelMode; fromState?: JobState; reason?: string }) : null;

/** Second half of a cancellation: idempotent, safe to repeat by the canceller, a later cancel or
 *  reconcile. It seals an admitted open trial (skipped if a live run holds the lease: then the
 *  intent stays recorded and `pending` is returned) and appends `cancelled` from the intent.
 *  A run that is already genuinely complete is still recorded as cancelled-by-intent, but the
 *  outcome says so (`runAlreadyComplete`) instead of claiming nothing was scored. */
export async function finalizeCancellation(ws: Workspace, jobs: JobStore, jobId: string, boundary: CancelBoundary, options: JobExecutionOptions = {}, extra: Record<string, unknown> = {}) {
  const view = jobs.view(jobId)!;
  if (view.state === 'cancelled') return { state: 'cancelled' as const, pending: false as const, job: view };
  if (view.state !== 'cancel-requested') throw new Error(`Job ${jobId} has no recorded cancellation intent (state ${view.state})`);
  const request = jobs.request(jobId), intent = lastIntent(view)!;
  const pending = { state: 'cancel-requested' as const, pending: true as const, job: view, note: 'Cancellation intent recorded; the run is held by a live process, so finalization waits (repeat cancel or reconcile later). That run was not stopped.' };
  if (liveRunHolder(ws, request)) return pending;
  const evidence = runEvidence(ws, request);
  let sealed;
  try { sealed = sealCancelledTrial(ws, request, boundary); }
  catch (error) {
    if (!heldByLiveWorker(error)) throw error;
    return pending;
  }
  await at(options, 'cancel-after-seal');
  try {
    jobs.transition(jobId, 'cancelled', { boundary, mode: intent.mode ?? 'cooperative', reason: intent.reason ?? null, durablePhase: evidence.phase, ...sealed,
      ...(evidence.complete ? { runAlreadyComplete: true, note: 'The run was already genuinely complete when the cancellation was finalized.' } : {}), ...extra, ...runSummary(ws, request) },
      { from: ['cancel-requested'], expectedSeq: view.events.at(-1)!.seq });
  } catch (error) { if (!/refusing the transition/.test((error as Error).message)) throw error; } // a concurrent finalizer won
  const after = jobs.view(jobId)!;
  if (after.state === 'cancel-requested') return { ...pending, job: after };
  return { state: after.state, pending: false as const, job: after };
}

/** Settle jobs whose recorded worker (or canceller) is a dead process on this host, from durable
 *  evidence only:
 *  - genuinely complete run -> `succeeded` (recoveredBy reconcile; `lateCancel` if a cooperative
 *    cancel was pending, because the run passed its last safe boundary and finished);
 *  - otherwise running -> `interrupted`; cooperative cancel-requested -> `cancelled` (worker-exited);
 *  - finalize-mode intent -> finish the cancellation (also when the canceller is this process). */
export async function reconcileJobs(ws: Workspace, jobs: JobStore, options: JobExecutionOptions = {}) {
  const out = { succeeded: [] as string[], interrupted: [] as string[], cancelled: [] as string[], pending: [] as string[], skippedLive: [] as string[], skippedOtherHost: [] as string[], skippedUnknown: [] as string[], errors: [] as { jobId: string; error: string }[] };
  for (const jobId of jobs.active()) {
    try {
      const view = jobs.view(jobId)!, intent = lastIntent(view);
      if (view.effectiveState === 'worker-on-other-host') { out.skippedOtherHost.push(jobId); continue; }
      if (view.effectiveState === 'worker-liveness-unknown') { out.skippedUnknown.push(jobId); continue; }
      const finalizerHere = intent?.mode === 'finalize' && !!view.worker && isSelf(view.worker);
      if (view.effectiveState !== 'interrupted-unreconciled' && !finalizerHere) { out.skippedLive.push(jobId); continue; }
      const request = jobs.request(jobId);
      if (intent?.mode === 'finalize') {
        const r = await finalizeCancellation(ws, jobs, jobId, boundaryFor(intent.fromState), options, { finalizedBy: 'reconcile', deadCanceller: finalizerHere ? null : view.worker });
        (r.pending ? out.pending : out.cancelled).push(jobId); continue;
      }
      const evidence = runEvidence(ws, request);
      const expected = { from: [view.state], expectedSeq: view.events.at(-1)!.seq };
      if (evidence.complete) {
        jobs.transition(jobId, 'succeeded', { recoveredBy: 'reconcile', deadWorker: view.worker, durablePhase: evidence.phase, ...runSummary(ws, request),
          ...(view.state === 'cancel-requested' ? { lateCancel: true, note: 'Cancellation was requested, but the run passed its last safe boundary and completed before the worker exited.' } : {}) }, expected);
        out.succeeded.push(jobId);
      } else if (view.state === 'cancel-requested') {
        const r = await finalizeCancellation(ws, jobs, jobId, 'worker-exited', options, { deadWorker: view.worker });
        (r.pending ? out.pending : out.cancelled).push(jobId);
      } else {
        jobs.transition(jobId, 'interrupted', { deadWorker: view.worker, durablePhase: evidence.phase, ...runSummary(ws, request), note: 'Worker exited before the run completed; retry resumes the same deterministic run.' }, expected);
        out.interrupted.push(jobId);
      }
    } catch (error) {
      if (/refusing the transition/.test((error as Error).message)) continue; // settled concurrently
      out.errors.push({ jobId, error: bounded((error as Error).message) }); // e.g. tampered store: never treated as completion
    }
  }
  return out;
}
const boundaryFor = (from: JobState | undefined): CancelBoundary => from === 'failed' ? 'after-failure' : from === 'interrupted' ? 'after-interruption' : 'queued';

/** Cancel. Step 1 is ONE compare-and-append in the job store that decides against concurrent
 *  claims and retries: a running job (live worker) gets a cooperative intent; a queued, failed or
 *  interrupted job gets a finalize intent naming this process. Step 2 (finalize intents only)
 *  seals and records `cancelled`; if this process dies in between, the recorded intent is
 *  finished by reconcile or a repeated cancel. Nothing is sealed before the intent is durable. */
export async function cancelJob(ws: Workspace, jobs: JobStore, jobId: string, reason = 'operator request', options: JobExecutionOptions = {}, depth = 0): Promise<{ job: JobView; changed: boolean; note?: string }> {
  if (depth > 3) throw new Error('Job state kept changing during cancel; retry the cancel');
  const canceller: JobWorker = { token: crypto.randomUUID(), host: jobHost(), pid: process.pid, ...(selfStart() ? { start: selfStart()! } : {}) };
  const before = jobs.view(jobId);
  if (!before) throw new Error('Unknown job');
  if (before.state === 'succeeded') throw new Error('Job already succeeded; a finished job cannot be cancelled');
  if (before.state === 'cancelled') return { job: before, changed: false, note: 'Already cancelled.' };
  if (before.state === 'cancel-requested') {
    const intent = lastIntent(before)!;
    if (intent.mode === 'finalize' && !['worker-on-other-host', 'worker-liveness-unknown'].includes(before.effectiveState) && (!jobIsLive(before) || (!!before.worker && isSelf(before.worker)))) {
      const r = await finalizeCancellation(ws, jobs, jobId, boundaryFor(intent.fromState), options, { finalizedBy: 'repeated-cancel' });
      return { job: r.job, changed: r.state === 'cancelled', note: r.pending ? r.note : 'Recorded cancellation intent finalized.' };
    }
    return { job: before, changed: false, note: intent.mode === 'finalize' ? `Cancellation is being finalized by pid ${before.worker?.pid}.` : 'Cancellation already requested; the worker stops at its next safe boundary.' };
  }
  if (before.state === 'running' && before.effectiveState === 'interrupted-unreconciled') throw new Error('Job worker has exited; run reconcile first, then cancel');
  if (before.state !== 'running') {
    const holder = liveRunHolder(ws, jobs.request(jobId));
    if (holder) throw new Error(`Run ${before.runName} is held by a live worker outside this job (pid ${holder.pid}); cancel refused, nothing changed`);
  }
  // The atomic decision: whatever the state is NOW, under the write lock.
  const text = bounded(reason, JOB_LIMITS.reason);
  const intent = immediate(jobs.db, () => {
    const now = jobs.view(jobId)!;
    if (now.state === 'running') return { mode: 'cooperative' as const, event: jobs.transition(jobId, 'cancel-requested', { mode: 'cooperative', worker: now.worker, reason: text, fromState: 'running' }, { from: ['running'] }) };
    if (now.state === 'queued' || now.state === 'failed' || now.state === 'interrupted')
      return { mode: 'finalize' as const, fromState: now.state, event: jobs.transition(jobId, 'cancel-requested', { mode: 'finalize', worker: canceller, reason: text, fromState: now.state }, { from: [now.state] }) };
    return { mode: null, state: now.state };
  });
  if (!intent.mode) return cancelJob(ws, jobs, jobId, reason, options, depth + 1); // state moved before the lock (claimed, settled): decide again
  if (intent.mode === 'cooperative') return { job: jobs.view(jobId)!, changed: true, note: `Cancellation requested. The worker stops at its next safe boundary (${CANCEL_BOUNDARIES.slice(1).join(', ')}); work already sealed stays sealed.` };
  await at(options, 'cancel-after-intent');
  const r = await finalizeCancellation(ws, jobs, jobId, boundaryFor(intent.fromState), options);
  return { job: r.job, changed: true, note: r.pending ? r.note : `Cancelled at ${boundaryFor(intent.fromState)}.` };
}

export function retryJob(jobs: JobStore, jobId: string) {
  const view = jobs.view(jobId);
  if (!view) throw new Error('Unknown job');
  if (view.state !== 'failed' && view.state !== 'interrupted') throw new Error(`Only failed or interrupted jobs can be retried; job is ${view.state}`);
  jobs.transition(jobId, 'queued', { reason: 'retry', previousAttempt: view.attempt },
    { from: [view.state], expectedSeq: view.events.at(-1)!.seq, attempt: view.attempt + 1 });
  return { job: jobs.view(jobId)!, note: 'Queued again. The retry resumes the same deterministic run, registry trial and artifacts; it is not a new evaluation.' };
}

/** Claim and execute one queued job. */
async function workOne(ws: Workspace, jobs: JobStore, jobId: string, worker: JobWorker, options: JobExecutionOptions) {
  const request = jobs.request(jobId);
  const holder = liveRunHolder(ws, request);
  if (holder) return { jobId, deferred: true, reason: `Run lease held by a live worker (host ${holder.host}, pid ${holder.pid}); job left queued` };
  try { jobs.transition(jobId, 'running', { worker }, { from: ['queued'] }); }
  catch (error) { if (/refusing the transition/.test((error as Error).message)) return { jobId, deferred: true, reason: 'Claimed or cancelled by another process' }; throw error; }
  const cancelRequested = () => jobs.view(jobId)!.state === 'cancel-requested';
  const finishCancelled = async (boundary: CancelBoundary) => {
    await at(options, 'before-cancel-finalize');
    const r = await finalizeCancellation(ws, jobs, jobId, boundary, options, { worker });
    return { jobId, state: r.state, boundary, ...(r.pending ? { pending: true } : {}) };
  };
  if (options.hooks?.at) await at(options, 'after-job-claim');
  if (cancelRequested()) return finishCancelled('before-start');
  try {
    const report = await runWorkbench(ws, request.run, { hypothesis: request.hypothesis, jobId }, {
      checkpointer: options.checkpointer,
      hooks: { at: async point => {
        await at(options, point);
        if (isCancelBoundary(point) && cancelRequested()) throw new WorkbenchAbort(`cancel:${point}`);
      } },
    });
    await at(options, 'after-run');
    const summary = runSummary(ws, request);
    if (report.status === 'completed') {
      if (isAuctionFixture(request.hypothesis) && !runEvidence(ws, request).complete)
        throw new Error('Archived auction job lacks independently verified sealed position evidence');
      immediate(jobs.db, () => {
        const late = cancelRequested();
        jobs.transition(jobId, 'succeeded', { worker, ...summary,
          ...(late ? { lateCancel: true, note: 'Cancellation was requested after the last safe boundary; the run completed.' } : {}) },
          { from: ['running', 'cancel-requested'] });
      });
      return { jobId, state: 'succeeded' as const };
    }
    jobs.transition(jobId, 'failed', { worker, ...summary, error: bounded((report as any).error ?? `run status ${report.status}`) }, { from: ['running', 'cancel-requested'] });
    return { jobId, state: 'failed' as const };
  } catch (error) {
    const message = (error as Error).message;
    if (error instanceof WorkbenchAbort && message.startsWith('cancel:')) return finishCancelled(message.slice(7) as CancelBoundary);
    if (error instanceof WorkbenchAbort) throw error; // test-simulated abort: leave the job running, like a crash
    jobs.transition(jobId, 'failed', { worker, ...runSummary(ws, request), error: bounded(message) }, { from: ['running', 'cancel-requested'] });
    return { jobId, state: 'failed' as const };
  }
}

export async function workJobs(ws: Workspace, jobs: JobStore, command: { jobId?: string; maxJobs?: number }, options: JobExecutionOptions = {}) {
  // Refuse before claiming anything if the production checkpointer cannot load (a claimed job
  // must never be failed merely because this worker is misinstalled).
  if (!options.checkpointer) requirePinned(['@langchain/core', '@langchain/langgraph', '@langchain/langgraph-checkpoint-sqlite']);
  const worker: JobWorker = { token: crypto.randomUUID(), host: jobHost(), pid: process.pid, ...(selfStart() ? { start: selfStart()! } : {}) };
  const reconciled = await reconcileJobs(ws, jobs, options), results: Record<string, unknown>[] = [];
  const max = command.jobId ? 1 : command.maxJobs ?? 1;
  const candidates = command.jobId ? [command.jobId] : jobs.queued();
  if (command.jobId && jobs.view(command.jobId)?.state !== 'queued') throw new Error(`Job ${command.jobId} is not queued`);
  for (const jobId of candidates) {
    if (results.filter(r => !r.deferred).length >= max) break;
    results.push(await workOne(ws, jobs, jobId, worker, options));
  }
  return { worker, reconciled, results, jobs: results.map(r => jobs.view(String(r.jobId))) };
}

/** Single entry point for adapters: validated command in, JSON-serializable result out. */
export async function executeJobCommand(dir: string, raw: unknown, options: JobExecutionOptions = {}) {
  const command = parseJobCommand(raw);
  const readonly = command.type === 'status' || command.type === 'list';
  const ws = Workspace.open(dir, { readonly });
  try {
    const jobs = JobStore.open(ws, { create: command.type === 'submit', readonly });
    if (!jobs) {
      if (command.type === 'list') return { ok: true, command: 'list', workspace: { dir: ws.dir, id: ws.id }, jobs: [], synthetic: true };
      if (command.type === 'work' || command.type === 'reconcile') return { ok: true, command: command.type, results: [], note: 'No job store yet' };
      throw new Error('Unknown job (this workspace has no jobs yet)');
    }
    try {
      const base = { ok: true, command: command.type, workspace: { dir: ws.dir, id: ws.id }, synthetic: true, approval: false };
      switch (command.type) {
        case 'submit': {
          let hypothesis = buildHypothesis({ name: command.hypothesis, seed: command.seed, bars: command.bars, references: command.references });
          const key = ws.sentinel.approvalKey;
          const maxAttempts = command.maxAttempts ?? (key ? 1 : undefined);
          if (key) {
            const references = approvalReferences(key, ws.id, command.run, hypothesis, maxAttempts!, command.approval);
            hypothesis = buildHypothesis({ name: hypothesis.name, seed: hypothesis.seed, bars: hypothesis.bars, references });
          } else if (command.approval !== undefined) {
            throw new Error('This workspace was not initialized with an approval key');
          }
          const existingRun = ws.run(command.run);
          if (existingRun && existingRun.inputSha256 !== canonicalHash(hypothesis)) throw new Error(`Run ${command.run} already exists in this workspace with a different hypothesis; choose a new run name`);
          const policy = maxAttempts === undefined ? { version: JOB_REQUEST_VERSION } as const :
            { version: BOUNDED_JOB_REQUEST_VERSION, maxAttempts } as const;
          assertAuctionRequest(hypothesis, !!key, maxAttempts);
          return { ...base, ...jobs.submit({ ...policy, ...(key ? { approval: command.approval } : {}), workspaceId: ws.id, run: command.run, hypothesis }) };
        }
        case 'status': {
          const job = jobs.view(command.jobId);
          if (!job) throw new Error('Unknown job');
          const run = runSummary(ws, jobs.request(command.jobId));
          const drift = job.state === 'cancelled' && run.runStatus === 'completed' && (job.outcome as any)?.runStatus !== 'completed'
            ? 'The run was completed outside job control after this job was cancelled.' : null;
          return { ...base, job, run, drift };
        }
        case 'list': return { ...base, jobs: jobs.list(command.limit) };
        case 'cancel': return { ...base, ...(await cancelJob(ws, jobs, command.jobId, command.reason, options)) };
        case 'retry': return { ...base, ...retryJob(jobs, command.jobId) };
        case 'reconcile': return { ...base, ...(await reconcileJobs(ws, jobs, options)) };
        case 'work': return { ...base, ...(await workJobs(ws, jobs, command, options)) };
      }
    } finally { jobs.close(); }
  } finally { ws.close(); }
}

/** Derived for callers that need the deterministic identities of a request before submitting. */
export function identitiesFor(workspaceId: string, request: JobRequest) {
  const requestSha256 = canonicalHash(request), runId = runIdFor(workspaceId, request.run);
  return { jobId: jobIdFor(workspaceId, requestSha256), requestSha256, runId, trialId: trialIdFor(runId, canonicalHash(request.hypothesis)) };
}
