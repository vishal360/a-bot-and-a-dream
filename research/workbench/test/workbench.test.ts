import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ResearchTrials } from '../../../src/research-trials';
import { buildHypothesis, parseReference, validateHypothesis } from '../src/hypothesis';
import { FIXTURE_LABEL, backtestStub, researcherStub, syntheticSeries } from '../src/agents';
import { deterministicUuid, canonicalHash, canonicalJson } from '../src/ids';
import { Workspace, initWorkspace, workspaceDir, LAB_ROOT } from '../src/workspace';
import { WorkbenchAbort, reportFor, runIdFor, runWorkbench, trialIdFor, type CrashPoint } from '../src/workflow';
import { bunSqliteCompat, sqliteSaverAvailable } from '../src/checkpointer';
import { NO_NETWORK, cleanup, cli, count, finished, freshWorkspace, memory, snapshot, spawnChild, tamperStore, temp, waitFor, withWorkspace } from './helpers/fixtures';

// Isolation: temporary workspaces only. Runs in this file use LangGraph's MemorySaver (an injected
// test checkpointer) so they run without @langchain/langgraph-checkpoint-sqlite; the SqliteSaver
// path is covered by test/sqlite-saver.test.ts when that pinned package is installed.
const hypothesis = (seed = 7, name = 'synthetic-drift-demo') => buildHypothesis({ name, seed });
const POINTS: CrashPoint[] = ['after-proposal-artifact', 'after-researcher-evidence', 'after-admission', 'after-backtest-artifact',
  'after-terminal', 'after-reviewer-evidence', 'after-review-artifact'];
const snapshotFile = (path: string) => new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex');
const groups = (ws: Workspace) => count(ws.registry.db, 'trial_groups');
const artifacts = (ws: Workspace) => count(ws.store, 'artifacts');

test('hypotheses are a bounded synthetic catalog with opaque references; ids are deterministic', () => {
  const h = hypothesis();
  expect(h).toMatchObject({ synthetic: true, name: 'synthetic-drift-demo', seed: 7, bars: 500, references: [] });
  expect(validateHypothesis(JSON.parse(JSON.stringify(h)))).toEqual(h);
  expect(canonicalHash(h)).toBe(canonicalHash(hypothesis()));
  for (const bad of [{ name: 'real-btc' }, { name: 'synthetic-drift-demo', seed: -1 }, { name: 'synthetic-drift-demo', bars: 99 }, { name: 'synthetic-drift-demo', bars: 5001 },
    { name: 'synthetic-drift-demo', references: [{ id: 'holdout:abc', sha256: 'a'.repeat(64) }] }, { name: 'synthetic-drift-demo', references: [{ id: 'prospective-x', sha256: 'a'.repeat(64) }] },
    { name: 'synthetic-drift-demo', references: [{ id: 'ok', sha256: 'nothex' }] }, { name: 'synthetic-drift-demo', references: Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, sha256: 'a'.repeat(64) })) }])
    expect(() => buildHypothesis(bad as any)).toThrow();
  expect(() => validateHypothesis({ ...h, statement: 'Real market edge' })).toThrow('catalog');
  expect(() => validateHypothesis({ ...h, synthetic: false })).toThrow('synthetic');
  expect(() => validateHypothesis({ ...h, extra: 1 })).toThrow('exactly');
  expect(parseReference(`dataset:fixture=${'b'.repeat(64)}`)).toEqual({ id: 'dataset:fixture', sha256: 'b'.repeat(64) });
  const id = deterministicUuid('label', { a: 1, b: 2 });
  expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(deterministicUuid('label', { b: 2, a: 1 })).toBe(id);
  expect(runIdFor('ws', 'a')).not.toBe(runIdFor('ws', 'b'));
  expect(trialIdFor(runIdFor('ws', 'a'), 'x')).not.toBe(trialIdFor(runIdFor('ws', 'a'), 'y'));
});

