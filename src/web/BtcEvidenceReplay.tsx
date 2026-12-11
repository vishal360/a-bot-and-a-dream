import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { BtcResearchReplay } from '../btc-research-replay';

type Verified = Extract<BtcResearchReplay, { status: 'verified-record' }>;
type Candle = Verified['candles'][number];
type Coverage = Verified['events'][number];
type Exit = Verified['exits'][number];
type Point = { timeMs: number; coverage?: Coverage; exit?: Exit };
type Day = { date: string; fromMs: number; toMs: number; candles: Candle[]; points: Point[] };

const DAY = 86_400_000;
const clock = (time: number) => new Date(time).toISOString().slice(11, 16);
const stamp = (time: number) => new Date(time).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
const count = (value: number) => value.toLocaleString('en-US');
const price = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const statusLabels = {
  'recovery-candidate': 'Recovery candidate', 'endpoints-only': 'Endpoints only', 'missing-endpoint': 'Missing endpoint',
} satisfies Record<Coverage['category'], string>;
const reasonLabels: Record<string, string> = {
  'anchor:no-earlier-receipt': 'No receipt before the anchor', 'anchor:unrooted': 'Anchor has no verified snapshot', 'anchor:stale': 'Stale anchor',
  'decision:no-earlier-receipt': 'No receipt before the decision', 'decision:unrooted': 'Decision has no verified snapshot', 'decision:stale': 'Stale decision',
  'receipt-gap': 'Receipt gap', 'different-snapshot-roots': 'Snapshot changed',
};
const pointLabel = (point: Point) => point.exit ? 'Missing exit' : point.coverage ? statusLabels[point.coverage.category] : '';

function selectDay(replay: Verified, date: string): Day {
  const fromMs = Date.parse(`${date}T00:00:00Z`), toMs = fromMs + DAY;
  const points = new Map<number, Point>();
  for (const coverage of replay.events) if (coverage.timeMs > fromMs && coverage.timeMs <= toMs) points.set(coverage.timeMs, { timeMs: coverage.timeMs, coverage });
  for (const exit of replay.exits) if (exit.timeMs >= fromMs && exit.timeMs < toMs) points.set(exit.timeMs, { ...points.get(exit.timeMs), timeMs: exit.timeMs, exit });
  return { date, fromMs, toMs, candles: replay.candles.filter(candle => candle.timeMs >= fromMs && candle.timeMs < toMs),
    points: [...points.values()].sort((a, b) => a.timeMs - b.timeMs) };
}

