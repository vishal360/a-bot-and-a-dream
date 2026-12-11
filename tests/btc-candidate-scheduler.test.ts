import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatorDigest } from '../src/btc-execution-evaluator';
import { ExecutionRisk } from '../src/execution-risk';
import { LighterStream, type StreamSocket } from '../src/lighter-stream';
import { Operations } from '../src/operations';
import { Paper } from '../src/paper';
import { setPaperAutomationEnabled } from '../src/paper-automation-authorization';
import { BTC_FIXTURE_DEPTH, BTC_FIXTURE_MARKET } from '../src/paper-parity-fixture';
import { Store } from '../src/store';
import { BtcFixtureScheduler, type FixtureSignal } from './fixtures/btc-candidate-scheduler';

const close = Date.parse('2026-11-29T10:00:00Z');
const hour = 3600_000;
const signal = (target: FixtureSignal['target'] = 'long', receivedMs = close): FixtureSignal =>
  ({ target, receivedMs, candleSha256: 'a'.repeat(64) });

async function open(path: string, initial: boolean) {
  const store = new Store(path);
  const socket: StreamSocket = { readyState: 1, onopen: null, onclose: null, onmessage: null, onerror: null, send() {}, close() {} };
  const stream = new LighterStream(store, { connect: () => socket, clock: () => ({ wall: Date.now(), mono: Date.now() - close + 10_000 }),
    marketStats: true, onUpdate: () => paper.onFeedUpdate(), tickMs: 60_000 });
  const request: typeof fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
    if (new URL(String(url)).pathname !== '/api/v1/orderBookDetails') throw new Error('Unserved offline request: ' + url);
    return Response.json({ code: 200, order_book_details: [BTC_FIXTURE_MARKET] });
  }, { preconnect() { throw new Error('Offline fixture'); } });
  new Operations(store, {} as never, request);
  new ExecutionRisk(store);
  const paper = new Paper(store, request, stream);
  const emit = (frame: unknown) => socket.onmessage?.call(socket as WebSocket, { data: JSON.stringify(frame) } as MessageEvent);
  const book = (nonce: number, bestAskSize = BTC_FIXTURE_DEPTH.asks[0].remaining_base_amount,
    bestBidSize = BTC_FIXTURE_DEPTH.bids[0].remaining_base_amount) => {
    const side = (levels: typeof BTC_FIXTURE_DEPTH.asks) => levels.map(l => ({ price: l.price, size: l.remaining_base_amount }));
    const bids = side(BTC_FIXTURE_DEPTH.bids);
    bids[0].size = bestBidSize;
    const asks = side(BTC_FIXTURE_DEPTH.asks);
    asks[0].size = bestAskSize;
    emit({ type: nonce === 1 ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', timestamp: Date.now(),
      order_book: { code: 0, nonce, begin_nonce: nonce - 1, bids, asks } });
    emit({ type: 'update/market_stats', channel: 'market_stats:1', timestamp: Date.now(), market_stats: {
      market_id: 1, symbol: 'BTC', mark_price: '100000', index_price: '100000', last_trade_price: '100000',
      funding_rate: '0.001', current_funding_rate: '0.001', funding_timestamp: Date.now() - hour } });
  };
  try {
    await paper.refreshMetadata();
    stream.start();
    socket.onopen?.call(socket as WebSocket, {} as Event);
    book(1);
    if (initial) {
      paper.setFeeProfile({ tier: 'standard' });
      store.set('allocationPct', 100);
      paper.configure({ enabled: true });
      setPaperAutomationEnabled(store, 'fleet', true);
    }
    const scheduler = new BtcFixtureScheduler(store, paper, stream, close);
    return { scheduler, store, stream, paper, book, stop: () => { stream.stop(); store.db.close(); } };
  } catch (error) { stream.stop(); store.db.close(); throw error; }
}

let root: string | undefined;
let f: Awaited<ReturnType<typeof open>> | undefined;
const start = async (now = close) => {
  setSystemTime(new Date(now));
  root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-btc-scheduler-'));
  const path = join(root, 'fixture.sqlite');
  f = await open(path, true);
  return { session: f, restart: async () => { f!.stop(); f = undefined; return f = await open(path, false); } };
};
afterEach(() => {
  try { f?.stop(); } finally {
    f = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
    setSystemTime();
  }
});

