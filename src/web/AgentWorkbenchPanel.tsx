import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { workbenchView } from '../agent-workbench-view';
import type { listNamedWorkspaces } from '../../research/workbench/src/workspace';
import type { WorkbenchActions } from '../agent-workbench-actions';
import type { readWorkbenchBtcDevelopment } from '../workbench-btc-evidence';
import type { BtcReviewMethod, readBtcDevelopmentReview } from '../workbench-btc-review';
import { operatorHeaders } from './operator-session';

const stages = [
  { title: 'Researcher', artifact: 'research-proposal', role: 'researcher' },
  { title: 'Backtest Worker', artifact: 'backtest-result', role: null },
  { title: 'Independent Reviewer', artifact: 'review', role: 'reviewer' },
] as const;
const statuses: Record<string, string> = {
  completed: 'Completed', 'incomplete-resumable': 'Resumable', 'review-inconsistent': 'Review flagged',
  'not-admitted': 'Awaiting admission', 'failed-closed': 'Blocked', 'trial-interrupted': 'Interrupted',
  'trial-failed': 'Failed', 'trial-cancelled': 'Cancelled', 'trial-inconclusive': 'Inconclusive',
};
type View = ReturnType<typeof workbenchView> & { dashboardWorkers?: ReturnType<WorkbenchActions['workerStatus']> };
type Catalog = ReturnType<typeof WorkbenchActions.catalog>;
type BtcDevelopment = ReturnType<typeof readWorkbenchBtcDevelopment>;
type JobState = NonNullable<View['jobs']>[number]['state'];
const jobStatuses: Record<JobState, string> = {
  queued: 'Queued', running: 'Running', 'cancel-requested': 'Cancellation requested',
  succeeded: 'Succeeded', failed: 'Failed', interrupted: 'Interrupted', cancelled: 'Cancelled',
  'interrupted-unreconciled': 'Worker exited · reconciliation pending',
  'worker-on-other-host': 'Worker on another host',
  'worker-liveness-unknown': 'Worker liveness unknown',
};
const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** States whose durable view can still change on its own; the panel polls while any job is in one. */
const MOVING: JobState[] = ['running', 'cancel-requested'];
const canRun = (s: JobState) => s === 'queued';
const canCancel = (s: JobState) => ['queued', 'running', 'cancel-requested', 'failed', 'interrupted'].includes(s);
const canRetry = (s: JobState) => s === 'failed' || s === 'interrupted';

/** POST one typed fixture action. The server checks Host/Origin, bounds the body and runs the fixed jobs CLI. */
async function postAction(body: Record<string, unknown>): Promise<{ ok: boolean; message: string; data?: any }> {
  try {
    const response = await fetch('/api/agents/workbench/actions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...operatorHeaders() }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, message: '', data } : { ok: false, message: String(data.error ?? `Action failed (${response.status})`) };
  } catch { return { ok: false, message: 'The dashboard could not reach the Workbench action endpoint.' }; }
}

export default function AgentWorkbenchPanel() {
  const [workspaces, setWorkspaces] = useState<ReturnType<typeof listNamedWorkspaces> | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [btcDevelopment, setBtcDevelopment] = useState<BtcDevelopment | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    fetch('/api/agents/workbench', { signal: request.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error();
      const { workspaces: list, catalog: hypotheses, btcDevelopment: evidence } = await response.json() as {
        workspaces: ReturnType<typeof listNamedWorkspaces>; catalog?: Catalog; btcDevelopment?: BtcDevelopment;
      };
      if (!request.signal.aborted) {
        setWorkspaces(list); setCatalog(hypotheses ?? null); setBtcDevelopment(evidence ?? null);
        setName(current => list.some(item => item.name === current) ? current : list[0]?.name ?? '');
      }
    }).catch(() => { if (!request.signal.aborted) setError('This dashboard could not load the Workbench workspace list.'); });
    return () => request.abort();
  }, [revision]);

  return <section className="panel agent-workbench-view" aria-labelledby="agent-workbench-title">
    <div className="row"><h3 id="agent-workbench-title">Agent Workbench</h3>
      <button onClick={() => refresh(current => current + 1)}>Refresh Workbench</button></div>
    {btcDevelopment && <BtcDevelopmentResults view={btcDevelopment}/>}
    <h4>Fixture workspaces</h4>
    <p className="hint">Synthetic jobs exercise the research and review workflow.</p>
    {error ? <p className="red" role="alert">{error}</p> : !workspaces ? <p role="status">Loading saved workspaces…</p> : workspaces.length === 0
      ? <><p>No saved Workbench workspaces yet. Finished fixture runs will appear here.</p>
        <CreateWorkspace onCreated={created => { setName(created); refresh(current => current + 1); }}/></>
      : <>
        <label className="agent-workbench-picker">Fixture workspace<select value={name} onChange={event => setName(event.target.value)}>
          {workspaces.map(workspace => <option key={workspace.name} value={workspace.name}>{workspace.name}</option>)}
        </select></label>
        <details className="agent-workbench-new"><summary>New fixture workspace</summary>
          <CreateWorkspace onCreated={created => { setName(created); refresh(current => current + 1); }}/></details>
        {name && <WorkbenchRuns key={`${name}:${revision}`} name={name} catalog={catalog}/>}
      </>}
  </section>;
}

