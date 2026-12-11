/** Synthetic job storage and read views. The terminal can inspect these records
 * without loading the standalone LangGraph worker or its optional dependencies. */
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, mkdtempSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { assertSafePath } from '../../../src/path-safety';
import { holderLiveness } from './process-identity';
import { approvalReferences } from './job-approval';
import { validateHypothesis, type SyntheticHypothesis } from './hypothesis';
import { UUID, canonicalHash, canonicalJson, deterministicUuid } from './ids';
import { checkSqliteCompanions, immediate, type Workspace } from './workspace';

export const JOBS_FILE = 'jobs.sqlite';
const JOBS_APP_ID = 0x414c574a; // 'ALWJ'
export const JOBS_SCHEMA = 'algory-workbench-jobs-v1';
export const JOB_REQUEST_VERSION = 'algory-workbench-job-request-v1';
export const BOUNDED_JOB_REQUEST_VERSION = 'algory-workbench-job-request-v2';
export const JOB_STATES = ['queued', 'running', 'cancel-requested', 'succeeded', 'failed', 'interrupted', 'cancelled'] as const;
export type JobState = typeof JOB_STATES[number];
export const TERMINAL_JOB_STATES: readonly JobState[] = ['succeeded', 'cancelled'];
/** Allowed transitions. `failed` and `interrupted` are settled but retryable; succeeded and
 *  cancelled are final. Every cancellation first records `cancel-requested` (the durable intent),
 *  so a cancel and a worker claim or retry race on ONE compare-and-append in the job store, and
 *  `cancelled` is only ever reached from that recorded intent. */
export const JOB_TRANSITIONS: Readonly<Record<JobState | 'none', readonly JobState[]>> = Object.freeze({
  none: ['queued'],
  queued: ['running', 'cancel-requested'],
  running: ['succeeded', 'failed', 'cancel-requested', 'interrupted'],
  'cancel-requested': ['succeeded', 'failed', 'cancelled'],
  failed: ['queued', 'cancel-requested'],
  interrupted: ['queued', 'cancel-requested'],
  succeeded: [],
  cancelled: [],
});
export const JOB_LIMITS = Object.freeze({ requestBytes: 16 * 1024, detailBytes: 16 * 1024, reason: 200, listMax: 200, workMax: 20, eventsShown: 50, commandBytes: 16 * 1024 });

const JOBS_DDL = `CREATE TABLE jobs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE job_requests (seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL UNIQUE, request_sha256 TEXT NOT NULL UNIQUE,
    run_name TEXT NOT NULL UNIQUE, submitted_at TEXT NOT NULL, request TEXT NOT NULL);
  CREATE TABLE job_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES job_requests(job_id), at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','running','cancel-requested','succeeded','failed','interrupted','cancelled')),
    attempt INTEGER NOT NULL CHECK (attempt >= 1), detail TEXT NOT NULL);
  CREATE INDEX job_events_job ON job_events(job_id, seq);
  CREATE TRIGGER jobs_meta_no_update BEFORE UPDATE ON jobs_meta BEGIN SELECT RAISE(ABORT, 'job records are append-only'); END;
  CREATE TRIGGER jobs_meta_no_delete BEFORE DELETE ON jobs_meta BEGIN SELECT RAISE(ABORT, 'job records are append-only'); END;
  CREATE TRIGGER job_requests_no_update BEFORE UPDATE ON job_requests BEGIN SELECT RAISE(ABORT, 'job records are append-only'); END;
  CREATE TRIGGER job_requests_no_delete BEFORE DELETE ON job_requests BEGIN SELECT RAISE(ABORT, 'job records are append-only'); END;
  CREATE TRIGGER job_events_no_update BEFORE UPDATE ON job_events BEGIN SELECT RAISE(ABORT, 'job records are append-only'); END;
  CREATE TRIGGER job_events_no_delete BEFORE DELETE ON job_events BEGIN SELECT RAISE(ABORT, 'job records are append-only'); END;`;
const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
let layout: string | null = null;
const expectedLayout = () => {
  if (layout === null) { const m = new Database(':memory:'); try { m.exec(JOBS_DDL); layout = JSON.stringify(m.query(MASTER).all()); } finally { m.close(); } }
  return layout;
};

