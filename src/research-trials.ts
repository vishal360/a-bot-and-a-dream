/** Shared research trials registry (docs/RESEARCH_TRIALS.md).
 *
 *  One local authority for "which scored evaluations were attempted", shared by the
 *  server lanes and the CLI graders. It lives in its own SQLite file (default
 *  data/research-trials.sqlite, git-ignored) so CLI tools never open or initialize
 *  data/terminal.sqlite. Research Lab jobs keep their per-job evidence in the terminal
 *  database; registry rows cross-reference them by job/attempt ID.
 *
 *  Rules enforced here:
 *  - A group (one submission / one script run / one HTTP replay) is admitted BEFORE any
 *    scoring with a bounded immutable identity: lane, enumerated candidates, ordered input
 *    hashes, config digest and engine/runtime/source hashes. Callers must not score if
 *    admission throws.
 *  - Candidates are enumerated rows: a batch of N candidates is N candidate evaluations,
 *    never one hypothesis.
 *  - Exactly one terminal status per group; identity, candidates and inputs are append-only
 *    (SQLite triggers reject UPDATE/DELETE).
 *  - Cache hits and exact reruns are distinct kinds, not new independent evaluations.
 *  - No retroactive rows: history from before this registry stays unregistered.
 *  Hashes detect change; they are not authentication against someone able to rewrite this file. */
import { Database } from 'bun:sqlite';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { hostname } from 'node:os';
import { researchHash, researchJson } from './research-lab';
import { configId as defaultConfigId } from './promotion';
import { BTC_PRODUCTION_HOLDOUT_ENTRY, HOLDOUT_LANE, HOLDOUT_LIMITS, checkHoldoutProvenance, parseUtcSecond, parseUtcWindow, validateHoldoutProtocol, type HoldoutProtocol, type HoldoutProvenance } from './research-holdouts';
import { assertSafePath } from './path-safety';

/** v1: trial groups only. v2: v1 plus the prospective holdout book. Both are exact layouts. */
export const TRIALS_SCHEMA = 'algory-research-trials-v1';
export const TRIALS_SCHEMA_V2 = 'algory-research-trials-v2';
export type TrialsSchemaVersion = 'v1' | 'v2';
const SCHEMA_VALUE: Record<TrialsSchemaVersion, string> = { v1: TRIALS_SCHEMA, v2: TRIALS_SCHEMA_V2 };
export const TRIALS_DB_ENV = 'ALGORY_RESEARCH_TRIALS_DB';
export const TRIAL_LANES = ['research-lab', 'fleet-capture-replay', 'legacy-domain-backtest', 'capture-spa-screen', 'history-walkforward', 'own-captures-walkforward', 'prospective-holdout'] as const;
export type TrialLane = typeof TRIAL_LANES[number];
export type TrialKind = 'execution' | 'rerun' | 'cache-hit';
export const TERMINAL_STATUSES = ['completed', 'inconclusive', 'failed', 'cancelled', 'interrupted', 'not-started', 'not-evaluated'] as const;
export type TrialTerminalStatus = typeof TERMINAL_STATUSES[number];
export type TrialStatus = 'started' | TrialTerminalStatus;
export type TrialCandidateInput = { strategyId: string; params: Record<string, number>; artifactHash: string; configId?: string };
export type TrialInputRef = { role: string; ref: string; sha256: string; bytes?: number | null; count?: number | null };
export type TrialSource = { file: string; sha256: string };
export type TrialEngine = { hash: string; version: string; runtime: string; platform: string; arch: string; sources: TrialSource[]; extra?: Record<string, string | number | boolean | null> };
export type TrialMembership = { mode: 'single' | 'enumerated' | 'default-builtins' | 'default-builtins-and-research' | 'configs-file' | 'attempts-file'; sourceSha256?: string | null };
export type TrialRefs = { rerunOfTrial?: string | null; rerunOfJob?: string | null; cacheOfTrial?: string | null; cacheOfJob?: string | null; holdoutRegistration?: string | null };
export type TrialAdmission = {
  id?: string; lane: TrialLane; kind?: TrialKind; entry: string;
  candidates: TrialCandidateInput[]; inputs: TrialInputRef[]; membership: TrialMembership;
  config: Record<string, unknown>; inputDigest: string; engine: Omit<TrialEngine, 'hash'> & { hash?: string }; refs?: TrialRefs;
};
export type TrialError = { kind: string; sha256: string; preview: string };
export type TrialTerminal = {
  status: TrialTerminalStatus; recordedAt: string; recordedBy: string; reconciled: boolean;
  outcome?: string; resultSha256?: string; resultRef?: string; metrics?: Record<string, number | null>; error?: TrialError; note?: string;
};
export type TrialTerminalInput = Omit<TrialTerminal, 'recordedAt' | 'recordedBy' | 'reconciled' | 'error'> & { recordedBy?: string; reconciled?: boolean; error?: unknown; errorKind?: string };
export type TrialExternal = { system: 'research-jobs'; db: string; id: string; ref?: Record<string, string | null> };
export type TrialGroup = {
  seq: number; id: string; admittedAt: string; lane: TrialLane; kind: TrialKind; candidateCount: number; inputCount: number;
  evaluationHash: string; identity: Record<string, unknown> & { refs?: TrialRefs }; owner: { host: string; pid: number; entry: string; runtime: string };
  external: TrialExternal | null; status: TrialStatus; terminal: TrialTerminal | null;
};
export type TrialCandidateRow = { ordinal: number; configId: string; strategyId: string; artifactHash: string; params: Record<string, number> };
export type TrialInputRow = { ordinal: number; role: string; ref: string; sha256: string; bytes: number | null; count: number | null };

const HEX64 = /^[a-f0-9]{64}$/, UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const STRATEGY_ID = /^[a-z0-9-]{2,60}$/, LABEL = /^[a-z0-9][a-z0-9.:_-]{0,63}$/;
const LIMITS = { candidates: 20000, inputs: 100000, sources: 500, identityBytes: 64 * 1024, terminalBytes: 16 * 1024, ref: 300, note: 300, preview: 160 };
export const sha256Hex = (data: string | Uint8Array) => new Bun.CryptoHasher('sha256').update(data).digest('hex');
const clean = (text: string, max: number) => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max);
function boundedText(value: unknown, max: number, name: string): string {
  if (typeof value !== 'string' || !value.length || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid trial ${name}`);
  return value;
}
function label(value: unknown, name: string): string {
  if (typeof value !== 'string' || !LABEL.test(value)) throw new Error(`Invalid trial ${name}`);
  return value;
}
function key(value: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,60}$/.test(value)) throw new Error('Invalid trial key');
  return value;
}
function hex(value: unknown, name: string): string {
  if (typeof value !== 'string' || !HEX64.test(value)) throw new Error(`Invalid trial ${name} hash`);
  return value;
}
const count = (value: unknown, name: string): number | null => {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Invalid trial ${name}`);
  return value as number;
};
/** Bounded scalar-only JSON value (numbers, booleans, null, short strings, small arrays/objects). */
function scalarJson(value: unknown, depth = 0): unknown {
  if (value === undefined) return null;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('Trial config values must be finite'); return value; }
  if (typeof value === 'string') return boundedText(value, 200, 'config string');
  if (depth >= 3) throw new Error('Trial config nesting too deep');
  if (Array.isArray(value)) { if (value.length > 50) throw new Error('Trial config array too long'); return value.map(v => scalarJson(v, depth + 1)); }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 60) throw new Error('Trial config object too large');
    return Object.fromEntries(entries.map(([k, v]) => [key(k), scalarJson(v, depth + 1)]));
  }
  throw new Error('Unsupported trial config value');
}
function configurationSet(value: unknown, name: string): Set<string> {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string') || new Set(value).size !== value.length) {
    throw new Error(`Invalid ${name}`);
  }
  return new Set(value);
}
const BOUNDARY_SCREEN_ENTRY = 'scripts/btc-funding-boundary-screen.ts';
function screenSelectableIds(config: Record<string, unknown>, candidates: TrialCandidateRow[]): Set<string> {
  const all = new Set(candidates.map(candidate => candidate.configId));
  if (!Object.hasOwn(config, 'selectableConfigIds')) return all;
  const selectable = configurationSet(config.selectableConfigIds, 'boundary screen selectableConfigIds');
  for (const id of selectable) {
    if (!all.has(id)) throw new Error('Boundary screen selectableConfigIds contains an unknown candidate: ' + id);
  }
  return selectable;
}
function params(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Trial candidate params must be an object');
  const keys = Object.keys(value).sort();
  if (keys.length > 100) throw new Error('Trial candidate has too many params');
  const out: Record<string, number> = {};
  for (const key of keys) {
    const v = (value as Record<string, unknown>)[key];
    if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key) || typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Trial candidate params must be finite numbers');
    out[key] = v;
  }
  return out;
}
/** Bounded error seal: kind label, digest of the full message, short sanitized preview.
 *  Exported summaries carry only kind and digest; the preview stays in local `show` output. */
export function boundedError(error: unknown, kind = 'exception'): TrialError {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'non-error thrown';
  return { kind: LABEL.test(kind) ? kind : 'exception', sha256: sha256Hex(message), preview: clean(message, LIMITS.preview) };
}

/** Streaming digest of the exact normalized candles passed to an evaluator (avoids
 *  materializing a giant canonical JSON string for million-candle histories). */
export function klinesDigest(klines: readonly { openTime: number; closeTime: number; open: number; high: number; low: number; close: number; volume: number }[]): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update('algory-klines-v1\n');
  for (const k of klines) hasher.update(`${k.openTime},${k.closeTime},${k.open},${k.high},${k.low},${k.close},${k.volume}\n`);
  return hasher.digest('hex');
}

