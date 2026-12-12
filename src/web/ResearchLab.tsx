import React, { useEffect, useMemo, useRef, useState } from 'react';
import { syntheticBars } from '../domain';
import type { Kline } from '../backtest-klines';
import type { ParamSpec } from '../strategies/types';
import type { ResearchLabRequest, ResearchLabResult } from '../research-lab';
import type { BtcDatasetCatalog } from '../btc-dataset-catalog';
import { isValidFeeBps } from '../fee-rate';
import { LIGHTER_REGULAR_IOC_TIERS, lighterFeeTierLabel } from '../lighter-fee-schedule';
import BtcEvidenceReplay from './BtcEvidenceReplay';
import BtcTradeFlowAudit from './BtcTradeFlowAudit';
import { operatorHeaders } from './operator-session';

type StrategyInfo = { id: string; name: string; description: string; params: ParamSpec; researchOnly?: boolean };
type Dataset = ResearchLabRequest['dataset'];
type Mode = ResearchLabRequest['mode'];
type Job = { evidenceId?: string; id: string; status: 'queued' | 'running' | 'completed' | 'failed' | 'canceled'; progress: number; stage: string; result?: ResearchLabResult; error?: string; createdAt: string };
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const numeric = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = (value: unknown, fallback = 'Not reported'): string => typeof value === 'string' ? value : fallback;
const money = (value: unknown) => numeric(value) === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value as number);
const percent = (value: unknown) => numeric(value) === null ? '—' : `${((value as number) * 100).toFixed(2)}%`;
const display = (value: unknown): string => value === null || value === undefined ? '—' : typeof value === 'number' ? (Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : '—') : typeof value === 'string' || typeof value === 'boolean' ? String(value) : Array.isArray(value) ? value.map(display).join(', ') : Object.entries(object(value)).map(([key, val]) => `${key}: ${display(val)}`).join(' · ');
const active = (job: Job | null) => job?.status === 'queued' || job?.status === 'running';
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(text(object(payload).error, `Request failed (${response.status})`));
  return payload as T;
}

export function parseDataset(raw: unknown): { klines: Kline[]; notes: string } {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 100000) throw new Error('Upload an array containing 2–100,000 candles.');
  const legacy = typeof object(raw[0]).time === 'string';
  const starts = raw.map((row, index) => {
    const item = object(row);
    const start = legacy ? Date.parse(text(item.time, '')) : item.openTime;
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 || start > 8.64e15 || (index > 0 && start <= (legacy ? Date.parse(text(object(raw[index - 1]).time, '')) : Number(object(raw[index - 1]).openTime)))) throw new Error(`Row ${index + 1}: timestamps must be ascending, unique epoch milliseconds (or ISO time in legacy OHLC).`);
    return start;
  });
  const intervals = starts.slice(1).map((time, i) => time - starts[i]).sort((a, b) => a - b);
  const middle = Math.floor(intervals.length / 2);
  const cadence = intervals.length % 2 ? intervals[middle] : Math.round((intervals[middle - 1] + intervals[middle]) / 2);
  let lastClose = -1;
  const klines = raw.map((row, index): Kline => {
    const item = object(row);
    const { open, high, low, close } = item;
    if (![open, high, low, close].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0) || Number(high) < Math.max(Number(open), Number(close), Number(low)) || Number(low) > Math.min(Number(open), Number(close))) throw new Error(`Row ${index + 1}: invalid positive OHLC prices or high/low bounds.`);
    const volume = legacy ? 0 : item.volume;
    const closeTime = legacy ? starts[index] + cadence - 1 : item.closeTime;
    if (legacy && index + 1 < starts.length && Number(closeTime) >= starts[index + 1]) throw new Error(`Row ${index + 1}: median inferred cadence overlaps the next timestamp. Upload explicit openTime/closeTime klines for irregular-duration candles.`);
    if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0) throw new Error(`Row ${index + 1}: volume must be a nonnegative number.`);
    if (typeof closeTime !== 'number' || !Number.isSafeInteger(closeTime) || closeTime < starts[index] || closeTime > 8.64e15 || starts[index] <= lastClose) throw new Error(`Row ${index + 1}: invalid closeTime or overlapping candles.`);
    lastClose = closeTime;
    return { openTime: starts[index], closeTime, open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume };
  });
  return { klines, notes: legacy ? 'Legacy OHLC import. Volume missing, encoded as 0; not observed zero volume. Every close time uses start plus median inferred cadence minus 1 ms; actual candle durations are unknown. Longer timestamp intervals remain explicit gaps, not observed long candles. No intra-candle observations added.' : 'Uploaded numeric epoch-ms klines. Provenance is user-declared, not independently verified. No intra-candle observations added.' };
}

