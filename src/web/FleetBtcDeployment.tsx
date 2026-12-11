import React, { useEffect, useState } from 'react';
import type { FleetManager } from '../fleet';
import type { readFleetReleaseRecord } from '../fleet-btc-deployment';

type Deployment = ReturnType<FleetManager['status']>['btcDeployment'];
type Release = ReturnType<typeof readFleetReleaseRecord>;
const usd = (value: number | null | undefined) => value == null ? 'Unknown' : value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function ReleaseEvidence() {
  const [record, setRecord] = useState<Release | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/fleet/release-record', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
      .then(async response => {
        if (!response.ok) throw new Error();
        const result: Release = await response.json();
        if (!controller.signal.aborted) setRecord(result);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  if (!record) return <p role="status">{failed ? 'Unknown: release evidence unavailable.' : 'Reading release evidence...'}</p>;
  const selected = record.selected;
  return <>
    <p className="hint">Local release journal at <time dateTime={record.asOf}>{record.asOf}</time>. Reopen to refresh.</p>
    <dl className="fleet-evidence">
      <dt>Recorded selection</dt><dd>{record.state}{record.reason && ': ' + record.reason}</dd>
      <dt>Release ID</dt><dd>{selected?.releaseId ?? 'Unknown'}</dd>
      <dt>Manifest SHA-256</dt><dd>{selected?.manifestSha256 ?? 'Unknown'}</dd>
      <dt>Approval SHA-256</dt><dd>{selected?.approvalSha256 ?? 'Unknown'}</dd>
      <dt>Receipt SHA-256</dt><dd>{record.receiptSha256 ?? 'Unknown'}</dd>
      <dt>Recorded approval expiry</dt><dd>{selected?.expiresAt ?? 'Unknown'}{selected && selected.expiresAt <= record.asOf && ' (expired)'}</dd>
    </dl>
    {selected && selected.releaseId.split('-').includes('fixture') && <p className="amber">Fixture-labelled release record.</p>}
    {selected && <p>Historical signature verified. Current approval and evidence origin (synthetic or operational) are unverified.</p>}
  </>;
}

export default function FleetBtcDeployment({ deployment, stale }: { deployment?: Deployment; stale: boolean }) {
  const [open, setOpen] = useState(false);
  const account = deployment?.account;
  let valuationNote = '';
  if (account?.staleMark) valuationNote = ' (stale mark: ' + account.markTime + ')';
  else if (account?.quantity && account.markedUsd == null) valuationNote = ' (mark unavailable)';
  return <section className="panel fleet-btc-deployment" aria-labelledby="btc-deployment-title">
    <div className="row"><h3 id="btc-deployment-title">BTC deployment</h3><span className="badge paper">{deployment?.state.toUpperCase() ?? 'UNKNOWN'}</span></div>
    <p>{deployment?.state === 'parked' ? 'No qualified forward-paper session.' : 'Qualified session status unknown.'} Fleet bot automation is separate.</p>
    <h4>Shared Paper account &middot; BTC</h4>
    {stale && <p role="status" className="amber">Fleet refresh failed. Account values are from the last successful read.</p>}
    {deployment && account && <p className="hint">Account snapshot: <time dateTime={deployment.asOf}>{deployment.asOf}</time></p>}
    {!account && <p className="hint">Paper account snapshot unavailable.</p>}
    <dl className="fleet-evidence">
      <dt>Net position</dt><dd>{account?.quantity == null ? 'Unknown' : account.quantity + ' BTC'}</dd>
      <dt>Marked exposure</dt><dd>{usd(account?.markedUsd)}{valuationNote}</dd>
      <dt>Reserved notional</dt><dd>{usd(account?.reservedUsd)}</dd>
      <dt>Local protection rule</dt><dd>{account?.protectionStatus ?? 'Unknown'}{account?.protectionTrigger && ' / ' + account.protectionTrigger}{account?.protectionError && ': ' + account.protectionError}</dd>
      <dt>Paper session</dt><dd>{account?.paperEnabled == null ? 'Unknown' : account.paperEnabled ? 'Enabled' : 'Disabled'}</dd>
      <dt>Risk halt</dt><dd>{account?.riskHalted == null ? 'Unknown' : account.riskHalted ? 'Latched' : 'Not latched'}</dd>
    </dl>
    {account?.issues.map((issue, i) => <p className="amber" key={i}>{issue}</p>)}
    <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Deployment evidence</summary>
      {open && <ReleaseEvidence/>}
      <h4>Candidate session evidence</h4>
      <p>Candidate identity and expiry: Unknown. No verified session-to-order binding is available.</p>
      <p>Candidate exposure, funding, fees, turnover, drawdown, missed fills and reconciliation discrepancies: Unknown.</p>
    </details>
  </section>;
}
