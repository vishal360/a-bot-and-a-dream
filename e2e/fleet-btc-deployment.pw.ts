import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorUrl } from './operator';

test('BTC deployment stays parked with no qualified session in the normal Fleet workspace', async ({ page }) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'fleet-deployment-browser-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const port = 42000 + Math.floor(Math.random() * 10000);
  const base = 'http://127.0.0.1:' + port;
  const child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], {
    cwd: dir, env: operatorEnv({ ...process.env, PORT: String(port) }), stdio: 'ignore'
  });
  const writes: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') writes.push(r.url()); });
  try {
    await expect.poll(async () => {
      try { return (await fetch(base + '/api/health')).status; } catch { return 0; }
    }).toBe(200);
    await page.goto(operatorUrl(base, '/'));
    const picker = page.getByLabel('Go to workspace', { exact: true });
    if (await picker.isVisible()) await picker.selectOption('Bot fleet');
    else await page.getByRole('button', { name: 'Bot fleet', exact: true }).click();
    const card = page.getByRole('region', { name: 'BTC deployment' });
    await expect(card.getByText('PARKED', { exact: true })).toBeVisible();
    await expect(card.getByText(/No qualified forward-paper session/)).toBeVisible();
    await expect(card.getByText('0 BTC', { exact: true })).toBeVisible();
    await expect(card.getByText('None configured')).toBeVisible();
    const summary = card.locator('summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(card.getByText(/No local release journal/)).toBeVisible();
    await expect(card.getByText(/fees, turnover, drawdown, missed fills and reconciliation discrepancies: Unknown/)).toBeVisible();
    // Isolated UI fixture: the real journal signature and parking transitions are covered by the read-model test.
    await page.route('**/api/fleet/release-record', route => route.fulfill({ json: {
      asOf: '2026-02-21T00:00:00.000Z', state: 'staged', receiptSha256: 'a'.repeat(64), reason: null,
      selected: { releaseId: 'btc-paper-fixture-r1', manifestSha256: 'b'.repeat(64), approvalSha256: 'c'.repeat(64),
        expiresAt: '2026-02-20T06:00:00.000Z' }
    } }));
    await page.keyboard.press('Enter');
    await expect(card.getByText(/No local release journal/)).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(card.getByText('Fixture-labelled release record.')).toBeVisible();
    await expect(card.getByText('b'.repeat(64))).toBeVisible();
    await expect(card.getByText('2026-02-20T06:00:00.000Z (expired)')).toBeVisible();
    await expect(card.getByText('PARKED', { exact: true })).toBeVisible();
    await expect(card.getByRole('button')).toHaveCount(0);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await page.route('**/api/fleet', route => route.fulfill({ status: 503 }));
    await expect(card.getByRole('status')).toContainText('Fleet refresh failed', { timeout: 10000 });
    expect(writes).toEqual([]);
  } finally {
    const closed = child.pid && child.exitCode === null && child.signalCode === null
      ? new Promise<void>(resolve => child.once('close', () => resolve())) : Promise.resolve();
    child.kill();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  }
});
