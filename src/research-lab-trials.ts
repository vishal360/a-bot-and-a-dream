/** Research Lab lane of the shared trials registry (docs/RESEARCH_TRIALS.md).
 *
 *  Wraps ResearchJobs WITHOUT modifying it: research-jobs.ts, research-lab.ts and the
 *  worker are hashed into the Research Lab engine identity, so editing them would make
 *  every retained job's exact rerun and cache reuse unavailable. Per-job input/results
 *  stay in the terminal database; the registry row cross-references job/attempt/evidence.
 *
 *  Order per submission: validate -> predict cache hit -> ADMIT to registry -> submit
 *  (ResearchJobs reserves the job and spawns the worker) -> bind job reference. If
 *  admission fails, ResearchJobs is never called, so no job, attempt or worker exists.
 *  Terminal status is derived from research_jobs by sync() (startup, cancel, reads and a
 *  server timer): the two databases are never claimed to commit atomically. */
import type { Store } from './store';
import { artifactHash, type StrategyRegistry } from './strategies/registry';
import { researchEngineIdentity, researchHash, validateResearchRequest, type ResearchLabRequest } from './research-lab';
import type { ResearchJob, ResearchJobs } from './research-jobs';
import { databaseKey, sha256Hex, type ResearchTrials, type TrialGroup, type TrialKind, type TrialTerminalInput } from './research-trials';

const live = (status: string) => status === 'queued' || status === 'running';
const UNBOUND_GRACE_MS = 60000;