const IMPORT = /(?:import|export)\s[^'"`;]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s+['"](\.{1,2}\/[^'"]+)['"]|new URL\(\s*['"](\.{1,2}\/[^'"]+)['"]/g;
/** Transitive closure of repo-local TypeScript sources reachable by relative imports
 *  (including `new URL('./worker.ts', import.meta.url)` worker entries) from the entries,
 *  hashed from disk. Over-inclusion is harmless; external packages are not followed. */
export function sourceClosure(root: string, entries: string[]): TrialSource[] {
  const base = resolve(root), seen = new Map<string, string>(), queue = entries.map(e => resolve(base, e));
  while (queue.length) {
    const abs = queue.shift()!;
    const rel = relative(base, abs).split(sep).join('/');
    if (seen.has(rel)) continue;
    if (rel.startsWith('..') || !/\.(ts|tsx|py)$/.test(rel)) throw new Error(`Engine source outside project: ${rel}`);
    const bytes = readFileSync(abs);
    seen.set(rel, sha256Hex(bytes));
    if (seen.size > LIMITS.sources) throw new Error('Engine source closure exceeds bound');
    if (!/\.tsx?$/.test(rel)) continue;
    for (const m of bytes.toString('utf8').matchAll(IMPORT)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
      const target = resolve(dirname(abs), spec);
      const found = [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')].find(p => /\.(ts|tsx)$/.test(p) && existsSync(p));
      if (found) queue.push(found);
    }
  }
  return [...seen].map(([file, sha256]) => ({ file, sha256 })).sort((a, b) => a.file.localeCompare(b.file));
}
/** Engine identity for a lane: Bun runtime, platform and the hashed source closure. */
export function engineIdentity(root: string, entries: string[], extra: TrialEngine['extra'] = {}): TrialEngine {
  const body = { version: 'algory-trial-engine-v1', runtime: `bun:${Bun.version}`, platform: process.platform, arch: process.arch, sources: sourceClosure(root, entries), extra };
  return { ...body, hash: researchHash(body) };
}

/** Default registry location: $ALGORY_RESEARCH_TRIALS_DB, else <base>/data/research-trials.sqlite.
 *  Under `bun test` the operator registry inside this repository is refused unless the
 *  environment variable is set explicitly, so tests cannot pollute local history. */
export function trialsPath(base: string): string {
  const explicit = process.env[TRIALS_DB_ENV];
  if (explicit) return resolve(explicit);
  const path = resolve(base, 'data', 'research-trials.sqlite');
  if (process.env.NODE_ENV === 'test' && path.toLowerCase() === resolve(import.meta.dir, '..', 'data', 'research-trials.sqlite').toLowerCase()) {
    throw new Error(`Test isolation: set ${TRIALS_DB_ENV} to a temporary registry; the repository operator registry is not used under bun test`);
  }
  return path;
}
/** Stable, non-reversible reference to a research database file (paths are private). */
export function databaseKey(db: Database): string {
  return db.filename && db.filename !== ':memory:' ? sha256Hex(resolve(db.filename).toLowerCase()).slice(0, 16) : `memory-${crypto.randomUUID()}`;
}
const isBusy = (error: unknown) => /SQLITE_BUSY|database is locked/i.test(`${(error as any)?.code ?? ''} ${(error as any)?.message ?? ''}`);
export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as any)?.code === 'EPERM'; }
}

/** SQLite application_id stamped on every registry file (ASCII 'ALGT'). */
export const TRIALS_APPLICATION_ID = 0x414c4754;
const TRIALS_DDL = `CREATE TABLE IF NOT EXISTS trials_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS trial_groups (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, admitted_at TEXT NOT NULL,
          lane TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('execution','rerun','cache-hit')), candidate_count INTEGER NOT NULL CHECK (candidate_count >= 1),
          input_count INTEGER NOT NULL, evaluation_hash TEXT NOT NULL, identity TEXT NOT NULL, owner TEXT NOT NULL,
          external_system TEXT, external_db TEXT, external_id TEXT, external_ref TEXT,
          status TEXT NOT NULL CHECK (status IN ('started','completed','inconclusive','failed','cancelled','interrupted','not-started','not-evaluated')),
          terminal_at TEXT, terminal TEXT);
        CREATE INDEX IF NOT EXISTS trial_groups_lane ON trial_groups(lane, seq);
        CREATE INDEX IF NOT EXISTS trial_groups_status ON trial_groups(status);
        CREATE INDEX IF NOT EXISTS trial_groups_evaluation ON trial_groups(evaluation_hash);
        CREATE INDEX IF NOT EXISTS trial_groups_external ON trial_groups(external_system, external_db, external_id);
        CREATE TABLE IF NOT EXISTS trial_candidates (group_id TEXT NOT NULL REFERENCES trial_groups(id), ordinal INTEGER NOT NULL, config_id TEXT NOT NULL,
          strategy_id TEXT NOT NULL, artifact_hash TEXT NOT NULL, params TEXT NOT NULL, PRIMARY KEY (group_id, ordinal));
        CREATE TABLE IF NOT EXISTS trial_inputs (group_id TEXT NOT NULL REFERENCES trial_groups(id), ordinal INTEGER NOT NULL, role TEXT NOT NULL, ref TEXT NOT NULL,
          sha256 TEXT NOT NULL, bytes INTEGER, count INTEGER, PRIMARY KEY (group_id, ordinal));
        CREATE TRIGGER IF NOT EXISTS trial_groups_identity_immutable BEFORE UPDATE ON trial_groups
          WHEN NEW.id IS NOT OLD.id OR NEW.seq IS NOT OLD.seq OR NEW.admitted_at IS NOT OLD.admitted_at OR NEW.lane IS NOT OLD.lane OR NEW.kind IS NOT OLD.kind
            OR NEW.candidate_count IS NOT OLD.candidate_count OR NEW.input_count IS NOT OLD.input_count OR NEW.evaluation_hash IS NOT OLD.evaluation_hash
            OR NEW.identity IS NOT OLD.identity OR NEW.owner IS NOT OLD.owner
          BEGIN SELECT RAISE(ABORT, 'trial identity is immutable'); END;
        CREATE TRIGGER IF NOT EXISTS trial_groups_terminal_once BEFORE UPDATE OF status, terminal, terminal_at ON trial_groups
          WHEN OLD.status <> 'started' OR NEW.status = 'started' OR NEW.terminal IS NULL
          BEGIN SELECT RAISE(ABORT, 'trial terminal status is final'); END;
        CREATE TRIGGER IF NOT EXISTS trial_groups_bind_once BEFORE UPDATE OF external_system, external_db, external_id, external_ref ON trial_groups
          WHEN OLD.external_id IS NOT NULL OR OLD.status <> 'started'
          BEGIN SELECT RAISE(ABORT, 'trial external reference is immutable'); END;
        CREATE TRIGGER IF NOT EXISTS trial_groups_append_only BEFORE DELETE ON trial_groups BEGIN SELECT RAISE(ABORT, 'trial records are append-only'); END;
        CREATE TRIGGER IF NOT EXISTS trial_candidates_no_update BEFORE UPDATE ON trial_candidates BEGIN SELECT RAISE(ABORT, 'trial records are append-only'); END;
        CREATE TRIGGER IF NOT EXISTS trial_candidates_no_delete BEFORE DELETE ON trial_candidates BEGIN SELECT RAISE(ABORT, 'trial records are append-only'); END;
        CREATE TRIGGER IF NOT EXISTS trial_inputs_no_update BEFORE UPDATE ON trial_inputs BEGIN SELECT RAISE(ABORT, 'trial records are append-only'); END;
        CREATE TRIGGER IF NOT EXISTS trial_inputs_no_delete BEFORE DELETE ON trial_inputs BEGIN SELECT RAISE(ABORT, 'trial records are append-only'); END;`;
/** v2 additions: immutable registrations and unique immutable one-time uses. A use references the
 *  normal trial group (its terminal seal stays there); it never copies or deletes it. */
const HOLDOUT_DDL = `CREATE TABLE IF NOT EXISTS holdout_registrations (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
          registered_at TEXT NOT NULL, protocol_sha256 TEXT NOT NULL UNIQUE, window_start TEXT NOT NULL, window_end TEXT NOT NULL,
          candidate_sha256 TEXT NOT NULL, config_sha256 TEXT NOT NULL, engine_sha256 TEXT NOT NULL, protocol TEXT NOT NULL,
          CHECK (window_end > window_start AND window_start > registered_at));
        CREATE TABLE IF NOT EXISTS holdout_uses (registration_id TEXT PRIMARY KEY REFERENCES holdout_registrations(id),
          trial_group_id TEXT NOT NULL UNIQUE REFERENCES trial_groups(id), consumed_at TEXT NOT NULL, provenance TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS holdout_registrations_no_update BEFORE UPDATE ON holdout_registrations BEGIN SELECT RAISE(ABORT, 'holdout registrations are immutable'); END;
        CREATE TRIGGER IF NOT EXISTS holdout_registrations_no_delete BEFORE DELETE ON holdout_registrations BEGIN SELECT RAISE(ABORT, 'holdout registrations are immutable'); END;
        CREATE TRIGGER IF NOT EXISTS holdout_uses_no_update BEFORE UPDATE ON holdout_uses BEGIN SELECT RAISE(ABORT, 'holdout uses are immutable'); END;
        CREATE TRIGGER IF NOT EXISTS holdout_uses_no_delete BEFORE DELETE ON holdout_uses BEGIN SELECT RAISE(ABORT, 'holdout uses are immutable'); END;`;
/** Exact DDL of each schema version (fixtures build genuine v1 files from this). */
export function trialsDdl(version: TrialsSchemaVersion): string { return version === 'v1' ? TRIALS_DDL : `${TRIALS_DDL}\n        ${HOLDOUT_DDL}`; }
type MasterRow = { type: string; name: string; tbl_name: string; sql: string | null };
const MASTER_ROWS = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
const canonicalLayouts = new Map<TrialsSchemaVersion, MasterRow[]>();
/** Exact layout: every sqlite_master row (tables, explicit and automatic indexes, triggers and
 *  sqlite_sequence) that the version's DDL produces, with SQLite's stored CREATE text. A genuine
 *  first-release registry has exactly the v1 rows; a migrated v1 file has exactly the v2 rows. */
