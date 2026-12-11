/** LangGraph checkpointing for the workbench: upstream SqliteSaver over bun:sqlite.
 *  SqliteSaver.fromConnString would construct better-sqlite3 (a native addon we never build), so
 *  the constructor is given a small compatibility object over an already-validated bun:sqlite
 *  connection. Only the methods SqliteSaver calls are provided. */
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const WORKBENCH_DIR = resolve(import.meta.dir, '..');
export const PINNED = Object.freeze({ '@langchain/core': '1.5.1', '@langchain/langgraph': '1.7.5', '@langchain/langgraph-checkpoint-sqlite': '1.1.1' });
export type PinnedPackage = keyof typeof PINNED;

/** Disable LangSmith tracing before any LangChain module loads: the workbench has no network. */
export function disableTracing() {
  for (const key of ['LANGSMITH_TRACING', 'LANGCHAIN_TRACING_V2', 'LANGCHAIN_TRACING', 'LANGSMITH_TRACING_V2']) process.env[key] = 'false';
  for (const key of ['LANGSMITH_API_KEY', 'LANGCHAIN_API_KEY', 'LANGSMITH_ENDPOINT', 'LANGCHAIN_ENDPOINT']) delete process.env[key];
}

/** Installed version of a pinned package, read from the workbench's own node_modules. */
export function installedVersion(name: PinnedPackage): string | null {
  const path = join(WORKBENCH_DIR, 'node_modules', ...name.split('/'), 'package.json');
  try {
    if (!existsSync(path) || statSync(path).size > 256 * 1024) return null;
    const pkg = JSON.parse(readFileSync(path, 'utf8'));
    return pkg?.name === name && typeof pkg.version === 'string' ? pkg.version : null;
  } catch { return null; }
}
export function versionReport() {
  return Object.fromEntries((Object.keys(PINNED) as PinnedPackage[]).map(name => {
    const installed = installedVersion(name);
    return [name, { pinned: PINNED[name], installed, ok: installed === PINNED[name] }];
  })) as Record<PinnedPackage, { pinned: string; installed: string | null; ok: boolean }>;
}
/** Refuse to run on unpinned dependencies. */
export function requirePinned(names: PinnedPackage[]) {
  const report = versionReport();
  const bad = names.filter(n => !report[n].ok);
  if (bad.length) throw new Error(`Pinned workbench dependencies missing or different: ${bad.map(n => `${n} (pinned ${PINNED[n]}, installed ${report[n].installed ?? 'none'})`).join(', ')}. ` +
    'Run `npm ci --ignore-scripts` in research/workbench (docs/AGENT_WORKBENCH.md).');
}
/** better-sqlite3 is a transitive JS dependency of SqliteSaver; its native addon is never needed. */
export function betterSqliteNative(): { installed: boolean; nativeBinaryPresent: boolean } {
  const base = join(WORKBENCH_DIR, 'node_modules', 'better-sqlite3');
  return { installed: existsSync(join(base, 'package.json')), nativeBinaryPresent: existsSync(join(base, 'build', 'Release', 'better_sqlite3.node')) };
}

/** better-sqlite3-shaped facade over bun:sqlite for the SqliteSaver constructor.
 *  - pragma(text) -> db.exec('PRAGMA text')
 *  - prepare(sql) -> cached db.query(sql) (finalized on close), with get() mapping null to undefined
 *  - transaction(fn) -> explicit BEGIN IMMEDIATE/COMMIT/ROLLBACK (Bun's wrapper leaks Windows handles) */
export function bunSqliteCompat(db: Database) {
  const compat = {
    pragma(text: string) { db.exec(`PRAGMA ${text}`); return undefined; },
    exec(sql: string) { db.exec(sql); return compat; },
    prepare(sql: string) {
      const statement = db.query(sql);
      return {
        get: (...args: any[]) => { const row = statement.get(...args); return row === null ? undefined : row; },
        all: (...args: any[]) => statement.all(...args),
        run: (...args: any[]) => statement.run(...args),
      };
    },
    transaction<A extends unknown[], R>(fn: (...args: A) => R) {
      return (...args: A): R => {
        db.exec('BEGIN IMMEDIATE');
        try { const out = fn(...args); db.exec('COMMIT'); return out; }
        catch (error) { if (db.inTransaction) db.exec('ROLLBACK'); throw error; }
      };
    },
    close() { db.close(); },
  };
  return compat;
}

export function sqliteSaverAvailable(): boolean { return versionReport()['@langchain/langgraph-checkpoint-sqlite'].ok; }

/** Construct the upstream SqliteSaver on a checkpoint DB path the caller already validated. */
export async function openSqliteSaver(path: string): Promise<{ saver: any; close: () => void }> {
  requirePinned(['@langchain/core', '@langchain/langgraph', '@langchain/langgraph-checkpoint-sqlite']);
  disableTracing();
  const { SqliteSaver } = await import('@langchain/langgraph-checkpoint-sqlite');
  const db = new Database(path);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
  try { return { saver: new SqliteSaver(bunSqliteCompat(db) as any), close: () => db.close() }; }
  catch (error) { db.close(); throw error; }
}
