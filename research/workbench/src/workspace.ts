/** Agent Workbench workspace: one directory holding three separate SQLite files, bound together
 *  by an immutable sentinel (docs/AGENT_WORKBENCH.md).
 *    workbench.json      sentinel, created exclusively and LAST at init
 *    workbench.sqlite    runs, immutable artifacts and run leases (exact layout, app id ALWB)
 *    checkpoints.sqlite  LangGraph SqliteSaver checkpoints (app id ALWC + binding row)
 *    trials.sqlite       a workspace-private research trials registry (exact v1/v2 layout)
 *  A directory is never adopted: init needs a path that does not exist; open needs a valid
 *  sentinel and every store bound to its workspace ID. Nothing here reads arbitrary files. */
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { hostname } from 'node:os';
import { validateApprovalKey } from './job-approval';
import { assertSafePath } from '../../../src/path-safety';
import { ResearchTrials } from '../../../src/research-trials';
import { holderLiveness, isSelf, leaseStart, leaseToken, type Liveness } from './process-identity';
import { HEX64, NAME, UUID, canonicalJson, sha256 } from './ids';

export const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');
export const LAB_ROOT = join(REPO_ROOT, 'data', 'lab');
export const WORKBENCH_ENTRY = 'research/workbench';
export const SENTINEL_FILE = 'workbench.json';
export const STORE_FILES = Object.freeze({ store: 'workbench.sqlite', checkpoints: 'checkpoints.sqlite', registry: 'trials.sqlite' });
const STORE_APP_ID = 0x414c5742, CHECKPOINT_APP_ID = 0x414c5743; // 'ALWB', 'ALWC'
const STORE_SCHEMA = 'algory-workbench-store-v2', CHECKPOINT_SCHEMA = 'algory-workbench-checkpoints-v1';
export { NAME } from './ids';
export const ARTIFACT_KINDS = ['research-proposal', 'backtest-result', 'review'] as const;
export type ArtifactKind = typeof ARTIFACT_KINDS[number];
const MAX_ARTIFACT_BYTES = 256 * 1024, MAX_INPUT_BYTES = 16 * 1024, MAX_REGISTRY_GROUPS = 10000;

const STORE_DDL = `CREATE TABLE workbench_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE runs (run_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, input_sha256 TEXT NOT NULL, input TEXT NOT NULL, trial_id TEXT NOT NULL UNIQUE);
  CREATE TABLE artifacts (run_id TEXT NOT NULL REFERENCES runs(run_id), kind TEXT NOT NULL CHECK (kind IN ('research-proposal','backtest-result','review')),
    sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, body TEXT NOT NULL, published_at TEXT NOT NULL, PRIMARY KEY (run_id, kind));
  CREATE TABLE leases (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), token TEXT NOT NULL, host TEXT NOT NULL, pid INTEGER NOT NULL, acquired_at TEXT NOT NULL);
  CREATE TRIGGER workbench_meta_no_update BEFORE UPDATE ON workbench_meta BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER workbench_meta_no_delete BEFORE DELETE ON workbench_meta BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER runs_no_update BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER runs_no_delete BEFORE DELETE ON runs BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER artifacts_no_update BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER artifacts_no_delete BEFORE DELETE ON artifacts BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;`;
const ROLE_DDL = `CREATE TABLE evidence_role_runs (run_id TEXT PRIMARY KEY REFERENCES runs(run_id));
  CREATE TABLE evidence_role_receipts (run_id TEXT NOT NULL REFERENCES evidence_role_runs(run_id),
    role TEXT NOT NULL CHECK (role IN ('researcher','reviewer')), sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (run_id, role));
  CREATE TRIGGER evidence_role_runs_no_update BEFORE UPDATE ON evidence_role_runs BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER evidence_role_runs_no_delete BEFORE DELETE ON evidence_role_runs BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER evidence_role_receipts_no_update BEFORE UPDATE ON evidence_role_receipts BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER evidence_role_receipts_no_delete BEFORE DELETE ON evidence_role_receipts BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;`;
const CHECKPOINT_DDL = `CREATE TABLE workbench_checkpoint_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TRIGGER workbench_checkpoint_meta_no_update BEFORE UPDATE ON workbench_checkpoint_meta BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;
  CREATE TRIGGER workbench_checkpoint_meta_no_delete BEFORE DELETE ON workbench_checkpoint_meta BEGIN SELECT RAISE(ABORT, 'workbench records are immutable'); END;`;
