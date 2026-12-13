import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { Store } from '../src/store';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ResearchTrials, TRIALS_APPLICATION_ID, TRIALS_DB_ENV, TRIALS_SCHEMA, TRIALS_SCHEMA_V2, startCliTrial, trialsDdl, trialsLayoutDigest, exportGroup, klinesDigest, sourceClosure, trialsPath, type TrialAdmission } from '../src/research-trials';

// Test isolation: every registry here lives in a fresh temporary directory; child processes
// receive it through ALGORY_RESEARCH_TRIALS_DB. The repository registry is never touched.
const temp = () => mkdtempSync(join(tmpdir(), 'algory-trials-'));
const module = resolve('src/research-trials.ts');
const admission = (overrides: Partial<TrialAdmission> = {}): TrialAdmission => ({
  lane: 'history-walkforward', entry: 'test', membership: { mode: 'enumerated' }, config: { capital: 10000, model: 'taker' }, inputDigest: 'd'.repeat(64),
  candidates: [{ strategyId: 'breakout-v1', params: { lookbackSeconds: 60 }, artifactHash: 'a'.repeat(64) }, { strategyId: 'breakout-v1', params: { lookbackSeconds: 120 }, artifactHash: 'a'.repeat(64) }, { strategyId: 'mean-reversion-v1', params: {}, artifactHash: 'b'.repeat(64) }],
  inputs: [{ role: 'history-day', ref: '2026-01-01.jsonl', sha256: 'c'.repeat(64), bytes: 10 }, { role: 'train-klines', ref: 'normalized-train', sha256: 'e'.repeat(64), count: 5 }],
  engine: { version: 'test', runtime: 'bun', platform: 'test', arch: 'test', sources: [{ file: 'src/x.ts', sha256: 'f'.repeat(64) }] }, ...overrides,
});
const child = (dir: string, name: string, code: string, env: Record<string, string> = {}) => {
  const file = join(dir, name);
  writeFileSync(file, code);
  return Bun.spawn([process.execPath, file], { env: { ...process.env, [TRIALS_DB_ENV]: join(dir, 'trials.sqlite'), ...env }, stdout: 'pipe', stderr: 'pipe' });
};

/** A genuine first-release (v1) registry: exact v1 DDL and meta row, unstamped, as that release wrote it. */
function v1Registry(path: string) {
  const db = new Database(path, { create: true });
  db.exec(trialsDdl('v1')); db.query('INSERT INTO trials_meta VALUES (?,?)').run('schema', TRIALS_SCHEMA); db.close();
  return path;
}
const output = async (p: ReturnType<typeof child>, text: string) => {
  const reader = p.stdout.getReader(), decoder = new TextDecoder();
  let seen = '';
  while (!seen.includes(text)) { const { value, done } = await reader.read(); if (done) throw new Error(`child exited before "${text}"`); seen += decoder.decode(value); }
  reader.releaseLock();
};