test('agent stubs are deterministic, synthetic-labelled and never claim profit or approval', () => {
  const h = hypothesis(), s1 = syntheticSeries(h), s2 = syntheticSeries(validateHypothesis(JSON.parse(JSON.stringify(h))));
  expect(s1).toEqual(s2); expect(s1).toHaveLength(500); expect(s1.every(Number.isSafeInteger)).toBe(true);
  expect(syntheticSeries(hypothesis(8))).not.toEqual(s1);
  const proposal = researcherStub(h, 'a'.repeat(64));
  const result = backtestStub({ trialId: 't', proposalSha256: 'p', proposal, series: s1, seriesSha256: 's' });
  expect(JSON.stringify(result)).toBe(JSON.stringify(backtestStub({ trialId: 't', proposalSha256: 'p', proposal, series: s1, seriesSha256: 's' })));
  for (const body of [proposal, result]) { expect(body.synthetic).toBe(true); expect(body.label).toBe(FIXTURE_LABEL); expect(JSON.stringify(body)).not.toMatch(/profit"|approved|"approval":true/i); }
});

test('workspaces are created new, never adopted, and every store is bound to the sentinel before use', async () => {
  const parent = temp();
  try {
    const dir = join(parent, 'ws');
    const sentinel = initWorkspace(dir);
    expect(() => initWorkspace(dir)).toThrow('Refusing to adopt an existing directory');
    const bare = join(parent, 'bare'); mkdirSync(bare); new ResearchTrials(join(bare, 'trials.sqlite')).close();
    expect(() => Workspace.open(bare)).toThrow('Workspace file missing: workbench.json');
    expect(() => initWorkspace(bare)).toThrow('Refusing to adopt');
    expect(() => workspaceDir({})).toThrow('Exactly one');
    expect(() => workspaceDir({ workspace: '../escape' })).toThrow('Workspace name');
    expect(workspaceDir({ workspace: 'demo' })).toBe(join(LAB_ROOT, 'demo'));
    await withWorkspace(dir, ws => { expect(ws.id).toBe(sentinel.workspaceId); expect(ws.registry.schema).toBe('v2'); });
    // Each tamper is applied to its own copy of a fresh workspace.
    const variants: [string, (d: string) => void, string][] = [
      ['sentinel workspace id', d => { const s = JSON.parse(readFileSync(join(d, 'workbench.json'), 'utf8')); s.workspaceId = crypto.randomUUID(); writeFileSync(join(d, 'workbench.json'), JSON.stringify(s)); }, 'bound to a different workspace'],
      ['sentinel extra key', d => { const s = JSON.parse(readFileSync(join(d, 'workbench.json'), 'utf8')); s.extra = 1; writeFileSync(join(d, 'workbench.json'), JSON.stringify(s)); }, 'not a valid Agent Workbench sentinel'],
      ['store trigger dropped', d => { const db = new Database(join(d, 'workbench.sqlite')); try { db.exec('DROP TRIGGER artifacts_no_update'); } finally { db.close(); } }, 'not an exact Agent Workbench store'],
      ['foreign checkpoint table', d => { const db = new Database(join(d, 'checkpoints.sqlite')); try { db.exec('CREATE TABLE extra (x)'); } finally { db.close(); } }, 'not an Agent Workbench checkpoint store'],
      ['foreign registry group', d => { const t = new ResearchTrials(join(d, 'trials.sqlite')); try { t.admit({ lane: 'history-walkforward', entry: 'scripts/research-walkforward.ts', membership: { mode: 'single' }, config: {}, inputDigest: 'd'.repeat(64),
        candidates: [{ strategyId: 'breakout-v1', params: {}, artifactHash: 'a'.repeat(64) }], inputs: [], engine: { version: 't', runtime: 'b', platform: 'p', arch: 'a', sources: [] } }); } finally { t.close(); } }, 'not written by this workbench'],
      ['registry replaced by a non-registry', d => writeFileSync(join(d, 'trials.sqlite'), 'operator file'), 'Refusing research trials registry path'],
      ['registry replaced by a genuine empty registry', d => {
        const original = join(d, 'trials.sqlite');
        renameSync(original, join(d, 'original-trials.sqlite'));
        new ResearchTrials(original).close();
      }, 'bound to a different workspace or was replaced'],
      ['store missing', d => cleanup(join(d, 'checkpoints.sqlite')), 'Workspace file missing'],
    ];
    for (const [name, mutate, message] of variants) {
      const { parent: p, dir: d } = freshWorkspace();
      try { mutate(d); let error = ''; try { Workspace.open(d).close(); } catch (e) { error = (e as Error).message; } expect({ name, refused: error.includes(message) }).toEqual({ name, refused: true }); }
      finally { cleanup(p); }
    }
    if (process.platform !== 'win32') {
      const { parent: p, dir: d } = freshWorkspace();
      try {
        const moved = join(p, 'elsewhere.sqlite'); writeFileSync(moved, readFileSync(join(d, 'workbench.sqlite'))); cleanup(join(d, 'workbench.sqlite')); symlinkSync(moved, join(d, 'workbench.sqlite'));
        expect(() => Workspace.open(d)).toThrow(/symlink|ordinary/);
      } finally { cleanup(p); }
    }
  } finally { cleanup(parent); }
});

test('artifact publication is immutable and verified; run identity conflicts fail closed', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    await withWorkspace(dir, ws => {
      const h = hypothesis(), runId = runIdFor(ws.id, 'r1'), inputSha256 = canonicalHash(h), trialId = trialIdFor(runId, inputSha256);
      ws.ensureRun({ runId, name: 'r1', inputSha256, input: h, trialId });
      expect(ws.ensureRun({ runId, name: 'r1', inputSha256, input: h, trialId }).runId).toBe(runId);
      const other = hypothesis(9);
      expect(() => ws.ensureRun({ runId, name: 'r1', inputSha256: canonicalHash(other), input: other, trialId: trialIdFor(runId, canonicalHash(other)) })).toThrow('different identity');
      const a = ws.publish(runId, 'research-proposal', { x: 1 });
      expect(ws.publish(runId, 'research-proposal', { x: 1 })).toEqual(a);
      expect(() => ws.publish(runId, 'research-proposal', { x: 2 })).toThrow('different content');
      expect(() => ws.store.query("UPDATE artifacts SET body='{}'").run()).toThrow('immutable');
      expect(() => ws.store.query('DELETE FROM runs').run()).toThrow('immutable');
      expect(artifacts(ws)).toBe(1);
    });
    tamperStore(dir, "UPDATE artifacts SET body='{\"x\":3}'");
    await withWorkspace(dir, ws => expect(() => ws.artifact(runIdFor(ws.id, 'r1'), 'research-proposal')).toThrow('failed its digest check'));
  } finally { cleanup(parent); }
});

