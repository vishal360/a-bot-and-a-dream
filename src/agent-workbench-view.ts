import { join } from 'node:path';
import { NAME, Workspace } from '../research/workbench/src/workspace';
import { reportFor } from '../research/workbench/src/report';
import { JobStore } from '../research/workbench/src/job-store';

function workbenchJobs(ws: Workspace) {
  const store = JobStore.open(ws, { readonly: true });
  if (!store) return [];
  try {
    return store.list(25).map(job => ({
      jobId: job.jobId, runName: job.runName, state: job.effectiveState,
      attempt: job.attempt, updatedAt: job.updatedAt,
    }));
  } finally { store.close(); }
}

/** Read a named local fixture workspace. Keep host paths, PIDs and artifact bodies out of the API. */
export function workbenchView(root: string, name: string | null) {
  if (!name || !NAME.test(name)) throw new Error('Enter a valid Workbench workspace name');
  const ws = Workspace.open(join(root, name), { readonly: true });
  try {
    const rows = ws.runs(26, 'newest');
    const runs = rows.slice(0, 25).map(row => {
      const report = reportFor(ws, row.name);
      return { ...report.run, status: report.status, hypothesis: report.hypothesis.name, workerLeaseRecorded: report.lease !== null,
        artifacts: report.artifacts, registry: report.registry, review: report.review?.verdict ?? null, roleEvidence: report.roleEvidence };
    });
    let jobs: ReturnType<typeof workbenchJobs> | null = null;
    try { jobs = workbenchJobs(ws); } catch { /* Keep verified run history visible if the job store fails validation. */ }
    return { schema: 'algory-workbench-view-v1' as const, workspace: name, synthetic: true as const, runs, jobs, hasMore: rows.length > runs.length };
  } finally { ws.close(); }
}
