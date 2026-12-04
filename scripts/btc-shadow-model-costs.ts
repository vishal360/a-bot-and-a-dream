/** Recompute model-cost evidence from a pinned, standalone terminal snapshot. */
import { Database } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import { assertSafePath, digestFile } from '../src/backup-verification';
import { exportShadowModelCosts } from '../src/agent-usage';

const usage = 'Usage: bun scripts/btc-shadow-model-costs.ts <snapshot.sqlite> <snapshot-sha256> <experiment-role> <from-utc> <to-utc>';

export function withShadowModelSnapshot<T>(path: string, snapshotSha256: string, read: (db: Database) => T): T {
  const file = assertSafePath(path);
  if (['-wal', '-shm', '-journal'].some(suffix => lstatSync(file + suffix, { throwIfNoEntry: false }))) throw new Error('A standalone snapshot without journal sidecars is required');
  if (!/^[a-f0-9]{64}$/.test(snapshotSha256) || digestFile(file).sha256 !== snapshotSha256) throw new Error('Snapshot differs from its independent pin');
  const db = new Database(file, { readonly: true });
  try {
    const result = read(db);
    if (digestFile(file).sha256 !== snapshotSha256) throw new Error('Snapshot changed during cost readback');
    return result;
  } finally { db.close(); }
}

export function readShadowModelCosts(path: string, snapshotSha256: string, role: string, from: string, to: string) {
  return withShadowModelSnapshot(path, snapshotSha256, db => exportShadowModelCosts(db, { role, from, to, snapshotSha256 }));
}

if (import.meta.main) {
  const [file, sha, role, from, to, ...rest] = Bun.argv.slice(2);
  if (file === '--help' && !sha) console.log(usage);
  else {
    try {
      if (!file || !sha || !role || !from || !to || rest.length) throw new Error(usage);
      console.log(JSON.stringify(readShadowModelCosts(file, sha, role, from, to), null, 2));
    } catch (error) { console.error((error as Error).message); process.exitCode = 64; }
  }
}
