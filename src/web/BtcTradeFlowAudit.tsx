import React, { useEffect, useId, useState } from 'react';
import type { BtcTradeFlowEvidence } from '../btc-trade-flow-evidence';

type Verified = Extract<BtcTradeFlowEvidence, { status: 'verified-record' }>;
type Path = Verified['days'][number]['paths'][number];
const labels: Record<Path['candidateStatus'], string> = {
  complete: 'Full size closed', 'partial-closed': 'Partial entry closed', 'partial-cycle': 'Inventory remained open',
  'entry-unverified': 'Entry unverified', 'entry-no-fill': 'Entry had no fill', 'entry-below-model-minimum': 'Entry below modeled minimum',
  'exit-unverified': 'Exit unverified', 'exit-below-model-minimum': 'Exit below modeled minimum', 'exit-outside-archive': 'Exit outside archive',
  'holding-root-broken': 'Book continuity broke', 'filter-rejected': 'Filter rejected signal', 'occupied-at-cutoff': 'Position already open',
  'unresolved-earlier-intent': 'Earlier intent unresolved', 'trade-input-unknown': 'Trade input unknown',
};
const blockers: Record<Verified['blockers'][number], string> = {
  'insufficient-contiguous-development-days': 'Too few contiguous sampled days',
  'insufficient-cycle-ceiling': 'Too few full-size cycles within the cost cap',
  'unresolved-causal-intents': 'Unresolved intents or inventory',
  'account-settlement-unverified': 'Account settlement unverified',
  'representative-history-unverified': 'Representative execution history unverified',
};
const disposition: Record<Path['disposition'], string> = { kept: 'Kept', removed: 'Removed', 'trade-input-missing': 'Trade input unknown' };
const time = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const quantity = (atoms: number | null) => atoms === null ? 'Unknown' : `${(atoms / 100_000).toFixed(5)} BTC`;
const count = (value: number) => value.toLocaleString('en-US');

function Audit({ evidence }: { evidence: Verified }) {
  const [dayIndex, setDayIndex] = useState(0);
  const [pathIndex, setPathIndex] = useState(0);
  const day = evidence.days[dayIndex], path = day.paths[pathIndex];
  const dayId = useId(), signalId = useId();
  return <div className="btc-replay-content">
    <div className="btc-replay-summary" aria-label="Pre-score evidence">
      <div><span>Audit decision</span><strong>Parked before scoring</strong></div>
      <div><span>Original price signals</span><strong>{count(evidence.priceSignals)} / {count(evidence.scheduledDecisions)} cutoffs</strong></div>
      <div><span>Contiguous dates / planning floor</span><strong>{evidence.longest} / {evidence.minimum.days} days</strong></div>
      <div><span>Isolated paths closed</span><strong>{evidence.fullPaths} full · {evidence.partialClosed} partial</strong></div>
    </div>
    <div className="table-scroll"><table aria-label="Policy comparison at modeled costs">
      <thead><tr><th scope="col">Policy</th><th scope="col">Full-size closes</th><th scope="col">Upper bound</th><th scope="col">Planning floor</th></tr></thead>
      <tbody>{([['Trade-flow filter', evidence.candidate], ['Price-only control', evidence.control]] as const).map(([label, lane]) =>
        <tr key={label}><th scope="row">{label}</th><td>{lane.closed}</td><td>{lane.ceiling}</td><td>{evidence.minimum.cycles}</td></tr>)}</tbody>
    </table></div>
    <p>The comparison counts nonoverlapping full-size cycles within the study’s cost cap. The upper bound selects eligible paths with hindsight. {evidence.residualExits} modeled partial exits left inventory open.</p>
    <ul aria-label="Admission blockers">{evidence.blockers.map(reason => <li key={reason}>{blockers[reason]}</li>)}</ul>
    <div className="btc-trade-flow-selectors">
      <div>
        <label htmlFor={dayId}>Sample date (UTC)</label>
        <select id={dayId} value={dayIndex} onChange={event => { setDayIndex(Number(event.target.value)); setPathIndex(0); }}>
          {evidence.days.map((row, index) => <option key={row.date} value={index}>{row.date}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={signalId}>Price signal (UTC)</label>
        <select id={signalId} disabled={!day.paths.length} value={pathIndex} onChange={event => setPathIndex(Number(event.target.value))}>
          {day.paths.map((row, index) => <option key={row.timeMs} value={index}>{time(row.timeMs)} · {labels[row.status]}</option>)}
        </select>
      </div>
    </div>
    {path ? <section aria-label="Selected feasibility signal">
      <dl className="btc-replay-facts">
        <dt>Planned exit (UTC)</dt><dd><time dateTime={new Date(path.exitMs).toISOString()}>{new Date(path.exitMs).toISOString().slice(0, 16).replace('T', ' ')}</time></dd>
        <dt>Trade-flow filter</dt><dd>{disposition[path.disposition]}</dd>
        <dt>Candidate decision</dt><dd>{labels[path.candidateStatus]}</dd>
        <dt>Price-control decision</dt><dd>{labels[path.controlStatus]}</dd>
        <dt>Isolated modeled entry</dt><dd>{quantity(path.entryAtoms)}</dd>
        <dt>Isolated modeled exit</dt><dd>{quantity(path.exitAtoms)}</dd>
        <dt>Modeled public funding</dt><dd>{path.fundingMicros === null ? 'Unknown' : `${(path.fundingMicros / 1_000_000).toFixed(6)} USDC`}</dd>
      </dl>
    </section> : <p>No price signal was recorded for this date.</p>}
    <details><summary>Audit evidence digests</summary><dl className="btc-replay-facts">
      <dt>Replay receipt</dt><dd><code>{evidence.evidence.audit}</code></dd>
      <dt>Public funding witness</dt><dd><code>{evidence.evidence.funding}</code></dd>
    </dl></details>
  </div>;
}

export default function BtcTradeFlowAudit() {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<BtcTradeFlowEvidence | 'unavailable' | null>(null);
  useEffect(() => {
    if (!open || result !== null) return;
    const controller = new AbortController();
    void fetch('/api/research/btc-trade-flow', { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Trade-flow evidence request failed');
      const payload: BtcTradeFlowEvidence = await response.json();
      if (!controller.signal.aborted) setResult(payload);
    }).catch(() => { if (!controller.signal.aborted) setResult('unavailable'); });
    return () => controller.abort();
  }, [open, result]);
  return <details className="panel btc-trade-flow-audit" onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) setResult(null);
  }}><summary>BTC trade-flow feasibility</summary>
    {open && <><p>Historical Lighter BTC development audit with modeled Standard IOC fills.</p>
      {result === null ? <p role="status">Verifying trade-flow evidence…</p> :
        result !== 'unavailable' && result.status === 'verified-record' ? <Audit evidence={result}/> : <div className="btc-replay-controls">
          <p role="status">{result === 'unavailable' ? 'The trade-flow evidence request failed.' : result.status === 'missing' ?
            'Retained trade-flow evidence is missing from this checkout.' : 'Trade-flow evidence verification failed.'}</p>
          <button type="button" onClick={() => setResult(null)}>Retry verification</button>
        </div>}</>}
  </details>;
}