const checks: Record<string, string> = {
  'simulation-failed': 'Simulation failed', 'insufficient-sample': 'Insufficient sample', 'cash-floor': 'Below cash excess floor',
  'matched-floor': 'Below matched exposure floor', 'drawdown-limit': 'Drawdown limit', 'effect-below-floor': 'Confidence interval below floor',
  'interval-overlaps-floor': 'Confidence interval overlaps floor', 'frozen-gate': 'Frozen criteria unmet',
  'criteria-cleared': 'Criteria cleared',
};

type ProviderReview = ReturnType<typeof import('../../scripts/workbench-btc-role-dispatch').readVerifiedBtcDevelopmentProviderReview>;
type DevelopmentReview = ReturnType<typeof readBtcDevelopmentReview> | ProviderReview | { status: 'invalid'; method: BtcReviewMethod };
const reviewLabels = { deterministic: 'Deterministic review', imported: 'Imported responses', provider: 'Budgeted provider review' } satisfies Record<BtcReviewMethod, string>;

function BtcDevelopmentReviews({ trialId, reportSha256 }: { trialId: string; reportSha256: string }) {
  const [open, setOpen] = useState(false);
  const [reviews, setReviews] = useState<DevelopmentReview[] | 'unavailable' | null>(null);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController(), query = new URLSearchParams({ trialId, reportSha256 });
    void fetch(`/api/agents/workbench/development-review?${query}`, { signal: request.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Could not read role reviews');
      const body: { reviews: DevelopmentReview[] } = await response.json();
      if (!request.signal.aborted) setReviews(body.reviews);
    }).catch(() => { if (!request.signal.aborted) setReviews('unavailable'); });
    return () => request.abort();
  }, [open, trialId, reportSha256]);
  return <details onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) setReviews(null);
  }}>
    <summary>Researcher and reviewer receipts</summary>
    {open && (reviews === null ? <p role="status">Checking review receipts…</p> :
      reviews === 'unavailable' ? <p role="status">Review receipts are unavailable.</p> :
        reviews.map(review => <section key={review.method} aria-label={reviewLabels[review.method]}>
          <h5>{reviewLabels[review.method]}</h5>
          {review.status !== 'verified' ? <p>{review.status === 'missing' ? 'No receipt recorded.' :
            review.status === 'provider-evidence-missing' ? 'Archived dispatch inputs are unavailable.' : 'Receipt verification failed.'}</p> :
            <>
              <p>{review.researcherClaims} Researcher claims · {review.reviewerClaims} Reviewer claims verified against the sealed trial.</p>
              {'estimatedCostMicros' in review && <p>Archived dispatch verified · Estimated spend USD {(Number(review.estimatedCostMicros) / 1_000_000).toFixed(6)} · Billing unverified</p>}
              <ul>{review.decisions.map(row => <li key={`${row.candidate}:${row.costBps}`}>
                {row.candidate} · {row.costBps} bps · {checks[row.reason] ?? row.reason}
              </li>)}</ul>
              <p className="hint">Receipt SHA-256 <code>{review.receiptSha256}</code></p>
            </>}
        </section>))}
  </details>;
}