test('a run completes once; reruns and resumes reuse the same registry group and artifacts', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    await withWorkspace(dir, async ws => {
      const saver = memory();
      const first = await runWorkbench(ws, 'demo', { hypothesis: hypothesis() }, saver);
      expect(first).toMatchObject({ status: 'completed', synthetic: true, approval: false, registry: { status: 'completed', lane: 'research-lab', outcome: 'synthetic-fixture' },
        review: { verdict: 'fixture-consistent', failedChecks: [] }, checkpoint: { durability: 'sync', verified: true }, holdouts: { registrations: 0, consumed: 0 }, lease: null });
      expect(first.artifacts.map(a => a.kind)).toEqual(['research-proposal', 'backtest-result', 'review']);
      expect(first.registry!.resultSha256).toBe(first.artifacts[1].sha256);
      expect(first.roleEvidence).toMatchObject([
        { role: 'researcher', status: 'verified', claims: 6 },
        { role: 'reviewer', status: 'verified', claims: 8 },
      ]);
      const group = ws.registry.get(first.run.trialId);
      expect(group).toMatchObject({ id: first.run.trialId, kind: 'execution', candidateCount: 1 });
      expect(group.inputs.map(i => i.role)).toEqual(['synthetic-series', 'research-proposal']);
      expect((group.identity as any).engine.sources.map((s: any) => s.file)).toEqual(['research/workbench/src/agents.ts', 'research/workbench/src/hypothesis.ts']);
      expect(ws.roleReceipt(first.run.runId, 'researcher')?.body).toMatchObject({ provider: 'deterministic-fixture-v1', approval: false,
        asOf: first.artifacts[0].publishedAt, sourceArtifacts: [{ kind: 'research-proposal', sha256: first.artifacts[0].sha256 }],
      });
      expect(ws.roleReceipt(first.run.runId, 'reviewer')?.body).toMatchObject({ trialId: group.id, trialEvaluationSha256: group.evaluationHash,
        sourceArtifacts: [{ kind: 'research-proposal', sha256: first.artifacts[0].sha256 }, { kind: 'backtest-result', sha256: first.artifacts[1].sha256 }],
      });
      for (const again of [await runWorkbench(ws, 'demo', { hypothesis: hypothesis() }, saver), await runWorkbench(ws, 'demo', {}, saver), await runWorkbench(ws, 'demo', {}, memory())]) {
        expect(again).toMatchObject({ status: 'completed', recovery: { resumed: true } });
        expect(again.artifacts).toEqual(first.artifacts);
        expect(again.roleEvidence).toEqual(first.roleEvidence);
      }
      expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(3);
      await expect(runWorkbench(ws, 'demo', { hypothesis: hypothesis(8) }, saver)).rejects.toThrow('different hypothesis');
      await expect(runWorkbench(ws, 'nope', {}, saver)).rejects.toThrow('Unknown run');
      const second = await runWorkbench(ws, 'demo-2', { hypothesis: hypothesis(8, 'synthetic-reversion-demo') }, saver);
      expect(second.status).toBe('completed'); expect(second.run.trialId).not.toBe(first.run.trialId);
      expect(groups(ws)).toBe(2);
      expect(ws.registry.summary().totals).toMatchObject({ independentCandidateEvaluations: 2, exactRerunCandidateEvaluations: 0 });
    });
    const storeHash = snapshotFile(join(dir, 'workbench.sqlite'));
    const receipt = cli(['role-receipt', '--lab-dir', dir, '--run', 'demo', '--role', 'reviewer']);
    expect(receipt).toMatchObject({ exitCode: 0, json: { synthetic: true, approval: false, status: 'verified', role: 'reviewer',
      receipt: { claims: 8, body: { schema: 'algory-workbench-role-receipt-v1' } } } });
    expect(receipt.json.receipt.body.claims).toHaveLength(8);
    expect(receipt.json.receipt.body.claims.every((claim: any) =>
      claim.citation.runId === receipt.json.runId && claim.citation.sha256.length === 64)).toBe(true);
    expect(snapshotFile(join(dir, 'workbench.sqlite'))).toBe(storeHash);
  } finally { cleanup(parent); }
});

