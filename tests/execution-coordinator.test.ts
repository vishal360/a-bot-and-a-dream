import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionCoordinator, type AccountBinding, type ExecutionIntent, type ExecutionLimits, type SendRequest, type TrustedAccountSnapshot, type VerifiedExecutionEvidence, type VenueSigningAdapter } from '../src/execution-coordinator';
import { haltExecutionAccount } from '../src/execution-account-halt';
const binding: AccountBinding = { environment: 'fixture', accountId: 'account', apiKeyId: 'key', chainId: 'fixture-chain', generation: 'g1' };
const limits = { maxNotional: 1000, maxTotalNotional: 2000, maxPendingOrders: 3, snapshotMaxAgeMs: 1000, leaseTtlMs: 100 };
const intent = (clientId = 'one', patch: Partial<ExecutionIntent> = {}): ExecutionIntent => ({ clientId, symbol: 'BTC', side: 'buy', quantity: 5, worstPrice: 10, margin: 20, reduceOnly: false, ...patch });
const dailyLoss = { day: '1970-01-01', startEquity: 1000, netCashFlow: 0 };
const snapshot = (patch: Partial<TrustedAccountSnapshot> = {}): TrustedAccountSnapshot => ({ ...binding, verified: true, sequence: 1, observedAt: 10000, nextNonce: 40, equity: 1000, available: 800, grossNotional: 100, positions: { BTC: 10 }, dailyLoss, ...patch });
class FakeAdapter implements VenueSigningAdapter {
  calls: SendRequest[] = [];
  handler: (r: SendRequest) => Promise<{ accepted: true; transactionId: string }> = async r => ({ accepted: true, transactionId: `tx-${r.order.clientId}` });
  async send(r: SendRequest) { r.assertCurrentLease(); this.calls.push(r); return this.handler(r); }
}
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });
function setup(patch: Partial<ExecutionLimits> = {}, file?: string) {
  let now = 10000; const adapter = new FakeAdapter();
  const c = new ExecutionCoordinator(file ?? ':memory:', binding, { ...limits, ...patch }, adapter, () => now);
  closers.push(() => c.close()); c.reconcileAccount(snapshot()); c.authorizeSession(binding);
  return { c, adapter, time: (n: number) => { now = n; } };
}
function disk() { const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'coordinator-')); closers.push(() => rmSync(dir, { recursive: true, force: true })); return join(dir, 'oms.sqlite'); }
const evidence = (patch: Partial<VerifiedExecutionEvidence> = {}): VerifiedExecutionEvidence => ({ ...binding, verified: true, evidenceId: 'ev1', clientId: 'one', nonce: 40, venueOrderId: 'venue-one', kind: 'filled', transactionId: 'tx-one', orderEvidenceId: 'venue-proof', observedAt: 10001, fills: [{ fillId: 'fill1', quantity: 5 }], ...patch });

test('durable preparation precedes network, immutable IDs; acceptance is not filled and duplicate submit never resends', async () => {
  const { c, adapter } = setup();
  c.prepare(intent()); expect(adapter.calls).toHaveLength(0);
  expect(c.prepare(intent()).state).toBe('prepared');
  expect(() => c.prepare(intent('one', { quantity: 4 }))).toThrow('fingerprint');
  adapter.handler = async r => {
    expect(c.get('one')?.state).toBe('submitting'); expect(c.get('one')?.nonce).toBe(40);
    expect((await c.submit('one')).state).toBe('submitting');
    return { accepted: true, transactionId: 'tx-one' };
  };
  expect((await c.submit('one')).state).toBe('acknowledged');
  expect(c.get('one')?.filledQuantity).toBe(0); expect(c.get('one')?.venueOrderId).toBeUndefined(); expect(c.get('one')?.transactionId).toBe('tx-one'); expect(c.status().reservedMargin).toBe(20);
  await c.submit('one'); expect(adapter.calls).toHaveLength(1);
  expect(c.status().alerts[0]).toContain('NATIVE_PROTECTION_GAP');
});

test('ambiguous timeout is unknown; reservation held; no resend or new open; reduceOnly still bounded', async () => {
  const { c, adapter } = setup(); c.prepare(intent());
  adapter.handler = async () => { throw new Error('timeout after write'); };
  expect((await c.submit('one')).state).toBe('unknown');
  expect(c.status().reservedMargin).toBe(20); await c.submit('one'); expect(adapter.calls).toHaveLength(1);
  expect(() => c.prepare(intent('two'))).toThrow('unknown');
  expect(c.prepare(intent('reduce', { reduceOnly: true, side: 'sell', quantity: 2 })).state).toBe('prepared');
  expect(() => c.cancelPrepared('one')).toThrow('prove');
});

test('partial and cumulative fills dedup across evidence; release only verified terminal with advancing snapshot', async () => {
  const { c, time } = setup(); c.prepare(intent()); await c.submit('one'); time(10001);
  const s2 = snapshot({ sequence: 2, observedAt: 10001, grossNotional: 120, available: 780 });
  const part = evidence({ kind: 'partial', fills: [{ fillId: 'f1', quantity: 2 }] });
  expect(c.reconcileOrder(part, s2).state).toBe('partial');
  expect(c.status().reservedMargin).toBe(20);
  expect(c.reconcileOrder(part, s2).filledQuantity).toBe(2);
  expect(() => c.reconcileOrder(evidence(), snapshot())).toThrow();
  const done = evidence({ evidenceId: 'ev2', fills: [{ fillId: 'f1', quantity: 2 }, { fillId: 'f2', quantity: 3 }] });
  const s3 = { ...s2, sequence: 3 };
  expect(c.reconcileOrder(done, s3).state).toBe('filled'); expect(c.status().reservedMargin).toBe(0);
  expect(c.reconcileOrder(done, s3).filledQuantity).toBe(5);
  expect(() => c.reconcileOrder(evidence({ evidenceId: 'contradict', kind: 'canceled', fills: done.fills }), { ...s3, sequence: 4 })).toThrow('Contradictory');
  expect(c.get('one')?.conflict).toBeTruthy(); expect(c.status().authorized).toBe(false);
  c.authorizeSession(binding); expect(() => c.prepare(intent('new-after-conflict'))).toThrow('conflicting');
});

test('terminal cancellation accounts for a fill first seen during cancellation exactly once', async () => {
  const { c, adapter, time } = setup();
  c.prepare(intent());
  await c.submit('one');
  time(10001);
  const first = { fillId: 'first', quantity: 2 };
  const partial = snapshot({ sequence: 2, observedAt: 10001, grossNotional: 120, positions: { BTC: 12 } });
  c.reconcileOrder(evidence({ kind: 'partial', fills: [first] }), partial);

  time(10002);
  const cancel = evidence({ evidenceId: 'cancel', kind: 'canceled', observedAt: 10002,
    fills: [first, { fillId: 'during-cancel', quantity: 1 }] });
  const settled = { ...partial, sequence: 3, observedAt: 10002, grossNotional: 130, positions: { BTC: 13 } };
  const terminal = c.reconcileOrder(cancel, settled);
  expect(terminal).toMatchObject({ state: 'canceled', filledQuantity: 3, reservedMargin: 0, reservedNotional: 0 });
  expect(c.reconcileOrder(cancel, settled)).toEqual(terminal);
  expect(await c.submit('one')).toEqual(terminal);
  expect(adapter.calls).toHaveLength(1);
});

test('verified partial after a timeout binds the transaction before competing cancellation evidence', async () => {
  const { c, adapter, time } = setup();
  adapter.handler = async () => { throw new Error('timeout after write'); };
  c.prepare(intent());
  expect((await c.submit('one')).state).toBe('unknown');

  time(10001);
  const firstFill = { fillId: 'first', quantity: 2 };
  const afterPartial = snapshot({ sequence: 2, observedAt: 10001, grossNotional: 120, positions: { BTC: 12 } });
  c.reconcileOrder(evidence({ kind: 'partial', fills: [firstFill] }), afterPartial);

  time(10002);
  const cancel = evidence({ evidenceId: 'cancel', kind: 'canceled', observedAt: 10002,
    transactionId: 'different-submission', fills: [firstFill, { fillId: 'during-cancel', quantity: 1 }] });
  const afterCancel = { ...afterPartial, sequence: 3, observedAt: 10002, grossNotional: 130, positions: { BTC: 13 } };
  expect(() => c.reconcileOrder(cancel, afterCancel)).toThrow('Contradictory');
  expect(c.get('one')).toMatchObject({ state: 'partial', transactionId: 'tx-one', filledQuantity: 2,
    snapshotSequence: 2, reservedNotional: 50, reservedMargin: 20 });
  expect(c.status().authorized).toBe(false);
  await c.submit('one');
  expect(adapter.calls).toHaveLength(1);
});