test('concurrent ticks claim once, observe a real frozen IOC and read it back after SQLite/Paper reopen', async () => {
  const { session, restart } = await start();
  const dispatch = spyOn(session.paper, 'botOrder');
  const first = session.scheduler.tick(close, signal());
  expect(await session.scheduler.tick(close, signal())).toMatchObject({ status: 'unknown' });
  setSystemTime(new Date(close + 300));
  session.book(2);
  const result = await first;
  expect(result).toMatchObject({ status: 'paper-terminal', paperStatus: 'filled', attemptKey: expect.any(String) });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(session.paper.orders()).toMatchObject([{ id: result.attemptKey, observationId: expect.any(String), reservationObservationId: expect.any(String) }]);
  const reopened = await restart();
  const repeated = spyOn(reopened.paper, 'botOrder');
  expect(await reopened.scheduler.tick(close, signal())).toEqual(result);
  expect(reopened.paper.summary().positions[0].quantity).toBe(.01);
  setSystemTime(new Date(close + hour));
  reopened.book(2);
  expect(await reopened.scheduler.tick(close + hour, signal('long', close + hour))).toMatchObject({ status: 'blocked' });
  expect(repeated).not.toHaveBeenCalled();
});

async function loseAcknowledgment(partial = false) {
  const { session, restart } = await start();
  const realSubmit = session.paper.botOrder.bind(session.paper);
  const dispatch = spyOn(session.paper, 'botOrder').mockImplementation(async body => {
    await realSubmit(body);
    throw new Error('Injected lost acknowledgement');
  });
  const first = session.scheduler.tick(close, signal());
  expect(session.scheduler.reconcile(close).status).toBe('unknown'); // In flight.
  setSystemTime(new Date(close + 300));
  session.book(2, partial ? '0.005' : undefined);
  const unknown = await first;
  expect(unknown.status).toBe('unknown');
  expect(typeof unknown.attemptKey).toBe('string');
  expect(session.paper.orders()[0].status).toBe(partial ? 'partial-canceled' : 'filled');
  expect(dispatch).toHaveBeenCalledTimes(1);
  return { session, restart, unknown };
}

test('only explicit recovered fill evidence seals a lost acknowledgement, once across reopens', async () => {
  const { session, restart, unknown } = await loseAcknowledgment();
  expect(session.scheduler.reconcile(close)).toEqual(unknown);
  setSystemTime(new Date(close + hour));
  session.book(3);
  const blocked = await session.scheduler.tick(close + hour, signal('long', close + hour));
  expect(blocked).toMatchObject({ status: 'blocked', reason: 'Unresolved prior attempt' });
  const reopened = await restart();
  const dispatch = spyOn(reopened.paper, 'botOrder');
  expect(await reopened.scheduler.tick(close, signal())).toEqual(unknown);
  const terminal = reopened.scheduler.reconcile(close);
  expect(terminal).toEqual({ ...unknown, status: 'paper-terminal', paperStatus: 'filled', reason: 'Reconciled committed Paper fill' });
  const changes = () => reopened.store.db.query('SELECT total_changes() AS n').get();
  const before = changes();
  expect(reopened.scheduler.reconcile(close)).toEqual(terminal);
  expect(changes()).toEqual(before);
  expect(await reopened.scheduler.tick(close + hour, null)).toEqual(blocked);
  expect(dispatch).not.toHaveBeenCalled();
  const again = await restart();
  expect(await again.scheduler.tick(close, signal())).toEqual(terminal);
  expect(again.scheduler.position().quantity).toBe(.01);
  expect(again.paper.orders()).toHaveLength(1);
});

test('a recovered partial fill preserves its canceled remainder', async () => {
  const { restart } = await loseAcknowledgment(true);
  const reopened = await restart();
  expect(reopened.scheduler.reconcile(close)).toMatchObject({ status: 'paper-terminal', paperStatus: 'partial-canceled' });
  expect(reopened.paper.orders()[0].canceled).toBe(.005);
  expect(reopened.scheduler.position().quantity).toBe(.005);
});

