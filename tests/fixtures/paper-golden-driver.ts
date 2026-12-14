// Isolation: each run uses a fresh mkdtemp fixture.sqlite under the OS temp root, removed in finally; the injected
// request serves only static fixture paths, so no run reaches the network or touches operator data.
import { setSystemTime, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store';
import { Operations } from '../../src/operations';
import { ExecutionRisk } from '../../src/execution-risk';
import { Paper } from '../../src/paper';
import { lighterHosts } from '../../src/lighter';
import { LighterStream, type StreamSocket } from '../../src/lighter-stream';
import { parityDigest } from '../../src/paper-parity';
import { observedTraceFromPaperStore, parityOrderId } from '../../src/paper-parity-paper';
import { assertFixtureDbPath, BTC_FIXTURE_DEPTH, BTC_FIXTURE_FUNDING, BTC_FIXTURE_MARKET, BTC_FIXTURE_PLAN, BTC_FIXTURE_SESSION, BTC_PARITY_VENUE } from '../../src/paper-parity-fixture';
import { canonicalPaperLedger, canonicalPaperLedgerBytes } from './paper-ledger-canonical';

/** Every Paper the driver builds goes through this factory, so a later plan can run a venue arm without editing the driver. */
export type PaperFactory = (store: Store, request: typeof fetch, stream?: LighterStream) => Paper;
export const legacyPaper: PaperFactory = (s, r, st) => new Paper(s, r, st);

export type GoldenArm = 'rest' | 'restart' | 'stream';
export type GoldenRun = {
  canonical: string;
  /** sha256 hex of the UTF-8 canonical bytes (equal to parityDigest of the canonical object). */
  sha256: string;
  rowCounts: Record<string, number>;
  /** Restart arm only: rows added by the repeated settleFunding after the post-funding reopen. */
  fundingRetry?: { addedRows: number; addedAuditRows: number };
};

export const GOLDEN_START = '2026-01-01T00:10:00.000Z';
const HOUR = 3_600_000, ORDER_GAP_MS = 1050;

// Copied verbatim from src/paper-parity-fixture.ts (not exported there), including the lighterHosts.mainnet host check.
function offlineRequest(served: string[]) {
  return Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (!url.startsWith(lighterHosts.mainnet + '/')) throw new Error('Offline fixture: unexpected host');
    const path = url.slice(lighterHosts.mainnet.length), parsed = new URL(url);
    served.push(parsed.pathname);
    if (path === '/api/v1/orderBookDetails') return Response.json({ code: 200, order_book_details: [{ ...BTC_FIXTURE_MARKET }] });
    if (path === `/api/v1/orderBookOrders?market_id=${BTC_FIXTURE_MARKET.market_id}&limit=100`) return Response.json({ code: 200, asks: BTC_FIXTURE_DEPTH.asks.map(l => ({ ...l })), bids: BTC_FIXTURE_DEPTH.bids.map(l => ({ ...l })) });
    if (parsed.pathname === '/api/v1/fundings' && parsed.searchParams.get('market_id') === String(BTC_FIXTURE_MARKET.market_id) && parsed.searchParams.get('resolution') === '1h') {
      const start = Number(parsed.searchParams.get('start_timestamp')), end = Number(parsed.searchParams.get('end_timestamp'));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start > 750 * 3600) throw new Error('Offline fixture: invalid funding window');
      const fundings = [];
      for (let t = Math.ceil(start / 3600) * 3600; t <= end; t += 3600) fundings.push({ timestamp: t, ...BTC_FIXTURE_FUNDING });
      return Response.json({ code: 200, resolution: '1h', fundings });
    }
    throw new Error(`Offline fixture: unserved path ${parsed.pathname}`);
  }, { preconnect: () => { throw new Error('Offline fixture: preconnect is unavailable'); } }) as typeof fetch;
}

