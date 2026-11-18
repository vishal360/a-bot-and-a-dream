import React, { useEffect, useState } from 'react';
import type { Paper } from '../paper';
import type { FleetManager } from '../fleet';
import type { ResearchJob } from '../research-jobs';
type PaperState = ReturnType<Paper['status']>;
type FleetState = ReturnType<FleetManager['status']>;
const money = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? 'N/A' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
async function get(path: string) { const response = await fetch('/api/' + path); if (!response.ok) throw new Error(`${path} unavailable`); return response.json(); }
export default function CommandCenter({ onResearch }: { onResearch: () => void }) {
  const [paper, setPaper] = useState<PaperState | null>(null), [fleet, setFleet] = useState<FleetState | null>(null);
  const [jobs, setJobs] = useState<(Omit<ResearchJob, 'result'> & { verdict?: string; netPnl?: number })[]>([]);
  const [health, setHealth] = useState<{ liveTrading: boolean; backup: { retentionBlocked?: boolean; successCount?: number }; vault: { checks: { check: string; state: string; detail: string }[] } } | null>(null);
  const [alerts, setAlerts] = useState<{ outbox?: { pending: number } } | null>(null);
  const [tab, setTab] = useState('STRATEGIES'), [view, setView] = useState('EQUITY'), [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const results = await Promise.allSettled([get('paper/session'), get('fleet'), get('research/catalog'), get('health'), get('alerts')]);
      if (!alive) return;
      if (results[0].status === 'fulfilled') setPaper(results[0].value);
      if (results[1].status === 'fulfilled') setFleet(results[1].value);
      if (results[2].status === 'fulfilled') setJobs(results[2].value.experiments ?? []);
      if (results[3].status === 'fulfilled') setHealth(results[3].value);
      if (results[4].status === 'fulfilled') setAlerts(results[4].value);
      setError(results.some(r => r.status === 'rejected') ? 'Some telemetry is unavailable. Last received values are retained; do not infer current health.' : '');
    };
    void refresh(); const timer = setInterval(() => void refresh(), 5000); return () => { alive = false; clearInterval(timer); };
  }, []);
  const analytics = paper?.analytics;
  const completed = jobs.filter(j => j.status === 'completed'), running = jobs.filter(j => j.status === 'running' || j.status === 'queued');
  const latest = completed[0];
  const [selectedResult, setSelectedResult] = useState<ResearchJob['result']>();
  useEffect(() => { let alive = true; setSelectedResult(undefined); if (latest) get(`research/jobs/${latest.id}`).then(j => { if (alive) setSelectedResult(j.result); }).catch(() => {}); return () => { alive = false; }; }, [latest?.id]);
  const evaluation = selectedResult?.baseline ?? selectedResult?.folds.at(-1)?.test;
  const curve = evaluation?.equity ?? [];
  const values = curve.map(p => p.value), low = Math.min(...values), high = Math.max(...values), span = high - low || 1;
  const points = values.map((v, i) => `${20 + i / Math.max(1, values.length - 1) * 760},${220 - (v - low) / span * 180}`).join(' ');
  const journal = fleet?.journal.slice(0, 16) ?? [];
  return <div className="command-center">
    <div className="row"><div><span className="eyebrow">// RESEARCH OPERATIONS / LOCAL PAPER</span><h2>PORTFOLIO COMMAND</h2></div><button className="primary" onClick={onResearch}>+ NEW CAMPAIGN</button></div>
    <div className="mode-switch" role="group" aria-label="Command center sections">{['STRATEGIES', 'HEALTH', 'INCUBATION'].map(t => <button key={t} aria-pressed={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
    {error && <p role="alert" className="amber">{error}</p>}
    <div className="command-grid">
      <section className="kpi-stack" aria-label="Observed account metrics">
        <div className="panel"><span className="eyebrow">PAPER EQUITY</span><h2 className="green">{money(analytics?.equity)}</h2><small>Local simulation · not venue funds</small></div>
        <div className="panel"><span className="eyebrow">REALIZED P&L</span><h2 className={(analytics?.realized ?? 0) < 0 ? 'red' : 'green'}>{money(analytics?.realized)}</h2><small>Account ledger, not a forecast</small></div>
        <div className="panel"><span className="eyebrow">LATEST SCREEN MAX DD</span><h2>{evaluation ? `${(evaluation.maxDrawdown * 100).toFixed(2)}%` : 'N/A'}</h2><small>Historical screen only</small></div>
        <div className="panel"><span className="eyebrow">SHARPE / CORRELATION</span><h2>N/A / N/A</h2><small>No validated aligned return series</small></div>
      </section>
      <section className="panel equity-stage"><div className="row"><h3>CAMPAIGN TELEMETRY</h3><span className="badge">{running.length ? 'EVALUATING' : 'IDLE'}</span></div>
        <div className="mode-switch" role="group" aria-label="Visualization">{['EQUITY', 'RADAR', 'CLUSTERS'].map(v => <button key={v} aria-pressed={view === v} onClick={() => setView(v)} className={view === v ? 'active' : ''}>{v}</button>)}</div>
        {view === 'EQUITY' && <>{values.length > 1 ? <svg className="chart" viewBox="0 0 800 250" role="img" aria-label="Latest historical screen equity, not live account returns"><defs><linearGradient id="command-equity" x2="0" y2="1"><stop stopColor="#00ff66" stopOpacity=".3"/><stop offset="1" stopColor="#00b4d8" stopOpacity="0"/></linearGradient></defs>{[40,100,160,220].map(y => <line key={y} x1="20" y1={y} x2="780" y2={y} stroke="#26313a"/>)}<polygon points={`20,240 ${points} 780,240`} fill="url(#command-equity)"/><polyline points={points} fill="none" stroke="#00ff66" strokeWidth="2"/></svg> : <div className="empty-state">NO EVALUATED EQUITY SERIES<br/><button onClick={onResearch}>Create your first research campaign</button></div>}<p className="hint">{selectedResult ? `${selectedResult.dataset.name} · ${selectedResult.strategyId} · ${selectedResult.demo ? 'SYNTHETIC DEMO' : 'UNVERIFIED HISTORICAL SCREEN'}` : 'A real experiment is required to draw a curve.'} No projection cone: Monte Carlo analysis is not implemented.</p></>}
        {view === 'RADAR' && <><div className="radar" role="img" aria-label={`${jobs.length} recorded experiments; ${running.length} active workers`}><svg viewBox="0 0 300 300"><circle cx="150" cy="150" r="120" fill="none" stroke="#ff2a2a"/><circle cx="150" cy="150" r="100" fill="none" stroke="#571a20" strokeDasharray="2 7"/><circle cx="150" cy="150" r="75" fill="none" stroke="#00b4d8" strokeDasharray="4 12"/><text x="150" y="145" textAnchor="middle" fill="#fff" fontSize="38">{jobs.length}</text><text x="150" y="175" textAnchor="middle" fill="#9ca8b8" fontSize="10">RECORDED EXPERIMENTS</text><text x="150" y="195" textAnchor="middle" fill="#ff2a2a" fontSize="11">{running.length} ACTIVE / NO GENETIC ENGINE</text></svg></div><p className="hint">Decorative radar rings; counts are real. No invented generations or particle simulations.</p></>}
        {view === 'CLUSTERS' && <><svg className="cluster-map" viewBox="0 0 800 260" role="img" aria-label="Strategy catalog grouped by family, not a simulated correlation map">{(fleet?.strategies ?? []).map((s, i) => { const family = /reversion/.test(s.id) ? 0 : /funding/.test(s.id) ? 2 : 1; const offset = i * 1.618; const x = 140 + family * 250 + Math.cos(offset) * 60, y = 120 + Math.sin(offset) * 65; return <g key={s.id}><title>{s.name} — catalog entry, unqualified</title><circle cx={x} cy={y} r="9" fill={['#00b4d8','#ff2a2a','#f59e0b'][family]}/><text x={x} y={y + 23} textAnchor="middle" fill="#a8b4c4" fontSize="9">{s.id.replace('research-', '').slice(0, 20)}</text></g>; })}{['REVERSION','TREND / BREAKOUT','FUNDING'].map((s,i) => <text key={s} x={140+i*250} y="245" fill="#e7edf4" textAnchor="middle" fontSize="12">{s}</text>)}</svg><p className="hint">Catalog family map. Dot position is illustrative, not learned similarity. {fleet?.strategies.length ?? 0} registered definitions; {completed.length} completed screens.</p></>}
      </section>
      <section className="panel engine-feed"><div className="row"><h3>LIVE ENGINE FEED</h3><span className="badge">JOURNAL</span></div><div className="cli-log" role="log" aria-label="Recorded engine events">{journal.length ? journal.map((e: any) => <p key={e.id}><time>{String(e.time).slice(11,19)}</time> <b className={/reject|pause|halt/.test(e.decision) ? 'red' : /fill|resume/.test(e.decision) ? 'green' : 'cyan'}>{e.decision.toUpperCase()}</b> {e.symbol} // {e.rationale}</p>) : <p className="muted">No recorded engine events. Idle is not a live strategy signal.</p>}</div><h4>PAPER TRADE TAPE</h4>{paper?.fills.length ? paper.fills.slice(0,5).map((f: any) => <div key={f.id} className="row"><span className={f.side === 'buy' ? 'green' : 'red'}>{f.side?.toUpperCase()} {f.symbol}</span><span>{money(f.price)}</span></div>) : <p className="hint">No paper fills received.</p>}</section>
      <section className="panel incubation-table"><div className="row"><h3>{tab === 'HEALTH' ? 'SYSTEM HEALTH' : 'INCUBATION LADDER'}</h3><span className="badge">NO FULL / LIVE QUALIFICATION</span></div>
        {tab === 'HEALTH' ? <div className="table-scroll"><table><thead><tr><th>CHECK</th><th>STATE</th><th>EVIDENCE</th></tr></thead><tbody>{health?.vault.checks.map(c => <tr key={c.check}><td>{c.check}</td><td className={c.state === 'ok' ? 'green' : 'amber'}>{c.state.toUpperCase()}</td><td>{c.detail}</td></tr>)}<tr><td>Critical alert outbox</td><td>{alerts?.outbox?.pending ?? 'N/A'} pending</td><td>Delivery acknowledgment, not operator acknowledgment</td></tr><tr><td>Venue execution</td><td className="red">LOCKED</td><td>No real-money routes enabled</td></tr></tbody></table></div> : <div className="table-scroll"><table><thead><tr><th>BOT / STRATEGY</th><th>MARKET</th><th>TIER</th><th>RISK / STATUS</th></tr></thead><tbody>{fleet?.bots.map(b => <tr key={b.id}><td>{b.name}</td><td>{b.symbol}</td><td><span className="badge proving">PAPER ONLY</span></td><td>{money(b.maxNotionalPerOrder)} cap · {b.status}</td></tr>)}{fleet?.strategies.filter(s => s.researchOnly).map(s => <tr key={s.id}><td>{s.name}</td><td>Dataset-selected</td><td><span className="badge incubation">INCUBATION</span></td><td>0 live allocation · research only</td></tr>)}</tbody></table></div>}
      </section>
      <aside className="panel coach-brief"><span className="eyebrow">COACH BRIEF / RULE-BASED</span><h3>READ THE EVIDENCE</h3><p>{running.length ? 'An isolated research worker is evaluating your frozen rules. Trading controls remain independent.' : completed.length ? `${completed.length} screens recorded. A positive screen is a hypothesis, not qualification.` : 'Start with a real dataset and one falsifiable strategy hypothesis. Synthetic data is a teaching tool only.'}</p><p>{health?.backup.retentionBlocked ? 'Backup retention is blocked to preserve the sole local copy. Verify independent remote durability and capacity.' : 'Review data gaps, costs, out-of-sample windows and protection before discussing deployment.'}</p><p>Missing authenticated reconciliation, venue-native protection and validated economics remain release gates. No AI performance promises.</p><button onClick={onResearch}>OPEN RESEARCH LAB →</button></aside>
    </div>
  </div>;
}
