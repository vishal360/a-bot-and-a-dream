import { restoreCheck, verifyBackup } from '../src/backup-verification';

// Offline only. No remote claim, and no encryption of sensitive evidence is implemented.
const args = Bun.argv.slice(2);
const [source, flag, target, pin] = args;
const usage = 'Usage: bun scripts/verify-backup.ts <snapshot> [--restore-to <NEW-directory> | --restore-pinned-to <NEW-directory> <latest-snapshot-sha256>]';
try {
  let result;
  if (source && args.length === 1) {
    result = { ok: true, manifest: verifyBackup(source), localVerified: true, remoteVerified: false, encryption: 'not-implemented' };
  } else if (source && target && flag === '--restore-to' && args.length === 3) {
    result = restoreCheck(source, target);
  } else if (source && target && flag === '--restore-pinned-to' && args.length === 4 && /^[a-f0-9]{64}$/.test(pin)) {
    result = restoreCheck(source, target, pin);
  } else {
    throw new Error(usage);
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`backup verification failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
