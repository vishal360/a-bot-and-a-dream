import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorUrl } from './operator';

test('Workbench reads sealed Lighter results beside the fixture controls', async ({ page }, testInfo) => {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-workbench-ui-'));
  cpSync(resolve('dist'), join(directory, 'dist'), { recursive: true });
  const port = 42000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const fixture = JSON.parse(execFileSync('bun', [resolve('tests/fixtures/workbench-btc-evidence.ts'), directory, '--provider'], { encoding: 'utf8', timeout: 10000 }));
  const { deterministic: recorded, provider: providerReceipt, roleLedger } = fixture.reviews;
  const child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], {
    cwd: directory, env: operatorEnv({ ...process.env, PORT: String(port), ALGORY_RESEARCH_TRIALS_DB: fixture.registryPath }), stdio: 'ignore', windowsHide: true,
  });
  const pageErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  try {
    await expect.poll(async () => { try { return (await fetch(base + '/api/health')).status; } catch { return 0; } }).toBe(200);
    await page.goto(operatorUrl(base, '/'));
    const picker = page.getByLabel('Go to workspace');
    if (await picker.isVisible()) await picker.selectOption('AI agents');
    else await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'AI agents', exact: true }).click();
    const research = page.getByRole('region', { name: 'BTC development evidence' });
    await expect(research.getByText(/Parked/)).toBeVisible();
    await expect(research.getByRole('table', { name: 'Candidate results by one-way cost' })).toContainText('Below cash excess floor');
    const target = research.getByRole('row').filter({ hasText: /btc-hourly-trend-breadth-v1.*5 bps/ });
    await expect(target).toContainText('-0.70%');
    await expect(target).toContainText('+1.50%');
    await expect(research.getByText(fixture.reportSha256)).toBeVisible();
    const reviewSummary = research.getByText('Researcher and reviewer receipts', { exact: true });
    await reviewSummary.click();
    const baseline = research.getByRole('region', { name: 'Deterministic review' });
    await expect(baseline.getByText(recorded.receiptSha256)).toBeVisible();
    await expect(baseline.getByText('btc-hourly-trend-breadth-v1 · 5 bps · Below cash excess floor')).toBeVisible();
    await expect(research.getByRole('region', { name: 'Imported responses' })).toContainText('No receipt recorded');
    const provider = research.getByRole('region', { name: 'Budgeted provider review' });
    await expect(provider).toContainText('Archived dispatch verified · Estimated spend USD 0.001300 · Billing unverified');
    await expect(provider.getByText(providerReceipt.receiptSha256)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await provider.screenshot({ path: testInfo.outputPath('btc-development-provider-review.png') });
    await reviewSummary.click();
    appendFileSync(roleLedger, 'tampered usage');
    await reviewSummary.click();
    await expect(provider).toContainText('Receipt verification failed');
    await expect(provider.getByText(providerReceipt.receiptSha256)).toHaveCount(0);
    await expect(baseline.getByText(recorded.receiptSha256)).toBeVisible();
    await reviewSummary.click();
    appendFileSync(join(fixture.catalog, fixture.trialId, 'role-review-v1-deterministic', 'receipt.json'), '\n');
    await reviewSummary.click();
    await expect(baseline).toContainText('Receipt verification failed');
    await expect(baseline.getByText(recorded.receiptSha256)).toHaveCount(0);
    await expect(research.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(complete => child.once('exit', () => complete()));
      child.kill();
      await Promise.race([exited, new Promise(complete => setTimeout(complete, 3000))]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