function BtcDevelopmentResults({ view }: { view: BtcDevelopment }) {
  const signed = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: 'exceptZero' });
  const unsigned = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const pct = (value: string | null, capital: number, formatter: Intl.NumberFormat) => value === null ? 'Unavailable' : formatter.format(Number(value) / capital);
  return <section aria-labelledby="workbench-btc-development">
    <h4 id="workbench-btc-development">BTC development evidence</h4>
    <p className="hint">Lighter BTC perpetual · Historical simulation · Research only</p>
    {!view.registryAvailable ? <p role="status">The research registry is unavailable.</p> : !view.entries.length && <p>No sealed Lighter BTC development trials yet.</p>}
    {view.entries.map((entry, index) => {
      if (entry.status === 'invalid') return <p key={entry.trialId} role="status">A sealed trial could not be verified. <code>{entry.trialId}</code></p>;
      const outcome = entry.outcome === 'parked' ? 'Parked' : 'Historical criteria cleared';
      if (entry.status === 'unpublished') return <p key={entry.trialId}>{outcome} · Sealed report awaiting import. <code>{entry.trialId}</code></p>;
      const facts = entry.facts;
      return <details key={entry.trialId} open={index === 0}>
        <summary><strong>{outcome}</strong> · {date(facts.fromMs)} to {date(facts.toMs)} UTC, end exclusive</summary>
        <p className="hint">Sealed {entry.sealedAt} · Minimum excess {(facts.minimumExcessBps / 100).toFixed(2)}% · Drawdown limit {(facts.maximumDrawdownBps / 100).toFixed(2)}%</p>
        <div className="table-scroll" role="region" aria-label="Stage A cost scenarios" tabIndex={0}>
          <table><caption>Candidate results by one-way cost</caption><thead><tr>
            <th scope="col">Candidate</th><th scope="col">Cost</th><th scope="col">Closed trades</th><th scope="col">Vs cash</th>
            <th scope="col">Vs matched exposure</th><th scope="col">Drawdown</th><th scope="col">Criteria</th>
          </tr></thead><tbody>{facts.candidates.flatMap(candidate => candidate.scenarios.map(scenario => <tr key={`${candidate.rule}:${scenario.cost}`}>
            <th scope="row">{candidate.rule}</th><td>{scenario.cost} bps{scenario.cost === 2 ? ' · Diagnostic' : ''}</td><td>{scenario.closedCycles}</td>
            <td>{pct(scenario.excessCashMicros, facts.capitalMicros, signed)}</td><td>{pct(scenario.excessMatchedMicros, facts.capitalMicros, signed)}</td>
            <td>{pct(scenario.drawdownMicros, facts.capitalMicros, unsigned)}</td>
            <td>{scenario.passed ? 'Cleared' : scenario.checks.map(key => checks[key] ?? 'Frozen criteria unmet').join(' · ')}</td>
          </tr>))}</tbody></table>
        </div>
        <p className="hint">Trial <code>{entry.trialId}</code>Report SHA-256 <code>{entry.reportSha256}</code></p>
        <BtcDevelopmentReviews key={entry.reportSha256} trialId={entry.trialId} reportSha256={entry.reportSha256}/>
      </details>;
    })}
    {view.hasMore && <p className="hint">Showing the 20 most recent sealed development trials.</p>}
  </section>;
}

function CreateWorkspace({ onCreated }: { onCreated: (name: string) => void }) {
  const [workspace, setWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const valid = NAME.test(workspace);
  return <form className="agent-workbench-form" onSubmit={async event => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true); setMessage('');
    const result = await postAction({ action: 'create-workspace', workspace });
    setBusy(false);
    if (result.ok) onCreated(workspace); else setMessage(result.message);
  }}>
    <label>New workspace name<input value={workspace} maxLength={48} pattern="[a-z0-9][a-z0-9\-]{0,47}" autoComplete="off" spellCheck={false}
      aria-describedby="workbench-name-hint" onChange={event => setWorkspace(event.target.value.trim())}/></label>
    <span id="workbench-name-hint" className="hint">Lowercase letters, digits and hyphens; a new fixture folder under data/lab.</span>
    <button type="submit" disabled={!valid || busy}>Create workspace</button>
    {message && <p className="red" role="alert">{message}</p>}
  </form>;
}

