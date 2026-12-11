import { withLoopbackS3 } from './fixtures/loopback-s3';
import { expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManifest, writeManifest } from '../src/backup-verification';
import { Operations } from '../src/operations';
import { Paper } from '../src/paper';
import { Store } from '../src/store';
import { Vault } from '../src/vault';
import { inspectTerminalSnapshot, rehearseRemoteTerminalRestore, rehearseTerminalRestore } from '../scripts/verify-terminal-restore';
import { sealPaperReleaseSnapshot } from '../scripts/verify-paper-release-restore';
import { PaperReleaseRecords } from '../src/paper-release-records';
import type { RcloneCommand } from '../src/rclone-verification';
import { makePaperReleaseRecordFixture } from './fixtures/paper-release-records';

function fixture() {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-restore-proof-'));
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

test('download-only recovery verifies independent pins and restores the ledger with its halt state', () => {
  const f = fixture();
  try {
    const source = inspectTerminalSnapshot(f.snapshot, f.sha256);
    const remote = 'operator:protected/terminal', objectId = `${remote}/${f.sha256}`;
    const destination = join(f.root, 'remote-restore'), calls: string[] = [];
    let staged = '';
    const command: RcloneCommand = (_exe, args) => {
      calls.push(args[0]);
      if (args[0] === 'listremotes') return JSON.stringify([{ name: 'operator:', type: 'azureblob' }]);
      expect(args[1]).toBe(objectId);
      if (args[0] === 'lsjson') {
        expect(args).toContain('--stat');
        return JSON.stringify({ IsDir: false, Size: source.snapshotBytes });
      }
      expect(args.slice(3, 7)).toEqual(['--max-transfer', `${source.snapshotBytes}B`, '--cutoff-mode', 'hard']);
      staged = args[2];
      copyFileSync(f.snapshot, staged);
      return '';
    };
    const receipt = rehearseRemoteTerminalRestore(remote, destination, f.sha256, source.snapshotBytes, source.ledgerSha256, command);
    expect(calls).toEqual(['listremotes', 'lsjson', 'copyto']);
    expect(receipt).toMatchObject({ ...source, restoredLedgerVerified: true, independentHostVerified: false,
      remoteReadback: { sha256: source.snapshotSha256, bytes: source.snapshotBytes, objectId, readbackVerified: true } });
    expect(receipt.remoteReadback).not.toHaveProperty('independent');
    expect(inspectTerminalSnapshot(receipt.restored, f.sha256)).toEqual(source);
    expect(existsSync(staged)).toBe(false);
    expect(() => rehearseRemoteTerminalRestore(remote, destination, f.sha256, source.snapshotBytes, source.ledgerSha256, command)).toThrow('new unique directory');
    expect(calls).toHaveLength(3);
  } finally { f.clean(); }
});

test('remote restore rejects directories, mismatched byte counts, byte edits and wrong ledger pins before publishing', () => {
  const f = fixture();
  try {
    const source = inspectTerminalSnapshot(f.snapshot, f.sha256);
    const destination = join(f.root, 'refused-remote');
    let mode = 'directory', pulls = 0, staged = '';
    const command: RcloneCommand = (_exe, args) => {
      if (args[0] === 'listremotes') return JSON.stringify([{ name: 'operator', type: 's3' }]);
      if (args[0] === 'lsjson') return JSON.stringify({ IsDir: mode === 'directory', Size: source.snapshotBytes + (mode === 'length' ? 1 : 0) });
      pulls++;
      staged = args[2];
      const body = readFileSync(f.snapshot);
      if (mode === 'edited') body[body.length - 1] ^= 1;
      writeFileSync(staged, body);
      return '';
    };
    const restore = (ledger = source.ledgerSha256) =>
      rehearseRemoteTerminalRestore('operator:protected', destination, f.sha256, source.snapshotBytes, ledger, command);
    expect(() => restore()).toThrow('directory, or has different bytes');
    mode = 'length';
    expect(() => restore()).toThrow('directory, or has different bytes');
    expect(pulls).toBe(0);
    mode = 'edited';
    expect(() => restore()).toThrow('Remote readback checksum mismatch');
    expect(existsSync(staged)).toBe(false);
    mode = 'ok';
    expect(() => restore('0'.repeat(64))).toThrow('pinned digest');
    expect(existsSync(staged)).toBe(false);
    expect(existsSync(destination)).toBe(false);
  } finally { f.clean(); }
});

const rcloneExecutable = process.env.ALGORY_TEST_RCLONE;
test.skipIf(!rcloneExecutable)('rclone CLI round-trip restores a halted terminal and a parked release journal from a loopback-only S3 fixture', async () => {
  const f = fixture();
  try {
    await withLoopbackS3(f.root, rcloneExecutable!, async env => {
      const run = (script: string, ...args: string[]) => {
        const result = Bun.spawnSync([process.execPath, script, ...args], { env, timeout: 15000 });
        if (!result.success) throw new Error(result.stderr.toString());
        return JSON.parse(result.stdout.toString());
      };
      const source = inspectTerminalSnapshot(f.snapshot, f.sha256);
      const prefix = 's3fixture:fixture-bucket/terminal';
      const upload = run('scripts/verify-remote-backup.ts', f.snapshot, prefix);
      expect(upload.receipt.objectId).toBe(`${prefix}/${source.snapshotSha256}`);
      const restored = run('scripts/verify-terminal-restore.ts', 'restore-remote', prefix,
        source.snapshotSha256, String(source.snapshotBytes), source.ledgerSha256, join(f.root, 'restored-from-s3'));
      expect(restored).toMatchObject({ ...source, halted: true, restoredLedgerVerified: true, independentHostVerified: false });
      expect(restored.remoteReadback).toMatchObject({ sha256: source.snapshotSha256, bytes: source.snapshotBytes, readbackVerified: true });

      const release = makePaperReleaseRecordFixture(), now = release.chain.now.genesis;
      const journal = join(f.root, 'release.sqlite');
      PaperReleaseRecords.initialize(journal);
      const records = PaperReleaseRecords.open(journal, { clock: () => now });
      let parked: ReturnType<typeof records.park>;
      try {
        const staged = records.stage(release.stage(release.chain.genesis, now, 'stage-genesis', null));
        parked = records.park({ actionId: 'park-genesis', expectedReceiptSha256: staged.sha256 });
      } finally { records.close(); }
      const sealed = sealPaperReleaseSnapshot(journal, join(f.root, 'sealed-journal'), parked.sha256);
      const releasePrefix = 's3fixture:fixture-bucket/releases';
      expect(run('scripts/verify-remote-backup.ts', sealed.snapshot, releasePrefix).receipt.objectId).toBe(`${releasePrefix}/${sealed.snapshotSha256}`);
      const recovered = run('scripts/verify-paper-release-restore.ts', 'restore-remote', releasePrefix, sealed.snapshotSha256,
        String(sealed.snapshotBytes), parked.sha256, join(f.root, 'recovered-release-journal'));
      expect(recovered).toMatchObject({ state: 'parked', selectedManifestSha256: null, latestReceiptSha256: parked.sha256,
        historicalSignaturesVerified: 1, restoredJournalVerified: true, independentHostVerified: false,
        authority: { paperActivation: false, liveExecution: false, orderControl: false, releaseApproved: false } });
    });
  } finally {
    f.clean();
  }
}, 45_000);
