import type { Database } from 'bun:sqlite';
import type { AccountBinding } from './execution-coordinator';

export type ExecutionAccount = Pick<AccountBinding, 'environment' | 'chainId' | 'accountId'>;
export const accountKey = (b: ExecutionAccount) => JSON.stringify([b.environment, b.chainId, b.accountId]);

export const executionHaltSchema = `
  CREATE TABLE IF NOT EXISTS oms_account_halt_events (
    account_key TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    halted INTEGER NOT NULL CHECK(halted IN (0, 1) AND halted = revision % 2),
    changed_at INTEGER NOT NULL CHECK(changed_at >= 0),
    snapshot_sequence INTEGER CHECK(snapshot_sequence >= 0),
    PRIMARY KEY(account_key, revision),
    CHECK(halted = 1 OR snapshot_sequence IS NOT NULL)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS oms_account_halt_no_update BEFORE UPDATE ON oms_account_halt_events
    BEGIN SELECT RAISE(ABORT, 'Account halt history is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS oms_account_halt_no_delete BEFORE DELETE ON oms_account_halt_events
    BEGIN SELECT RAISE(ABORT, 'Account halt history is append-only'); END;`;

export type ExecutionHalt = { revision: number; halted: boolean; changedAt: number | null; snapshotSequence: number | null };
type HaltRow = { revision: number; halted: number; changed_at: number; snapshot_sequence: number | null };
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function readExecutionHalt(db: Database, account: ExecutionAccount): ExecutionHalt {
  const row = db.query<HaltRow, [string]>(`SELECT revision,halted,changed_at,snapshot_sequence
    FROM oms_account_halt_events WHERE account_key=? ORDER BY revision DESC LIMIT 1`).get(accountKey(account));
  if (!row) return { revision: 0, halted: false, changedAt: null, snapshotSequence: null };
  if (!natural(row.revision) || row.revision === 0 || row.halted !== row.revision % 2 || !natural(row.changed_at) ||
      !(natural(row.snapshot_sequence) || (row.halted === 1 && row.snapshot_sequence === null))) {
    throw new Error('Invalid account halt history');
  }
  return { revision: row.revision, halted: row.halted === 1, changedAt: row.changed_at, snapshotSequence: row.snapshot_sequence };
}

function append(db: Database, account: ExecutionAccount, state: ExecutionHalt) {
  if (!natural(state.revision) || !natural(state.changedAt)) throw new Error('Invalid account halt revision or clock');
  db.query('INSERT INTO oms_account_halt_events VALUES (?,?,?,?,?)')
    .run(accountKey(account), state.revision, Number(state.halted), state.changedAt, state.snapshotSequence);
  return state;
}

/** Independent local stop. Intents and venue evidence stay available for reconciliation. */
export function haltExecutionAccount(db: Database, account: ExecutionAccount, now: number) {
  if (!natural(now)) throw new Error('Invalid account halt clock');
  return db.transaction(() => {
    const current = readExecutionHalt(db, account);
    if (current.halted) return current;
    const snapshot = db.query<{ sequence: number }, [string]>('SELECT sequence FROM oms_snapshots WHERE binding=?').get(accountKey(account));
    if (snapshot && !natural(snapshot.sequence)) throw new Error('Invalid account reconciliation sequence');
    return append(db, account, { revision: current.revision + 1, halted: true, changedAt: Math.max(current.changedAt ?? 0, now),
      snapshotSequence: snapshot?.sequence ?? null });
  }).immediate();
}

/** Caller holds the coordinator's write transaction and has verified flatness and quiescence. */
export function recordExecutionHaltClear(db: Database, account: ExecutionAccount, current: ExecutionHalt,
                                         now: number, sequence: number) {
  return append(db, account, { revision: current.revision + 1, halted: false, changedAt: now, snapshotSequence: sequence });
}
