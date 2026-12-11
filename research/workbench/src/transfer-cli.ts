/** Offline, one-way transfer of a synthetic job workspace. Before pinning, stop
 * every worker, scheduler, UI, inspector and SQLite client, cleanly switch all
 * four databases to journal_mode=DELETE, then close them. Keep exclusive control
 * of both paths and their parents through exit (including idle clients, which
 * SQLite cannot detect). Use local filesystems supporting SQLite locking, stable
 * file IDs and durable renames; use the source's actual parent (no mount aliases).
 * The exclusive sibling .workbench-transfer-<dev>-<ino>.lock persists on a crash.
 * Retain the CUTOVER_SHA256 stderr line independently before attempting recovery.
 * Recovery requires both trusted digests and the fully retired, unpublished layout.
 *
 * Pin: sha256(canonicalJson({ filename: sha256(exact file bytes), ... })).
 * Record it independently at source closure. Only the five named files may exist.
 */
import { Database } from 'bun:sqlite';
import { closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { assertSafePath, digestFile, sqliteIntegrity } from '../../../src/backup-verification';
import { canonicalHash, HEX64, sha256 } from './ids';
import { JOBS_FILE, JobStore, jobHost } from './job-store';
import { holderLiveness, isStartIdentity, selfStart } from './process-identity';
import { immediate, SENTINEL_FILE, STORE_FILES, Workspace } from './workspace';

const databases = [...Object.values(STORE_FILES), JOBS_FILE];
const files = [SENTINEL_FILE, ...databases].sort();
const pending = '.workbench.json.pending';
const maxRecordBytes = 1024 * 1024;
const usage = 'Usage: bun transfer-cli.ts <closed-source> <new-destination> <manifest-sha256>\n' +
  '   or: bun transfer-cli.ts --recover <source> <staged-destination> <manifest-sha256> <cutover-sha256>';

function exactInventory(dir: string, expected: readonly string[] = files) {
  if (JSON.stringify(readdirSync(dir).sort()) !== JSON.stringify([...expected].sort()))
    throw new Error('Unexpected workspace inventory; missing files, sidecars and extra files are refused');
}

function fileStat(path: string) {
  const s = lstatSync(assertSafePath(path), { bigint: true });
  if (!s.isFile() || s.nlink !== 1n || !s.ino) throw new Error('Expected a private ordinary file: ' + path);
  return { identity: s.dev + ':' + s.ino, version: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') };
}

function checkRollbackHeader(path: string) {
  // Opening even read-only WAL databases can create sidecars. Inspect before SQLite.
  const header = Buffer.alloc(20), fd = openSync(path, 'r');
  try {
    if (readSync(fd, header, 0, header.length, 0) !== header.length ||
        header.toString('latin1', 0, 16) !== 'SQLite format 3\0' || header[18] !== 1 || header[19] !== 1)
      throw new Error('Close all databases in rollback-journal (DELETE) mode before pinning: ' + path);
  } finally { closeSync(fd); }
}

function verifiedExited(holder: { host: string; pid: number; start?: string | null } | null) {
  if (!holder || holder.host !== jobHost() || !Number.isSafeInteger(holder.pid) || holder.pid <= 0 ||
      !isStartIdentity(holder.start) || !holder.start.startsWith(process.platform + ':')) return false;
  const state = holderLiveness(holder);
  return state === 'dead' || state === 'pid-reused';
}

function validateWorkspace(dir: string) {
  const ws = Workspace.open(dir, { readonly: true });
  try {
    const jobs = JobStore.open(ws, { readonly: true });
    if (!jobs) throw new Error('Missing jobs.sqlite');
    try {
      for (const id of jobs.active()) {
        const job = jobs.view(id);
        if (!job || !verifiedExited(job.worker))
          throw new Error('Job has a live or unresolved worker; stop and reconcile before transfer: ' + id);
      }
      for (const { run_id } of ws.store.query<{ run_id: string }, []>('SELECT run_id FROM leases').all()) {
        const holder = ws.leaseHolder(run_id);
        if (!verifiedExited(holder))
          throw new Error('Run has a live or unresolved lease: ' + run_id);
      }
      return ws.id;
    } finally { jobs.close(); }
  } finally { ws.close(); }
}

function rebindCopy(path: string, oldId: string, newId: string) {
  if (oldId === newId) throw new Error('Registry copy must have a distinct identity');
  const db = new Database(path, { readwrite: true });
  try {
    db.exec('PRAGMA synchronous=FULL');
    immediate(db, () => {
      // Source layout was checked by Workspace.open and this physical copy by its pin.
      const trigger = db.query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='workbench_meta_no_update'").get();
      if (!trigger) throw new Error('Missing workspace immutability trigger');
      db.exec('DROP TRIGGER workbench_meta_no_update');
      const update = db.query("UPDATE workbench_meta SET value=? WHERE key='registry-file' AND value=?").run(newId, oldId);
      if (update.changes !== 1) throw new Error('Copied registry binding did not match the validated source');
      db.exec(trigger.sql);
    });
  } finally { db.close(); }
}

function flush(path: string, mode: string) {
  const fd = openSync(path, mode);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function flushDirectory(dir: string) {
  if (process.platform !== 'win32') flush(dir, 'r');
}

function durableRename(from: string, to: string) {
  if (process.platform === 'win32') {
    // Request write-through, with neither REPLACE_EXISTING nor COPY_ALLOWED.
    const { dlopen, FFIType, ptr } = require('bun:ffi') as typeof import('bun:ffi');
    const kernel = dlopen('kernel32.dll', {
      MoveFileExW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    });
    try {
      const src = Buffer.from(from + '\0', 'utf16le'), dst = Buffer.from(to + '\0', 'utf16le');
      if (!kernel.symbols.MoveFileExW(ptr(src), ptr(dst), 8)) throw new Error('Write-through rename refused: ' + from + ' -> ' + to);
    } finally { kernel.close(); }
  } else {
    renameSync(from, to);
    flushDirectory(dirname(to));
    if (dirname(from) !== dirname(to)) flushDirectory(dirname(from));
  }
}

function dataVersion(db: Database) {
  return db.query<{ data_version: number }, []>('PRAGMA data_version').get()!.data_version;
}

function directoryIdentity(path: string) {
  const stat = lstatSync(assertSafePath(path), { bigint: true });
  if (!stat.isDirectory() || !stat.ino || dirname(path) === path)
    throw new Error('Expected directory with stable identity: ' + path);
  return stat.dev + ':' + stat.ino;
}

function transferLock(source: string) {
  return join(dirname(source), '.workbench-transfer-' + directoryIdentity(source).replace(':', '-') + '.lock');
}

function stagedPath(destination: string, name: string) {
  return join(destination, name === SENTINEL_FILE ? pending : name);
}

type FileBinding = { identity: string; sha256: string };
type Cutover = {
  version: 1; workspaceId: string; source: string; destination: string; retired: string; sourceManifestSha256: string;
  owner: { host: string; pid: number; start: string }; lockIdentity: string;
  directories: { source: string; destination: string; retired: string };
  original: Record<string, FileBinding>; staged: Record<string, FileBinding>;
};

function binding(path: string): FileBinding {
  return { identity: fileStat(path).identity, sha256: digestFile(path).sha256 };
}

function release(path: string) {
  unlinkSync(path);
  flushDirectory(dirname(path));
}

function transfer(sourceArg: string, destinationArg: string, pin: string) {
  const source = assertSafePath(sourceArg);
  const lockPath = transferLock(source);
  const lock = openSync(lockPath, 'wx', 0o600);
  let retain = false;
  try {
    flushDirectory(dirname(lockPath));
    const receipt = transferLocked(source, assertSafePath(destinationArg), pin, lockPath, record => {
      const bytes = Buffer.from(JSON.stringify(record) + '\n');
      if (bytes.length > maxRecordBytes) throw new Error('Oversized transfer record');
      writeFileSync(lock, bytes);
      fsyncSync(lock);
      const digest = sha256(bytes);
      writeFileSync(2, 'CUTOVER_SHA256=' + digest + '\n');
      retain = true;
      return digest;
    });
    retain = false;
    return receipt;
  } finally {
    closeSync(lock);
    // A sealed lock is the immutable recovery record. Keep it until publication
    // succeeds; recovery never unlinks a live transfer's lock.
    if (!retain) release(lockPath);
  }
}

function transferLocked(source: string, destination: string, pin: string, lockPath: string,
  seal: (record: Cutover) => string) {
  const rel = relative(source, destination);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw new Error('Destination must be a new directory outside the source');
  exactInventory(source);
  const initial = new Map(files.map(name => [name, fileStat(join(source, name))]));
  const pins = Object.fromEntries(files.map(name => [name, digestFile(join(source, name)).sha256]));
  if (canonicalHash(pins) !== pin) throw new Error('Trusted source manifest SHA-256 mismatch');

  const guards: { db: Database; version: number }[] = [];
  const closeGuards = () => { while (guards.length) guards.pop()!.db.close(); };
  try {
    for (const name of databases) {
      const path = join(source, name);
      checkRollbackHeader(path);
      const db = new Database(path, { readwrite: true });
      const guard = { db, version: 0 };
      guards.push(guard);
      db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; ROLLBACK');
      guard.version = dataVersion(db);
    }
    const workspaceId = validateWorkspace(source);
    mkdirSync(destination, { mode: 0o700 }); // Reserve exclusively. No usable sentinel until the final rename.
    flushDirectory(dirname(destination));
    for (const name of files) {
      const path = join(destination, name === SENTINEL_FILE ? pending : name);
      copyFileSync(join(source, name), path, constants.COPYFILE_EXCL);
      flush(path, 'r+');
      if (fileStat(path).identity === initial.get(name)!.identity || digestFile(path).sha256 !== pins[name])
        throw new Error('Physical copy failed verification: ' + name);
      if (name !== SENTINEL_FILE) sqliteIntegrity(path);
    }
    const oldId = initial.get(STORE_FILES.registry)!.identity;
    const newId = fileStat(join(destination, STORE_FILES.registry)).identity;
    rebindCopy(join(destination, STORE_FILES.store), oldId, newId);
    flushDirectory(destination);

    // Lock every store simultaneously. Fail on any competing transaction or change
    // since validation. Once locked, do not open/close raw source DB file handles
    // (POSIX advisory locks can be lost on close). Consume the sentinel under lock.
    for (const { db, version } of guards) {
      db.exec('BEGIN EXCLUSIVE');
      if (dataVersion(db) !== version) throw new Error('Concurrent SQLite change during transfer');
    }
    exactInventory(source);
    for (const name of files) {
      if (fileStat(join(source, name)).version !== initial.get(name)!.version)
        throw new Error('Source file changed during transfer: ' + name);
    }
    const retired = mkdtempSync(join(dirname(source), '.workbench-retired-'));
    flushDirectory(dirname(retired));
    const start = selfStart();
    if (!start) throw new Error('Transfer owner start identity unavailable');
    exactInventory(destination, [...databases, pending]);
    const original = Object.fromEntries(files.map(name => [name, { identity: initial.get(name)!.identity, sha256: pins[name] }]));
    const staged = Object.fromEntries(files.map(name => [name, binding(stagedPath(destination, name))]));
    for (const name of files) {
      if (staged[name].identity === original[name].identity ||
          (name !== STORE_FILES.store && staged[name].sha256 !== pins[name]))
        throw new Error('Staged file changed: ' + name);
    }
    const cutoverSha256 = seal({ version: 1, workspaceId, source, destination, retired, sourceManifestSha256: pin,
      owner: { host: jobHost(), pid: process.pid, start }, lockIdentity: fileStat(lockPath).identity,
      directories: { source: directoryIdentity(source), destination: directoryIdentity(destination), retired: directoryIdentity(retired) },
      original, staged });
    durableRename(join(source, SENTINEL_FILE), join(retired, 'sentinel.retired'));
    closeGuards();
    const retiredRegistry = join(retired, 'registry.retired');
    durableRename(join(source, STORE_FILES.registry), retiredRegistry);
    if (fileStat(retiredRegistry).identity !== oldId || digestFile(retiredRegistry).sha256 !== pins[STORE_FILES.registry])
      throw new Error('Retired registry verification failed');
    const receipt = { workspaceId, source, destination, retiredRegistry, sourceManifestSha256: pin, cutoverSha256 };
    // Test-only handshake while the destination still has no active sentinel.
    if (process.env.ALGORY_TRANSFER_PAUSE_AFTER_RETIREMENT === '1') {
      writeSync(1, JSON.stringify({ pid: process.pid, ...receipt }) + '\n');
      Bun.sleepSync(120_000);
      throw new Error('Cutover process-loss exercise timed out before supervisor termination');
    }
    // From here a crash can strand both workspaces offline, but never leave two active.
    durableRename(join(destination, pending), join(destination, SENTINEL_FILE));
    validateWorkspace(destination);
    return receipt;
  } finally { closeGuards(); }
}

function recover(sourceArg: string, destinationArg: string, pin: string, cutoverSha256: string) {
  const source = assertSafePath(sourceArg), destination = assertSafePath(destinationArg);
  const lockPath = transferLock(source);
  // Serialize before reading the transfer record; never release a claim that we
  // didn't create. Loss of this second owner requires offline intervention.
  const claim = lockPath + '.recover';
  const fd = openSync(claim, 'wx', 0o600);
  try {
    closeSync(fd);
    const lockIdentity = fileStat(lockPath).identity;
    if (lstatSync(lockPath).size > maxRecordBytes) throw new Error('Oversized transfer record');
    const bytes = readFileSync(lockPath);
    if (sha256(bytes) !== cutoverSha256) throw new Error('Trusted cutover SHA-256 mismatch');
    const record: Cutover = JSON.parse(bytes.toString('utf8'));
    if (record.version !== 1 || record.source !== source || record.destination !== destination ||
        record.sourceManifestSha256 !== pin || record.lockIdentity !== lockIdentity)
      throw new Error('Cutover record does not match requested transfer');
    if (!verifiedExited(record.owner)) throw new Error('Transfer owner is live or unresolved');
    const retired = assertSafePath(record.retired);
    if (dirname(retired) !== dirname(source) || directoryIdentity(retired) !== record.directories.retired ||
        directoryIdentity(source) !== record.directories.source || directoryIdentity(destination) !== record.directories.destination)
      throw new Error('Cutover directory identity mismatch');

    exactInventory(source, databases.filter(name => name !== STORE_FILES.registry));
    exactInventory(retired, ['registry.retired', 'sentinel.retired']);
    exactInventory(destination, [...databases, pending]);
    const retiredRegistry = join(retired, 'registry.retired');
    const pins: Record<string, string> = {};
    for (const name of files) {
      const path = name === SENTINEL_FILE ? join(retired, 'sentinel.retired') :
        name === STORE_FILES.registry ? retiredRegistry : join(source, name);
      const original = binding(path), staged = binding(stagedPath(destination, name));
      if (original.identity !== record.original[name].identity || original.sha256 !== record.original[name].sha256 ||
          staged.identity !== record.staged[name].identity || staged.sha256 !== record.staged[name].sha256 ||
          staged.identity === original.identity || (name !== STORE_FILES.store && staged.sha256 !== original.sha256))
        throw new Error('Cutover file identity or digest mismatch: ' + name);
      pins[name] = original.sha256;
    }
    if (canonicalHash(pins) !== pin) throw new Error('Trusted source manifest SHA-256 mismatch');
    // Test-only: supervisor can kill this exact claimant after verification, before publication.
    if (process.env.ALGORY_RECOVERY_PAUSE_BEFORE_ACTIVATION === '1') {
      writeSync(1, JSON.stringify({ pid: process.pid, source, destination, claim, sourceManifestSha256: pin, cutoverSha256 }) + '\n');
      Bun.sleepSync(120_000);
      throw new Error('Recovery process-loss exercise timed out before supervisor termination');
    }
    durableRename(join(destination, pending), join(destination, SENTINEL_FILE));
    validateWorkspace(destination);
    release(lockPath);
    return { workspaceId: record.workspaceId, source, destination, retiredRegistry, sourceManifestSha256: pin, cutoverSha256 };
  } finally { release(claim); }
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const recovery = args[0] === '--recover';
  if (recovery) args.shift();
  if (args.length !== (recovery ? 4 : 3) || !args.every(Boolean) || !HEX64.test(args[2]) ||
      (recovery && !HEX64.test(args[3]))) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    try {
      const receipt = recovery ? recover(args[0], args[1], args[2], args[3]) : transfer(args[0], args[1], args[2]);
      console.log(JSON.stringify(receipt));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
