import { test, expect } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { Store } from '../src/store';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ResearchTrials, TRIALS_DB_ENV } from '../src/research-trials';

// Real CLI entrypoints run inside a temporary copy of the project (src, scripts, verifier
// source) so research/verdicts, data/ and any local research/.venv of this checkout are
// never used. Without a copied venv the verifier step fails deterministically AFTER the
// train lane was scored, which is exactly the case the registry must still record.
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'algory-trials-cli-')), project = join(dir, 'project');
  for (const part of ['src', 'scripts']) cpSync(resolve(part), join(project, part), { recursive: true });
  mkdirSync(join(project, 'research'), { recursive: true });
  for (const f of ['spa_verify.py', 'requirements.txt']) cpSync(resolve('research', f), join(project, 'research', f));
  return { dir, project };
}
function history(dir: string) {
  const h = join(dir, 'history');
  mkdirSync(h, { recursive: true });
  writeFileSync(join(h, 'meta.json'), JSON.stringify({ source: 'offline-fixture', symbol: 'BTCUSDT', interval: '1m' }));
  const start = Date.parse('2026-01-01T00:00:00Z');
  for (let d = 0; d < 3; d++) {
    const lines: string[] = [];
    for (let m = 0; m < 1440; m++) {
      const t = start + (d * 1440 + m) * 60000, p = 100 + Math.sin((d * 1440 + m) / 37) * 2;
      lines.push(JSON.stringify({ openTime: t, open: p, high: p + 0.5, low: p - 0.5, close: p + 0.1, volume: 1, closeTime: t + 59999 }));
    }
    writeFileSync(join(h, `2026-01-0${d + 1}.jsonl`), lines.join('\n') + '\n');
  }
  return h;
}
const run = (project: string, script: string, args: string[], registry: string) =>
  Bun.spawnSync([process.execPath, 'run', join(project, 'scripts', script), ...args], { cwd: project, env: { ...process.env, [TRIALS_DB_ENV]: registry }, stdout: 'pipe', stderr: 'pipe' });

