import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store';
import { StrategyRegistry } from '../src/strategies/registry';
import { builtinStrategies, breakoutV1 } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';
import { ResearchJobs } from '../src/research-jobs';
import { researchHash } from '../src/research-lab';
import { ResearchTrials, type TrialAdmission, type TrialTerminalInput } from '../src/research-trials';
import { ResearchLabTrials } from '../src/research-lab-trials';
import { registeredFleetReplay, registeredLegacyBacktest } from '../src/research-trial-lanes';
import { replayStrategy } from '../src/backtest-replay';
import { defaultConfig } from '../src/domain';

// Isolation: temporary research DB + temporary registry per test; no operator data paths.
const temp = () => mkdtempSync(join(tmpdir(), 'algory-trial-lanes-'));
const registry = () => { const r = new StrategyRegistry(); for (const s of [...builtinStrategies, ...researchStrategies]) r.register(s); return r; };
const request = (overrides: Record<string, unknown> = {}) => ({ klines: Array.from({ length: 200 }, (_, i) => ({ openTime: 1700000000000 + i * 1000, closeTime: 1700000000999 + i * 1000, open: 100, high: 101, low: 99, close: 100, volume: 0 })), dataset: { name: 'fixture', venue: 'fixture', symbol: 'BTC', product: 'spot', declared: 'offline fixture only' }, strategyId: 'breakout-v1', params: {}, capital: 10000, feeBps: 2, spreadBps: 2, notionalPerOrderUsd: 100, mode: 'quick', ...overrides });
const waitFor = async (jobs: ResearchJobs, id: string) => {
  const deadline = Date.now() + 10000;
  while (['queued', 'running'].includes(jobs.get(id).status) && Date.now() < deadline) await Bun.sleep(20);
  return jobs.get(id);
};
class RefusingTrials extends ResearchTrials { admit(_: TrialAdmission): never { throw new Error('disk full'); } }
class UnsealableTrials extends ResearchTrials { finish(_: string, __: TrialTerminalInput): never { throw new Error('registry write failed'); } }

