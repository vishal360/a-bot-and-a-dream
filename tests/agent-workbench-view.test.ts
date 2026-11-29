import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listNamedWorkspaces, initWorkspace, Workspace } from '../research/workbench/src/workspace';
import { JOBS_FILE, JOB_REQUEST_VERSION, JobStore } from '../research/workbench/src/job-store';
import { buildHypothesis } from '../research/workbench/src/hypothesis';
import { workbenchView } from '../src/agent-workbench-view';

test('Workbench discovers valid named fixtures and distinguishes an empty run history', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-workbench-catalog-'));
  try {
    expect(listNamedWorkspaces(join(root, 'missing'))).toEqual([]);
    const unrelated = join(root, 'other');
    mkdirSync(unrelated);
    writeFileSync(join(unrelated, 'workbench.json'), '{}');
    const fixture = join(root, 'saved-demo');
    const sentinel = initWorkspace(fixture);
    expect(listNamedWorkspaces(root)).toEqual([{ name: 'saved-demo', createdAt: sentinel.createdAt }]);
    expect(workbenchView(root, 'saved-demo')).toMatchObject({ workspace: 'saved-demo', runs: [], hasMore: false });
    expect(() => workbenchView(root, '../saved-demo')).toThrow('valid Workbench');
    expect(() => workbenchView(root, 'other')).toThrow('valid Agent Workbench sentinel');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Workbench shows queued jobs separately from runs and gives a scoped warning on a bad store', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-workbench-job-view-'));
  try {
    const fixture = join(root, 'demo');
    const db = join(fixture, JOBS_FILE);
    initWorkspace(fixture);
    expect(workbenchView(root, 'demo')).toMatchObject({ jobs: [], runs: [] });
    expect(existsSync(db)).toBe(false);
    const ws = Workspace.open(fixture);
    try {
      const store = JobStore.open(ws, { create: true })!;
      try {
        store.submit({ version: JOB_REQUEST_VERSION, workspaceId: ws.id, run: 'queued-demo', hypothesis: buildHypothesis({ name: 'synthetic-drift-demo' }) });
      } finally { store.close(); }
    } finally { ws.close(); }
    const { jobs, runs } = workbenchView(root, 'demo');
    expect(runs).toEqual([]);
    expect(jobs).toEqual([{ jobId: expect.any(String), runName: 'queued-demo', state: 'queued', attempt: 1, updatedAt: expect.any(String) }]);
    writeFileSync(db, 'invalid database');
    expect(workbenchView(root, 'demo')).toMatchObject({ jobs: null, runs: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