for (const defect of ['generation', 'intent', 'ambiguous order', 'duplicate settlement audit', 'malformed audit', 'changed settled status', 'fill actor', 'missing book', 'legacy claim'] as const) {
  test('lost acknowledgement stays unknown with ' + defect, async () => {
    const { session, restart, unknown } = await loseAcknowledgment();
    const db = session.store.db, id = unknown.attemptKey!;
    if (defect === 'missing book') {
      db.query('DELETE FROM paper_observations WHERE id=?').run(session.paper.orders()[0].observationId);
    } else if (defect === 'legacy claim') {
      const context = JSON.parse((db.query('SELECT context_json FROM btc_fixture_decisions').get() as { context_json: string }).context_json);
      delete context.claim;
      const legacyId = 'fixture-' + evaluatorDigest({ decisionId: unknown.decisionId, attempt: 1 });
      unknown.attemptKey = legacyId;
      db.query('UPDATE btc_fixture_decisions SET attempt_key=?, context_json=?, context_sha256=?, result_json=?')
        .run(legacyId, JSON.stringify(context), evaluatorDigest(context), JSON.stringify(unknown));
      db.query("UPDATE paper_orders SET id=?,payload=json_set(payload,'$.id',?) WHERE id=?").run(legacyId, legacyId, id);
      db.query("UPDATE fills SET id=?,payload=json_set(payload,'$.id',?) WHERE id=?").run(legacyId, legacyId, id);
    } else if (defect === 'duplicate settlement audit') {
      db.exec("INSERT INTO audit(time,action,detail) SELECT time,action,detail FROM audit WHERE action='MAINNET_PAPER_FILL'");
    } else if (defect === 'malformed audit') {
      db.exec("UPDATE audit SET detail='{' WHERE action='MAINNET_PAPER_FILL'");
    } else if (defect === 'fill actor') {
      db.query("UPDATE fills SET payload=json_set(payload,'$.botId','fleet-other') WHERE id=?").run(id);
    } else if (defect === 'ambiguous order') {
      db.query("INSERT INTO paper_orders SELECT 'other-row',payload FROM paper_orders WHERE id=?").run(id);
    } else if (defect !== 'changed settled status') {
      const field = defect === 'intent' ? '$.intent.reason' : '$.generation';
      db.query('UPDATE paper_orders SET payload=json_set(payload,?,?) WHERE id=?').run(field, 'different', id);
    }
    const reopened = await restart();
    if (defect === 'changed settled status') {
      // The startup recovery flag alone is stale after a subsequent evidence change.
      reopened.store.db.query("UPDATE paper_orders SET payload=json_set(payload,'$.status','partial-canceled') WHERE id=?").run(id);
    }
    if (defect === 'legacy claim') expect(reopened.store.get('paperOrderRecovery').status).toBe('reconciled');
    const dispatch = spyOn(reopened.paper, 'botOrder');
    expect(reopened.scheduler.reconcile(close)).toEqual(unknown);
    expect(await reopened.scheduler.tick(close, signal())).toEqual(unknown);
    setSystemTime(new Date(close + hour));
    expect(await reopened.scheduler.tick(close + hour, null)).toMatchObject({ status: 'blocked', reason: 'Unresolved prior attempt' });
    expect(dispatch).not.toHaveBeenCalled();
  });
}

test('an unacknowledged no-fill rejection remains unknown after recovery', async () => {
  const { session, restart } = await start();
  const submit = session.paper.botOrder.bind(session.paper);
  spyOn(session.paper, 'botOrder').mockImplementation(async body => {
    await submit(body);
    throw new Error('Lost rejection');
  });
  const pending = session.scheduler.tick(close, signal());
  session.stream.stop();
  const unknown = await pending;
  expect(unknown.status).toBe('unknown');
  expect(session.paper.orders()[0].status).toBe('rejected');
  const reopened = await restart();
  expect(reopened.store.get('paperOrderRecovery').status).toBe('reconciled');
  expect(reopened.scheduler.reconcile(close)).toEqual(unknown);
});

test('no durable Paper order after claim never implies permission to retry', async () => {
  const { session, restart } = await start();
  spyOn(session.paper, 'botOrder').mockRejectedValue(new Error('Injected before Paper claim'));
  const unknown = await session.scheduler.tick(close, signal());
  const reopened = await restart();
  const dispatch = spyOn(reopened.paper, 'botOrder');
  expect(unknown.status).toBe('unknown');
  expect(reopened.scheduler.reconcile(close)).toEqual(unknown);
  expect(await reopened.scheduler.tick(close, signal())).toEqual(unknown);
  expect(reopened.paper.orders()).toHaveLength(0);
  expect(dispatch).not.toHaveBeenCalled();
});