export type JobRequest = { approval?: unknown; workspaceId: string; run: string; hypothesis: SyntheticHypothesis } & (
  { version: typeof JOB_REQUEST_VERSION; maxAttempts?: never } |
  { version: typeof BOUNDED_JOB_REQUEST_VERSION; maxAttempts: number }
);
function checkAttemptPolicy(request: JobRequest) {
  if (request.version === JOB_REQUEST_VERSION && !Object.hasOwn(request, 'maxAttempts')) return;
  if (request.version === BOUNDED_JOB_REQUEST_VERSION && Number.isSafeInteger(request.maxAttempts) && request.maxAttempts >= 1) return;
  throw new Error('Invalid synthetic job attempt policy');
}
/** `start` is the process start identity (absent in records written before it existed). */
export type JobWorker = { token: string; host: string; pid: number; start?: string };
export type JobEvent = { seq: number; at: string; state: JobState; attempt: number; detail: Record<string, unknown> };
export type JobView = {
  jobId: string; runName: string; requestSha256: string; submittedAt: string; state: JobState; attempt: number; updatedAt: string;
  effectiveState: JobState | 'interrupted-unreconciled' | 'worker-on-other-host' | 'worker-liveness-unknown'; worker: JobWorker | null; cancelRequestedAt: string | null;
  outcome: Record<string, unknown> | null; hypothesis: { name: string; seed: number; bars: number }; events: JobEvent[]; synthetic: true; approval: false;
};

export const jobHost = () => hostname().slice(0, 120);
const isLive = (w: JobWorker | null) => !!w && w.host === jobHost() && holderLiveness(w) === 'alive';

export const jobIdFor = (workspaceId: string, requestSha256: string) => deterministicUuid('algory-workbench-job-v1', { workspaceId, requestSha256 });

/** Readers only open the public path. Commit and close a private database before
 * making it visible; concurrent Workbench publishers serialize on the workspace DB. */
function initializeJobStore(ws: Workspace, path: string) {
  const staging = mkdtempSync(join(ws.dir, '.job-store-init-'));
  const staged = join(staging, JOBS_FILE);
  try {
    writeFileSync(staged, '', { flag: 'wx', mode: 0o600 });
    const db = new Database(staged);
    try {
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
      immediate(db, () => {
        db.exec(JOBS_DDL);
        const q = db.query('INSERT INTO jobs_meta VALUES (?,?)');
        q.run('schema', JOBS_SCHEMA);
        q.run('workspace', ws.id);
        db.exec(`PRAGMA application_id=${JOBS_APP_ID}`);
      });
    } finally { db.close(); }
    immediate(ws.store, () => {
      if (existsSync(assertSafePath(path, ws.dir))) return; // Validate the winner in open().
      // A journal belonging to an unrelated database must not be paired with this one.
      for (const suffix of ['-journal', '-wal', '-shm']) {
        if (existsSync(assertSafePath(path + suffix, ws.dir))) throw new Error('Orphan jobs.sqlite sidecar; refusing to publish');
      }
      renameSync(staged, path);
    });
  } finally {
    if (existsSync(staged)) unlinkSync(staged);
    rmdirSync(staging);
  }
}

