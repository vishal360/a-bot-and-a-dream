import type { Store } from './store';
import { LighterBook, type BookClock, type StreamMarket } from './lighter-book';
import { parseStats, type MarketStats } from './lighter-stats';
import { parseTrades, type PublicTrade } from './lighter-trades';
import type { CaptureCheck } from './lighter-acceptance';

export type EvidenceLimits = { captureFrames?: number; captureBytes?: number; captures?: number; tradeRecords?: number };
type Manifest = {
  version: 1; id: string; source: string; markets: StreamMarket[]; staleMs: number; marketStats: boolean;
  startedMs: number; endedMs: number | null; state: 'capturing' | 'closed' | 'interrupted' | 'limited'; reason: string | null;
  frames: number; bytes: number;
};
type RecordedFrame = { sequence: number; clock: BookClock; raw: string };
export type ReplayCapture = { manifest: Manifest; frames: RecordedFrame[]; sha256: string };
const hash = (value: unknown) => new Bun.CryptoHasher('sha256').update(JSON.stringify(value)).digest('hex');
const source = 'wss://mainnet.zklighter.elliot.ai/stream?readonly=true';

/** Bounded evidence store. Whole captures are evicted; roots are never trimmed. */
export class LighterEvidence {
  readonly limits: { captureFrames: number; captureBytes: number; captures: number; tradeRecords: number };
  constructor(private store: Store, limits: EvidenceLimits = {}, now = Date.now()) {
    this.limits = { captureFrames: limits.captureFrames ?? 2000, captureBytes: limits.captureBytes ?? 8 * 1024 * 1024,
      captures: limits.captures ?? 4, tradeRecords: limits.tradeRecords ?? 5000 };
    const maxima = { captureFrames: 2000, captureBytes: 8 * 1024 * 1024, captures: 4, tradeRecords: 10000 };
    for (const key of Object.keys(maxima) as (keyof typeof maxima)[]) {
      if (!Number.isSafeInteger(this.limits[key]) || this.limits[key] < 1 || this.limits[key] > maxima[key]) throw new Error('Invalid evidence limits');
    }
    store.db.exec(`CREATE TABLE IF NOT EXISTS lighter_captures (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lighter_capture_frames (capture_id TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(capture_id,sequence));
      CREATE TABLE IF NOT EXISTS lighter_public_trades (sequence INTEGER PRIMARY KEY AUTOINCREMENT, market_id INTEGER NOT NULL, trade_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(market_id,trade_id));`);
    store.db.transaction(() => {
      for (const m of this.list()) if (m.state === 'capturing') this.finish(m.id, 'Process restart; continuity not resumed', now, 'interrupted');
      this.trim();
    }).immediate();
  }
  private save(m: Manifest) { this.store.db.query('INSERT INTO lighter_captures VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(m.id, JSON.stringify(m)); }
  private get(id: string): Manifest {
    const row = this.store.db.query('SELECT payload FROM lighter_captures WHERE id=?').get(id) as { payload: string } | null;
    if (!row) throw new Error('Unknown or evicted replay capture');
    return JSON.parse(row.payload);
  }
  list(): Manifest[] { return this.store.db.query('SELECT payload FROM lighter_captures ORDER BY rowid DESC').all().map((r: any) => JSON.parse(r.payload)); }
  private trim() {
    for (const m of this.list().slice(this.limits.captures)) {
      this.store.db.query('DELETE FROM lighter_capture_frames WHERE capture_id=?').run(m.id);
      this.store.db.query('DELETE FROM lighter_captures WHERE id=?').run(m.id);
    }
    this.trimTrades();
  }
  private trimTrades() {
    this.store.db.query('DELETE FROM lighter_public_trades WHERE sequence <= (SELECT sequence FROM lighter_public_trades ORDER BY sequence DESC LIMIT 1 OFFSET ?)').run(this.limits.tradeRecords);
  }
  begin(id: string, markets: StreamMarket[], staleMs: number, marketStats: boolean, clock: BookClock) {
    this.save({ version: 1, id, source, markets, staleMs, marketStats, startedMs: clock.wall, endedMs: null, state: 'capturing', reason: null, frames: 0, bytes: 0 });
    this.trim();
  }
  finish(id: string, reason: string, now: number, state: Manifest['state'] = 'closed') {
    const m = this.get(id);
    if (m.state !== 'capturing') return;
    this.save({ ...m, endedMs: now, state, reason });
  }
  checkTrades(trades: PublicTrade[]) {
    for (const t of trades) {
      const row = this.store.db.query('SELECT payload FROM lighter_public_trades WHERE market_id=? AND trade_id=?').get(t.marketId, t.id) as { payload: string } | null;
      if (row && row.payload !== JSON.stringify(t)) throw new Error('Conflicting public trade ID');
    }
  }
  /** Called inside the same immediate transaction as the diagnostic journal. Returns the
   *  capture state after the append so the stream can roll to a successor capture when
   *  capacity ends this one ('limited'); appends to non-capturing captures are dropped. */
  append(id: string, raw: string, clock: BookClock, trades: PublicTrade[]): Manifest['state'] {
    this.checkTrades(trades);
    for (const t of trades) this.store.db.query('INSERT OR IGNORE INTO lighter_public_trades (market_id,trade_id,payload) VALUES (?,?,?)').run(t.marketId, t.id, JSON.stringify(t));
    const m = this.get(id), bytes = Buffer.byteLength(raw, 'utf8');
    if (m.state === 'capturing') {
      if (m.frames + 1 > this.limits.captureFrames || m.bytes + bytes > this.limits.captureBytes) {
        this.finish(id, 'Capture capacity reached; later frames excluded', clock.wall, 'limited');
      } else {
        const next: RecordedFrame = { sequence: m.frames + 1, clock, raw };
        this.store.db.query('INSERT INTO lighter_capture_frames VALUES (?,?,?)').run(id, next.sequence, JSON.stringify(next));
        this.save({ ...m, frames: next.sequence, bytes: m.bytes + bytes });
      }
    }
    if (trades.length) this.trimTrades();
    return m.state === 'capturing' ? this.get(id).state : m.state;
  }
  recentTrades(marketId: number, limit = 100): PublicTrade[] {
    if (!Number.isSafeInteger(marketId) || marketId < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid trade query');
    return this.store.db.query('SELECT payload FROM lighter_public_trades WHERE market_id=? ORDER BY sequence DESC LIMIT ?').all(marketId, limit).map((r: any) => JSON.parse(r.payload));
  }
  export(id: string): ReplayCapture {
    const manifest = this.get(id);
    const frames = this.store.db.query('SELECT payload FROM lighter_capture_frames WHERE capture_id=? ORDER BY sequence').all(id).map((r: any) => JSON.parse(r.payload) as RecordedFrame);
    return { manifest, frames, sha256: hash({ manifest, frames }) };
  }
  status() { return { enabled: true, limits: this.limits, captures: this.list(), tradeContinuity: 'unproven', replayAuthorizesOrders: false }; }
}

/** Pure reconstruction: no Store, Paper, reservations, fills or outbound transport. */
export function replayCapture(capture: ReplayCapture) {
  const { manifest: m, frames } = capture ?? {};
  if (!m || m.version !== 1 || m.source !== source || !Array.isArray(frames) || frames.length > 2000 ||
      !Array.isArray(m.markets) || !m.markets.length || m.markets.length > 32 || new Set(m.markets.map(x => x.market_id)).size !== m.markets.length ||
      !Number.isFinite(m.staleMs) || m.staleMs < 1 || typeof m.marketStats !== 'boolean' ||
      frames.length !== m.frames || !['capturing', 'closed', 'interrupted', 'limited'].includes(m.state)) throw new Error('Invalid replay manifest');
  let bytes = 0;
  for (const f of frames) {
    if (typeof f?.raw !== 'string' || f.raw.length > 524288) throw new Error('Invalid replay frame size');
    bytes += Buffer.byteLength(f.raw, 'utf8');
    if (bytes > 8 * 1024 * 1024) throw new Error('Replay byte limit exceeded');
  }
  if (bytes !== m.bytes || capture.sha256 !== hash({ manifest: m, frames })) throw new Error('Replay checksum/size mismatch');
  const books = new Map(m.markets.map(x => [x.market_id, new LighterBook(x, m.staleMs)]));
  const stats = new Map<number, MarketStats>(), nonces = new Map<number, number>(), trades = new Map<string, string>(), snapshots = new Set<number>();
  let lastMono = -Infinity, lastClock: BookClock = { wall: m.startedMs, mono: 0 };
  for (const [index, f] of frames.entries()) {
    if (f.sequence !== index + 1 || !Number.isSafeInteger(f.clock?.wall) || !Number.isFinite(f.clock?.mono) || f.clock.mono < 0 || f.clock.mono < lastMono) throw new Error('Invalid replay receive order/clock');
    lastClock = f.clock; lastMono = f.clock.mono;
    const frame = JSON.parse(f.raw), match = /^(order_book|market_stats|trade):(\d+)$/.exec(frame.channel ?? ''), id = match ? Number(match[2]) : -1, book = books.get(id);
    if (!book) throw new Error('Unexpected replay market');
    if (['subscribed/order_book', 'update/order_book'].includes(frame.type)) { book.apply(frame, f.clock); snapshots.add(id); }
    else if (m.marketStats && ['subscribed/market_stats', 'update/market_stats'].includes(frame.type)) {
      const next = parseStats(frame, book.market, f.clock, m.staleMs), old = stats.get(id);
      if (old && next.publicationTimeMs < old.publicationTimeMs) throw new Error('Regressing replay stats');
      stats.set(id, next);
    } else if (['subscribed/trade', 'update/trade'].includes(frame.type)) {
      const batch = parseTrades(frame, book.market, f.clock, nonces.get(id)); nonces.set(id, batch.nonce);
      for (const t of batch.trades) {
        const key = `${id}:${t.id}`, old = trades.get(key), payload = JSON.stringify(t);
        if (old && old !== payload) throw new Error('Conflicting replay trade ID');
        trades.set(key, payload);
      }
    } else throw new Error('Unexpected replay message');
  }
  const finalBooks = [...books.values()].map(b => b.view(lastClock, 5000));
  return { captureId: m.id, result: 'validated-prefix', frames: frames.length, uniqueTrades: trades.size,
    snapshotRooted: snapshots.size === books.size, statsCovered: !m.marketStats || stats.size === books.size,
    state: m.state, boundaryReason: m.reason, tradeContinuity: 'unproven', strategyValidationReady: false, executionEnabled: false,
    stateSha256: hash({ books: finalBooks, stats: [...stats], trades: [...trades] }), books: finalBooks.map(b => ({ ...b, bids: b.bids.slice(0, 8), asks: b.asks.slice(0, 8) })) };
}

/* Snapshot-rooted capture witness for feed acceptance (docs/LIGHTER_ACCEPTANCE_WITNESS.md).
 * A long healthy connection rolls its capture every 2,000 frames and the bounded ring keeps
 * only the newest captures, so the connection's snapshot-rooted first capture is evicted and
 * the surviving successors cannot replay alone. RootWitness retains a genuine bounded prefix
 * of the root capture the moment the stream first becomes healthy (called from the stream's
 * synchronous post-record update hook, so rolling cannot race it); selectCaptureChecks keeps
 * only standalone-replayable roots for the bounded acceptance checks. Nothing here fabricates
 * a snapshot, treats a successor as a root, waives a recording failure or changes a threshold.
 * A missing, evicted, tampered or incomplete root yields a failing check. */
const SUCCESSOR = /-r[1-9]\d*$/;
const MAX_CHECKS = 4;
export const WITNESS_CHECK_ID = 'root-witness-missing';

const marketSet = (markets: unknown) => Array.isArray(markets)
  ? JSON.stringify(markets.map((m: any) => [m?.symbol, m?.market_id, m?.supported_price_decimals, m?.supported_size_decimals]).sort())
  : '';
const failed = (id: string, error: string): CaptureCheck => ({ id, snapshotRooted: false, statsCovered: false, frames: 0, stateSha256: '', error });

/** Standalone root validation: identity bindings plus an independent replay. Throws on any failure. */
export function validateRootCapture(capture: ReplayCapture, markets: StreamMarket[]): CaptureCheck {
  const m = capture?.manifest;
  if (!m || typeof m.id !== 'string' || SUCCESSOR.test(m.id)) throw new Error('Not a connection root capture');
  if (m.source !== source || m.marketStats !== true || m.staleMs !== 5000) throw new Error('Root capture source/stats/staleness binding mismatch');
  if (!markets.length || marketSet(m.markets) !== marketSet(markets)) throw new Error('Root capture market universe mismatch');
  const replay = replayCapture(capture);
  if (!replay.snapshotRooted) throw new Error('Root capture is not snapshot-rooted for every market');
  if (!replay.statsCovered) throw new Error('Root capture is not stats-covered for every market');
  if (!replay.frames) throw new Error('Root capture has no frames');
  return { id: m.id, snapshotRooted: true, statsCovered: true, frames: replay.frames, stateSha256: replay.stateSha256, error: null };
}

/** The retained witness must be an exact prefix of a later export of the same root. */
export function assertWitnessPrefix(witness: ReplayCapture, later: ReplayCapture) {
  const identity = (c: ReplayCapture) => { const { id, version, source, markets, staleMs, marketStats, startedMs } = c.manifest; return JSON.stringify({ id, version, source, markets, staleMs, marketStats, startedMs }); };
  if (identity(witness) !== identity(later)) throw new Error('Witness and later root identity differ');
  if (witness.frames.length > later.frames.length || witness.frames.some((f, i) => JSON.stringify(f) !== JSON.stringify(later.frames[i]))) throw new Error('Witness is not an exact prefix of the later root capture');
}

type WitnessStream = {
  status(): { healthy: boolean };
  read(marketId: number, limit?: number): { epoch: string } | null;
  evidence: { export(id: string): ReplayCapture } | null;
};

/** Retains the first healthy connection's root prefix. Never throws into the stream. */
export class RootWitness {
  capture: ReplayCapture | null = null;
  check: CaptureCheck | null = null;
  error: string | null = null;
  observe(stream: WitnessStream, markets: StreamMarket[]) {
    if (this.capture || this.error || !markets.length) return;
    try {
      if (!stream.evidence) throw new Error('Stream evidence recording is not enabled');
      if (!stream.status().healthy) return;
      const epoch = stream.read(markets[0].market_id, 1)?.epoch;
      if (!epoch) return;
      let exported: ReplayCapture;
      try { exported = stream.evidence.export(epoch); }
      catch { throw new Error('Root capture was evicted before a witness could be retained'); }
      const copy = JSON.parse(JSON.stringify(exported)) as ReplayCapture;
      this.check = validateRootCapture(copy, markets);
      this.capture = copy;
    } catch (error) { this.error = `Root witness: ${(error as Error).message}`; }
  }
}

export type SelectedCheck = { check: CaptureCheck; capture: ReplayCapture | null };
export type Selection = { items: SelectedCheck[]; witnessRootId: string | null; witnessFrames: number; witnessInRing: boolean; excludedRingSuccessors: number; omittedRoots: number };

/** Witness first, then standalone ring roots (newest first), at most four checks. Successors are excluded and counted. */
export function selectCaptureChecks(witness: RootWitness, evidence: { list(): { id: string }[]; export(id: string): ReplayCapture }, markets: StreamMarket[]): Selection {
  const ring = evidence.list(), roots = ring.filter(m => !SUCCESSOR.test(m.id)), excluded = ring.length - roots.length;
  let first: SelectedCheck, witnessInRing = false;
  const others: SelectedCheck[] = [];
  if (!witness.capture) first = { check: failed(WITNESS_CHECK_ID, witness.error ?? 'No snapshot-rooted witness was retained before eviction'), capture: null };
  else {
    try { first = { check: validateRootCapture(witness.capture, markets), capture: witness.capture }; }
    catch (error) { first = { check: failed(witness.capture.manifest?.id ?? WITNESS_CHECK_ID, `Root witness: ${(error as Error).message}`), capture: null }; }
  }
  for (const manifest of roots) {
    try {
      const capture = evidence.export(manifest.id), check = validateRootCapture(capture, markets);
      if (witness.capture && manifest.id === witness.capture.manifest.id) {
        witnessInRing = true;
        assertWitnessPrefix(witness.capture, capture);
        // The longer, prefix-consistent export replaces the retained prefix as the evidence artifact.
        if (!first.check.error) first = { check, capture };
        continue;
      }
      others.push({ check, capture });
    } catch (error) {
      const message = (error as Error).message;
      if (witness.capture && manifest.id === witness.capture.manifest.id) { witnessInRing = true; first = { check: failed(manifest.id, `Root witness: ${message}`), capture: null }; }
      else others.push({ check: failed(manifest.id, message), capture: null });
    }
  }
  const kept = others.slice(0, MAX_CHECKS - 1);
  return { items: [first, ...kept], witnessRootId: witness.capture?.manifest.id ?? null, witnessFrames: witness.capture?.frames.length ?? 0, witnessInRing,
    excludedRingSuccessors: excluded, omittedRoots: others.length - kept.length };
}