for (const outcome of ['no-trade', 'missed', 'late'] as const) {
  test('fixture seals ' + outcome + ' without a Paper attempt or later backfill', async () => {
    const { session } = await start();
    expect(await session.scheduler.tick(close, null)).toMatchObject({ status: 'awaiting' });
    if (outcome !== 'no-trade') {
      setSystemTime(new Date(close + 4700));
      session.book(2);
    }
    const receipt = outcome === 'missed' ? null : signal(outcome === 'late' ? 'long' : 'flat', Date.now());
    const result = await session.scheduler.tick(close, receipt);
    expect(result).toMatchObject({ status: outcome, attemptKey: null });
    expect(await session.scheduler.tick(close, receipt)).toEqual(result);
    if (receipt) {
      await expect(session.scheduler.tick(close, { ...receipt, candleSha256: 'b'.repeat(64) })).rejects.toThrow('Conflicting receipt');
    } else {
      expect(await session.scheduler.tick(close, signal())).toEqual(result);
    }
    expect(session.paper.orders()).toHaveLength(0);
  });
}
for (const change of ['reauthorize', 'halt-reset', 'disconnect'] as const) {
  test('fixture invalidates dispatch after ' + change, async () => {
    const { session } = await start();
    if (change === 'reauthorize') {
      setPaperAutomationEnabled(session.store, 'fleet', false);
      setPaperAutomationEnabled(session.store, 'fleet', true);
    } else if (change === 'halt-reset') {
      session.store.halt();
      session.store.reset();
    } else session.stream.stop();
    expect(await session.scheduler.tick(close, signal())).toMatchObject({ status: 'blocked', attemptKey: null });
    expect(session.paper.orders()).toHaveLength(0);
  });
}

for (const interruption of ['pause-resume', 'disconnect'] as const) {
  test('pending fixture IOC stays unfilled after ' + interruption, async () => {
    const { session } = await start();
    const attempt = session.scheduler.tick(close, signal());
    expect(session.paper.orders()[0].status).toBe('pending');
    if (interruption === 'pause-resume') {
      setPaperAutomationEnabled(session.store, 'fleet', false);
      setPaperAutomationEnabled(session.store, 'fleet', true);
      setSystemTime(new Date(close + 300));
      session.book(2);
    } else {
      session.stream.stop();
    }
    const result = await attempt;
    expect(result).toMatchObject({ status: 'paper-terminal', paperStatus: 'rejected' });
    expect(session.paper.summary().fillCount).toBe(0);
    expect(await session.scheduler.tick(close, signal())).toEqual(result);
    expect(session.paper.orders()).toHaveLength(1);
  });
}

test('clock regression between receipt checks invalidates the bound fixture', async () => {
  const { session } = await start();
  setSystemTime(new Date(close + 100));
  expect((await session.scheduler.tick(close, null)).status).toBe('awaiting');
  setSystemTime(new Date(close + 99));
  expect(await session.scheduler.tick(close, signal())).toMatchObject({ status: 'blocked', reason: 'Fixture wall clock regressed' });
  setSystemTime(new Date(close + hour));
  expect(await session.scheduler.tick(close + hour, null)).toMatchObject({ status: 'blocked', reason: 'Fixture wall clock regressed' });
  expect(session.paper.orders()).toHaveLength(0);
});


for (const check of ['sealed replay', 'future poll'] as const) {
  test('clock regression on ' + check + ' fences the next due slot', async () => {
    // Start just before the second close so its book remains eligible throughout.
    const next = close + hour;
    const { session } = await start(next - 100);
    setSystemTime(new Date(next - 90));
    const sealed = await session.scheduler.tick(close, null);
    expect(sealed.status).toBe('missed');
    if (check === 'sealed replay') {
      setSystemTime(new Date(next - 91));
      expect(await session.scheduler.tick(close, null)).toEqual(sealed);
    } else {
      setSystemTime(new Date(next - 50));
      expect((await session.scheduler.tick(next, null)).status).toBe('awaiting');
      setSystemTime(new Date(next - 51));
      expect((await session.scheduler.tick(next, null)).status).toBe('awaiting');
    }
    setSystemTime(new Date(next));
    session.book(2);
    const decision = session.scheduler.tick(next, signal('long', next));
    setSystemTime(new Date(next + 300));
    session.book(3);
    expect(await decision).toMatchObject({
      status: 'blocked', reason: 'Fixture wall clock regressed', attemptKey: null });
    expect(session.paper.orders()).toHaveLength(0);
  });
}

