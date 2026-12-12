import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorHeader, operatorToken } from './operator';

// Bootstrap fallback (plan 01-15, A3 failed): the launcher opens /?bootstrap=<one-time code> instead of #operator=.
// Isolation: a fresh temporary cwd with a copy of dist; operator data is never touched.
// The code and tokens never land in a test artifact: tracing and screenshots are off for this file, navigation goes
// through page.evaluate (its argument is not part of a report step title), and assertions compare booleans.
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
    await page.goto(base + '/');
    const exchanged = page.waitForResponse(response => response.url().endsWith('/api/operator/bootstrap'));
    await page.evaluate(target => { location.assign(target); }, base + '/?bootstrap=' + code);
    expect((await exchanged).status()).toBe(200);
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
    await reopened.goto(base + '/');
    const refused = reopened.waitForResponse(response => response.url().endsWith('/api/operator/bootstrap'));
    await reopened.evaluate(target => { location.assign(target); }, base + '/?bootstrap=' + code);
    expect((await refused).status()).toBe(401);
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