test('contradictory oversized, duplicate, reused or regressing fills fail closed without releasing', async () => {
  for (const fills of [[{ fillId: 'x', quantity: 6 }], [{ fillId: 'x', quantity: 2 }, { fillId: 'x', quantity: 3 }]]) {
    const { c, time } = setup(); c.prepare(intent()); await c.submit('one'); time(10001);
    expect(() => c.reconcileOrder(evidence({ fills }), snapshot({ sequence: 2, observedAt: 10001 }))).toThrow();
    expect(c.status().reservedMargin).toBe(20); expect(c.get('one')?.conflict).toBeTruthy();
  }
});

test('restart clears authorization, recovers submitting as unknown, never resends, cancels provably local preparation', async () => {
  const file = disk(); const a = setup({}, file); a.c.prepare(intent()); a.c.prepare(intent('local'));
  let finish!: (r: { accepted: true; transactionId: string }) => void;
  a.adapter.handler = () => new Promise(resolve => { finish = resolve; });
  const sending = a.c.submit('one');
  const bAdapter = new FakeAdapter(); const b = new ExecutionCoordinator(file, binding, limits, bAdapter, () => 10000); closers.push(() => b.close());
  expect(b.status().authorized).toBe(false); expect(b.get('one')?.state).toBe('unknown');
  expect((await b.submit('one')).state).toBe('unknown'); expect(bAdapter.calls).toHaveLength(0);
  await expect(b.submit('local')).rejects.toThrow('locally canceled');
  expect(b.cancelPrepared('local').state).toBe('canceled');
  finish({ accepted: true, transactionId: 'tx-one' }); await sending;
  expect(a.c.get('one')?.state).toBe('unknown');
  expect(() => b.prepare(intent('blocked'))).toThrow('reconciliation');
});

test('process killed after mock dispatch retains one nonce and requires terminal evidence after restart', async () => {
  const file = disk();
  const moduleUrl = new URL('../src/execution-coordinator.ts', import.meta.url).href;
  const dispatchReceipt = file + '.dispatch';
  const child = Bun.spawn([process.execPath, '-e', `
    import { writeFileSync } from 'node:fs';
    import { ExecutionCoordinator } from ${JSON.stringify(moduleUrl)};
    const binding = ${JSON.stringify(binding)};
    const sender = new ExecutionCoordinator(${JSON.stringify(file)}, binding, ${JSON.stringify(limits)}, {
      async send(request) {
        request.assertCurrentLease();
        writeFileSync(${JSON.stringify(dispatchReceipt)}, JSON.stringify([request.order.clientId, request.nonce]), {flag: 'wx'});
        process.kill(process.pid, 'SIGKILL');
        throw new Error('Hard kill did not terminate the sender');
      }
    }, () => 10000);
    sender.reconcileAccount(${JSON.stringify(snapshot())});
    sender.authorizeSession(binding);
    sender.prepare(${JSON.stringify(intent())});
    await sender.submit('one');
  `], { stdout: 'ignore', stderr: 'pipe' });
  expect(await child.exited).not.toBe(0);
  expect(await Bun.file(dispatchReceipt).json()).toEqual(['one', 40]);
  const before = new Database(file, { readonly: true });
  try {
    const row = before.query<{ payload: string }, []>('SELECT payload FROM oms_orders').get();
    expect(JSON.parse(row!.payload)).toMatchObject({ state: 'submitting', nonce: 40, reservedMargin: 20 });
    expect(before.query('SELECT client_id, nonce FROM oms_nonces').all()).toEqual([{ client_id: 'one', nonce: 40 }]);
  } finally { before.close(); }

  const recovered = setup({}, file);
  expect(await recovered.c.submit('one')).toMatchObject({ state: 'unknown', nonce: 40, reservedMargin: 20 });
  expect(recovered.adapter.calls).toHaveLength(0);
  expect(() => recovered.c.prepare(intent('unresolved'))).toThrow('unknown');
  recovered.time(10001);
  const canceled = evidence({ kind: 'canceled', fills: [] });
  const advanced = snapshot({ sequence: 2, observedAt: 10001, nextNonce: 41 });
  expect(recovered.c.reconcileOrder(canceled, advanced)).toMatchObject({ state: 'canceled', reservedMargin: 0 });
  expect(recovered.c.reconcileOrder(canceled, advanced).state).toBe('canceled');
  expect(recovered.adapter.calls).toHaveLength(0);
});

test('durable per-key lease serializes, expires with fencing and rejects delayed stale acceptance', async () => {
  const { c, adapter, time } = setup(); c.prepare(intent()); c.prepare(intent('two'));
  let finish!: (r: { accepted: true; transactionId: string }) => void;
  adapter.handler = () => new Promise(resolve => { finish = resolve; }); const first = c.submit('one');
  await expect(c.submit('two')).rejects.toThrow('lease busy');
  time(10101); expect((await c.submit('two')).state).toBe('prepared');
  expect(c.get('one')?.state).toBe('unknown'); expect(() => adapter.calls[0].assertCurrentLease()).toThrow('Stale');
  finish({ accepted: true, transactionId: 'tx-one' }); await first;
  expect(c.get('one')?.state).toBe('unknown'); expect(adapter.calls).toHaveLength(1);
  await expect(c.submit('two')).rejects.toThrow('unknown');
});

test('nonce high water persists across restart, snapshot nonce rollback cannot reuse nonce', async () => {
  const file = disk(); const a = setup({}, file); a.c.prepare(intent()); await a.c.submit('one');
  const b = setup({}, file); b.c.prepare(intent('two')); await b.c.submit('two');
  expect(b.c.get('two')?.nonce).toBe(41); expect(b.adapter.calls).toHaveLength(1);
});

