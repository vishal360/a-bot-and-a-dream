/** Offline terminal backup rehearsal. Uses sealed snapshots in a fresh directory. */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { assertSafePath, digestFile, restoreCheck, verifyBackup } from '../src/backup-verification';

const sha256Pattern = /^[a-f0-9]{64}$/;
const tables = {
  state: 'SELECT key, value FROM state ORDER BY key COLLATE BINARY',
  audit: 'SELECT CAST(id AS TEXT) AS id, time, action, detail FROM audit ORDER BY audit.id',
  fills: 'SELECT account, id, time, payload FROM fills ORDER BY account COLLATE BINARY, id COLLATE BINARY',
  paper_orders: 'SELECT id, payload FROM paper_orders ORDER BY id COLLATE BINARY',
  paper_funding: 'SELECT CAST(market_id AS TEXT) AS market_id, CAST(timestamp AS TEXT) AS timestamp, payload FROM paper_funding ORDER BY paper_funding.market_id, paper_funding.timestamp',
  paper_risk_days: 'SELECT day, payload FROM paper_risk_days ORDER BY day COLLATE BINARY',
} as const;

function rejectSidecars(file: string) {
  assertSafePath(file);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(`${file}${suffix}`, { throwIfNoEntry: false })) throw new Error('Expected a standalone terminal snapshot without SQLite journal sidecars');
  }
}

export function inspectTerminalSnapshot(file: string, expectedSnapshotSha256: string) {
  if (!sha256Pattern.test(expectedSnapshotSha256)) throw new Error('A pinned terminal snapshot digest is required');
  rejectSidecars(file);
  const manifest = verifyBackup(file);
  if (manifest.kind !== 'sqlite' || manifest.sha256 !== expectedSnapshotSha256) throw new Error('Snapshot did not match the pinned terminal SQLite digest');
  const db = new Database(file, { readonly: true });
  const rows: Record<string, number> = {};
  const digest = createHash('sha256').update('algory-terminal-ledger-v1\n');
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF');
    for (const [table, sql] of Object.entries(tables)) {
      if (!db.query("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(table)) throw new Error(`Missing terminal table ${table}`);
      digest.update(`${table}\n`);
      rows[table] = 0;
      for (const row of db.query<Record<string, unknown>, []>(sql).iterate()) {
        digest.update(`${JSON.stringify(Object.values(row))}\n`);
        rows[table]++;
      }
    }
    const halted = db.query<{ value: string }, []>("SELECT value FROM state WHERE key='halted'").get()?.value;
    if (halted !== 'true' && halted !== 'false') throw new Error('Invalid terminal emergency halt state');
    rejectSidecars(file);
    if (digestFile(file).sha256 !== expectedSnapshotSha256) throw new Error('Terminal snapshot changed during ledger inventory');
    return { schema: 'algory-terminal-restore-inventory-v1', snapshotSha256: manifest.sha256, snapshotBytes: manifest.bytes,
      ledgerSha256: digest.digest('hex'), halted: halted === 'true', rows, terminalStarted: false, executionEnabled: false } as const;
  } finally { db.close(); }
}

export function rehearseTerminalRestore(file: string, target: string, expectedSnapshotSha256: string, expectedLedgerSha256: string) {
  if (!sha256Pattern.test(expectedLedgerSha256)) throw new Error('A separately recorded terminal ledger digest is required');
  const source = inspectTerminalSnapshot(file, expectedSnapshotSha256);
  if (source.ledgerSha256 !== expectedLedgerSha256) throw new Error('Source terminal ledger did not match its pinned digest');
  const { restored } = restoreCheck(file, target);
  const inventory = inspectTerminalSnapshot(restored, expectedSnapshotSha256);
  if (inventory.ledgerSha256 !== expectedLedgerSha256) throw new Error('Restored terminal ledger did not match its pinned digest');
  return { ...inventory, restored, restoredLedgerVerified: true, independentHostVerified: false } as const;
}

const usage = 'Usage:\n  bun scripts/verify-terminal-restore.ts inventory <snapshot> <snapshot-sha256>\n  bun scripts/verify-terminal-restore.ts restore <snapshot> <snapshot-sha256> <ledger-sha256> <new-directory>';

if (import.meta.main) {
  try {
    const [action, source, sha256, ledgerSha256, target, ...extra] = Bun.argv.slice(2);
    if (action === '--help' && !source) console.log(usage);
    else if (action === 'inventory' && source && sha256 && !ledgerSha256) console.log(JSON.stringify(inspectTerminalSnapshot(source, sha256), null, 2));
    else if (action === 'restore' && source && sha256 && ledgerSha256 && target && !extra.length) {
      console.log(JSON.stringify(rehearseTerminalRestore(source, target, sha256, ledgerSha256), null, 2));
    } else throw new Error(usage);
  } catch (error) {
    console.error(`terminal restore: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
