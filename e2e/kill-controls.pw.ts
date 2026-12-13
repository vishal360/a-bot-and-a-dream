// Isolation: a temporary server with fixture markets and no credentials in the browser.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv } from './operator';
import { waitForHealth } from './server-ready';

test('an unsigned dashboard can latch a halt but cannot reset it', async ({ page }) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-halt-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], {
    cwd: dir, env: operatorEnv({ ...process.env, PORT: '0' }), stdio: ['ignore', 'pipe', 'ignore'],
  });
  let banner = '', base = '';
  child.stdout.on('data', chunk => {
    if (base) return;
    banner += chunk.toString();
    base = /A Bot and a Dream: (http:\/\/127\.0\.0\.1:\d+)/.exec(banner)?.[1] ?? '';
  });
  try {
    await waitForHealth(() => base || null, child);
    await page.goto(base);
    const halted = async () => (await (await page.request.get(base + '/api/state')).json()).halted;
    expect(await halted()).toBe(false);
    expect(await page.evaluate(() => sessionStorage.getItem('algory.operator') === null)).toBe(true);
    page.once('dialog', dialog => void dialog.accept());
    const halt = page.waitForResponse(base + '/api/halt');
    await page.getByRole('button', { name: /EMERGENCY HALT/ }).click();
    expect((await halt).status()).toBe(200);
    await expect(page.getByText('HALT LATCHED', { exact: true })).toBeVisible();
    expect(await halted()).toBe(true);
    page.once('dialog', dialog => void dialog.accept('RESET'));
    const reset = page.waitForResponse(base + '/api/reset');
    await page.getByRole('button', { name: 'Reset halt', exact: true }).click();
    expect((await reset).status()).toBe(401);
    await expect(page.getByRole('alert').filter({ hasText: 'Operator session token required' })).toBeVisible();
    expect(await halted()).toBe(true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(done => child.once('exit', () => done()));
      child.kill(); await exited;
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