// Same check as assertFreshStore in src/paper-parity-fixture.ts (not exported there).
function assertFreshStore(store: Store) {
  const tables = (store.db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map(r => r.name).filter(n => n !== 'sqlite_sequence');
  const audit = (store.db.query('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n;
  if (tables.join(',') !== 'audit,runs,state,strategies' || audit !== 0) throw new Error(`Fixture database is not fresh (${tables.join(',')}; ${audit} audit rows)`);
}

// Scripted stream helpers copied from tests/paper-stream.test.ts:18-39.
const streamMarket = { symbol: 'BTC', market_id: 1, market_type: 'perp', status: 'active', supported_price_decimals: 2, supported_size_decimals: 5, min_base_amount: '0.00001', min_quote_amount: '0', min_initial_margin_fraction: 500, maintenance_margin_fraction: 300, closeout_margin_fraction: 200 };
const statsFrame = (wall: number, mark = '100') => ({ type: 'update/market_stats', channel: 'market_stats:1', timestamp: wall, market_stats: { market_id: 1, symbol: 'BTC', mark_price: mark, index_price: '99', last_trade_price: '98', funding_rate: '-0.001', current_funding_rate: '0.002', funding_timestamp: wall - 3600000 } });
class Socket {
  readyState = 1; sent: any[] = [];
  onopen: StreamSocket['onopen'] = null; onmessage: StreamSocket['onmessage'] = null; onerror: StreamSocket['onerror'] = null; onclose: StreamSocket['onclose'] = null;
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; }
  open() { this.onopen?.call(this as any, {} as Event); }
  emit(frame: unknown) { this.onmessage?.call(this as any, { data: JSON.stringify(frame) } as MessageEvent); }
}

const count = (store: Store, sql: string) => (store.db.query(sql).get() as { n: number }).n;

async function restArms(arm: 'rest' | 'restart', path: string, first: Store, makePaper: PaperFactory, holder: { store: Store | null }): Promise<GoldenRun['fundingRetry']> {
  const request = offlineRequest([]);
  let now = Date.parse(GOLDEN_START), store = first;
  let paper = makePaper(store, request);
  store.set('allocationPct', BTC_FIXTURE_SESSION.allocationPct);
  store.set('paperSession', { ...store.get('paperSession'), capital: BTC_FIXTURE_SESSION.capital, feeBps: BTC_FIXTURE_SESSION.feeBps, latencyMs: BTC_FIXTURE_SESSION.latencyMs });
  paper.configure({ enabled: true });
  const reopen = (before: Store, after: string) => {
    const generation = before.get('paperOrderGeneration');
    const trace = parityDigest(observedTraceFromPaperStore(before, BTC_PARITY_VENUE).trace);
    before.db.close();
    holder.store = null;
    const reopened = new Store(path);
    holder.store = reopened;
    paper = makePaper(reopened, request);
    const ok = !!generation && reopened.get('paperOrderGeneration') !== generation && reopened.get('paperSession')?.enabled === false
      && trace === parityDigest(observedTraceFromPaperStore(reopened, BTC_PARITY_VENUE).trace) && reopened.get('paperOrderRecovery')?.status === 'reconciled';
    if (!ok) throw new Error(`Paper recovery did not preserve the golden fixture after ${after}`);
    return reopened;
  };
  for (const [i, step] of BTC_FIXTURE_PLAN.entries()) {
    if (i) setSystemTime(new Date(now += ORDER_GAP_MS)); // Paper's single-flight matcher enforces >= 1 s between orders.
    if (arm === 'restart' && step.intentId === 'add-long') {
      store = reopen(store, 'open-position');
      paper.configure({ enabled: true });
    }
    await paper.order({ id: parityOrderId(step.intentId, step.attempt), ...step.body });
  }
  // Idempotent duplicate of the last attempt: must read back, never re-execute.
  const last = BTC_FIXTURE_PLAN.at(-1)!;
  await paper.order({ id: parityOrderId(last.intentId, last.attempt), ...last.body });
  const fillTimes = (store.db.query("SELECT time FROM fills WHERE account='paper-mainnet'").all() as { time: string }[]).map(r => Date.parse(r.time));
  if (!fillTimes.length) throw new Error('Golden fixture produced no fills');
  const settlementNow = Math.floor(fillTimes[0] / HOUR) * HOUR + 2 * HOUR + 1000;
  await paper.settleFunding(settlementNow);
  if (arm !== 'restart') return undefined;
  store = reopen(store, 'funding');
  const fundingRows = count(store, 'SELECT COUNT(*) AS n FROM paper_funding');
  const fundingAudit = count(store, "SELECT COUNT(*) AS n FROM audit WHERE action='PAPER_FUNDING_SETTLED'");
  await paper.settleFunding(settlementNow);
  const retry = { addedRows: count(store, 'SELECT COUNT(*) AS n FROM paper_funding') - fundingRows,
    addedAuditRows: count(store, "SELECT COUNT(*) AS n FROM audit WHERE action='PAPER_FUNDING_SETTLED'") - fundingAudit };
  if (retry.addedRows || retry.addedAuditRows) throw new Error('Funding retry repeated a settled event');
  return retry;
}

async function streamArm(store: Store, makePaper: PaperFactory) {
  const clock = { wall: Date.parse(GOLDEN_START), mono: 100 }, sockets: Socket[] = [];
  let paper: Paper;
  const stream = new LighterStream(store, { marketStats: true, clock: () => ({ ...clock }), tickMs: 60000, retryMs: 1, random: () => 0,
    onUpdate: () => paper.onFeedUpdate(), connect: () => { const socket = new Socket(); sockets.push(socket); return socket; } });
  const request = (async (url: any) => { if (!String(url).includes('orderBookDetails')) throw new Error('REST execution forbidden'); return Response.json({ code: 200, order_book_details: [streamMarket] }); }) as typeof fetch;
  paper = makePaper(store, request, stream);
  try {
    store.set('allocationPct', 100); store.set('paperSession', { ...store.get('paperSession'), latencyMs: 0 });
    await paper.refreshMetadata(); stream.start(); sockets[0].open(); paper.configure({ enabled: true });
    const book = (nonce = 1, snapshot = true) => ({ type: snapshot ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', timestamp: clock.wall, order_book: { code: 0, nonce, begin_nonce: nonce - 1, bids: snapshot ? [{ price: '100', size: '100' }] : [], asks: snapshot ? [{ price: '101', size: '100' }] : [] } });
    sockets[0].emit(book()); sockets[0].emit(statsFrame(clock.wall));
    const buy = await paper.order({ id: 'golden-stream-buy-1', side: 'buy', quantity: 0.01, type: 'market', leverage: 1 });
    if (buy.status !== 'filled') throw new Error(`Golden stream buy did not fill (${buy.status}: ${buy.error ?? ''})`);
    clock.wall += ORDER_GAP_MS; clock.mono += ORDER_GAP_MS; setSystemTime(new Date(clock.wall));
    sockets[0].emit(book(2, false));
    await paper.order({ id: 'golden-stream-sell-1', side: 'sell', quantity: 0.01, type: 'market' });
  } finally { stream.stop(); }
}

/** Frozen-clock, counter-UUID, fully offline BTC Paper replay; returns the canonical ledger bytes and their sha256. */
export async function runPaperGolden(arm: GoldenArm, makePaper: PaperFactory = legacyPaper): Promise<GoldenRun> {
  if (!['rest', 'restart', 'stream'].includes(arm)) throw new Error(`Unknown golden arm ${arm}`);
  setSystemTime(new Date(GOLDEN_START));
  let n = 0;
  const uuid = spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` as ReturnType<typeof crypto.randomUUID>);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'algory-paper-parity-'));
  const holder: { store: Store | null } = { store: null };
  try {
    const path = assertFixtureDbPath(join(dir, 'fixture.sqlite'), dir);
    writeFileSync(path, '', { flag: 'wx' });
    holder.store = new Store(path);
    assertFreshStore(holder.store);
    new Operations(holder.store, {} as any); new ExecutionRisk(holder.store);
    const fundingRetry = arm === 'stream' ? (await streamArm(holder.store, makePaper), undefined) : await restArms(arm, path, holder.store, makePaper, holder);
    const store = holder.store!;
    const canonical = canonicalPaperLedgerBytes(store);
    const rowCounts = Object.fromEntries(Object.entries(canonicalPaperLedger(store).tables).map(([table, list]) => [table, list.length]));
    return { canonical, sha256: createHash('sha256').update(canonical, 'utf8').digest('hex'), rowCounts, ...(fundingRetry ? { fundingRetry } : {}) };
  } finally {
    uuid.mockRestore();
    setSystemTime();
    try { holder.store?.db.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
    if (existsSync(dir)) throw new Error('Temporary golden fixture directory could not be removed');
  }
}