function ReplayChart({ day, intervalMs, onPoint }: { day: Day; intervalMs: number; onPoint: (time: number) => void }) {
  const node = useRef<HTMLDivElement>(null);
  const [hoverTimeMs, setHoverTimeMs] = useState<number>();
  const candles = useMemo(() => new Map(day.candles.map(candle => [candle.timeMs, candle])), [day.candles]);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    const host = node.current;
    if (!host) return;
    let alive = true;
    let remove: (() => void) | undefined;
    setState('loading');
    setHoverTimeMs(undefined);
    const points = new Set(day.points.map(point => point.timeMs));
    void import('./vendor/lightweight-charts.mjs').then(({ createChart, CandlestickSeries, ColorType, createSeriesMarkers }) => {
      if (!alive) return;
      const chart = createChart(host, { autoSize: true,
        layout: { background: { type: ColorType.Solid, color: '#111923' }, textColor: '#aab6c6', attributionLogo: true },
        grid: { vertLines: { color: '#24313f' }, horzLines: { color: '#24313f' } },
        timeScale: { timeVisible: true, secondsVisible: false }, handleScroll: { mouseWheel: false, vertTouchDrag: false } });
      remove = () => chart.remove();
      const series = chart.addSeries(CandlestickSeries, { upColor: '#63d6ae', downColor: '#f18a91', wickUpColor: '#63d6ae', wickDownColor: '#f18a91', borderVisible: false });
      const bars = Array.from({ length: DAY / intervalMs }, (_, i) => {
        const timeMs = day.fromMs + i * intervalMs, candle = candles.get(timeMs), time = timeMs / 1000;
        return candle ? { time, open: candle.open, high: candle.high, low: candle.low, close: candle.close } : { time };
      });
      series.setData(bars);
      createSeriesMarkers(series, day.points.filter(point => candles.has(point.timeMs)).map(point => ({
        time: point.timeMs / 1000, position: 'aboveBar', shape: point.exit ? 'arrowDown' : 'circle',
        color: point.exit ? '#f18a91' : point.coverage?.category === 'recovery-candidate' ? '#73c5ed' : '#e7b763',
      })));
      chart.subscribeCrosshairMove(event => setHoverTimeMs(event.time === undefined ? undefined : event.time * 1000));
      chart.subscribeClick(event => { if (event.time !== undefined && points.has(event.time * 1000)) onPoint(event.time * 1000); });
      chart.timeScale().fitContent();
      setState('ready');
    }).catch(() => { if (alive) { remove?.(); remove = undefined; setState('unavailable'); } });
    return () => { alive = false; remove?.(); };
  }, [day, intervalMs, onPoint, candles]);
  const displayed = hoverTimeMs === undefined ? day.candles.at(-1) : candles.get(hoverTimeMs);
  return <figure className="btc-replay-figure">
    <div className="btc-replay-ohlc">{displayed ? <><strong>{clock(displayed.timeMs)} UTC</strong><span>O {price(displayed.open)}</span><span>H {price(displayed.high)}</span><span>L {price(displayed.low)}</span><span>C {price(displayed.close)}</span></>
      : hoverTimeMs !== undefined ? <><strong>{clock(hoverTimeMs)} UTC</strong><span>No retained candle</span></> : <span>No retained candles on this date</span>}</div>
    <div ref={node} className="btc-replay-canvas" role="img" aria-label={`Lighter BTC candle chart for ${day.date} UTC`} data-chart-state={state}/>
    {state !== 'ready' && <p role="status">{state === 'loading' ? 'Loading candle chart…' : 'Chart unavailable. The dated evidence list is available below.'}</p>}
    <figcaption>{count(day.candles.length)} five-minute candles · Lighter BTC perpetual · UTC</figcaption>
  </figure>;
}

