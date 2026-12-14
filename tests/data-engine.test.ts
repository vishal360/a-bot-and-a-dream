import { test, expect } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StreamMarket } from '../src/lighter-book';
import { LighterEvidence } from '../src/lighter-evidence';
import { LighterStream, type StreamSocket } from '../src/lighter-stream';
import { DataEngine } from '../src/data-engine';
import { Store } from '../src/store';

const market: StreamMarket = { symbol: 'BTC', market_id: 1, supported_price_decimals: 2, supported_size_decimals: 5 };
const baseWall = Date.now() - 2 * 86400000; // 2 days ago: inside default retention, deterministic relative to the clock
const clock = { wall: baseWall, mono: 100 };
const rawFrame = (n: number, pad = '') => JSON.stringify({ type: 'subscribed/order_book', channel: 'order_book:1', nonce: n, pad });

function fixture(root: string, engineOptions: Record<string, unknown> = {}) {
  const s = new Store(':memory:');
  const evidence = new LighterEvidence(s, {}, clock.wall);
  const engine = new DataEngine(s, evidence, { root, ...engineOptions });
  return { s, evidence, engine, close: () => s.db.close() };
}

const readIndex = (root: string) => readFileSync(join(root, 'index.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));

test('terminal captures are exported once, indexed, and never duplicated', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  try {
    const { evidence, engine, close } = fixture(root);
    evidence.begin('cap-a', [market], 5000, false, clock);
    for (let n = 1; n <= 3; n++) evidence.append('cap-a', rawFrame(n), { wall: baseWall + n, mono: clock.mono + n }, []);
    evidence.finish('cap-a', 'test closed', baseWall + 9);
    evidence.begin('cap-live', [market], 5000, false, { wall: baseWall + 20, mono: 120 });
    evidence.append('cap-live', rawFrame(1), { wall: baseWall + 21, mono: 121 }, []);

    const first = engine.tick();
    expect(first.archived).toEqual(['cap-a']); // capturing captures are skipped
    const records = readIndex(root);
    expect(records).toHaveLength(1);
    expect(records[0].captureId).toBe('cap-a');
    expect(records[0].frames).toBe(3);
    expect(records[0].markets).toEqual(['BTC']);
    expect(records[0].state).toBe('closed');
    expect(existsSync(records[0].file)).toBe(true);
    const stored = JSON.parse(readFileSync(records[0].file, 'utf8'));
    expect(stored.manifest.id).toBe('cap-a');
    expect(stored.frames).toHaveLength(3);
    expect(stored.sha256).toBe(records[0].sha256);

    expect(engine.tick().archived).toEqual([]); // no duplicates on repeated cycles
    expect(readIndex(root)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('interrupted captures (restarts) are archived too, and a restarted engine does not re-archive', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  try {
    const { s, evidence, engine, close } = fixture(root);
    evidence.begin('cap-x', [market], 5000, false, clock);
    evidence.append('cap-x', rawFrame(1), { wall: baseWall + 1, mono: 101 }, []);
    // Simulate a process restart: a fresh evidence instance closes live captures as interrupted.
    const revived = new LighterEvidence(s, {}, baseWall + 5000);
    expect(evidence.list().find(m => m.id === 'cap-x')!.state).toBe('interrupted');
    expect(engine.tick().archived).toEqual(['cap-x']);
    // A fresh engine on the same root loads the index and archives nothing again.
    const second = new DataEngine(s, revived, { root });
    expect(second.tick().archived).toEqual([]);
    expect(readIndex(root)).toHaveLength(1);
    second.stop();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('restart refuses a zeroed sidecar and preserves the indexed capture for diagnosis', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  const { s, evidence, engine, close } = fixture(root);
  try {
    evidence.begin('cap-corrupted-sidecar', [market], 5000, false, clock);
    evidence.append('cap-corrupted-sidecar', rawFrame(1), { wall: baseWall + 1, mono: 101 }, []);
    evidence.finish('cap-corrupted-sidecar', 'fixture', baseWall + 2);
    expect(engine.tick().archived).toEqual(['cap-corrupted-sidecar']);
    const [{ file }] = readIndex(root);
    const original = readFileSync(file);
    const path = `${file}.manifest.json`;
    const zeroed = Buffer.alloc(readFileSync(path).length);
    writeFileSync(path, zeroed);

    const restarted = new DataEngine(s, evidence, { root });
    expect(restarted.status().captures).toBe(0);
    expect(restarted.status().failures).toContain('index line unreadable and skipped');
    evidence.begin('cap-fresh', [market], 5000, false, { wall: baseWall + 100, mono: 200 });
    evidence.append('cap-fresh', rawFrame(1), { wall: baseWall + 101, mono: 201 }, []);
    evidence.finish('cap-fresh', 'fixture', baseWall + 102);
    expect(restarted.tick().archived).toEqual(['cap-fresh']);
    expect(restarted.status().captures).toBe(1);
    expect(readFileSync(file)).toEqual(original);
    expect(readFileSync(path)).toEqual(zeroed);
    expect(readIndex(root).map(record => record.captureId)).toEqual(['cap-fresh', 'cap-corrupted-sidecar']);
  } finally { close(); rmSync(root, { recursive: true, force: true }); }
});

test('restart reindexes a sealed pair only when it still matches the recorder export', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  const { s, evidence, engine, close } = fixture(root);
  try {
    evidence.begin('cap-sealed', [market], 5000, false, clock);
    evidence.append('cap-sealed', rawFrame(1), { wall: baseWall + 1, mono: 101 }, []);
    evidence.finish('cap-sealed', 'fixture', baseWall + 2);
    expect(engine.tick().archived).toEqual(['cap-sealed']);
    const [previous] = readIndex(root);
    const sidecar = `${previous.file}.manifest.json`;
    const original = readFileSync(sidecar);
    writeFileSync(join(root, 'index.jsonl'), '');

    const restarted = new DataEngine(s, evidence, { root });
    expect(restarted.tick().archived).toEqual(['cap-sealed']);
    expect(restarted.tick().archived).toEqual([]);
    expect(readIndex(root)).toEqual([previous]);
    expect(readFileSync(sidecar)).toEqual(original);

    // A crash before manifest publication can leave just the capture. The recorder's
    // retained export is required to recreate the sidecar and index entry.
    writeFileSync(join(root, 'index.jsonl'), '');
    rmSync(sidecar);
    const unsealed = new DataEngine(s, evidence, { root });
    expect(unsealed.tick().archived).toEqual(['cap-sealed']);
    expect(readIndex(root)).toEqual([expect.objectContaining({ captureId: previous.captureId, fileSha256: previous.fileSha256 })]);
    expect(JSON.parse(readFileSync(sidecar, 'utf8')).sha256).toBe(previous.fileSha256);
  } finally { close(); rmSync(root, { recursive: true, force: true }); }
});

test('explicit trusted independent-copy adapter enables oldest-first retention', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  try {
    const { evidence, engine, close } = fixture(root, { keepDays: 30, keepBytes: 4096, independentCopyVerifier: (_file: string, m: any) => ({ provider: 'injected-test-adapter', objectId: m.file, sha256: m.sha256, bytes: m.bytes, readbackVerified: true, independent: true }) });
    const old = baseWall - 40 * 86400000; // beyond keepDays
    evidence.begin('cap-old-big', [market], 5000, false, { wall: old, mono: 1 });
    for (let n = 1; n <= 40; n++) evidence.append('cap-old-big', rawFrame(n, 'x'.repeat(200)), { wall: old + n, mono: 1 + n }, []);
    evidence.finish('cap-old-big', 'test', old + 100);
    evidence.begin('cap-new-small', [market], 5000, false, { wall: baseWall, mono: 2 });
    evidence.append('cap-new-small', rawFrame(1), { wall: baseWall + 1, mono: 3 }, []);
    evidence.finish('cap-new-small', 'test', baseWall + 2);

    const result = engine.tick();
    expect(result.archived).toEqual(['cap-new-small', 'cap-old-big']); // ring lists newest first; both archived
    expect(result.pruned).toEqual(['cap-old-big']); // age cap prunes the old one
    const records = readIndex(root);
    expect(records.map(r => r.captureId)).toEqual(['cap-new-small']);
    expect(existsSync(records[0].file)).toBe(true);
    expect(existsSync(records[0].file.replace(/cap-new-small\.json$/, 'cap-old-big.json'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('age and byte pressure retains sole archive without independent verification', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  try {
    const { evidence, engine, close } = fixture(root, { keepDays: 1, keepBytes: 4096 });
    try {
      evidence.begin('sole', [market], 5000, false, clock);
      for (let n = 1; n <= 40; n++) evidence.append('sole', rawFrame(n, 'x'.repeat(200)), { wall: baseWall + n, mono: 100 + n }, []);
      evidence.finish('sole', 'test', baseWall + 100);
      expect(engine.tick().pruned).toEqual([]);
      expect(engine.status().retentionBlocked).toBe(true);
      expect(engine.status().diskPressure).toBe(true);
      const [record] = readIndex(root);
      expect(existsSync(record.file)).toBe(true);
      expect(existsSync(`${record.file}.manifest.json`)).toBe(true);
    } finally { close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const blockedAuditRows = (s: Store) => (s.db.query("SELECT COUNT(*) AS n FROM audit WHERE action = 'DATA_ARCHIVE_FAILURE' AND detail LIKE 'retention blocked%'").get() as { n: number }).n;

test('without a verifier, blocked retention never reads archive files on later ticks', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  try {
    const { evidence, engine, close } = fixture(root, { keepDays: 30, keepBytes: 4096 });
    try {
      evidence.begin('pressure', [market], 5000, false, clock);
      for (let n = 1; n <= 40; n++) evidence.append('pressure', rawFrame(n, 'x'.repeat(200)), { wall: baseWall + n, mono: 100 + n }, []);
      evidence.finish('pressure', 'test', baseWall + 100);
      expect(engine.tick()).toEqual({ archived: ['pressure'], pruned: [] });
      expect(engine.status().retentionBlocked).toBe(true);
      // A 0-byte replacement would fail any hash check; retention must not look at it.
      const [record] = readIndex(root);
      writeFileSync(record.file, '');
      for (let n = 0; n < 3; n++) expect(engine.tick().pruned).toEqual([]);
      const status = engine.status();
      expect(status.retentionBlocked).toBe(true);
      expect(status.diskPressure).toBe(true);
      expect(status.failures.some(f => f.startsWith('prune '))).toBe(false);
      expect(existsSync(record.file)).toBe(true);
      expect(existsSync(`${record.file}.manifest.json`)).toBe(true);
    } finally { close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ten blocked retention ticks write exactly one retention-blocked audit row', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  try {
    const { s, evidence, engine, close } = fixture(root, { keepDays: 30, keepBytes: 4096 });
    try {
      evidence.begin('spam', [market], 5000, false, clock);
      for (let n = 1; n <= 40; n++) evidence.append('spam', rawFrame(n, 'x'.repeat(200)), { wall: baseWall + n, mono: 100 + n }, []);
      evidence.finish('spam', 'test', baseWall + 100);
      for (let n = 0; n < 10; n++) engine.tick();
      expect(blockedAuditRows(s)).toBe(1);
      expect(engine.status().retentionBlocked).toBe(true);
      expect(engine.status().failures.some(f => f.startsWith('retention blocked'))).toBe(true);
    } finally { close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

async function settleIndexVerification(engine: DataEngine) {
  for (let n = 0; n < 500 && engine.status().indexVerification.pending > 0; n++) await Bun.sleep(5);
  expect(engine.status().indexVerification.pending).toBe(0);
}

test('deferred index verification does not hash at construction and refuses tampered records in the background', async () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  const { s, evidence, engine, close } = fixture(root);
  let deferred: DataEngine | null = null;
  try {
    for (const [id, offset] of [['def-a', 0], ['def-b', 1000], ['def-c', 2000]] as const) {
      evidence.begin(id, [market], 5000, false, { wall: baseWall + offset, mono: 100 + offset });
      for (let n = 1; n <= 40; n++) evidence.append(id, rawFrame(n, 'x'.repeat(200)), { wall: baseWall + offset + n, mono: 100 + offset + n }, []);
      evidence.finish(id, 'fixture', baseWall + offset + 100);
    }
    expect(engine.tick().archived.sort()).toEqual(['def-a', 'def-b', 'def-c']);
    const records = readIndex(root);
    const tampered = records.find(r => r.captureId === 'def-b')!;
    const garbage = Buffer.alloc(tampered.archiveBytes, 0x41);
    writeFileSync(tampered.file, garbage);

    const verifierCalls: string[] = [];
    deferred = new DataEngine(s, evidence, { root, keepBytes: 4096, deferIndexVerification: true,
      independentCopyVerifier: (file: string, m: any) => { verifierCalls.push(file); return { provider: 'injected-test-adapter', objectId: m.file, sha256: m.sha256, bytes: m.bytes, readbackVerified: true, independent: true }; } });
    // Construction parsed the index but hashed nothing: the tampered record is still pending, not refused.
    expect(deferred.status().indexVerification).toEqual({ pending: 3, verified: 0, refused: 0 });
    expect(deferred.status().captures).toBe(0);

    // Pending records are not re-exported, retention does not run, and persisting the index keeps them.
    evidence.begin('def-new', [market], 5000, false, { wall: baseWall + 5000, mono: 6000 });
    evidence.append('def-new', rawFrame(1), { wall: baseWall + 5001, mono: 6001 }, []);
    evidence.finish('def-new', 'fixture', baseWall + 5002);
    expect(deferred.tick()).toEqual({ archived: ['def-new'], pruned: [] });
    expect(verifierCalls).toEqual([]);
    expect(readIndex(root).map(r => r.captureId).sort()).toEqual(['def-a', 'def-b', 'def-c', 'def-new']);

    deferred.start();
    await settleIndexVerification(deferred);
    expect(deferred.status().indexVerification).toEqual({ pending: 0, verified: 2, refused: 1 });
    expect(deferred.status().captures).toBe(3);
    expect(deferred.status().failures).toContain('index line unreadable and skipped');
    expect(deferred.tick().archived).toEqual([]); // the refused capture is not re-exported over the tampered file

    // Retention now runs on verified records only; the tampered record is never deleted.
    deferred.tick();
    expect(verifierCalls.length).toBeGreaterThan(0);
    expect(verifierCalls).not.toContain(tampered.file);
    expect(readFileSync(tampered.file)).toEqual(garbage);
    expect(existsSync(`${tampered.file}.manifest.json`)).toBe(true);
    expect(readIndex(root).some(r => r.captureId === 'def-b')).toBe(true);
  } finally { deferred?.stop(); close(); rmSync(root, { recursive: true, force: true }); }
});

test('forged traversal index record cannot delete any outside file', () => {
  const root = join(tmpdir(), `abad-archive-${crypto.randomUUID()}`);
  const archive = join(root, 'archive');
  mkdirSync(archive, { recursive: true });
  const outside = join(root, 'outside.json'); writeFileSync(outside, 'sole evidence');
  writeFileSync(join(archive, 'index.jsonl'), JSON.stringify({ captureId: 'forged', file: outside, sha256: '0'.repeat(64), archiveBytes: 99999, startedMs: 1 }) + '\n');
  try {
    const { engine, close } = fixture(archive, { keepDays: 1, keepBytes: 4096, independentCopyVerifier: () => { throw new Error('must not call adapter'); } });
    try {
      expect(engine.tick().pruned).toEqual([]);
      expect(readFileSync(outside, 'utf8')).toBe('sole evidence');
      expect(engine.status().failures.some(f => f.includes('index'))).toBe(true);
    } finally { close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

class FakeSocket {
  readyState = 1;
  onopen: StreamSocket['onopen'] = null; onmessage: StreamSocket['onmessage'] = null;
  onerror: StreamSocket['onerror'] = null; onclose: StreamSocket['onclose'] = null;
  send(raw: string) { void raw; }
  close() { this.readyState = 3; }
  open() { this.onopen?.call(this as any, {} as Event); }
  emit(data: any) { this.onmessage?.call(this as any, { data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent); }
  drop() { this.onclose?.call(this as any, {} as CloseEvent); }
}

test('the stream rolls captures on capacity: recording stays continuous within one connection', () => {
  const s = new Store(':memory:'), time = { ...clock }, sockets: FakeSocket[] = [];
  const f = new LighterStream(s, { clock: () => ({ ...time }), connect: () => { const ws = new FakeSocket(); sockets.push(ws); return ws; }, random: () => 0, retryMs: 10, tickMs: 60000, tradeEvidence: true, evidenceLimits: { captureFrames: 3 } });
  f.watch([market]); f.start(); sockets[0].open();
  try {
    const emit = (nonce: number, begin: number, snapshot: boolean) => sockets[0].emit({ type: snapshot ? 'subscribed/order_book' : 'update/order_book', channel: 'order_book:1', timestamp: time.wall, offset: 999999, order_book: { code: 0, nonce, begin_nonce: begin, bids: [{ price: '100', size: '1' }], asks: [{ price: '101', size: '1' }], last_updated_at: time.wall * 1000 - 1000 } });
    emit(10, 9, true); emit(11, 10, false); emit(12, 11, false); // fills the first capture (3 frames)
    emit(13, 12, false); // capacity hit on the previous frame: this frame must land in the successor
    const captures = f.evidence!.list();
    expect(captures.filter(c => c.state === 'limited')).toHaveLength(1);
    const successor = captures.find(c => c.state === 'capturing')!;
    expect(successor.id).toContain('-r1');
    expect(successor.frames).toBe(1);
    emit(14, 13, false);
    expect(f.evidence!.list().find(c => c.state === 'capturing')!.frames).toBe(2);
  } finally { f.stop(); s.db.close(); }
});