test('Research Lab: execution admitted and bound before the worker, terminal derived from research_jobs; cache hit and exact rerun are distinct kinds', async () => {
  const dir = temp(), store = new Store(join(dir, 'terminal.sqlite')), reg = registry(), jobs = new ResearchJobs(store, reg), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  const lab = new ResearchLabTrials(store, reg, jobs, trials);
  try {
    const job = lab.submit(request());
    const [admitted] = trials.list();
    expect(admitted).toMatchObject({ lane: 'research-lab', kind: 'execution', status: 'started', candidateCount: 1 });
    expect(admitted.external).toMatchObject({ system: 'research-jobs', id: job.id, ref: { attemptId: jobs.attempts(job.id)[0].id } });
    const done = await waitFor(jobs, job.id); expect(done.status).toBe('completed');
    lab.sync();
    const sealed = trials.get(admitted.id);
    const seal = JSON.parse((store.db.query('SELECT payload FROM research_result_seals WHERE job_id=?').get(job.id) as { payload: string }).payload);
    expect(sealed.terminal).toMatchObject({ status: 'inconclusive', outcome: done.result!.status, resultSha256: seal.resultHash, reconciled: true, recordedBy: 'research-jobs-sync' });
    expect(sealed.inputs.find(i => i.role === 'klines')!.sha256).toBe(done.result!.datasetHash);
    expect((sealed.identity as any).inputDigest).toBe(done.result!.requestHash);
    expect((sealed.identity as any).engine.hash).toBe(done.engineHash);

    expect(lab.submit(request()).id).toBe(job.id); // cache hit
    const cache = trials.list()[0];
    expect(cache).toMatchObject({ kind: 'cache-hit', status: 'not-evaluated', identity: { refs: { cacheOfJob: job.id, cacheOfTrial: admitted.id } } });
    const rerun = lab.rerun(job.id);
    expect(rerun.rerunOf).toBe(job.id);
    await waitFor(jobs, rerun.id); lab.sync();
    const rerunTrial = trials.list()[0];
    expect(rerunTrial).toMatchObject({ kind: 'rerun', status: 'inconclusive', identity: { refs: { rerunOfJob: job.id, rerunOfTrial: admitted.id } } });
    expect(rerunTrial.evaluationHash).toBe(admitted.evaluationHash);
    expect(trials.summary().totals).toMatchObject({ independentCandidateEvaluations: 1, exactRerunCandidateEvaluations: 1, cacheHitGroups: 1 });
    // Existing attempts API is unchanged.
    expect(jobs.attempts().map(a => a.kind)).toEqual(['execution', 'cache-hit', 'rerun']);
    const cancelled = lab.submit(request({ demo: true }));
    expect(lab.cancel(cancelled.id).status).toBe('canceled');
    expect(trials.list()[0]).toMatchObject({ status: 'cancelled' });
  } finally { jobs.close(); store.db.close(); trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Research Lab fails closed: no registry or a failed admission means no job, attempt or worker', () => {
  const dir = temp(), store = new Store(':memory:'), reg = registry(), jobs = new ResearchJobs(store, reg);
  const refusing = new RefusingTrials(join(dir, 'trials.sqlite')), trials = new ResearchTrials(join(dir, 'real.sqlite'));
  const smallStore = new Store(':memory:'), bounded = new ResearchJobs(smallStore, reg, { maxArtifactBytes: 100 });
  try {
    expect(() => new ResearchLabTrials(store, reg, jobs, null).submit(request())).toThrow('registry unavailable');
    expect(() => new ResearchLabTrials(store, reg, jobs, refusing).submit(request())).toThrow('disk full');
    expect(jobs.list()).toHaveLength(0); expect(jobs.attempts()).toHaveLength(0);
    // Rejected input is not admitted.
    const lab = new ResearchLabTrials(store, reg, jobs, trials);
    expect(() => lab.submit({ ...request(), strategyId: 'nope-v9' })).toThrow();
    expect(trials.list()).toHaveLength(0);
    // A predictable single-worker refusal is not admitted; an unpredicted downstream refusal is recorded not-started.
    const live = lab.submit(request());
    expect(() => lab.submit(request({ demo: true }))).toThrow('already active');
    expect(trials.list()).toHaveLength(1);
    jobs.cancel(live.id);
    const boundedLab = new ResearchLabTrials(smallStore, reg, bounded, trials);
    expect(() => boundedLab.submit(request())).toThrow('retention capacity');
    expect(trials.list()[0]).toMatchObject({ status: 'not-started', terminal: { error: { kind: 'research-jobs-refused' } } });
    expect(bounded.list()).toHaveLength(0);
  } finally { bounded.close(); smallStore.db.close(); trials.close(); jobs.close(); store.db.close(); refusing.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Research Lab: pre-registry jobs stay unregistered; their cache hits and reruns say so instead of inventing trial IDs', async () => {
  const dir = temp(), store = new Store(':memory:'), reg = registry(), jobs = new ResearchJobs(store, reg), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    const legacy = jobs.submit(request()); // direct, as before this registry existed
    await waitFor(jobs, legacy.id);
    const lab = new ResearchLabTrials(store, reg, jobs, trials);
    expect(trials.list()).toHaveLength(0);
    expect(lab.submit(request()).id).toBe(legacy.id);
    expect(trials.list()[0].identity.refs).toEqual({ cacheOfJob: legacy.id, cacheOfTrial: null });
    const rerun = lab.rerun(legacy.id); await waitFor(jobs, rerun.id); lab.sync();
    expect(trials.list()[0]).toMatchObject({ kind: 'rerun', identity: { refs: { rerunOfJob: legacy.id, rerunOfTrial: null } } });
    expect(jobs.evidence(legacy.id).originalJson).toBe(JSON.stringify(request())); // legacy export unchanged
  } finally { jobs.close(); store.db.close(); trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Research Lab: interrupted server and an unrecorded completion are reconciled honestly after restart', async () => {
  const dir = temp(), dbPath = join(dir, 'terminal.sqlite'), trialsPath = join(dir, 'trials.sqlite');
  // 1. Crash while the worker runs: child exits without closing anything.
  const script = join(dir, 'crash.ts');
  writeFileSync(script, `import { Store } from ${JSON.stringify(resolve('src/store.ts'))};
    import { StrategyRegistry } from ${JSON.stringify(resolve('src/strategies/registry.ts'))};
    import { builtinStrategies } from ${JSON.stringify(resolve('src/strategies/builtin.ts'))};
    import { researchStrategies } from ${JSON.stringify(resolve('src/strategies/research.ts'))};
    import { ResearchJobs } from ${JSON.stringify(resolve('src/research-jobs.ts'))};
    import { ResearchTrials } from ${JSON.stringify(resolve('src/research-trials.ts'))};
    import { ResearchLabTrials } from ${JSON.stringify(resolve('src/research-lab-trials.ts'))};
    const reg = new StrategyRegistry(); for (const s of [...builtinStrategies, ...researchStrategies]) reg.register(s);
    const store = new Store(${JSON.stringify(dbPath)}), jobs = new ResearchJobs(store, reg);
    new ResearchLabTrials(store, reg, jobs, new ResearchTrials(${JSON.stringify(trialsPath)})).submit(${JSON.stringify(request())});
    process.kill(process.pid, 'SIGKILL');`);
  await Bun.spawn([process.execPath, script], { stdout: 'ignore', stderr: 'ignore' }).exited;
  const store = new Store(dbPath), reg = registry(), jobs = new ResearchJobs(store, reg), trials = new ResearchTrials(trialsPath);
  const unsealable = new UnsealableTrials(trialsPath);
  try {
    expect(trials.list()[0].status).toBe('started');
    expect(trials.reconcileDeadOwners().skippedResearchLab).toHaveLength(1); // left to research_jobs reconciliation
    const lab = new ResearchLabTrials(store, reg, jobs, trials); // startup sync
    expect(trials.list()[0].terminal).toMatchObject({ status: 'interrupted', reconciled: true });
    // 2. Completion whose registry seal could not be written.
    const blind = new ResearchLabTrials(store, reg, jobs, unsealable);
    const job = blind.submit(request({ demo: true }));
    await waitFor(jobs, job.id); blind.sync();
    expect(trials.list()[0].status).toBe('started');
    lab.sync();
    expect(trials.list()[0].terminal).toMatchObject({ status: 'inconclusive', reconciled: true, resultRef: `research_jobs:${job.id}` });
    // A cache hit whose seal was lost is never later reconciled as an evaluation.
    expect(blind.submit(request({ demo: true })).id).toBe(job.id);
    expect(trials.list()[0]).toMatchObject({ kind: 'cache-hit', status: 'started' });
    lab.sync();
    expect(trials.list()[0]).toMatchObject({ kind: 'cache-hit', status: 'not-evaluated' });
  } finally { jobs.close(); store.db.close(); trials.close(); unsealable.close(); rmSync(dir, { recursive: true, force: true }); }
});

const market = { symbol: 'BTC', market_id: 0, supported_price_decimals: 2, supported_size_decimals: 4 };
const BASE = Date.parse('2026-10-27T00:00:00Z');
const bookFrame = (offsetMs: number, nonce: number, price: number, snapshot = false, prevPrice = 0) => JSON.stringify({
  type: snapshot ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:0', timestamp: BASE + offsetMs,
  order_book: { code: 200, nonce, ...(snapshot ? {} : { begin_nonce: nonce - 1 }),
    bids: snapshot ? [{ price: price.toFixed(2), size: '5.0000' }] : [...(prevPrice && prevPrice !== price ? [{ price: prevPrice.toFixed(2), size: '0.0000' }] : []), { price: price.toFixed(2), size: '5.0000' }],
    asks: snapshot ? [{ price: (price + 0.2).toFixed(2), size: '5.0000' }] : [...(prevPrice && prevPrice !== price ? [{ price: (prevPrice + 0.2).toFixed(2), size: '0.0000' }] : []), { price: (price + 0.2).toFixed(2), size: '5.0000' }] } });
const capture = () => {
  const frames = [{ clock: { wall: BASE, mono: 0 }, raw: bookFrame(0, 1, 100, true) }];
  let nonce = 2, price = 100;
  for (let i = 1; i <= 40; i++) frames.push({ clock: { wall: BASE + i * 1000, mono: i * 1000 }, raw: bookFrame(i * 1000, nonce++, 100, false, price) });
  for (const target of [102, 102, 102, 102, 97, 97, 97]) { const i = nonce - 1; frames.push({ clock: { wall: BASE + i * 1000, mono: i * 1000 }, raw: bookFrame(i * 1000, nonce, target, false, price) }); price = target; nonce++; }
  return { manifest: { markets: [market], staleMs: 5000, marketStats: false }, frames, sha256: 'c'.repeat(64) } as any;
};
const body = { symbol: 'BTC', strategyId: 'breakout-v1', params: { lookbackSeconds: 60, stopPct: 0.006, takeProfitPct: 0.012 }, leverage: 2, notionalPerOrderUsd: 1000 };

test('fleet capture replay and legacy backtest admit before scoring, seal results, and never score behind a registry failure', () => {
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite')), reg = new StrategyRegistry(); reg.register(breakoutV1);
  const refusing = new RefusingTrials(join(dir, 'refusing.sqlite'));
  const runs: unknown[] = [], saveRun = (r: unknown) => { runs.push(r); return crypto.randomUUID(); };
  let replays = 0;
  const spy: typeof replayStrategy = input => { replays++; expect(trials.list()[0].status).toBe('started'); return replayStrategy(input); };
  try {
    const out = registeredFleetReplay({ trials, registry: reg, capture: capture(), captureId: crypto.randomUUID(), body, saveRun, replay: spy });
    expect(replays).toBe(1); expect(out.trial.terminalRecorded).toBe(true);
    const g = trials.get(out.trial.id);
    expect(g).toMatchObject({ lane: 'fleet-capture-replay', status: 'completed', terminal: { resultSha256: researchHash(out.result), resultRef: `runs:${out.id}` } });
    expect(g.inputs[0]).toMatchObject({ role: 'capture', sha256: 'c'.repeat(64), count: capture().frames.length });
    expect(g.candidates[0].params).toEqual(body.params);
    expect((g.identity as any).engine.sources.map((s: any) => s.file)).toContain('src/replay-funding.ts');

    for (const t of [null, refusing]) {
      expect(() => registeredFleetReplay({ trials: t, registry: reg, capture: capture(), captureId: crypto.randomUUID(), body, saveRun, replay: spy })).toThrow();
      expect(() => registeredLegacyBacktest({ trials: t, body: { config: { ...defaultConfig, asset: 'crypto' } }, saveRun, run: () => { replays++; throw new Error('must not run'); } })).toThrow();
    }
    expect(replays).toBe(1); expect(runs).toHaveLength(1);
    expect(() => registeredFleetReplay({ trials, registry: reg, capture: capture(), captureId: crypto.randomUUID(), body: { ...body, capital: 5 }, saveRun })).toThrow('capital');
    expect(trials.list()[0]).toMatchObject({ status: 'failed', terminal: { error: { kind: 'replay-failed' } } });
    expect(() => registeredFleetReplay({ trials, registry: reg, capture: capture(), captureId: crypto.randomUUID(), body: { ...body, strategyId: 'unknown-v1' }, saveRun })).toThrow('Unknown strategy');
    expect(trials.list()).toHaveLength(2); // rejected input is not an evaluation

    const legacy = registeredLegacyBacktest({ trials, body: { config: { ...defaultConfig, asset: 'crypto' } }, saveRun });
    expect(trials.get(legacy.trial.id)).toMatchObject({ lane: 'legacy-domain-backtest', status: 'completed', terminal: { outcome: 'synthetic-demo', resultRef: `runs:${legacy.id}` } });
    expect(() => registeredLegacyBacktest({ trials, body: { config: { ...defaultConfig, riskPct: 0.5 } }, saveRun })).toThrow('riskPct');
    expect(trials.list()).toHaveLength(3);
  } finally { trials.close(); refusing.close(); rmSync(dir, { recursive: true, force: true }); }
});
