import React, { useEffect, useState } from 'react';
import type { workbenchView } from '../agent-workbench-view';
import type { listNamedWorkspaces } from '../../research/workbench/src/workspace';

const stages = [
  { title: 'Researcher', artifact: 'research-proposal' },
  { title: 'Backtest Worker', artifact: 'backtest-result' },
  { title: 'Independent Reviewer', artifact: 'review' },
] as const;
const statuses: Record<string, string> = {
  completed: 'Completed', 'incomplete-resumable': 'Resumable', 'review-inconsistent': 'Review flagged',
  'not-admitted': 'Awaiting admission', 'failed-closed': 'Blocked', 'trial-interrupted': 'Interrupted',
  'trial-failed': 'Failed', 'trial-cancelled': 'Cancelled', 'trial-inconclusive': 'Inconclusive',
};
type View = ReturnType<typeof workbenchView>;
const jobStatuses: Record<NonNullable<View['jobs']>[number]['state'], string> = {
  queued: 'Queued', running: 'Running', 'cancel-requested': 'Cancellation requested',
  succeeded: 'Succeeded', failed: 'Failed', interrupted: 'Interrupted', cancelled: 'Cancelled',
  'interrupted-unreconciled': 'Worker exited · reconciliation pending',
  'worker-on-other-host': 'Worker on another host',
};

export default function AgentWorkbenchPanel() {
  const [workspaces, setWorkspaces] = useState<ReturnType<typeof listNamedWorkspaces> | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    fetch('/api/agents/workbench', { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const { workspaces: catalog } = await response.json() as { workspaces: ReturnType<typeof listNamedWorkspaces> };
      if (!request.signal.aborted) {
        setWorkspaces(catalog);
        setName(current => catalog.some(item => item.name === current) ? current : catalog[0]?.name ?? '');
      }
    }).catch(() => { if (!request.signal.aborted) setError('This dashboard could not load the Workbench workspace list.'); });
    return () => request.abort();
  }, [revision]);

  return <section className="panel agent-workbench-view" aria-labelledby="agent-workbench-title">
    <div className="row"><h3 id="agent-workbench-title">Agent Workbench</h3>
      <button onClick={() => refresh(current => current + 1)}>Refresh Workbench</button></div>
    <p className="hint">Saved synthetic research runs and their evidence.</p>
    {error ? <p className="red" role="alert">{error}</p> : !workspaces ? <p role="status">Loading saved workspaces…</p> : workspaces.length === 0
      ? <p>No saved Workbench workspaces yet. Finished fixture runs will appear here.</p>
      : <>
        <label className="agent-workbench-picker">Fixture workspace<select value={name} onChange={event => setName(event.target.value)}>
          {workspaces.map(workspace => <option key={workspace.name} value={workspace.name}>{workspace.name}</option>)}
        </select></label>
        {name && <WorkbenchRuns key={`${name}:${revision}`} name={name}/>}
      </>}
  </section>;
}

function WorkbenchRuns({ name }: { name: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    fetch(`/api/agents/workbench?${new URLSearchParams({ workspace: name })}`, { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const runHistory = await response.json() as View;
      if (!request.signal.aborted) setView(runHistory);
    }).catch(() => { if (!request.signal.aborted) setError('This fixture workspace could not be opened.'); });
    return () => request.abort();
  }, [name]);

  if (error) return <p className="red" role="alert">{error}</p>;
  if (!view) return <p role="status">Loading saved runs…</p>;
  return <div>
      <h4>Synthetic jobs</h4>
      {view.jobs === null ? <p className="red" role="alert">The job store could not be verified.</p>
        : view.jobs?.length ? <ul aria-label="Synthetic jobs">{view.jobs.map(job =>
          <li key={job.jobId}><strong>{job.runName}</strong> · {jobStatuses[job.state]} · Attempt {job.attempt}
            <code>{job.jobId}</code></li>,
        )}</ul> : <p>No submitted jobs in this workspace.</p>}
      {view.runs.length ? <p className="hint">{view.workspace} · {view.runs.length} {view.runs.length === 1 ? 'run' : 'runs'}{view.hasMore && ' shown'}</p>
        : <p>This workspace has no saved runs yet.</p>}
      {view.runs.map((run, index) => <details key={run.runId} open={index === 0}>
        <summary>{run.name} · {statuses[run.status] ?? run.status}{run.workerLeaseRecorded && ' · Lease recorded'}</summary>
        <p>{run.hypothesis} · <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time></p>
        <ul>{stages.map(stage => {
          const artifact = run.artifacts.find(item => item.kind === stage.artifact);
          return <li key={stage.artifact}><strong>{stage.title}</strong>{artifact ? <><span> · Artifact saved</span><code>{artifact.sha256}</code></> : ' · Awaiting artifact'}</li>;
        })}</ul>
        {run.registry && <p>Trial {run.registry.status}{' '}<code>{run.trialId}</code></p>}
        {run.review && <p>Review · {run.review}</p>}
      </details>)}
    </div>;
}
