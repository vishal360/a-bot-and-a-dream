/** Seal and restore the separate paper release journal without opening an executor. */
import { Database } from 'bun:sqlite';
import { lstatSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertSafePath, createManifest, digestFile, restoreCheck, verifyBackup, writeManifest } from '../src/backup-verification';
import { PaperReleaseRecords } from '../src/paper-release-records';
import { withRcloneBackupReadback, type RcloneCommand } from '../src/rclone-verification';

const SHA = /^[a-f0-9]{64}$/;
const fileName = 'paper-release-records.sqlite';

function standalone(file: string) {
  const stat = lstatSync(assertSafePath(file));
  if (!stat.isFile() || stat.nlink !== 1 || ['-wal', '-shm', '-journal'].some(suffix => lstatSync(file + suffix, { throwIfNoEntry: false }))) {
    throw new Error('Expected a standalone release journal snapshot without SQLite journal sidecars');
  }
}

function anchoredJournal(file: string, expectedReceiptSha256: string | null) {
  if (expectedReceiptSha256 !== null && !SHA.test(expectedReceiptSha256)) throw new Error('An independent latest release receipt pin is required');
  const store = PaperReleaseRecords.open(file, { readonly: true });
  try {
    const state = store.snapshot(), last = state.last;
    if ((last?.sha256 ?? null) !== expectedReceiptSha256) throw new Error('Run the restore with the independently retained latest release receipt; journal head differs');
    return { state: state.status, actionCount: state.actionCount, historicalSignaturesVerified: state.historicalSignaturesVerified, latestReceiptSha256: expectedReceiptSha256,
      chainHead: last?.receipt.chainHead ?? null, selectedManifestSha256: last?.receipt.selectedManifestSha256 ?? null, authority: state.authority };
  } finally { store.close(); }
}

export function inspectPaperReleaseSnapshot(file: string, expectedSnapshotSha256: string, expectedReceiptSha256: string | null) {
  if (!SHA.test(expectedSnapshotSha256)) throw new Error('An independent release snapshot digest is required');
  standalone(file);
  const manifest = verifyBackup(file);
  if (manifest.kind !== 'sqlite' || manifest.sha256 !== expectedSnapshotSha256) throw new Error('Release snapshot differs from its independently retained digest');
  const journal = anchoredJournal(file, expectedReceiptSha256);
  standalone(file);
  if (digestFile(file).sha256 !== expectedSnapshotSha256) throw new Error('Release snapshot changed during verification');
  return { schema: 'algory-paper-release-restore-inventory-v1', snapshotSha256: manifest.sha256, snapshotBytes: manifest.bytes, ...journal } as const;
}

export function sealPaperReleaseSnapshot(sourceFile: string, targetDirectory: string, expectedReceiptSha256: string | null) {
  const source = assertSafePath(sourceFile), target = assertSafePath(targetDirectory);
  anchoredJournal(source, expectedReceiptSha256);
  mkdirSync(target);
  const staged = join(target, `${fileName}.partial`), snapshot = join(target, fileName);
  try {
    const sourceDb = new Database(source, { readonly: true });
    try { sourceDb.run('VACUUM INTO ?', [staged]); } finally { sourceDb.close(); }
    standalone(staged);
    anchoredJournal(staged, expectedReceiptSha256);
    anchoredJournal(source, expectedReceiptSha256);
    const manifest = createManifest(staged, 'sqlite');
    renameSync(staged, snapshot);
    writeManifest(snapshot, { ...manifest, file: fileName });
    return { ...inspectPaperReleaseSnapshot(snapshot, manifest.sha256, expectedReceiptSha256), snapshot, independentHostVerified: false } as const;
  } finally {
    if (lstatSync(staged, { throwIfNoEntry: false })?.isFile()) unlinkSync(staged);
  }
}

export function rehearsePaperReleaseRestore(file: string, target: string, expectedSnapshotSha256: string, expectedReceiptSha256: string | null) {
  inspectPaperReleaseSnapshot(file, expectedSnapshotSha256, expectedReceiptSha256);
  const { restored } = restoreCheck(file, target);
  const inventory = inspectPaperReleaseSnapshot(restored, expectedSnapshotSha256, expectedReceiptSha256);
  return { ...inventory, restored, restoredJournalVerified: true, independentHostVerified: false } as const;
}

export function rehearseRemotePaperReleaseRestore(remote: string, target: string, expectedSnapshotSha256: string,
                                                   expectedBytes: number, expectedReceiptSha256: string | null, command?: RcloneCommand) {
  if (expectedReceiptSha256 !== null && !SHA.test(expectedReceiptSha256)) throw new Error('An independent latest release receipt pin is required');
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0) throw new Error('A positive pinned release snapshot byte count is required');
  const destination = assertSafePath(target);
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('restore target must be a new unique directory');
  return withRcloneBackupReadback({ remote }, { sha256: expectedSnapshotSha256, bytes: expectedBytes }, (file, remoteReadback) => {
    standalone(file);
    const journal = join(dirname(file), fileName);
    renameSync(file, journal);
    standalone(journal);
    const manifest = createManifest(journal, 'sqlite');
    if (manifest.sha256 !== expectedSnapshotSha256 || manifest.bytes !== expectedBytes) throw new Error('Staged release snapshot changed during readback');
    writeManifest(journal, manifest);
    return { ...rehearsePaperReleaseRestore(journal, destination, expectedSnapshotSha256, expectedReceiptSha256), remoteReadback };
  }, command);
}

const usage = [
  'Usage: bun scripts/verify-paper-release-restore.ts seal <source.sqlite> <latest-receipt-sha256|none> <new-directory>',
  '       bun scripts/verify-paper-release-restore.ts inventory <snapshot.sqlite> <snapshot-sha256> <latest-receipt-sha256|none>',
  '       bun scripts/verify-paper-release-restore.ts restore <snapshot.sqlite> <snapshot-sha256> <latest-receipt-sha256|none> <new-directory>',
  '       bun scripts/verify-paper-release-restore.ts restore-remote <remote:path> <snapshot-sha256> <snapshot-bytes> <latest-receipt-sha256|none> <new-directory>',
].join('\n');

if (import.meta.main) {
  try {
    const [action, ...args] = Bun.argv.slice(2);
    const receipt = (value: string) => value === 'none' ? null : value;
    if (action === '--help' && args.length === 0) console.log(usage);
    else if (action === 'seal' && args.length === 3) console.log(JSON.stringify(sealPaperReleaseSnapshot(args[0], args[2], receipt(args[1])), null, 2));
    else if (action === 'inventory' && args.length === 3) console.log(JSON.stringify(inspectPaperReleaseSnapshot(args[0], args[1], receipt(args[2])), null, 2));
    else if (action === 'restore' && args.length === 4) console.log(JSON.stringify(rehearsePaperReleaseRestore(args[0], args[3], args[1], receipt(args[2])), null, 2));
    else if (action === 'restore-remote' && args.length === 5 && /^[1-9]\d{0,15}$/.test(args[2])) {
      console.log(JSON.stringify(rehearseRemotePaperReleaseRestore(args[0], args[4], args[1], Number(args[2]), receipt(args[3])), null, 2));
    }
    else throw new Error(usage);
  } catch (error) {
    console.error(`paper release restore: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
