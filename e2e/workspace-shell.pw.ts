import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorUrl } from './operator';
const destinations = ['Trading', 'Markets', 'Command center', 'Research Lab', 'Bot fleet', 'AI agents', 'Strategy & trade journal', 'Portfolio & risk', 'Connections & API', 'System & audit'];
test('grouped workspace shell reaches every destination without viewport overflow', async ({ page }) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'dream-shell-browser-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const port = 42000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: operatorEnv({ ...process.env, PORT: String(port) }), stdio: 'ignore' });
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  try {
    await expect.poll(async () => { try { return (await fetch(base + '/api/health')).status; } catch { return 0; } }).toBe(200);
    await page.goto(operatorUrl(base, '/'));
    const nav = page.getByRole('navigation', { name: 'Main navigation', includeHidden: true }), picker = page.getByLabel('Go to workspace', { exact: true });
    const phone = (width: number) => width <= 700;
    const go = (name: string, width: number) => phone(width) ? picker.selectOption(name) : nav.getByRole('button', { name, exact: true }).click();
    await expect(nav.getByRole('button', { name: 'Trading', exact: true, includeHidden: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('PAPER ENVIRONMENT', { exact: true })).toBeVisible();
    await expect(page.getByText('LIVE EXECUTION LOCKED', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /EMERGENCY HALT/ })).toBeEnabled();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#workspace-main')).toBeFocused();
    const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
    for (const width of [page.viewportSize()!.width, 1024, 768, 360]) {
      await page.setViewportSize({ width, height: 800 });
      if (phone(width)) {
        await expect(nav).toBeHidden();
        await expect(page.getByRole('navigation', { name: 'Workspace picker' })).toBeVisible();
        await expect(picker.locator('optgroup')).toHaveCount(3);
        await expect(picker.locator('option')).toHaveCount(destinations.length);
      } else {
        await expect(picker).toBeHidden();
        for (const group of ['Desk', 'Research', 'Operations']) await expect(nav.getByRole('group', { name: group, exact: true })).toBeVisible();
      }
      for (const name of destinations) {
        await go(name, width);
        await expect(nav.getByRole('button', { name, exact: true, includeHidden: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('.breadcrumb')).toContainText(name);
        if (phone(width)) await expect(picker).toHaveValue(name);
        if (name !== 'Trading') await expect(page.getByRole('heading', { level: 1, name, exact: true }).first()).toBeVisible();
        await expect.poll(fits, { message: `${name} at ${width}px` }).toBe(true);
      }
      // Positions stay near the chart even when the order ticket is tall.
      await go('Trading', width);
      const ticket = page.locator('#paper-order-ticket'), jump = page.getByRole('link', { name: 'Jump to order ticket', exact: true });
      await expect(ticket).toBeVisible();
      await expect(page.getByLabel('Market quotes', { exact: true })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Account summary' }).locator('.terminal-stat')).toHaveCount(8);
      const workspace = await box('.trading-terminal'), marketBar = await box('.market-bar'), quotes = await box('.terminal-quotes');
      expect(quotes.y + quotes.height).toBeLessThanOrEqual(marketBar.y + marketBar.height);
      const chart = await box('.terminal-chart'), order = await box('#paper-order-ticket'), context = await box('.terminal-context'), history = await box('.terminal-history');
      if (workspace.width > 760) {
        expect(order.x).toBeGreaterThanOrEqual(chart.x + chart.width - 1);
        expect(Math.abs(order.y - chart.y)).toBeLessThan(2);
        expect(Math.abs(context.y - chart.y - chart.height - 12)).toBeLessThan(2);
      } else {
        expect(order.y).toBeGreaterThanOrEqual(chart.y + chart.height - 1);
        expect(context.y).toBeGreaterThanOrEqual(order.y + order.height - 1);
      }
      expect(history.y).toBeGreaterThanOrEqual(Math.max(context.y + context.height, order.y + order.height) - 1);
      if (phone(width)) {
        await jump.click();
        await expect(ticket).toBeFocused();
        await expect(ticket).toBeInViewport();
      } else await expect(jump).toBeHidden();
      // Research Lab: compact header, narrow history picker, run controls beside setup on wide layouts.
      await go('Research Lab', width);
      await expect(page.getByRole('button', { name: 'Run research', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Load synthetic demo', exact: true })).toBeEnabled();
      await expect(page.getByLabel('Upload candle JSON', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Walk-forward', exact: true })).toBeVisible();
      await expect(page.getByLabel('Current experiment')).toContainText('None loaded');
      const researchHeader = await box('.research-header'), researchState = await box('.research-state');
      expect(researchState.y + researchState.height).toBeLessThanOrEqual(researchHeader.y + researchHeader.height);
      const historyPicker = page.getByLabel('Prior experiments', { exact: true });
      await expect(historyPicker).toBeVisible();
      expect((await historyPicker.boundingBox())!.width).toBeLessThanOrEqual(width > 900 ? 340 : width);
      if (width > 900) { const setup = await box('.research-setup'), runner = await box('.research-runner'); expect(runner.x).toBeGreaterThanOrEqual(setup.x + setup.width - 1); expect(runner.y).toBeLessThan(setup.y + 2); }
      await expect.poll(fits, { message: `Research Lab at ${width}px` }).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    if (child.exitCode === null) { const ended = new Promise<void>(r => child.once('exit', () => r())); child.kill(); await ended; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('state polling recovers from errors and ignores a read begun before emergency halt', async ({ page }) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'dream-shell-sync-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const port = 42000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: operatorEnv({ ...process.env, PORT: String(port) }), stdio: 'ignore' });
  const stalePollStarted = Promise.withResolvers<void>();
  const releaseStalePoll = Promise.withResolvers<void>();
  const staleResponseSent = Promise.withResolvers<void>();
  const flat = { bots: [], audit: [], halted: false };
  let reads = 0;
  let halted = false;
  try {
    await expect.poll(async () => { try { return (await fetch(base + '/api/health')).status; } catch { return 0; } }).toBe(200);
    await page.clock.install();
    await page.route('**/api/state', async route => {
      reads++;
      if (reads === 1) return route.fulfill({ status: 503 });
      if (reads === 3) {
        stalePollStarted.resolve();
        await releaseStalePoll.promise;
        await route.fulfill({ json: flat });
        staleResponseSent.resolve();
        return;
      }
      await route.fulfill({ json: { ...flat, halted } });
    });
    await page.route('**/api/halt', async route => {
      halted = true;
      await route.fulfill({ json: { ok: true } });
    });
    await page.goto(operatorUrl(base, '/'));
    const sync = page.locator('.wb-sync');
    await expect(sync).toHaveText('SYNC UNAVAILABLE');
    await page.clock.runFor(3_000);
    await expect(sync).toContainText('LAST SYNC');
    const halt = page.getByRole('button', { name: /EMERGENCY HALT/ });
    await expect(halt).toBeEnabled();
    await page.clock.runFor(3_000);
    await stalePollStarted.promise;
    // A slow periodic read must not start a second periodic read.
    await page.clock.runFor(3_000);
    expect(reads).toBe(3);
    page.once('dialog', dialog => dialog.accept());
    await halt.click();
    const latched = page.getByText('HALT LATCHED', { exact: true });
    await expect(latched).toBeVisible();
    await expect(sync).toContainText('LAST SYNC');
    releaseStalePoll.resolve();
    await staleResponseSent.promise;
    await page.clock.runFor(100);
    await expect(latched).toBeVisible();
    await expect(halt).toBeEnabled();
  } finally {
    releaseStalePoll.resolve();
    if (child.exitCode === null) { const ended = new Promise<void>(r => child.once('exit', () => r())); child.kill(); await ended; }
    rmSync(dir, { recursive: true, force: true });
  }
});