test('research-walkforward admits every candidate and its exact inputs before scoring, and seals a post-scoring failure', () => {
  const { dir, project } = sandbox(), registry = join(dir, 'trials.sqlite'), h = history(dir);
  try {
    const out = run(project, 'research-walkforward.ts', ['--history', h, '--train-days', '1', '--holdout-days', '1', '--equity-step', '10'], registry);
    expect(out.exitCode).not.toBe(0);
    expect(out.stderr.toString()).toContain('research/.venv is missing');
    const verdicts = readdirSync(join(project, 'research', 'verdicts'));
    expect(verdicts.some(f => f.endsWith('-walkforward-train-input.json'))).toBe(true); // the train lane really was scored
    const trials = new ResearchTrials(registry, { readonly: true });
    const [g] = trials.list();
    expect(trials.list()).toHaveLength(1);
    expect(g).toMatchObject({ lane: 'history-walkforward', kind: 'execution', status: 'failed', candidateCount: 3, terminal: { error: { kind: 'uncaught-error' } } });
    const detail = trials.get(g.id);
    expect(detail.inputs.map(i => i.role)).toEqual(['history-meta', 'history-day', 'history-day', 'history-day', 'train-klines', 'holdout-klines', 'funding-events']);
    expect(detail.inputs[1]).toMatchObject({ ref: '2026-01-01.jsonl', sha256: new Bun.CryptoHasher('sha256').update(readFileSync(join(h, '2026-01-01.jsonl'))).digest('hex') });
    expect(detail.inputs.find(i => i.role === 'train-klines')!.count).toBe(1440);
    expect(trials.verify(g.id)).toBe(true);
    const files = (g.identity as any).engine.sources.map((s: any) => s.file);
    for (const f of ['scripts/research-walkforward.ts', 'research/spa_verify.py', 'src/backtest-klines.ts', 'src/walkforward.ts', 'src/backfill-quality.ts']) expect(files).toContain(f);
    expect((g.identity as any).membership).toEqual({ mode: 'default-builtins', sourceSha256: null });
    trials.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('research-walkforward scores nothing when the registry cannot admit', () => {
  const { dir, project } = sandbox(), h = history(dir);
  try {
    writeFileSync(join(dir, 'not-a-directory'), 'x');
    const out = run(project, 'research-walkforward.ts', ['--history', h, '--train-days', '1', '--holdout-days', '1', '--equity-step', '10'], join(dir, 'not-a-directory', 'trials.sqlite'));
    expect(out.exitCode).not.toBe(0);
    expect(out.stderr.toString()).toContain('no candidate was scored');
    expect(out.stdout.toString()).not.toContain('split: train');
    expect(existsSync(join(project, 'research', 'verdicts'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('own-captures INSUFFICIENT before scoring is not a trial; the inspection CLI reads without creating databases', () => {
  const { dir, project } = sandbox(), registry = join(dir, 'trials.sqlite');
  try {
    const day = join(dir, 'archive', '2026-11-01');
    mkdirSync(day, { recursive: true });
    const T0 = Date.parse('2026-11-01T00:00:00Z');
    writeFileSync(join(day, 'thin.json'), JSON.stringify({ manifest: { markets: [{ symbol: 'BTC', market_id: 1 }], startedMs: T0 }, frames: Array.from({ length: 5 }, (_, m) => ({ clock: { wall: T0 + m * 60000 }, raw: JSON.stringify({ channel: 'market_stats:1', market_stats: { mid_price: '100' } }) })) }));
    const out = run(project, 'research-own-captures.ts', ['--archive', join(dir, 'archive'), '--drive-archive', join(dir, 'no-drive'), '--market', 'BTC'], registry);
    expect(out.exitCode).toBe(1); expect(out.stdout.toString()).toContain('INSUFFICIENT');
    expect(existsSync(registry)).toBe(false);
    const summary = run(project, 'research-trials.ts', ['summary'], registry);
    expect(summary.exitCode).toBe(0);
    const body = JSON.parse(summary.stdout.toString());
    expect(body.registry).toBe('absent');
    expect(body.unregisteredHistory.verdictReports).toEqual({ 'own-captures': 1 });
    expect(body.unregisteredHistory.researchDb).toBe('absent');
    expect(existsSync(registry)).toBe(false); expect(existsSync(join(project, 'data', 'terminal.sqlite'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('export --out never overwrites or follows links; stdout stays the default', () => {
  const { dir, project } = sandbox(), registry = join(dir, 'trials.sqlite');
  try {
    const sentinel = join(dir, 'sentinel.json'); writeFileSync(sentinel, 'operator file: must stay byte-identical\n');
    mkdirSync(join(project, 'data'), { recursive: true });
    const terminal = join(project, 'data', 'terminal.sqlite'); new Store(terminal).db.close();
    for (const target of [sentinel, terminal]) {
      const bytes = readFileSync(target);
      const out = run(project, 'research-trials.ts', ['export', '--out', target], registry);
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr.toString()).toContain('Refusing to overwrite existing file');
      expect(readFileSync(target).equals(bytes)).toBe(true);
    }
    // Linked ancestor (a junction on Windows, a symlink elsewhere) is refused; nothing is created behind it.
    const real = join(dir, 'real'); mkdirSync(real); symlinkSync(real, join(dir, 'link'), 'junction');
    const linked = run(project, 'research-trials.ts', ['export', '--out', join(dir, 'link', 'export.json')], registry);
    expect(linked.exitCode).not.toBe(0); expect(linked.stderr.toString()).toMatch(/symlink\/reparse/);
    expect(readdirSync(real)).toEqual([]);
    // A new file is created exclusively; no --out prints to stdout.
    const fresh = join(dir, 'export.json');
    expect(run(project, 'research-trials.ts', ['export', '--out', fresh], registry).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(fresh, 'utf8')).registry).toBe('absent');
    const stdout = run(project, 'research-trials.ts', ['export'], registry);
    expect(stdout.exitCode).toBe(0); expect(JSON.parse(stdout.stdout.toString()).registry).toBe('absent');
    expect(existsSync(registry)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a registry path pointing at terminal.sqlite is refused by the CLIs and the database is preserved', () => {
  const { dir, project } = sandbox(), h = history(dir);
  try {
    mkdirSync(join(project, 'data'), { recursive: true });
    const terminal = join(project, 'data', 'terminal.sqlite'), store = new Store(terminal);
    store.audit('FIXTURE', 'preserve me'); store.db.close();
    const bytes = readFileSync(terminal);
    for (const args of [['reconcile', '--db', terminal], ['summary', '--db', terminal]]) {
      const out = run(project, 'research-trials.ts', args, join(dir, 'unused.sqlite'));
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr.toString()).toContain('not a research trials registry');
    }
    const grader = run(project, 'research-walkforward.ts', ['--history', h, '--train-days', '1', '--holdout-days', '1', '--equity-step', '10'], terminal);
    expect(grader.exitCode).not.toBe(0);
    expect(grader.stderr.toString()).toContain('no candidate was scored');
    expect(existsSync(join(project, 'research', 'verdicts'))).toBe(false);
    expect(readFileSync(terminal).equals(bytes)).toBe(true);
    const check = new Store(terminal);
    expect((check.db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'trial%'").get() as { n: number }).n).toBe(0);
    check.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
