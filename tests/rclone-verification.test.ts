import { test, expect } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManifest } from '../src/backup-verification';
import { rcloneReadbackVerifier, type RcloneCommand } from '../src/rclone-verification';
test('remote verifier rejects local paths and unsafe remotes before spawning', () => {
  for (const remote of ['C:\\backup', '/tmp/backup', 'drive:../escape', 'drive:path;evil', 'drive:'])
    expect(() => rcloneReadbackVerifier({ remote })).toThrow();
  expect(() => rcloneReadbackVerifier({ remote: 'cloud:abad', timeoutMs: 0 })).toThrow();
});
test('remote drill CLI help and invalid args are offline', () => {
  const run = (args: string[]) => Bun.spawnSync([process.execPath, 'scripts/verify-remote-backup.ts', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const help = run(['--help']); expect(help.exitCode).toBe(0); expect(help.stdout.toString()).toContain('No pruning');
  expect(run(['--auth', 'bad']).exitCode).not.toBe(0);
});

test('existing upload verifier retains immutable object identity and confirms a fresh readback', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-backup-transport-'));
  try {
    const source = join(root, 'archive.bin');
    writeFileSync(source, 'pinned archive bytes');
    const manifest = createManifest(source, 'archive');
    const remote = 'vault:private/archive', objectId = `${remote}/${manifest.sha256}`;
    const calls: string[] = [];
    let downloaded = '', type = 'b2';
    const command: RcloneCommand = (_executable, args) => {
      calls.push(args[0]);
      if (args[0] === 'listremotes') return JSON.stringify([{ name: 'vault', type }]);
      if (args[0] === 'lsjson') return JSON.stringify({ IsDir: false, Size: manifest.bytes });
      if (args[1] === source) expect(args.slice(2, 4)).toEqual([objectId, '--immutable']);
      else {
        expect(args[1]).toBe(objectId);
        downloaded = args[2];
        copyFileSync(source, downloaded);
      }
      return '';
    };
    const verify = rcloneReadbackVerifier({ remote }, command);
    expect(verify(source, manifest)).toMatchObject({ objectId, readbackVerified: true, sha256: manifest.sha256, bytes: manifest.bytes, independent: true });
    expect(calls).toEqual(['listremotes', 'copyto', 'lsjson', 'copyto']);
    expect(existsSync(downloaded)).toBe(false);
    type = 'alias';
    expect(() => verify(source, manifest)).toThrow('direct cloud backend');
    expect(calls.at(-1)).toBe('listremotes');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