test('in-process abort at every point resumes from the checkpoint without duplicate groups or artifacts', async () => {
  for (const point of POINTS) {
    const { parent, dir } = freshWorkspace();
    try {
      await withWorkspace(dir, async ws => {
        const saver = memory();
        await expect(runWorkbench(ws, 'demo', { hypothesis: hypothesis() }, { ...saver, hooks: { at: p => { if (p === point) throw new WorkbenchAbort(p); } } })).rejects.toThrow(point);
        expect(ws.lease(runIdFor(ws.id, 'demo'))).toBeNull(); // released on abort
        const before = ws.runs()[0];
        const resumed = await runWorkbench(ws, 'demo', {}, saver);
        expect({ point, status: resumed.status, fromCheckpoint: (resumed.checkpoint as any).resumedFromCheckpoint }).toEqual({ point, status: 'completed', fromCheckpoint: true });
        expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(3);
        expect(ws.runs()[0]).toEqual(before);
        expect(ws.registry.get(resumed.run.trialId).status).toBe('completed');
        expect(resumed.roleEvidence?.map(item => item.status)).toEqual(['verified', 'verified']);
      });
    } finally { cleanup(parent); }
  }
});

test('process crash (SIGKILL) at every point: restart recovers idempotently, keeps published artifacts and takes over the dead lease', async () => {
  for (const point of POINTS) {
    const { parent, dir } = freshWorkspace();
    try {
      const crashed = await finished(spawnChild({ labDir: dir, run: 'demo', mode: 'memory', crashAt: point }));
      expect({ point, report: crashed.report, refused: crashed.refused }).toEqual({ point, report: null, refused: null });
      const published = await withWorkspace(dir, ws => {
        const id = runIdFor(ws.id, 'demo');
        return { artifacts: (['research-proposal', 'backtest-result', 'review'] as const).map(k => ws.artifact(id, k)).filter(Boolean),
          roles: (['researcher', 'reviewer'] as const).map(role => ws.roleReceipt(id, role)).filter(item => item !== null),
          lease: ws.lease(id), groups: groups(ws) };
      });
      expect(published.lease?.pid).toBe(crashed.pid);
      expect(published.groups).toBe(point === 'after-proposal-artifact' || point === 'after-researcher-evidence' ? 0 : 1);
      await withWorkspace(dir, async ws => {
        // The child's MemorySaver died with it: this restart has no checkpoint and must rely on the stores.
        const resumed = await runWorkbench(ws, 'demo', {}, memory());
        expect({ point, status: resumed.status }).toEqual({ point, status: 'completed' });
        expect(resumed.recovery.leaseTakenOverFrom).toMatchObject({ pid: crashed.pid });
        expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(3);
        for (const old of published.artifacts) expect(resumed.artifacts.find(a => a.kind === old!.kind)).toMatchObject({ sha256: old!.sha256, publishedAt: old!.publishedAt });
        for (const role of published.roles) expect(ws.roleReceipt(resumed.run.runId, role.role)).toEqual(role);
        expect(resumed.roleEvidence?.map(item => item.status)).toEqual(['verified', 'verified']);
      });
    } finally { cleanup(parent); }
  }
}, 60000);

