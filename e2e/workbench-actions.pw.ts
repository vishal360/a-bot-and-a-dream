import { test, expect } from '@playwright/test';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorEnv, operatorUrl } from './operator';
import { waitForHealth } from './server-ready';

// Fixture-only dashboard job actions in an isolated temporary server directory (no preloaded
// Workbench fixture): create a workspace, submit, duplicate submit, cancel, run, reconcile, retry and the
// same durable view after a restart. Keyboard-only for the forms. Runs on desktop and mobile Edge.
test('Workbench dashboard actions drive synthetic fixture jobs through the durable store', async ({ page }) => {
  test.setTimeout(60000);
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-workbench-ui-'));
  cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true });
  const pinned = existsSync(resolve('research/workbench/node_modules/@langchain/langgraph-checkpoint-sqlite/package.json'));
  let child: ChildProcess | undefined, base = '';
  const start = async () => {
    // Ask the OS to bind a free port. Only reuse it for the same-origin reload after restart.
    const port = base ? new URL(base).port : '0';
    const server = child = spawn('bun', ['--preload', resolve('e2e/market-preload.ts'), resolve('src/server.ts')], {
      cwd: dir, env: operatorEnv({ ...process.env, PORT: port }), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let banner = '', announced = '', diagnostic = '';
    server.stdout.on('data', chunk => {
      if (announced) return;
      banner = (banner + chunk.toString()).slice(-4096);
      announced = /A Bot and a Dream: (http:\/\/127\.0\.0\.1:\d+)\s/.exec(banner)?.[1] ?? '';
    });
    server.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(-4096); });
    try { await waitForHealth(() => announced || null, server); }
    catch (error) {
      // Never attach arbitrary child output or environment values to the browser report.
      const category = /\b(EADDRINUSE|EACCES|EPERM|ENOENT|SQLITE_BUSY|SQLITE_CANTOPEN)\b/.exec(diagnostic)?.[1];
      if (category) throw new Error(`Workbench fixture startup failed: ${category}`, { cause: error });
      throw error;
    }
    if (base) expect(announced).toBe(base);
    base = announced;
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
  // A command runs a subprocess (ACTION_LIMITS.commandTimeoutMs) before the panel refreshes.
  // On Windows run 49105873086 the POST alone used 4.28 s of Playwright's default 5 s.
  const expectAction = expect.configure({ timeout: 30_000 });
  try {
    await start(); await page.goto(operatorUrl(base, '/')); await goTo('AI agents');
    await expect(page.getByText('No saved Workbench workspaces yet.', { exact: false })).toBeVisible();
    // Keyboard-only workspace creation; an invalid name keeps the button disabled.
    const name = page.getByLabel('New workspace name');
    await name.focus(); await page.keyboard.type('Bad Name');
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
    await name.fill(''); await page.keyboard.type('ui-demo'); await page.keyboard.press('Enter');
    await expectAction(page.getByLabel('Fixture workspace')).toHaveValue('ui-demo');
    await expect(page.getByText('No submitted jobs in this workspace.')).toBeVisible();

    const submit = async (run: string) => {
      await page.getByLabel('Run name').fill(run);
      await page.getByLabel('Synthetic hypothesis').selectOption('synthetic-drift-demo');
      await page.getByRole('button', { name: 'Submit job' }).click();
    };
    await submit('ui-cancel');
    await expectAction(jobs()).toContainText('ui-cancel · Queued · Attempt 1');
    await submit('ui-cancel');
    await expectAction(page.getByRole('status').filter({ hasText: 'Already submitted' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel ui-cancel' }).click();
    await expectAction(jobs()).toContainText('ui-cancel · Cancelled · Attempt 1');
    await expect(page.getByRole('button', { name: 'Cancel ui-cancel' })).toHaveCount(0);

    await submit('ui-run');
    const runButton = page.getByRole('button', { name: 'Run ui-run' });
    await expectAction(runButton).toBeEnabled();
    await runButton.click();
    await expectAction(page.getByRole('status').filter({ hasText: 'Worker started for ui-run' })).toBeVisible();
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
    await expectAction(page.getByRole('status').filter({ hasText: 'Reconciled:' })).toBeVisible();

    if (pinned) {
      await submit('ui-retry');
      const row = jobs().getByRole('listitem').filter({ hasText: 'ui-retry' });
      await expectAction(row).toContainText('Queued · Attempt 1');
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
      await expectAction(row).toContainText('Interrupted · Attempt 1');
      await page.getByRole('button', { name: 'Retry ui-retry' }).click();
      await expectAction(row).toContainText('Queued · Attempt 2');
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
