import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import OperationsConsole from './OperationsConsole';
import FleetConsole from './FleetConsole';
import AgentsConsole from './AgentsConsole';
import CommandCenter from './CommandCenter';
import ResearchLab from './ResearchLab';
import './algory.css';
import './workspace.css';
import { captureOperatorToken, operatorHeaders, redeemBootstrapCode } from './operator-session';
// Read the launcher's #operator= token before anything renders, so it leaves the address bar immediately.
captureOperatorToken();
type State = { bots: import('../domain').Bot[]; halted: boolean; audit: { id: number; time: string; action: string; detail: string }[] };
const STATE_REFRESH_MS = 3_000;
const STATE_TIMEOUT_MS = 5_000;
async function readState() {
  const response = await fetch('/api/state', { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
  if (!response.ok) throw new Error('Control plane unavailable');
  return await response.json() as State;
}
// Task workspaces; button labels are the exact destination names.
const groups = [
  { id: 'desk', label: 'Desk', pages: ['Trading', 'Markets', 'Command center'] },
  { id: 'research', label: 'Research', pages: ['Research Lab', 'Bot fleet', 'AI agents', 'Strategy & trade journal'] },
  { id: 'operations', label: 'Operations', pages: ['Portfolio & risk', 'Connections & API', 'System & audit'] },
];
const purpose: Record<string, string> = {
  'Markets': 'Public Lighter market board.', 'Command center': 'Research campaigns and recent screen results.',
  'Bot fleet': 'Paper bots, capture replay and the decision journal.', 'AI agents': 'Shadow-mode model proposals and graded outcomes.',
  'Strategy & trade journal': 'Recorded strategy activity and fills.', 'Portfolio & risk': 'Paper accounts, positions, allocation and risk policy.',
  'Connections & API': 'Read-only connections, Lighter settings and ingestion.', 'System & audit': 'Alerts, statistics archives and the event trail.',
};
function App() {
  // Preserve the direct manual-paper landing page used by existing operators.
  const [page, setPage] = useState('Trading'), [state, setState] = useState<State | null>(null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [updated, setUpdated] = useState(0);
  const [syncFailed, setSyncFailed] = useState(false);
  const action = useRef({ pending: false, version: 0 });
  const first = useRef(true);
  const group = groups.find(g => g.pages.includes(page)) ?? groups[0];
  useEffect(() => { if (first.current) { first.current = false; return; } window.scrollTo({ top: 0 }); }, [page]);
  useEffect(() => {
    let alive = true;
    let timer: number;
    const refresh = async () => {
      const { pending, version } = action.current;
      const current = () => alive && version === action.current.version;
      try {
        if (pending) return;
        const next = await readState();
        if (current()) {
          setState(next);
          setUpdated(Date.now());
          setSyncFailed(false);
        }
      } catch {
        if (current()) setSyncFailed(true);
      } finally {
        if (alive) timer = window.setTimeout(refresh, STATE_REFRESH_MS);
      }
    };
    void refresh();
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);
  const act = async (command: string, body: unknown) => {
    if (action.current.pending) return;
    // Any outstanding poll began before this mutation and may contain pre-command state.
    action.current = { pending: true, version: action.current.version + 1 };
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/' + command, { method: 'POST', headers: { 'Content-Type': 'application/json', ...operatorHeaders() }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error((await response.json()).error);
      try {
        setState(await readState());
        setUpdated(Date.now());
        setSyncFailed(false);
      } catch {
        setSyncFailed(true);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      action.current.pending = false;
      setBusy(false);
    }
  };
  return <div className="shell workbench">
    <a className="skip-link" href="#workspace-main">Skip to main content</a>
    <header className="topbar wb-topbar">
      <a className="brand" href="#command" onClick={e => { e.preventDefault(); setPage('Command center'); }}><span className="brand-icon" aria-hidden="true">⬡</span><span>ALGORY<span className="brand-sub"> / A BOT AND A DREAM</span></span></a>
      <span className="breadcrumb">{group.label} / <b>{page}</b></span>
      <div className="wb-status" role="group" aria-label="Environment status">
        <span className="badge paper">PAPER ENVIRONMENT</span>
        <span className="badge lock">LIVE EXECUTION LOCKED</span>
        {state?.halted && <span className="badge halted">HALT LATCHED</span>}
        <span className={`wb-sync${updated && !syncFailed ? ' is-ok' : ''}`} title={updated ? `Last successful sync ${new Date(updated).toLocaleTimeString()}` : undefined}>{syncFailed ? 'SYNC UNAVAILABLE' : updated ? `LAST SYNC ${new Date(updated).toLocaleTimeString()}` : 'CONNECTING'}</span>
      </div>
      <div className="wb-actions"><button onClick={() => setPage('Research Lab')}>+ NEW CAMPAIGN</button><button className="danger" disabled={busy || !state} onClick={() => { if (confirm('Latch emergency halt for paper exposure increases? Positions remain open; external brokers are not controlled.')) void act('halt', {}); }}>■ EMERGENCY HALT</button></div>
    </header>
    <div className="wb-body">
      <nav className="wb-jump" aria-label="Workspace picker"><label htmlFor="wb-jump-select">Go to workspace</label><select id="wb-jump-select" value={page} onChange={e => setPage(e.target.value)}>{groups.map(g => <optgroup key={g.id} label={g.label}>{g.pages.map(p => <option key={p} value={p}>{p}</option>)}</optgroup>)}</select></nav>
      <nav className="command-nav wb-nav" aria-label="Main navigation">{groups.map(g => <div key={g.id} className="wb-group" role="group" aria-labelledby={`wb-group-${g.id}`}>
        <span className="wb-group-label" id={`wb-group-${g.id}`}>{g.label}</span>
        {g.pages.map(p => <button key={p} type="button" className={page === p ? 'active' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)}>{p}</button>)}
      </div>)}</nav>
      <main id="workspace-main" tabIndex={-1}><div className="content"><div className="title"><div><span className="eyebrow">{group.label}</span><h1>{page}</h1>{purpose[page] && <p>{purpose[page]}</p>}</div></div>
      <div className="banner">Paper and public market data only. Real-money execution is disabled; research results are screens, not profit forecasts.</div>
      {error && <div className="error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
      {state?.halted && <div className="error">EMERGENCY HALT LATCHED — new paper exposure blocked; positions remain.<button disabled={busy} onClick={() => { if (prompt('Type RESET to clear the latch. Runners remain paused.') === 'RESET') void act('reset', { confirm: 'RESET' }); }}>Reset halt</button></div>}
      {!state ? <div className="empty-state">CONNECTING TO LOCAL CONTROL PLANE…</div> : <>
        {page === 'Command center' ? <CommandCenter onResearch={() => setPage('Research Lab')}/> : page === 'Research Lab' ? <ResearchLab/> : page === 'Bot fleet' ? <FleetConsole/> : page === 'AI agents' ? <AgentsConsole/> : <OperationsConsole bots={state.bots} section={page}/>}
        {page === 'System & audit' && <section className="panel"><div className="row"><h2>OPERATIONAL EVENT TRAIL</h2><span className="badge">SQLITE / WAL</span></div><p>Recorded commands and health events. Local storage is not tamper-proof against an administrator.</p><div className="table-scroll"><table><thead><tr><th>TIME</th><th>ACTION</th><th>DETAIL</th></tr></thead><tbody>{state.audit.map(a => <tr key={a.id}><td className="mono">{new Date(a.time).toLocaleString()}</td><td className="cyan">{a.action}</td><td>{a.detail}</td></tr>)}</tbody></table></div></section>}
      </>}
      <footer><span>ALGORY // A BOT AND A DREAM</span><span>EVIDENCE BEFORE EXPOSURE · NO GUARANTEED RETURNS</span></footer>
      </div></main>
    </div>
  </div>;
}
// Launcher fallback when the browser dropped the fragment: exchange the one-time ?bootstrap= code before the first render.
void redeemBootstrapCode().catch(() => false).then(() => createRoot(document.getElementById('root')!).render(<App/>));