test('admission persists enumerated candidates and ordered inputs before any terminal; identity is immutable and survives reopen', () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  try {
    let trials = new ResearchTrials(path);
    const group = trials.admit(admission());
    expect(group.status).toBe('started'); expect(group.candidateCount).toBe(3); expect(group.terminal).toBeNull();
    trials.close(); trials = new ResearchTrials(path); // restart
    const detail = trials.get(group.id);
    expect(detail.candidates.map(c => c.ordinal)).toEqual([0, 1, 2]);
    expect(detail.inputs.map(i => i.role)).toEqual(['history-day', 'train-klines']);
    expect(trials.verify(group.id)).toBe(true);
    expect(() => trials.db.query('UPDATE trial_groups SET identity=? WHERE id=?').run('{}', group.id)).toThrow('immutable');
    expect(() => trials.db.query('UPDATE trial_candidates SET params=?').run('{}')).toThrow('append-only');
    expect(() => trials.db.query('DELETE FROM trial_inputs').run()).toThrow('append-only');
    expect(() => trials.db.query('DELETE FROM trial_groups').run()).toThrow('append-only');
    expect(() => trials.admit(admission({ candidates: [admission().candidates[0], admission().candidates[0]] }))).toThrow('Duplicate');
    expect(() => trials.admit(admission({ candidates: [] }))).toThrow('enumerated candidates');
    expect(() => trials.admit(admission({ config: { blob: 'x'.repeat(201) } }))).toThrow('config string');
    trials.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('retrying the same admission is idempotent; a changed identity under the same ID is refused; terminal status is final', () => {
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    const id = crypto.randomUUID();
    const first = trials.admit(admission({ id }));
    expect(trials.admit(admission({ id })).seq).toBe(first.seq);
    expect(() => trials.admit(admission({ id, inputDigest: '0'.repeat(64) }))).toThrow('different identity');
    expect(trials.list()).toHaveLength(1);
    const failed = trials.finish(id, { status: 'failed', error: new Error('private detail C:/Users/someone/data.json'), errorKind: 'replay-failed' });
    expect(failed.terminal!.error!.preview).toContain('private detail');
    expect(trials.finish(id, { status: 'failed', error: 'again' }).terminal!.error!.kind).toBe('replay-failed'); // duplicate seal is a no-op
    expect(() => trials.finish(id, { status: 'completed', resultSha256: '1'.repeat(64) })).toThrow('final');
    expect(() => trials.db.query("UPDATE trial_groups SET status='completed', terminal='{}' WHERE id=?").run(id)).toThrow('final');
    // Exported summaries carry no error preview, host or raw payload.
    const exported = JSON.stringify(trials.summary());
    expect(exported).not.toContain('private detail'); expect(exported).not.toContain('C:/Users');
    expect(exportGroup(trials.get(id)).terminal!.error).toEqual({ kind: 'replay-failed', sha256: failed.terminal!.error!.sha256 });
  } finally { trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a one-use research campaign admits exactly one process and leaves its claim spent', async () => {
  const dir = temp(), id = crypto.randomUUID();
  try {
    // Initialize once so this only exercises the admission race.
    new ResearchTrials(join(dir, 'trials.sqlite')).close();
    const attempt = (i: number) => child(dir, `campaign-${i}.ts`, `
      import { ResearchTrials, TRIALS_DB_ENV } from ${JSON.stringify(module)};
      const db = new ResearchTrials(process.env[TRIALS_DB_ENV]!);
      try { db.admit(${JSON.stringify(admission({ id }))}, { requireNew: true }); console.log('admitted'); }
      catch (error) { console.log((error as Error).message); }
      finally { db.close(); }`);
    const runs = await Promise.all([attempt(0), attempt(1)].map(async p => {
      const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
      expect(code).toBe(0);
      return stdout.trim();
    }));
    expect(runs.sort()).toEqual(['Trial ID already admitted; this campaign does not repeat scoring', 'admitted']);
    const trials = new ResearchTrials(join(dir, 'trials.sqlite'));
    try {
      expect(trials.get(id).status).toBe('started');
      trials.finish(id, { status: 'interrupted' });
      expect(() => trials.admit(admission({ id }), { requireNew: true })).toThrow('does not repeat scoring');
      expect(trials.list()).toHaveLength(1);
    } finally { trials.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kinds and statuses count separately: a batch counts every candidate; reruns, cache hits and not-started work are not independent evaluations', () => {
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    const a = trials.admit(admission()); trials.finish(a.id, { status: 'completed', resultSha256: '1'.repeat(64) });
    const b = trials.admit(admission()); trials.finish(b.id, { status: 'interrupted' }); // same identity again: still an attempt
    const r = trials.admit(admission({ kind: 'rerun', refs: { rerunOfTrial: a.id } })); trials.finish(r.id, { status: 'completed', resultSha256: '1'.repeat(64) });
    const c = trials.admit(admission({ kind: 'cache-hit', refs: { cacheOfTrial: a.id } })); trials.finish(c.id, { status: 'not-evaluated' });
    const n = trials.admit(admission({ inputDigest: '9'.repeat(64) })); trials.finish(n.id, { status: 'not-started' });
    const open = trials.admit(admission({ lane: 'own-captures-walkforward' }));
    const s = trials.summary();
    expect(s.totals).toMatchObject({ groups: 6, openGroups: 1, independentCandidateEvaluations: 9, exactRerunCandidateEvaluations: 3, cacheHitGroups: 1, notStartedCandidates: 3, distinctExecutionIdentities: 2 });
    expect(s.lanes['history-walkforward'].byKind.execution).toEqual({ groups: 3, candidates: 9 });
    expect(open.evaluationHash).not.toBe(a.evaluationHash);
    expect(a.evaluationHash).toBe(b.evaluationHash); expect(r.evaluationHash).toBe(a.evaluationHash);
  } finally { trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('admission retries a locked registry, and fails closed with no row when the lock outlasts its retries', async () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  new ResearchTrials(path).close();
  const hold = (ms: number) => child(dir, `hold-${ms}.ts`, `import { Database } from 'bun:sqlite'; const db = new Database(${JSON.stringify(path)}); db.exec('BEGIN IMMEDIATE'); console.log('locked'); Bun.sleepSync(${ms}); db.exec('COMMIT');`);
  const patient = new ResearchTrials(path, { busyTimeoutMs: 20, retries: 6 }), impatient = new ResearchTrials(path, { busyTimeoutMs: 10, retries: 0 });
  try {
    let p = hold(400); await output(p, 'locked');
    expect(patient.admit(admission()).status).toBe('started');
    await p.exited;
    p = hold(1500); await output(p, 'locked');
    expect(() => impatient.admit(admission())).toThrow(/locked|busy/i);
    await p.exited;
    expect(impatient.list()).toHaveLength(1);
  } finally { patient.close(); impatient.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent writer processes coexist without lost or duplicated groups', async () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  new ResearchTrials(path).close();
  try {
    const code = `import { ResearchTrials } from ${JSON.stringify(module)};
      const t = new ResearchTrials(process.env.ALGORY_RESEARCH_TRIALS_DB!);
      const base = ${JSON.stringify(admission())};
      for (let i = 0; i < 15; i++) { const g = t.admit({ ...base, entry: 'writer-' + process.pid }); t.finish(g.id, { status: 'completed', resultSha256: '1'.repeat(64) }); }
      t.close();`;
    const writers = Array.from({ length: 4 }, (_, i) => child(dir, `writer-${i}.ts`, code));
    const codes = await Promise.all(writers.map(w => w.exited));
    expect(codes).toEqual([0, 0, 0, 0]);
    const trials = new ResearchTrials(path, { readonly: true });
    const groups = trials.list({ limit: 1000 });
    expect(groups).toHaveLength(60);
    expect(new Set(groups.map(g => g.seq)).size).toBe(60);
    expect(groups.every(g => g.status === 'completed' && trials.verify(g.id))).toBe(true);
    expect(trials.summary().totals.independentCandidateEvaluations).toBe(180);
    trials.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const guardScript = (dir: string, tail: string) => `import { startCliTrial } from ${JSON.stringify(module)};
  const t = startCliTrial(${JSON.stringify(dir)}, ${JSON.stringify(admission({ entry: 'scripts/test-guard.ts' }))});
  ${tail}`;
test('CLI trial guard records an uncaught failure; a hard kill stays started until reconcile marks it interrupted', async () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  try {
    expect(await child(dir, 'throws.ts', guardScript(dir, `await Bun.sleep(1); throw new Error('evaluation exploded');`)).exited).toBe(1);
    const killed = child(dir, 'kill.ts', guardScript(dir, `process.kill(process.pid, 'SIGKILL');`));
    await killed.exited;
    const trials = new ResearchTrials(path);
    const [kill, thrown] = trials.list();
    expect(thrown.status).toBe('failed'); expect(thrown.terminal!.error).toMatchObject({ kind: 'uncaught-error', preview: 'evaluation exploded' });
    expect(kill.status).toBe('started');
    const reconciled = trials.reconcileDeadOwners();
    expect(reconciled.interrupted).toEqual([kill.id]);
    expect(trials.get(kill.id).terminal).toMatchObject({ status: 'interrupted', reconciled: true });
    expect(() => trials.finish(kill.id, { status: 'completed', resultSha256: '1'.repeat(64) })).toThrow('final'); // late completion cannot overwrite
    trials.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Windows cannot deliver a catchable SIGTERM to a child; there a terminated run stays
// started and is covered by the hard-kill + reconcile path above.
test.skipIf(process.platform === 'win32')('CLI trial guard records SIGTERM as cancelled', async () => {
  const dir = temp();
  try {
    const sigterm = child(dir, 'term.ts', guardScript(dir, `console.log('ready'); await Bun.sleep(10000);`));
    await output(sigterm, 'ready');
    sigterm.kill('SIGTERM'); expect(await sigterm.exited).toBe(143);
    const trials = new ResearchTrials(join(dir, 'trials.sqlite'));
    expect(trials.list()[0]).toMatchObject({ status: 'cancelled', terminal: { note: 'Received SIGTERM; partial results are not sealed.' } });
    trials.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('registry path isolation, digests and engine source closure', () => {
  const saved = process.env[TRIALS_DB_ENV];
  try {
    delete process.env[TRIALS_DB_ENV];
    expect(() => trialsPath(resolve('.'))).toThrow('Test isolation');
    expect(trialsPath(tmpdir())).toBe(resolve(tmpdir(), 'data', 'research-trials.sqlite'));
    process.env[TRIALS_DB_ENV] = join(tmpdir(), 'explicit.sqlite');
    expect(trialsPath(resolve('.'))).toBe(join(tmpdir(), 'explicit.sqlite'));
  } finally { if (saved === undefined) delete process.env[TRIALS_DB_ENV]; else process.env[TRIALS_DB_ENV] = saved; }
  const k = { openTime: 0, closeTime: 999, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 };
  expect(klinesDigest([k])).not.toBe(klinesDigest([{ ...k, close: 1.6 }]));
  expect(klinesDigest([k, k])).not.toBe(klinesDigest([k]));
  const files = sourceClosure(resolve('.'), ['scripts/research-promote.ts', 'research/spa_verify.py']).map(s => s.file);
  for (const f of ['scripts/research-promote.ts', 'research/spa_verify.py', 'src/backtest-replay.ts', 'src/replay-funding.ts', 'src/lighter-book.ts', 'src/strategies/builtin.ts', 'src/research-trials.ts']) expect(files).toContain(f);
  expect(sourceClosure(resolve('.'), ['src/research-jobs.ts']).map(s => s.file)).toContain('src/research-worker.ts');
});

test('an existing non-registry database is refused before any schema or journal-mode change and left byte-identical', () => {
  const dir = temp();
  const fds = () => existsSync('/proc/self/fd') ? readdirSync('/proc/self/fd').length : 0;
  try {
    // Plain foreign SQLite in rollback-journal mode.
    const foreign = join(dir, 'foreign.sqlite');
    const db = new Database(foreign, { create: true }); db.exec('CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT); INSERT INTO state VALUES (\'k\', \'v\')'); db.close();
    // The real terminal database shape (Store), closed so its WAL is checkpointed.
    const terminal = join(dir, 'terminal.sqlite'); new Store(terminal).db.close();
    const notSqlite = join(dir, 'notes.txt'); writeFileSync(notSqlite, 'operator notes, not a database');
    const versioned = join(dir, 'versioned.sqlite'); const v = new Database(versioned, { create: true }); v.exec('PRAGMA user_version=7'); v.close();
    const before = fds();
    for (const path of [foreign, terminal, notSqlite, versioned]) {
      const bytes = readFileSync(path);
      expect(() => new ResearchTrials(path)).toThrow('Refusing research trials registry path');
      expect(() => new ResearchTrials(path, { readonly: true })).toThrow(/Refusing research trials registry path|not initialized/);
      expect(readFileSync(path).equals(bytes)).toBe(true);
    }
    expect(fds()).toBe(before); // handles closed on every refusal
    const check = new Database(foreign, { readonly: true });
    expect(check.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
    expect((check.query("SELECT name FROM sqlite_master").all() as { name: string }[]).map(r => r.name)).toEqual(['state', 'sqlite_autoindex_state_1']);
    check.close();
    expect(existsSync(`${foreign}-wal`)).toBe(false);
    // A registry with an unknown extra object is foreign too.
    const tampered = join(dir, 'tampered.sqlite'); new ResearchTrials(tampered).close();
    const t = new Database(tampered); t.exec('CREATE TABLE extra (x)'); t.close();
    expect(() => new ResearchTrials(tampered)).toThrow('not a research trials registry');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('new, zero-byte and first-release registries open; first-release files gain the application id', () => {
  const dir = temp();
  try {
    const empty = join(dir, 'empty.sqlite'); writeFileSync(empty, '');
    const a = new ResearchTrials(empty); expect(a.admit(admission()).status).toBe('started'); a.close();
    const legacy = v1Registry(join(dir, 'legacy.sqlite')); const b = new ResearchTrials(legacy); b.admit(admission()); b.db.exec('PRAGMA application_id=0'); b.close();
    const ro = new ResearchTrials(legacy, { readonly: true }); expect(ro.list()).toHaveLength(1); ro.close();
    const c = new ResearchTrials(legacy);
    expect(c.db.query('PRAGMA application_id').get()).toEqual({ application_id: TRIALS_APPLICATION_ID });
    expect(c.db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(c.list()).toHaveLength(1); c.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent first initialization of a brand-new registry path by several processes', async () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  try {
    const code = `import { ResearchTrials } from ${JSON.stringify(module)};
      const t = new ResearchTrials(process.env.ALGORY_RESEARCH_TRIALS_DB!);
      t.admit({ ...${JSON.stringify(admission())}, entry: 'init-' + process.pid }); t.close();`;
    const openers = Array.from({ length: 4 }, (_, i) => child(dir, `init-${i}.ts`, code));
    const codes = await Promise.all(openers.map(async p => { const code = await p.exited; if (code) console.error(await new Response(p.stderr).text()); return code; }));
    expect(codes).toEqual([0, 0, 0, 0]);
    const trials = new ResearchTrials(path, { readonly: true });
    expect(trials.list()).toHaveLength(4); trials.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- Exact v1 schema verification. Fixtures are complete registries made by this code, then
// switched to rollback-journal mode and unstamped (application_id 0, as the first release wrote
// them) so a refused open can be shown to leave bytes, journal mode and stamp unchanged.
function unstampedRegistry(dir: string, name: string, mutate: (db: Database) => void = () => {}) {
  const path = v1Registry(join(dir, name));
  const t = new ResearchTrials(path); expect(t.schema).toBe('v1'); t.admit(admission()); t.close();
  const db = new Database(path);
  db.exec('PRAGMA journal_mode=DELETE'); db.exec('PRAGMA application_id=0'); mutate(db); db.close();
  return path;
}
const layout = (path: string) => {
  const db = new Database(path, { readonly: true });
  try { return { journal: db.query('PRAGMA journal_mode').get(), appId: db.query('PRAGMA application_id').get(), objects: db.query('SELECT COUNT(*) AS n FROM sqlite_master').get() }; }
  finally { db.close(); }
};

test('the exact v1 layout is pinned to the digest measured from a genuine first-release registry', () => {
  // Measured from a registry created by the first registry patch: 21 sqlite_master rows
  // (5 tables incl. sqlite_sequence, 4 named + 4 automatic indexes, 8 triggers).
  expect(trialsLayoutDigest()).toBe('a9834ffd8b07d1a6d8e564870c30aed068b64606ec016872bad18c2b484eba54');
  expect(TRIALS_SCHEMA).toBe('algory-research-trials-v1');
});

test('partial, altered, wrong-version and look-alike registries are refused byte-identically before any WAL or stamp', () => {
  const dir = temp();
  const fds = () => existsSync('/proc/self/fd') ? readdirSync('/proc/self/fd').length : 0;
  const saved = process.env[TRIALS_DB_ENV];
  try {
    const cases: [string, (db: Database) => void][] = [
      ['one immutability trigger removed', db => db.exec('DROP TRIGGER trial_groups_terminal_once')],
      ['all triggers removed (old unsafe ledger)', db => { for (const { name } of db.query("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER ${name}`); }],
      ['trigger altered behind the same name', db => { db.exec('DROP TRIGGER trial_inputs_no_delete'); db.exec("CREATE TRIGGER trial_inputs_no_delete BEFORE DELETE ON trial_inputs WHEN 0 BEGIN SELECT RAISE(ABORT, 'trial records are append-only'); END"); }],
      ['index removed', db => db.exec('DROP INDEX trial_groups_lane')],
      ['index altered behind the same name', db => { db.exec('DROP INDEX trial_groups_status'); db.exec('CREATE INDEX trial_groups_status ON trial_groups(lane)'); }],
      ['extra table', db => db.exec('CREATE TABLE extra (x)')],
      ['extra view', db => db.exec('CREATE VIEW v AS SELECT 1')],
      ['wrong meta version', db => db.exec("UPDATE trials_meta SET value='algory-research-trials-v0'")],
      ['future meta version', db => db.exec("UPDATE trials_meta SET value='algory-research-trials-v2'")],
      ['meta row missing', db => db.exec('DELETE FROM trials_meta')],
      ['extra meta row', db => db.exec("INSERT INTO trials_meta VALUES ('zz', 'x')")],
      ['user_version set', db => db.exec('PRAGMA user_version=3')],
    ];
    const paths = cases.map(([name, mutate], i) => [name, unstampedRegistry(dir, `case-${i}.sqlite`, mutate)] as const);
    // Foreign look-alikes with only matching names: meta-only, and same-named tables without triggers.
    const metaOnly = join(dir, 'meta-only.sqlite'), m = new Database(metaOnly, { create: true });
    m.exec(`CREATE TABLE trials_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO trials_meta VALUES ('schema', '${TRIALS_SCHEMA}')`); m.close();
    const tablesOnly = join(dir, 'tables-only.sqlite'), t = new Database(tablesOnly, { create: true });
    t.exec(`CREATE TABLE trials_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO trials_meta VALUES ('schema', '${TRIALS_SCHEMA}');
      CREATE TABLE trial_groups (id TEXT); CREATE TABLE trial_candidates (x); CREATE TABLE trial_inputs (x)`); t.close();
    const before = fds();
    for (const [name, path] of [...paths, ['meta-only look-alike', metaOnly], ['tables-only look-alike', tablesOnly]] as const) {
      const bytes = readFileSync(path), shape = layout(path);
      expect({ name, error: (() => { try { new ResearchTrials(path).close(); return null; } catch (e) { return (e as Error).message; } })() })
        .toMatchObject({ name, error: expect.stringContaining('not a research trials registry with the exact v1 schema') });
      expect(() => new ResearchTrials(path, { readonly: true })).toThrow('exact v1 schema');
      // CLI admission over the unsafe layout scores nothing.
      process.env[TRIALS_DB_ENV] = path;
      expect(() => startCliTrial(dir, admission())).toThrow('no candidate was scored');
      expect({ name, same: readFileSync(path).equals(bytes) }).toEqual({ name, same: true });
      expect(layout(path)).toEqual(shape);
      expect(existsSync(`${path}-wal`)).toBe(false);
    }
    expect(fds()).toBe(before);
    expect(layout(paths[0][1]).journal).toEqual({ journal_mode: 'delete' });
    expect(layout(paths[0][1]).appId).toEqual({ application_id: 0 });
    // Diagnostics name what differs.
    expect(() => new ResearchTrials(paths[0][1])).toThrow('missing trigger:trial_groups_terminal_once');
    expect(() => new ResearchTrials(paths[2][1])).toThrow('altered trigger:trial_inputs_no_delete');
    expect(() => new ResearchTrials(paths[7][1])).toThrow('unsupported meta schema');
  } finally {
    if (saved === undefined) delete process.env[TRIALS_DB_ENV]; else process.env[TRIALS_DB_ENV] = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000); // Creating and checking 14 independent SQLite layouts can exceed 5 s on hosted Windows.

test('a complete unstamped first-release layout still opens read-only unchanged and is stamped only when opened for writing', () => {
  const dir = temp();
  try {
    const path = unstampedRegistry(dir, 'v1.sqlite'), bytes = readFileSync(path);
    const ro = new ResearchTrials(path, { readonly: true }); expect(ro.list()).toHaveLength(1); ro.close();
    expect(readFileSync(path).equals(bytes)).toBe(true);
    const rw = new ResearchTrials(path);
    expect(rw.schema).toBe('v1'); // never migrated implicitly
    expect(rw.db.query('PRAGMA application_id').get()).toEqual({ application_id: TRIALS_APPLICATION_ID });
    expect(rw.db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(rw.admit(admission()).status).toBe('started'); rw.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an open handle cannot write after its ledger layout is weakened underneath it', () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  const trials = new ResearchTrials(path);
  try {
    const open = trials.admit(admission());
    const raw = new Database(path); raw.exec('DROP TRIGGER trial_groups_identity_immutable'); raw.close();
    expect(() => trials.admit(admission())).toThrow('missing trigger:trial_groups_identity_immutable');
    expect(() => trials.finish(open.id, { status: 'completed', resultSha256: '1'.repeat(64) })).toThrow('exact v1 schema');
    expect(() => trials.reconcileDeadOwners({ isAlive: () => false })).not.toThrow(); // own pid: skipped, nothing written
    expect(trials.list()).toHaveLength(1);
    expect(trials.get(open.id).status).toBe('started');
  } finally { trials.close(); rmSync(dir, { recursive: true, force: true }); }
});