test('chain 300 never skips a claimed nonce on unchanged key evidence, even after restart', async () => {
  const path = disk(), adapter = new FakeAdapter();
  const key = { ...binding, environment: 'testnet' as const, chainId: '300', accountId: '77', apiKeyId: '4' };
  function start() {
    const coordinator = new ExecutionCoordinator(path, key, limits, adapter, () => 10000);
    closers.push(() => coordinator.close());
    coordinator.reconcileAccount(snapshot(key)); coordinator.authorizeSession(key);
    return coordinator;
  }
  const first = start();
  first.prepare(intent()); expect(await first.submit('one')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  const recovered = start();
  recovered.prepare(intent('exit', { side: 'sell', reduceOnly: true }));
  await expect(recovered.submit('exit')).rejects.toThrow('nonce');
  expect(recovered.get('exit')).toMatchObject({ state: 'prepared', nonce: null });
  expect(adapter.calls.map(call => call.nonce)).toEqual([40]);
  recovered.cancelPrepared('exit');
  recovered.reconcileAccount(snapshot({ ...key, sequence: 2, nextNonce: 43 }));
  recovered.prepare(intent('fresh-exit', { side: 'sell', reduceOnly: true }));
  expect(await recovered.submit('fresh-exit')).toMatchObject({ state: 'acknowledged', nonce: 43 });
  expect(adapter.calls.map(call => call.nonce)).toEqual([40, 43]);
});

test('chain 300 refuses out-of-range nextNonce and can claim the inclusive maximum', async () => {
  const key = { ...binding, environment: 'testnet' as const, chainId: '300', accountId: '77', apiKeyId: '4' };
  const adapter = new FakeAdapter(), c = new ExecutionCoordinator(':memory:', key, limits, adapter, () => 10000);
  closers.push(() => c.close());
  expect(() => c.reconcileAccount(snapshot({ ...key, nextNonce: 2 ** 48 }))).toThrow('nonce');
  c.reconcileAccount(snapshot({ ...key, nextNonce: 2 ** 48 - 1 })); c.authorizeSession(key);
  c.prepare(intent()); expect(await c.submit('one')).toMatchObject({ nonce: 2 ** 48 - 1 });
  c.prepare(intent('overflow'));
  await expect(c.submit('overflow')).rejects.toThrow('nonce');
  expect(c.get('overflow')).toMatchObject({ state: 'prepared', nonce: null });
  expect(adapter.calls).toHaveLength(1);
});

test('risk reservations aggregate atomically against independent conservative notional and equity caps', () => {
  const { c } = setup({ maxNotional: 100, maxTotalNotional: 220 }); c.prepare(intent()); c.prepare(intent('two'));
  expect(() => c.prepare(intent('third'))).toThrow('notional');
  expect(() => c.prepare(intent('big', { quantity: 11 }))).toThrow('notional');
  const low = setup(); low.c.reconcileAccount(snapshot({ sequence: 2, available: 30 }));
  low.c.prepare(intent()); expect(() => low.c.prepare(intent('two'))).toThrow('equity');
  expect(low.c.status().pendingCount).toBe(1);
  const caps = setup({ maxPendingOrders: 1 }); caps.c.prepare(intent()); expect(() => caps.c.prepare(intent('two'))).toThrow('order cap');
});

test('reduceOnly rejects excess position, wrong direction and pending reductions; never flips', () => {
  const { c } = setup();
  expect(() => c.prepare(intent('bad', { reduceOnly: true }))).toThrow('reduceOnly');
  expect(() => c.prepare(intent('bad', { reduceOnly: true, side: 'sell', quantity: 11 }))).toThrow('reduceOnly');
  c.prepare(intent('reduce', { reduceOnly: true, side: 'sell', quantity: 6 }));
  expect(() => c.prepare(intent('reduce2', { reduceOnly: true, side: 'sell', quantity: 5 }))).toThrow('reduceOnly');
  expect(c.prepare(intent('reduce3', { reduceOnly: true, side: 'sell', quantity: 4 })).quantity).toBe(4);
  const breached = setup(); breached.c.reconcileAccount(snapshot({ sequence: 2, grossNotional: 3000, available: 0 }));
  expect(breached.c.prepare(intent('exit', { reduceOnly: true, side: 'sell', margin: 0 })).state).toBe('prepared');
});

test('fresh verified binding/generation/session mandatory; stale prepared risk cannot dispatch', async () => {
  const { c, time } = setup();
  expect(() => c.reconcileAccount(snapshot({ verified: false as true }))).toThrow('Verified');
  expect(() => c.reconcileAccount(snapshot({ chainId: 'wrong' }))).toThrow('binding');
  expect(() => c.reconcileAccount(snapshot({ generation: 'wrong' }))).toThrow('binding');
  expect(() => c.reconcileAccount(snapshot({ observedAt: 10001 }))).toThrow('Stale');
  c.prepare(intent()); c.reconcileAccount(snapshot({ sequence: 2 }));
  await expect(c.submit('one')).rejects.toThrow('original');
  expect(() => c.reconcileAccount(snapshot())).toThrow('rollback');
  time(11001); expect(() => c.prepare(intent('stale'))).toThrow('Stale');
  c.revokeSession(); expect(c.status().authorized).toBe(false);
});

test('MAINNET always refused before DB access regardless of flags/case; missing caps refused', () => {
  for (const environment of ['MAINNET', 'mainnet', 'production', 'TESTNET']) {
    expect(() => new ExecutionCoordinator(':memory:', { ...binding, environment, allowMainnet: true } as unknown as AccountBinding, limits, new FakeAdapter())).toThrow('denied');
  }
  expect(() => new ExecutionCoordinator(':memory:', { ...binding, environment: 'testnet', chainId: '304' }, limits, new FakeAdapter())).toThrow('MAINNET');
  expect(() => new ExecutionCoordinator(':memory:', binding, {} as typeof limits, new FakeAdapter())).toThrow('maxNotional');
});

test('corrupt persisted intent is not trusted and reservation cannot be bypassed', () => {
  const file = disk(); const { c } = setup({}, file); c.prepare(intent());
  const db = new Database(file); const row = db.query('SELECT payload FROM oms_orders WHERE client_id=?').get('one') as { payload: string };
  const o = JSON.parse(row.payload); o.reservedMargin = 0;
  db.query('UPDATE oms_orders SET payload=? WHERE client_id=?').run(JSON.stringify(o), 'one'); db.close();
  expect(() => c.status()).toThrow('Corrupt'); expect(() => c.prepare(intent('two'))).toThrow('Corrupt');
});

test('terminal account snapshot invalidates another key and generation stale baseline before its next open', async () => {
  const file = disk(); const a = setup({}, file);
  const other = { ...binding, apiKeyId: 'key-two', generation: 'g2' }; const ad = new FakeAdapter();
  const b = new ExecutionCoordinator(file, other, limits, ad, () => 10001); closers.push(() => b.close());
  b.reconcileAccount(snapshot({ apiKeyId: other.apiKeyId, generation: other.generation })); b.authorizeSession(other);
  a.c.prepare(intent()); await a.c.submit('one'); a.time(10001);
  a.c.reconcileOrder(evidence(), snapshot({ sequence: 2, observedAt: 10001, grossNotional: 150 }));
  expect(() => b.prepare(intent('other-key-open'))).toThrow('Stale reconciliation');
});

test('a delayed signing callback cannot dispatch after a sibling refreshes account risk', async () => {
  const file = disk(), a = setup({}, file);
  const siblingBinding = { ...binding, apiKeyId: 'other-key', generation: 'new-connection' };
  const sibling = new ExecutionCoordinator(file, siblingBinding, limits, new FakeAdapter(), () => 10001);
  closers.push(() => sibling.close());
  a.c.prepare(intent());
  let resume!: () => void, dispatched = false;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  a.adapter.handler = async request => {
    await ready;
    request.assertCurrentLease();
    dispatched = true;
    return { accepted: true, transactionId: 'must-not-dispatch' };
  };
  const sending = a.c.submit('one');
  sibling.reconcileAccount(snapshot({ ...siblingBinding, sequence: 2, observedAt: 10001, available: 0 }));
  resume();
  expect(await sending).toMatchObject({ state: 'unknown', reservedNotional: 50, reservedMargin: 20 });
  expect(dispatched).toBe(false);
  expect((await a.c.submit('one')).state).toBe('unknown');
  expect(a.adapter.calls).toHaveLength(1);
});

test('revocation followed by fresh authorization does not revive a pending dispatch', async () => {
  const { c, adapter } = setup();
  c.prepare(intent());
  let resume!: () => void, dispatched = false;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  adapter.handler = async request => {
    await ready;
    request.assertCurrentLease();
    dispatched = true;
    return { accepted: true, transactionId: 'must-not-dispatch' };
  };
  const sending = c.submit('one');
  c.revokeSession();
  c.authorizeSession(binding);
  resume();
  expect(await sending).toMatchObject({ state: 'unknown', reservedMargin: 20 });
  expect(dispatched).toBe(false);
});

test('session revocation preserves acceptance evidence from an already dispatched request', async () => {
  const { c, adapter } = setup();
  c.prepare(intent());
  let accept!: (value: { accepted: true; transactionId: string }) => void;
  adapter.handler = request => {
    request.assertCurrentLease();
    return new Promise(resolve => { accept = resolve; });
  };
  const sending = c.submit('one');
  c.revokeSession();
  accept({ accepted: true, transactionId: 'venue-accepted-before-revocation' });
  expect(await sending).toMatchObject({ state: 'acknowledged', transactionId: 'venue-accepted-before-revocation', reservedMargin: 20 });
  expect(c.status().authorized).toBe(false);
});

test('post-order evidence captured after preparation but before dispatch cannot free its reservation', async () => {
  const { c, time } = setup();
  c.prepare(intent());
  time(10100);
  await c.submit('one');
  time(10101);
  expect(() => c.reconcileOrder(evidence({ observedAt: 10099 }), snapshot({ sequence: 2, observedAt: 10101 }))).toThrow('past dispatch');
  expect(c.get('one')).toMatchObject({ state: 'acknowledged', reservedMargin: 20 });
  expect(c.reconcileOrder(evidence({ observedAt: 10100 }), snapshot({ sequence: 2, observedAt: 10101 })).state).toBe('filled');
});

test.each([
  { maxTotalNotional: 151, maxPendingOrders: 1 },
  { maxTotalNotional: 150, maxPendingOrders: 2 },
])('account caps fence a conflicting worker before recovery: %o', async conflicting => {
  const file = disk(), strict = { ...limits, maxTotalNotional: 150, maxPendingOrders: 1 };
  const first = setup(strict, file);
  first.c.prepare(intent('at-cap'));
  const rotated = { ...binding, generation: 'g2', apiKeyId: 'rotated' };
  const adapter = new FakeAdapter(), different = { ...limits, ...conflicting };
  expect(() => new ExecutionCoordinator(file, rotated, different, adapter)).toThrow('durable policy');
  expect(await first.c.submit('at-cap')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  expect(first.adapter.calls).toHaveLength(1);
  expect(adapter.calls).toHaveLength(0);

  const other = { ...rotated, accountId: 'other' };
  const independent = new ExecutionCoordinator(file, other, different, adapter, () => 10000);
  closers.push(() => independent.close());
  independent.reconcileAccount(snapshot(other));
  independent.authorizeSession(other);
  independent.prepare(intent('other-open'));
  expect(await independent.submit('other-open')).toMatchObject({ state: 'acknowledged', nonce: 40 });
});

test('account caps seed on legacy restart without changing the rate policy or reduction rules', async () => {
  const file = disk(), adapter = new FakeAdapter();
  const old = new ExecutionCoordinator(file, binding, { ...limits, maxOpeningSubmissionsPerHour: 1 }, adapter);
  old.close();
  const legacy = new Database(file);
  legacy.exec('DROP TABLE oms_account_caps'); // Pre-upgrade schema retained only the rate limit.
  legacy.close();

  const caps = { ...limits, maxTotalNotional: 99, maxPendingOrders: 1 };
  expect(() => new ExecutionCoordinator(file, binding, { ...limits, maxOpeningSubmissionsPerHour: 2 }, adapter)).toThrow('durable policy');
  const upgraded = new ExecutionCoordinator(file, binding, caps, adapter);
  upgraded.close();
  expect(() => new ExecutionCoordinator(file, binding, limits, adapter)).toThrow('durable policy');
  const worker = setup(caps, file);
  expect(worker.c.status().openingSubmissionRate.limit).toBe(1);
  expect(() => worker.c.prepare(intent('open'))).toThrow('notional cap');
  worker.c.prepare(intent('exit', { side: 'sell', reduceOnly: true, margin: 0 }));
  expect(() => worker.c.prepare(intent('second-exit', { side: 'sell', reduceOnly: true, margin: 0 }))).toThrow('Pending order cap');
  expect(await worker.c.submit('exit')).toMatchObject({ state: 'acknowledged', nonce: 40 });
});

test('the opening rate cap survives settlement, restart and key rotation and releases at the rolling-hour boundary', async () => {
  const file = disk(), a = setup({ maxOpeningSubmissionsPerHour: 1 }, file);
  a.c.prepare(intent());
  expect(await a.c.submit('one')).toMatchObject({ nonce: 40, dispatchAttemptAt: 10000 });
  a.time(10001);
  const post = snapshot({ sequence: 2, observedAt: 10001, grossNotional: 150 });
  a.c.reconcileOrder(evidence(), post);
  const rotated = { ...binding, apiKeyId: 'other-key', generation: 'other-generation' };
  let now = 10002;
  const adapter = new FakeAdapter();
  const b = new ExecutionCoordinator(file, rotated, limits, adapter, () => now);
  closers.push(() => b.close());
  expect(() => new ExecutionCoordinator(file, rotated, { ...limits, maxOpeningSubmissionsPerHour: 2 }, adapter)).toThrow('durable policy');
  b.reconcileAccount({ ...post, ...rotated });
  b.authorizeSession(rotated);
  expect(b.status().openingSubmissionRate).toEqual({ limit: 1, attempts: 1 });
  b.prepare(intent('rate-limited'));
  await expect(b.submit('rate-limited')).rejects.toThrow('opening submission rate cap');
  expect(b.get('rate-limited')).toMatchObject({ state: 'prepared', nonce: null });
  expect(adapter.calls).toHaveLength(0);
  b.cancelPrepared('rate-limited');
  b.prepare(intent('reduce-while-limited', { side: 'sell', reduceOnly: true, margin: 0 }));
  expect(await b.submit('reduce-while-limited')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  expect(b.status().openingSubmissionRate.attempts).toBe(1);
  now = 3_610_000;
  b.reconcileAccount({ ...post, ...rotated, sequence: 3, observedAt: now });
  expect(b.status().openingSubmissionRate.attempts).toBe(0);
  b.prepare(intent('after-hour'));
  expect(await b.submit('after-hour')).toMatchObject({ state: 'acknowledged', nonce: 41, dispatchAttemptAt: now });
});

test('enabling a rate cap counts pre-upgrade dispatched orders and leaves other accounts separate', async () => {
  const path = disk(), a = setup({}, path);
  a.c.prepare(intent());
  await a.c.submit('one');
  const db = new Database(path);
  try {
    db.query("UPDATE oms_orders SET payload=json_remove(payload,'$.dispatchAttemptAt') WHERE client_id=?").run('one');
  } finally { db.close(); }
  const upgraded = setup({ maxOpeningSubmissionsPerHour: 1 }, path);
  upgraded.c.prepare(intent('upgraded'));
  expect(upgraded.c.status().openingSubmissionRate).toEqual({ limit: 1, attempts: 1 });
  await expect(upgraded.c.submit('upgraded')).rejects.toThrow('opening submission rate cap');
  const secondBinding = { ...binding, accountId: 'second-account' }, adapter = new FakeAdapter();
  const separate = new ExecutionCoordinator(path, secondBinding, { ...limits, maxOpeningSubmissionsPerHour: 2 }, adapter, () => 10000);
  closers.push(() => separate.close());
  separate.reconcileAccount(snapshot(secondBinding));
  separate.authorizeSession(secondBinding);
  separate.prepare(intent('second-account'));
  expect(separate.status().openingSubmissionRate).toEqual({ limit: 2, attempts: 0 });
  expect(await separate.submit('second-account')).toMatchObject({ state: 'acknowledged' });
});

test('ambiguous or rejected submissions consume the opening budget while local cancel consumes none', async () => {
  const { c, adapter, time } = setup({ maxOpeningSubmissionsPerHour: 1 });
  c.prepare(intent('local-only'));
  c.cancelPrepared('local-only');
  expect(c.status().openingSubmissionRate).toEqual({ limit: 1, attempts: 0 });
  c.prepare(intent());
  adapter.handler = async () => { throw new Error('ambiguous transport'); };
  expect((await c.submit('one')).state).toBe('unknown');
  time(10001);
  expect(c.reconcileOrder(evidence({ kind: 'rejected', fills: [] }), snapshot({ sequence: 2, observedAt: 10001 })).state).toBe('rejected');
  expect(c.status().openingSubmissionRate.attempts).toBe(1);
  c.prepare(intent('next'));
  await expect(c.submit('next')).rejects.toThrow('opening submission rate cap');
  expect(adapter.calls).toHaveLength(1);
});

test('a separate operator process latches the account during signing, preserving uncertainty on restart', async () => {
  const file = disk(), a = setup({}, file);
  a.c.prepare(intent());
  let resume!: () => void, dispatched = false;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  a.adapter.handler = async request => {
    await ready;
    request.assertCurrentLease();
    dispatched = true;
    return { accepted: true, transactionId: 'must-not-dispatch' };
  };
  const sending = a.c.submit('one');
  const cli = (action: string, environment: string = binding.environment) => Bun.spawnSync([
    process.execPath, 'scripts/execution-account-halt.ts', action, file, environment, binding.chainId, binding.accountId,
  ]);
  try {
    expect(JSON.parse(cli('status').stdout.toString())).toMatchObject({ revision: 0, halted: false });
    expect(cli('halt', 'mainnet').exitCode).toBe(1);
    const written = cli('halt');
    expect(written.exitCode, written.stderr.toString()).toBe(0);
    expect(JSON.parse(written.stdout.toString())).toMatchObject({ revision: 1, halted: true, snapshotSequence: 1, venueActionAuthorized: false });
    expect(cli('halt').stdout.toString()).toBe(written.stdout.toString());
    expect(a.c.status()).toMatchObject({ authorized: false, authorizationScope: 'none' });
  } finally { resume(); }
  expect(await sending).toMatchObject({ state: 'unknown', reservedNotional: 50, reservedMargin: 20 });
  expect(dispatched).toBe(false);
  const reopened = new ExecutionCoordinator(file, binding, limits, new FakeAdapter(), () => 10000);
  closers.push(() => reopened.close());
  reopened.reconcileAccount(snapshot());
  expect(reopened.status().accountHalt).toMatchObject({ revision: 1, halted: true });
  expect(() => reopened.authorizeSession(binding)).toThrow('halted');
});

test('halt recovery admits only fresh bounded reductions and reopens only after confirmed flatness and explicit authorization', async () => {
  const file = disk(), { c, time } = setup({}, file);
  c.prepare(intent('pre-halt-reduction', { reduceOnly: true, side: 'sell', margin: 0 }));
  const independent = new Database(file, { create: false });
  closers.push(() => independent.close());
  const halted = haltExecutionAccount(independent, binding, 10000);
  expect(() => c.authorizeHaltRecovery(binding, halted.revision)).toThrow('after the account halt');
  time(10001);
  c.reconcileAccount(snapshot({ sequence: 2, observedAt: 10001 }));
  expect(() => c.authorizeHaltRecovery(binding, 0)).toThrow('current halted revision');
  c.authorizeHaltRecovery(binding, halted.revision);
  expect(c.status().authorizationScope).toBe('reduce-only');
  expect(() => c.prepare(intent('blocked-opening'))).toThrow('halted');
  await expect(c.submit('pre-halt-reduction')).rejects.toThrow('predates the account halt revision');
  c.cancelPrepared('pre-halt-reduction');
  expect(() => c.clearHalt(halted.revision)).toThrow('flat account');
  expect(() => c.prepare(intent('flip', { reduceOnly: true, side: 'sell', quantity: 11, margin: 0 }))).toThrow('reduceOnly');
  c.prepare(intent('flatten', { reduceOnly: true, side: 'sell', quantity: 10, margin: 0 }));
  expect(await c.submit('flatten')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  const flat = { positions: { BTC: 0 }, grossNotional: 0 };
  time(10002);
  c.reconcileAccount(snapshot({ ...flat, sequence: 3, observedAt: 10002, openOrderCount: 0 }));
  expect(() => c.clearHalt(halted.revision)).toThrow('Unresolved orders');
  time(10003);
  c.reconcileOrder(evidence({ clientId: 'flatten', venueOrderId: 'venue-flatten', transactionId: 'tx-flatten',
    observedAt: 10003, fills: [{ fillId: 'flat-fill', quantity: 10 }] }), snapshot({ ...flat, sequence: 4, observedAt: 10003 }));
  expect(() => c.clearHalt(halted.revision)).toThrow('working-order inventory');
  time(10004);
  c.reconcileAccount(snapshot({ ...flat, sequence: 5, observedAt: 10004, openOrderCount: 1 }));
  expect(() => c.clearHalt(halted.revision)).toThrow('working-order inventory');
  time(10005);
  expect(() => c.reconcileAccount(snapshot({ ...flat, sequence: 5, observedAt: 10004, openOrderCount: 0 }))).toThrow('rollback/conflict');
  c.reconcileAccount(snapshot({ ...flat, sequence: 6, observedAt: 10005, openOrderCount: 0 }));
  expect(c.clearHalt(halted.revision)).toMatchObject({ halted: false, revision: 2, snapshotSequence: 6 });
  expect(() => c.clearHalt(halted.revision)).toThrow('current halted revision');
  expect(() => c.prepare(intent('after-clear'))).toThrow('session authorization');
  c.authorizeSession(binding);
  expect(c.prepare(intent('after-clear'))).toMatchObject({ state: 'prepared', haltRevision: 2 });
});

test('a failed flatten keeps the halt and remaining exposure across restart', async () => {
  const file = disk();
  const firstAdapter = new FakeAdapter();
  let now = 10000;
  const sender = new ExecutionCoordinator(file, binding, limits, firstAdapter, () => now);
  const stop = new Database(file, { create: false });
  closers.push(() => stop.close());
  const flatten = intent('flatten', { reduceOnly: true, side: 'sell', quantity: 10, margin: 0 });
  let revision: number;
  try {
    sender.reconcileAccount(snapshot());
    revision = haltExecutionAccount(stop, binding, now).revision;
    now++;
    sender.reconcileAccount(snapshot({ sequence: 2, observedAt: now, openOrderCount: 0 }));
    sender.authorizeHaltRecovery(binding, revision);
    sender.prepare(flatten);
    firstAdapter.handler = async () => { throw new Error('Mock transport lost the flatten response'); };
    expect(await sender.submit('flatten')).toMatchObject({ state: 'unknown', nonce: 40, reservedNotional: 100 });
  } finally { sender.close(); }

  const adapter = new FakeAdapter();
  now++;
  const recovered = new ExecutionCoordinator(file, binding, limits, adapter, () => now);
  closers.push(() => recovered.close());
  const after = snapshot({ sequence: 3, observedAt: now, openOrderCount: 0 });
  recovered.reconcileAccount(after);
  expect(() => recovered.authorizeSession(binding)).toThrow('halted');
  recovered.authorizeHaltRecovery(binding, revision);
  expect((await recovered.submit('flatten')).state).toBe('unknown');
  expect(() => recovered.prepare({ ...flatten, clientId: 'new-exit' })).toThrow('pending reductions');
  expect(adapter.calls).toHaveLength(0);

  const rejected = evidence({ clientId: 'flatten', kind: 'rejected', transactionId: 'tx-flatten',
    venueOrderId: 'venue-flatten', observedAt: now, fills: [] });
  expect(recovered.reconcileOrder(rejected, after)).toMatchObject({ state: 'rejected', reservedNotional: 0 });
  expect(() => recovered.clearHalt(revision)).toThrow('flat account');
  expect(() => recovered.prepare(intent('open'))).toThrow('halted');
  expect((await recovered.submit('flatten')).state).toBe('rejected');
  expect(adapter.calls).toHaveLength(0);

  recovered.prepare({ ...flatten, clientId: 'new-exit' });
  expect(await recovered.submit('new-exit')).toMatchObject({ state: 'acknowledged', nonce: 41 });
  now++;
  const flat = snapshot({ sequence: 4, observedAt: now, grossNotional: 0, positions: { BTC: 0 }, openOrderCount: 0 });
  recovered.reconcileOrder(evidence({ clientId: 'new-exit', nonce: 41, evidenceId: 'terminal-exit',
    venueOrderId: 'venue-new-exit', transactionId: 'tx-new-exit', observedAt: now,
    fills: [{ fillId: 'verified-exit', quantity: 10 }] }), flat);
  expect(recovered.clearHalt(revision).halted).toBe(false);
  expect(recovered.status().authorized).toBe(false);
  expect(firstAdapter.calls.map(call => call.nonce)).toEqual([40]);
  expect(adapter.calls.map(call => call.nonce)).toEqual([41]);
});

test('halt clearance leaves other workers unauthorized even after their snapshot refreshes', () => {
  const file = disk(), a = setup({}, file), siblingBinding = { ...binding, apiKeyId: 'sibling-key', generation: 'sibling' };
  const sibling = new ExecutionCoordinator(file, siblingBinding, limits, new FakeAdapter(), () => 10001);
  closers.push(() => sibling.close());
  const independent = new Database(file, { create: false });
  closers.push(() => independent.close());
  const halt = haltExecutionAccount(independent, binding, 10000);
  const flat = snapshot({ sequence: 2, observedAt: 10001, positions: {}, grossNotional: 0, openOrderCount: 0 });
  sibling.reconcileAccount({ ...flat, ...siblingBinding });
  expect(sibling.clearHalt(halt.revision).halted).toBe(false);
  a.time(10001);
  a.c.reconcileAccount(flat);
  expect(a.c.status().authorized).toBe(false);
  expect(() => a.c.prepare(intent('stale-session'))).toThrow('session authorization');
  a.c.authorizeSession(binding);
  expect(a.c.prepare(intent('fresh-session'))).toMatchObject({ state: 'prepared', haltRevision: 2 });
});

test('per-order leverage refuses under-margined openings without using a nonce or rate budget', async () => {
  const { c, adapter } = setup({ maxOpeningSubmissionsPerHour: 1 });
  // Gross after this order would be only 141 against equity of 1,000.
  for (const margin of [2, 0]) {
    expect(() => c.prepare(intent('open', { quantity: 1, worstPrice: 41, margin }))).toThrow('Order leverage');
    expect(c.get('open')).toBeNull();
  }
  expect(c.status().reservedMargin).toBe(0);
  expect(c.status().openingSubmissionRate.attempts).toBe(0);
  expect(adapter.calls).toHaveLength(0);
  c.prepare(intent('open', { quantity: 1, worstPrice: 40, margin: 2 }));
  expect(await c.submit('open')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  expect(c.status().openingSubmissionRate.attempts).toBe(1);
  expect(adapter.calls).toHaveLength(1);
});

test('a partial order retains its full gross leverage reservation through restart until terminal reconciliation', async () => {
  const file = disk(), adapter = new FakeAdapter();
  let now = 10000;
  const initial = snapshot({ equity: 10, available: 10, dailyLoss: { ...dailyLoss, startEquity: 10 } });
  const postPartial = { ...initial, sequence: 2, observedAt: 10001, grossNotional: 120, positions: { BTC: 12 } };
  const first = new ExecutionCoordinator(file, binding, limits, adapter, () => now);
  try {
    first.reconcileAccount(initial);
    first.authorizeSession(binding);
    first.prepare(intent('one', { margin: 3 }));
    await first.submit('one');
    now = 10001;
    first.reconcileOrder(evidence({ kind: 'partial', fills: [{ fillId: 'f1', quantity: 2 }] }), postPartial);
  } finally { first.close(); }

  const restarted = new ExecutionCoordinator(file, binding, limits, adapter, () => now);
  closers.push(() => restarted.close());
  restarted.reconcileAccount(postPartial);
  restarted.authorizeSession(binding);
  expect(restarted.get('one')).toMatchObject({ state: 'partial', reservedNotional: 50 });
  // 120 verified + 50 reserved + 31 proposed = 201, one unit above the ceiling.
  const anotherMarket = intent('next', { symbol: 'ETH', quantity: 1, worstPrice: 31, margin: 2 });
  expect(() => restarted.prepare(anotherMarket)).toThrow('gross leverage');
  expect(restarted.get('next')).toBeNull();
  now = 10002;
  restarted.reconcileOrder(evidence({ evidenceId: 'cancel', kind: 'canceled', observedAt: now,
    fills: [{ fillId: 'f1', quantity: 2 }] }), { ...postPartial, sequence: 3, observedAt: now });
  expect(restarted.prepare(anotherMarket).reservedNotional).toBe(31);
});

test.each([
  { ceiling: 'leverage', maxTotalNotional: 2000, equity: 10, error: 'gross leverage' },
  { ceiling: 'configured gross notional', maxTotalNotional: 200, equity: 100, error: 'notional cap' },
])('a sibling reservation above the $ceiling ceiling fences both nonce claim and transport', async ({ maxTotalNotional, equity, error }) => {
  const file = disk(), a = setup({ maxTotalNotional }, file), b = setup({ maxTotalNotional }, file);
  const atLimit = snapshot({ sequence: 2, equity, available: equity, grossNotional: 150, dailyLoss: { ...dailyLoss, netCashFlow: equity - 1000 } });
  for (const worker of [a, b]) worker.c.reconcileAccount(atLimit);
  a.c.prepare(intent('open', { margin: 3 })); // 150 + 50 exactly meets the selected ceiling.
  const reduce = intent('exit', { reduceOnly: true, side: 'sell', quantity: 1, margin: 0 });
  b.c.prepare(reduce);
  await expect(a.c.submit('open')).rejects.toThrow(error);
  expect(a.c.get('open')).toMatchObject({ state: 'prepared', nonce: null });
  expect(a.c.status().openingSubmissionRate.attempts).toBe(0);
  expect(a.adapter.calls).toHaveLength(0);
  b.c.cancelPrepared('exit');

  let resume!: () => void, dispatched = false;
  const pause = new Promise<void>(resolve => { resume = resolve; });
  a.adapter.handler = async request => {
    await pause;
    request.assertCurrentLease();
    dispatched = true;
    return { accepted: true, transactionId: 'unexpected' };
  };
  const sending = a.c.submit('open');
  try {
    expect(b.c.get('open')).toMatchObject({ state: 'submitting', nonce: 40 });
    b.c.prepare({ ...reduce, clientId: 'new-exit' });
  } finally { resume(); }
  expect(await sending).toMatchObject({ state: 'unknown', reservedNotional: 50 });
  expect(dispatched).toBe(false);
  expect(a.c.status().openingSubmissionRate.attempts).toBe(1);
  expect(await b.c.submit('new-exit')).toMatchObject({ state: 'acknowledged' });
});

test('missing daily loss evidence blocks openings while verified reductions can dispatch', async () => {
  const { c, adapter, time } = setup();
  time(10001);
  c.reconcileAccount(snapshot({ sequence: 2, observedAt: 10001, dailyLoss: undefined }));
  c.authorizeSession(binding);
  expect(() => c.prepare(intent('unverified-open'))).toThrow('daily loss');
  expect(c.get('unverified-open')).toBeNull();
  c.prepare(intent('reduce', { reduceOnly: true, side: 'sell', margin: 0 }));
  expect(await c.submit('reduce')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  expect(adapter.calls).toHaveLength(1);
});

test('6% cash-flow-adjusted UTC daily loss latches openings across key rotation and day rollover', async () => {
  const file = disk(), { c, time, adapter: originalAdapter } = setup({ maxOpeningSubmissionsPerHour: 1 }, file);
  // With 100 withdrawn, 841 equity is a 59-unit loss against the 1,000 opening baseline.
  time(10001);
  c.reconcileAccount(snapshot({ sequence: 2, observedAt: 10001, equity: 841, dailyLoss: { ...dailyLoss, netCashFlow: -100 } }));
  expect(c.prepare(intent('below-limit')).state).toBe('prepared');
  // Leave the preparation pending to check the nonce-claim fence after the breach.

  // With a net deposit of 100, equity above the opening baseline can still hit exactly 6% loss.
  time(10002);
  c.reconcileAccount(snapshot({ sequence: 3, observedAt: 10002, equity: 1040, dailyLoss: { ...dailyLoss, netCashFlow: 100 } }));
  expect(() => c.prepare(intent('at-limit'))).toThrow('daily loss');
  expect(c.get('at-limit')).toBeNull();
  await expect(c.submit('below-limit')).rejects.toThrow('daily loss');
  expect(c.get('below-limit')).toMatchObject({ state: 'prepared', nonce: null });
  c.cancelPrepared('below-limit');
  expect(c.status()).toMatchObject({ dailyLossHalted: true, reservedMargin: 0,
    openingSubmissionRate: { limit: 1, attempts: 0 } });
  expect(originalAdapter.calls).toHaveLength(0);
  c.prepare(intent('original-key-exit', { reduceOnly: true, side: 'sell', margin: 0 }));
  expect(await c.submit('original-key-exit')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  expect(c.status().openingSubmissionRate.attempts).toBe(0);
  time(10003);
  c.reconcileOrder(evidence({ clientId: 'original-key-exit', kind: 'canceled', transactionId: 'tx-original-key-exit',
    observedAt: 10003, fills: [] }), snapshot({ sequence: 4, observedAt: 10003 }));

  const tomorrow = 86_410_000;
  const rotated = { ...binding, apiKeyId: 'other-key', generation: 'g2' };
  const adapter = new FakeAdapter();
  const next = new ExecutionCoordinator(file, rotated, limits, adapter, () => tomorrow);
  closers.push(() => next.close());
  next.reconcileAccount(snapshot({ ...rotated, sequence: 5, observedAt: tomorrow, dailyLoss: { ...dailyLoss, day: '1970-01-02' } }));
  next.authorizeSession(rotated);
  expect(() => next.prepare(intent('next-day-open'))).toThrow('daily loss');
  next.prepare(intent('bounded-exit', { reduceOnly: true, side: 'sell', margin: 0 }));
  expect(await next.submit('bounded-exit')).toMatchObject({ state: 'acknowledged', nonce: 40 });
  expect(adapter.calls).toHaveLength(1);
});

test('daily loss evidence cannot rebase the same UTC day or authorize a fresh opening across midnight', async () => {
  const { c, adapter, time } = setup({ maxOpeningSubmissionsPerHour: 1 });
  const beforeMidnight = 86_399_999;
  time(beforeMidnight);
  const last = snapshot({ sequence: 2, observedAt: beforeMidnight });
  expect(() => c.reconcileAccount({ ...last, dailyLoss: { ...dailyLoss, startEquity: 900 } })).toThrow('cannot change');
  c.reconcileAccount(last);
  expect(() => c.reconcileAccount({ ...last, dailyLoss: { ...dailyLoss, netCashFlow: 100 } })).toThrow('conflict');
  c.prepare(intent('overnight'));
  time(beforeMidnight + 1);
  await expect(c.submit('overnight')).rejects.toThrow('daily loss');
  expect(c.get('overnight')).toMatchObject({ state: 'prepared', nonce: null });
  expect(c.status().openingSubmissionRate.attempts).toBe(0);
  expect(adapter.calls).toHaveLength(0);
  c.cancelPrepared('overnight');
  c.reconcileAccount(snapshot({ sequence: 3, observedAt: beforeMidnight + 1, dailyLoss: { ...dailyLoss, day: '1970-01-02' } }));
  c.prepare(intent('new-day'));
  expect(await c.submit('new-day')).toMatchObject({ state: 'acknowledged', nonce: 40 });
});

test('cash-flow-adjusted equity peak survives deposits, restart and UTC day rollover', () => {
  const file = disk();
  let now = 10000;
  const first = new ExecutionCoordinator(file, binding, limits, new FakeAdapter(), () => now);
  try {
    expect(first.status().drawdownPeakAdjustedEquity).toBeNull();
    first.reconcileAccount(snapshot({ drawdown: { cumulativeNetCashFlow: -50 } }));
    expect(first.status().drawdownPeakAdjustedEquity).toBe('1050');

    now++;
    const deposit = snapshot({ sequence: 2, observedAt: now, equity: 1200,
      dailyLoss: { ...dailyLoss, netCashFlow: 200 }, drawdown: { cumulativeNetCashFlow: 150 } });
    first.reconcileAccount(deposit);
    expect(first.status().drawdownPeakAdjustedEquity).toBe('1050');

    now++;
    first.reconcileAccount({ ...deposit, sequence: 3, observedAt: now, equity: 1225 });
    expect(first.status().drawdownPeakAdjustedEquity).toBe('1075');
  } finally { first.close(); }

  now = 86_410_000;
  const restarted = new ExecutionCoordinator(file, binding, limits, new FakeAdapter(), () => now);
  closers.push(() => restarted.close());
  expect(restarted.status().drawdownPeakAdjustedEquity).toBe('1075');
  restarted.reconcileAccount(snapshot({ sequence: 4, observedAt: now, equity: 1210,
    dailyLoss: { day: '1970-01-02', startEquity: 1225, netCashFlow: 0 }, drawdown: { cumulativeNetCashFlow: 150 } }));
  expect(restarted.status().drawdownPeakAdjustedEquity).toBe('1075');
});

test('drawdown peak is shared across API keys and isolated between accounts in one database', () => {
  const file = disk();
  const siblingKey = { ...binding, apiKeyId: 'second-key' };
  const otherAccount = { ...binding, accountId: 'other-account' }; // deliberately reuse the first key ID
  let now = 10000;
  function connect(account: AccountBinding) {
    const coordinator = new ExecutionCoordinator(file, account, limits, new FakeAdapter(), () => now);
    closers.push(() => coordinator.close());
    return coordinator;
  }

  const first = connect(binding);
  first.reconcileAccount(snapshot({ equity: 1200, drawdown: { cumulativeNetCashFlow: 100 } }));

  const sibling = connect(siblingKey);
  const other = connect(otherAccount);
  expect(sibling.status().drawdownPeakAdjustedEquity).toBe('1100');
  expect(other.status().drawdownPeakAdjustedEquity).toBeNull();

  other.reconcileAccount(snapshot({ ...otherAccount, equity: 1400, drawdown: { cumulativeNetCashFlow: 50 } }));
  expect(first.status().drawdownPeakAdjustedEquity).toBe('1100');
  expect(other.status().drawdownPeakAdjustedEquity).toBe('1350');

  now++;
  sibling.reconcileAccount(snapshot({ ...siblingKey, sequence: 2, observedAt: now,
    equity: 1260, drawdown: { cumulativeNetCashFlow: 100 } }));
  expect(first.status().drawdownPeakAdjustedEquity).toBe('1160');
  expect(sibling.status().drawdownPeakAdjustedEquity).toBe('1160');
  expect(other.status().drawdownPeakAdjustedEquity).toBe('1350');
});

test('newer snapshots without cumulative cash flow cannot raise or erase the stored drawdown peak', () => {
  const file = disk();
  let now = 10000;
  const writer = new ExecutionCoordinator(file, binding, limits, new FakeAdapter(), () => now);
  try {
    const supported = snapshot({ equity: 1250, drawdown: { cumulativeNetCashFlow: 200 } });
    writer.reconcileAccount(supported);
    expect(writer.status().drawdownPeakAdjustedEquity).toBe('1050');

    now++;
    writer.reconcileAccount(snapshot({ sequence: 2, observedAt: now, equity: 1800 }));
    expect(writer.status().drawdownPeakAdjustedEquity).toBe('1050');

    now++;
    writer.reconcileAccount(snapshot({ sequence: 3, observedAt: now, equity: 1000 }));
    expect(writer.status().drawdownPeakAdjustedEquity).toBe('1050');
    // Missing drawdown evidence must not prevent the account snapshot sequence from advancing.
    expect(() => writer.reconcileAccount(supported)).toThrow('Snapshot rollback/conflict');
  } finally { writer.close(); }

  const reopened = new ExecutionCoordinator(file, binding, limits, new FakeAdapter(), () => now);
  closers.push(() => reopened.close());
  expect(reopened.status().drawdownPeakAdjustedEquity).toBe('1050');
  now++;
  reopened.reconcileAccount(snapshot({ sequence: 4, observedAt: now, equity: 1300,
    drawdown: { cumulativeNetCashFlow: 200 } }));
  expect(reopened.status().drawdownPeakAdjustedEquity).toBe('1100');
});

test('status includes orders, reservations and alerts across account keys and generations but excludes other accounts', async () => {
  const file = disk();
  const own = setup({}, file);
  const foreignBinding = { ...binding, accountId: 'other-account' };
  const foreignAdapter = new FakeAdapter();
  const foreign = new ExecutionCoordinator(file, foreignBinding, limits, foreignAdapter, () => 10000);
  closers.push(() => foreign.close());
  foreign.reconcileAccount(snapshot(foreignBinding));
  foreign.authorizeSession(foreignBinding);

  for (const adapter of [own.adapter, foreignAdapter]) {
    adapter.handler = async () => { throw new Error('fixture timeout after write'); };
  }
  own.c.prepare(intent('own-unknown', { margin: 20 }));
  expect((await own.c.submit('own-unknown')).state).toBe('unknown');
  foreign.prepare(intent('foreign-unknown', { margin: 35 }));
  expect((await foreign.submit('foreign-unknown')).state).toBe('unknown');

  const rotated = { ...binding, apiKeyId: 'rotated-key', generation: 'g2' };
  const reader = new ExecutionCoordinator(file, rotated, limits, new FakeAdapter(), () => 10000);
  closers.push(() => reader.close());
  const status = reader.status();
  expect({
    orders: status.orders.map(order => order.clientId).sort(),
    pendingCount: status.pendingCount,
    reservedMargin: status.reservedMargin,
    alerts: status.alerts.filter(alert => alert.startsWith('RECONCILIATION_REQUIRED:')).sort(),
  }).toEqual({
    orders: ['own-unknown'],
    pendingCount: 1,
    reservedMargin: 20,
    alerts: ['RECONCILIATION_REQUIRED:own-unknown'],
  });
});

test.each([
  { scenario: 'unrelated account', opener: { ...binding, accountId: 'other-account' }, shouldFence: false },
  { scenario: 'same account after key rotation', opener: { ...binding, apiKeyId: 'rotated-key', generation: 'g2' }, shouldFence: true },
])('constructor recovery with $scenario scopes fencing to the account', async ({ opener, shouldFence }) => {
  const file = disk();
  const { c, adapter } = setup({}, file);
  const prepared = c.prepare(intent('waiting'));
  c.prepare(intent('sending'));
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  adapter.handler = async () => {
    await paused;
    return { accepted: true, transactionId: 'tx-sending' };
  };
  const sending = c.submit('sending');
  try {
    expect(adapter.calls).toHaveLength(1);
    expect(c.get('sending')?.state).toBe('submitting');
    const opened = new ExecutionCoordinator(file, opener, limits, new FakeAdapter(), () => 10000);
    closers.push(() => opened.close());

    expect({
      sending: c.get('sending')?.state,
      waiting: c.get('waiting'),
    }).toEqual({
      sending: shouldFence ? 'unknown' : 'submitting',
      waiting: shouldFence ? { ...prepared, localCancelOnly: true } : prepared,
    });
    const { assertCurrentLease } = adapter.calls[0];
    if (shouldFence) expect(assertCurrentLease).toThrow('Stale lease');
    else expect(assertCurrentLease).not.toThrow();
  } finally {
    release();
    await sending;
  }
  expect(c.get('sending')?.state).toBe(shouldFence ? 'unknown' : 'acknowledged');
});

// Signed transaction hash hook: durable before effect, under the current lease, never touching nonce ownership.
const signedHash = '0xsignedhash01';
test('signed hash recorded before a failed send survives restart and leaves the order unknown', async () => {
  const file = disk(); const a = setup({}, file); a.c.prepare(intent());
  a.adapter.handler = async r => { r.recordSignedTransaction!(signedHash); expect(a.c.get('one')?.signedTxHash).toBe(signedHash); throw new Error('timeout after write'); };
  expect(await a.c.submit('one')).toMatchObject({ state: 'unknown', nonce: 40, signedTxHash: signedHash });
  a.c.close();
  const b = new ExecutionCoordinator(file, binding, limits, new FakeAdapter(), () => 10000); closers.push(() => b.close());
  expect(b.get('one')).toMatchObject({ state: 'unknown', signedTxHash: signedHash });
  expect(b.get('one')?.transactionId).toBeUndefined();
});

test('signed hash and transaction ID both persist on acknowledgement', async () => {
  const { c, adapter } = setup(); c.prepare(intent());
  adapter.handler = async r => { r.recordSignedTransaction!(signedHash); r.recordSignedTransaction!(signedHash); return { accepted: true, transactionId: signedHash }; };
  expect(await c.submit('one')).toMatchObject({ state: 'acknowledged', signedTxHash: signedHash, transactionId: signedHash });
  expect(c.get('one')).toMatchObject({ state: 'acknowledged', signedTxHash: signedHash, transactionId: signedHash });
  expect(() => adapter.calls[0].recordSignedTransaction!(signedHash)).toThrow('Stale');
});

test('the hook refuses invalid, conflicting and stale-lease hashes; a refusal makes the send unknown', async () => {
  const refuse = async (call: (r: SendRequest, time: (n: number) => void) => void) => {
    const s = setup(); s.c.prepare(intent()); const errors: string[] = [];
    s.adapter.handler = async r => { try { call(r, s.time); } catch (e) { errors.push((e as Error).message); throw e; } return { accepted: true, transactionId: 'tx-one' }; };
    const order = await s.c.submit('one');
    return { order, errors, c: s.c };
  };
  for (const bad of ['', 'bad hash', 'x'.repeat(257), '0x/../a', 12, null]) {
    const r = await refuse(req => req.recordSignedTransaction!(bad as any));
    expect(r.errors).toEqual(['Invalid signed transaction hash']); expect(r.order.state).toBe('unknown'); expect(r.order.signedTxHash).toBeUndefined();
  }
  const conflict = await refuse(req => { req.recordSignedTransaction!(signedHash); req.recordSignedTransaction!('0xsignedhash02'); });
  expect(conflict.errors).toEqual(['Signed transaction hash already recorded']);
  expect(conflict.order).toMatchObject({ state: 'unknown', signedTxHash: signedHash });
  const stale = await refuse((req, time) => { time(10101); req.recordSignedTransaction!(signedHash); });
  expect(stale.errors).toEqual(['Stale lease/fencing token']); expect(stale.order.signedTxHash).toBeUndefined();
  expect(stale.c.get('one')?.state).toBe('unknown');
});

test('nonce ownership rows are identical with and without the hook', async () => {
  const rows = async (useHook: boolean) => {
    const file = disk(); const s = setup({}, file); s.c.prepare(intent()); s.c.prepare(intent('two'));
    if (useHook) s.adapter.handler = async r => { r.recordSignedTransaction!(`0xhash${r.order.clientId}`); return { accepted: true, transactionId: `tx-${r.order.clientId}` }; };
    await s.c.submit('one'); await s.c.submit('two'); s.c.close();
    const db = new Database(file, { readonly: true });
    try { return { nonces: db.query('SELECT * FROM oms_nonces ORDER BY nonce').all(), high: db.query('SELECT * FROM oms_highwater').all() }; } finally { db.close(); }
  };
  const without = await rows(false), withHook = await rows(true);
  expect(withHook).toEqual(without); expect(without.nonces).toHaveLength(2);
});

test('adapters that ignore the hook behave as before and record no signed hash', async () => {
  const { c, adapter } = setup(); c.prepare(intent());
  expect(await c.submit('one')).toMatchObject({ state: 'acknowledged', transactionId: 'tx-one' });
  expect(typeof adapter.calls[0].recordSignedTransaction).toBe('function');
  expect(c.get('one')?.signedTxHash).toBeUndefined();
});

test('unresolvedSignedTransactions is read-only and reports unknown and lease-expired submitting orders', async () => {
  const file = disk(), { c, adapter, time } = setup({}, file);
  const rows = () => {
    const db = new Database(file, { readonly: true });
    try { return ['oms_orders', 'oms_nonces', 'oms_highwater', 'oms_leases'].map(table => db.query(`SELECT * FROM ${table} ORDER BY 1`).all()); } finally { db.close(); }
  };
  expect(c.unresolvedSignedTransactions()).toEqual([]);
  c.prepare(intent('one'));
  adapter.handler = async r => { r.recordSignedTransaction!('0xsignedhash01'); throw new Error('timeout after write'); };
  expect(await c.submit('one')).toMatchObject({ state: 'unknown', signedTxHash: '0xsignedhash01' });
  c.prepare(intent('two', { side: 'sell', reduceOnly: true }));
  adapter.handler = async () => { throw new Error('dispatch failed before signing'); };
  expect(await c.submit('two')).toMatchObject({ state: 'unknown' });
  const sorted = () => c.unresolvedSignedTransactions().sort((a, b) => a.clientId.localeCompare(b.clientId));
  const before = rows();
  expect(sorted()).toEqual([{ clientId: 'one', signedTxHash: '0xsignedhash01', reduceOnly: false }, { clientId: 'two', signedTxHash: null, reduceOnly: true }]);
  expect(rows()).toEqual(before);
  // A live submitting order is excluded; once its lease expires it is reported, still without any write.
  c.prepare(intent('three', { side: 'sell', reduceOnly: true, quantity: 4 }));
  let during: unknown[] = [], expired: unknown[] = [], unchanged = false;
  adapter.handler = async () => {
    during = c.unresolvedSignedTransactions().map(o => o.clientId).sort();
    time(10000 + limits.leaseTtlMs);
    const snap = rows(); expired = c.unresolvedSignedTransactions().map(o => o.clientId).sort(); unchanged = JSON.stringify(rows()) === JSON.stringify(snap);
    throw new Error('timeout');
  };
  await c.submit('three');
  expect(during).toEqual(['one', 'two']); expect(expired).toEqual(['one', 'three', 'two']); expect(unchanged).toBe(true);
});