test('position age starts at settlement and survives a feed outage and Paper reopen', async () => {
  const { session, restart } = await start();
  const pending = session.scheduler.tick(close, signal());
  expect(session.scheduler.position()).toEqual({ quantity: 0, openingFillId: null, openedAtMs: null, ageMs: null });
  const openedAtMs = close + 350;
  setSystemTime(new Date(openedAtMs));
  session.book(2);
  const entry = await pending;
  expect(entry.paperStatus).toBe('filled');
  const opened = { quantity: .01, openingFillId: entry.attemptKey, openedAtMs };
  expect(session.scheduler.position()).toEqual({ ...opened, ageMs: 0 });

  setSystemTime(new Date(close + hour));
  session.book(3);
  expect(await session.scheduler.tick(close + hour, signal('long', close + hour))).toMatchObject({
    status: 'blocked', reason: 'Fixture book continuity changed', attemptKey: null });
  const snapshot = { ...opened, ageMs: hour - 350 };
  expect(session.scheduler.position()).toEqual(snapshot);
  const reopened = await restart();
  expect(reopened.scheduler.position()).toEqual(snapshot);
  expect(reopened.paper.orders()).toHaveLength(1);
});

test('partial reduction preserves position age; flatten and re-entry start a new episode', async () => {
  const { session } = await start();
  const entry = session.scheduler.tick(close, signal());
  setSystemTime(new Date(close + 300));
  session.book(2);
  const first = await entry;
  expect(first.paperStatus).toBe('filled');

  const execution = session.paper.orders()[0].intent.btcExecution;
  let nonce = 2;
  // Other Paper actors share this BTC position. Drive each IOC with local book updates.
  const fill = async (id: string, side: 'buy' | 'sell', quantity: number, submitMs: number) => {
    setSystemTime(new Date(submitMs));
    session.book(++nonce);
    const pending = session.paper.botOrder({ id, side, quantity, symbol: 'BTC', leverage: 1,
      botId: 'fleet-secondary-fixture', reason: 'Position age fixture', btcExecution: { ...execution, deadlineMs: submitMs + 5000 } });
    setSystemTime(new Date(submitMs + 300));
    session.book(++nonce);
    expect(await pending).toMatchObject({ status: 'filled' });
  };
  await fill('partial-reduction', 'sell', .004, close + 2000);
  expect(session.scheduler.position()).toEqual({ quantity: .006, openingFillId: first.attemptKey, openedAtMs: close + 300, ageMs: 2000 });
  await fill('remaining-reduction', 'sell', .006, close + 4000);
  expect(session.scheduler.position()).toEqual({ quantity: 0, openingFillId: null, openedAtMs: null, ageMs: null });
  await fill('second-opening', 'buy', .005, close + 6000);
  expect(session.scheduler.position()).toEqual({ quantity: .005, openingFillId: 'second-opening', openedAtMs: close + 6300, ageMs: 0 });
});

test('a partial exit spends the whole grant; a lost acknowledgement needs the spent-grant receipt on reopen', async () => {
  const { session, restart } = await start();
  const opened = await session.paper.botOrder({ id: 'partial-exit-seed', side: 'buy', symbol: 'BTC', quantity: .008,
    leverage: 1, botId: 'fleet-btc-scheduler-fixture', reason: 'Fixture long' });
  expect(opened.status).toBe('filled');
  setSystemTime(new Date(close + 1200));
  session.book(2);
  const grant = session.scheduler.grantReduction(close, close + 2000);
  const submit = session.paper.botOrder.bind(session.paper);
  spyOn(session.paper, 'botOrder').mockImplementation(async intent => {
    await submit(intent);
    throw new Error('Lost exit acknowledgement');
  });
  const pending = session.scheduler.tick(close, signal('flat'), grant);
  setSystemTime(new Date(close + 1500));
  session.book(3, undefined, '0.003');
  const unknown = await pending;
  expect(unknown.status).toBe('unknown');
  expect(session.paper.orders().find(o => o.id === unknown.attemptKey)).toMatchObject({ status: 'partial-canceled' });
  expect(session.scheduler.position().quantity).toBe(.005);
  expect(session.store.db.query('SELECT consumed_fill FROM btc_fixture_reductions WHERE id=?').get(grant))
    .toEqual({ consumed_fill: unknown.attemptKey });
  const reopened = await restart();
  const resend = spyOn(reopened.paper, 'botOrder');
  // Missing independent consumption evidence must fail closed, even with a proven sell.
  reopened.store.db.query('UPDATE btc_fixture_reductions SET consumed_fill=NULL WHERE id=?').run(grant);
  expect(reopened.scheduler.reconcile(close)).toEqual(unknown);
  reopened.store.db.query('UPDATE btc_fixture_reductions SET consumed_fill=? WHERE id=?').run(unknown.attemptKey, grant);
  expect(reopened.scheduler.reconcile(close)).toMatchObject({ status: 'paper-terminal', paperStatus: 'partial-canceled' });
  expect(await reopened.scheduler.tick(close, signal('flat'), grant)).toMatchObject({ paperStatus: 'partial-canceled' });
  expect(resend).not.toHaveBeenCalled();
  expect(reopened.scheduler.position().quantity).toBe(.005);
});