function ReplayView({ replay }: { replay: Verified }) {
  const [date, setDate] = useState(replay.days[replay.days.length - 1]);
  const [selection, setSelection] = useState<number | null>(null);
  const day = useMemo(() => selectDay(replay, date), [replay, date]);
  const chosen = day.points.find(point => point.timeMs === selection) ?? day.points[0];
  const recoveryCount = replay.events.filter(event => event.category === 'recovery-candidate').length;
  const holding = replay.holding;
  const daySelectId = useId();
  const decisionList = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = decisionList.current, button = list?.querySelector('button[aria-pressed="true"]');
    if (!list || !button) return;
    const viewport = list.getBoundingClientRect(), row = button.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top + 2;
    if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom + 2;
  }, [day.date, chosen?.timeMs]);
  function openHold() { setDate(new Date(holding.exitMs).toISOString().slice(0, 10)); setSelection(holding.exitMs); }
  return <div className="btc-replay-content">
    <div className="btc-replay-summary" aria-label="Weekly research coverage">
      <div><span>Strict clock coverage</span><strong>{count(replay.officialCovered)} / {count(replay.scheduled)}</strong></div>
      <div><span>Excluded decisions</span><strong>{count(replay.events.length)}</strong></div>
      <div><span>Recovery candidates</span><strong>{count(recoveryCount)}</strong></div>
      <div><span>Missing exits</span><strong>{count(replay.exits.length)}</strong></div>
    </div>
    <div className="btc-replay-controls">
      <label htmlFor={daySelectId}>Replay date (UTC)</label>
      <select id={daySelectId} value={date} onChange={event => { setDate(event.target.value); setSelection(null); }}>{replay.days.map(day => <option key={day}>{day}</option>)}</select>
      <button type="button" onClick={openHold}>Inspect {new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(holding.exitMs)} hold</button>
    </div>
    <ReplayChart day={day} intervalMs={replay.intervalMs} onPoint={setSelection}/>
    <div className="btc-replay-legend" aria-label="Chart markers"><span><i data-kind="exit"/> Missing exit</span><span><i data-kind="candidate"/> Recovery candidate</span><span><i data-kind="missing"/> Other excluded decision</span></div>
    {day.candles.length < DAY / replay.intervalMs && <p role="status">Missing candle buckets are left blank. Decisions without a candle appear in the list below.</p>}
    <div className="btc-replay-inspect">
      <div><h3>Decisions</h3>{day.points.length ? <ul ref={decisionList} aria-label="Excluded decisions and missing exits">{day.points.map(point => <li key={point.timeMs}>
        <button type="button" aria-pressed={chosen?.timeMs === point.timeMs} onClick={() => setSelection(point.timeMs)}>
          <time dateTime={new Date(point.timeMs).toISOString()}>{clock(point.timeMs)} UTC</time><span>{pointLabel(point)}</span>
        </button></li>)}</ul> : <p className="empty-state">No exclusions or missing exits on this date.</p>}</div>
      <div>{chosen ? <section aria-label="Selected replay decision"><h3>{pointLabel(chosen)}</h3><time dateTime={new Date(chosen.timeMs).toISOString()}>{stamp(chosen.timeMs)}</time>
        {chosen.coverage && <dl className="btc-replay-facts"><dt>Original exclusions</dt><dd>{chosen.coverage.reasons.map(reason => reasonLabels[reason] ?? reason).join(' · ')}</dd>
          <dt>Longest receipt gap</dt><dd>{(chosen.coverage.longestGapNs / 1e9).toFixed(3)} s</dd></dl>}
        {chosen.exit && <dl className="btc-replay-facts"><dt>Rebuilt reference</dt><dd>{chosen.exit.reconstructedReference ? 'Available for diagnosis' : 'Unavailable'}</dd>
          <dt>Rebuilt delayed quote</dt><dd>{chosen.exit.delayedOffsetNs === null ? 'Unavailable' : `${(chosen.exit.delayedOffsetNs / 1e6).toFixed(3)} ms after cutoff`}</dd></dl>}
        {chosen.timeMs === holding.exitMs && <section className="btc-replay-holding" aria-label="Holding source comparison"><h4>Holding source comparison</h4>
          <p>{count(holding.exactStates)} of {count(holding.sharedStates)} shared book states matched. {holding.independentSameRoot ? 'Independent tape kept one snapshot root.' : 'Independent snapshot continuity is unverified.'}</p>
          <div className="table-scroll"><table><thead><tr><th scope="col">Tape</th><th scope="col">Receipt gaps</th><th scope="col">Age breaches</th></tr></thead><tbody>
            <tr><th scope="row">Alternate</th><td>{holding.alternate.receiptGaps}</td><td>{holding.alternate.publicationBreaches}</td></tr>
            <tr><th scope="row">Independent</th><td>{holding.independent.receiptGaps}</td><td>{holding.independent.publicationBreaches}</td></tr></tbody></table></div></section>}
      </section> : <p className="muted">Select a date with retained decisions to inspect.</p>}</div>
    </div>
    <details><summary>Evidence digests</summary><dl className="btc-replay-facts">{Object.entries(replay.evidence).map(([name, digest]) => <React.Fragment key={name}><dt>{name}</dt><dd><code>{digest}</code></dd></React.Fragment>)}</dl>
      <a href="/assets/btc-replay-licenses.txt" target="_blank" rel="noopener">Chart licenses</a>
    </details>
  </div>;
}

export default function BtcEvidenceReplay() {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<BtcResearchReplay | 'unavailable' | null>(null);
  useEffect(() => {
    if (!open || result !== null) return;
    const request = new AbortController();
    void fetch('/api/research/btc-replay', { signal: request.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Evidence request failed');
      const data: BtcResearchReplay = await response.json();
      if (!request.signal.aborted) setResult(data);
    }).catch(() => { if (!request.signal.aborted) setResult('unavailable'); });
    return () => request.abort();
  }, [open, result]);
  return <details className="panel btc-evidence-replay" onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) setResult(null);
  }}>
    <summary>BTC evidence replay</summary>
    {open && <><p>Historical prices and recorded exclusions. Execution qualification is pending.</p>
      {result === null ? <p role="status">Loading retained replay evidence…</p> :
        result !== 'unavailable' && result.status === 'verified-record' ? <ReplayView replay={result}/> : <div className="btc-replay-controls">
          <p role="status">{result === 'unavailable' ? 'The replay evidence request failed.' : result.status === 'missing' ?
            'Retained replay evidence is missing from this checkout.' : 'Replay evidence verification failed.'}</p>
          <button type="button" onClick={() => setResult(null)}>Retry verification</button>
        </div>}</>}
  </details>;
}
