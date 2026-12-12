import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BTC_RESEARCH_REPLAY_ANCHORS } from '../src/btc-research-replay';
import { BTC_TRADE_FLOW_ANCHORS } from '../src/btc-trade-flow-evidence';
import { operatorEnv, operatorHeader, operatorToken, operatorUrl } from './operator';
test('tactical command center and guided research use real jobs without fictitious live approval', async ({ page }, testInfo) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'dream-research-browser-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const child: ChildProcess = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: operatorEnv({ ...process.env, PORT: '0' }), stdio: ['ignore', 'pipe', 'pipe'] });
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
    await page.goto(operatorUrl(base, '/'));
    // The launcher fragment is consumed before the first render and never stays in the address bar.
    await expect.poll(() => page.url().includes('#operator=')).toBe(false);
    // A same-origin JSON POST without the operator header is refused even inside a real browser session.
    expect((await page.request.post(base + '/api/halt', { data: {}, headers: { Origin: base } })).status()).toBe(401);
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
    const replay = page.locator('.btc-evidence-replay');
    await replay.getByText('BTC evidence replay', { exact: true }).click();
    await expect(replay.getByRole('status')).toHaveText('Retained replay evidence is missing from this checkout.');
    const replayFiles = Object.values(BTC_RESEARCH_REPLAY_ANCHORS);
    if (replayFiles.every(anchor => existsSync(join('data', anchor.path)))) {
      for (const anchor of replayFiles) {
        const target = join(dir, 'data', anchor.path);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join('data', anchor.path), target);
      }
      await replay.getByRole('button', { name: 'Retry verification' }).click();
      await expect(replay.getByText('1,947 / 2,016', { exact: true })).toBeVisible();
      const date = replay.getByLabel('Replay date (UTC)');
      await expect(date).toHaveValue('2026-12-04');
      const chart = replay.getByRole('img', { name: /Lighter BTC candle chart/ });
      await expect(chart).toHaveAttribute('data-chart-state', 'ready');
      await expect(chart.locator('canvas').first()).toBeVisible();
      const selected = replay.getByRole('region', { name: 'Selected replay decision' });
      await replay.getByRole('button', { name: '18:45 UTC Missing exit' }).click();
      await expect(selected).toContainText('740.933 ms after cutoff');
      await replay.getByRole('button', { name: 'Inspect Dec 1 hold', exact: true }).click();
      await expect(date).toHaveValue('2026-12-01');
      await expect(selected).toContainText('5,396 of 5,396');
      await expect(selected.getByRole('row', { name: 'Alternate 2 204' })).toBeVisible();
      await expect(selected.getByRole('row', { name: 'Independent 0 0' })).toBeVisible();
      await expect(chart).toHaveAttribute('data-chart-state', 'ready');
      const activeDecision = replay.getByRole('button', { name: '09:10 UTC Missing exit', pressed: true });
      await expect.poll(() => activeDecision.evaluate(button => {
        const row = button.getBoundingClientRect(), list = button.closest('ul')!.getBoundingClientRect();
        return row.top >= list.top && row.bottom <= list.bottom;
      })).toBe(true);
      const licenses = await page.request.get(base + '/assets/btc-replay-licenses.txt');
      expect(licenses.ok()).toBe(true);
      expect(await licenses.text()).toContain('fancy-canvas.LICENSE');
      await replay.screenshot({ path: testInfo.outputPath('btc-evidence-replay.png') });
      await date.selectOption('2026-11-28');
      await replay.getByRole('button', { name: '21:25 UTC Missing exit' }).click();
      await expect(selected.getByText('Unavailable', { exact: true })).toHaveCount(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await replay.getByText('BTC evidence replay', { exact: true }).click();
      appendFileSync(join(dir, 'data', BTC_RESEARCH_REPLAY_ANCHORS.weekly.path), '\n');
      await replay.getByText('BTC evidence replay', { exact: true }).click();
      await expect(replay.getByRole('status')).toHaveText('Replay evidence verification failed.');
      await expect(chart).toHaveCount(0);
    }
    await replay.getByText('BTC evidence replay', { exact: true }).click();
    const feasibility = page.locator('.btc-trade-flow-audit');
    await feasibility.getByText('BTC trade-flow feasibility', { exact: true }).click();
    await expect(feasibility.getByRole('status')).toHaveText('Retained trade-flow evidence is missing from this checkout.');
    const feasibilityFiles = Object.values(BTC_TRADE_FLOW_ANCHORS);
    if (feasibilityFiles.every(anchor => existsSync(join('data', anchor.path)))) {
      for (const anchor of feasibilityFiles) {
        const target = join(dir, 'data', anchor.path);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join('data', anchor.path), target);
      }
      await feasibility.getByRole('button', { name: 'Retry verification' }).click();
      await expect(feasibility.getByText('Parked before scoring', { exact: true })).toBeVisible();
      await expect(feasibility.getByRole('row', { name: 'Trade-flow filter 13 21 25' })).toBeVisible();
      await expect(feasibility.getByRole('row', { name: 'Price-only control 17 37 25' })).toBeVisible();
      await expect(feasibility.getByLabel('Sample date (UTC)').locator('option')).toHaveCount(3);
      const signal = feasibility.getByLabel('Price signal (UTC)');
      const partial = await signal.locator('option').filter({ hasText: /Partial entry closed/ }).first().getAttribute('value');
      await signal.selectOption(partial!);
      const selectedSignal = feasibility.getByRole('region', { name: 'Selected feasibility signal' });
      await expect(selectedSignal.getByText('0.00101 BTC', { exact: true })).toHaveCount(2);
      await expect(selectedSignal).toContainText('-0.000895 USDC');
      await feasibility.getByLabel('Sample date (UTC)').selectOption('2');
      await expect(signal).toHaveValue('0');
      const residual = await signal.locator('option').filter({ hasText: /Inventory remained open/ }).first().getAttribute('value');
      await signal.selectOption(residual!);
      await expect(selectedSignal).toContainText('0.00368 BTC');
      await expect(selectedSignal.getByText('Unknown', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      expect(await feasibility.locator('.table-scroll').evaluate(table => table.scrollWidth <= table.clientWidth + 1)).toBe(true);
      await feasibility.screenshot({ path: testInfo.outputPath('btc-trade-flow-audit.png') });
      await feasibility.getByText('BTC trade-flow feasibility', { exact: true }).click();
      appendFileSync(join(dir, 'data', BTC_TRADE_FLOW_ANCHORS.funding.path), '\n');
      await feasibility.getByText('BTC trade-flow feasibility', { exact: true }).click();
      await expect(feasibility.getByRole('status')).toHaveText('Trade-flow evidence verification failed.');
      await expect(feasibility.getByRole('table')).toHaveCount(0);
    }
    await feasibility.getByText('BTC trade-flow feasibility', { exact: true }).click();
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
    expect((await page.request.post(base + '/api/research/jobs/' + job.id + '/rerun', { data: { confirm: 'RERUN RESEARCH' }, headers: { ...operatorHeader, Origin: 'https://foreign.example' } })).status()).toBe(403);
    expect((await page.request.post(base + '/api/research/jobs/' + job.id + '/rerun', { data: {}, headers: { ...operatorHeader, Origin: base } })).status()).toBe(400);
    const rerun = await (await page.request.post(base + '/api/research/jobs/' + job.id + '/rerun', { data: { confirm: 'RERUN RESEARCH' }, headers: { ...operatorHeader, Origin: base } })).json();
    expect(rerun.id).not.toBe(job.id);
    expect(rerun.rerunOf).toBe(job.id);
    await expect.poll(async () => (await (await page.request.get(base + '/api/research/jobs/' + rerun.id)).json()).status).toBe('completed');
    await expect(page.getByRole('button', { name: 'Export retained evidence' })).toBeEnabled();
    await go('AI agents');
    await expect(page.getByRole('button', { name: 'Paper executor not connected' })).toBeDisabled();
    expect((await page.request.post(base + '/api/agents/promote', { data: { confirm: 'ENABLE AGENT PAPER ORDERS' }, headers: { ...operatorHeader, Origin: base } })).status()).toBe(400);
    await go('Research Lab');
    expect((await page.request.post(base + '/api/research/jobs', { data: {}, headers: { ...operatorHeader, Origin: 'https://foreign.example' } })).status()).toBe(403);
    await page.screenshot({ path: testInfo.outputPath('research-lab.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    if (child.exitCode === null) { const ended = new Promise<void>(r => child.once('exit', () => r())); child.kill(); await ended; }
    // Exact isolated directory returned by mkdtempSync above, never operator data.
    rmSync(dir, { recursive: true, force: true });
  }
});

// Bootstrap fallback (plan 01-15, A3 failed): the launcher opens /?bootstrap=<one-time code> instead of #operator=.
// Traces and screenshots are off for this test so the code never lands in a test artifact; assertions compare booleans.
test.describe(() => {
  test.use({ trace: 'off', screenshot: 'off', video: 'off' });
  test('a one-time ?bootstrap= code authorizes the page, leaves the address bar, and cannot be replayed', async ({ page }) => {
    const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'dream-bootstrap-browser-'));
    cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
    const child: ChildProcess = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: operatorEnv({ ...process.env, PORT: '0' }), stdio: ['ignore', 'pipe', 'pipe'] });
    let base = '', output = '';
    child.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString(); if (!base) base = /A Bot and a Dream: (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1] ?? ''; });
    child.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', dialog => void dialog.accept());
    const secrets: string[] = [operatorToken];
    try {
      await expect.poll(async () => { if (!base) return 0; try { return (await fetch(base + '/api/health')).status; } catch { return 0; } }).toBe(200);
      // Only a caller holding the operator token can mint a code.
      expect((await page.request.post(base + '/api/operator/bootstrap-code', { data: {}, headers: { Origin: base } })).status()).toBe(401);
      const minted = await page.request.post(base + '/api/operator/bootstrap-code', { data: {}, headers: { ...operatorHeader, Origin: base } });
      expect(minted.status()).toBe(200);
      const { code } = await minted.json() as { code: string };
      secrets.push(code);
      expect(/^[A-Za-z0-9_-]{43}$/.test(code)).toBe(true);
      await page.goto(base + '/?bootstrap=' + code);
      await expect.poll(() => page.url().includes('bootstrap=')).toBe(false);
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('algory.operator') !== null)).toBe(true);
      const stored = await page.evaluate(() => sessionStorage.getItem('algory.operator') ?? '');
      secrets.push(stored);
      // The page holds its own browser token, never the operator token.
      expect(/^[A-Za-z0-9_-]{43}$/.test(stored) && stored !== operatorToken && stored !== code).toBe(true);
      // The spent code is refused when replayed.
      const replay = await page.request.post(base + '/api/operator/bootstrap', { data: { code }, headers: { Origin: base } });
      expect(replay.status()).toBe(401);
      // The redeemed browser token drives a real UI control: the halt latches without an operator-session error.
      await page.getByRole('button', { name: '■ EMERGENCY HALT' }).click();
      await expect(page.getByText('HALT LATCHED', { exact: true })).toBeVisible();
      expect(await page.getByText('Operator session token required').count()).toBe(0);
      await expect.poll(async () => (await (await page.request.get(base + '/api/state')).json()).halted).toBe(true);
      // Reopening the spent URL in a fresh tab loads read-only: the code is stripped and refused, nothing is stored.
      const reopened = await page.context().newPage();
      await reopened.goto(base + '/?bootstrap=' + code);
      await expect.poll(() => reopened.url().includes('bootstrap=')).toBe(false);
      await expect(reopened.getByText('EMERGENCY HALT LATCHED', { exact: false })).toBeVisible();
      expect(await reopened.evaluate(() => sessionStorage.getItem('algory.operator'))).toBeNull();
      await reopened.close();
      expect(errors).toEqual([]);
    } finally {
      if (child.exitCode === null) { const ended = new Promise<void>(r => child.once('exit', () => r())); child.kill(); await ended; }
      // Exact isolated directory returned by mkdtempSync above, never operator data.
      rmSync(dir, { recursive: true, force: true });
    }
    // The server never prints a code or token.
    expect(secrets.some(secret => output.includes(secret))).toBe(false);
  });
});
