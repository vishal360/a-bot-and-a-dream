import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
test('tactical command center and guided research use real jobs without fictitious live approval', async ({ page }, testInfo) => {
  const dir = mkdtempSync(join(tmpdir(), 'dream-research-browser-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const child: ChildProcess = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let base = '', startup = '';
  child.stdout!.on('data', (chunk: Buffer) => {
    if (base) return;
    startup = (startup + chunk.toString()).slice(-4096);
    base = /A Bot and a Dream: (http:\/\/127\.0\.0\.1:\d+)/.exec(startup)?.[1] ?? '';
  });
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4096); });
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  try {
    try {
      await expect.poll(async () => {
        if (!base) return 0;
        try { return (await fetch(base + '/api/health')).status; } catch { return 0; }
      }).toBe(200);
    } catch (error) {
      throw new Error(`Research fixture server failed to start. Exit ${child.exitCode}. ${stderr || startup}`, { cause: error });
    }
    await page.goto(base);
    // Phones navigate with the workspace picker; wider layouts use the grouped nav buttons.
    const go = async (name: string) => { const picker = page.getByLabel('Go to workspace', { exact: true }); if (await picker.isVisible()) await picker.selectOption(name); else await page.getByRole('button', { name, exact: true }).click(); };
    await page.getByText('Simulation assumptions & limitations', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Paper fee profile', exact: true }).selectOption('standard', { timeout: 5000 });
    await page.getByRole('button', { name: 'Save paper fee profile', exact: true }).click();
    await expect.poll(async () => (await (await page.request.get(base + '/api/paper/session')).json()).feeProfile?.id).toBe('standard');
    const paper = await (await page.request.get(base + '/api/paper/session')).json();
    expect(paper).toMatchObject({ feeBps: 0, enabled: false, latencyMs: 300 });
    await go('Command center');
    await expect(page.getByRole('heading', { name: 'PORTFOLIO COMMAND' })).toBeVisible();
    await page.getByRole('button', { name: 'RADAR', exact: true }).click();
    await expect(page.getByText('0 ACTIVE / NO GENETIC ENGINE')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('command-center.png'), fullPage: true });
    await go('Research Lab');
    const sources = await (await page.request.get(base + '/api/research/datasets')).json();
    expect(sources.entries).toHaveLength(8);
    expect(sources.entries.every((entry: { status: string; executionQualified: boolean }) => entry.status === 'missing' && !entry.executionQualified)).toBe(true);
    await page.getByText('BTC dataset evidence', { exact: true }).click();
    await expect(page.getByRole('row', { name: /Lighter BTC historical candles/ })).toContainText('Evidence file missing');
    await expect(page.getByRole('row', { name: /BTC exact-hour probe/ })).toContainText('Evidence file missing');
    await expect(page.getByRole('row', { name: /BTC exact-hour continuity retry/ })).toContainText('Evidence file missing');
    await expect(page.getByRole('row', { name: /BTC December 3 exact-hour retry/ })).toContainText('Evidence file missing');
    await expect(page.getByRole('row', { name: /BTC December 3 evening clock cutoff/ })).toContainText('Evidence file missing');
    await expect(page.getByRole('row', { name: /BTC December 4 Azure exact-hour pass/ })).toContainText('Evidence file missing');
    await page.getByText('BTC dataset evidence', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Run research', exact: true })).toBeDisabled();
    const legacy = [0,1,2,4,5].map(m => ({ time: new Date(1700000000000 + m * 60000).toISOString(), open: 100, high: 101, low: 99, close: 100 }));
    await page.getByLabel('Upload candle JSON', { exact: true }).setInputFiles({ name: 'gapped.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)) });
    await expect(page.locator('.quality-grid > div').filter({ hasText: 'Explicit time gaps' })).toContainText('1');
    await page.getByRole('button', { name: 'Load synthetic demo', exact: true }).click();
    await expect(page.getByText('Synthetic demo:', { exact: false }).first()).toBeVisible();
    await page.getByRole('combobox', { name: 'Lighter taker fee scenario', exact: true }).selectOption('plus', { timeout: 5000 });
    await expect(page.getByLabel('Fee per side (bps)', { exact: true })).toHaveValue('0.5');
    await page.getByRole('button', { name: 'Run research', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Research complete', exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'What this run tells you' })).toBeVisible();
    await expect(page.getByRole('note')).toContainText(/demo|illustrat/i);
    await page.getByRole('button', { name: 'Walk-forward', exact: true }).click();
    await page.getByRole('button', { name: 'Run research', exact: true }).click();
    await expect(page.getByLabel('Inspect held-out fold')).toBeVisible({ timeout: 15000 });
    await expect(page.getByLabel('Inspect held-out fold').locator('option')).toHaveCount(3);
    const catalog = await (await page.request.get(base + '/api/research/catalog')).json();
    expect(catalog.experiments).toHaveLength(2);
    const job = await (await page.request.get(base + '/api/research/jobs/' + catalog.experiments[0].id)).json();
    expect(job.result.liveApproved).toBe(false);
    const evidenceUrl = base + '/api/research/jobs/' + job.id + '/evidence';
    const evidence = await (await page.request.get(evidenceUrl)).json();
    expect(evidence.request.demo).toBe(true);
    expect(evidence.request.feeBps).toBe(0.5);
    expect(evidence.provenance).toBe('user-declared-synthetic-or-demo');
    expect(evidence.requestHash).toBe(job.requestHash);
    expect(JSON.parse(evidence.originalJson).klines).toHaveLength(720);
    const attempts = await (await page.request.get(base + '/api/research/attempts?jobId=' + job.id)).json();
    expect(attempts.attempts).toHaveLength(1);
    expect((await page.request.post(base + '/api/research/jobs/' + job.id + '/rerun', { data: { confirm: 'RERUN RESEARCH' }, headers: { Origin: 'https://foreign.example' } })).status()).toBe(403);
    expect((await page.request.post(base + '/api/research/jobs/' + job.id + '/rerun', { data: {}, headers: { Origin: base } })).status()).toBe(400);
    const rerun = await (await page.request.post(base + '/api/research/jobs/' + job.id + '/rerun', { data: { confirm: 'RERUN RESEARCH' }, headers: { Origin: base } })).json();
    expect(rerun.id).not.toBe(job.id);
    expect(rerun.rerunOf).toBe(job.id);
    await expect.poll(async () => (await (await page.request.get(base + '/api/research/jobs/' + rerun.id)).json()).status).toBe('completed');
    await expect(page.getByRole('button', { name: 'Export retained evidence' })).toBeEnabled();
    await go('AI agents');
    await expect(page.getByRole('button', { name: 'Paper executor not connected' })).toBeDisabled();
    expect((await page.request.post(base + '/api/agents/promote', { data: { confirm: 'ENABLE AGENT PAPER ORDERS' }, headers: { Origin: base } })).status()).toBe(400);
    await go('Research Lab');
    expect((await page.request.post(base + '/api/research/jobs', { data: {}, headers: { Origin: 'https://foreign.example' } })).status()).toBe(403);
    await page.screenshot({ path: testInfo.outputPath('research-lab.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    if (child.exitCode === null) { const ended = new Promise<void>(r => child.once('exit', () => r())); child.kill(); await ended; }
    // Exact isolated directory returned by mkdtempSync above, never operator data.
    rmSync(dir, { recursive: true, force: true });
  }
});
