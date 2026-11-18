import { test, expect } from 'bun:test';
import { Store } from '../src/store';
import { StrategyRegistry } from '../src/strategies/registry';
import { builtinStrategies } from '../src/strategies/builtin';
import { researchStrategies } from '../src/strategies/research';
import { ResearchJobs } from '../src/research-jobs';
import { researchHash } from '../src/research-lab';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const waitFor = async (jobs: ResearchJobs, id: string) => {
  const deadline = Date.now() + 10000;
  while (['queued', 'running'].includes(jobs.get(id).status) && Date.now() < deadline) await Bun.sleep(20);
  return jobs.get(id);
};
const registry = () => { const r = new StrategyRegistry(); for (const s of [...builtinStrategies, ...researchStrategies]) r.register(s); return r; };
const request = () => ({ klines: Array.from({ length: 200 }, (_, i) => ({ openTime: 1700000000000 + i * 1000, closeTime: 1700000000999 + i * 1000, open: 100, high: 101, low: 99, close: 100, volume: 0 })), dataset: { name: 'fixture', venue: 'fixture', symbol: 'BTC', product: 'spot', declared: 'offline fixture only' }, strategyId: 'breakout-v1', params: {}, capital: 10000, feeBps: 2, spreadBps: 2, notionalPerOrderUsd: 100, mode: 'quick' });
test('durable research workers complete, cache exact requests, preserve catalog and never authorize trading', async () => {
  const store = new Store(':memory:'), jobs = new ResearchJobs(store, registry());
  try {
    const job = jobs.submit(request());
    const done = await waitFor(jobs, job.id); expect(done.status, done.error).toBe('completed'); expect(done.result?.liveApproved).toBe(false);
    expect(jobs.submit(request()).id).toBe(job.id); expect(jobs.catalog().experiments).toHaveLength(1);
    expect(jobs.cancel(job.id).status).toBe('completed'); expect(() => jobs.get('../../vault')).toThrow('Invalid');
  } finally { jobs.close(); store.db.close(); }
});
test('exact input survives disk reopen; explicit rerun executes and cache hits count separately', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-evidence-')), path = join(dir, 'fixture.sqlite');
  let store = new Store(path), jobs = new ResearchJobs(store, registry());
  try {
    const raw = { ...request(), demo: true }, original = JSON.stringify(raw);
    const job = jobs.submit(raw);
    raw.klines[0].close = 100.5;
    const first = await waitFor(jobs, job.id);
    expect(first.status, first.error).toBe('completed');
    expect(jobs.evidence(job.id).originalJson).toBe(original);
    expect(jobs.evidence(job.id).requestHash).toBe(first.result!.requestHash);
    expect(jobs.evidence(job.id).provenance).toBe('user-declared-synthetic-or-demo');
    const reordered = Object.fromEntries(Object.entries(JSON.parse(original)).reverse());
    expect(jobs.submit(reordered).id).toBe(job.id);
    const attempts = jobs.attempts(job.id);
    expect(attempts.map(a => [a.kind, a.status])).toEqual([['execution', 'completed'], ['cache-hit', 'cache-hit']]);
    expect(jobs.evidence(job.id, attempts[1].id).originalJson).toBe(JSON.stringify(reordered));
    expect(jobs.evidence(job.id).requestHash).toBe(researchHash(jobs.evidence(job.id).request));
    jobs.close(); store.db.close(); store = new Store(path); jobs = new ResearchJobs(store, registry());
    expect(jobs.evidence(job.id).originalJson).toBe(original);
    const rerun = jobs.rerun(job.id); expect(rerun.id).not.toBe(job.id); expect(rerun.rerunOf).toBe(job.id);
    const replayed = await waitFor(jobs, rerun.id); expect(replayed.result).toEqual(first.result);
    expect(jobs.attempts(rerun.id)[0]).toMatchObject({ kind: 'rerun', status: 'completed', rerunOf: job.id });
  } finally { jobs.close(); store.db.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('retention bounds reject before dispatch and never evict exact inputs', () => {
  const store = new Store(':memory:'), jobs = new ResearchJobs(store, registry(), { maxArtifacts: 1 });
  try {
    const job = jobs.submit(request()); jobs.cancel(job.id);
    expect(() => jobs.submit(request())).toThrow('retention capacity');
    expect(jobs.attempts()).toHaveLength(1); expect(jobs.evidence(job.id).request.klines).toHaveLength(200);
    expect(jobs.attempts(job.id)[0].status).toBe('canceled');
  } finally { jobs.close(); store.db.close(); }
  const small = new Store(':memory:'), bounded = new ResearchJobs(small, registry(), { maxArtifactBytes: 100 });
  try { expect(() => bounded.submit(request())).toThrow('retention capacity'); expect(bounded.list()).toHaveLength(0); }
  finally { bounded.close(); small.db.close(); }
});
test('tampered evidence and changed identity cannot produce exact reruns; legacy inputs unavailable', () => {
  const store = new Store(':memory:'), jobs = new ResearchJobs(store, registry());
  try {
    const job = jobs.submit(request()); jobs.cancel(job.id);
    const evidence = jobs.evidence(job.id);
    const alternateOriginal = JSON.stringify({ ...request(), demo: true });
    store.db.query('UPDATE research_evidence SET payload=? WHERE id=?').run(JSON.stringify({ ...evidence, originalJson: alternateOriginal, originalHash: new Bun.CryptoHasher('sha256').update(alternateOriginal).digest('hex') }), evidence.id);
    expect(() => jobs.evidence(job.id)).toThrow('original/normalized'); expect(() => jobs.rerun(job.id)).toThrow('original/normalized');
    store.db.query('UPDATE research_evidence SET payload=? WHERE id=?').run(JSON.stringify({ ...evidence, originalJson: '{}' }), evidence.id);
    expect(() => jobs.evidence(job.id)).toThrow('integrity');
    store.db.query('UPDATE research_evidence SET payload=? WHERE id=?').run(JSON.stringify(evidence), evidence.id);
    const changed = new StrategyRegistry();
    for (const strategy of [...builtinStrategies, ...researchStrategies]) changed.register({ ...strategy, description: strategy.description + ' changed fixture' });
    const changedJobs = new ResearchJobs(store, changed);
    expect(() => changedJobs.rerun(job.id)).toThrow('strategy changed'); changedJobs.close();
    store.db.query('UPDATE research_jobs SET payload=? WHERE id=?').run(JSON.stringify({ ...jobs.get(job.id), evidenceId: undefined }), job.id);
    expect(() => jobs.evidence(job.id)).toThrow('legacy');
  } finally { jobs.close(); store.db.close(); }
});
test('cache reuse fails closed for corrupt retained evidence, result content, result identities or missing seal', async () => {
  const store = new Store(':memory:'), jobs = new ResearchJobs(store, registry());
  try {
    const job = await waitFor(jobs, jobs.submit(request()).id); expect(job.status).toBe('completed');
    const evidence = jobs.evidence(job.id);
    const mutate = (value: unknown) => store.db.query('UPDATE research_jobs SET payload=? WHERE id=?').run(JSON.stringify(value), job.id);
    store.db.query('UPDATE research_evidence SET payload=? WHERE id=?').run(JSON.stringify({ ...evidence, originalJson: '{}' }), evidence.id);
    expect(() => jobs.submit(request())).toThrow('integrity'); expect(jobs.attempts()).toHaveLength(1);
    store.db.query('UPDATE research_evidence SET payload=? WHERE id=?').run(JSON.stringify(evidence), evidence.id);
    mutate({ ...job, result: { ...job.result!, status: 'screen-positive', warnings: ['corrupt completed result'] } });
    expect(() => jobs.submit(request())).toThrow('result integrity');
    expect(() => jobs.get(job.id)).toThrow('result integrity');
    expect(() => jobs.list()).toThrow('result integrity'); expect(() => jobs.catalog()).toThrow('result integrity');
    mutate({ ...job, result: { ...job.result!, requestHash: '0'.repeat(64) } });
    expect(() => jobs.submit(request())).toThrow('result integrity');
    mutate(job); expect(jobs.submit(request()).id).toBe(job.id);
    store.db.query('DELETE FROM research_result_seals WHERE job_id=?').run(job.id);
    expect(() => jobs.submit(request())).toThrow('result integrity'); expect(jobs.attempts()).toHaveLength(2);
  } finally { jobs.close(); store.db.close(); }
});
test('legacy completed results remain viewable explicitly unverified and cannot rerun', () => {
  const store = new Store(':memory:'), jobs = new ResearchJobs(store, registry()), id = crypto.randomUUID();
  try {
    store.db.query('INSERT INTO research_jobs VALUES (?,?,?)').run(id, 'legacy', JSON.stringify({ id, status: 'completed', progress: 100, stage: 'legacy', createdAt: '', updatedAt: '', summary: { strategyId: 'breakout-v1', dataset: 'legacy', mode: 'quick' }, result: { liveApproved: false, status: 'insufficient' } }));
    expect(jobs.get(id).evidenceIntegrity).toBe('legacy-unverified'); expect(jobs.catalog().experiments[0].evidenceIntegrity).toBe('legacy-unverified');
    expect(() => jobs.rerun(id)).toThrow('legacy');
  } finally { jobs.close(); store.db.close(); }
});
test('two connections enforce shared retention and worker reservation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-retention-')), path = join(dir, 'fixture.sqlite');
  const one = new Store(path), two = new Store(path), first = new ResearchJobs(one, registry(), { maxArtifacts: 1 }), second = new ResearchJobs(two, registry(), { maxArtifacts: 1 });
  try {
    const job = first.submit(request());
    expect(() => second.submit(request())).toThrow('retention capacity');
    expect(second.attempts()).toHaveLength(1); first.cancel(job.id);
    expect(() => second.submit({ ...request(), demo: true })).toThrow('retention capacity');
  } finally { first.close(); second.close(); one.db.close(); two.db.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('worker rejects registry mismatch instead of attributing results to another strategy', async () => {
  const store = new Store(':memory:'), changed = new StrategyRegistry();
  for (const strategy of [...builtinStrategies, ...researchStrategies]) changed.register({ ...strategy, description: strategy.description + ' parent-only fixture' });
  const jobs = new ResearchJobs(store, changed);
  try {
    const done = await waitFor(jobs, jobs.submit(request()).id);
    expect(done.status).toBe('failed'); expect(done.error).toContain('identity mismatch'); expect(done.result).toBeUndefined();
    expect(jobs.attempts(done.id)[0].status).toBe('failed');
  } finally { jobs.close(); store.db.close(); }
});
test('restart reconciles older jobs outside catalog window and their explicit attempts', () => {
  const store = new Store(':memory:'), jobs = new ResearchJobs(store, registry());
  try {
    const job = jobs.submit(request()); jobs.cancel(job.id);
    store.db.query('UPDATE research_jobs SET payload=? WHERE id=?').run(JSON.stringify({ ...job, status: 'running' }), job.id);
    for (let i = 0; i < 201; i++) {
      const id = crypto.randomUUID();
      store.db.query('INSERT INTO research_jobs VALUES (?,?,?)').run(id, 'legacy-fixture', JSON.stringify({ ...job, id, status: 'failed', evidenceId: undefined }));
    }
    const recovered = new ResearchJobs(store, registry());
    expect(recovered.list().some(j => j.id === job.id)).toBe(false); expect(recovered.get(job.id).status).toBe('failed');
    expect(recovered.attempts(job.id)[0].status).toBe('failed'); recovered.close();
  } finally { jobs.close(); store.db.close(); }
});
test('cancel terminates actual worker; restart marks interrupted persisted work failed without replay', () => {
  const store = new Store(':memory:'), r = registry(), jobs = new ResearchJobs(store, r);
  try {
    const job = jobs.submit(request()); expect(jobs.cancel(job.id).status).toBe('canceled');
    const row = store.db.query('SELECT payload FROM research_jobs WHERE id=?').get(job.id) as { payload: string };
    store.db.query('UPDATE research_jobs SET payload=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(row.payload), status: 'running' }), job.id);
    const recovered = new ResearchJobs(store, r); expect(recovered.get(job.id).status).toBe('failed'); recovered.close();
  } finally { jobs.close(); store.db.close(); }
});
