// Isolation: temporary cwd, random loopback port and fixture market only. Boolean checks never print the token.
import { expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { childEnv } from '../src/agent-workbench-actions';
import { withoutOperatorSecrets } from '../src/operator-session';
import { captureServer } from './fixtures/server-ready';

test('default children, Workers and their nested default spawns cannot inherit the operator token', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-inheritance-'));
  const port = 0; // Child environments inherit the requested port, before the OS binds a listener.
  const token = randomBytes(32).toString('base64url'), digest = createHash('sha256').update(token, 'utf8').digest('hex');
  const probe = join(dir, 'probe.ts');
  // Limit startup to the workbench allowlist so dumps never copy the operator's ambient secrets.
  const env = { ...withoutOperatorSecrets(childEnv()), PORT: String(port), ALGORY_OPERATOR_TOKEN_SHA256: digest };
  const dump = `
    import { writeFileSync } from 'node:fs';
    function dumpChild(name, options) {
      const args = [process.execPath, '-e', 'console.log(JSON.stringify(process.env))'];
      const child = options ? Bun.spawnSync(args, options) : Bun.spawnSync(args);
      if (child.exitCode !== 0) throw new Error('Environment probe failed');
      writeFileSync(name, child.stdout);
    }
  `;
  try {
    writeFileSync(join(dir, 'worker.ts'), `${dump}
      self.onmessage = ({ data: prefix }) => {
        writeFileSync(prefix + 'worker.txt', JSON.stringify(process.env));
        dumpChild(prefix + 'worker-child.txt');
        self.postMessage('done');
      };
    `);
    writeFileSync(probe, `${dump}
      import { withoutOperatorSecrets } from ${JSON.stringify(resolve('src/operator-session.ts'))};
      dumpChild('default-env-child.txt');
      const env = withoutOperatorSecrets();
      dumpChild('filtered-child.txt', { env });
      const url = new URL('./worker.ts', import.meta.url).href;
      for (const prefix of ['', 'filtered-']) {
        const worker = prefix ? new Worker(url, { env }) : new Worker(url);
        await new Promise((resolve, reject) => {
          worker.onmessage = resolve;
          worker.onerror = () => reject(new Error('Worker probe failed'));
          worker.postMessage(prefix);
        });
        worker.terminate();
      }
    `);
    const proc = Bun.spawn([process.execPath, '--preload', resolve('e2e/market-preload.ts'), '--preload', probe, resolve('src/server.ts')], {
      cwd: dir, env, stdout: 'pipe', stderr: 'pipe',
    });
    const capture = captureServer(proc, [token]);
    try {
      const base = await capture.ready;
      for (const name of ['default-env-child', 'worker', 'worker-child', 'filtered-child', 'filtered-worker', 'filtered-worker-child']) {
        const raw = readFileSync(join(dir, name + '.txt'), 'utf8');
        expect(raw.includes(token)).toBe(false);
        const snapshot = JSON.parse(raw), keys = Object.keys(snapshot).map(key => key.toUpperCase());
        expect(snapshot.PORT === String(port)).toBe(true);
        expect(keys.includes('ALGORY_OPERATOR_TOKEN')).toBe(false);
        // A nested default spawn can still see the startup digest on Windows, even from a filtered Worker.
        if (name === 'filtered-child' || name === 'filtered-worker') expect(keys.includes('ALGORY_OPERATOR_TOKEN_SHA256')).toBe(false);
      }
      for (const [header, status] of [[digest, 401], [token, 200]] as const) {
        const response = await fetch(base + '/api/operator/bootstrap-code', {
          method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Algory-Operator': header }, body: '{}',
        });
        expect(response.status).toBe(status);
      }
    } finally { proc.kill(); await proc.exited; }
    expect((await capture.stdout()).includes(token)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('workbench child allowlist excludes both operator keys', () => {
  const env = childEnv({ PATH: 'p', ALGORY_OPERATOR_TOKEN: 'a', ALGORY_OPERATOR_TOKEN_SHA256: 'b' });
  expect(Object.keys(env).some(key => key.toUpperCase().startsWith('ALGORY_OPERATOR_TOKEN'))).toBe(false);
});

test('rclone default command passes an explicitly filtered environment', () => {
  // The injected command replaces invoke entirely and cannot inspect its spawn options.
  expect(readFileSync(resolve('src/rclone-verification.ts'), 'utf8')).toMatch(/spawnSync\([^;]*env: withoutOperatorSecrets\(/);
});
