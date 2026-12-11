/** Durable retrospective Stage A review. Only the dispatch adapter can contact a provider. */
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { writeFlushedFile } from '../../../src/backup-verification';
import { isIso } from '../../../src/paper-release-manifest';
import { assertSafePath } from '../../../src/path-safety';
import { researchHash, researchJson } from '../../../src/research-lab';
import { readBoundedBtcReviewFile, readBtcDevelopmentReview, type BtcDevelopmentRole } from '../../../src/workbench-btc-review';
import { dispatchBtcDevelopmentRole, inspectBtcDevelopmentRolePlan, readBtcDevelopmentRoleAttempt, sealBtcDevelopmentProviderReview,
  type BtcRoleDispatchInputs, type BtcRoleSource } from '../../../scripts/workbench-btc-role-dispatch';
import { disableTracing, openSqliteSaver, requirePinned } from './checkpointer';
import { acquireRunLease, checkCheckpointDb, checkSqliteCompanions, immediate, initCheckpointDb, releaseRunLease } from './workspace';

type Input = { root: string; source: BtcRoleSource; maximumCostMicros: string; roles: Record<BtcDevelopmentRole, BtcRoleDispatchInputs> };
type Options = { authorized?: boolean; apiKey?: string; transport?: Parameters<typeof dispatchBtcDevelopmentRole>[3];
  clock?: () => string; after?: (stage: BtcDevelopmentRole | 'seal') => void | Promise<void> };
type State = { workflowId: string; researcherSha256: string | null; reviewerSha256: string | null; reviewSha256: string | null };
const roles = ['researcher', 'reviewer'] as const;
const controlFile = 'review-control.sqlite', checkpointFile = 'checkpoints.sqlite', manifestFile = 'workflow.json';
const appId = 0x41425257;
const empty = { researcherSha256: null, reviewerSha256: null, reviewSha256: null };
const clockNow = () => new Date().toISOString();
class Stop extends Error {
  constructor(readonly status: 'cancelled' | 'waiting-authorization' | 'waiting-window' | 'blocked', message: string) { super(message); }
}

function prepare(input: Input) {
  const { source, roles: plans, maximumCostMicros } = input;
  if (!/^[1-9]\d{0,9}$/.test(maximumCostMicros)) throw new Error('A positive combined workflow cap is required');
  const researcher = inspectBtcDevelopmentRolePlan(source, 'researcher', plans.researcher);
  const reviewer = inspectBtcDevelopmentRolePlan(source, 'reviewer', plans.reviewer);
  const dispatchRoot = assertSafePath(plans.researcher.root);
  if (dispatchRoot !== assertSafePath(plans.reviewer.root)) throw new Error('Both roles must use the same dispatch evidence store');
  const combined = BigInt(researcher.plan.maximumCostMicros) + BigInt(reviewer.plan.maximumCostMicros);
  if (combined > BigInt(maximumCostMicros)) throw new Error('The role reservations exceed the combined workflow cap');
  const roleRef = (role: BtcDevelopmentRole) => ({ costPlanSha256: plans[role].costPlan.sha256,
    rateCardSha256: plans[role].rateCard.sha256, packetSha256: (role === 'researcher' ? researcher : reviewer).packetSha256,
    requestSha256: (role === 'researcher' ? researcher : reviewer).requestSha256 });
  const manifest = { schema: 'algory-btc-provider-workflow-v1', trialId: source.trialId, reportSha256: source.reportSha256,
    asOf: source.asOf, maximumCostMicros, roles: { researcher: roleRef('researcher'), reviewer: roleRef('reviewer') } };
  const workflowId = researchHash(manifest), root = assertSafePath(resolve(input.root));
  const dispatchBinding = relative(root, dispatchRoot).replaceAll('\\', '/');
  const trialDir = assertSafePath(join(root, source.trialId), root), dir = assertSafePath(join(trialDir, workflowId), trialDir);
  return { input, manifest, workflowId, root, trialDir, dir, dispatchBinding, plans: { researcher, reviewer } };
}
type Prepared = ReturnType<typeof prepare>;
const encode = (job: Prepared) => Buffer.from(researchJson(job.manifest) + '\n');

