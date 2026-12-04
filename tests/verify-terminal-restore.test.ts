import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManifest, writeManifest } from '../src/backup-verification';
import { Operations } from '../src/operations';
import { Paper } from '../src/paper';
import { Store } from '../src/store';
import { Vault } from '../src/vault';
import { inspectTerminalSnapshot, rehearseTerminalRestore } from '../scripts/verify-terminal-restore';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'algory-restore-proof-'));
  const store = new Store(join(root, 'active.sqlite'));
  const snapshot = join(root, 'sealed.sqlite');
  try {
    new Operations(store, new Vault(join(root, 'unused-vault')));
    new Paper(store);
    store.set('fixturePrivateMarker', 'local-test-marker-that-must-not-appear');
    store.halt();
    store.db.query('INSERT INTO fills VALUES (?, ?, ?, ?)').run('paper-mainnet', 'fixture-fill', '2026-12-02T00:00:00.000Z', '{"fixture":true}');
    store.db.run('VACUUM INTO ?', [snapshot]);
  } finally { store.db.close(); }
  const manifest = createManifest(snapshot, 'sqlite');
  writeManifest(snapshot, manifest);
  return { root, snapshot, sha256: manifest.sha256, clean: () => rmSync(root, { recursive: true, force: true }) };
}

test('an isolated restored terminal preserves the pinned audit, paper ledger and halt state without starting the terminal', () => {
  const f = fixture();
  try {
    const source = inspectTerminalSnapshot(f.snapshot, f.sha256);
    const target = join(f.root, 'restore');
    const restored = rehearseTerminalRestore(f.snapshot, target, f.sha256, source.ledgerSha256);
    expect(source).toMatchObject({ halted: true, rows: { fills: 1, paper_orders: 0, paper_funding: 0, paper_risk_days: 0 } });
    expect(source.rows.audit).toBeGreaterThan(0);
    expect(restored).toMatchObject({ ...source, restoredLedgerVerified: true, independentHostVerified: false });
    expect(JSON.stringify(restored)).not.toContain('local-test-marker-that-must-not-appear');
    expect(() => rehearseTerminalRestore(f.snapshot, target, f.sha256, source.ledgerSha256)).toThrow('new unique directory');
  } finally { f.clean(); }
});

test('restore refuses a mismatched independent hash, a mismatched ledger, and a live journal before creating the destination', () => {
  const f = fixture();
  try {
    const target = join(f.root, 'refused');
    const digest = inspectTerminalSnapshot(f.snapshot, f.sha256).ledgerSha256;
    expect(() => rehearseTerminalRestore(f.snapshot, target, '0'.repeat(64), digest)).toThrow('pinned terminal SQLite');
    expect(() => rehearseTerminalRestore(f.snapshot, target, f.sha256, '1'.repeat(64))).toThrow('pinned digest');
    writeFileSync(`${f.snapshot}-wal`, 'unsealed sidecar');
    expect(() => rehearseTerminalRestore(f.snapshot, target, f.sha256, digest)).toThrow('journal sidecars');
    expect(existsSync(target)).toBeFalse();
  } finally { f.clean(); }
});
