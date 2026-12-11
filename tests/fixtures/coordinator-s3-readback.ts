// Child process uses the fixture's isolated rclone configuration and the default CLI transport.
import { createManifest, restoreCheck, writeManifest } from '../../src/backup-verification';
import { withRcloneBackupReadback } from '../../src/rclone-verification';

const [remote, target, sha256, size] = Bun.argv.slice(2);
try {
  const result = withRcloneBackupReadback({ remote }, { sha256, bytes: Number(size) }, file => {
    writeManifest(file, createManifest(file, 'sqlite'));
    return restoreCheck(file, target, sha256);
  });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