function publishDirectory(root: string, name: string, files: readonly string[], init: (temp: string) => void) {
  const target = assertSafePath(join(root, name), root);
  if (existsSync(target)) return;
  const temp = mkdtempSync(join(root, '.stage-'));
  try {
    init(temp);
    try { renameSync(temp, target); }
    catch (error) { if (!existsSync(target)) throw error; }
  } finally {
    if (existsSync(temp)) {
      for (const file of files) {
        const staged = join(temp, file);
        if (existsSync(staged)) unlinkSync(staged);
      }
      rmdirSync(temp);
    }
  }
}

function initialize(job: Prepared) {
  mkdirSync(job.root, { recursive: true });
  publishDirectory(job.root, job.manifest.trialId, [controlFile], temp => {
    const file = join(temp, controlFile);
    writeFlushedFile(file, '');
    const db = new Database(file);
    try {
      db.exec('PRAGMA synchronous=FULL');
      immediate(db, () => {
        db.exec(`PRAGMA application_id=${appId};
          CREATE TABLE trial (trial_id TEXT NOT NULL PRIMARY KEY, dispatch_root TEXT NOT NULL);
          CREATE TABLE leases (run_id TEXT NOT NULL PRIMARY KEY, token TEXT NOT NULL, host TEXT NOT NULL, pid INTEGER NOT NULL, acquired_at TEXT NOT NULL);
          CREATE TABLE cancellations (workflow_id TEXT NOT NULL PRIMARY KEY, requested_at TEXT NOT NULL);`);
        db.query('INSERT INTO trial VALUES (?,?)').run(job.manifest.trialId, job.dispatchBinding);
      });
    } finally { db.close(); }
  });
  publishDirectory(job.trialDir, job.workflowId, [manifestFile, checkpointFile], temp => {
    writeFlushedFile(join(temp, manifestFile), encode(job));
    initCheckpointDb(join(temp, checkpointFile), job.workflowId);
  });
}