function expectedLayout(version: TrialsSchemaVersion = 'v1'): MasterRow[] {
  if (!canonicalLayouts.has(version)) {
    const reference = new Database(':memory:');
    try { reference.exec(trialsDdl(version)); canonicalLayouts.set(version, reference.query(MASTER_ROWS).all() as MasterRow[]); }
    finally { reference.close(); }
  }
  return canonicalLayouts.get(version)!;
}
/** Digest of an exact layout; pinned by tests so any DDL edit is a deliberate schema change. */
export function trialsLayoutDigest(version: TrialsSchemaVersion = 'v1'): string { return sha256Hex(JSON.stringify(expectedLayout(version))); }
const rowKey = (r: MasterRow) => `${r.type}:${r.name}`;
export type HoldoutRegistration = { seq: number; id: string; registeredAt: string; protocolSha256: string; window: string; candidateSha256: string; configSha256: string; engineSha256: string; protocol: HoldoutProtocol };
export type StageARegistryProof = { qualificationSha256: string; developmentTrialId: string; developmentResultSha256: string;
  confirmationTrialId: string; confirmationResultSha256: string };
export type HoldoutUse = { registrationId: string; trialGroupId: string; consumedAt: string; provenance: { coverageFraction: number; captures: number; fundingSourceDigest: string; provenanceSha256: string } };
type PreparedAdmission = { id: string; lane: TrialLane; kind: TrialKind; candidates: TrialCandidateRow[]; inputs: TrialInputRow[]; evaluationHash: string; identity: string; owner: string;
  candidateSha256: string; configSha256: string; engineSha256: string };