/** Objects SqliteSaver may add next to our binding table; anything else is foreign. */
const CHECKPOINT_ALLOWED = new Set(['workbench_checkpoint_meta', 'sqlite_autoindex_workbench_checkpoint_meta_1', 'workbench_checkpoint_meta_no_update',
  'workbench_checkpoint_meta_no_delete', 'checkpoints', 'writes', 'sqlite_autoindex_checkpoints_1', 'sqlite_autoindex_writes_1']);

type MasterRow = { type: string; name: string; tbl_name: string; sql: string | null };
const MASTER = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
let storeLayouts: { base: string; withRoles: string } | null = null;
function expectedStoreLayouts() {
  if (!storeLayouts) {
    const db = new Database(':memory:');
    try {
      db.exec(STORE_DDL);
      const base = JSON.stringify(db.query(MASTER).all());
      db.exec(ROLE_DDL);
      storeLayouts = { base, withRoles: JSON.stringify(db.query(MASTER).all()) };
    } finally { db.close(); }
  }
  return storeLayouts;
}
function hasEvidenceRoleLayout(store: Database) {
  const actual = JSON.stringify(store.query(MASTER).all()), expected = expectedStoreLayouts();
  if (actual === expected.withRoles) return true;
  if (actual === expected.base) return false;
  throw new Error('workbench.sqlite is not an exact Agent Workbench store');
}
/** Explicit BEGIN IMMEDIATE/COMMIT (Bun's transaction wrapper keeps Windows file handles open). */
export function immediate<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (error) { if (db.inTransaction) db.exec('ROLLBACK'); throw error; }
}
const openDb = (path: string, readonly = false) => {
  const db = readonly ? new Database(path, { readonly: true }) : new Database(path);
  db.exec('PRAGMA busy_timeout=5000');
  if (!readonly) db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
  return db;
};
const meta = (db: Database, table: string) => Object.fromEntries((db.query(`SELECT key, value FROM ${table}`).all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
const appId = (db: Database) => (db.query('PRAGMA application_id').get() as { application_id: number }).application_id;

export type Sentinel = { kind: 'algory-agent-workbench'; version: 2; workspaceId: string; createdAt: string; synthetic: true; stores: typeof STORE_FILES; approvalKey?: string; note: string };
export type RunRecord = { runId: string; name: string; createdAt: string; inputSha256: string; input: unknown; trialId: string };
export type Artifact = { runId: string; kind: ArtifactKind; sha256: string; bytes: number; body: any; publishedAt: string };
export type EvidenceRole = 'researcher' | 'reviewer';
export type RoleReceipt = { role: EvidenceRole; sha256: string; body: unknown };

/** Resolve the workspace directory: a bounded name under data/lab, or an explicit run directory. */
export function workspaceDir(options: { workspace?: string; labDir?: string }): string {
  if ((options.workspace === undefined) === (options.labDir === undefined)) throw new Error('Exactly one of --workspace <name> or --lab-dir <path> is required');
  if (options.workspace !== undefined) {
    if (!NAME.test(options.workspace)) throw new Error('Workspace name must match ^[a-z0-9][a-z0-9-]{0,47}$');
    return join(LAB_ROOT, options.workspace);
  }
  if (typeof options.labDir !== 'string' || !options.labDir || options.labDir.length > 400) throw new Error('Invalid --lab-dir');
  return resolve(options.labDir);
}

/** Create a NEW workspace directory and its three stores; the sentinel is written last. */
export function initWorkspace(dir: string, approvalKey?: string): Sentinel {
  if (approvalKey !== undefined) validateApprovalKey(approvalKey);
  const full = assertSafePath(resolve(dir));
  if (full === LAB_ROOT || dirname(full) === full) throw new Error('Workspace must be its own new directory');
  if (dirname(full) === LAB_ROOT) mkdirSync(LAB_ROOT, { recursive: true });
  if (!existsSync(dirname(full))) throw new Error('Parent directory of a new lab directory must exist');
  try { mkdirSync(full); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Refusing to adopt an existing directory: ${full}`);
    throw error;
  }
  const workspaceId = crypto.randomUUID();
  const fresh = (name: string) => { const path = join(full, name); writeFileSync(path, '', { flag: 'wx' }); return path; };
  const registryPath = fresh(STORE_FILES.registry);
  new ResearchTrials(registryPath).close();
  const registryIdentity = fileIdentity(registryPath);
  const store = openDb(fresh(STORE_FILES.store));
  try {
    immediate(store, () => {
      store.exec(STORE_DDL);
      store.exec(ROLE_DDL);
      bind(store, 'workbench_meta', STORE_SCHEMA, workspaceId);
      store.query('INSERT INTO workbench_meta VALUES (?,?)').run('registry-file', registryIdentity);
      if (approvalKey !== undefined) store.query('INSERT INTO workbench_meta VALUES (?,?)').run('approval-key', approvalKey);
      store.exec(`PRAGMA application_id=${STORE_APP_ID}`);
    });
    store.exec('PRAGMA journal_mode=WAL');
  }
  finally { store.close(); }
  initCheckpointDb(join(full, STORE_FILES.checkpoints), workspaceId);
  const sentinel: Sentinel = { kind: 'algory-agent-workbench', version: 2, workspaceId, createdAt: new Date().toISOString(), synthetic: true, stores: { ...STORE_FILES },
    ...(approvalKey !== undefined ? { approvalKey } : {}),
    note: 'Synthetic fixture workspace. Not market data, not the operator trial registry, not evidence or approval.' };
  writeFileSync(join(full, SENTINEL_FILE), JSON.stringify(sentinel, null, 1) + '\n', { flag: 'wx' });
  return sentinel;
}
function bind(db: Database, table: string, schema: string, workspaceId: string) {
  const q = db.query(`INSERT INTO ${table} VALUES (?,?)`);
  q.run('schema', schema); q.run('workspace', workspaceId);
}

export function initCheckpointDb(path: string, workspaceId: string) {
  const file = assertSafePath(path);
  writeFileSync(file, '', { flag: 'wx' });
  const db = openDb(file);
  try {
    immediate(db, () => {
      db.exec(CHECKPOINT_DDL);
      bind(db, 'workbench_checkpoint_meta', CHECKPOINT_SCHEMA, workspaceId);
      db.exec(`PRAGMA application_id=${CHECKPOINT_APP_ID}`);
    });
  } finally { db.close(); }
}

export function acquireRunLease(store: Database, runId: string) {
  const host = hostname().slice(0, 120), token = leaseToken();
  return immediate(store, () => {
    const held = store.query('SELECT * FROM leases WHERE run_id=?').get(runId) as { token: string; host: string; pid: number; acquired_at: string } | null;
    let reason: 'dead' | 'pid-reused' = 'dead';
    if (held) {
      const holder = { pid: held.pid, start: leaseStart(held.token) };
      const liveness: Liveness | 'other-host' | 'self' = held.host !== host ? 'other-host' : isSelf(holder) ? 'self' : holderLiveness(holder);
      if (liveness !== 'dead' && liveness !== 'pid-reused')
        throw new Error(`Run is held by another worker (host ${held.host}, pid ${held.pid}, since ${held.acquired_at}${liveness === 'unknown' ? '; its liveness cannot be determined' : ''}); refusing to race its checkpoint writes`);
      reason = liveness;
      store.query('DELETE FROM leases WHERE run_id=?').run(runId);
    }
    store.query('INSERT INTO leases VALUES (?,?,?,?,?)').run(runId, token, host, process.pid, new Date().toISOString());
    return { token, takenOverFrom: held ? { pid: held.pid, acquiredAt: held.acquired_at, reason } : null };
  });
}

export function releaseRunLease(store: Database, runId: string, token: string) {
  immediate(store, () => store.query('DELETE FROM leases WHERE run_id=? AND token=?').run(runId, token));
}

function ordinaryFile(dir: string, name: string, limit?: number): string {
  const path = assertSafePath(join(dir, name), dir);
  if (!existsSync(path)) throw new Error(`Workspace file missing: ${name}`);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || (limit !== undefined && stat.size > limit)) throw new Error(`Workspace file is not a bounded ordinary unlinked file: ${name}`);
  return path;
}
function fileIdentity(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.ino === 0n) throw new Error('Workspace registry lacks a stable unlinked file identity');
  return `${stat.dev}:${stat.ino}`;
}
export function checkSqliteCompanions(dir: string, files: readonly string[] = Object.values(STORE_FILES)) {
  for (const file of files) for (const suffix of ['-wal', '-shm', '-journal']) {
    const name = `${file}${suffix}`;
    try { lstatSync(join(dir, name)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    try { ordinaryFile(dir, name); }
    catch (error) {
      // The last SQLite connection can delete an ordinary sidecar between the two checks.
      try { lstatSync(join(dir, name)); }
      catch (statError) { if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue; }
      throw error;
    }
  }
}
function readSentinel(dir: string): Sentinel {
  const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(ordinaryFile(dir, SENTINEL_FILE, 4096))));
  const keys = ['kind', 'version', 'workspaceId', 'createdAt', 'synthetic', 'stores', 'note'];
  if (raw && Object.hasOwn(raw, 'approvalKey')) { validateApprovalKey(raw.approvalKey); keys.push('approvalKey'); }
  if (!raw || Object.keys(raw).length !== keys.length || keys.some(k => !Object.hasOwn(raw, k)) || raw.kind !== 'algory-agent-workbench' || raw.version !== 2 ||
      !UUID.test(raw.workspaceId) || raw.synthetic !== true || canonicalJson(raw.stores) !== canonicalJson(STORE_FILES) || !Number.isFinite(Date.parse(raw.createdAt)))
    throw new Error('Workspace sentinel is not a valid Agent Workbench sentinel');
  return raw as Sentinel;
}

/** Discover named fixtures from their sentinels without opening their databases. */
export function listNamedWorkspaces(root: string) {
  const lab = assertSafePath(root);
  if (!existsSync(lab)) return [];
  const workspaces: { name: string; createdAt: string }[] = [];
  for (const entry of readdirSync(lab, { withFileTypes: true })) {
    if (!entry.isDirectory() || !NAME.test(entry.name)) continue;
    try {
      const path = assertSafePath(join(lab, entry.name), lab);
      const { createdAt } = readSentinel(path);
      workspaces.push({ name: entry.name, createdAt });
    } catch {
      // A directory being initialized, an unrelated folder, or an invalid sentinel is not a workspace.
    }
  }
  return workspaces.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.name.localeCompare(b.name)).slice(0, 100);
}

export class Workspace {
  readonly store: Database;
  readonly checkpointPath: string;
  readonly registry: ResearchTrials;
  private constructor(readonly dir: string, readonly sentinel: Sentinel, store: Database, registry: ResearchTrials, checkpointPath: string,
    private readonly roleLayout: boolean) {
    this.store = store; this.registry = registry; this.checkpointPath = checkpointPath;
  }
  get id() { return this.sentinel.workspaceId; }
  /** Validate sentinel and every store BEFORE handing any DB to other code. */
  static open(dir: string, options: { readonly?: boolean } = {}): Workspace {
    const full = assertSafePath(resolve(dir));
    if (!existsSync(full) || !lstatSync(full).isDirectory()) throw new Error(`Not a workspace directory: ${full}`);
    const sentinel = readSentinel(full);
    const storePath = ordinaryFile(full, STORE_FILES.store), checkpointPath = ordinaryFile(full, STORE_FILES.checkpoints), registryPath = ordinaryFile(full, STORE_FILES.registry);
    checkSqliteCompanions(full);
    const store = openDb(storePath, options.readonly);
    let registry: ResearchTrials | null = null;
    try {
      let roleLayout = false;
      immediateRead(store, () => {
        if (appId(store) !== STORE_APP_ID) throw new Error('workbench.sqlite is not an exact Agent Workbench store');
        roleLayout = hasEvidenceRoleLayout(store);
        const m = meta(store, 'workbench_meta');
        if (m['approval-key'] !== sentinel.approvalKey) throw new Error('Workspace approval key does not match its bound metadata');
        if (Object.keys(m).length !== (sentinel.approvalKey ? 4 : 3) || m.schema !== STORE_SCHEMA || m.workspace !== sentinel.workspaceId) throw new Error('workbench.sqlite is bound to a different workspace');
        if (m['registry-file'] !== fileIdentity(registryPath)) throw new Error('trials.sqlite is bound to a different workspace or was replaced');
      });
      checkCheckpointDb(checkpointPath, sentinel.workspaceId);
      registry = new ResearchTrials(registryPath, { readonly: options.readonly });
      const foreign = (registry.db.query("SELECT COUNT(*) AS n FROM trial_groups WHERE json_extract(owner, '$.entry') IS NOT ? OR lane IS NOT 'research-lab'").get(WORKBENCH_ENTRY) as { n: number }).n;
      const total = (registry.db.query('SELECT COUNT(*) AS n FROM trial_groups').get() as { n: number }).n;
      if (foreign || total > MAX_REGISTRY_GROUPS) throw new Error('trials.sqlite contains trial groups not written by this workbench; refusing to adopt it');
      if (!roleLayout && !options.readonly) {
        immediate(store, () => {
          if (!hasEvidenceRoleLayout(store)) store.exec(ROLE_DDL);
        });
        roleLayout = true;
      }
      return new Workspace(full, sentinel, store, registry, checkpointPath, roleLayout);
    } catch (error) { store.close(); registry?.close(); throw error; }
  }
  close() { this.store.close(); this.registry.close(); }

  /** Record a run once. Same name + same input reuses it; anything else is a conflict. */
  ensureRun(run: Omit<RunRecord, 'createdAt' | 'input'> & { input: unknown }, withEvidenceRoles = false): RunRecord {
    const input = canonicalJson(run.input);
    if (Buffer.byteLength(input) > MAX_INPUT_BYTES || sha256(input) !== run.inputSha256 || !UUID.test(run.runId) || !UUID.test(run.trialId) || !NAME.test(run.name)) throw new Error('Invalid run record');
    return immediate(this.store, () => {
      const existing = this.run(run.name);
      if (existing) {
        if (existing.runId !== run.runId || existing.inputSha256 !== run.inputSha256 || existing.trialId !== run.trialId)
          throw new Error(`Run ${run.name} already exists with a different identity (input, workspace or trial); choose a new run name`);
        return existing;
      }
      this.store.query('INSERT INTO runs VALUES (?,?,?,?,?,?)').run(run.runId, run.name, new Date().toISOString(), run.inputSha256, input, run.trialId);
      if (withEvidenceRoles) this.store.query('INSERT INTO evidence_role_runs VALUES (?)').run(run.runId);
      return this.run(run.name)!;
    });
  }
  run(name: string): RunRecord | null {
    const r = this.store.query('SELECT * FROM runs WHERE name=?').get(name) as any;
    if (!r) return null;
    if (sha256(r.input) !== r.input_sha256) throw new Error(`Run ${name} input digest mismatch (tampered store)`);
    return { runId: r.run_id, name: r.name, createdAt: r.created_at, inputSha256: r.input_sha256, input: JSON.parse(r.input), trialId: r.trial_id };
  }
  runs(limit = 100, order: 'oldest' | 'newest' = 'oldest'): RunRecord[] {
    const query = order === 'newest' ? 'SELECT name FROM runs ORDER BY rowid DESC LIMIT ?' : 'SELECT name FROM runs ORDER BY rowid LIMIT ?';
    return (this.store.query(query).all(Math.max(1, Math.min(1000, limit))) as { name: string }[]).map(r => this.run(r.name)!);
  }
  /** Immutable publication: insert under BEGIN IMMEDIATE, or verify the identical existing artifact. */
  publish(runId: string, kind: ArtifactKind, body: unknown): Artifact {
    const text = canonicalJson(body), digest = sha256(text), bytes = Buffer.byteLength(text);
    if (bytes > MAX_ARTIFACT_BYTES) throw new Error('Artifact exceeds 256 KiB');
    return immediate(this.store, () => {
      const existing = this.artifact(runId, kind);
      if (existing) {
        if (existing.sha256 !== digest) throw new Error(`Artifact ${kind} of run ${runId} already published with different content; refusing to overwrite`);
        return existing;
      }
      this.store.query('INSERT INTO artifacts VALUES (?,?,?,?,?,?)').run(runId, kind, digest, bytes, text, new Date().toISOString());
      return this.artifact(runId, kind)!;
    });
  }
  /** Verified read: the stored digest must match the stored bytes. */
  artifact(runId: string, kind: ArtifactKind): Artifact | null {
    const r = this.store.query('SELECT * FROM artifacts WHERE run_id=? AND kind=?').get(runId, kind) as any;
    if (!r) return null;
    if (!HEX64.test(r.sha256) || sha256(r.body) !== r.sha256 || Buffer.byteLength(r.body) !== r.bytes) throw new Error(`Artifact ${kind} of run ${runId} failed its digest check (tampered store)`);
    return { runId: r.run_id, kind: r.kind, sha256: r.sha256, bytes: r.bytes, body: JSON.parse(r.body), publishedAt: r.published_at };
  }
  evidenceRolesEnabled(runId: string): boolean {
    return this.roleLayout && this.store.query('SELECT 1 FROM evidence_role_runs WHERE run_id=?').get(runId) !== null;
  }
  roleReceipt(runId: string, role: EvidenceRole): RoleReceipt | null {
    if (!this.roleLayout) return null;
    const row = this.store.query('SELECT sha256, bytes, body FROM evidence_role_receipts WHERE run_id=? AND role=?')
      .get(runId, role) as { sha256: string; bytes: number; body: string } | null;
    if (!row) return null;
    if (!HEX64.test(row.sha256) || row.bytes > MAX_ARTIFACT_BYTES || Buffer.byteLength(row.body) !== row.bytes || sha256(row.body) !== row.sha256) {
      throw new Error(`Role receipt ${role} failed its digest check`);
    }
    return { role, sha256: row.sha256, body: JSON.parse(row.body) };
  }
  publishRoleReceipt(runId: string, role: EvidenceRole, body: unknown): RoleReceipt {
    const text = canonicalJson(body), digest = sha256(text), bytes = Buffer.byteLength(text);
    if (bytes > MAX_ARTIFACT_BYTES) throw new Error('Role receipt exceeds 256 KiB');
    return immediate(this.store, () => {
      if (!this.evidenceRolesEnabled(runId)) throw new Error('Run has no evidence role profile');
      const previous = this.roleReceipt(runId, role);
      if (previous) {
        if (previous.sha256 !== digest) throw new Error(`Role receipt ${role} already recorded with different content`);
        return previous;
      }
      this.store.query('INSERT INTO evidence_role_receipts VALUES (?,?,?,?,?)').run(runId, role, digest, bytes, text);
      return { role, sha256: digest, body: JSON.parse(text) };
    });
  }
  /** One worker per run. Refused while the holder is live, is this very process, runs on another
   *  host, or cannot be judged (start identity unknown). Taken over only from a holder that is
   *  definitely gone: no such process, or its PID now runs with a different start identity. */
  acquireLease(runId: string) { return acquireRunLease(this.store, runId); }
  releaseLease(runId: string, token: string) { releaseRunLease(this.store, runId, token); }
  /** Lease holder with its recorded start identity (null for legacy tokens), for liveness checks. */
  leaseHolder(runId: string) {
    const row = this.store.query('SELECT token, host, pid, acquired_at AS acquiredAt FROM leases WHERE run_id=?')
      .get(runId) as { token: string; host: string; pid: number; acquiredAt: string } | null;
    return row ? { host: row.host, pid: row.pid, start: leaseStart(row.token), acquiredAt: row.acquiredAt } : null;
  }
  lease(runId: string) { return this.store.query('SELECT host, pid, acquired_at AS acquiredAt FROM leases WHERE run_id=?').get(runId) as { host: string; pid: number; acquiredAt: string } | null; }
  /** Latest checkpoint id for a thread, read-only and without deserializing (inspection only). */
  latestCheckpointId(threadId: string): string | null {
    const db = openDb(this.checkpointPath, true);
    try {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='checkpoints'").get()) return null;
      const row = db.query('SELECT checkpoint_id FROM checkpoints WHERE thread_id=? ORDER BY checkpoint_id DESC LIMIT 1').get(threadId) as { checkpoint_id: string } | null;
      return row?.checkpoint_id ?? null;
    } finally { db.close(); }
  }
}
function immediateRead(db: Database, fn: () => void) {
  db.exec('BEGIN');
  try { fn(); } finally { if (db.inTransaction) db.exec('COMMIT'); }
}
/** Binding row and app id must match; only SqliteSaver's own tables may sit beside them. */
export function checkCheckpointDb(path: string, workspaceId: string) {
  const db = openDb(path, true);
  try {
    immediateRead(db, () => {
      const names = (db.query(MASTER).all() as MasterRow[]).map(r => r.name);
      if (appId(db) !== CHECKPOINT_APP_ID || names.some(n => !CHECKPOINT_ALLOWED.has(n)) || !names.includes('workbench_checkpoint_meta')) throw new Error('checkpoints.sqlite is not an Agent Workbench checkpoint store');
      const m = meta(db, 'workbench_checkpoint_meta');
      if (Object.keys(m).length !== 2 || m.schema !== CHECKPOINT_SCHEMA || m.workspace !== workspaceId) throw new Error('checkpoints.sqlite is bound to a different workspace');
    });
  } finally { db.close(); }
}
