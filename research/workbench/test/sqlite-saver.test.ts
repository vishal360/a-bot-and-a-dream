import { test, expect } from 'bun:test';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { workbenchView } from '../../../src/agent-workbench-view';
import { checkCheckpointDb } from '../src/workspace';
import { runIdFor, type CrashPoint } from '../src/workflow';
import { sqliteSaverAvailable, versionReport } from '../src/checkpointer';
import { cleanup, cli, count, finished, spawnChild, temp, waitFor, withWorkspace } from './helpers/fixtures';

// The production checkpointer: upstream SqliteSaver over bun:sqlite, durability 'sync'. These
// tests need the pinned @langchain/langgraph-checkpoint-sqlite installed in research/workbench
// (`npm ci --ignore-scripts`). Without it they are SKIPPED, never simulated.
const available = sqliteSaverAvailable();
const POINTS: CrashPoint[] = ['after-proposal-artifact', 'after-admission', 'after-backtest-artifact', 'after-terminal', 'after-review-artifact'];

test('SqliteSaver availability is reported from the pinned install, not assumed', () => {
  const v = versionReport()['@langchain/langgraph-checkpoint-sqlite'];
  expect(v.pinned).toBe('1.1.1');
  expect(available).toBe(v.installed === '1.1.1');
  if (!available) console.log(`SqliteSaver tests skipped: @langchain/langgraph-checkpoint-sqlite installed=${v.installed ?? 'none'} (pinned 1.1.1)`);
});

test.skipIf(!available)('CLI end to end with SqliteSaver: init, run, rerun, resume and inspect; checkpoints verified from a fresh connection', () => {
  const parent = temp(), dir = join(parent, 'lab');
  try {
    expect(cli(['init', '--lab-dir', dir]).exitCode).toBe(0);
    const run = cli(['run', '--lab-dir', dir, '--run', 'demo', '--hypothesis', 'synthetic-drift-demo', '--seed', '11', '--ref', `fixture:doc=${'c'.repeat(64)}`]);
    expect(run).toMatchObject({ exitCode: 0, json: { status: 'completed', checkpoint: { kind: 'sqlite-saver', durability: 'sync', verified: true, resumedFromCheckpoint: false } } });
    const again = cli(['run', '--lab-dir', dir, '--run', 'demo', '--hypothesis', 'synthetic-drift-demo', '--seed', '11', '--ref', `fixture:doc=${'c'.repeat(64)}`]);
    expect(again).toMatchObject({ exitCode: 0, json: { status: 'completed', recovery: { resumed: true }, checkpoint: { resumedFromCheckpoint: true, verified: true } } });
    expect(again.json.artifacts).toEqual(run.json.artifacts);
    expect(cli(['resume', '--lab-dir', dir, '--run', 'demo'])).toMatchObject({ exitCode: 0, json: { status: 'completed' } });
    expect(cli(['run', '--lab-dir', dir, '--run', 'demo', '--hypothesis', 'synthetic-drift-demo', '--seed', '12']).exitCode).toBe(1);
    const inspected = cli(['inspect', '--lab-dir', dir, '--run', 'demo']);
    expect(inspected.json.checkpoint.latestCheckpointId).toBe(run.json.checkpoint.latestCheckpointId);
    const view = workbenchView(parent, 'lab');
    expect(view).toMatchObject({ workspace: 'lab', synthetic: true, runs: [{ status: 'completed', workerLeaseRecorded: false, artifacts: run.json.artifacts }] });
    expect(JSON.stringify(view)).not.toContain(JSON.stringify(dir));
    expect(() => workbenchView(parent, '../lab')).toThrow('valid Workbench');
    checkCheckpointDb(join(dir, 'checkpoints.sqlite'), run.json.workspace.id); // SqliteSaver added only its own tables
    const db = new Database(join(dir, 'trials.sqlite'), { readonly: true });
    try { expect(count(db, 'trial_groups')).toBe(1); } finally { db.close(); }
  } finally { cleanup(parent); }
}, 60000);

test.skipIf(!available)('process crash at every point with SqliteSaver: CLI resume continues from the durable checkpoint without duplicates', async () => {
  for (const point of POINTS) {
    const parent = temp(), dir = join(parent, 'lab');
    try {
      expect(cli(['init', '--lab-dir', dir]).exitCode).toBe(0);
      const crashed = await finished(spawnChild({ labDir: dir, run: 'demo', mode: 'sqlite', crashAt: point }));
      expect({ point, report: crashed.report }).toEqual({ point, report: null });
      const resumed = cli(['resume', '--lab-dir', dir, '--run', 'demo']);
      expect({ point, code: resumed.exitCode, status: resumed.json?.status, fromCheckpoint: resumed.json?.checkpoint?.resumedFromCheckpoint })
        .toEqual({ point, code: 0, status: 'completed', fromCheckpoint: true });
      expect(resumed.json.recovery.leaseTakenOverFrom).toMatchObject({ pid: crashed.pid });
      await withWorkspace(dir, ws => { expect(count(ws.registry.db, 'trial_groups')).toBe(1); expect(count(ws.store, 'artifacts')).toBe(3); expect(ws.lease(runIdFor(ws.id, 'demo'))).toBeNull(); });
    } finally { cleanup(parent); }
  }
}, 120000);

test.skipIf(!available)('a CLI run is refused while another worker holds the lease; checkpoint writes never race', async () => {
  const parent = temp(), dir = join(parent, 'lab');
  try {
    expect(cli(['init', '--lab-dir', dir]).exitCode).toBe(0);
    const holder = spawnChild({ labDir: dir, run: 'demo', mode: 'sqlite', crashAt: 'after-admission', holdMs: 20000 });
    await waitFor(holder, 'READY');
    const contender = cli(['run', '--lab-dir', dir, '--run', 'demo', '--hypothesis', 'synthetic-drift-demo', '--seed', '7']);
    expect(contender).toMatchObject({ exitCode: 1, json: { refused: true } });
    expect(contender.json.error).toContain('held by another worker');
    holder.kill('SIGKILL'); await holder.exited;
    expect(cli(['resume', '--lab-dir', dir, '--run', 'demo'])).toMatchObject({ exitCode: 0, json: { status: 'completed' } });
  } finally { cleanup(parent); }
}, 60000);