for (const botId of ['fleet-btc-scheduler-fixture', 'fleet-secondary-fixture']) {
  test('flat target lacks separate exit authority for a position opened by ' + botId, async () => {
    const { session, restart } = await start();
    const opened = await session.paper.botOrder({ id: 'prior-btc-entry', symbol: 'BTC', side: 'buy',
      quantity: .005, leverage: 1, botId, reason: 'Seed a reconciled Paper long' });
    expect(opened.status).toBe('filled');
    setSystemTime(new Date(close + 900));
    session.book(2);
    const dispatch = spyOn(session.paper, 'botOrder');
    const result = await session.scheduler.tick(close, signal('flat'));
    expect(result).toMatchObject({ status: 'blocked', reason: 'Separate reduction authority required', attemptKey: null });
    expect(dispatch).not.toHaveBeenCalled();
    const reopened = await restart();
    expect(await reopened.scheduler.tick(close, signal('flat'))).toEqual(result);
    expect(reopened.scheduler.position()).toMatchObject({ quantity: .005, openingFillId: opened.id });
    expect(reopened.paper.orders()).toHaveLength(1);
  });
}

test('a hold decision seals the shared position age without claiming an attempt', async () => {
  const { session } = await start();
  const manual = await session.paper.order({ id: 'manual-btc-entry', symbol: 'BTC', side: 'buy', quantity: .005, leverage: 1 });
  expect(manual.status).toBe('filled');
  setSystemTime(new Date(close + 900));
  session.book(2);
  expect(await session.scheduler.tick(close, signal())).toMatchObject({ status: 'no-trade', reason: 'Already long', attemptKey: null });
  const row = session.store.db.query<{ context_json: string }, [number]>(
    'SELECT context_json FROM btc_fixture_decisions WHERE close_ms=?').get(close)!;
  expect(JSON.parse(row.context_json).observedBtcPosition).toEqual({
    quantity: .005, openingFillId: manual.id, openedAtMs: close, ageMs: 900 });
  expect(session.paper.orders()).toHaveLength(1);
});

for (const missing of ['fill', 'execution book'] as const) {
  test('position snapshot refuses a restart missing the committed ' + missing, async () => {
    const { session, restart } = await start();
    const pending = session.scheduler.tick(close, signal());
    setSystemTime(new Date(close + 300));
    session.book(2);
    const entry = await pending;
    expect(entry.paperStatus).toBe('filled');
    const order = session.paper.orders()[0];
    if (missing === 'fill') {
      session.store.db.query("DELETE FROM fills WHERE account='paper-mainnet' AND id=?").run(order.id);
    } else {
      session.store.db.query('DELETE FROM paper_observations WHERE id=?').run(order.observationId);
    }

    const reopened = await restart();
    const recovery = reopened.store.get('paperOrderRecovery');
    expect(recovery.status).toBe('blocked');
    const reason = missing === 'fill' ? 'terminal/fill mismatch' : 'missing execution evidence';
    expect(recovery.issues).toContain(order.id + ': ' + reason);
    // The ledger alone still reports a plausible quantity in both cases.
    expect(reopened.paper.summary().positions[0]?.quantity ?? 0).toBe(missing === 'fill' ? 0 : .01);
    expect(() => reopened.scheduler.position()).toThrow('Paper order reconciliation required');
    expect(await reopened.scheduler.tick(close, signal())).toEqual(entry);
    expect(reopened.paper.orders()).toHaveLength(1);
  });
}


type SchedulerSession = Awaited<ReturnType<typeof open>>;
const fixtureActor = 'fleet-btc-scheduler-fixture';
const submitExitMs = close + 1200;

async function seedReductionPosition(session: SchedulerSession, botId = fixtureActor) {
  const order = await session.paper.botOrder({ id: 'entry-' + botId, symbol: 'BTC', side: 'buy',
    quantity: .005, leverage: 1, botId, reason: 'Seed BTC reduction fixture' });
  expect(order.status).toBe('filled');
  return order.id as string;
}