test('legacy stores stay readable and only newly recorded runs adopt evidence roles', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const h = hypothesis(), inputSha256 = canonicalHash(h);
    const original = await withWorkspace(dir, async ws => {
      const runId = runIdFor(ws.id, 'legacy');
      ws.ensureRun({ runId, name: 'legacy', inputSha256, trialId: trialIdFor(runId, inputSha256), input: h });
      return runWorkbench(ws, 'legacy');
    });
    const store = new Database(join(dir, 'workbench.sqlite'));
    try { store.exec('DROP TABLE evidence_role_receipts; DROP TABLE evidence_role_runs'); } finally { store.close(); }
    const storeHash = snapshotFile(join(dir, 'workbench.sqlite'));
    await withWorkspace(dir, ws => expect(reportFor(ws, 'legacy')).toMatchObject({ status: 'completed', roleEvidence: null }), { readonly: true });
    expect(snapshotFile(join(dir, 'workbench.sqlite'))).toBe(storeHash);
    await withWorkspace(dir, async ws => {
      const old = await runWorkbench(ws, 'legacy');
      expect(old).toMatchObject({ status: 'completed', roleEvidence: null, run: original.run, artifacts: original.artifacts, registry: original.registry });
      const next = await runWorkbench(ws, 'new-roles', { hypothesis: h });
      expect(next.roleEvidence?.map(item => item.status)).toEqual(['verified', 'verified']);
      expect(groups(ws)).toBe(2);
    });
  } finally { cleanup(parent); }
});