function WorkbenchRuns({ name, catalog }: { name: string; catalog: Catalog | null }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const alive = useRef(true);
  // Re-arm on mount (React StrictMode mounts, unmounts and mounts again in development).
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Responses can arrive out of order (a slow poll after an action's refresh): apply only the newest.
  const sequence = useRef(0), applied = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++sequence.current;
    try {
      const response = await fetch(`/api/agents/workbench?${new URLSearchParams({ workspace: name })}`, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error();
      const next = await response.json() as View;
      if (signal?.aborted || !alive.current || ticket < applied.current) return;
      applied.current = ticket; setView(next); setError('');
    } catch {
      if (signal?.aborted || !alive.current || ticket < applied.current) return;
      applied.current = ticket;
      setError('This fixture workspace could not be opened.');
    }
  }, [name]);
  useEffect(() => { const request = new AbortController(); void load(request.signal); return () => request.abort(); }, [load]);
  // Poll the durable view while a job can still change by itself or a dashboard worker runs.
  const moving = !!view && ((view.jobs ?? []).some(job => MOVING.includes(job.state)) || (view.dashboardWorkers?.active.length ?? 0) > 0);
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => { void load(); }, 2000);
    return () => clearInterval(timer);
  }, [moving, load]);

  const act = async (key: string, body: Record<string, unknown>, success: (data: any) => string) => {
    if (busy) return;
    setBusy(key); setNotice(null);
    const result = await postAction({ ...body, workspace: name });
    if (!alive.current) return;
    setBusy('');
    setNotice(result.ok ? { ok: true, text: success(result.data) } : { ok: false, text: result.message });
    await load();
  };

  if (error && !view) return <p className="red" role="alert">{error}</p>;
  if (!view) return <p role="status">Loading saved runs…</p>;
  const workers = new Set(view.dashboardWorkers?.active.map(w => w.jobId) ?? []);
  const workerNotes = (view.jobs ?? []).flatMap(job => {
    if (job.state !== 'queued' || workers.has(job.jobId)) return [];
    const failure = view.dashboardWorkers?.recent.find(worker => worker.jobId === job.jobId)?.error;
    return failure ? [{ job, failure }] : [];
  });
  return <div>
      <SubmitJob catalog={catalog} busy={!!busy} onSubmit={body => act('submit', { action: 'submit', ...body },
        data => data.deduplicated ? `Already submitted: ${data.job?.runName} is ${data.job?.state}.` : `Submitted ${data.job?.runName}; it is queued.`)}/>
      <div className="row agent-workbench-actions">
        <h4>Synthetic jobs</h4>
        <button type="button" disabled={!!busy} onClick={() => act('reconcile', { action: 'reconcile' }, data =>
          `Reconciled: ${data.succeeded.length} succeeded, ${data.interrupted.length} interrupted, ${data.cancelled.length} cancelled, ${data.pending.length} pending, ${data.unknownLiveness.length} unknown workers, ${data.errors} errors.`)}>Reconcile jobs</button>
        <button type="button" onClick={() => { void load(); }}>Refresh status</button>
      </div>
      <p className="hint" role="status" aria-live="polite">{busy ? 'Working…' : notice ? notice.text : moving ? 'Updating while a job is running…' : ''}</p>
      {notice && !notice.ok && <p className="red" role="alert">{notice.text}</p>}
      {view.jobs === null ? <p className="red" role="alert">The job store could not be verified.</p>
        : view.jobs?.length ? <ul aria-label="Synthetic jobs">{view.jobs.map(job =>
          <li key={job.jobId}><strong>{job.runName}</strong> · {jobStatuses[job.state]} · Attempt {job.attempt}
            <code>{job.jobId}</code>
            <span className="agent-workbench-job-actions">
              {canRun(job.state) && <button type="button" disabled={!!busy || workers.has(job.jobId)} aria-label={`Run ${job.runName}`}
                onClick={() => act(`run:${job.jobId}`, { action: 'run', jobId: job.jobId }, () => `Worker started for ${job.runName}; status updates as the job progresses.`)}>Run</button>}
              {canCancel(job.state) && <button type="button" disabled={!!busy} aria-label={`Cancel ${job.runName}`}
                onClick={() => act(`cancel:${job.jobId}`, { action: 'cancel', jobId: job.jobId }, data => {
                  if (data.job?.state === 'succeeded') return `${job.runName} completed before it could be cancelled.`;
                  if (data.job?.state === 'cancelled') return `Cancelled ${job.runName}.`;
                  return `Cancellation requested for ${job.runName}. Check the current job status.`;
                })}>Cancel</button>}
              {canRetry(job.state) && <button type="button" disabled={!!busy} aria-label={`Retry ${job.runName}`}
                onClick={() => act(`retry:${job.jobId}`, { action: 'retry', jobId: job.jobId }, () => `Queued ${job.runName} again (same run and trial).`)}>Retry</button>}
            </span></li>,
        )}</ul> : <p>No submitted jobs in this workspace.</p>}
      {error && <p className="red" role="alert">{error} Showing the last loaded view.</p>}
      {workerNotes.map(({ job, failure }) => <p key={job.jobId} className="red" role="alert">
        Last dashboard worker note: {job.runName}: {failure}. The job is still queued. Fix the cause and press Run again.
      </p>)}
      {view.runs.length ? <p className="hint">{view.workspace} · {view.runs.length} {view.runs.length === 1 ? 'run' : 'runs'}{view.hasMore && ' shown'}</p>
        : <p>This workspace has no saved runs yet.</p>}
      {view.runs.map((run, index) => <details key={run.runId} open={index === 0}>
        <summary>{run.name} · {statuses[run.status] ?? run.status}{run.workerLeaseRecorded && ' · Lease recorded'}</summary>
        <p>{run.hypothesis} · <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time></p>
        <ul>{stages.map(stage => {
          const artifact = run.artifacts.find(item => item.kind === stage.artifact);
          const receipt = run.roleEvidence?.find(item => item.role === stage.role);
          return <li key={stage.artifact}><strong>{stage.title}</strong>{artifact ? <><span> · Artifact saved</span><code>{artifact.sha256}</code></> : ' · Awaiting artifact'}
            {receipt?.status === 'verified' ? <span title={receipt.sha256}> · {receipt.claims} evidence claims verified</span>
              : receipt?.status === 'invalid' ? <span className="red"> · Evidence receipt invalid</span>
              : receipt ? <span> · Evidence pending</span> : null}</li>;
        })}</ul>
        {run.registry && <p>Trial {run.registry.status}{' '}<code>{run.trialId}</code></p>}
        {run.review && <p>Review · {run.review}</p>}
      </details>)}
    </div>;
}

