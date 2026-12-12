import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorHeader, operatorUrl } from './operator';

test('fleet shows skipped, legacy and held decisions with their recorded evidence', async ({ page }) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'dream-fleet-browser-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const port = 42000 + Math.floor(Math.random() * 10000);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], {
    cwd: dir, env: operatorEnv({ ...process.env, PORT: String(port) }), stdio: ['ignore', 'ignore', 'pipe']
  });
  let startupError = '';
  child.on('error', error => { startupError = error.message; });
  child.stderr?.on('data', chunk => { startupError = (startupError + chunk).slice(-2000); });
  try {
    await expect.poll(async () => {
      if (startupError) throw new Error(startupError);
      try { return (await fetch(base + '/api/health')).status; } catch { return 0; }
    }).toBe(200);
    const post = async (path: string, data: object) => {
      const response = await page.request.post(base + '/api/fleet/' + path, { data, headers: { ...operatorHeader, Origin: base } });
      expect(response.ok(), await response.text()).toBe(true);
    };
    await post('create', { slug: 'inspect', strategyId: 'breakout-v1', symbol: 'BTC' });
    await post('start', { id: 'fleet-inspect' });
    await page.goto(operatorUrl(base, '/'));
    const picker = page.getByLabel('Go to workspace', { exact: true });
    if (await picker.isVisible()) await picker.selectOption('Bot fleet');
    else await page.getByRole('button', { name: 'Bot fleet', exact: true }).click();
    const detail = page.getByRole('dialog', { name: 'Decision details' });
    await page.getByRole('button', { name: /Why\? skip for fleet-inspect/ }).first().click();
    await expect(detail.getByText('No proposal produced')).toBeVisible();
    await expect(detail.getByText('Blocked · automation-enabled')).toBeVisible();
    await detail.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: /Why\? bot-create for fleet-inspect/ }).click();
    await expect(detail.getByText('No input snapshot was recorded for this event.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await post('enable', { confirm: 'ENABLE PAPER AUTOMATION' });
    await page.getByRole('button', { name: /Why\? hold for fleet-inspect/ }).first().click();
    await expect(detail.getByText('Strategy proposal evaluated')).toBeVisible();
    await expect(detail.getByText('Best bid', { exact: true })).toBeVisible();
    await expect(detail.getByText('The strategy held. Order admission checks did not run.')).toBeVisible();
    const bounds = await detail.boundingBox();
    expect(bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await detail.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(detail).toBeHidden();
    const journal = await (await page.request.get(base + '/api/fleet/journal?botId=fleet-inspect')).json();
    expect(journal.entries.some((entry: { decision: string }) => entry.decision === 'submit')).toBe(false);
    const older = await (await page.request.get(base + `/api/fleet/journal?botId=fleet-inspect&beforeId=${journal.entries[0].id}`)).json();
    expect(older.entries.map((entry: { id: number }) => entry.id)).toEqual(journal.entries.slice(1).map((entry: { id: number }) => entry.id));
    await page.getByRole('button', { name: 'Earlier decisions', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Reached the oldest retained decisions.' })).toBeVisible();
  } finally {
    const exited = child.pid && child.exitCode === null && child.signalCode === null
      ? new Promise<void>(resolve => child.once('close', () => resolve()))
      : Promise.resolve();
    child.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});
