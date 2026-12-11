import type { Store } from './store';
import { artifactHash, type StrategyRegistry } from './strategies/registry';
import { validateResearchRequest, researchEngineIdentity, researchHash, type ResearchEngineIdentity, type ResearchLabRequest, type ResearchLabResult } from './research-lab';

export type ResearchJob = { evidenceIntegrity?: 'verified-local' | 'legacy-unverified'; engineHash?: string; evidenceId?: string; requestHash?: string; strategyHash?: string; rerunOf?: string; id: string; status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled'; progress: number; stage: string; createdAt: string; updatedAt: string; summary: { strategyId: string; dataset: string; mode: string }; result?: ResearchLabResult; error?: string; cachedFrom?: string };
export type ResearchEvidence = {
  version: 1; id: string; createdAt: string; inputEncoding: 'json-value-utf8'; originalJson: string; originalHash: string;
  request: ResearchLabRequest; requestHash: string; datasetHash: string; strategyHash: string; engine: ResearchEngineIdentity;
  provenance: 'user-supplied-unverified' | 'user-declared-synthetic-or-demo'; liveApproved: false;
};
export type ResearchAttempt = { id: string; jobId: string; evidenceId?: string; createdAt: string; updatedAt: string; kind: 'execution' | 'cache-hit' | 'rerun'; status: ResearchJob['status'] | 'cache-hit'; rerunOf?: string };
export type ResearchRetention = { maxArtifactBytes: number; maxTotalArtifactBytes: number; maxArtifacts: number; maxAttempts: number };
const defaults: ResearchRetention = { maxArtifactBytes: 32 * 1024 * 1024, maxTotalArtifactBytes: 256 * 1024 * 1024, maxArtifacts: 200, maxAttempts: 10000 };
const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const live = (job: ResearchJob) => job.status === 'queued' || job.status === 'running';
// Same-process guard only; deployments must still have one server owner per database.
const workerOwners = new Map<unknown, ResearchJobs>();
/** One manager per server/database owner. Startup recovery assumes the previous owner has exited;
 * multiple simultaneously constructed managers sharing a database are not supported leases. */
export class ResearchJobs {
  private active = new Map<string, { worker: Worker; timer: ReturnType<typeof setTimeout> }>();
  private readonly engine = researchEngineIdentity();
  private readonly limits: ResearchRetention;
  private readonly ownerKey: unknown;
  constructor(private store: Store, private registry: StrategyRegistry, limits: Partial<ResearchRetention> = {}) {
    this.ownerKey = store.db.filename && store.db.filename !== ':memory:' ? store.db.filename.toLowerCase() : store.db;
    if (workerOwners.has(this.ownerKey)) throw new Error('Research database already has an active worker owner; close it before restart recovery');
    this.limits = { ...defaults, ...limits };
    if (Object.values(this.limits).some(n => !Number.isSafeInteger(n) || n <= 0)) throw new Error('Invalid research retention limits');
    store.db.exec(`CREATE TABLE IF NOT EXISTS research_jobs (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS research_jobs_fingerprint ON research_jobs(fingerprint);
      CREATE TABLE IF NOT EXISTS research_evidence (id TEXT PRIMARY KEY, bytes INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS research_result_seals (job_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS research_attempts (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS research_attempts_job ON research_attempts(job_id);`);
    // Inspect ALL unfinished jobs, not merely the 200-row catalog window. Never replay on restart.
    const rows = store.db.query('SELECT payload FROM research_jobs').all() as { payload: string }[];
    for (const row of rows) { const job: ResearchJob = JSON.parse(row.payload); if (live(job)) this.save({ ...job, status: 'failed', stage: 'Interrupted by server restart; explicit rerun required', error: 'Research worker interrupted' }); }
  }
  private save(job: ResearchJob, fingerprint?: string) {
    job.updatedAt = new Date().toISOString();
    this.store.db.transaction(() => {
      if (fingerprint) this.store.db.query('INSERT INTO research_jobs VALUES (?,?,?)').run(job.id, fingerprint, JSON.stringify(job));
      else this.store.db.query('UPDATE research_jobs SET payload=? WHERE id=?').run(JSON.stringify(job), job.id);
      for (const attempt of this.attempts(job.id)) if (attempt.kind !== 'cache-hit') {
        this.store.db.query('UPDATE research_attempts SET payload=? WHERE id=?').run(JSON.stringify({ ...attempt, status: job.status, updatedAt: job.updatedAt }), attempt.id);
      }
    })();
    return job;
  }
  get(id: string): ResearchJob {
    const job = this.readJob(id);
    if (job.status === 'completed') {
      if (job.evidenceId) { this.checkCompleted(job, this.evidence(id)); job.evidenceIntegrity = 'verified-local'; }
      else job.evidenceIntegrity = 'legacy-unverified';
    }
    return job;
  }
  private readJob(id: string): ResearchJob {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid experiment ID');
    const row = this.store.db.query('SELECT payload FROM research_jobs WHERE id=?').get(id) as { payload: string } | null;
    if (!row) throw new Error('Unknown experiment');
    return JSON.parse(row.payload);
  }
  list(): ResearchJob[] {
    return (this.store.db.query('SELECT payload FROM research_jobs ORDER BY rowid DESC LIMIT 200').all() as { payload: string }[]).map(r => {
      const job: ResearchJob = JSON.parse(r.payload);
      if (job.status === 'completed') {
        if (job.evidenceId) { this.checkCompleted(job, this.evidence(job.id)); job.evidenceIntegrity = 'verified-local'; }
        else job.evidenceIntegrity = 'legacy-unverified';
      }
      return job;
    });
  }
  catalog() { return { strategies: this.registry.list(), retention: this.limits, experiments: this.list().map(({ result, ...job }) => ({ ...job, verdict: result?.status, netPnl: result?.baseline?.netPnl })) }; }
  /** Exact supplied JSON value, plus the validated execution input. Not original HTTP/CSV bytes. No production data lookup. */
  evidence(id: string, attemptId?: string): ResearchEvidence {
    const job = this.readJob(id);
    const attempt = attemptId === undefined ? undefined : this.attempts(id).find(a => a.id === attemptId);
    if (attemptId !== undefined && !attempt) throw new Error('Unknown experiment attempt');
    const evidenceId = attempt ? attempt.evidenceId : job.evidenceId;
    if (!evidenceId) throw new Error('Exact input unavailable for legacy experiment; no reconstruction or synthetic fallback');
    const row = this.store.db.query('SELECT payload FROM research_evidence WHERE id=?').get(evidenceId) as { payload: string } | null;
    if (!row) throw new Error('Research evidence unavailable');
    const evidence: ResearchEvidence = JSON.parse(row.payload);
    if (evidence.id !== evidenceId || sha(evidence.originalJson) !== evidence.originalHash || researchHash(evidence.request) !== evidence.requestHash || researchHash(evidence.request.klines) !== evidence.datasetHash) throw new Error('Research evidence integrity check failed');
    const { hash, ...engine } = evidence.engine;
    if (researchHash(engine) !== hash || job.requestHash !== evidence.requestHash || job.engineHash !== hash || job.strategyHash !== evidence.strategyHash) throw new Error('Research evidence identity mismatch');
    // Normalize only structural defaults here, not current strategy defaults: historical artifacts
    // remain accessible after a strategy schema change. Supplied params must match retained values.
    const original = JSON.parse(evidence.originalJson);
    const normalizedOriginal = { ...original, params: { ...evidence.request.params, ...(original.params ?? {}) }, demo: original.demo === true };
    if (researchHash(normalizedOriginal) !== evidence.requestHash) throw new Error('Research original/normalized input integrity check failed');
    return evidence;
  }
  /** Recorded accepted submissions only: cache reuse is not a new independent evaluation. Rejected input/capacity is not counted. */
  attempts(jobId?: string): ResearchAttempt[] {
    if (jobId !== undefined && !/^[a-f0-9-]{36}$/.test(jobId)) throw new Error('Invalid experiment ID');
    const rows = (jobId ? this.store.db.query('SELECT payload FROM research_attempts WHERE job_id=? ORDER BY rowid').all(jobId) : this.store.db.query('SELECT payload FROM research_attempts ORDER BY rowid').all()) as { payload: string }[];
    return rows.map(r => JSON.parse(r.payload));
  }
  /** Explicitly executes again, bypassing cache, but only under identical installed engine/runtime/strategy. */
  rerun(id: string): ResearchJob {
    const evidence = this.evidence(id);
    if (evidence.engine.hash !== this.engine.hash || artifactHash(this.registry.get(evidence.request.strategyId)) !== evidence.strategyHash) throw new Error('Exact rerun unavailable: engine/runtime or strategy changed; retained input remains accessible');
    return this.enqueue(JSON.parse(evidence.originalJson), id);
  }
  /** Local corruption detection, not authentication against an actor able to rewrite this SQLite database. */
  private checkCache(job: ResearchJob, requestHash: string, strategyHash: string): void {
    const evidence = this.evidence(job.id);
    if (job.requestHash !== requestHash || job.strategyHash !== strategyHash || job.engineHash !== this.engine.hash ||
      researchHash(validateResearchRequest(JSON.parse(evidence.originalJson), this.registry)) !== requestHash) throw new Error('Research cache input integrity check failed');
    if (job.status === 'completed') this.checkCompleted(job, evidence);
    else if (job.result !== undefined) throw new Error('Research cache unfinished result integrity check failed');
  }
  private checkCompleted(job: ResearchJob, evidence: ResearchEvidence): void {
    const row = this.store.db.query('SELECT payload FROM research_result_seals WHERE job_id=?').get(job.id) as { payload: string } | null;
    const seal = row && JSON.parse(row.payload), result = job.result;
    if (!result || !seal || seal.evidenceId !== evidence.id || seal.requestHash !== evidence.requestHash || seal.engineHash !== evidence.engine.hash || seal.strategyHash !== evidence.strategyHash || seal.datasetHash !== evidence.datasetHash || seal.resultHash !== researchHash(result) ||
      result.requestHash !== evidence.requestHash || result.engineHash !== evidence.engine.hash || result.strategyHash !== evidence.strategyHash || result.datasetHash !== evidence.datasetHash || result.liveApproved !== false || result.label !== 'screen-only') throw new Error('Research cache result integrity check failed');
  }
  submit(raw: unknown): ResearchJob { return this.enqueue(raw); }
  private enqueue(raw: unknown, rerunOf?: string): ResearchJob {
    // Snapshot before dispatch so later mutation cannot affect durable input or worker evaluation.
    validateResearchRequest(raw, this.registry);
    const originalJson = JSON.stringify(raw);
    if (typeof originalJson !== 'string') throw new Error('Research input must be a JSON value');
    const request = validateResearchRequest(JSON.parse(originalJson), this.registry);
    const requestHash = researchHash(request), strategyHash = artifactHash(this.registry.get(request.strategyId));
    const fingerprint = researchHash({ version: 'research-jobs-v2', engineHash: this.engine.hash, requestHash, strategyHash });
    const now = new Date().toISOString();
    let existing: ResearchJob | undefined;
    let job!: ResearchJob;
    const evidence: ResearchEvidence = { version: 1, id: crypto.randomUUID(), createdAt: now, inputEncoding: 'json-value-utf8', originalJson, originalHash: sha(originalJson), request, requestHash, datasetHash: researchHash(request.klines), strategyHash, engine: this.engine, provenance: request.demo ? 'user-declared-synthetic-or-demo' : 'user-supplied-unverified', liveApproved: false };
    // Even cache hits retain their exact supplied JSON (different key order/default spelling may normalize identically).
    const payload = JSON.stringify(evidence), bytes = Buffer.byteLength(payload);
    // BEGIN IMMEDIATE serializes cache lookup and capacity reservation across SQLite connections.
    this.store.db.transaction(() => {
      existing = rerunOf ? undefined : (this.store.db.query('SELECT payload FROM research_jobs WHERE fingerprint=? ORDER BY rowid DESC').all(fingerprint) as { payload: string }[]).map(r => JSON.parse(r.payload) as ResearchJob).find(j => ['completed', 'queued', 'running'].includes(j.status));
      if (existing) this.checkCache(existing, requestHash, strategyHash);
      const usage = this.store.db.query('SELECT COUNT(*) AS count, COALESCE(SUM(bytes),0) AS bytes FROM research_evidence').get() as { count: number; bytes: number };
      const count = this.store.db.query('SELECT COUNT(*) AS count FROM research_attempts').get() as { count: number };
      if (bytes > this.limits.maxArtifactBytes || usage.bytes + bytes > this.limits.maxTotalArtifactBytes || usage.count >= this.limits.maxArtifacts || count.count >= this.limits.maxAttempts) throw new Error('Research evidence retention capacity reached; no input discarded and no worker started');
      const unfinished = (this.store.db.query('SELECT payload FROM research_jobs').all() as { payload: string }[]).some(row => live(JSON.parse(row.payload)));
      if (!existing && (this.active.size >= 1 || unfinished)) throw new Error('One research worker is already active; wait or cancel it first');
      job = existing || { engineHash: this.engine.hash, evidenceId: evidence.id, requestHash, strategyHash, ...(rerunOf ? { rerunOf } : {}), id: crypto.randomUUID(), status: 'queued', progress: 0, stage: 'Queued for isolated worker', createdAt: now, updatedAt: now, summary: { strategyId: request.strategyId, dataset: request.dataset.name, mode: request.mode } };
      const attempt: ResearchAttempt = { id: crypto.randomUUID(), jobId: job.id, evidenceId: evidence.id, createdAt: now, updatedAt: now, kind: existing ? 'cache-hit' : rerunOf ? 'rerun' : 'execution', status: existing ? 'cache-hit' : 'queued', ...(rerunOf ? { rerunOf } : {}) };
      this.store.db.query('INSERT INTO research_evidence VALUES (?,?,?)').run(evidence.id, bytes, payload);
      if (!existing) this.save(job, fingerprint);
      this.store.db.query('INSERT INTO research_attempts VALUES (?,?,?)').run(attempt.id, job.id, JSON.stringify(attempt));
    }).immediate();
    if (!existing) workerOwners.set(this.ownerKey, this);
    if (existing) return existing;
    let worker: Worker;
    try { worker = new Worker(new URL('./research-worker.ts', import.meta.url).href); }
    catch { workerOwners.delete(this.ownerKey); return this.save({ ...job, status: 'failed', stage: 'Worker could not start', error: 'Research worker initialization failed; no replay performed' }); }
    const cleanup = () => { const entry = this.active.get(job.id); if (entry) { clearTimeout(entry.timer); entry.worker.terminate(); this.active.delete(job.id); } if (workerOwners.get(this.ownerKey) === this) workerOwners.delete(this.ownerKey); };
    const fail = (stage: string, error: string) => { const current = this.get(job.id); if (live(current)) this.save({ ...current, status: 'failed', stage, error }); cleanup(); };
    const timer = setTimeout(() => fail('Worker time budget exceeded', 'Research exceeded 120 second budget; reduce dataset size'), 120000);
    this.active.set(job.id, { worker, timer });
    worker.onmessage = event => {
      const current = this.get(job.id);
      if (!live(current)) return;
      if (event.data.type === 'result') {
        const result = event.data.result as ResearchLabResult;
        if (result.engineHash !== job.engineHash || result.requestHash !== requestHash || result.strategyHash !== strategyHash || result.datasetHash !== evidence.datasetHash || result.liveApproved !== false) { fail('Worker identity mismatch', 'Worker did not execute retained engine/input/strategy'); return; }
        this.store.db.transaction(() => {
          this.store.db.query('INSERT INTO research_result_seals VALUES (?,?)').run(job.id, JSON.stringify({ evidenceId: evidence.id, requestHash, engineHash: this.engine.hash, strategyHash, datasetHash: evidence.datasetHash, resultHash: researchHash(result) }));
          this.save({ ...current, status: 'completed', progress: 100, stage: 'Screen complete; not trading approval', result });
        }).immediate();
        cleanup();
      } else if (event.data.type === 'error') fail('Evaluation failed', String(event.data.error).slice(0, 500));
      else if (event.data.type === 'progress') this.save({ ...current, status: 'running', progress: 15, stage: 'Evaluating; progress is stage-based, not an estimated completion percentage' });
    };
    worker.onerror = () => fail('Worker failed', 'Research worker failed; no trading authority granted');
    try { worker.postMessage({ request, expected: { engineHash: this.engine.hash, requestHash, strategyHash } }); }
    catch { fail('Worker dispatch failed', 'Research request could not be dispatched'); }
    return this.get(job.id);
  }
  cancel(id: string) {
    const job = this.get(id);
    if (!live(job)) return job;
    const entry = this.active.get(id);
    if (entry) { clearTimeout(entry.timer); entry.worker.terminate(); this.active.delete(id); }
    if (workerOwners.get(this.ownerKey) === this) workerOwners.delete(this.ownerKey);
    return this.save({ ...job, status: 'canceled', stage: 'Canceled by operator; no result claimed' });
  }
  close() { for (const id of [...this.active.keys()]) this.cancel(id); }
}