function SubmitJob({ catalog, busy, onSubmit }: { catalog: Catalog | null; busy: boolean; onSubmit: (body: { run: string; hypothesis: string; seed?: number }) => void }) {
  const [run, setRun] = useState('');
  const [hypothesis, setHypothesis] = useState('');
  const [seed, setSeed] = useState('');
  const options = catalog?.hypotheses ?? [];
  const chosen = hypothesis || options[0]?.name || '';
  const seedValue = seed === '' ? undefined : Number(seed);
  const [min, max] = catalog?.limits.seed ?? [0, 2147483647];
  const valid = NAME.test(run) && !!chosen && (seedValue === undefined || (Number.isSafeInteger(seedValue) && seedValue >= min && seedValue <= max));
  return <form className="agent-workbench-form" aria-label="Submit synthetic job" onSubmit={event => {
    event.preventDefault();
    if (valid && !busy) onSubmit({ run, hypothesis: chosen, ...(seedValue === undefined ? {} : { seed: seedValue }) });
  }}>
    <label>Run name<input value={run} maxLength={48} autoComplete="off" spellCheck={false} onChange={event => setRun(event.target.value.trim())}/></label>
    <label>Synthetic hypothesis<select value={chosen} onChange={event => setHypothesis(event.target.value)}>
      {options.map(option => <option key={option.name} value={option.name}>{option.name}</option>)}</select></label>
    <label>Seed (optional)<input value={seed} inputMode="numeric" maxLength={10} onChange={event => setSeed(event.target.value.replace(/\D/g, ''))}/></label>
    <button type="submit" disabled={!valid || busy}>Submit job</button>
  </form>;
}
