import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { StreamMarket } from '../src/lighter-book';
import { LighterStream, type StreamSocket } from '../src/lighter-stream';
import { RootWitness, WITNESS_CHECK_ID, assertWitnessPrefix, replayCapture, selectCaptureChecks, validateRootCapture, type EvidenceLimits } from '../src/lighter-evidence';
import { LighterAcceptance, acceptanceCriteria } from '../src/lighter-acceptance';
import { Store } from '../src/store';

const market: StreamMarket = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
const REPLAY_FAILURE = 'Snapshot-rooted replay evidence incomplete';
class FakeSocket {
  readyState = 1;
  onopen: StreamSocket['onopen'] = null; onmessage: StreamSocket['onmessage'] = null;
  onerror: StreamSocket['onerror'] = null; onclose: StreamSocket['onclose'] = null;
  send() {}
  close() { this.readyState = 3; }
  open() { this.onopen?.call(this as any, {} as Event); }
  emit(data: unknown) { this.onmessage?.call(this as any, { data: JSON.stringify(data) } as MessageEvent); }
}
/** Real LighterStream and evidence ring with a fake socket and clock. The witness is wired exactly as in accept-lighter. */
function harness(limits: EvidenceLimits, wired = true) {
  const store = new Store(':memory:'), time = { wall: 1791700000000, mono: 100 }, sockets: FakeSocket[] = [], witness = new RootWitness();
  const markets = [market];
  const stream: LighterStream = new LighterStream(store, { clock: () => ({ ...time }), connect: () => { const ws = new FakeSocket(); sockets.push(ws); return ws; },
    random: () => 0, retryMs: 10, tickMs: 60000, marketStats: true, tradeEvidence: true, evidenceLimits: limits,
    onUpdate: wired ? () => witness.observe(stream, markets) : undefined });
  stream.watch(markets); stream.start(); sockets[0].open();
  let nonce = 10;
  const step = () => { time.wall += 10; time.mono += 10; };
  const book = (snapshot: boolean) => {
    step();
    const next = snapshot ? nonce : nonce + 1, begin = nonce;
    if (!snapshot) nonce = next;
    sockets[0].emit({ type: snapshot ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', timestamp: time.wall,
      order_book: { code: 0, nonce: next, begin_nonce: begin, bids: [{ price: (100 + (next % 5) / 100).toFixed(2), size: '1' }], asks: [{ price: '101.00', size: '1' }] } });
  };
  const stats = () => {
    step();
    sockets[0].emit({ type: 'update/market_stats', channel: 'market_stats:1', timestamp: time.wall,
      market_stats: { market_id: 1, symbol: 'BTC', mark_price: '100.50', index_price: '100.40', last_trade_price: '100.50', funding_rate: '0.0001', current_funding_rate: '0.0001', funding_timestamp: time.wall } });
  };
  return { stream, witness, markets, book, stats, close: () => { stream.stop(); store.db.close(); } };
}
const report = (checks: any[]) => new LighterAcceptance().report(60000, checks, [{ marketId: 1, tradesObserved: true }]).failures;

test('regression: a connection that rolls past the ring keeps a replayable root witness; the old final-fragment path fails', () => {
  const h = harness({ captureFrames: 4, captures: 4 });
  try {
    h.book(true); h.stats();
    expect(h.stream.status().healthy).toBe(true);
    for (let k = 0; k < 40; k++) { h.book(false); if (k % 5 === 0) h.stats(); }
    const ring = h.stream.evidence!.list();
    expect(ring).toHaveLength(4);
    expect(ring.every(m => /-r\d+$/.test(m.id))).toBe(true);
    // Old path: every surviving fragment replayed as a standalone root fails.
    const old = ring.map(m => { try { replayCapture(h.stream.evidence!.export(m.id)); return null; } catch (e) { return (e as Error).message; } });
    expect(old.every(e => e?.includes('Sequence gap'))).toBe(true);
    expect(report(ring.map((m, i) => ({ id: m.id, snapshotRooted: false, statsCovered: false, frames: 0, stateSha256: '', error: old[i] })))).toContain(REPLAY_FAILURE);
    // New path: the witness was retained before eviction and is independently replayable.
    expect(h.witness.error).toBeNull();
    expect(h.witness.capture!.frames).toHaveLength(2);
    const selection = selectCaptureChecks(h.witness, h.stream.evidence!, h.markets);
    expect(selection).toMatchObject({ witnessInRing: false, excludedRingSuccessors: 4, omittedRoots: 0, witnessFrames: 2 });
    expect(selection.items).toHaveLength(1);
    expect(selection.items[0].check).toMatchObject({ id: h.witness.capture!.manifest.id, snapshotRooted: true, statsCovered: true, frames: 2, error: null });
    expect(replayCapture(selection.items[0].capture!).stateSha256).toBe(selection.items[0].check.stateSha256);
    expect(report(selection.items.map(i => i.check))).not.toContain(REPLAY_FAILURE);
  } finally { h.close(); }
});