function EquityChart({ values }: { values: unknown[] }) {
  const samples = values.map((value, index) => ({ value: numeric(typeof value === 'number' ? value : object(value).equity ?? object(value).value), index })).filter((sample): sample is { value: number; index: number } => sample.value !== null);
  if (samples.length < 2) return <p className="empty-state">Not enough reported equity samples to draw a curve.</p>;
  let min = Infinity, max = -Infinity;
  for (const sample of samples) { min = Math.min(min, sample.value); max = Math.max(max, sample.value); }
  const range = max - min || 1;
  const points = samples.map(({ value, index }) => `${24 + index / Math.max(1, values.length - 1) * 752},${150 - (value - min) / range * 120}`).join(' ');
  return <figure style={{ margin: '16px 0' }}><svg viewBox="0 0 800 180" role="img" aria-label={`Reported equity: ${money(samples[0].value)} to ${money(samples[samples.length - 1].value)}. Low ${money(min)}, high ${money(max)}.`} style={{ width: '100%', height: 'auto', maxHeight: 260 }}><title>Equity from actual replay samples, not a projected return</title><line x1="24" y1="150" x2="776" y2="150" stroke="currentColor" opacity=".2"/><polyline points={points} fill="none" stroke="var(--accent, #65d4b0)" strokeWidth="2" vectorEffect="non-scaling-stroke"/><text x="24" y="174" fill="currentColor" fontSize="11">First sample</text><text x="776" y="174" fill="currentColor" fontSize="11" textAnchor="end">Last sample</text></svg><figcaption>{samples.length.toLocaleString()} reported samples · range {money(min)}–{money(max)} · historical simulation, not a forecast.</figcaption></figure>;
}

function ScenarioTable({ title, rows }: { title: string; rows: unknown[] }) {
  if (!rows.length) return null;
  const records = rows.map(object);
  const keys = [...new Set(records.flatMap(row => Object.keys(row)))].filter(key => !['trades', 'equity', 'warnings', 'params', 'replay', 'result'].includes(key)).slice(0, 9);
  return <section><h3>{title}</h3><div className="table-scroll"><table className="scenario-table"><thead><tr>{keys.map(key => <th key={key} scope="col">{key.replace(/([A-Z])/g, ' $1')}</th>)}</tr></thead><tbody>{records.map((row, index) => <tr key={index}>{keys.map(key => <td key={key}>{display(row[key])}</td>)}</tr>)}</tbody></table></div></section>;
}