function reductionRow(session: SchedulerSession, id: string) {
  return session.store.db.query<{ attempt_key: string | null; consumed_fill: string | null }, [string]>(
    'SELECT attempt_key,consumed_fill FROM btc_fixture_reductions WHERE id=?').get(id);
}

async function startReduction(expiresMs = close + 5000) {
  const fixture = await start();
  const { session } = fixture;
  const entryId = await seedReductionPosition(session);
  setSystemTime(new Date(submitExitMs));
  session.book(2);
  const grant = session.scheduler.grantReduction(close, expiresMs);
  expect(reductionRow(session, grant)).toEqual({ attempt_key: null, consumed_fill: null });
  return { ...fixture, entryId, grant };
}

test('a granted flat target settles exactly the owned BTC and replays once across restart', async () => {
  const { session, restart, grant } = await startReduction();
  const dispatch = spyOn(session.paper, 'botOrder');
  const flat = signal('flat');
  const pending = session.scheduler.tick(close, flat, grant);
  const claimed = await session.scheduler.tick(close, flat, grant);
  expect(claimed).toMatchObject({ status: 'unknown', attemptKey: expect.any(String) });
  expect(reductionRow(session, grant)).toEqual({ attempt_key: claimed.attemptKey, consumed_fill: null });
  expect(dispatch.mock.calls[0][0]).toMatchObject({ id: claimed.attemptKey, botId: fixtureActor,
    symbol: 'BTC', side: 'sell', quantity: .005, leverage: 1, btcExecution: { latencyMs: 300, maxDepthLevels: 1 } });
  setSystemTime(new Date(submitExitMs + 300));
  session.book(3);
  const result = await pending;
  expect(result).toMatchObject({ status: 'paper-terminal', paperStatus: 'filled', attemptKey: claimed.attemptKey });
  const consumed = { attempt_key: claimed.attemptKey, consumed_fill: claimed.attemptKey };
  expect(reductionRow(session, grant)).toEqual(consumed);
  expect(await session.scheduler.tick(close, flat, grant)).toEqual(result);
  expect(dispatch).toHaveBeenCalledTimes(1);

  const reopened = await restart();
  expect(reopened.store.get('paperOrderRecovery').status).toBe('reconciled');
  const repeat = spyOn(reopened.paper, 'botOrder');
  expect(await reopened.scheduler.tick(close, flat, grant)).toEqual(result);
  expect(repeat).not.toHaveBeenCalled();
  expect(reductionRow(reopened, grant)).toEqual(consumed);
  const sells = reopened.store.db.query(`SELECT id,json_extract(payload,'$.botId') AS actor,
    json_extract(payload,'$.quantity') AS quantity,json_extract(payload,'$.settlement.effect') AS effect
    FROM fills WHERE account='paper-mainnet' AND json_extract(payload,'$.side')='sell'`).all();
  expect(sells).toEqual([{ id: claimed.attemptKey, actor: fixtureActor, quantity: .005, effect: 'reduce' }]);
  expect(reopened.scheduler.position().quantity).toBe(0);
  expect(reopened.paper.orders()).toHaveLength(2);
});

