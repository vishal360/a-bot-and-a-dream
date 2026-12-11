import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { constants, copyFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/ids';
import { JOBS_FILE } from '../src/job-store';
import { executeJobCommand } from '../src/jobs';
import { STORE_FILES } from '../src/workspace';
import { closedFilePins } from './helpers/closed-job';
import { WORKBENCH, cleanup, freshWorkspace, withWorkspace } from './helpers/fixtures';

function pinClosedWorkspace(dir: string) {
  for (const file of [JOBS_FILE, ...Object.values(STORE_FILES)]) {
    const db = new Database(join(dir, file), { create: false });
    try { expect(db.query('PRAGMA journal_mode=DELETE').get()).toEqual({ journal_mode: 'delete' }); }
    finally { db.close(); }
  }
  return sha256(JSON.stringify(closedFilePins(dir)));
}

test('two transfers of one closed workspace can publish only one openable destination', async () => {
  const { parent, dir } = freshWorkspace();
  try {
    const submission = await executeJobCommand(dir, {
      type: 'submit', run: 'transfer-race', hypothesis: 'synthetic-drift-demo', seed: 7, maxAttempts: 2,
    });
    if (!('job' in submission) || !submission.job) throw new Error('Expected a submitted job');
    const { jobId, requestSha256 } = submission.job;
    const worker = Bun.spawnSync([process.execPath, join(WORKBENCH, 'test/helpers/child-job.ts'),
      dir, jobId, 'sqlite', 'after-backtest-artifact', 'crash', '-'], { cwd: WORKBENCH });
    expect(worker.exitCode).not.toBe(0);
    expect(await executeJobCommand(dir, { type: 'reconcile' })).toMatchObject({ interrupted: [jobId] });

    const trialIds = (path: string) => withWorkspace(path, ws => ws.registry.list().map(t => t.id), { readonly: true });
    const originalTrials = await trialIds(dir);
    expect(originalTrials).toHaveLength(1);
    const pin = pinClosedWorkspace(dir);

    // Hold both real CLI processes at startup, then release them together.
    const gate = join(parent, 'start'), preload = join(parent, 'wait-for-start.mjs');
    writeFileSync(preload, [
      "import { constants, copyFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';",
      "writeFileSync(process.env.READY_FILE, '', { flag: 'wx' });",
      "const deadline = Date.now() + 15000;",
      `while (!existsSync(${JSON.stringify(gate)})) {`,
      "  if (Date.now() >= deadline) throw new Error('Transfer race start timed out');",
      "  await Bun.sleep(1);",
      "}",
    ].join('\n'));
    const destinations = [join(parent, 'left'), join(parent, 'right')];
    const contenders = destinations.map(dest => Bun.spawn([process.execPath, '--preload', preload,
      join(WORKBENCH, 'src/transfer-cli.ts'), dir, dest, pin], { cwd: WORKBENCH, env: { ...process.env, READY_FILE: dest + '.ready' }, stdout: 'pipe', stderr: 'pipe' }));
    try {
      const deadline = Date.now() + 15000;
      while (!destinations.every(dest => existsSync(dest + '.ready'))) {
        if (Date.now() >= deadline || contenders.some(c => c.exitCode !== null)) throw new Error('Transfer contenders did not reach the barrier');
        await Bun.sleep(5);
      }
      writeFileSync(gate, '');
      const results = await Promise.all(contenders.map(async child => {
        const [code, stdout, stderr] = await Promise.all([
          child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
        ]);
        return { code, stdout, stderr };
      }));
      const winners = results.filter(r => r.code === 0);
      expect(winners, JSON.stringify(results)).toHaveLength(1);
      const winner = results.indexOf(winners[0]);
      await expect(withWorkspace(dir, () => {})).rejects.toThrow();
      await expect(withWorkspace(destinations[1 - winner], () => {})).rejects.toThrow();
      expect(await trialIds(destinations[winner])).toEqual(originalTrials);
      expect(await executeJobCommand(destinations[winner], { type: 'status', jobId })).toMatchObject({
        job: { jobId, requestSha256, state: 'interrupted', attempt: 1, outcome: { trialId: originalTrials[0] } },
      });
    } finally {
      for (const child of contenders) if (child.exitCode === null && !child.signalCode) child.kill();
      await Promise.all(contenders.map(child => child.exited));
    }
  } finally { cleanup(parent); }
}, 60000);

test('recovery requires the actual retired registry even when a replacement matches its pinned bytes', async () => {
  const { parent, dir } = freshWorkspace();
  const destination = join(parent, 'destination'), stdout = join(parent, 'paused.json');
  const entry = join(WORKBENCH, 'src/transfer-cli.ts');
  try {
    await executeJobCommand(dir, { type: 'submit', run: 'registry-binding', hypothesis: 'synthetic-drift-demo' });
    const pin = pinClosedWorkspace(dir);
    const transfer = Bun.spawn([process.execPath, entry, dir, destination, pin], {
      cwd: WORKBENCH, stdout: Bun.file(stdout), stderr: 'pipe',
      env: { ...process.env, ALGORY_TRANSFER_PAUSE_AFTER_RETIREMENT: '1' },
    });
    let retired: string;
    try {
      const deadline = Date.now() + 15000;
      while (!existsSync(stdout) || !readFileSync(stdout, 'utf8').includes('\n')) {
        if (Date.now() >= deadline || transfer.exitCode !== null) throw new Error('Missing cutover handshake');
        await Bun.sleep(10);
      }
      const signal = JSON.parse(readFileSync(stdout, 'utf8'));
      expect(signal).toMatchObject({ pid: transfer.pid, source: dir, destination, sourceManifestSha256: pin });
      expect(transfer.exitCode).toBeNull();
      retired = signal.retiredRegistry;
      expect(existsSync(retired)).toBe(true);
    } finally {
      if (transfer.exitCode === null && !transfer.signalCode) transfer.kill('SIGKILL');
      await transfer.exited;
    }
    const stderr = await new Response(transfer.stderr).text();
    const digest = /^CUTOVER_SHA256=([a-f0-9]{64})$/m.exec(stderr)?.[1];
    if (!digest) throw new Error('Missing independent cutover digest: ' + stderr);
    const recover = () => Bun.spawnSync([process.execPath, entry, '--recover', dir, destination, pin, digest], { cwd: WORKBENCH });
    const original = join(parent, 'original-registry');
    renameSync(retired, original);
    copyFileSync(original, retired, constants.COPYFILE_EXCL);
    expect(readFileSync(retired).equals(readFileSync(original))).toBe(true);
    expect(recover().exitCode).toBe(1);
    expect(existsSync(join(destination, 'workbench.json'))).toBe(false);
    expect(existsSync(join(dir, 'workbench.json'))).toBe(false);
    unlinkSync(retired);
    renameSync(original, retired);
    const recovery = recover();
    expect(recovery.exitCode, recovery.stderr.toString()).toBe(0);
    await expect(withWorkspace(dir, () => {}, { readonly: true })).rejects.toThrow();
    const list = await executeJobCommand(destination, { type: 'list' });
    expect(list).toMatchObject({ jobs: [{ runName: 'registry-binding', state: 'queued', attempt: 1 }] });
  } finally { cleanup(parent); }
}, 60000);
