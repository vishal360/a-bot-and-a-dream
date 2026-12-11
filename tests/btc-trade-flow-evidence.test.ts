import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBtcTradeFlowEvidence } from '../src/btc-trade-flow-evidence';

const date = '2026-06-01', start = Date.parse(date + 'T00:00:00Z');
const authority = { developmentOnly: true, strategyScored: false, ordersAuthorized: false };
function fixture() {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-trade-flow-'));
  const leg = (ms: number, filledAtoms: string, status = 'filled') => ({
    filledAtoms, status, receiptNs: ((BigInt(ms) + 700n) * 1_000_000n).toString(),
  });
  const path = (minute: number, status: string, disposition: string, entry: string, exit: string) => {
    const at = start + minute * 60_000, close = at + 1_800_000;
    return { decisionUs: at * 1000, exitUs: close * 1000, status, filterDisposition: disposition,
      buy: leg(at, entry, entry === '1500' ? 'filled' : 'partial'), sell: leg(close, exit, status === 'partial-cycle' ? 'partial' : 'filled'),
      bothWithinBaseCost: status === 'complete' };
  };
  const paths = [
    path(5, 'complete', 'kept', '1500', '1500'), path(40, 'partial-closed', 'kept', '101', '101'),
    path(85, 'partial-cycle', 'kept', '1500', '400'), path(120, 'complete', 'removed', '1500', '1500'),
  ];
  const decisions = paths.map(item => ({ decisionUs: item.decisionUs, status: item.status }));
  const audit = {
    schema: 'algory-lighter-trade-flow-admission-audit-v1', marketId: 1, authority: { ...authority, admissionAuthorized: false },
    decision: { scheduledDates: 1, priceSignals: 4, largestContiguousDateBlock: 1, resultCounts: { complete: 2, 'partial-closed': 1, 'partial-cycle': 1 },
      disposition: 'park-before-scoring', blockers: ['insufficient-contiguous-development-days', 'insufficient-cycle-ceiling', 'unresolved-causal-intents',
        'account-settlement-unverified', 'representative-history-unverified'],
      lanes: { candidate: { isolatedCostBoundedPairs: 1, nonoverlapUpperBound: 1 }, priceControl: { isolatedCostBoundedPairs: 2, nonoverlapUpperBound: 2 } },
      planningFloors: { minimumCompleteDailyBlocks: 90, minimumClosedCyclesPerLane: 25 } },
    days: { [date]: { paths, decisionCounts: { kept: 3, removed: 1, 'price-signal-absent': 283 },
      candidate: { decisions: [...decisions.slice(0, 3), { ...decisions[3], status: 'filter-rejected' }] },
      priceControl: { decisions: [...decisions.slice(0, 3), { ...decisions[3], status: 'unresolved-earlier-intent' }] } } },
  };
  const funding = {
    schema: 'algory-lighter-btc-modeled-holding-funding-v1', marketId: 1, rawIocSha256: '', maximumPositionBtc: '0.015',
    authority: { ...authority, accountSettlementVerified: false }, paths: paths.map((item, index) => ({
      decisionUs: item.decisionUs, exitUs: item.exitUs, filterDisposition: item.filterDisposition, rawStatus: item.status,
      heldAtoms: item.buy.filledAtoms, cashFlows: index === 2 ? null : index === 1 ? [{
        boundaryS: start / 1000 + 3600, modeledPaymentMicros: '-895', payer: 'long', valuePerBtc: '0.88547400',
      }] : [],
    })),
  };
  function write(name: string, value: unknown) {
    const bytes = JSON.stringify(value);
    writeFileSync(join(root, name), bytes);
    return { path: name, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  function retain() {
    const auditAnchor = write('audit.json', audit);
    funding.rawIocSha256 = auditAnchor.sha256;
    return { audit: auditAnchor, funding: write('funding.json', funding) };
  }
  return { root, audit, funding, retain, write };
}

test('projects pinned policies independently and leaves unresolved funding unknown', () => {
  const f = fixture();
  try {
    const result = readBtcTradeFlowEvidence(f.root, f.retain());
    expect(result).toMatchObject({ status: 'verified-record', strategyScored: false, ordersAuthorized: false, priceSignals: 4,
      scheduledDecisions: 287, longest: 1, fullPaths: 2, partialClosed: 1, residualExits: 1,
      candidate: { closed: 1, ceiling: 1 }, control: { closed: 1, ceiling: 2 } });
    if (result.status !== 'verified-record') throw new Error('Fixture was not verified');
    expect(result.days[0].paths[1]).toMatchObject({ entryAtoms: 101, exitAtoms: 101, fundingMicros: -895 });
    expect(result.days[0].paths[2]).toMatchObject({ entryAtoms: 1500, exitAtoms: 400, fundingMicros: null });
    expect(result.days[0].paths[3]).toMatchObject({ candidateStatus: 'filter-rejected', controlStatus: 'unresolved-earlier-intent' });
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('refuses missing or tampered receipts and a pinned funding witness for another audit', () => {
  const f = fixture();
  try {
    const anchors = f.retain();
    writeFileSync(join(f.root, 'audit.json'), '{}');
    expect(readBtcTradeFlowEvidence(f.root, anchors).status).toBe('invalid');
    const restored = f.retain();
    f.funding.rawIocSha256 = '0'.repeat(64);
    const foreignFunding = f.write('funding.json', f.funding);
    expect(readBtcTradeFlowEvidence(f.root, { ...restored, funding: foreignFunding }).status).toBe('invalid');
    rmSync(join(f.root, 'funding.json'));
    expect(readBtcTradeFlowEvidence(f.root, restored).status).toBe('missing');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('checks that the pinned evidence agrees on size, funding boundary and policy ceiling', () => {
  const f = fixture();
  try {
    const settled = f.funding.paths[1];
    const flow = settled.cashFlows?.[0];
    if (!flow) throw new Error('Fixture has no boundary');
    const assertInvalid = () => expect(readBtcTradeFlowEvidence(f.root, f.retain()).status).toBe('invalid');
    flow.modeledPaymentMicros = '-894';
    assertInvalid();
    flow.modeledPaymentMicros = '-895';
    flow.boundaryS += 3600;
    assertInvalid();
    flow.boundaryS -= 3600;
    settled.heldAtoms = '100';
    assertInvalid();
    settled.heldAtoms = '101';
    f.audit.decision.lanes.candidate.nonoverlapUpperBound++;
    assertInvalid();
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