function Results({ value: result }: { value: ResearchLabResult }) {
  const [foldIndex, setFoldIndex] = useState(0);
  const replay = result.baseline ?? result.folds[foldIndex]?.test ?? null;
  const metrics = { ...replay, feesUsd: replay?.diagnostics.costs.feesUsd };
  const trades = replay?.trades ?? [];
  const [selected, setSelected] = useState(0);
  const [page, setPage] = useState(0);
  const trade = trades[selected];
  const warnings = [...result.warnings, ...(replay?.warnings ?? []), ...(replay?.uncertainty.warnings ?? []), ...(replay?.diagnostics.unknowns ?? [])];
  const verdict = { summary: result.demo ? 'Synthetic demonstration · not historical evidence' : result.status === 'insufficient' ? 'Not enough evidence to assess this idea' : result.status === 'rejected' ? 'This screen did not support the idea' : 'Positive historical screen · still not a qualified edge', reason: result.status === 'screen-positive' ? 'The modeled replay was positive under these assumptions. This does not establish independent statistical evidence, executable fills or future profitability.' : result.status === 'insufficient' ? 'Data cadence, missing context, warmup or too few trades prevented a useful conclusion. Inspect the limitations below rather than interpreting missing results as safety.' : 'One or more checks or modeled returns did not pass the screen. Review the data, costs and validation rows before drawing conclusions.' };
  const quality = result.quality;
  const equity = replay?.equity ?? [];
  const folds = result.folds.map(fold => ({ fold: fold.index, trainBars: fold.train.count, trainQualification: fold.train.qualification, testStart: fold.test.start, testEnd: fold.test.end, status: fold.test.status, netPnlUsd: fold.test.netPnl, tradeCount: fold.test.tradeCount, drawdownPct: `${(fold.test.maxDrawdown * 100).toFixed(2)}%`, feesUsd: fold.test.diagnostics.costs.feesUsd }));
  const stresses = result.stress.map(scenario => ({ scenario: scenario.scenario, available: scenario.available, status: scenario.evaluation?.status ?? 'not performed', netPnlUsd: scenario.evaluation?.netPnl, tradeCount: scenario.evaluation?.tradeCount, feesUsd: scenario.evaluation?.diagnostics.costs.feesUsd, reason: scenario.reason ?? '' }));
  const expectancy = replay?.diagnostics.expectancyUsd;
  const uncertainty = replay?.uncertainty;
  return <section className="panel lab-results" aria-label="Research results"><div className="row"><div><span className="eyebrow">Evidence, not approval</span><h2>What this run tells you</h2></div><span>Research only · no deployment</span></div><p><strong>{result.dataset.name}</strong> · {result.dataset.venue} · {result.dataset.symbol} · {result.dataset.product} · {result.strategyId} · {result.mode}</p><details><summary>Frozen run identity & assumptions</summary><p>{result.dataset.declared}</p><p>Parameters: {display(result.params)}</p><p>Dataset hash: <code>{result.datasetHash}</code><br/>Strategy hash: <code>{result.strategyHash}</code><br/>Configuration hash: <code>{result.configHash}</code></p><p>Hashes identify supplied content and code, not data authenticity or untouched holdout status.</p></details><div className="verdict" role="note"><h3>{verdict.summary}</h3><p>{verdict.reason}</p>{result.folds.length > 0 && <label>Inspect held-out fold<select value={foldIndex} onChange={event => { setFoldIndex(Number(event.target.value)); setSelected(0); setPage(0); }}>{result.folds.map((fold, index) => <option key={fold.index} value={index}>Fold {fold.index} · {fold.test.start} → {fold.test.end}</option>)}</select></label>}</div>{Object.keys(quality).length > 0 && <><h3>Dataset quality</h3><div className="quality-grid">{Object.entries(quality).filter(([key]) => key !== 'warnings').map(([key, val]) => <div key={key}><small>{key.replace(/([A-Z])/g, ' $1')}</small><p>{display(val)}</p></div>)}</div></>}<div className="metrics">{[['Net P&L', money(metrics.netPnl)], ['Closed trade records', String(replay?.tradeCount ?? 0)], ['Maximum drawdown', percent(metrics.maxDrawdown)], ['Expectancy / trade', money(expectancy)], ['Modeled fees', money(metrics.feesUsd)], ['Win rate', percent(metrics.winRate)]].map(([label, val]) => <div className="metric" key={label}><small>{label}</small><strong>{val}</strong></div>)}</div><h3>Replay equity</h3><EquityChart values={equity}/>{replay?.equityTruncated && <p>Server returns {equity.length.toLocaleString()} real sampled equity values from {replay.equityCount.toLocaleString()} candles; omitted points are not fabricated.</p>}{uncertainty && <p><strong>Uncertainty:</strong> descriptive only. Independent sample count and confidence interval are not established; dependent trade records cannot support a probability of future success.</p>}{replay && <p>Warmup decisions: {replay.diagnostics.warmupDecisions} · evaluation errors: {replay.diagnostics.evaluationErrors} · exposure approximation: {percent(replay.diagnostics.exposureFraction)} · turnover: {money(replay.diagnostics.turnoverUsd)}</p>}{replay?.tradesTruncated && <p>Showing the first {trades.length.toLocaleString()} of {replay.tradeCount.toLocaleString()} trade records. Metrics use the full replay.</p>}<ScenarioTable title="Walk-forward · frozen parameters, no optimization" rows={folds}/><ScenarioTable title="Stress scenarios · changed assumptions, not predictions" rows={stresses}/>{warnings.length > 0 && <details open><summary>Limitations & warnings ({new Set(warnings).size})</summary><ul>{[...new Set(warnings)].map((warning, i) => <li key={i}>{warning}</li>)}</ul></details>}<section className="trade-inspector"><h3>Trade inspector</h3><p>Recorded simulated fills and original exit reasons. Select a trade to inspect its details.</p>{trades.length === 0 ? <p className="empty-state">No closed trades reported. Zero trades is not evidence of low risk; check warmup, sampling cadence and strategy requirements.</p> : <><div className="table-scroll"><table><thead><tr><th scope="col">Trade</th><th scope="col">Entry → exit</th><th scope="col">Side</th><th scope="col">Net P&L</th><th scope="col">Reason</th></tr></thead><tbody>{trades.slice(page * 25, page * 25 + 25).map((row, index) => { const absolute = page * 25 + index; return <tr key={absolute} aria-selected={selected === absolute}><td><button type="button" aria-pressed={selected === absolute} onClick={() => setSelected(absolute)}>#{absolute + 1}</button></td><td>{text(row.entryTime)}<br/>{text(row.exitTime)}</td><td>{text(row.side)}</td><td>{money(row.pnl)}</td><td>{text(row.reason)}</td></tr>; })}</tbody></table></div><div className="row"><button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous trades</button><span>Page {page + 1} of {Math.ceil(trades.length / 25)}</span><button type="button" disabled={(page + 1) * 25 >= trades.length} onClick={() => setPage(page + 1)}>Next trades</button></div>{trade && <details open><summary>Trade #{selected + 1} details</summary><dl>{Object.entries(trade).map(([key, val]) => <React.Fragment key={key}><dt>{key}</dt><dd>{display(val)}</dd></React.Fragment>)}</dl></details>}</>}</section></section>;
}

function DatasetEvidence() {
  const [catalog, setCatalog] = useState<BtcDatasetCatalog | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    api<BtcDatasetCatalog>('/api/research/datasets').then(data => { if (active) setCatalog(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  const utc = (time: number) => new Date(time).toISOString().replace('T', ' ').replace('.000Z', 'Z');
  return <details className="panel dataset-evidence">
    <summary>BTC dataset evidence</summary>
    <p>Screening data and archive diagnostics for Lighter BTC market 1. Execution qualification is pending.</p>
    {failed ? <p role="status">Dataset evidence is unavailable.</p> : !catalog ? <p role="status">Loading retained evidence…</p> :
      <div className="table-scroll"><table>
        <thead><tr><th scope="col">Dataset and source</th><th scope="col">Observed span (UTC)</th><th scope="col">Coverage</th><th scope="col">Qualification and digest</th></tr></thead>
        <tbody>{catalog.entries.map(row => <tr key={row.evidenceSha256}>
          <th scope="row">{row.title}<br/><small>{row.source} · {row.cadence}</small></th>
          <td>{row.facts ? <>{utc(row.facts.fromMs)}<br/>{utc(row.facts.toMs)}{row.facts.targetFromMs !== undefined && row.facts.targetToMs !== undefined && <><br/>Target {utc(row.facts.targetFromMs)} to {utc(row.facts.targetToMs)}</>}</> : '—'}</td>
          <td>{row.facts && <>{row.facts.gaps} {row.kind === 'screening' ? 'missing buckets' : 'book and stats gaps'}{row.facts.completeHours !== undefined && <><br/>{row.facts.completeHours} complete UTC hour{row.facts.completeHours === 1 ? '' : 's'}<br/>{row.facts.longestRunMinutes} longest continuous minute{row.facts.longestRunMinutes === 1 ? '' : 's'}</>}</>}</td>
          <td>{row.status === 'missing' ? 'Evidence file missing' : row.status === 'invalid' ? 'Evidence verification failed' :
            <>{row.kind === 'screening' ? 'Screening only' : row.facts?.outcome === 'failed' ? 'Probe failed' :
              row.facts?.outcome === 'verified' ? 'Probe verified · Diagnostics only' : 'Archive diagnostics only'}<br/>
              <code title={row.facts?.digest}>{row.facts?.digest.slice(0, 16)}</code></>}</td>
        </tr>)}</tbody>
      </table></div>}
  </details>;
}

export default function ResearchLab() {
  const [strategies, setStrategies] = useState<StrategyInfo[]>([]);
  const [experiments, setExperiments] = useState<Job[]>([]);
  const [strategyId, setStrategyId] = useState('');
  const [params, setParams] = useState<Record<string, number>>({});
  const [klines, setKlines] = useState<Kline[]>([]);
  const [dataset, setDataset] = useState<Dataset>({ name: '', venue: '', symbol: '', product: 'spot', declared: '' });
  const [demo, setDemo] = useState(false);
  const [capital, setCapital] = useState(10000);
  const [notional, setNotional] = useState(1000);
  const [feeBps, setFeeBps] = useState(2);
  const [feeScenario, setFeeScenario] = useState('');
  const [spreadBps, setSpreadBps] = useState(2);
  const [mode, setMode] = useState<Mode>('quick');
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pollError, setPollError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const selection = useRef(0);
  const strategy = strategies.find(item => item.id === strategyId);
  function chooseStrategy(next: StrategyInfo) { setStrategyId(next.id); setParams(Object.fromEntries(next.params.map(param => [param.key, param.default]))); }
  useEffect(() => {
    let alive = true;
    api<{ strategies: StrategyInfo[]; experiments: Job[] }>('/api/research/catalog').then(data => {
      if (!alive) return;
      setStrategies(data.strategies); setExperiments(data.experiments);
      if (data.strategies[0]) chooseStrategy(data.strategies[0]);
    }).catch(reason => { if (alive) setError(reason instanceof Error ? reason.message : 'Cannot load research catalog.'); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!job || !active(job)) return;
    const id = job.id;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await api<Job>(`/api/research/jobs/${encodeURIComponent(id)}`);
        if (stopped) return;
        setJob(next); setPollError('');
        setExperiments(previous => [next, ...previous.filter(item => item.id !== next.id)]);
        if (active(next)) timer = setTimeout(poll, 1200);
      } catch (reason) { if (!stopped) { setPollError(`Connection interrupted; the server job may still be running. ${reason instanceof Error ? reason.message : ''}`); timer = setTimeout(poll, 4000); } }
    };
    timer = setTimeout(poll, 500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [job?.id, job?.status]);
  const dataSummary = useMemo(() => {
    if (!klines.length) return null;
    const intervals = klines.slice(1).map((bar, index) => bar.openTime - klines[index].openTime).sort((a, b) => a - b);
    const cadence = intervals[Math.floor(intervals.length / 2)];
    const gaps = klines.slice(1).filter((bar, index) => bar.openTime > klines[index].closeTime + 1).length;
    return { cadence, gaps, start: new Date(klines[0].openTime).toISOString(), end: new Date(klines[klines.length - 1].closeTime).toISOString() };
  }, [klines]);
  const validParams = strategy?.params.every(spec => Number.isFinite(params[spec.key]) && params[spec.key] >= spec.min && params[spec.key] <= spec.max && (!spec.integer || Number.isInteger(params[spec.key]))) ?? false;
  const validRisk = Number.isFinite(capital) && capital >= 100 && capital <= 1e8 && Number.isFinite(notional) && notional >= 10 && notional <= capital && isValidFeeBps(feeBps) && Number.isFinite(spreadBps) && spreadBps >= 0 && spreadBps <= 100;
  const canRun = klines.length > 0 && !!dataset.venue.trim() && !!dataset.symbol.trim() && validParams && validRisk && !busy && !active(job);
  async function upload(file: File | undefined) {
    if (!file) return;
    setError('');
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('File exceeds the 10 MiB upload limit.');
      const parsed = parseDataset(JSON.parse(await file.text()));
      setKlines(parsed.klines); setDemo(false); setDataset(previous => ({ ...previous, name: file.name, declared: parsed.notes }));
    } catch (reason) { setKlines([]); setError(reason instanceof Error ? reason.message : 'Could not read dataset.'); }
    if (fileRef.current) fileRef.current.value = '';
  }
  function loadDemo() {
    const parsed = parseDataset(syntheticBars('crypto', 720));
    setKlines(parsed.klines); setDemo(true); setDataset({ name: 'Deterministic synthetic demo · 720 hourly candles', venue: 'synthetic', symbol: 'DEMO-BTC', product: 'spot', declared: `SYNTHETIC illustrative prices, not historical market data. ${parsed.notes}` }); setError('');
  }
  async function run() {
    if (!canRun) return;
    setBusy(true); setError('');
    try {
      const next = await api<Job>('/api/research/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', ...operatorHeaders() }, body: JSON.stringify({ klines, dataset, strategyId, params, capital, feeBps, spreadBps, notionalPerOrderUsd: notional, mode, demo }) });
      selection.current++; setJob(next); setExperiments(previous => [next, ...previous.filter(item => item.id !== next.id)]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not start research job.'); }
    finally { setBusy(false); }
  }
  async function resume(id: string) {
    if (!id) { selection.current++; setJob(null); return; }
    const token = ++selection.current;
    setError('');
    try { const next = await api<Job>(`/api/research/jobs/${encodeURIComponent(id)}`); if (selection.current === token) setJob(next); }
    catch (reason) { if (selection.current === token) setError(reason instanceof Error ? reason.message : 'Cannot open experiment.'); }
  }
  async function exportEvidence() {
    if (!job?.evidenceId) return;
    setBusy(true); setError('');
    try {
      const evidence = await api<unknown>(`/api/research/jobs/${job.id}/evidence`);
      const attempts = await api<unknown>(`/api/research/attempts?jobId=${job.id}`);
      const url = URL.createObjectURL(new Blob([JSON.stringify({ evidence, attempts, result: job.result }, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = `research-evidence-${job.id}.json`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Evidence export failed.'); }
    finally { setBusy(false); }
  }
  async function rerun() {
    if (!job?.evidenceId || active(job) || !window.confirm('Run the retained input again under identical engine and strategy identities? This creates a new recorded attempt, not independent evidence.')) return;
    setBusy(true); setError('');
    try {
      const next = await api<Job>(`/api/research/jobs/${job.id}/rerun`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...operatorHeaders() }, body: JSON.stringify({ confirm: 'RERUN RESEARCH' }) });
      selection.current++; setJob(next); setExperiments(previous => [next, ...previous.filter(item => item.id !== next.id)]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Exact rerun unavailable.'); }
    finally { setBusy(false); }
  }
  async function cancel() {
    if (!job || !active(job)) return;
    setBusy(true);
    try { const next = await api<Job>(`/api/research/jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...operatorHeaders() }, body: '{}' }); if (next.id) setJob(next); else await resume(job.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Cancellation failed.'); }
    finally { setBusy(false); }
  }
  const modeLabel = mode === 'quick' ? 'Quick screen' : mode === 'walk-forward' ? 'Walk-forward' : 'Cost stress';
  return <div className="research-layout">
    <header className="panel research-header"><div className="research-title"><h1>Research Lab</h1><span className="badge">Research only</span></div><p>Historical candles can screen an idea, not qualify it for trading. Runs never promote, deploy or place orders.</p><div className="research-history"><label htmlFor="research-history">Prior experiments</label><select id="research-history" value={job?.id ?? ''} onChange={event => void resume(event.target.value)}><option value="">Start a new experiment</option>{experiments.map(item => <option value={item.id} key={item.id}>{item.createdAt} · {item.status} · {item.id.slice(0, 10)}</option>)}</select></div><dl className="research-state" aria-label="Current experiment"><div><dt>Data</dt><dd>{klines.length ? `${klines.length.toLocaleString()} candles${demo ? ' · synthetic' : ''}` : 'None loaded'}</dd></div><div><dt>Strategy</dt><dd>{strategy?.name ?? '—'}</dd></div><div><dt>Mode</dt><dd>{modeLabel}</dd></div><div><dt>Job</dt><dd>{job ? job.status : 'Not started'}</dd></div></dl></header>
    <DatasetEvidence/>
    <BtcEvidenceReplay/>
    <BtcTradeFlowAudit/>
    <div className="research-setup">
      <section className="panel research-step"><h2><span className="step-number">01</span> Data</h2><div className="dataset-zone"><label htmlFor="research-upload"><strong>Upload candle JSON</strong></label><p>Kline[] with epoch-ms openTime / closeTime and OHLCV, or legacy OHLC[] with ISO time. Maximum 10 MiB and 100,000 rows. Data stays at its original cadence.</p><input ref={fileRef} id="research-upload" type="file" accept=".json,application/json" disabled={busy || active(job)} onChange={event => void upload(event.target.files?.[0])}/><button type="button" onClick={loadDemo} disabled={busy || active(job)}>Load synthetic demo</button>{!klines.length && <p className="empty-state">No dataset loaded. Upload your candles to enable a research run, or explicitly load the illustrative demo.</p>}</div>{dataSummary && <><div className="quality-grid"><div><small>Dataset</small><p>{dataset.name}</p></div><div><small>Candles</small><p>{klines.length.toLocaleString()}</p></div><div><small>Median cadence</small><p>{(dataSummary.cadence / 1000).toLocaleString()} seconds</p></div><div><small>Explicit time gaps</small><p>{dataSummary.gaps}</p></div><div><small>Start / end (UTC)</small><p>{dataSummary.start}<br/>{dataSummary.end}</p></div><div><small>Volume coverage</small><p>{dataset.declared.includes('Volume missing') ? 'Missing · 0 is a placeholder' : 'Provided · not independently verified'}</p></div></div><p className={demo ? 'amber' : ''}>{dataset.declared}</p><div className="row"><label>Venue / source<input value={dataset.venue} placeholder="e.g. Binance public history" onChange={event => setDataset({ ...dataset, venue: event.target.value })}/></label><label>Symbol<input value={dataset.symbol} placeholder="e.g. BTCUSDT" onChange={event => setDataset({ ...dataset, symbol: event.target.value })}/></label><label>Product<select value={dataset.product} onChange={event => setDataset({ ...dataset, product: event.target.value as Dataset['product'] })}><option value="spot">Spot</option><option value="perpetual">Perpetual</option></select></label></div><p>Venue and symbol are your declarations, not verified provenance. No tick path, trades, depth or intra-minute samples are fabricated. Perpetual candles alone do not supply funding or liquidation evidence.</p></>}</section>
      <section className="panel research-step"><h2><span className="step-number">02</span> Strategy</h2><label htmlFor="research-strategy">Strategy</label><select id="research-strategy" value={strategyId} disabled={loading || !strategies.length} onChange={event => { const next = strategies.find(item => item.id === event.target.value); if (next) chooseStrategy(next); }}><option value="" disabled>{loading ? 'Loading strategy catalog…' : 'Choose a strategy'}</option>{strategies.map(item => <option key={item.id} value={item.id}>{item.name}{item.researchOnly ? ' · research candidate' : ''}</option>)}</select>{strategy && <><p>{strategy.description}</p><div className="row">{strategy.params.map(spec => <label key={spec.key}>{spec.label}<input type="number" min={spec.min} max={spec.max} step={spec.integer ? 1 : 'any'} value={Number.isFinite(params[spec.key]) ? params[spec.key] : ''} onChange={event => setParams(previous => ({ ...previous, [spec.key]: event.target.value === '' ? NaN : Number(event.target.value) }))}/><small>{spec.min}–{spec.max}{spec.integer ? ' · whole number' : ''} · default {spec.default}{/pct/i.test(spec.key) && Number.isFinite(params[spec.key]) ? ` · ${/funding/i.test(spec.key) ? `${params[spec.key]}%` : percent(params[spec.key])} as a human percentage` : ''}</small></label>)}</div></>}{demo && strategyId.startsWith('research-') && <p className="amber">This demo contains hourly candles. Completed-minute research candidates require observed 1–5 second data and will be reported as insufficient; this UI will not invent finer observations.</p>}<p><strong>Warmup matters.</strong> Strategies see completed candles at their actual timestamps, not invented second-by-second prices. A seconds-based window may have too few observations on coarse data; no trades can be a sampling mismatch. Parameters remain frozen across validation folds.</p></section>
      <section className="panel research-step"><h2><span className="step-number">03</span> Risk & costs</h2><div className="row"><label>Starting capital (USD)<input type="number" min="100" max="100000000" step="100" value={Number.isFinite(capital) ? capital : ''} onChange={event => setCapital(event.target.value === '' ? NaN : Number(event.target.value))}/></label><label>Fixed notional per order (USD)<input type="number" min="10" max={capital} step="10" value={Number.isFinite(notional) ? notional : ''} onChange={event => setNotional(event.target.value === '' ? NaN : Number(event.target.value))}/></label><label>Fee per side (bps)<input type="number" min="0" max="100" step="0.01" value={Number.isFinite(feeBps) ? feeBps : ''} onChange={event => { setFeeScenario(''); setFeeBps(event.target.value === '' ? NaN : Number(event.target.value)); }}/></label><label>Lighter taker fee scenario<select value={feeScenario} onChange={event => {
        const tier = LIGHTER_REGULAR_IOC_TIERS.find(item => item.id === event.target.value);
        setFeeScenario(event.target.value);
        if (tier) setFeeBps(tier.takerBps);
      }}><option value="">Custom fee</option>{LIGHTER_REGULAR_IOC_TIERS.map(tier => <option value={tier.id} key={tier.id}>{lighterFeeTierLabel(tier)} · {tier.takerBps} bps</option>)}</select></label><label>Full bid–ask spread (bps)<input type="number" min="0" max="100" step="0.1" value={Number.isFinite(spreadBps) ? spreadBps : ''} onChange={event => setSpreadBps(event.target.value === '' ? NaN : Number(event.target.value))}/></label></div><div className="cost-preview"><strong>Approximate round-trip friction: {money(notional * (2 * feeBps + spreadBps) / 10000)}</strong><p>{Number.isFinite(feeBps) ? (feeBps / 100).toFixed(4) : '—'}% fee each side + {Number.isFinite(spreadBps) ? (spreadBps / 100).toFixed(3) : '—'}% full spread · based on unchanged {money(notional)} notional. Actual exit notional varies with price.</p></div><p>Fixed notional is exposure, not a guaranteed loss budget. No equity-risk sizing, leverage approval, stop-loss guarantee, executable liquidity, margin or liquidation model is implied.</p>{!validRisk && <p role="status">Use capital $100–$100M, order notional $10–capital, fees 0–100 bps to two decimal places and spread 0–100 bps.</p>}</section>
    </div>
    <div className="research-run">
      <section className="panel research-step research-runner"><h2><span className="step-number">04</span> Validation</h2><div className="mode-switch" role="group" aria-label="Validation mode">{([['quick', 'Quick screen'], ['walk-forward', 'Walk-forward'], ['stress', 'Cost stress']] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}</div><p>{mode === 'quick' ? 'One replay on the uploaded range. Useful for inspecting behavior, not a validation claim.' : mode === 'walk-forward' ? 'Chronological held-out folds with your parameters frozen. This validates consistency; it does not optimize or search for winning parameters.' : 'Compare the same strategy under changed cost assumptions. Stress scenarios are sensitivity checks, not forecasts.'}</p>{demo && <p className="amber"><strong>Synthetic demo:</strong> illustrative output only, never evidence of a qualified edge.</p>}<button type="button" className="primary" disabled={!canRun} onClick={() => void run()}>{busy ? 'Submitting…' : 'Run research'}</button>{!klines.length && <p>Upload a dataset or load the synthetic demo first.</p>}{klines.length > 0 && (!dataset.venue.trim() || !dataset.symbol.trim()) && <p>Declare the venue/source and symbol before running.</p>}</section>
      {error && <div className="panel" role="alert"><strong>Needs attention</strong><p>{error}</p>{strategies.length === 0 && !loading && <button type="button" onClick={() => window.location.reload()}>Reload catalog</button>}</div>}
      {job && <section className="panel research-progress" aria-live="polite"><div className="row"><h2>{job.status === 'completed' ? 'Research complete' : job.status === 'canceled' ? 'Research canceled' : job.status === 'failed' ? 'Research failed' : 'Research in progress'}</h2>{active(job) && <button type="button" disabled={busy} onClick={() => void cancel()}>Cancel job</button>}</div><p>{job.stage} · {job.status}</p><progress max="100" value={Math.max(0, Math.min(100, Number.isFinite(job.progress) ? job.progress : 0))} aria-label="Research job progress" style={{ width: '100%' }}/><small>Job {job.id} · {job.createdAt} · work runs on the server; leaving this page does not cancel it.</small>{pollError && <p role="alert">{pollError}</p>}{job.error && <p role="alert">{job.error}</p>}{job.status === 'canceled' && <p>No completed result is implied. Start a new run when ready.</p>}</section>}
      {job && <section className="panel" aria-label="Retained research evidence"><h3>Reproducibility record</h3><p>{job.evidenceId ? 'This run retains the submitted JSON value, normalized candles, assumptions and engine identities. Retention is bounded and refuses new work at capacity; nothing is silently pruned. Keep original source files too.' : 'Legacy run: original inputs were not retained. No exact replay can be claimed.'}</p><p>Cache hits and reruns are recorded submissions, not independent samples or proof of an untouched holdout.</p><div className="row"><button disabled={busy || !job.evidenceId} onClick={() => void exportEvidence()}>Export retained evidence</button><button disabled={busy || active(job) || !job.evidenceId} onClick={() => void rerun()}>Rerun exact retained input</button></div></section>}
    </div>
    {job?.result && <Results key={job.id} value={job.result}/>}<p className="muted">Research discipline: disclose missing data, include costs, inspect failure modes. Uncertainty estimates are sample-dependent and offer no promise of future returns.</p>
  </div>;
}
