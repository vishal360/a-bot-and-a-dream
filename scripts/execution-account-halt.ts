/** Independent local stop lane for the isolated fixture/testnet coordinator. */
import { Database } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import { haltExecutionAccount, readExecutionHalt, type ExecutionAccount } from '../src/execution-account-halt';
import { assertSafePath } from '../src/path-safety';

const usage = 'Usage: bun scripts/execution-account-halt.ts <status|halt> <existing-coordinator.sqlite> <fixture|testnet> <chain-id> <account-id>';

if (import.meta.main) {
  try {
    const [action, path, environment, chainId, accountId, ...extra] = Bun.argv.slice(2);
    if (action === '--help' && !path) console.log(usage);
    else {
      if ((action !== 'status' && action !== 'halt') || !path || extra.length ||
          (environment !== 'fixture' && environment !== 'testnet') ||
          (environment === 'testnet' && chainId !== '300') || !chainId?.trim() || !accountId?.trim()) throw new Error(usage);
      const file = assertSafePath(path);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('An existing ordinary coordinator database is required');
      const db = new Database(file, { create: false, readonly: action === 'status', strict: true });
      try {
        db.exec('PRAGMA busy_timeout=5000');
        if (action === 'halt') db.exec('PRAGMA synchronous=FULL');
        const account: ExecutionAccount = { environment, chainId, accountId };
        const state = action === 'status' ? readExecutionHalt(db, account) : haltExecutionAccount(db, account, Date.now());
        console.log(JSON.stringify({ schema: 'algory-execution-account-halt-v1', ...account, ...state, venueActionAuthorized: false }));
      } finally { db.close(); }
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