test('while the root is still in the ring, the witness must be an exact prefix of its later export', () => {
  const h = harness({});
  try {
    h.book(true); h.stats();
    for (let k = 0; k < 10; k++) h.book(false);
    const selection = selectCaptureChecks(h.witness, h.stream.evidence!, h.markets);
    expect(selection).toMatchObject({ witnessInRing: true, excludedRingSuccessors: 0 });
    expect(selection.items).toHaveLength(1);
    expect(selection.items[0].check).toMatchObject({ frames: 12, error: null });
    const later = h.stream.evidence!.export(h.witness.capture!.manifest.id);
    expect(() => assertWitnessPrefix(h.witness.capture!, later)).not.toThrow();
    const altered = JSON.parse(JSON.stringify(later)); altered.frames[1].raw = altered.frames[1].raw.replace('100.50', '100.51');
    expect(() => assertWitnessPrefix(h.witness.capture!, altered)).toThrow('exact prefix');
  } finally { h.close(); }
});

test('a tampered witness, a missing witness and an evicted root all fail closed', () => {
  const h = harness({ captureFrames: 4, captures: 4 });
  try {
    h.book(true); h.stats();
    for (let k = 0; k < 40; k++) h.book(false);
    h.witness.capture!.frames[0].raw = h.witness.capture!.frames[0].raw.replace('101.00', '102.00');
    const tampered = selectCaptureChecks(h.witness, h.stream.evidence!, h.markets);
    expect(tampered.items[0].check.error).toContain('checksum');
    expect(tampered.items[0].capture).toBeNull();
    expect(report(tampered.items.map(i => i.check))).toContain(REPLAY_FAILURE);
    const missing = selectCaptureChecks(new RootWitness(), h.stream.evidence!, h.markets);
    expect(missing.items[0].check).toMatchObject({ id: WITNESS_CHECK_ID, snapshotRooted: false });
    expect(missing.items[0].check.error).toContain('No snapshot-rooted witness');
    expect(report(missing.items.map(i => i.check))).toContain(REPLAY_FAILURE);
  } finally { h.close(); }
  const late = harness({ captureFrames: 4, captures: 4 }, false);
  try {
    late.book(true); late.stats();
    for (let k = 0; k < 40; k++) late.book(false);
    late.witness.observe(late.stream, late.markets);
    expect(late.witness.capture).toBeNull();
    expect(late.witness.error).toContain('evicted');
  } finally { late.close(); }
});

test('sub-second first rollover before stats, a market universe mismatch and successor-as-root are refused', () => {
  const fast = harness({ captureFrames: 1, captures: 4 });
  try {
    fast.book(true); fast.stats();
    expect(fast.witness.capture).toBeNull();
    expect(fast.witness.error).toContain('not stats-covered');
    const successor = fast.stream.evidence!.list().find(m => /-r\d+$/.test(m.id))!;
    expect(() => validateRootCapture(fast.stream.evidence!.export(successor.id), fast.markets)).toThrow('Not a connection root');
  } finally { fast.close(); }
  const other = harness({});
  try {
    other.markets.splice(0, 1, { ...market, supported_size_decimals: 4 });
    other.book(true); other.stats();
    expect(other.witness.error).toContain('market universe');
  } finally { other.close(); }
});

test('acceptance thresholds, recording-failure latch and wiring are unchanged apart from witness selection', () => {
  expect(acceptanceCriteria).toEqual({ version: 1, sustainedMs: 86_400_000, minimumHealthyFraction: 0.99, maximumUnhealthyMs: 30000, maximumClockDriftMs: 2000, maximumSampleGapMs: 2500 });
  const script = readFileSync(resolve(import.meta.dir, '..', 'scripts', 'accept-lighter.ts'), 'utf8');
  expect(script).toContain('onUpdate: () => witness.observe(stream, markets)');
  expect(script).toContain('selectCaptureChecks(witness, stream.evidence!, markets)');
  expect(script).toContain("if (status.counts.recordingFailures) throw new Error('Recording failed; acceptance stopped');");
  expect(script).not.toContain('replayCapture(');
});
