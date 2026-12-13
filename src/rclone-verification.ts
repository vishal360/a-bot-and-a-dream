import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { withoutOperatorSecrets } from './operator-session';
import { assertSafePath, digestFile, type IndependentCopyReceipt, type IndependentCopyVerifier } from './backup-verification';

type RcloneOptions = { remote: string; executable?: string; timeoutMs?: number };
export type RcloneCommand = (executable: string, args: string[], timeoutMs: number) => string;
type BackupPin = { sha256: string; bytes: number };
type RemoteReadback = Omit<IndependentCopyReceipt, 'independent'>;
const cloudBackends = new Set(['drive', 's3', 'b2', 'azureblob', 'google cloud storage', 'gcs']);
const retryOptions = ['--retries', '1', '--low-level-retries', '1', '--contimeout', '15s'];
const invoke: RcloneCommand = (executable, args, timeout) => {
  const result = spawnSync(executable, args, { env: withoutOperatorSecrets(), encoding: 'utf8', maxBuffer: 1024 * 1024, timeout, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`rclone ${args[0]} failed; retain the source evidence`);
  return result.stdout;
};

function directRemote(options: RcloneOptions, command: RcloneCommand) {
  if (!/^[A-Za-z0-9_-]+:[A-Za-z0-9/_-]+$/.test(options.remote) || options.remote.includes('..')) throw new Error('Explicit rclone remote:path required');
  const executable = options.executable ?? 'rclone';
  if (!executable || executable.startsWith('-')) throw new Error('Invalid rclone executable');
  const timeoutMs = options.timeoutMs ?? 120000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) throw new Error('Invalid remote verification timeout');
  const remote = options.remote;
  const run = (args: string[]) => command(executable, args, timeoutMs);
  return {
    objectId: (sha256: string) => `${remote}/${sha256}`,
    checkBackend() {
      const name = remote.split(':')[0];
      const listed = JSON.parse(run(['listremotes', '--json'])) as { name: string; type: string }[];
      const matches = Array.isArray(listed) ? listed.filter(entry => entry?.name === name || entry?.name === name + ':') : [];
      if (matches.length !== 1 || !cloudBackends.has(matches[0].type)) throw new Error('Independent verification requires a direct cloud backend, not local/alias/mounted storage');
    },
    upload(source: string, objectId: string) {
      run(['copyto', source, objectId, '--immutable', ...retryOptions]);
    },
    download(objectId: string, destination: string, bytes: number) {
      const item = JSON.parse(run(['lsjson', objectId, '--stat', ...retryOptions])) as { IsDir?: boolean; Size?: number } | null;
      if (item?.IsDir !== false || item.Size !== bytes) throw new Error('Remote backup object is missing, a directory, or has different bytes');
      run(['copyto', objectId, destination, '--max-transfer', `${bytes}B`, '--cutoff-mode', 'hard', ...retryOptions]);
    },
  };
}

function checkPin(pin: BackupPin) {
  if (!/^[a-f0-9]{64}$/.test(pin.sha256) || !Number.isSafeInteger(pin.bytes) || pin.bytes < 0) {
    throw new Error('Expected a pinned remote snapshot SHA-256 and byte count');
  }
}

function readback<T>(remote: ReturnType<typeof directRemote>, pin: BackupPin,
                     accept: (file: string, receipt: RemoteReadback) => T) {
  const objectId = remote.objectId(pin.sha256);
  const scratch = assertSafePath(realpathSync.native(tmpdir()));
  const directory = mkdtempSync(join(scratch, 'abad-remote-readback-'));
  const downloaded = join(directory, 'terminal.sqlite');
  try {
    remote.download(objectId, downloaded, pin.bytes);
    const { sha256, bytes } = digestFile(downloaded);
    if (bytes !== pin.bytes) throw new Error('Remote readback length mismatch');
    if (sha256 !== pin.sha256) throw new Error('Remote readback checksum mismatch');
    return accept(downloaded, { provider: 'rclone-readback-operator-configured', objectId, sha256, bytes, readbackVerified: true });
  } finally {
    const checked = assertSafePath(directory, scratch);
    if (dirname(checked) !== scratch) throw new Error('Remote readback directory escaped its temporary parent');
    rmSync(checked, { recursive: true, force: true });
  }
}

/** Opt-in immutable upload and independent readback with operator-owned rclone configuration. */
export function rcloneReadbackVerifier(options: RcloneOptions, command: RcloneCommand = invoke): IndependentCopyVerifier {
  const remote = directRemote(options, command);
  return (file, manifest) => {
    checkPin(manifest);
    const source = assertSafePath(file);
    if (!lstatSync(source).isFile()) throw new Error('Remote source must be an ordinary file');
    const actual = digestFile(source);
    if (actual.sha256 !== manifest.sha256 || actual.bytes !== manifest.bytes) throw new Error('Local backup differs from the pinned remote object');
    remote.checkBackend();
    remote.upload(source, remote.objectId(manifest.sha256));
    return readback(remote, manifest, (_downloaded, receipt) => ({ ...receipt, independent: true }));
  };
}

/** Pull a single independently pinned object and keep its staging bytes only for readback. */
export function withRcloneBackupReadback<T>(options: RcloneOptions, pin: BackupPin,
                                           accept: (file: string, receipt: RemoteReadback) => T,
                                           command: RcloneCommand = invoke) {
  checkPin(pin);
  const remote = directRemote(options, command);
  remote.checkBackend();
  return readback(remote, pin, accept);
}
