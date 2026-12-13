import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

test('scratch directories and explicitly inherited child environments use the canonical temp path', () => {
  const resolved = realpathSync.native(tmpdir());
  expect(tmpdir()).toBe(resolved);
  if (process.platform === 'win32') expect(resolved).not.toMatch(/~\d/);
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) expect(process.env[key]).toBe(resolved);
  const child = Bun.spawnSync([process.execPath, '-e', `process.stdout.write(require('node:os').tmpdir())`], { env: { ...process.env } });
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString()).toBe(resolved);
});