type Row = { seq: number; id: string; admitted_at: string; lane: string; kind: string; candidate_count: number; input_count: number; evaluation_hash: string; identity: string; owner: string; external_system: string | null; external_db: string | null; external_id: string | null; external_ref: string | null; status: string; terminal: string | null };
export class ResearchTrials {
  readonly db: Database;
  readonly path: string;
  /** Exact layout version verified at open; every write re-verifies the same version. */
  schema: TrialsSchemaVersion = 'v2';
  private readonly retries: number;
  constructor(path: string, options: { readonly?: boolean; busyTimeoutMs?: number; retries?: number } = {}) {
    this.path = path === ':memory:' ? path : resolve(path);
    this.retries = options.retries ?? 4;
    if (options.readonly && !existsSync(this.path)) throw new Error('Research trials registry does not exist yet');
    if (!options.readonly && this.path !== ':memory:') mkdirSync(dirname(this.path), { recursive: true });
    this.db = options.readonly ? new Database(this.path, { readonly: true }) : new Database(this.path, { create: true });
    try {
      // Connection-only settings first; nothing persistent changes until identity is verified.
      this.db.exec(`PRAGMA busy_timeout=${Math.trunc(options.busyTimeoutMs ?? 5000)}`);
      const identity = this.identify();
      if (options.readonly) {
        if (identity === 'empty') throw new Error('Research trials registry is not initialized');
        this.schema = identity;
        return;
      }
      this.db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
      this.enableWal();
      // Fresh files become v2; exact v1 files stay v1 (migration is explicit, see migrateToV2).
      if (identity === 'empty' || this.applicationId() !== TRIALS_APPLICATION_ID) this.write(() => {
        // Re-check under BEGIN IMMEDIATE: a concurrent first initializer may have won.
        const current = this.identify();
        if (current !== 'empty' && this.applicationId() === TRIALS_APPLICATION_ID) return;
        if (current === 'empty') {
          this.db.exec(trialsDdl('v2'));
          this.db.query('INSERT INTO trials_meta VALUES (?,?)').run('schema', TRIALS_SCHEMA_V2);
        }
        this.db.exec(`PRAGMA application_id=${TRIALS_APPLICATION_ID}`);
      }, false);
      this.schema = this.identify() as TrialsSchemaVersion;
      this.assertRegistry();
    } catch (error) { this.db.close(); throw error; }
  }
  private applicationId(): number { return (this.db.query('PRAGMA application_id').get() as { application_id: number }).application_id; }
  /** Classify the file from ONE read snapshot (nested inside write()'s IMMEDIATE transaction when
   *  re-checking under lock) before anything persistent changes:
   *  - 'empty': no schema objects, application_id 0, user_version 0. May be initialized.
   *  - 'registry': the exact v1 layout (every table, index and trigger, including the immutability
   *    triggers, with identical SQL), exactly one meta row with the current schema version,
   *    user_version 0, and application_id 0 (first release, unstamped) or ALGT.
   *  Anything else throws, so partial, altered, wrong-version and foreign files are never
   *  journal-mode switched, stamped, initialized or written. */
  private identify(): 'empty' | TrialsSchemaVersion {
    let rows: MasterRow[] = [], appId = 0, userVersion = 0, meta: { key: string; value: string }[] | null = null, version: TrialsSchemaVersion | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        const read = () => {
          rows = this.db.query(MASTER_ROWS).all() as MasterRow[];
          appId = this.applicationId();
          userVersion = (this.db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
          // Only an exact layout guarantees trials_meta has the key/value columns read here.
          const shape = JSON.stringify(rows);
          version = shape === JSON.stringify(expectedLayout('v1')) ? 'v1' : shape === JSON.stringify(expectedLayout('v2')) ? 'v2' : null;
          meta = version ? this.db.query('SELECT key, value FROM trials_meta ORDER BY key').all() as { key: string; value: string }[] : null;
        };
        if (this.db.inTransaction) read();
        else { this.db.exec('BEGIN'); try { read(); } finally { if (this.db.inTransaction) this.db.exec('COMMIT'); } }
        break;
      } catch (error) {
        // A concurrent first initializer switching to WAL can make reads report a lock without
        // invoking the busy handler; that is transient, not evidence of a foreign file.
        if (isBusy(error) && attempt < this.retries + 4) { Bun.sleepSync(25 * 2 ** Math.min(attempt, 5)); continue; }
        if (isBusy(error)) throw error;
        throw new Error(`Refusing research trials registry path: not a readable SQLite database (${(error as Error).message})`);
      }
    }
    const refuse = (detail: string) => new Error(`Refusing research trials registry path: existing database is not a research trials registry with the exact v1 schema or exact v2 schema (${detail}); nothing was changed`);
    if (!rows.length) {
      if (appId !== 0 || userVersion !== 0) throw refuse('empty database carries a foreign application_id or user_version');
      return 'empty';
    }
    if (userVersion !== 0 || (appId !== 0 && appId !== TRIALS_APPLICATION_ID)) throw refuse('foreign application_id or user_version');
    if (!rows.some(r => r.type === 'table' && r.name === 'trials_meta')) throw refuse('no trials_meta table');
    if (meta === null || version === null) {
      // Diagnose against the closest layout: v2 if any holdout object is present, else v1.
      const expected = expectedLayout(rows.some(r => r.name.startsWith('holdout_')) ? 'v2' : 'v1');
      const have = new Map(rows.map(r => [rowKey(r), r])), want = new Map(expected.map(r => [rowKey(r), r]));
      const missing = [...want.keys()].filter(k => !have.has(k)), extra = [...have.keys()].filter(k => !want.has(k));
      const altered = [...want.keys()].filter(k => have.has(k) && JSON.stringify(have.get(k)) !== JSON.stringify(want.get(k)));
      const list = (label: string, names: string[]) => names.length ? `${label} ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` (+${names.length - 5})` : ''}` : null;
      throw refuse([list('missing', missing), list('unexpected', extra), list('altered', altered)].filter(Boolean).join('; ') || 'layout differs');
    }
    version = version as TrialsSchemaVersion;
    const metaRows = meta as { key: string; value: string }[];
    if (metaRows.length !== 1 || metaRows[0].key !== 'schema' || metaRows[0].value !== SCHEMA_VALUE[version])
      throw refuse(`unsupported meta schema ${clean(JSON.stringify(metaRows.map(m => [m.key, m.value])), 120)} for the ${version} layout`);
    // Only first-release v1 files were written unstamped; a v2 file always carries ALGT.
    if (version === 'v2' && appId !== TRIALS_APPLICATION_ID) throw refuse('unstamped v2 layout');
    return version;
  }
  /** Switching to WAL needs a brief exclusive lock; retry when a concurrent opener holds one. */
  private enableWal() {
    for (let attempt = 0; ; attempt++) {
      try {
        const mode = (this.db.query('PRAGMA journal_mode=WAL').get() as { journal_mode: string }).journal_mode;
        if (mode === 'wal' || this.path === ':memory:') return;
        throw new Error(`database is locked (journal mode ${mode})`);
      } catch (error) { if (!isBusy(error) || attempt >= this.retries + 4) throw error; Bun.sleepSync(25 * 2 ** Math.min(attempt, 5)); }
    }
  }
  /** Exact layout of the version verified at open + stamp, re-read in the current snapshot. A
   *  handle opened on v1 refuses to write after another process migrated the file; reopen it. */
  private assertRegistry() {
    const current = this.identify();
    if (current === 'empty' || this.applicationId() !== TRIALS_APPLICATION_ID) throw new Error('Research trials registry is not initialized');
    if (current !== this.schema) throw new Error(`Research trials registry schema changed from ${this.schema} to ${current} under this handle; reopen it`);
  }
  /** BEGIN IMMEDIATE serializes writers across processes; SQLITE_BUSY beyond busy_timeout is retried.
   *  Explicit BEGIN/COMMIT rather than Database.transaction(): with Bun 1.2 the wrapper's cached
   *  statements keep file handles open after close() until GC, which blocks deletion on Windows. */
  private write<T>(fn: () => T, verify = true): T {
    for (let attempt = 0; ; attempt++) {
      try {
        this.db.exec('BEGIN IMMEDIATE');
        // Every write re-verifies the exact layout under the write lock, so a ledger whose
        // immutability triggers were dropped or altered after open cannot accept rows.
        if (verify) this.assertRegistry();
        const out = fn();
        this.db.exec('COMMIT');
        return out;
      } catch (error) {
        if (this.db.inTransaction) this.db.exec('ROLLBACK');
        if (!isBusy(error) || attempt >= this.retries) throw error;
        Bun.sleepSync(25 * 2 ** attempt);
      }
    }
  }
  /** Persist a bounded immutable identity before scoring. Idempotent for the same ID and
   *  identity (safe retry); the same ID with a different identity is refused. */
  admit(input: TrialAdmission, options: { requireNew?: boolean } = {}): TrialGroup {
    if (input?.lane === HOLDOUT_LANE) throw new Error('Prospective holdout trials are admitted only by admitHoldoutTrial');
    if (input?.entry === 'scripts/btc-stage-a.ts') throw new Error('BTC Stage A trials require window admission');
    const prepared = this.prepare(input);
    return this.write(() => {
      if (options.requireNew && this.db.query('SELECT 1 FROM trial_groups WHERE id=?').get(prepared.id)) {
        throw new Error('Trial ID already admitted; this campaign does not repeat scoring');
      }
      return this.insertPrepared(prepared);
    });
  }
  /** Runs under the same write lock as the new development admission. Candidate keys are
   * qualified by execution ID: failed trials count, and a new execution with identical
   * rule/parameter names is not, by itself, an exact retry. */
  /** A predeclared campaign must list every earlier Lighter development admission, failed or not, with the
   * selectable choices it adds. A linked exact rerun adds none, and a trial whose configurations are already
   * declared as overlapping priors adds none here because they are counted there. */
  private checkCampaign(incoming: PreparedAdmission, window: { market: string }) {
    const config = JSON.parse(incoming.identity).config;
    if (!Object.hasOwn(config, 'campaignTrials')) return;
    const declared: unknown = config.campaignTrials;
    if (window.market !== 'lighter-btc-1' || !Array.isArray(declared) || declared.some(entry =>
      !entry || typeof entry !== 'object' || Object.keys(entry).length !== 2 || typeof entry.trialId !== 'string' ||
      !Number.isSafeInteger(entry.choices) || entry.choices < 0)) throw new Error('Invalid campaign trial declaration');
    const claimed = new Map<string, number>(declared.map((entry: { trialId: string; choices: number }) => [entry.trialId, entry.choices]));
    if (claimed.size !== declared.length) throw new Error('Invalid campaign trial declaration');
    const overlapping = new Set<string>((Object.hasOwn(config, 'priorConfigurations') ? config.priorConfigurations : [])
      .map((key: string) => key.split('/')[0]));
    const rows = this.db.query<{ id: string }, []>(`SELECT id FROM trial_groups WHERE lane='history-walkforward' AND (
      json_extract(owner, '$.entry')='${BOUNDARY_SCREEN_ENTRY}' OR (json_extract(owner, '$.entry')='scripts/btc-stage-a.ts'
      AND json_extract(identity, '$.config.stageAWindow.market')='lighter-btc-1'
      AND json_extract(identity, '$.config.stageAWindow.phase')='development')) ORDER BY seq`).all();
    const evaluations = new Map<string, string>();
    for (const { id } of rows) {
      const group = this.get(id);
      const parent = group.kind === 'rerun' ? group.identity.refs?.rerunOfTrial : undefined;
      const exactRerun = typeof parent === 'string' && evaluations.get(parent) === group.evaluationHash;
      evaluations.set(id, group.evaluationHash);
      const selectable = group.owner.entry === BOUNDARY_SCREEN_ENTRY
        ? screenSelectableIds(group.identity.config as Record<string, unknown>, group.candidates).size : group.candidates.length;
      const expected = exactRerun || overlapping.has(id) ? 0 : selectable;
      if (!claimed.has(id)) throw new Error('Campaign declaration omits a registered Lighter development trial: ' + id);
      if (claimed.get(id) !== expected) {
        throw new Error(`Campaign declaration for ${id} claims ${claimed.get(id)} choices; the registry supports ${expected}`);
      }
      claimed.delete(id);
    }
    if (claimed.size) throw new Error('Campaign declaration lists an unregistered trial: ' + [...claimed.keys()][0]);
  }
  private checkDevelopmentProvenance(incoming: PreparedAdmission, window: { market: string; fromMs: number; toMs: number }) {
    const config = JSON.parse(incoming.identity).config;
    const declared: unknown = Object.hasOwn(config, 'priorConfigurations') ? config.priorConfigurations : [];
    const outstanding = configurationSet(declared, 'prior configuration declaration');
    const outstandingSelectable = configurationSet(Object.hasOwn(config, 'priorSelectableConfigurations')
      ? config.priorSelectableConfigurations : declared, 'prior selectable configuration declaration');
    const seen = new Map<string, string>();
    const candlePair = (inputs: TrialInputRow[]) => {
      const candles = inputs.filter(row => row.role === 'lighter-candles');
      const manifests = inputs.filter(row => row.role === 'lighter-candle-manifest');
      return candles.length === 1 && manifests.length === 1 ? { candles: candles[0], manifest: manifests[0] } : null;
    };
    const target = candlePair(incoming.inputs);
    const rows = this.db.query<{ id: string; span: string | null }, []>(`
      SELECT id, CASE WHEN json_extract(owner, '$.entry')='scripts/btc-stage-a.ts'
        THEN identity -> '$.config.stageAWindow' ELSE identity -> '$.config.sample' END AS span
      FROM trial_groups WHERE lane='history-walkforward' ORDER BY seq`).all();
    for (const row of rows) {
      const sample = row.span === null ? null : JSON.parse(row.span);
      if (!sample || !Number.isSafeInteger(sample.fromMs) || !Number.isSafeInteger(sample.toMs) ||
          sample.fromMs < 0 || sample.toMs <= sample.fromMs) {
        throw new Error('Unresolved development provenance: invalid or missing registered window');
      }
      if (sample.toMs <= window.fromMs || window.toMs <= sample.fromMs) continue;
      const group = this.get(row.id);
      const prior = candlePair(group.inputs);
      // An earlier Stage A overlap has already been vetoed by the one-use reservation.
      // For the boundary screen the immutable config and both source input rows must agree.
      if (window.market !== 'lighter-btc-1' || group.owner.entry !== BOUNDARY_SCREEN_ENTRY ||
          !target || !prior || sample.candleSha256 !== prior.candles.sha256 || sample.manifestSha256 !== prior.manifest.sha256 ||
          !Number.isSafeInteger(sample.candles) || sample.candles < 1 || sample.candles !== prior.candles.count ||
          prior.candles.sha256 !== target.candles.sha256 || prior.manifest.sha256 !== target.manifest.sha256 ||
          prior.candles.count !== target.candles.count || !this.verify(group.id)) {
        throw new Error('Unresolved overlapping development source provenance');
      }
      const selectable = screenSelectableIds(group.identity.config as Record<string, unknown>, group.candidates);
      if (group.kind === 'rerun') {
        const parent = group.identity.refs?.rerunOfTrial;
        if (!parent || seen.get(parent) !== group.evaluationHash) throw new Error('Unresolved overlapping rerun provenance');
      } else {
        if (group.kind !== 'execution') throw new Error('Unresolved overlapping trial kind');
        for (const candidate of group.candidates) {
          const key = group.id + '/' + candidate.configId;
          if (!outstanding.delete(key)) throw new Error('Development declaration omits a registered shared-source configuration: ' + key);
          if (selectable.has(candidate.configId) && !outstandingSelectable.delete(key)) {
            throw new Error('Development declaration omits a prior selectable configuration: ' + key);
          }
        }
      }
      seen.set(group.id, group.evaluationHash);
    }
    if (outstanding.size) throw new Error('Development declaration contains an extra prior configuration');
    if (outstandingSelectable.size) throw new Error('Development declaration contains an extra prior selectable configuration');
  }
  /** Reserve a Stage A window before opening its tape. The same BTC clock period cannot be
   * reused under a separate plan or market, including failed or interrupted attempts. */
  admitBtcStageA(input: TrialAdmission, window: { market: string; fromMs: number; toMs: number; phase: 'development' | 'confirmation' }) {
    if (input.entry !== 'scripts/btc-stage-a.ts' || input.lane !== 'history-walkforward' ||
        !['binance-btcusdt', 'lighter-btc-1'].includes(window.market) || !['development', 'confirmation'].includes(window.phase) ||
        !Number.isSafeInteger(window.fromMs) || !Number.isSafeInteger(window.toMs) || window.fromMs < 0 || window.toMs <= window.fromMs) {
      throw new Error('Invalid BTC Stage A window admission');
    }
    const reservation = input.config.confirmationReservation as { fromMs: number; toMs: number } | undefined;
    if (reservation && (window.phase !== 'development' || !Number.isSafeInteger(reservation.fromMs) || !Number.isSafeInteger(reservation.toMs) ||
        reservation.fromMs < window.toMs || reservation.toMs <= reservation.fromMs || reservation.toMs > 8.64e15)) {
      throw new Error('Invalid prospective Stage A reservation');
    }
    const prepared = this.prepare({ ...input, config: { ...input.config, stageAWindow: window } });
    return this.write(() => {
      if (this.db.query('SELECT 1 FROM trial_groups WHERE id=?').get(prepared.id)) throw new Error('Stage A phase has already been admitted');
      const overlap = this.db.query(`SELECT 1 FROM trial_groups
        WHERE lane='history-walkforward' AND json_extract(owner, '$.entry')='scripts/btc-stage-a.ts'
        AND json_extract(identity, '$.config.stageAWindow.fromMs')<? AND json_extract(identity, '$.config.stageAWindow.toMs')>? LIMIT 1`);
      if (overlap.get(window.toMs, window.fromMs)) throw new Error('Stage A window overlaps an admitted protected use');
      if (window.phase === 'development') this.checkDevelopmentProvenance(prepared, window);
      const planSha256 = input.inputs.find(row => row.role === 'stage-a-plan')?.sha256 ?? '';
      const matchingReservation = this.db.query(`SELECT g.id FROM trial_groups g
        JOIN trial_inputs p ON p.group_id=g.id AND p.role='stage-a-plan'
        WHERE g.lane='history-walkforward' AND json_extract(g.owner, '$.entry')='scripts/btc-stage-a.ts'
        AND (g.status='started' OR json_extract(g.terminal, '$.outcome')='historical-criteria-cleared')
        AND json_extract(g.identity, '$.config.confirmationReservation.fromMs')<? AND json_extract(g.identity, '$.config.confirmationReservation.toMs')>?
        AND NOT (p.sha256=? AND json_extract(g.identity, '$.config.confirmationReservation.fromMs')=?
          AND json_extract(g.identity, '$.config.confirmationReservation.toMs')=?) LIMIT 1`);
      if (matchingReservation.get(window.toMs, window.fromMs, window.phase === 'confirmation' ? planSha256 : '', window.fromMs, window.toMs)) {
        throw new Error('Stage A window overlaps a reserved prospective confirmation');
      }
      if (reservation && (reservation.fromMs <= Date.now() || overlap.get(reservation.toMs, reservation.fromMs) ||
          matchingReservation.get(reservation.toMs, reservation.fromMs, '', reservation.fromMs, reservation.toMs))) {
        throw new Error('Prospective Stage A reservation must be unused and start after development admission');
      }
      if (window.phase === 'confirmation' && this.schema === 'v2' && this.db.query(
        'SELECT 1 FROM holdout_registrations WHERE window_start < ? AND window_end > ? LIMIT 1'
      ).get(new Date(window.toMs).toISOString(), new Date(window.fromMs).toISOString())) {
        throw new Error('Stage A confirmation overlaps a prospective holdout registration');
      }
      if (reservation && this.schema === 'v2' && this.db.query(
        'SELECT 1 FROM holdout_registrations WHERE window_start < ? AND window_end > ? LIMIT 1'
      ).get(new Date(reservation.toMs).toISOString(), new Date(reservation.fromMs).toISOString())) {
        throw new Error('Stage A reservation overlaps a prospective holdout registration');
      }
      // Last, so window and reservation refusals keep their specific reasons.
      if (window.phase === 'development') this.checkCampaign(prepared, window);
      return this.insertPrepared(prepared);
    });
  }
  /** Validation and identity only; no database access. */
  private prepare(input: TrialAdmission): PreparedAdmission {
    const id = input.id ?? crypto.randomUUID();
    if (!UUID.test(id)) throw new Error('Invalid trial ID');
    if (!(TRIAL_LANES as readonly string[]).includes(input.lane)) throw new Error('Unknown trial lane');
    const kind = input.kind ?? 'execution';
    if (!['execution', 'rerun', 'cache-hit'].includes(kind)) throw new Error('Invalid trial kind');
    if (!Array.isArray(input.candidates) || !input.candidates.length || input.candidates.length > LIMITS.candidates) throw new Error(`Trial needs 1-${LIMITS.candidates} enumerated candidates`);
    if (!Array.isArray(input.inputs) || input.inputs.length > LIMITS.inputs) throw new Error(`Trial inputs exceed ${LIMITS.inputs}`);
    const candidates: TrialCandidateRow[] = input.candidates.map((c, ordinal) => {
      if (typeof c?.strategyId !== 'string' || !STRATEGY_ID.test(c.strategyId)) throw new Error('Invalid trial candidate strategyId');
      const p = params(c.params);
      return { ordinal, configId: c.configId === undefined ? defaultConfigId(c.strategyId, p) : boundedText(c.configId, 120, 'configId'), strategyId: c.strategyId, artifactHash: hex(c.artifactHash, 'artifact'), params: p };
    });
    if (new Set(candidates.map(c => c.configId)).size !== candidates.length) throw new Error('Duplicate trial candidates');
    const inputs: TrialInputRow[] = input.inputs.map((x, ordinal) => ({ ordinal, role: label(x?.role, 'input role'), ref: boundedText(x?.ref, LIMITS.ref, 'input ref'), sha256: hex(x?.sha256, 'input'), bytes: count(x?.bytes, 'input bytes'), count: count(x?.count, 'input count') }));
    const sources = input.engine?.sources;
    if (!Array.isArray(sources) || sources.length > LIMITS.sources) throw new Error('Invalid trial engine sources');
    const { hash: suppliedHash, ...engineBody } = input.engine;
    const engine = { ...engineBody, sources: sources.map(s => ({ file: boundedText(s?.file, 200, 'engine source'), sha256: hex(s?.sha256, 'engine source') })) };
    const engineHash = researchHash(engine);
    if (suppliedHash !== undefined && suppliedHash !== engineHash) throw new Error('Trial engine identity hash mismatch');
    const membership = { mode: label(input.membership?.mode, 'membership'), sourceSha256: input.membership?.sourceSha256 == null ? null : hex(input.membership.sourceSha256, 'membership source') };
    const refs: TrialRefs = {};
    for (const key of ['rerunOfTrial', 'rerunOfJob', 'cacheOfTrial', 'cacheOfJob', 'holdoutRegistration'] as const) {
      const v = input.refs?.[key];
      if (v === undefined) continue;
      if (v !== null && !UUID.test(v)) throw new Error(`Invalid trial ref ${key}`);
      refs[key] = v;
    }
    const evaluation = { version: 1, lane: input.lane, candidates: { count: candidates.length, sha256: researchHash(candidates) }, inputs: { count: inputs.length, sha256: researchHash(inputs) },
      membership, config: scalarJson(input.config), inputDigest: hex(input.inputDigest, 'input digest'), engine: { ...engine, hash: engineHash } };
    if (input.entry === BOUNDARY_SCREEN_ENTRY) screenSelectableIds(evaluation.config as Record<string, unknown>, candidates);
    const evaluationHash = researchHash(evaluation);
    const identity = researchJson({ ...evaluation, kind, refs, evaluationHash });
    if (Buffer.byteLength(identity) > LIMITS.identityBytes) throw new Error('Trial identity exceeds bound');
    const owner = JSON.stringify({ host: clean(hostname(), 120), pid: process.pid, entry: boundedText(input.entry, 120, 'entry'), runtime: `bun:${Bun.version}` });
    return { id, lane: input.lane, kind, candidates, inputs, evaluationHash, identity, owner,
      candidateSha256: evaluation.candidates.sha256, configSha256: researchHash(evaluation.config), engineSha256: engineHash };
  }
  /** Inside a write transaction only. */
  private insertPrepared(p: PreparedAdmission): TrialGroup {
    const existing = this.db.query('SELECT * FROM trial_groups WHERE id=?').get(p.id) as Row | null;
    if (existing) {
      if (existing.identity !== p.identity) throw new Error('Trial ID already admitted with a different identity');
      return this.row(existing);
    }
    this.db.query('INSERT INTO trial_groups (id, admitted_at, lane, kind, candidate_count, input_count, evaluation_hash, identity, owner, status) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(p.id, new Date().toISOString(), p.lane, p.kind, p.candidates.length, p.inputs.length, p.evaluationHash, p.identity, p.owner, 'started');
    const c = this.db.query('INSERT INTO trial_candidates VALUES (?,?,?,?,?,?)'), i = this.db.query('INSERT INTO trial_inputs VALUES (?,?,?,?,?,?,?)');
    for (const x of p.candidates) c.run(p.id, x.ordinal, x.configId, x.strategyId, x.artifactHash, JSON.stringify(x.params));
    for (const x of p.inputs) i.run(p.id, x.ordinal, x.role, x.ref, x.sha256, x.bytes, x.count);
    return this.row(this.db.query('SELECT * FROM trial_groups WHERE id=?').get(p.id) as Row);
  }
  /** One-time cross-reference to the per-job record held in another database. */
  bind(id: string, external: TrialExternal): TrialGroup {
    if (external.system !== 'research-jobs' || !/^[a-z0-9-]{1,60}$/.test(external.db) || !UUID.test(external.id)) throw new Error('Invalid trial external reference');
    const ref = external.ref ? JSON.stringify(Object.fromEntries(Object.entries(external.ref).map(([k, v]) => [key(k), v === null ? null : boundedText(v, 80, 'ref value')]))) : null;
    return this.write(() => {
      const row = this.db.query('SELECT * FROM trial_groups WHERE id=?').get(id) as Row | null;
      if (!row) throw new Error('Unknown trial');
      if (row.external_id === external.id && row.external_db === external.db && row.external_ref === ref) return this.row(row);
      this.db.query('UPDATE trial_groups SET external_system=?, external_db=?, external_id=?, external_ref=? WHERE id=?').run(external.system, external.db, external.id, ref, id);
      return this.row(this.db.query('SELECT * FROM trial_groups WHERE id=?').get(id) as Row);
    });
  }
  /** Record the single terminal status with a bounded seal. Repeating the identical
   *  terminal (same status and result hash) is a no-op; a conflicting one is refused. */
  finish(id: string, input: TrialTerminalInput): TrialGroup {
    if (!(TERMINAL_STATUSES as readonly string[]).includes(input.status)) throw new Error('Invalid trial terminal status');
    const terminal: TrialTerminal = { status: input.status, recordedAt: new Date().toISOString(), recordedBy: label(input.recordedBy ?? 'caller', 'recorder'), reconciled: input.reconciled === true };
    if (input.outcome !== undefined) terminal.outcome = label(input.outcome, 'outcome');
    if (input.resultSha256 !== undefined) terminal.resultSha256 = hex(input.resultSha256, 'result');
    if (input.resultRef !== undefined) terminal.resultRef = boundedText(input.resultRef, LIMITS.ref, 'result ref');
    if (input.metrics !== undefined) {
      const entries = Object.entries(input.metrics);
      if (entries.length > 20 || entries.some(([k, v]) => !/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(k) || (v !== null && (typeof v !== 'number' || !Number.isFinite(v))))) throw new Error('Invalid trial metrics');
      terminal.metrics = Object.fromEntries(entries);
    }
    if (input.error !== undefined) terminal.error = boundedError(input.error, input.errorKind);
    if (input.note !== undefined) terminal.note = clean(String(input.note), LIMITS.note);
    const json = JSON.stringify(terminal);
    if (Buffer.byteLength(json) > LIMITS.terminalBytes) throw new Error('Trial terminal seal exceeds bound');
    return this.write(() => {
      const row = this.db.query('SELECT * FROM trial_groups WHERE id=?').get(id) as Row | null;
      if (!row) throw new Error('Unknown trial');
      if (row.status !== 'started') {
        const prior = row.terminal ? JSON.parse(row.terminal) as TrialTerminal : null;
        if (row.status === input.status && prior?.resultSha256 === terminal.resultSha256) return this.row(row);
        throw new Error(`Trial already terminal (${row.status}); terminal status is final`);
      }
      this.db.query('UPDATE trial_groups SET status=?, terminal=?, terminal_at=? WHERE id=?').run(terminal.status, json, terminal.recordedAt, id);
      return this.row(this.db.query('SELECT * FROM trial_groups WHERE id=?').get(id) as Row);
    });
  }
  private requireV2() {
    if (this.schema !== 'v2') throw new Error('Registry schema v1 has no prospective holdout book; migrate explicitly with scripts/research-trials.ts migrate (docs/RESEARCH_TRIALS.md)');
  }
  /** The caller verifies the audit bytes. This rechecks the immutable seals in the registry transaction. */
  private assertStageAForHoldout(protocol: HoldoutProtocol, proof: StageARegistryProof | undefined, beforeMs: number) {
    if (!protocol.engine.entries.includes(BTC_PRODUCTION_HOLDOUT_ENTRY)) {
      if (proof || protocol.btcStageAQualificationSha256) throw new Error('Stage A qualification requires the production BTC runner');
      return;
    }
    if (!proof || !protocol.btcStageAQualificationSha256 || proof.qualificationSha256 !== protocol.btcStageAQualificationSha256) {
      throw new Error('Production BTC requires the audited Stage A qualification pinned in the protocol');
    }
    const development = this.get(proof.developmentTrialId), confirmation = this.get(proof.confirmationTrialId);
    const planPin = (trial: typeof development) => trial.inputs.find(row => row.role === 'stage-a-plan')?.sha256;
    for (const [phase, trial, hash] of [['development', development, proof.developmentResultSha256],
      ['confirmation', confirmation, proof.confirmationResultSha256]] as const) {
      const config = trial.identity.config as { phase?: string } | undefined;
      if (trial.owner.entry !== 'scripts/btc-stage-a.ts' || trial.lane !== 'history-walkforward' || config?.phase !== phase ||
          trial.status !== 'completed' || trial.terminal?.outcome !== 'historical-criteria-cleared' ||
          trial.terminal.resultSha256 !== hash || !this.verify(trial.id) || !(Date.parse(trial.terminal.recordedAt) <= beforeMs)) {
        throw new Error(`Stage A ${phase} registry seal differs from the audited qualification`);
      }
    }
    const confirmationEngine = confirmation.identity.engine as TrialEngine | undefined;
    const ruleSha256 = confirmationEngine?.sources?.find(source => source.file === 'src/btc-hourly-breakout.ts')?.sha256;
    if (development.seq >= confirmation.seq || development.terminal!.recordedAt > confirmation.admittedAt ||
        !planPin(development) || planPin(development) !== planPin(confirmation) ||
        confirmation.candidateCount !== 1 || protocol.candidates.length !== 1 || confirmation.candidates[0]?.strategyId !== protocol.candidates[0].strategyId ||
        !ruleSha256 || protocol.candidates[0].artifactHash !== ruleSha256 || Object.keys(protocol.candidates[0].params).length !== 0 ||
        !confirmation.inputs.some(row => row.role === 'development-report' && row.sha256 === proof.developmentResultSha256)) {
      throw new Error('Stage A registry selection or candidate differs from the audited qualification');
    }
  }
  /** Freeze one prospective holdout. The protocol must validate completely and have no open gate;
   *  registration time is this transaction's clock, and the window must start strictly later. */
  registerHoldout(raw: unknown, options: { id?: string; stageA?: StageARegistryProof } = {}): HoldoutRegistration {
    this.requireV2();
    const v = validateHoldoutProtocol(raw);
    if (v.errors.length || !v.protocol) throw new Error(`Invalid holdout protocol: ${v.errors.slice(0, 8).join('; ')}${v.errors.length > 8 ? ` (+${v.errors.length - 8})` : ''}`);
    if (v.draft) throw new Error(`Draft holdout protocol refused; open gates: ${v.openGates.map(g => g.gate).join(', ')}`);
    const id = options.id ?? crypto.randomUUID();
    if (!UUID.test(id)) throw new Error('Invalid holdout registration ID');
    const protocol = v.protocol, window = parseUtcWindow(protocol.window)!, frozenMs = parseUtcSecond(protocol.frozenAt)!;
    const stageA = options.stageA && { ...options.stageA };
    const candidateSha256 = researchHash(this.candidateRows(protocol.candidates)), configSha256 = researchHash(scalarJson(protocol.config));
    return this.write(() => {
      const now = Date.now();
      this.assertStageAForHoldout(protocol, stageA, frozenMs);
      if (frozenMs > now) throw new Error('Holdout protocol frozenAt is in the future');
      if (now - frozenMs > HOLDOUT_LIMITS.maxFreezeAgeSeconds * 1000) throw new Error('Holdout protocol froze more than 7 days before registration; refreeze it');
      if (window.startMs <= now) throw new Error('Holdout window must start strictly after registration');
      if (window.startMs - now > HOLDOUT_LIMITS.maxLeadSeconds * 1000) throw new Error('Holdout window starts more than 366 days after registration');
      if (this.db.query(`SELECT 1 FROM trial_groups WHERE lane='history-walkforward' AND json_extract(owner, '$.entry')='scripts/btc-stage-a.ts'
        AND (status='started' OR json_extract(terminal, '$.outcome')='historical-criteria-cleared')
        AND json_extract(identity, '$.config.confirmationReservation.fromMs')<? AND json_extract(identity, '$.config.confirmationReservation.toMs')>? LIMIT 1`)
        .get(window.endMs, window.startMs)) throw new Error('Holdout window overlaps a reserved Stage A confirmation');
      if (this.db.query('SELECT 1 FROM holdout_registrations WHERE protocol_sha256=?').get(v.protocolSha256)) throw new Error('This exact protocol is already registered');
      if (stageA && this.db.query("SELECT 1 FROM holdout_registrations WHERE json_extract(protocol, '$.btcStageAQualificationSha256')=? LIMIT 1").get(stageA.qualificationSha256)) {
        throw new Error('This Stage A qualification already reserved one prospective holdout');
      }
      // Single BTC market-1 lane: two holdouts over overlapping time would evaluate the same
      // market data. Half-open [start, end): adjacent windows are allowed. Checked under the write
      // lock, against every registration whether consumed or not.
      const startIso = new Date(window.startMs).toISOString(), endIso = new Date(window.endMs).toISOString();
      const overlap = this.db.query('SELECT id, window_start, window_end FROM holdout_registrations WHERE window_start < ? AND window_end > ? ORDER BY seq LIMIT 1').get(endIso, startIso) as { id: string; window_start: string; window_end: string } | null;
      if (overlap) throw new Error(`Holdout window overlaps registration ${overlap.id} (${overlap.window_start}/${overlap.window_end}); each BTC window can be held out once`);
      this.db.query('INSERT INTO holdout_registrations (id, registered_at, protocol_sha256, window_start, window_end, candidate_sha256, config_sha256, engine_sha256, protocol) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, new Date(now).toISOString(), v.protocolSha256, new Date(window.startMs).toISOString(), new Date(window.endMs).toISOString(), candidateSha256, configSha256, protocol.engine.hash, v.canonical);
      return this.holdoutRow(this.db.query('SELECT * FROM holdout_registrations WHERE id=?').get(id) as any);
    });
  }
  /** Consume a registration and admit exactly its trial in ONE BEGIN IMMEDIATE transaction, before
   *  any scoring. Refused (nothing written) when the window has not ended, the candidates, config or
   *  engine differ from the frozen digests, the provenance does not fit the window/venue/coverage,
   *  or the registration was already used (including by a concurrent caller). A consumed holdout
   *  stays consumed whatever the trial's later terminal status is; the use references the trial. */
  admitHoldoutTrial(registrationId: string, input: { id?: string; entry: string; candidates: TrialCandidateInput[]; config: Record<string, unknown>;
    engine: TrialAdmission['engine']; provenance: HoldoutProvenance; inputManifestSha256?: string; inputLineageSha256?: string;
    qualification?: { sha256: string; expiresMs: number }; stageA?: StageARegistryProof }): { trial: TrialGroup; use: HoldoutUse } {
    this.requireV2();
    const registration = this.holdout(registrationId).registration;
    const window = parseUtcWindow(registration.protocol.window)!;
    if (Date.now() < window.endMs) throw new Error('Holdout window has not ended; admission refused');
    const facts = checkHoldoutProvenance(registration.protocol, input.provenance);
    if (facts.errors.length) throw new Error(`Holdout provenance refused: ${facts.errors.slice(0, 5).join('; ')}`);
    const funding = input.provenance.funding;
    if (funding.observedAt > Math.floor(Date.now() / 1000)) throw new Error('Funding observation is in the future; admission refused');
    const inputs: TrialInputRef[] = [...facts.captures.map(c => ({ role: 'capture', ref: `capture:${c.captureId}`, sha256: c.sha256, count: c.frames })),
      { role: 'funding-history', ref: `funding:${funding.from}-${funding.to}`, sha256: funding.sourceDigest, count: funding.rows }];
    // Identity binding only. The trusted caller must verify and independently pin the manifest.
    if (input.inputManifestSha256 !== undefined) inputs.push({ role: 'input-manifest', ref: `holdout:${registration.id}/input-manifest`,
      sha256: hex(input.inputManifestSha256, 'holdout input manifest') });
    if (input.inputLineageSha256 !== undefined) {
      if (input.inputManifestSha256 === undefined) throw new Error('Holdout input lineage requires an input manifest');
      inputs.push({ role: 'input-lineage', ref: `holdout:${registration.id}/input-lineage`, sha256: hex(input.inputLineageSha256, 'holdout input lineage') });
    }
    const qualification = input.qualification ? { ...input.qualification } : null;
    const stageA = input.stageA && { ...input.stageA };
    if (registration.protocol.engine.entries.includes(BTC_PRODUCTION_HOLDOUT_ENTRY) &&
        (input.entry !== BTC_PRODUCTION_HOLDOUT_ENTRY || !qualification || !stageA)) throw new Error('Production BTC admission requires its runner, signed review and audited Stage A qualification');
    if (input.entry === BTC_PRODUCTION_HOLDOUT_ENTRY && !registration.protocol.engine.entries.includes(BTC_PRODUCTION_HOLDOUT_ENTRY)) {
      throw new Error('The production BTC runner was not frozen for this holdout');
    }
    if (stageA) {
      inputs.push({ role: 'stage-a-qualification', ref: `holdout:${registration.id}/stage-a`, sha256: stageA.qualificationSha256 },
        { role: 'stage-a-development', ref: `trial:${stageA.developmentTrialId}`, sha256: stageA.developmentResultSha256 },
        { role: 'stage-a-confirmation', ref: `trial:${stageA.confirmationTrialId}`, sha256: stageA.confirmationResultSha256 });
    }
    if (qualification) {
      if (!input.inputLineageSha256 || !Number.isSafeInteger(qualification.expiresMs) || qualification.expiresMs <= Date.now()) {
        throw new Error('Holdout qualification expired or lacks verified lineage');
      }
      inputs.push({ role: 'qualification', ref: `holdout:${registration.id}/qualification`, sha256: hex(qualification.sha256, 'holdout qualification') });
    }
    const prepared = this.prepare({ id: input.id, lane: HOLDOUT_LANE, kind: 'execution', entry: input.entry, candidates: input.candidates, inputs,
      membership: { mode: 'enumerated' }, config: input.config, engine: input.engine, refs: { holdoutRegistration: registration.id },
      inputDigest: researchHash({ registration: registration.id, protocolSha256: registration.protocolSha256, config: input.config, candidates: input.candidates, inputs }) });
    for (const [name, actual, frozen] of [['candidate', prepared.candidateSha256, registration.candidateSha256], ['config', prepared.configSha256, registration.configSha256],
      ['engine', prepared.engineSha256, registration.engineSha256]] as const) if (actual !== frozen) throw new Error(`Holdout ${name} digest differs from the frozen registration; admission refused`);
    const provenance = { coverageFraction: facts.coverageFraction, captures: facts.captures.length, fundingSourceDigest: funding.sourceDigest, provenanceSha256: researchHash(input.provenance) };
    return this.write(() => {
      if (Date.now() < window.endMs) throw new Error('Holdout window has not ended; admission refused');
      if (qualification && Date.now() >= qualification.expiresMs) throw new Error('Holdout qualification expired before admission');
      if (funding.observedAt > Math.floor(Date.now() / 1000)) throw new Error('Funding observation is in the future; admission refused');
      const row = this.db.query('SELECT protocol_sha256 FROM holdout_registrations WHERE id=?').get(registration.id) as { protocol_sha256: string } | null;
      if (row?.protocol_sha256 !== registration.protocolSha256) throw new Error('Holdout registration changed or vanished; admission refused');
      this.assertStageAForHoldout(registration.protocol, stageA, parseUtcSecond(registration.protocol.frozenAt)!);
      const used = this.db.query('SELECT trial_group_id FROM holdout_uses WHERE registration_id=?').get(registration.id) as { trial_group_id: string } | null;
      if (used) throw new Error(`Holdout already used by trial ${used.trial_group_id}; a prospective holdout is one-use`);
      if (this.db.query('SELECT 1 FROM trial_groups WHERE id=?').get(prepared.id)) throw new Error('Trial ID already exists; a holdout trial must be new');
      const trial = this.insertPrepared(prepared), consumedAt = new Date().toISOString();
      this.db.query('INSERT INTO holdout_uses VALUES (?,?,?,?)').run(registration.id, trial.id, consumedAt, JSON.stringify(provenance));
      return { trial, use: { registrationId: registration.id, trialGroupId: trial.id, consumedAt, provenance } };
    });
  }
  /** Bounded inspection: registrations newest first, each with its use and the referenced trial's status. */
  holdouts(limit = 50) {
    this.requireV2();
    const n = Math.max(1, Math.min(500, Math.trunc(limit)));
    return (this.db.query('SELECT * FROM holdout_registrations ORDER BY seq DESC LIMIT ?').all(n) as any[]).map(r => this.holdoutSummary(this.holdoutRow(r)));
  }
  holdout(id: string) {
    this.requireV2();
    if (!UUID.test(id)) throw new Error('Invalid holdout registration ID');
    const row = this.db.query('SELECT * FROM holdout_registrations WHERE id=?').get(id) as any;
    if (!row) throw new Error('Unknown holdout registration');
    return this.holdoutSummary(this.holdoutRow(row));
  }
  private holdoutSummary(registration: HoldoutRegistration) {
    const use = this.db.query('SELECT * FROM holdout_uses WHERE registration_id=?').get(registration.id) as { registration_id: string; trial_group_id: string; consumed_at: string; provenance: string } | null;
    const trial = use ? this.db.query('SELECT status, terminal FROM trial_groups WHERE id=?').get(use.trial_group_id) as { status: string; terminal: string | null } | null : null;
    const end = parseUtcWindow(registration.protocol.window)!.endMs;
    return { registration, state: use ? 'consumed' : Date.now() < end ? 'awaiting-window-end' : 'available-once',
      use: use ? { registrationId: use.registration_id, trialGroupId: use.trial_group_id, consumedAt: use.consumed_at, provenance: JSON.parse(use.provenance) } as HoldoutUse : null,
      trial: trial ? { id: use!.trial_group_id, status: trial.status, outcome: trial.terminal ? JSON.parse(trial.terminal).outcome ?? null : null } : null };
  }
  private holdoutRow(r: any): HoldoutRegistration {
    return { seq: r.seq, id: r.id, registeredAt: r.registered_at, protocolSha256: r.protocol_sha256, window: JSON.parse(r.protocol).window,
      candidateSha256: r.candidate_sha256, configSha256: r.config_sha256, engineSha256: r.engine_sha256, protocol: JSON.parse(r.protocol) };
  }
  private candidateRows(candidates: TrialCandidateInput[]): TrialCandidateRow[] {
    return this.prepare({ lane: HOLDOUT_LANE, entry: 'digest', candidates, inputs: [], membership: { mode: 'enumerated' }, config: {}, inputDigest: '0'.repeat(64),
      engine: { version: 'digest', runtime: 'digest', platform: 'digest', arch: 'digest', sources: [] } }).candidates;
  }
  /** Explicit one-way v1 -> v2 migration. Requires an exact v1 file and a NEW backup path.
   *  1. VACUUM INTO a unique sibling temporary (same directory, so same volume) and verify it
   *     read-only as exact v1 with the same row counts.
   *  2. Publish it with an exclusive hard link: if the final path exists by then, even as an empty
   *     sentinel, publication fails and that file is left untouched. Only our temporary is removed.
   *  3. Under BEGIN IMMEDIATE, re-verify exact v1 and that no other connection committed since the
   *     backup, then add the holdout tables/triggers, set the meta version and stamp.
   *  Any refusal leaves the source unmigrated. The hooks are test seams that can only cause refusal. */
  static migrateToV2(path: string, backupPath: string, options: { beforePublish?: () => void; onBackupWritten?: () => void } = {}) {
    const source = assertSafePath(resolve(path)), backup = assertSafePath(resolve(backupPath));
    if (!existsSync(source)) throw new Error('Registry to migrate does not exist');
    const refuseBackup = () => new Error('Backup path must be a new file; refusing to overwrite');
    if (backup === source || existsSync(backup) || existsSync(`${backup}-wal`) || existsSync(`${backup}-journal`)) throw refuseBackup();
    const temporary = assertSafePath(join(dirname(backup), `.${basename(backup)}.${crypto.randomUUID()}.tmp`));
    const trials = new ResearchTrials(source);
    let wroteTemporary = false;
    try {
      if (trials.schema === 'v2') throw new Error('Registry is already v2; nothing was changed');
      const dataVersion = () => (trials.db.query('PRAGMA data_version').get() as { data_version: number }).data_version;
      const counts = (db: Database) => db.query('SELECT (SELECT COUNT(*) FROM trial_groups) AS groups, (SELECT COUNT(*) FROM trial_candidates) AS candidates, (SELECT COUNT(*) FROM trial_inputs) AS inputs').get() as Record<string, number>;
      const before = dataVersion(), expected = counts(trials.db);
      if (existsSync(temporary)) throw new Error('Temporary backup name collision; retry');
      wroteTemporary = true;
      trials.db.query('VACUUM INTO ?').run(temporary);
      const stat = lstatSync(temporary);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error('Temporary backup is not an ordinary unlinked file; nothing migrated');
      const copy = new ResearchTrials(temporary, { readonly: true });
      try { if (copy.schema !== 'v1' || JSON.stringify(counts(copy.db)) !== JSON.stringify(expected)) throw new Error('Backup verification failed; nothing migrated'); }
      finally { copy.close(); }
      options.beforePublish?.();
      try { linkSync(temporary, backup); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw refuseBackup();
        throw new Error(`Backup could not be published with a same-volume hard link (${(error as Error).message}); nothing migrated`);
      }
      options.onBackupWritten?.();
      trials.write(() => {
        if (trials.identify() !== 'v1') throw new Error('Registry is no longer exact v1; nothing migrated');
        if (dataVersion() !== before) throw new Error('Registry changed after the backup was written (another writer is active); nothing migrated. Stop writers and retry with a new backup path');
        trials.db.exec(HOLDOUT_DDL);
        trials.db.query("UPDATE trials_meta SET value=? WHERE key='schema'").run(TRIALS_SCHEMA_V2);
        trials.db.exec(`PRAGMA application_id=${TRIALS_APPLICATION_ID}`);
      }, false);
      trials.schema = 'v2';
      trials.assertRegistry();
      return { schema: 'v2' as const, backup, ...expected };
    } finally {
      trials.close();
      // Our own uniquely named temporary only; never the published backup or the final path.
      if (wroteTemporary) for (const file of [temporary, `${temporary}-journal`]) { try { if (existsSync(file)) unlinkSync(file); } catch { /* left for the operator */ } }
    }
  }
  private row(r: Row): TrialGroup {
    return { seq: r.seq, id: r.id, admittedAt: r.admitted_at, lane: r.lane as TrialLane, kind: r.kind as TrialKind, candidateCount: r.candidate_count, inputCount: r.input_count,
      evaluationHash: r.evaluation_hash, identity: JSON.parse(r.identity), owner: JSON.parse(r.owner),
      external: r.external_id ? { system: r.external_system as 'research-jobs', db: r.external_db!, id: r.external_id, ...(r.external_ref ? { ref: JSON.parse(r.external_ref) } : {}) } : null,
      status: r.status as TrialStatus, terminal: r.terminal ? JSON.parse(r.terminal) : null };
  }
  get(id: string): TrialGroup & { candidates: TrialCandidateRow[]; inputs: TrialInputRow[] } {
    if (!UUID.test(id)) throw new Error('Invalid trial ID');
    const row = this.db.query('SELECT * FROM trial_groups WHERE id=?').get(id) as Row | null;
    if (!row) throw new Error('Unknown trial');
    const candidates = (this.db.query('SELECT * FROM trial_candidates WHERE group_id=? ORDER BY ordinal').all(id) as any[]).map(c => ({ ordinal: c.ordinal, configId: c.config_id, strategyId: c.strategy_id, artifactHash: c.artifact_hash, params: JSON.parse(c.params) }));
    const inputs = (this.db.query('SELECT * FROM trial_inputs WHERE group_id=? ORDER BY ordinal').all(id) as any[]).map(i => ({ ordinal: i.ordinal, role: i.role, ref: i.ref, sha256: i.sha256, bytes: i.bytes, count: i.count }));
    return { ...this.row(row), candidates, inputs };
  }
  /** Recompute candidate/input list digests against the immutable identity. */
  verify(id: string): boolean {
    const g = this.get(id), identity = g.identity as any;
    return identity.candidates?.sha256 === researchHash(g.candidates) && identity.inputs?.sha256 === researchHash(g.inputs) &&
      identity.candidates?.count === g.candidateCount && identity.inputs?.count === g.inputCount && identity.evaluationHash === g.evaluationHash;
  }
  list(filter: { lane?: string; status?: string; limit?: number } = {}): TrialGroup[] {
    const limit = Math.max(1, Math.min(1000, Math.trunc(filter.limit ?? 50)));
    const rows = this.db.query('SELECT * FROM trial_groups WHERE (?1 IS NULL OR lane=?1) AND (?2 IS NULL OR status=?2) ORDER BY seq DESC LIMIT ?3').all(filter.lane ?? null, filter.status ?? null, limit) as Row[];
    return rows.map(r => this.row(r));
  }
  started(filter: { lane?: string } = {}): TrialGroup[] {
    return (this.db.query("SELECT * FROM trial_groups WHERE status='started' AND (?1 IS NULL OR lane=?1) ORDER BY seq").all(filter.lane ?? null) as Row[]).map(r => this.row(r));
  }
  findByExternal(system: string, db: string, externalId: string): TrialGroup[] {
    return (this.db.query('SELECT * FROM trial_groups WHERE external_system=? AND external_db=? AND external_id=? ORDER BY seq').all(system, db, externalId) as Row[]).map(r => this.row(r));
  }
  /** Started groups whose owner process is gone on THIS host become `interrupted`.
   *  Different-host owners and research-lab groups (reconciled from research_jobs by the
   *  server) are skipped unless explicitly included. */
  reconcileDeadOwners(options: { includeResearchLab?: boolean; isAlive?: (pid: number) => boolean; recordedBy?: string } = {}) {
    const alive = options.isAlive ?? processAlive, host = clean(hostname(), 120);
    const out = { interrupted: [] as string[], skippedAlive: [] as string[], skippedOtherHost: [] as string[], skippedResearchLab: [] as string[] };
    for (const g of this.started()) {
      if (g.lane === 'research-lab' && !options.includeResearchLab) { out.skippedResearchLab.push(g.id); continue; }
      if (g.owner.host !== host) { out.skippedOtherHost.push(g.id); continue; }
      if (g.owner.pid === process.pid || alive(g.owner.pid)) { out.skippedAlive.push(g.id); continue; }
      try {
        this.finish(g.id, { status: 'interrupted', recordedBy: options.recordedBy ?? 'reconcile', reconciled: true,
          note: 'Owner process exited without recording a terminal status; any result it produced is not sealed by this registry.' });
        out.interrupted.push(g.id);
      } catch (error) { if (!/terminal status is final/.test((error as Error).message)) throw error; }
    }
    return out;
  }
  /** Export-safe aggregate: no raw payloads, host names or error previews. */
  summary(options: { limit?: number } = {}) {
    const groups = (this.db.query('SELECT lane, kind, status, COUNT(*) AS groups, SUM(candidate_count) AS candidates FROM trial_groups GROUP BY lane, kind, status').all() as { lane: string; kind: string; status: string; groups: number; candidates: number }[]);
    const lanes: Record<string, { groups: number; byKind: Record<string, { groups: number; candidates: number }>; byStatus: Record<string, number>; independentCandidateEvaluations: number }> = {};
    let independent = 0, reruns = 0, cacheHits = 0, notStarted = 0, open = 0;
    for (const g of groups) {
      const lane = lanes[g.lane] ??= { groups: 0, byKind: {}, byStatus: {}, independentCandidateEvaluations: 0 };
      lane.groups += g.groups;
      const k = lane.byKind[g.kind] ??= { groups: 0, candidates: 0 };
      k.groups += g.groups; k.candidates += g.candidates;
      lane.byStatus[g.status] = (lane.byStatus[g.status] ?? 0) + g.groups;
      if (g.status === 'started') open += g.groups;
      if (g.kind === 'cache-hit') cacheHits += g.groups;
      else if (g.status === 'not-started') notStarted += g.candidates;
      else if (g.kind === 'rerun') reruns += g.candidates;
      else { independent += g.candidates; lane.independentCandidateEvaluations += g.candidates; }
    }
    const distinct = (this.db.query("SELECT COUNT(DISTINCT evaluation_hash) AS n FROM trial_groups WHERE kind='execution' AND status <> 'not-started'").get() as { n: number }).n;
    return {
      schema: SCHEMA_VALUE[this.schema], generatedAt: new Date().toISOString(),
      totals: { groups: groups.reduce((s, g) => s + g.groups, 0), openGroups: open, independentCandidateEvaluations: independent, exactRerunCandidateEvaluations: reruns,
        cacheHitGroups: cacheHits, notStartedCandidates: notStarted, distinctExecutionIdentities: distinct },
      lanes,
      holdouts: this.schema === 'v2' ? (() => {
        const h = this.db.query('SELECT (SELECT COUNT(*) FROM holdout_registrations) AS registrations, (SELECT COUNT(*) FROM holdout_uses) AS consumed').get() as { registrations: number; consumed: number };
        return { schema: 'v2', registrations: h.registrations, consumed: h.consumed, unconsumed: h.registrations - h.consumed };
      })() : { schema: 'v1', note: 'No holdout book; migrate explicitly to v2' },
      recent: this.list({ limit: options.limit ?? 50 }).map(exportGroup),
      caveats: [
        'Counts cover only evaluations admitted to this registry; work before it existed, or outside covered lanes, is unregistered and not assigned retroactive IDs.',
        'independentCandidateEvaluations counts every enumerated candidate of execution groups that were admitted and began, including failed, inconclusive, cancelled and interrupted ones. Exact reruns and cache hits are counted separately.',
        'Repeated execution of an identical evaluation identity is counted again as an attempt; distinctExecutionIdentities shows how many were unique.',
        'Hashes identify local inputs/code; they do not prove data authenticity, independence of a holdout, or trading approval.',
      ],
    };
  }
  close() { this.db.close(); }
}
/** Bounded export form of one group (drops host, error preview and inline engine source list). */
export function exportGroup(g: TrialGroup) {
  const identity = g.identity as any;
  const terminal = g.terminal ? { ...g.terminal, ...(g.terminal.error ? { error: { kind: g.terminal.error.kind, sha256: g.terminal.error.sha256 } } : {}) } : null;
  return { seq: g.seq, id: g.id, admittedAt: g.admittedAt, lane: g.lane, kind: g.kind, status: g.status, candidateCount: g.candidateCount, inputCount: g.inputCount,
    evaluationHash: g.evaluationHash, inputDigest: identity.inputDigest, engineHash: identity.engine?.hash, membership: identity.membership, refs: identity.refs ?? {},
    entry: g.owner.entry, external: g.external ? { system: g.external.system, id: g.external.id, ...(g.external.ref ? { ref: g.external.ref } : {}) } : null, terminal };
}

/** CLI lane guard: admits before scoring and seals on exit.
 *  - admission failure throws "no candidate was scored" (callers must let it abort);
 *  - an uncaught error or exit without an explicit finish records `failed`;
 *  - SIGINT/SIGTERM record `cancelled`. A hard kill leaves `started` for `reconcile`. */
export function startCliTrial(root: string, admission: TrialAdmission): { id: string; trials: ResearchTrials; finish: (t: TrialTerminalInput) => void } {
  let opened: ResearchTrials | undefined, group: TrialGroup;
  try { opened = new ResearchTrials(trialsPath(root)); group = opened.admit(admission); }
  catch (error) {
    try { opened?.close(); } catch { /* already failing closed */ }
    throw new Error(`Trial registry admission failed; no candidate was scored: ${(error as Error).message}`);
  }
  const trials = opened!; // assigned: the catch above always throws
  let done = false, lastError: unknown;
  const finish = (t: TrialTerminalInput) => { if (done) return; trials.finish(group.id, t); done = true; };
  const seal = (t: TrialTerminalInput) => { try { finish(t); } catch (error) { console.error(`research trial ${group.id}: terminal status not recorded (${(error as Error).message}); run scripts/research-trials.ts reconcile`); } };
  process.on('uncaughtExceptionMonitor', error => { lastError = error; });
  process.on('exit', code => { if (!done) seal({ status: 'failed', error: lastError ?? `process exited with code ${code} before recording a terminal status`, errorKind: lastError ? 'uncaught-error' : 'exit-without-terminal', metrics: { exitCode: code } }); });
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) process.on(signal, () => { seal({ status: 'cancelled', note: `Received ${signal}; partial results are not sealed.` }); process.exit(code); });
  console.log(`research trial ${group.id} admitted: lane ${group.lane}, ${group.candidateCount} candidate(s), evaluation ${group.evaluationHash.slice(0, 12)}`);
  return { id: group.id, trials, finish };
}
