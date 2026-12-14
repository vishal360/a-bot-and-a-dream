// Isolation: reads only the Store it is given (a fresh temporary fixture database); never opens or writes any file.
import type { Store } from '../../src/store';
import { canonicalJson } from '../../src/paper-parity';

/** Paper-owned tables dumped when they exist. Every column is kept and TEXT payloads stay verbatim. */
export const PAPER_LEDGER_TABLES = ['paper_orders', 'paper_observations', 'paper_liquidity', 'paper_liquidity_releases', 'paper_reservations',
  'paper_funding', 'paper_risk_days', 'paper_risk_reconciliations'] as const;

/** Values left out of the canonical ledger. Only Operations-owned values may appear here, each with its reason. */
export const PAPER_LEDGER_EXCLUDED = [
  { table: 'state', key: 'ingestionHash', reason: 'Operations-owned random bytes created by rotateToken; not Paper ledger state' },
] as const;

export type CanonicalPaperLedger = {
  schema: 'algory-paper-ledger-canonical-v1';
  /** Which optional Paper tables existed in this database. */
  presentTables: string[];
  tables: Record<string, unknown[]>;
  excluded: { table: string; key: string; reason: string }[];
};

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** SQLite BLOBs become tagged hex so canonicalJson never sees a typed array. */
function plain(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Uint8Array ? { blobHex: Buffer.from(v).toString('hex') } : v;
  return out;
}

/** Row order is rowid for ordinary tables and the declared primary key for WITHOUT ROWID tables. */
function orderBy(store: Store, table: string) {
  const sql = (store.db.query("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as { sql: string } | null)?.sql ?? '';
  if (!/WITHOUT\s+ROWID/i.test(sql)) return 'rowid';
  const pk = (store.db.query(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string; pk: number }[]).filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk);
  if (!pk.length) throw new Error(`WITHOUT ROWID table ${table} has no primary key`);
  return pk.map(c => quoteIdent(c.name)).join(',');
}

const rows = (store: Store, table: string, where = '', ...params: string[]) =>
  (store.db.query(`SELECT * FROM ${quoteIdent(table)} ${where} ORDER BY ${orderBy(store, table)}`).all(...params) as Record<string, unknown>[]).map(plain);

/** Canonical view of the Paper ledger state: Paper tables, paper-mainnet fills, the whole audit table and Paper state keys. */
export function canonicalPaperLedger(store: Store): CanonicalPaperLedger {
  const existing = new Set((store.db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(r => r.name));
  const tables: Record<string, unknown[]> = {}, presentTables: string[] = [];
  for (const table of PAPER_LEDGER_TABLES) if (existing.has(table)) { presentTables.push(table); tables[table] = rows(store, table); }
  if (!existing.has('fills')) throw new Error('fills table is missing; Operations was not constructed');
  tables.fills = rows(store, 'fills', 'WHERE account=?', 'paper-mainnet');
  tables.audit = (store.db.query('SELECT id, time, action, detail FROM audit ORDER BY id').all() as Record<string, unknown>[]).map(plain);
  const excludedKeys: string[] = PAPER_LEDGER_EXCLUDED.filter(e => e.table === 'state').map(e => e.key);
  tables.state = (store.db.query("SELECT key, value FROM state WHERE (substr(key, 1, 5) = 'paper' OR key = 'allocationPct') ORDER BY key").all() as { key: string; value: string }[])
    .filter(r => !excludedKeys.includes(r.key)).map(plain);
  return { schema: 'algory-paper-ledger-canonical-v1', presentTables, tables, excluded: PAPER_LEDGER_EXCLUDED.map(e => ({ ...e })) };
}

/** The canonical ledger serialized with the repository's only equality serialization (sorted-key canonicalJson). */
export const canonicalPaperLedgerBytes = (store: Store) => canonicalJson(canonicalPaperLedger(store));