export class ResearchLabTrials {
  readonly dbKey: string;
  private readonly engine = researchEngineIdentity();
  /** `trials` null means the registry could not be opened: every new evaluation is refused. */
  constructor(private store: Store, private registry: StrategyRegistry, private jobs: ResearchJobs, private trials: ResearchTrials | null) {
    this.dbKey = databaseKey(store.db);
    if (trials) try { this.sync(); } catch (error) { console.error(`Research trial sync failed: ${(error as Error).message}`); }
  }
  private get entry() { return `research-jobs:${this.dbKey}`; }
  private require(): ResearchTrials {
    if (!this.trials) throw new Error('Research trial registry unavailable; no evaluation started');
    return this.trials;
  }
  submit(raw: unknown): ResearchJob {
    // Same snapshot/normalization as ResearchJobs.enqueue; invalid input is rejected uncounted.
    validateResearchRequest(raw, this.registry);
    const originalJson = JSON.stringify(raw);
    if (typeof originalJson !== 'string') throw new Error('Research input must be a JSON value');
    return this.dispatch(validateResearchRequest(JSON.parse(originalJson), this.registry), originalJson, () => this.jobs.submit(raw));
  }
  rerun(id: string): ResearchJob {
    const evidence = this.jobs.evidence(id);
    if (evidence.engine.hash !== this.engine.hash || artifactHash(this.registry.get(evidence.request.strategyId)) !== evidence.strategyHash) throw new Error('Exact rerun unavailable: engine/runtime or strategy changed; retained input remains accessible');
    const source = this.trialFor(id);
    return this.dispatch(evidence.request, evidence.originalJson, () => this.jobs.rerun(id), { rerunOfJob: id, rerunOfTrial: source?.id ?? null });
  }
  cancel(id: string): ResearchJob { const job = this.jobs.cancel(id); this.sync(); return job; }
  /** Registry group of the execution/rerun that produced a job, if it was registered. */
  trialFor(jobId: string): TrialGroup | undefined {
    return this.trials?.findByExternal('research-jobs', this.dbKey, jobId).find(g => g.kind !== 'cache-hit');
  }
  private dispatch(request: ResearchLabRequest, originalJson: string, call: () => ResearchJob, rerun?: { rerunOfJob: string; rerunOfTrial: string | null }): ResearchJob {
    const trials = this.require();
    const requestHash = researchHash(request), strategyHash = artifactHash(this.registry.get(request.strategyId));
    const fingerprint = researchHash({ version: 'research-jobs-v2', engineHash: this.engine.hash, requestHash, strategyHash });
    const rows = this.store.db.query('SELECT payload FROM research_jobs').all() as { payload: string }[];
    const jobs = rows.map(r => JSON.parse(r.payload) as ResearchJob);
    const cached = rerun ? undefined : (this.store.db.query('SELECT payload FROM research_jobs WHERE fingerprint=? ORDER BY rowid DESC').all(fingerprint) as { payload: string }[])
      .map(r => JSON.parse(r.payload) as ResearchJob).find(j => ['completed', 'queued', 'running'].includes(j.status));
    // Pre-check the single-worker reservation so a predictable refusal is not admitted.
    if (!cached && jobs.some(j => live(j.status))) throw new Error('One research worker is already active; wait or cancel it first');
    const kind: TrialKind = cached ? 'cache-hit' : rerun ? 'rerun' : 'execution';
    const group = trials.admit({
      lane: 'research-lab', kind, entry: this.entry,
      candidates: [{ strategyId: request.strategyId, params: request.params, artifactHash: strategyHash }],
      inputs: [
        { role: 'klines', ref: 'normalized-request-klines', sha256: researchHash(request.klines), count: request.klines.length },
        { role: 'original-json', ref: 'submitted-json-value', sha256: sha256Hex(originalJson), bytes: Buffer.byteLength(originalJson) },
      ],
      membership: { mode: 'single' },
      config: { mode: request.mode, capital: request.capital, feeBps: request.feeBps, spreadBps: request.spreadBps, notionalPerOrderUsd: request.notionalPerOrderUsd, demo: request.demo === true,
        dataset: { name: request.dataset.name, venue: request.dataset.venue, symbol: request.dataset.symbol, product: request.dataset.product, declaredSha256: sha256Hex(request.dataset.declared) },
        provenance: request.demo ? 'user-declared-synthetic-or-demo' : 'user-supplied-unverified' },
      inputDigest: requestHash, engine: this.engine,
      refs: rerun ?? (cached ? { cacheOfJob: cached.id, cacheOfTrial: this.trialFor(cached.id)?.id ?? null } : {}),
    });
    let job: ResearchJob;
    try { job = call(); }
    catch (error) {
      this.safeFinish(group.id, { status: 'not-started', error, errorKind: 'research-jobs-refused', note: 'ResearchJobs refused the submission; no worker was started.' });
      throw error;
    }
    const attempt = this.jobs.attempts(job.id).at(-1);
    const servedFromCache = attempt?.kind === 'cache-hit';
    try {
      trials.bind(group.id, { system: 'research-jobs', db: this.dbKey, id: job.id, ref: { attemptId: attempt?.id ?? null, evidenceId: attempt?.evidenceId ?? null } });
    } catch (error) {
      // Fail closed: without the cross-reference the terminal cannot be derived, so stop scoring.
      if (!servedFromCache) this.jobs.cancel(job.id);
      throw new Error(`Research trial registry could not record the job reference; worker canceled: ${(error as Error).message}`);
    }
    if (servedFromCache !== (kind === 'cache-hit')) {
      // Prediction disagreed with ResearchJobs (unsupported concurrent owner). Never let an
      // evaluation run under a cache-hit admission, nor count a cache hit as an execution.
      if (!servedFromCache) this.jobs.cancel(job.id);
      this.safeFinish(group.id, { status: 'not-started', errorKind: 'cache-prediction-mismatch', error: 'cache prediction mismatch', note: servedFromCache ? 'Served from cache; not an evaluation.' : 'Unadmitted execution canceled.' });
      throw new Error('Research cache state changed during submission; retry');
    }
    if (kind === 'cache-hit') this.safeFinish(group.id, { status: 'not-evaluated', resultRef: `research_jobs:${job.id}`, note: 'Served from an existing Research Lab job; not a new independent evaluation.' });
    else if (job.engineHash !== this.engine.hash || job.requestHash !== requestHash || job.strategyHash !== strategyHash) {
      this.jobs.cancel(job.id);
      this.sync();
      throw new Error('Research job identity differs from the admitted trial identity; worker canceled');
    }
    else this.sync();
    return job; // exactly what ResearchJobs returned (response compatibility)
  }
  private safeFinish(id: string, terminal: TrialTerminalInput) {
    try { this.trials?.finish(id, { recordedBy: 'research-lab', ...terminal }); } catch { /* left started; sync/reconcile reports it */ }
  }
  /** Derive terminal states for this research database's started groups from research_jobs.
   *  Non-atomic by design: every derived terminal is marked reconciled. */
  sync(): number {
    if (!this.trials) return 0;
    let sealed = 0;
    for (const group of this.trials.started({ lane: 'research-lab' })) {
      if (group.external ? group.external.db !== this.dbKey : group.owner.entry !== this.entry) continue;
      let terminal: TrialTerminalInput | null = null;
      if (!group.external) {
        if (Date.now() - Date.parse(group.admittedAt) < UNBOUND_GRACE_MS) continue;
        terminal = { status: 'interrupted', note: 'Admitted, but the research job reference was never recorded; whether a worker started is unknown.' };
      } else {
        if (group.kind === 'cache-hit') terminal = { status: 'not-evaluated', resultRef: `research_jobs:${group.external.id}`, note: 'Served from an existing Research Lab job; not a new independent evaluation.' };
        else try { terminal = this.terminalFor(this.jobs.get(group.external.id)); }
        catch (error) {
          terminal = /Unknown experiment/.test((error as Error).message)
            ? { status: 'interrupted', note: 'Referenced research job is absent from this research database.' }
            : { status: 'failed', error, errorKind: 'research-integrity-check-failed' };
        }
      }
      if (!terminal) continue;
      try { this.trials.finish(group.id, { ...terminal, recordedBy: 'research-jobs-sync', reconciled: true }); sealed++; } catch { /* concurrent seal or registry error */ }
    }
    return sealed;
  }
  private terminalFor(job: ResearchJob): TrialTerminalInput | null {
    if (live(job.status)) return null;
    if (job.status === 'canceled') return { status: 'cancelled', note: 'Canceled; no result claimed.' };
    if (job.status === 'failed') {
      if (/Interrupted by server restart/.test(job.stage)) return { status: 'interrupted', note: 'Research worker interrupted by server restart; no result claimed.' };
      if (/Worker could not start/.test(job.stage)) return { status: 'not-started', error: job.error ?? job.stage, errorKind: 'worker-start-failed' };
      return { status: 'failed', error: job.error ?? job.stage, errorKind: 'research-evaluation-failed' };
    }
    const result = job.result!;
    return { status: result.status === 'insufficient' ? 'inconclusive' : 'completed', outcome: result.status, resultSha256: researchHash(result), resultRef: `research_jobs:${job.id}`,
      metrics: { netPnl: result.baseline?.netPnl ?? null, trades: result.baseline?.tradeCount ?? null, folds: result.folds.length } };
  }
}
