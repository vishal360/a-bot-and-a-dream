import { test, expect } from '@playwright/test';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorUrl } from './operator';

// Fixture-only dashboard job actions in an isolated temporary server directory (no preloaded
// Workbench fixture): create a workspace, submit, duplicate submit, cancel, run, reconcile, retry and the
// same durable view after a restart. Keyboard-only for the forms. Runs on desktop and mobile Edge.
test('Workbench dashboard actions drive synthetic fixture jobs through the durable store', async ({ page }) => {
  test.setTimeout(60000);
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-workbench-ui-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const port = 42000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const pinned = existsSync(resolve('research/workbench/node_modules/@langchain/langgraph-checkpoint-sqlite/package.json'));
  let child: ChildProcess | undefined;
  const start = async () => {
    child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], { cwd: dir, env: operatorEnv({ ...process.env, PORT: String(port) }), stdio: ['ignore', 'ignore', 'ignore'] });
    await expect.poll(async () => { try { return (await fetch(base + '/api/health')).status; } catch { return 0; } }).toBe(200);
  };
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>(r => child!.once('exit', () => r()));
    child.kill(); await Promise.race([exited, new Promise(r => setTimeout(r, 3000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const goTo = async (workspace: string) => {
    const picker = page.getByLabel('Go to workspace');
    if (await picker.isVisible()) await picker.selectOption(workspace);
    else await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: workspace, exact: true }).click();
  };
  const jobs = () => page.getByRole('list', { name: 'Synthetic jobs' });
  try {
    await start(); await page.goto(operatorUrl(base, '/')); await goTo('AI agents');
    await expect(page.getByText('No saved Workbench workspaces yet.', { exact: false })).toBeVisible();
    // Keyboard-only workspace creation; an invalid name keeps the button disabled.
    const name = page.getByLabel('New workspace name');
    await name.focus(); await page.keyboard.type('Bad Name');
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
    await name.fill(''); await page.keyboard.type('ui-demo'); await page.keyboard.press('Enter');
    await expect(page.getByLabel('Fixture workspace')).toHaveValue('ui-demo');
    await expect(page.getByText('No submitted jobs in this workspace.')).toBeVisible();

    const submit = async (run: string) => {
      await page.getByLabel('Run name').fill(run);
      await page.getByLabel('Synthetic hypothesis').selectOption('synthetic-drift-demo');
      await page.getByRole('button', { name: 'Submit job' }).click();
    };
    await submit('ui-cancel');
    await expect(jobs()).toContainText('ui-cancel · Queued · Attempt 1');
    await submit('ui-cancel');
    await expect(page.getByRole('status').filter({ hasText: 'Already submitted' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel ui-cancel' }).click();
    await expect(jobs()).toContainText('ui-cancel · Cancelled · Attempt 1');
    await expect(page.getByRole('button', { name: 'Cancel ui-cancel' })).toHaveCount(0);

    await submit('ui-run');
    await page.getByRole('button', { name: 'Run ui-run' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Worker started for ui-run' })).toBeVisible();
    if (pinned) {
      await expect(jobs()).toContainText('ui-run · Succeeded', { timeout: 30000 });
      await page.getByRole('button', { name: 'Refresh status' }).click();
      await expect(page.getByText('ui-run · Completed', { exact: true })).toBeVisible();
      await expect(page.getByText('Review · fixture-consistent')).toBeVisible();
      await expect(page.getByText('6 evidence claims verified')).toBeVisible();
      await expect(page.getByText('8 evidence claims verified')).toBeVisible();
    } else {
      await expect(page.getByText(/Last dashboard worker note: .*langgraph-checkpoint-sqlite/)).toBeVisible({ timeout: 30000 });
      await expect(jobs()).toContainText('ui-run · Queued');
    }
    await page.getByRole('button', { name: 'Reconcile jobs' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Reconciled:' })).toBeVisible();

    if (pinned) {
      await submit('ui-retry');
      const row = jobs().getByRole('listitem').filter({ hasText: 'ui-retry' });
      await expect(row).toContainText('Queued · Attempt 1');
      const jobId = (await row.locator('code').innerText()).trim();
      const lab = join(dir, 'data', 'lab', 'ui-demo');
      const jobsCli = resolve('research/workbench/src/jobs-cli.ts');
      const module = JSON.stringify(resolve('research/workbench/src/jobs.ts').replaceAll('\\', '/'));
      const args = JSON.stringify([lab, { type: 'work', jobId }]);
      const crash = spawnSync('bun', ['-e', `import { executeJobCommand } from ${module};
        await executeJobCommand(...${args}, { hooks: { at(point) { if (point === 'after-admission') process.exit(73); } } });`],
        { timeout: 10000, encoding: 'utf8' });
      expect(crash.status, crash.stderr).toBe(73);
      const status = () => JSON.parse(execFileSync('bun', [jobsCli, 'status', '--lab-dir', lab, '--job', jobId],
        { timeout: 10000, encoding: 'utf8' }));
      const trialId = status().run.trialId;
      expect(trialId).toMatch(/^[a-f0-9-]{36}$/);
      await page.getByRole('button', { name: 'Reconcile jobs' }).click();
      await expect(row).toContainText('Interrupted · Attempt 1');
      await page.getByRole('button', { name: 'Retry ui-retry' }).click();
      await expect(row).toContainText('Queued · Attempt 2');
      await page.getByRole('button', { name: 'Run ui-retry' }).click();
      await expect(row).toContainText('Succeeded · Attempt 2', { timeout: 30000 });
      expect(status().run.trialId).toBe(trialId);
    }

    // Restart: the durable store, not the dashboard process, is the source of truth.
    await stop(); await start(); await page.reload(); await goTo('AI agents');
    await expect(page.getByLabel('Fixture workspace')).toHaveValue('ui-demo');
    await expect(jobs()).toContainText('ui-cancel · Cancelled · Attempt 1');
    await expect(jobs()).toContainText(pinned ? 'ui-run · Succeeded' : 'ui-run · Queued');
    expect(errors).toEqual([]);
  } finally { await stop(); rmSync(dir, { recursive: true, force: true }); }
});
