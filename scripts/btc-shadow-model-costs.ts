/** Recompute model-cost evidence from a pinned, standalone terminal snapshot. */
import { Database } from 'bun:sqlite';
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { assertSafePath, digestFile } from '../src/backup-verification';
import { exportShadowModelCosts, type ShadowPricingPin } from '../src/agent-usage';

const usage = 'Usage: bun scripts/btc-shadow-model-costs.ts <snapshot.sqlite> <snapshot-sha256> <experiment-role> <from-utc> <to-utc> [--fixture-pricing <plan.json> <independent-plan-sha256>]';

export function withShadowModelSnapshot<T>(path: string, snapshotSha256: string, read: (db: Database) => T): T {
  const file = assertSafePath(path);
  const checkSidecars = () => {
    if (['-wal', '-shm', '-journal'].some(suffix => lstatSync(file + suffix, { throwIfNoEntry: false }))) throw new Error('A standalone snapshot without journal sidecars is required');
  };
  checkSidecars();
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected an ordinary, standalone SQLite file');
  if (!/^[a-f0-9]{64}$/.test(snapshotSha256) || digestFile(file).sha256 !== snapshotSha256) throw new Error('Snapshot differs from its independent pin');
  // SQLite can create WAL/SHM sidecars on a read-only open of a WAL-mode file.
  const header = Buffer.alloc(20), fd = openSync(file, 'r');
  try {
    if (readSync(fd, header, 0, header.length, 0) !== header.length || header.subarray(0, 16).toString() !== 'SQLite format 3\0' ||
        header[18] !== 1 || header[19] !== 1) throw new Error('Expected a rollback-mode SQLite snapshot. Use VACUUM INTO to seal a standalone copy.');
  } finally { closeSync(fd); }
  const db = new Database(file, { readonly: true });
  try {
    const result = read(db);
    checkSidecars();
    if (digestFile(file).sha256 !== snapshotSha256) throw new Error('Snapshot changed during cost readback');
    return result;
  } finally { db.close(); }
}

export function readShadowModelCosts(path: string, snapshotSha256: string, role: string, from: string, to: string,
  pricing?: ShadowPricingPin) {
  return withShadowModelSnapshot(path, snapshotSha256, db => exportShadowModelCosts(db, { role, from, to, snapshotSha256 }, pricing));
}

if (import.meta.main) {
  const [file, sha, role, from, to, ...rest] = Bun.argv.slice(2);
  if (file === '--help' && !sha) console.log(usage);
  else {
    try {
      if (!file || !sha || !role || !from || !to || (rest.length && (rest.length !== 3 || rest[0] !== '--fixture-pricing'))) throw new Error(usage);
      let pricing: ShadowPricingPin | undefined;
      if (rest.length) {
        const planPath = assertSafePath(rest[1]);
        const stat = lstatSync(planPath);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32_768) throw new Error('Invalid fixture pricing file');
        const bytes = await Bun.file(planPath).slice(0, 32_769).bytes();
        pricing = { bytes, sha256: rest[2] };
      }
      console.log(JSON.stringify(readShadowModelCosts(file, sha, role, from, to, pricing), null, 2));
    } catch (error) { console.error((error as Error).message); process.exitCode = 64; }
  }
}