/** The workspace's job store. Created only on first submit; never adopted from an existing file. */
export class JobStore {
  private constructor(readonly db: Database, readonly ws: Workspace, readonly path: string) {}
  static path(ws: Workspace) { return assertSafePath(join(ws.dir, JOBS_FILE), ws.dir); }
  /** Returns null for a workspace without jobs when not creating. */
  static open(ws: Workspace, options: { create?: boolean; readonly?: boolean } = {}): JobStore | null {
    const path = JobStore.path(ws);
    if (!existsSync(path)) {
      if (!options.create || options.readonly) return null;
      initializeJobStore(ws, path);
    }
    checkSqliteCompanions(ws.dir, [JOBS_FILE]);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error('jobs.sqlite is not an ordinary unlinked file');
    if (!stat.size) throw new Error('jobs.sqlite is not an exact Agent Workbench job store; nothing was changed');
    const db = options.readonly ? new Database(path, { readonly: true }) : new Database(path);
    try {
      db.exec('PRAGMA busy_timeout=5000');
      if (!options.readonly) db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
      db.exec('BEGIN');
      try {
        const appId = (db.query('PRAGMA application_id').get() as { application_id: number }).application_id;
        if (appId !== JOBS_APP_ID || JSON.stringify(db.query(MASTER).all()) !== expectedLayout()) throw new Error('jobs.sqlite is not an exact Agent Workbench job store; nothing was changed');
        const meta = Object.fromEntries((db.query('SELECT key, value FROM jobs_meta').all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
        if (Object.keys(meta).length !== 2 || meta.schema !== JOBS_SCHEMA || meta.workspace !== ws.id) throw new Error('jobs.sqlite is bound to a different workspace');
      } finally { if (db.inTransaction) db.exec('COMMIT'); }
      return new JobStore(db, ws, path);
    } catch (error) {
      db.close();
      if (/not a database|malformed/i.test((error as Error).message)) throw new Error('jobs.sqlite is not an exact Agent Workbench job store; nothing was changed');
      throw error;
    }
  }
  close() { this.db.close(); }

  // Rebuild the signed plan from the immutable request. Work may start after the
  // submission cutoff; recheck the signature against the store's own admission timestamp.
  private checkApproval(request: JobRequest, submittedAt: string) {
    const key = this.ws.sentinel.approvalKey;
    if (!key) {
      if (request.approval !== undefined) throw new Error('Unexpected approval on an unprotected workspace');
      return;
    }
    if (!request.maxAttempts) throw new Error('Approved jobs require a bounded attempt policy');
    const h = request.hypothesis;
    const original = { ...h, references: h.references.slice(0, -3) };
    const expected = approvalReferences(key, this.ws.id, request.run, original, request.maxAttempts, request.approval, submittedAt);
    if (canonicalJson(h.references) !== canonicalJson(expected)) throw new Error('Job approval references differ from the signed decision');
  }

  private requestRow(jobId: string) {
    const r = this.db.query('SELECT * FROM job_requests WHERE job_id=?').get(jobId) as { job_id: string; request_sha256: string; run_name: string; submitted_at: string; request: string } | null;
    if (!r) return null;
    const request = JSON.parse(r.request) as JobRequest;
    if (canonicalHash(request) !== r.request_sha256 || jobIdFor(this.ws.id, r.request_sha256) !== r.job_id || request.run !== r.run_name ||
        request.workspaceId !== this.ws.id) throw new Error(`Job ${jobId} request failed its identity check (tampered store)`);
    checkAttemptPolicy(request);
    validateHypothesis(request.hypothesis);
    this.checkApproval(request, r.submitted_at);
    return { ...r, request };
  }
  private events(jobId: string, limit: number = JOB_LIMITS.eventsShown): JobEvent[] {
    return (this.db.query('SELECT * FROM (SELECT * FROM job_events WHERE job_id=? ORDER BY seq DESC LIMIT ?) ORDER BY seq').all(jobId, limit) as any[])
      .map(e => ({ seq: e.seq, at: e.at, state: e.state, attempt: e.attempt, detail: JSON.parse(e.detail) }));
  }
  private last(jobId: string): JobEvent | null { return this.events(jobId, 1)[0] ?? null; }
  /** Compare-and-append inside BEGIN IMMEDIATE: refuses illegal transitions and lost races. */
  transition(jobId: string, to: JobState, detail: Record<string, unknown>, options: { from?: readonly JobState[]; expectedSeq?: number; attempt?: number } = {}): JobEvent {
    const text = canonicalJson(detail);
    if (Buffer.byteLength(text) > JOB_LIMITS.detailBytes) throw new Error('Job event detail exceeds bound');
    const write = () => {
      const request = this.request(jobId);
      const current = this.last(jobId), from = current?.state ?? 'none';
      if (options.expectedSeq !== undefined && current?.seq !== options.expectedSeq) throw new Error(`Job ${jobId} changed since it was read; refusing the transition to ${to}`);
      if (options.from && !options.from.includes(from as JobState)) throw new Error(`Job ${jobId} is ${from}, not ${options.from.join(' or ')}; refusing the transition to ${to}`);
      if (!JOB_TRANSITIONS[from].includes(to)) throw new Error(`Illegal job transition ${from} -> ${to}`);
      const attempt = (current?.attempt ?? 1) + (current && to === 'queued' ? 1 : 0);
      if (options.attempt !== undefined && options.attempt !== attempt) throw new Error('Invalid job attempt transition');
      if (to === 'queued' && request.maxAttempts !== undefined && attempt > request.maxAttempts)
        throw new Error(`Job attempt limit reached (${request.maxAttempts} total attempts)`);
      this.db.query('INSERT INTO job_events (job_id, at, state, attempt, detail) VALUES (?,?,?,?,?)').run(jobId, new Date().toISOString(), to, attempt, text);
      return this.last(jobId)!;
    };
    // Inside a caller's BEGIN IMMEDIATE (one atomic decide-and-append), or as its own.
    return this.db.inTransaction ? write() : immediate(this.db, write);
  }
  /** Immutable deduplicated submission: the same request returns the same job. */
  submit(request: JobRequest): { job: JobView; deduplicated: boolean } {
    checkAttemptPolicy(request);
    const text = canonicalJson(request), requestSha256 = canonicalHash(request), jobId = jobIdFor(this.ws.id, requestSha256);
    if (Buffer.byteLength(text) > JOB_LIMITS.requestBytes) throw new Error('Job request exceeds bound');
    const deduplicated = immediate(this.db, () => {
      const existing = this.db.query('SELECT job_id, request_sha256 FROM job_requests WHERE run_name=?').get(request.run) as { job_id: string; request_sha256: string } | null;
      if (existing) {
        if (existing.request_sha256 !== requestSha256) throw new Error(`Run name ${request.run} already belongs to job ${existing.job_id} with a different request; choose a new run name`);
        return true;
      }
      const submittedAt = new Date().toISOString();
      this.checkApproval(request, submittedAt);
      this.db.query('INSERT INTO job_requests (job_id, request_sha256, run_name, submitted_at, request) VALUES (?,?,?,?,?)').run(jobId, requestSha256, request.run, submittedAt, text);
      this.db.query('INSERT INTO job_events (job_id, at, state, attempt, detail) VALUES (?,?,?,?,?)').run(jobId, new Date().toISOString(), 'queued', 1, canonicalJson({ reason: 'submitted' }));
      return false;
    });
    return { job: this.view(jobId)!, deduplicated };
  }
  view(jobId: string): JobView | null {
    if (!UUID.test(jobId)) throw new Error('Invalid job ID');
    const r = this.requestRow(jobId);
    if (!r) return null;
    const events = this.events(jobId), current = events.at(-1);
    if (!current) throw new Error(`Job ${jobId} has no durable state`);
    const worker = ['running', 'cancel-requested'].includes(current.state) ? (current.detail.worker as JobWorker) ?? null : null;
    // Dead = no process, or the PID now runs with a different start identity (reused). Unknown is
    // reported as such and never treated as dead.
    const liveness = worker && worker.host === jobHost() ? holderLiveness(worker) : null;
    const effectiveState = !worker ? current.state : worker.host !== jobHost() ? 'worker-on-other-host'
      : liveness === 'alive' ? current.state : liveness === 'unknown' ? 'worker-liveness-unknown' : 'interrupted-unreconciled';
    const cancel = [...events].reverse().find(e => e.state === 'cancel-requested' && e.attempt === current.attempt) ?? (current.state === 'cancelled' ? current : null);
    const h = r.request.hypothesis;
    return { jobId, runName: r.run_name, requestSha256: r.request_sha256, submittedAt: r.submitted_at, state: current.state, attempt: current.attempt, updatedAt: current.at,
      effectiveState, worker, cancelRequestedAt: cancel ? cancel.at : null,
      outcome: ['succeeded', 'failed', 'interrupted', 'cancelled'].includes(current.state) ? current.detail : null,
      hypothesis: { name: h.name, seed: h.seed, bars: h.bars }, events, synthetic: true, approval: false };
  }
  request(jobId: string): JobRequest { const r = this.requestRow(jobId); if (!r) throw new Error('Unknown job'); return r.request; }
  requestForRun(name: string): JobRequest {
    const row = this.db.query('SELECT job_id FROM job_requests WHERE run_name=?').get(name) as { job_id: string } | null;
    if (!row) throw new Error('No signed job request for this run');
    return this.request(row.job_id);
  }
  list(limit = 50): JobView[] {
    const n = Math.max(1, Math.min(JOB_LIMITS.listMax, Math.trunc(limit)));
    return (this.db.query('SELECT job_id FROM job_requests ORDER BY seq DESC LIMIT ?').all(n) as { job_id: string }[]).map(r => this.view(r.job_id)!);
  }
  /** Oldest queued jobs first. */
  queued(): string[] {
    return (this.db.query(`SELECT r.job_id FROM job_requests r WHERE (SELECT state FROM job_events e WHERE e.job_id = r.job_id ORDER BY seq DESC LIMIT 1) = 'queued' ORDER BY r.seq`).all() as { job_id: string }[]).map(r => r.job_id);
  }
  /** Jobs recorded as running or cancel-requested. */
  active(): string[] {
    return (this.db.query(`SELECT r.job_id FROM job_requests r WHERE (SELECT state FROM job_events e WHERE e.job_id = r.job_id ORDER BY seq DESC LIMIT 1) IN ('running','cancel-requested') ORDER BY r.seq`).all() as { job_id: string }[]).map(r => r.job_id);
  }
}

export const isTerminalJobState = (s: JobState) => TERMINAL_JOB_STATES.includes(s);
export const jobIsLive = (view: JobView) => isLive(view.worker);
