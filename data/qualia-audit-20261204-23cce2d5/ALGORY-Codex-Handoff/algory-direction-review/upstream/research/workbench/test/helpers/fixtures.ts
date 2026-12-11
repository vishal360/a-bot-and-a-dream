/** Shared test helpers. Every workspace lives in a fresh temporary directory; nothing touches
 *  data/lab, the operator registry or any runtime database. */
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MemorySaver } from '@langchain/langgraph';
import { Workspace, initWorkspace } from '../../src/workspace';

export const WORKBENCH = resolve(import.meta.dir, '..', '..');
export const CHILD = join(WORKBENCH, 'test', 'helpers', 'child-run.ts');
export const NO_NETWORK = join(WORKBENCH, 'test', 'helpers', 'no-network.ts');
export const CLI = join(WORKBENCH, 'src', 'cli.ts');
export const temp = () => mkdtempSync(join(tmpdir(), 'algory-workbench-'));
export const memory = () => ({ checkpointer: { saver: new MemorySaver(), label: 'injected-test' as const } });

/** Create a fresh workspace under a temporary parent; returns its path. */
export function freshWorkspace(parent = temp()) { const dir = join(parent, 'ws'); initWorkspace(dir); return { parent, dir }; }
/** Open, use and always close (Windows cannot delete files with open handles). */
export async function withWorkspace<T>(dir: string, fn: (ws: Workspace) => T | Promise<T>, options: { readonly?: boolean } = {}): Promise<T> {
  const ws = Workspace.open(dir, options);
  try { return await fn(ws); } finally { ws.close(); }
}
export const count = (db: Database, table: string) => (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
export const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
/** Byte snapshot of every file in a workspace directory. */
export const snapshot = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map(f => [f, new Bun.CryptoHasher('sha256').update(readFileSync(join(dir, f))).digest('hex')]));

/** Raw edit that bypasses immutability triggers and restores them byte-identically, so the
 *  store layout still verifies and only the content check can catch the change. */
export function tamperStore(dir: string, sql: string, params: unknown[] = []) {
  const db = new Database(join(dir, 'workbench.sqlite'));
  try {
    const triggers = db.query("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all() as { name: string; sql: string }[];
    db.exec('BEGIN IMMEDIATE');
    for (const t of triggers) db.exec(`DROP TRIGGER ${t.name}`);
    db.query(sql).run(...(params as any[]));
    for (const t of triggers) db.exec(t.sql);
    db.exec('COMMIT');
  } finally { db.close(); }
}

export type ChildResult = { exitCode: number | null; signal: string | null; stdout: string; report: any | null; refused: string | null; pid: number };
export function spawnChild(args: { labDir: string; run: string; hypothesis?: string; seed?: number; mode: 'memory' | 'sqlite'; crashAt?: string; holdMs?: number; env?: Record<string, string>; preload?: string }) {
  return Bun.spawn([process.execPath, ...(args.preload ? ['--preload', args.preload] : []), CHILD, args.labDir, args.run, args.hypothesis ?? 'synthetic-drift-demo',
    String(args.seed ?? 7), args.mode, args.crashAt ?? 'none', String(args.holdMs ?? 0)], { cwd: WORKBENCH, env: { ...process.env, ...args.env }, stdout: 'pipe', stderr: 'pipe' });
}
export async function finished(child: ReturnType<typeof spawnChild>): Promise<ChildResult> {
  const [stdout] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const exitCode = await child.exited;
  const report = stdout.split('\n').find(l => l.startsWith('REPORT '));
  const refused = stdout.split('\n').find(l => l.startsWith('REFUSED '));
  return { exitCode, signal: child.signalCode ?? null, stdout, report: report ? JSON.parse(report.slice(7)) : null, refused: refused ? refused.slice(8) : null, pid: child.pid };
}
/** Wait until a child prints a line (bounded). */
export async function waitFor(child: ReturnType<typeof spawnChild>, text: string, timeoutMs = 15000) {
  const reader = child.stdout.getReader(), decoder = new TextDecoder(), deadline = Date.now() + timeoutMs;
  let seen = '';
  while (!seen.includes(text)) {
    if (Date.now() > deadline) throw new Error(`child did not print ${text}`);
    const { value, done } = await reader.read();
    if (done) throw new Error(`child exited before ${text}: ${seen}`);
    seen += decoder.decode(value);
  }
  reader.releaseLock();
}
export function cli(args: string[], env: Record<string, string> = {}) {
  const out = Bun.spawnSync([process.execPath, CLI, ...args], { cwd: WORKBENCH, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  let json: any = null;
  try { json = JSON.parse(out.stdout.toString()); } catch { json = null; }
  return { exitCode: out.exitCode, json, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
}