function ordinary(dir: string, name: string) {
  const file = assertSafePath(join(dir, name), dir), stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Workflow file is not an ordinary unlinked file: ${name}`);
  return file;
}

function open(job: Prepared, readonly: boolean) {
  if (!readBoundedBtcReviewFile(ordinary(job.dir, manifestFile)).equals(encode(job))) throw new Error('Workflow manifest differs from its frozen identity');
  const checkpoint = ordinary(job.dir, checkpointFile), control = ordinary(job.trialDir, controlFile);
  checkSqliteCompanions(job.dir, [checkpointFile]);
  checkSqliteCompanions(job.trialDir, [controlFile]);
  checkCheckpointDb(checkpoint, job.workflowId);
  const db = new Database(control, { readonly });
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (!readonly) db.exec('PRAGMA synchronous=FULL');
    const owner = db.query<{ trial_id: string; dispatch_root: string }, []>('SELECT trial_id,dispatch_root FROM trial').all();
    const id = db.query<{ application_id: number }, []>('PRAGMA application_id').get();
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
    if (id?.application_id !== appId || owner.length !== 1 || owner[0].trial_id !== job.manifest.trialId ||
        tables.map(row => row.name).join(',') !== 'cancellations,leases,trial') throw new Error('Workflow control database differs from its trial binding');
    if (owner[0].dispatch_root !== job.dispatchBinding) throw new Error('Workflow dispatch evidence store differs from its trial binding');
    return { db, checkpoint };
  } catch (error) { db.close(); throw error; }
}

function readAttempts(job: Prepared) {
  const { source, roles: plans } = job.input;
  return {
    researcher: readBtcDevelopmentRoleAttempt(source, 'researcher', plans.researcher),
    reviewer: readBtcDevelopmentRoleAttempt(source, 'reviewer', plans.reviewer),
  };
}
type Attempts = ReturnType<typeof readAttempts>;

function savedReview(job: Prepared, attempts: Attempts) {
  const { source, roles: plans } = job.input;
  const review = readBtcDevelopmentReview(source.evidenceRoot, source.registry, source.trialId, source.reportSha256, 'provider');
  if (review.status === 'missing') return null;
  const { providerReferences: refs } = review;
  if (review.asOf !== source.asOf || !refs || roles.some(role => {
    const result = attempts[role];
    return result.status !== 'verified' || refs[role].receiptSha256 !== result.receiptSha256 ||
      review.responseHashes[role] !== result.responseSha256 ||
      refs[role].costPlanSha256 !== plans[role].costPlan.sha256 || refs[role].rateCardSha256 !== plans[role].rateCard.sha256;
  })) throw new Error('The trial already has a different or unverifiable provider review');
  return review;
}

function cancelled(db: Database, job: Prepared) {
  return db.query<{ requested_at: string }, [string]>('SELECT requested_at FROM cancellations WHERE workflow_id=?').get(job.workflowId)?.requested_at ?? null;
}

function snapshot(job: Prepared, db?: Database, checkpoint?: string) {
  const attempts = readAttempts(job), review = savedReview(job, attempts), cancelledAt = db ? cancelled(db, job) : null;
  let checkpointId: string | null = null;
  if (checkpoint) {
    const saved = new Database(checkpoint, { readonly: true });
    try {
      if (saved.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='checkpoints'").get()) {
        checkpointId = saved.query<{ checkpoint_id: string }, [string]>(
          'SELECT checkpoint_id FROM checkpoints WHERE thread_id=? ORDER BY checkpoint_id DESC LIMIT 1').get(job.workflowId)?.checkpoint_id ?? null;
      }
    } finally { saved.close(); }
  }
  return { workflowId: job.workflowId, trialId: job.manifest.trialId, initialized: db !== undefined, checkpointId, cancelledAt,
    attempts, reviewSha256: review?.receiptSha256 ?? null };
}

export function inspectBtcRoleWorkflow(input: Input) {
  const job = prepare(input);
  if (!existsSync(job.dir)) return snapshot(job);
  const { db, checkpoint } = open(job, true);
  try { return snapshot(job, db, checkpoint); } finally { db.close(); }
}

export function cancelBtcRoleWorkflow(input: Input) {
  const job = prepare(input), { db, checkpoint } = open(job, false);
  try {
    immediate(db, () => {
      if (savedReview(job, readAttempts(job))) throw new Error('The provider review is already sealed');
      db.query('INSERT OR IGNORE INTO cancellations VALUES (?,?)').run(job.workflowId, clockNow());
    });
    return snapshot(job, db, checkpoint);
  } finally { db.close(); }
}

function crossCheck(job: Prepared, state: State) {
  if (state.workflowId !== job.workflowId || (state.reviewerSha256 && !state.researcherSha256) ||
      (state.reviewSha256 && (!state.researcherSha256 || !state.reviewerSha256))) throw new Error('Checkpoint differs from the frozen BTC workflow');
  const attempts = readAttempts(job), review = savedReview(job, attempts);
  for (const role of roles) {
    const pin = state[role === 'researcher' ? 'researcherSha256' : 'reviewerSha256'], attempt = attempts[role];
    if (pin && (attempt.status !== 'verified' || attempt.receiptSha256 !== pin)) throw new Error(`Checkpoint cites different ${role} provider evidence`);
  }
  if (state.reviewSha256 && state.reviewSha256 !== review?.receiptSha256) throw new Error('Checkpoint cites a different provider review');
  return attempts;
}

export async function runBtcRoleWorkflow(input: Input, options: Options = {}) {
  const job = prepare(input);
  requirePinned(['@langchain/core', '@langchain/langgraph', '@langchain/langgraph-checkpoint-sqlite']);
  // Fail before creating state when the canonical trial already has another sealed provider review.
  savedReview(job, readAttempts(job));
  initialize(job);
  const { db, checkpoint } = open(job, false);
  let lease: ReturnType<typeof acquireRunLease> | null = null;
  let saver: Awaited<ReturnType<typeof openSqliteSaver>> | null = null;
  const now = options.clock ?? clockNow;
  const checkCancel = () => {
    if (cancelled(db, job)) throw new Stop('cancelled', 'The operator cancelled this workflow');
  };
  const existing = (role: BtcDevelopmentRole) => readBtcDevelopmentRoleAttempt(input.source, role, input.roles[role]);
  try {
    lease = acquireRunLease(db, job.manifest.trialId);
    checkCancel();
    disableTracing();
    const { Annotation, StateGraph, START, END } = await import('@langchain/langgraph');
    const state = Annotation.Root({ workflowId: Annotation<string>(), researcherSha256: Annotation<string | null>(),
      reviewerSha256: Annotation<string | null>(), reviewSha256: Annotation<string | null>() });
    async function dispatch(role: BtcDevelopmentRole, before: State) {
      checkCancel();
      const attempts = crossCheck(job, before), prior = attempts[role];
      if (prior.status === 'verified') return prior.receiptSha256;
      if (prior.status === 'ambiguous') throw new Stop('blocked', `${role} has a claimed plan without a verified terminal receipt`);
      if (prior.status === 'refused') throw new Stop('blocked', `${role} stopped with ${prior.reason}`);
      if (options.authorized !== true) throw new Stop('waiting-authorization', `${role} generation requires explicit authorization`);
      const at = now(), plan = job.plans[role].plan;
      if (!isIso(at) || at < plan.from) throw new Stop('waiting-window', `${role} authorization window has not opened`);
      if (at >= plan.to) throw new Stop('blocked', `${role} authorization window has expired`);
      if (role === 'researcher') {
        if (attempts.reviewer.status === 'ambiguous' || attempts.reviewer.status === 'refused') {
          throw new Stop('blocked', 'The Reviewer already has an ineligible provider attempt');
        }
        if (at >= job.plans.reviewer.plan.to && attempts.reviewer.status !== 'verified') {
          throw new Stop('blocked', 'The Reviewer authorization expired before the Researcher call');
        }
      }
      try {
        await dispatchBtcDevelopmentRole(input.source, role, { ...input.roles[role], authorized: true, apiKey: options.apiKey },
          options.transport, () => { checkCancel(); return now(); });
      } catch (error) {
        // The dispatcher owns the at-most-once plan directory. Never infer a safe retry from an exception.
        checkCancel();
        if (existing(role).status !== 'unstarted') throw new Stop('blocked', `${role} has a claimed plan that needs readback`);
        throw error;
      }
      const result = existing(role);
      if (result.status !== 'verified') throw new Stop('blocked', `${role} did not produce eligible provider evidence`);
      await options.after?.(role);
      return result.receiptSha256;
    }
    saver = await openSqliteSaver(checkpoint);
    const graph = new StateGraph(state)
      .addNode('researcher', async before => ({ researcherSha256: await dispatch('researcher', before) }))
      .addNode('reviewer', async before => {
        if (!before.researcherSha256) throw new Error('Reviewer requires a checkpointed Researcher receipt');
        return { reviewerSha256: await dispatch('reviewer', before) };
      })
      .addNode('seal', async before => {
        if (!before.researcherSha256 || !before.reviewerSha256) throw new Error('Sealing requires both checkpointed role receipts');
        const receipt = immediate(db, () => {
          checkCancel();
          crossCheck(job, before);
          return sealBtcDevelopmentProviderReview(input.source,
            { ...input.roles.researcher, receiptSha256: before.researcherSha256! },
            { ...input.roles.reviewer, receiptSha256: before.reviewerSha256! });
        });
        await options.after?.('seal');
        return { reviewSha256: receipt.receiptSha256 };
      })
      .addEdge(START, 'researcher').addEdge('researcher', 'reviewer').addEdge('reviewer', 'seal').addEdge('seal', END)
      .compile({ checkpointer: saver.saver });
    const config = { configurable: { thread_id: job.workflowId }, durability: 'sync' as const };
    const before = await graph.getState(config);
    const resumed = !!before.config.configurable?.checkpoint_id;
    if (resumed) {
      crossCheck(job, before.values as State);
      if (before.next.length) await graph.invoke(null, config);
    } else {
      await graph.invoke({ workflowId: job.workflowId, ...empty }, config);
    }
    const after = await graph.getState(config);
    const values = after.values as State;
    const finalId = after.config.configurable?.checkpoint_id;
    if (!finalId || !values.reviewSha256 || after.next.length) throw new Error('Workflow did not reach a sealed review checkpoint');
    crossCheck(job, values);
    saver.close();
    saver = null;
    const fresh = await openSqliteSaver(checkpoint);
    try {
      const stored = await fresh.saver.getTuple(config);
      const channels = stored?.checkpoint.channel_values as State | undefined;
      if (!channels || stored.config.configurable?.checkpoint_id !== finalId ||
          channels.researcherSha256 !== values.researcherSha256 || channels.reviewerSha256 !== values.reviewerSha256 ||
          channels.reviewSha256 !== values.reviewSha256) throw new Error('Completed checkpoint failed on a fresh connection');
      crossCheck(job, channels);
    } finally { fresh.close(); }
    return { status: 'completed' as const, resumed, ...snapshot(job, db, checkpoint) };
  } catch (error) {
    if (error instanceof Stop) return { status: error.status, reason: error.message, ...snapshot(job, db, checkpoint) };
    throw error;
  } finally {
    saver?.close();
    if (lease) releaseRunLease(db, job.manifest.trialId, lease.token);
    db.close();
  }
}