test('a changed role receipt blocks saved status and resume even when its body was rehashed', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const original = await withWorkspace(dir, ws => runWorkbench(ws, 'role-proof', { hypothesis: hypothesis() }));
    const roleBody = await withWorkspace(dir, ws => ws.roleReceipt(original.run.runId, 'reviewer')!.body as Record<string, unknown>);
    const forged = { ...roleBody, trialEvaluationSha256: '0'.repeat(64) }, body = canonicalJson(forged);
    tamperStore(dir, 'UPDATE evidence_role_receipts SET body=?,sha256=?,bytes=? WHERE role=?',
      [body, canonicalHash(forged), Buffer.byteLength(body), 'reviewer']);
    await withWorkspace(dir, async ws => {
      expect(reportFor(ws, 'role-proof')).toMatchObject({ status: 'failed-closed',
        roleEvidence: [{ role: 'researcher', status: 'verified' }, { role: 'reviewer', status: 'invalid' }] });
      const resumed = await runWorkbench(ws, 'role-proof');
      expect(resumed.status).toBe('failed-closed');
      expect(resumed.error).toContain('receipt differs');
      expect(groups(ws)).toBe(1);
      expect(count(ws.store, 'evidence_role_receipts')).toBe(2);
    });
    const refused = cli(['role-receipt', '--lab-dir', dir, '--run', 'role-proof', '--role', 'reviewer']);
    expect(refused).toMatchObject({ exitCode: 1, json: { refused: true, approval: false } });
  } finally { cleanup(parent); }
});

test('a live worker holds the run: a second worker is refused, then takes over once the holder dies', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const holder = spawnChild({ labDir: dir, run: 'demo', mode: 'memory', crashAt: 'after-admission', holdMs: 20000 });
    await waitFor(holder, 'READY');
    const files = snapshot(dir);
    await withWorkspace(dir, async ws => {
      await expect(runWorkbench(ws, 'demo', { hypothesis: hypothesis() }, memory())).rejects.toThrow('held by another worker');
      expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(1);
    });
    const contender = await finished(spawnChild({ labDir: dir, run: 'demo', mode: 'memory' }));
    expect(contender.refused).toContain('held by another worker');
    expect(snapshot(dir)['checkpoints.sqlite']).toBe(files['checkpoints.sqlite']);
    holder.kill('SIGKILL'); await holder.exited;
    await withWorkspace(dir, async ws => {
      const resumed = await runWorkbench(ws, 'demo', {}, memory());
      expect(resumed).toMatchObject({ status: 'completed', recovery: { leaseTakenOverFrom: { pid: holder.pid } } });
      expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(3);
    });
  } finally { cleanup(parent); }
}, 60000);

test('concurrent fresh attempts on one run: each completes or is refused; exactly one group and three artifacts', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const results = await Promise.all(Array.from({ length: 4 }, () => finished(spawnChild({ labDir: dir, run: 'demo', mode: 'memory' }))));
    for (const r of results) expect(r.report?.status === 'completed' || (r.refused ?? '').includes('held by another worker')).toBe(true);
    expect(results.filter(r => r.report?.status === 'completed').length).toBeGreaterThanOrEqual(1);
    await withWorkspace(dir, ws => { expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(3); expect(ws.lease(runIdFor(ws.id, 'demo'))).toBeNull(); });
  } finally { cleanup(parent); }
}, 60000);