for (const defect of ['halt-reset', 'exclusive expiry', 'wrong actor', 'reserved actor changed', 'wrong quantity', 'intervening buy', 'post-fill abort'] as const) {
  test('claimed reduction leaves no sale or spent grant after ' + defect, async () => {
    const settlementMs = submitExitMs + 300;
    const { session, grant, entryId } = await startReduction(defect === 'exclusive expiry' ? settlementMs : close + 5000);
    const { db } = session.store;
    const submit = session.paper.botOrder.bind(session.paper);
    if (defect === 'wrong actor' || defect === 'wrong quantity') {
      // Keep the claimed id: an unrelated actor or smaller, still-reducing IOC must not spend its grant.
      spyOn(session.paper, 'botOrder').mockImplementation(body => submit(defect === 'wrong actor'
        ? { ...body, botId: 'fleet-secondary-fixture' } : { ...body, quantity: .004 }));
    }
    const flat = signal('flat');
    const pending = session.scheduler.tick(close, flat, grant);
    await Bun.sleep(0); // Let Paper reserve the IOC before changing the fixture during latency.
    const order = session.paper.orders().find(o => o.side === 'sell');
    expect(order).toMatchObject({ status: 'pending', effect: 'reduce', reservationObservationId: expect.any(String) });
    expect(reductionRow(session, grant)).toEqual({ attempt_key: order.id, consumed_fill: null });
    setSystemTime(new Date(submitExitMs + 100));
    if (defect === 'halt-reset') {
      session.store.halt();
      session.store.reset();
    } else if (defect === 'reserved actor changed') {
      // The in-memory submitted order remains unchanged; the durable actor no longer agrees.
      db.query("UPDATE paper_orders SET payload=json_set(payload,'$.intent.botId','fleet-secondary-fixture') WHERE id=?")
        .run(order.id);
    } else if (defect === 'intervening buy') {
      // Preserve the original buy economics and owner. The claimed sell remains a legal reduction.
      const stamp = new Date().toISOString();
      db.query(`INSERT INTO fills(account,id,time,payload) SELECT account,?,?,
        json_set(payload,'$.id',?,'$.time',?) FROM fills WHERE account='paper-mainnet' AND id=?`)
        .run('extra-fixture-entry', stamp, 'extra-fixture-entry', stamp, entryId);
      expect(session.scheduler.position().quantity).toBe(.01);
    } else if (defect === 'post-fill abort') {
      // Fail after the matching transaction has inserted the fill and the grant has been consumed.
      db.exec(`CREATE TRIGGER abort_reduction_audit BEFORE INSERT ON audit WHEN NEW.action='MAINNET_PAPER_FILL'
        AND EXISTS (SELECT 1 FROM btc_fixture_reductions g JOIN fills f ON f.id=g.consumed_fill
          WHERE g.attempt_key=json_extract(NEW.detail,'$.id') AND g.consumed_fill=g.attempt_key
            AND f.account='paper-mainnet' AND json_extract(f.payload,'$.side')='sell')
        BEGIN SELECT RAISE(ABORT,'Injected post-fill failure'); END`);
    }
    const fills = () => db.query("SELECT * FROM fills WHERE account='paper-mainnet' ORDER BY rowid").all();
    const liquidity = () => db.query('SELECT * FROM paper_liquidity ORDER BY key').all();
    const before = fills(), depth = liquidity();
    setSystemTime(new Date(settlementMs));
    session.book(3);
    const result = await pending;
    const rejected = session.paper.orders().find(o => o.id === order.id);
    expect(rejected).toMatchObject({ status: 'rejected', filled: 0 });
    expect(rejected.error).toContain(defect === 'post-fill abort' ? 'Injected post-fill failure' : 'Fixture reduction grant not current at fill');
    expect(reductionRow(session, grant)).toEqual({ attempt_key: order.id, consumed_fill: null });
    expect(fills()).toEqual(before);
    expect(liquidity()).toEqual(depth);
    expect(db.query("SELECT 1 FROM audit WHERE action='MAINNET_PAPER_FILL' AND json_extract(detail,'$.id')=?").all(order.id)).toEqual([]);
    expect(await session.scheduler.tick(close, flat, grant)).toEqual(result);
    expect(session.paper.orders()).toHaveLength(2);
  });
}

test('reopening does not renew an unclaimed reduction grant', async () => {
  const { restart, grant } = await startReduction();
  const reopened = await restart();
  expect(reopened.store.db.query('SELECT id FROM btc_fixture_current_reductions WHERE id=?').get(grant)).toBeNull();
  const dispatch = spyOn(reopened.paper, 'botOrder');
  expect(await reopened.scheduler.tick(close, signal('flat'), grant)).toMatchObject({ status: 'blocked', attemptKey: null });
  expect(dispatch).not.toHaveBeenCalled();
  expect(reopened.scheduler.position().quantity).toBe(.005);
});

for (const ownership of ['foreign', 'mixed'] as const) {
  test('cannot issue reduction authority for a ' + ownership + ' BTC position', async () => {
    const { session } = await start();
    if (ownership === 'mixed') {
      await seedReductionPosition(session);
      setSystemTime(new Date(submitExitMs));
      session.book(2);
    }
    await seedReductionPosition(session, 'fleet-secondary-fixture');
    expect(session.scheduler.position().quantity).toBe(ownership === 'mixed' ? .01 : .005);
    expect(() => session.scheduler.grantReduction(close, close + 5000)).toThrow();
    expect(session.store.db.query('SELECT id FROM btc_fixture_reductions').all()).toEqual([]);
    expect(await session.scheduler.tick(close, signal('flat'))).toMatchObject({ status: 'blocked', attemptKey: null });
    expect(session.paper.orders().every(o => o.side === 'buy')).toBe(true);
  });
}
