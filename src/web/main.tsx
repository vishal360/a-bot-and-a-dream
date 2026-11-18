import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import OperationsConsole from './OperationsConsole';
import FleetConsole from './FleetConsole';
import AgentsConsole from './AgentsConsole';
import CommandCenter from './CommandCenter';
import ResearchLab from './ResearchLab';
import './algory.css';
type State = { bots: import('../domain').Bot[]; halted: boolean; audit: { id: number; time: string; action: string; detail: string }[] };
const pages = ['Command center', 'Trading', 'Research Lab', 'Bot fleet', 'AI agents', 'Portfolio & risk', 'Markets', 'Strategy & trade journal', 'Connections & API', 'System & audit'];
function App() {
  // Preserve the direct manual-paper landing page used by existing operators.
  const [page, setPage] = useState('Trading'), [state, setState] = useState<State | null>(null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [updated, setUpdated] = useState(0);
  useEffect(() => { document.querySelector('main')?.scrollTo({ top: 0 }); }, [page]);
  useEffect(() => {
    let alive = true;
    const refresh = async () => { try { const response = await fetch('/api/state'); if (!response.ok) throw new Error('Control plane unavailable'); const next = await response.json(); if (alive) { setState(next); setUpdated(Date.now()); setError(''); } } catch (e) { if (alive) setError((e as Error).message); } };
    void refresh(); const timer = setInterval(() => void refresh(), 3000); return () => { alive = false; clearInterval(timer); };
  }, []);
  const act = async (action: string, body: unknown) => { setBusy(true); try { const response = await fetch('/api/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const result = await response.json(); if (!response.ok) throw new Error(result.error); const snapshot = await fetch('/api/state'); if (snapshot.ok) setState(await snapshot.json()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return <div className="shell">
    <header className="topbar"><a className="brand" href="#command" onClick={e => { e.preventDefault(); setPage('Command center'); }}><span className="brand-icon">⬡</span><span>ALGORY<span className="brand-sub"> / A BOT AND A DREAM</span></span></a><span className="breadcrumb">// {page.toUpperCase()}</span><div className="row"><span className="badge paper">PAPER ENVIRONMENT</span><span className="badge">LIVE EXECUTION LOCKED</span><button onClick={() => setPage('Research Lab')}>+ NEW CAMPAIGN</button><button className="danger" disabled={busy || !state} onClick={() => { if (confirm('Latch emergency halt for paper exposure increases? Positions remain open; external brokers are not controlled.')) void act('halt', {}); }}>■ EMERGENCY HALT</button></div></header>
    <nav className="command-nav" aria-label="Main navigation">{pages.map(p => <button key={p} className={page === p ? 'active' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)}>{p}</button>)}</nav>
    <main><div className="content"><div className="title"><div><span className="eyebrow">LOCAL QUANTITATIVE CONTROL PLANE</span><h1>{page.toUpperCase()}</h1></div><span className="mono muted">{updated ? `LAST SYNC ${new Date(updated).toLocaleTimeString()}` : 'CONNECTING'}</span></div>
      <div className="banner">PAPER / PUBLIC MARKET DATA — Real-money execution is disabled. Research results are screens, not profit forecasts.</div>
      {error && <div className="error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
      {state?.halted && <div className="error">EMERGENCY HALT LATCHED — new paper exposure blocked; positions remain.<button disabled={busy} onClick={() => { if (prompt('Type RESET to clear the latch. Runners remain paused.') === 'RESET') void act('reset', { confirm: 'RESET' }); }}>Reset halt</button></div>}
      {!state ? <div className="empty-state">CONNECTING TO LOCAL CONTROL PLANE…</div> : <>
        {page === 'Command center' ? <CommandCenter onResearch={() => setPage('Research Lab')}/> : page === 'Research Lab' ? <ResearchLab/> : page === 'Bot fleet' ? <FleetConsole/> : page === 'AI agents' ? <AgentsConsole/> : <OperationsConsole bots={state.bots} section={page}/>}
        {page === 'System & audit' && <section className="panel"><div className="row"><h2>OPERATIONAL EVENT TRAIL</h2><span className="badge">SQLITE / WAL</span></div><p>Recorded commands and health events. Local storage is not tamper-proof against an administrator.</p><div className="table-scroll"><table><thead><tr><th>TIME</th><th>ACTION</th><th>DETAIL</th></tr></thead><tbody>{state.audit.map(a => <tr key={a.id}><td className="mono">{new Date(a.time).toLocaleString()}</td><td className="cyan">{a.action}</td><td>{a.detail}</td></tr>)}</tbody></table></div></section>}
      </>}
      <footer><span>ALGORY // A BOT AND A DREAM</span><span>EVIDENCE BEFORE EXPOSURE · NO GUARANTEED RETURNS</span></footer>
    </div></main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