test('tampered artifacts, conflicting registry identities and externally sealed trials fail closed', async () => {
  // 1. A checkpoint that references an artifact digest the store no longer holds.
  let { parent, dir } = freshWorkspace();
  try {
    const saver = memory();
    await withWorkspace(dir, async ws => expect((await runWorkbench(ws, 'demo', { hypothesis: hypothesis() }, saver)).status).toBe('completed'));
    tamperStore(dir, "UPDATE artifacts SET body=?, sha256=?, bytes=? WHERE kind='review'", ['{"forged":true}', new Bun.CryptoHasher('sha256').update('{"forged":true}').digest('hex'), 15]);
    await withWorkspace(dir, async ws => {
      const r = await runWorkbench(ws, 'demo', {}, saver);
      expect(r.status).toBe('failed-closed'); expect(r.error).toContain('missing or different in the artifact store');
    });
  } finally { cleanup(parent); }
  // 2. Someone else admitted a different identity under the deterministic trial id.
  ({ parent, dir } = freshWorkspace());
  try {
    await withWorkspace(dir, async ws => {
      const h = hypothesis(), runId = runIdFor(ws.id, 'demo'), trialId = trialIdFor(runId, canonicalHash(h));
      const raw = new ResearchTrials(join(dir, 'trials.sqlite'));
      try { raw.admit({ id: trialId, lane: 'research-lab', entry: 'research/workbench', membership: { mode: 'single' }, config: { forged: true }, inputDigest: 'd'.repeat(64),
        candidates: [{ strategyId: 'synthetic-fixture-v1', params: {}, artifactHash: 'a'.repeat(64) }], inputs: [], engine: { version: 't', runtime: 'b', platform: 'p', arch: 'a', sources: [] } }); }
      finally { raw.close(); }
      const r = await runWorkbench(ws, 'demo', { hypothesis: h }, memory());
      expect(r.status).toBe('failed-closed'); expect(r.error).toContain('different identity');
      expect(ws.artifact(runId, 'backtest-result')).toBeNull();
    });
  } finally { cleanup(parent); }
  // 3. A crashed run whose trial was reconciled as interrupted is not silently re-scored.
  ({ parent, dir } = freshWorkspace());
  try {
    await finished(spawnChild({ labDir: dir, run: 'demo', mode: 'memory', crashAt: 'after-admission' }));
    await withWorkspace(dir, async ws => {
      expect(ws.registry.reconcileDeadOwners({ includeResearchLab: true }).interrupted).toHaveLength(1);
      const r = await runWorkbench(ws, 'demo', {}, memory());
      expect(r).toMatchObject({ status: 'failed-closed', registry: { status: 'interrupted' } });
      expect(r.error).toContain('already interrupted');
      expect(ws.artifact(r.run.runId, 'backtest-result')).toBeNull(); expect(groups(ws)).toBe(1);
    });
  } finally { cleanup(parent); }
}, 60000);

test('no network, no operator registry and no holdout writes during a run', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const marker = join(parent, 'network-attempts'), operator = join(parent, 'operator-trials.sqlite');
    const repoRegistry = resolve(import.meta.dir, '..', '..', '..', 'data', 'research-trials.sqlite'), repoBefore = existsSync(repoRegistry) ? snapshotFile(repoRegistry) : null;
    const r = await finished(spawnChild({ labDir: dir, run: 'demo', mode: 'memory', preload: NO_NETWORK, env: { WORKBENCH_NETWORK_MARKER: marker, ALGORY_RESEARCH_TRIALS_DB: operator } }));
    expect(r.report?.status).toBe('completed');
    expect(existsSync(marker)).toBe(false); expect(existsSync(operator)).toBe(false);
    expect(existsSync(repoRegistry) ? snapshotFile(repoRegistry) : null).toBe(repoBefore);
    await withWorkspace(dir, ws => {
      expect(ws.registry.summary().holdouts).toEqual({ schema: 'v2', registrations: 0, consumed: 0, unconsumed: 0 });
      expect(count(ws.registry.db, 'holdout_uses')).toBe(0);
      expect(ws.registry.list().every(g => g.lane !== 'prospective-holdout')).toBe(true);
    });
    const text = await Bun.file(resolve(import.meta.dir, '..', 'src', 'workflow.ts')).text();
    for (const forbidden of ['registerHoldout', 'admitHoldoutTrial', 'fetch(', 'trialsPath(']) expect(text).not.toContain(forbidden);
  } finally { cleanup(parent); }
}, 30000);

test('bun:sqlite compatibility object behaves like the better-sqlite3 subset SqliteSaver uses', () => {
  const parent = temp(), db = new Database(join(parent, 'compat.sqlite'));
  try {
    const c = bunSqliteCompat(db);
    expect(c.pragma('journal_mode=WAL')).toBeUndefined();
    expect(c.exec('CREATE TABLE t (k TEXT PRIMARY KEY, v BLOB)')).toBe(c);
    expect(c.prepare('SELECT * FROM t WHERE k=?').get('missing')).toBeUndefined();
    expect(c.prepare('INSERT INTO t VALUES (?,?)').run('a', new Uint8Array([1, 2])).changes).toBe(1);
    expect(c.prepare('SELECT * FROM t WHERE k=?').get('a')).toEqual({ k: 'a', v: new Uint8Array([1, 2]) });
    expect(c.prepare('SELECT k FROM t').all()).toEqual([{ k: 'a' }]);
    const insert = c.prepare('INSERT INTO t VALUES (?,?)');
    c.transaction((rows: [string, Uint8Array][]) => { for (const r of rows) insert.run(...r); })([['b', new Uint8Array([3])], ['c', new Uint8Array([4])]]);
    expect(() => c.transaction(() => { insert.run('d', new Uint8Array()); throw new Error('rollback'); })()).toThrow('rollback');
    expect(c.prepare('SELECT k FROM t ORDER BY k').all()).toEqual([{ k: 'a' }, { k: 'b' }, { k: 'c' }]);
    expect(db.inTransaction).toBe(false);
  } finally { db.close(); cleanup(parent); }
});

test('CLI: catalog, doctor, init, inspect and usage are bounded JSON; run fails closed without the pinned SqliteSaver', async () => {
  const parent = temp();
  try {
    const dir = join(parent, 'lab');
    expect(cli(['catalog'])).toMatchObject({ exitCode: 0, json: { synthetic: true } });
    const doctor = cli(['doctor']);
    expect(doctor.json.versions['@langchain/langgraph']).toMatchObject({ pinned: '1.7.5' });
    expect(doctor.exitCode).toBe(doctor.json.ok ? 0 : 1);
    expect(cli(['init', '--lab-dir', dir])).toMatchObject({ exitCode: 0, json: { initialized: true } });
    expect(cli(['init', '--lab-dir', dir])).toMatchObject({ exitCode: 1, json: { refused: true } });
    for (const args of [['bogus'], ['init'], ['init', '--lab-dir', dir, '--workspace', 'x'], ['run', '--lab-dir', dir, '--run', 'Bad_Name', '--hypothesis', 'synthetic-drift-demo'],
      ['run', '--lab-dir', dir, '--run', 'a', '--hypothesis', 'synthetic-drift-demo', '--seed', '-1'], ['inspect', '--lab-dir', dir, '--file', '/etc/passwd'], ['run', '--lab-dir', dir, '--run', 'a', '--run', 'b']])
      expect({ args, code: cli(args).exitCode }).toEqual({ args, code: 2 });
    expect(cli(['run', '--lab-dir', dir, '--run', 'a', '--hypothesis', 'not-in-catalog']).exitCode).toBe(1);
    // A workspace populated by the library (MemorySaver) is inspectable read-only by the CLI.
    await withWorkspace(dir, async ws => { expect((await runWorkbench(ws, 'demo', { hypothesis: hypothesis() }, memory())).status).toBe('completed'); });
    const before = snapshot(dir);
    const inspected = cli(['inspect', '--lab-dir', dir, '--run', 'demo']);
    expect(inspected).toMatchObject({ exitCode: 0, json: { status: 'completed', synthetic: true, approval: false, review: { verdict: 'fixture-consistent' } } });
    expect(cli(['inspect', '--lab-dir', dir]).json.runs).toHaveLength(1);
    // Read-only SQLite connections may leave empty -wal/-shm sidecars; database bytes are unchanged.
    const after = snapshot(dir), main = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([f]) => !/-(wal|shm)$/.test(f)));
    expect(main(after)).toEqual(main(before));
    for (const [f, digest] of Object.entries(after)) if (f.endsWith('-wal')) expect(digest).toBe(new Bun.CryptoHasher('sha256').update('').digest('hex'));
    if (!sqliteSaverAvailable()) {
      const refused = cli(['run', '--lab-dir', dir, '--run', 'needs-saver', '--hypothesis', 'synthetic-drift-demo']);
      expect(refused).toMatchObject({ exitCode: 1, json: { refused: true, approval: false } });
      expect(refused.json.error).toContain('@langchain/langgraph-checkpoint-sqlite');
      // Refused before anything was recorded: no run record, no group, no artifact.
      await withWorkspace(dir, ws => { expect(ws.run('needs-saver')).toBeNull(); expect(groups(ws)).toBe(1); expect(artifacts(ws)).toBe(3); });
    }
  } finally { cleanup(parent); }
}, 60000);
