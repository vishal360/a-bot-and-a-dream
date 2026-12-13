import { afterEach, expect, test } from 'bun:test';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectLighterBtcCandleHour } from '../scripts/inspect-lighter-btc-candle-hour';
import { sha256Hex } from '../src/paper-release-manifest';
import { recordLighterBtcCandleHour, replaceFile, type CandleRecorderFixture } from '../src/lighter-btc-candle-recorder';
import type { StreamSocket } from '../src/lighter-stream';

function renameFixture(code = 'EPERM') {
  const original = Object.assign(new Error('rename failed'), { code });
  const sleeps: number[] = [];
  let elapsedMs = 0;
  const deps = {
    platform: 'win32',
    rename: (): void => { throw original; },
    lstat: () => ({ isFile: () => true }),
    sleep: (ms: number) => { sleeps.push(ms); elapsedMs += ms; },
    now: () => elapsedMs,
  };
  return { deps, original, sleeps };
}

function thrownBy(run: () => void) {
  try { run(); } catch (error) { return error; }
  throw new Error('Expected rename to fail');
}

for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  test(`replaceFile retries Windows ${code} on a regular file until publication succeeds`, () => {
    const { deps, original, sleeps } = renameFixture(code);
    let attempts = 0;
    replaceFile('temp', 'heartbeat', { ...deps, rename: (temp, target) => {
      expect([temp, target]).toEqual(['temp', 'heartbeat']);
      if (++attempts <= 3) throw original;
    } });
    expect(attempts).toBe(4);
    expect(sleeps).toEqual([5, 10, 20]);
  });
}

test('replaceFile keeps the first failure and bounds persistent Windows contention to three seconds', () => {
  const { deps, original, sleeps } = renameFixture();
  let attempts = 0;
  const error = thrownBy(() => replaceFile('temp', 'heartbeat', { ...deps, rename: () => {
    if (++attempts === 1) throw original;
    throw Object.assign(new Error('still busy'), { code: 'EPERM' });
  } }));
  expect(error).toBe(original);
  expect(attempts).toBe(sleeps.length + 1);
  expect(sleeps.slice(0, 7)).toEqual([5, 10, 20, 40, 80, 160, 200]);
  expect(Math.max(...sleeps)).toBe(200);
  expect(deps.now()).toBeLessThanOrEqual(3_000);
  expect(deps.now() + 200).toBeGreaterThan(3_000);
});

test('replaceFile stops on a permanent retry error and reports the first failure', () => {
  const { deps, original, sleeps } = renameFixture();
  let attempts = 0;
  const error = thrownBy(() => replaceFile('temp', 'heartbeat', { ...deps, rename: () => {
    if (++attempts === 1) throw original;
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  } }));
  expect(error).toBe(original);
  expect(attempts).toBe(2);
  expect(sleeps).toEqual([5]);
});

test('replaceFile counts probe time against the deadline before scheduling a sleep', () => {
  const { deps, original, sleeps } = renameFixture();
  let elapsedMs = 0;
  const error = thrownBy(() => replaceFile('temp', 'heartbeat', { ...deps, now: () => elapsedMs,
    lstat: () => { elapsedMs = 2_999; return deps.lstat(); },
  }));
  expect(error).toBe(original);
  expect(sleeps).toEqual([]);
});

test('replaceFile never starts a late retry if the first sleep overshoots the deadline', () => {
  const { deps, original } = renameFixture();
  let attempts = 0;
  const error = thrownBy(() => replaceFile('temp', 'heartbeat', { ...deps,
    rename: () => { if (++attempts === 1) throw original; }, sleep: () => deps.sleep(3_001),
  }));
  expect(error).toBe(original);
  expect(attempts).toBe(1);
});

for (const target of ['directory', 'symlink', 'missing', 'probe failure']) {
  test(`replaceFile preserves the rename error without sleeping on ${target}`, () => {
    const { deps, original, sleeps } = renameFixture();
    const probes: string[] = [];
    const error = thrownBy(() => replaceFile('temp', 'heartbeat', { ...deps, lstat: path => {
      probes.push(path);
      if (target === 'probe failure') throw Object.assign(new Error('probe failed'), { code: 'EPERM' });
      if (target === 'missing') return undefined;
      return { isFile: () => false, isDirectory: () => target === 'directory', isSymbolicLink: () => target === 'symlink' };
    } }));
    expect(error).toBe(original);
    expect(probes).toEqual(['heartbeat']);
    expect(sleeps).toEqual([]);
  });
}

for (const [platform, code] of [['linux', 'EPERM'], ['win32', 'ENOSPC']]) {
  test(`replaceFile skips probes and sleeps for ${platform} ${code}`, () => {
    const { deps, original, sleeps } = renameFixture(code);
    let probes = 0;
    const error = thrownBy(() => replaceFile('temp', 'heartbeat', { ...deps, platform,
      lstat: () => { probes++; return deps.lstat(); },
    }));
    expect(error).toBe(original);
    expect(probes).toBe(0);
    expect(sleeps).toEqual([]);
  });
}

test('replaceFile serializes heartbeat publication ahead of queued frame and tick callbacks', async () => {
  const { deps, original } = renameFixture();
  const log: string[] = [];
  replaceFile('temp', 'heartbeat', { ...deps,
    rename: () => {
      if (log.length) { log.push('rename-ok'); return; }
      log.push('rename-fail');
      setTimeout(() => log.push('timer'), 0);
      queueMicrotask(() => log.push('microtask'));
      throw original;
    },
    sleep: ms => { log.push('sleep'); deps.sleep(ms); },
  });
  expect(log).toEqual(['rename-fail', 'sleep', 'rename-ok']);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(log.slice(3)).toEqual(['microtask', 'timer']);
});

const hour = 3_600_000;
const bucket = 300_000;
const start = Date.UTC(2026, 11, 6, 12);
const end = start + hour;

class FixtureSocket implements StreamSocket {
  readyState = 0;
  onopen: StreamSocket['onopen'] = null;
  onmessage: StreamSocket['onmessage'] = null;
  onclose: StreamSocket['onclose'] = null;
  onerror: StreamSocket['onerror'] = null;
  readonly sent: unknown[] = [];
  open() {
    this.readyState = 1;
    this.onopen?.call(this as unknown as WebSocket, new Event('open'));
  }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; }
  frame(frame: unknown) { this.raw(JSON.stringify(frame)); }
  raw(data: string) {
    this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data }));
  }
  disconnect() {
    this.close();
    this.onclose?.call(this as unknown as WebSocket, { code: 1006, reason: '', wasClean: false } as CloseEvent);
  }
}

function row(t: number, i: number, v = 1) {
  return { t, o: 100, h: 102, l: 99, c: 101, v, V: v * 100, i };
}
function snapshot(resolution: '5m' | '1h', timestamp: number) {
  const span = resolution === '5m' ? bucket : hour;
  return { type: 'subscribed/candle', channel: `candle:1:${resolution}`, timestamp,
    candles: [row(Math.floor(timestamp / span) * span, 1)] };
}
function rollover(resolution: '5m' | '1h', close: number, id: number) {
  const span = resolution === '5m' ? bucket : hour;
  return { type: 'update/candle', channel: `candle:1:${resolution}`, timestamp: close + 50,
    candles: [row(close - span, id, span / bucket), row(close, id + 1)] };
}

const directories: string[] = [];
const pending: (() => Promise<unknown>)[] = [];
function freshPath() {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-candle-recorder-'));
  directories.push(directory);
  return join(directory, 'capture.ndjson');
}
afterEach(async () => {
  await Promise.all(pending.splice(0).map(stop => stop()));
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function inspect(path: string) {
  const bytes = readFileSync(path);
  return inspectLighterBtcCandleHour(bytes, sha256Hex(bytes));
}

function subscribe(socket: FixtureSocket, timestamp: number) {
  socket.open();
  socket.frame({ type: 'connected' });
  socket.frame(snapshot('5m', timestamp));
  socket.frame(snapshot('1h', timestamp));
}

const badEvents = [
  { name: 'peer disconnect', inject: (socket: FixtureSocket) => socket.disconnect() },
  { name: 'venue shutdown', inject: (socket: FixtureSocket) => socket.frame({ type: 'shutdown' }) },
  { name: 'invalid JSON', inject: (socket: FixtureSocket) => socket.raw('{"type":"update/candle"') },
  { name: 'duplicate five-minute subscription', inject: (socket: FixtureSocket, wall: number) => socket.frame(snapshot('5m', wall)) },
  { name: 'a second connection root', inject: (socket: FixtureSocket) => socket.frame({ type: 'connected' }) },
  { name: 'a malformed forming candle', inject: (socket: FixtureSocket, wall: number) => socket.frame({
    ...snapshot('5m', wall), type: 'update/candle', candles: [null],
  }) },
];

function readLines(path: string) {
  const text = readFileSync(path, 'utf8');
  expect(text.endsWith('\n')).toBe(true);
  return text.trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
}

function fixture(write?: CandleRecorderFixture['write']) {
  const path = freshPath();
  const time = { wall: start - 5_000, mono: 100 };
  const socket = new FixtureSocket();

  let tick: (() => void) | undefined;
  let connections = 0;
  const controller = new AbortController();
  const options = { output: path, hourStartMs: start, signal: controller.signal };
  const hooks: CandleRecorderFixture = {
    clock: () => ({ ...time }), connect: () => { connections++; return socket; }, write,
    everySecond: callback => { tick = callback; return () => { tick = undefined; }; },
  };
  const result = recordLighterBtcCandleHour(options, hooks);
  pending.push(() => { controller.abort(); return result; });
  return {
    path, socket, time, result, connections: () => connections,
    tick: () => tick?.(), advance(ms: number) { time.wall += ms; time.mono += ms; },
  };
}

type Fixture = ReturnType<typeof fixture>;

// Keep the fixture socket active between candle closes.
function sendHour(f: Fixture, omitFirstClose = false, beforeHourlyClose?: () => void, afterSnapshots?: () => void) {
  subscribe(f.socket, f.time.wall);
  afterSnapshots?.();
  for (let slot = 1; slot <= 12; slot++) {
    const close = start + slot * bucket;
    while (f.time.wall + 60_000 < close + 200) {
      f.advance(60_000);
      f.tick();
      f.socket.frame({ type: 'pong' });
    }
    f.advance(close + 200 - f.time.wall);
    if (!omitFirstClose || slot > 1) f.socket.frame(rollover('5m', close, slot * 2));
  }
  f.advance(100);
  beforeHourlyClose?.();
  f.socket.frame(rollover('1h', end, 24));
}

test('durable short writes reconstruct exactly one native BTC hour under the returned pin', async () => {
  const f = fixture((fd, bytes, position) => writeSync(fd, bytes, 0, Math.min(45, bytes.length), position));
  expect(readLines(f.path)).toEqual([expect.objectContaining({ type: 'scheduled', startMs: start, endMs: end })]);
  sendHour(f);
  const result = await f.result;
  expect(result.status).toBe('target-reached');
  const bytes = readFileSync(f.path);
  expect(result.sourceSha256).toBe(sha256Hex(bytes));
  expect(inspectLighterBtcCandleHour(bytes, result.sourceSha256!)).toMatchObject({
    status: 'hourly-match', availableAtMs: end + 200, missingFiveMinuteClosesMs: [],
  });
  const lines = readLines(f.path);
  expect(lines.at(-1)).toMatchObject({ status: 'target-reached', count: lines.length - 2, closedMs: end + 300 });
  expect(lines.at(-2)).toMatchObject({ receivedMs: end + 300, receivedMonoMs: f.time.mono, frame: rollover('1h', end, 24) });
  expect(JSON.parse(readFileSync(f.path + '.heartbeat.json', 'utf8'))).toMatchObject({
    status: 'completed', sha256: result.sourceSha256, runId: lines[0].runId, count: result.count,
  });
  expect(f.socket.sent.slice(0, 2)).toEqual([
    { type: 'subscribe', channel: 'candle/1/5m' }, { type: 'subscribe', channel: 'candle/1/1h' },
  ]);
  expect(f.socket.sent).toContainEqual({ type: 'ping' });
  expect(f.socket.readyState).toBe(3);
});

for (const { name, inject } of badEvents) {
  test(`retains a failed, count-consistent capture after ${name}, without reconnecting`, async () => {
    const f = fixture();
    subscribe(f.socket, f.time.wall);
    inject(f.socket, f.time.wall);
    const result = await f.result;
    expect(result.status).toBe('failed');
    expect(result.reason).toBeTruthy();
    const lines = readLines(f.path);
    expect(lines[1].frame).toEqual({ type: 'connected' });
    expect(result.count).toBe(lines.length - 2);
    expect(lines.at(-1)).toMatchObject({ count: result.count, status: 'failed', reason: result.reason });
    expect(result.sourceSha256).toBe(sha256Hex(readFileSync(f.path)));
    expect(inspect(f.path).status).toBe('capture-incomplete');
    if (name === 'invalid JSON') expect(lines.at(-2).raw).toBe('{"type":"update/candle"');
    f.tick();
    expect(f.connections()).toBe(1);
  });
}

test('a missing five-minute close cannot be hidden by both final rollovers', async () => {
  const f = fixture();
  sendHour(f, true);
  expect(await f.result).toMatchObject({ status: 'failed', reason: 'coverage-incomplete' });
  expect(inspect(f.path).status).toBe('capture-incomplete');
});

test('venue pings receive pongs, but outbound pings cannot extend an idle socket', async () => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  f.socket.frame({ type: 'ping' });
  expect(f.socket.sent.at(-1)).toEqual({ type: 'pong' });
  f.advance(60_000);
  f.tick();
  expect(f.socket.sent.at(-1)).toEqual({ type: 'ping' });
  f.advance(31_000);
  f.tick();
  expect(await f.result).toMatchObject({ status: 'failed', reason: expect.stringMatching(/heartbeat|timeout/i) });
});

test.each([
  { name: 'both stalled', wall: 0, mono: 0 },
  { name: 'wall stalls while monotonic advances', wall: 0, mono: 2_001 },
  { name: 'monotonic clock regresses', wall: 1, mono: -1 },
])('stops when clocks are $name', async ({ wall, mono }) => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  f.time.wall += wall;
  f.time.mono += mono;
  f.tick();
  expect(await f.result).toMatchObject({ status: 'failed', reason: expect.stringMatching(/clock/i) });
  expect(inspect(f.path).status).toBe('capture-incomplete');
});

test('refuses to adopt an existing capture and leaves its bytes untouched', async () => {
  const path = freshPath();
  const prior = 'existing evidence\n';
  writeFileSync(path, prior);
  let connections = 0;
  await expect(recordLighterBtcCandleHour({ output: path, hourStartMs: start }, {
    clock: () => ({ wall: start - 1000, mono: 0 }), connect: () => { connections++; return new FixtureSocket(); },
  })).rejects.toThrow();
  expect(connections).toBe(0);
  expect(readFileSync(path, 'utf8')).toBe(prior);
});

test('a recovered short write preserves the committed prefix and appends one pinned failed footer', async () => {
  let short = false;
  const f = fixture((fd, bytes, position) => {
    if (short) { short = false; throw new Error('fixture disk full'); }
    if (bytes.includes('"break-write"')) {
      short = true;
      return writeSync(fd, bytes, 0, 12, position);
    }
    return writeSync(fd, bytes, 0, bytes.length, position);
  });
  subscribe(f.socket, f.time.wall);
  const prefix = readFileSync(f.path);
  f.socket.frame({ type: 'ping', marker: 'break-write' });
  const result = await f.result;
  expect(result).toMatchObject({ status: 'failed', reason: expect.stringContaining('fixture disk full'), count: 3 });
  const bytes = readFileSync(f.path);
  expect(bytes.subarray(0, prefix.length)).toEqual(prefix);
  expect(readLines(f.path).at(-1)).toEqual({ status: 'failed', count: 3, closedMs: result.closedMs, reason: 'fixture disk full' });
  expect(result.sourceSha256).toBe(sha256Hex(bytes));
  expect(inspect(f.path)).toMatchObject({ status: 'capture-incomplete', reason: 'failed' });
  expect(JSON.parse(readFileSync(f.path + '.heartbeat.json', 'utf8'))).toMatchObject({ status: 'failed', count: 3 });
});

test('permanent disk failure during the success footer cannot report or replay success', async () => {
  let broken = false;
  const f = fixture((fd, bytes, position) => {
    if (broken) throw new Error('terminal write unavailable');
    if (bytes.includes('"status":"target-reached"')) {
      broken = true;
      return writeSync(fd, bytes, 0, bytes.length - 1, position);
    }
    return writeSync(fd, bytes, 0, bytes.length, position);
  });
  sendHour(f);
  const result = await f.result;
  expect(broken).toBe(true);
  expect(result.status).toBe('failed');
  const lines = readLines(f.path);
  expect(lines.at(-1).frame).toEqual(rollover('1h', end, 24));
  expect(inspect(f.path)).toMatchObject({ status: 'capture-incomplete', reason: 'missing-terminal-footer' });
  expect(JSON.parse(readFileSync(f.path + '.heartbeat.json', 'utf8')).status).toBe('failed');
});

test('ongoing feed traffic cannot extend the fixed hour grace deadline', async () => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  while (f.time.wall < end) {
    f.advance(Math.min(60_000, end - f.time.wall));
    f.socket.frame({ type: 'pong' });
  }
  f.advance(30_000);
  f.tick();
  expect(await f.result).toMatchObject({ status: 'failed', reason: expect.stringMatching(/deadline/i) });
  expect(inspect(f.path).status).toBe('capture-incomplete');
});

test('an oversized UTF-8 frame inside the character limit does not exceed the disk line bound', async () => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  const raw = JSON.stringify({ type: 'ping', payload: '\u20ac'.repeat(6000) });
  expect(raw.length).toBeLessThan(16_384);
  expect(Buffer.byteLength(raw)).toBeGreaterThan(16_384);
  f.socket.raw(raw);
  expect(await f.result).toMatchObject({ status: 'failed', count: 3 });
  expect(readFileSync(f.path).length).toBeLessThan(16_384);
});

test('a multiline wire message occupies one observation and preserves the original text', async () => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  const raw = '{\r\n  "type": "ping",\r\n  "text": "fixture"\r\n}';
  f.socket.raw(raw);
  f.socket.disconnect();
  expect((await f.result).count).toBe(4);
  expect(readLines(f.path).at(-2)).toMatchObject({ frame: JSON.parse(raw), raw });
});

test('a valid hour cannot bless a scheduled header rewritten after the durable write', async () => {
  const f = fixture();
  const header = readFileSync(f.path, 'utf8');
  // Keep both the JSON and byte inventory valid. Only the committed prefix digest changes.
  const oldId = JSON.parse(header).runId as string;
  const offset = header.indexOf(oldId);
  expect(offset).toBeGreaterThan(0);
  const file = openSync(f.path, 'r+');
  try {
    const replacement = Buffer.from(oldId.startsWith('0') ? '1' : '0');
    writeSync(file, replacement, 0, 1, offset);
  } finally { closeSync(file); }
  sendHour(f);
  const result = await f.result;
  expect(result.status).toBe('failed');
  expect(result.sourceSha256).toBeUndefined();
  expect(inspect(f.path).status).toBe('capture-incomplete');
});

test.each([-1, 1])('checks the inclusive depth-recorder drift limit on each receipt (sign %i)', async sign => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  // No supervisor tick between these two messages.
  f.advance(2_000);
  f.time.mono += sign * 1_000;
  f.socket.frame({ type: 'ping' });
  expect(readLines(f.path).at(-1)).toMatchObject({ receivedMs: f.time.wall, receivedMonoMs: f.time.mono });
  f.advance(2);
  f.time.mono += sign;
  f.socket.frame({ type: 'ping' });
  expect(await f.result).toMatchObject({ status: 'failed', count: 4, reason: expect.stringMatching(/clock/i) });
});

test('an idle gap detected by the next message fails before the next supervisor tick', async () => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  f.advance(90_001);
  f.socket.frame({ type: 'pong' });
  expect(await f.result).toMatchObject({ status: 'failed', count: 3, reason: 'Socket heartbeat timeout' });
});

test('a corrupt but parseable success footer is rolled back before publishing its pin', async () => {
  const f = fixture((fd, bytes, position) => {
    if (bytes.includes('"status":"target-reached"')) {
      // Same byte count, different bytes from the proposed digest.
      const { status, count, closedMs } = JSON.parse(bytes.toString());
      const corrupt = Buffer.from(JSON.stringify({ count, status, closedMs }) + '\n');
      return writeSync(fd, corrupt, 0, corrupt.length, position);
    }
    return writeSync(fd, bytes, 0, bytes.length, position);
  });
  sendHour(f);
  const result = await f.result;
  expect(result).toMatchObject({ status: 'failed', reason: 'Durable capture digest mismatch' });
  expect(readLines(f.path).at(-1)).toMatchObject({ status: 'failed', count: result.count });
  expect(result.sourceSha256).toBe(sha256Hex(readFileSync(f.path)));
  expect(JSON.parse(readFileSync(f.path + '.heartbeat.json', 'utf8'))).toMatchObject({
    status: 'failed', sha256: result.sourceSha256,
  });
});

test('failure to publish the completed heartbeat replaces the proposed success footer', async () => {
  const f = fixture();
  const beat = f.path + '.heartbeat.json';
  sendHour(f, false, () => {
    renameSync(beat, beat + '.prior');
    mkdirSync(beat);
  });
  const result = await f.result;
  expect(result).toMatchObject({ status: 'failed', reason: expect.stringContaining('heartbeat failure') });
  expect(readLines(f.path).at(-1)).toMatchObject({ status: 'failed', count: result.count });
  expect(result.sourceSha256).toBe(sha256Hex(readFileSync(f.path)));
});

test('a pending hourly publication after the boundary never substitutes for an explicit close', async () => {
  const f = fixture();
  // Observed on Dec 9 at 06:00:00.239 UTC (received +312 ms). The single
  // old-bucket row preceded the explicit rollover; it is not a closed bar.
  const single = (close: number) => ({ type: 'update/candle', channel: 'candle:1:1h',
    timestamp: close + 239, candles: [row(close - hour, 47)] });
  sendHour(f, false, () => f.socket.frame(single(end)), () => {
    f.advance(start + 312 - f.time.wall);
    f.socket.frame(single(start));
    f.socket.frame(rollover('1h', start, 2));
  });
  expect((await f.result).status).toBe('target-reached');
  const rows = readLines(f.path);
  const replay = (items: unknown[]) => {
    const bytes = Buffer.from(items.map(item => JSON.stringify(item)).join('\n') + '\n');
    return inspectLighterBtcCandleHour(bytes, sha256Hex(bytes));
  };
  expect(replay(rows)).toMatchObject({ status: 'hourly-match', native: { closed: { i: 24 } } });
  // Removing only the explicit native close still leaves the single at the
  // target, but it must not count as the final hourly observation.
  const withoutPair = rows.slice(0, -2);
  expect(replay([...withoutPair, { ...rows.at(-1), count: withoutPair.length - 1 }]))
    .toMatchObject({ status: 'coverage-incomplete', native: null });
  const { publicationPolicy, ...oldHeader } = rows[0];
  expect(publicationPolicy).toBe('bounded-pre-rollover/v2');
  expect(() => replay([oldHeader, ...rows.slice(1)])).toThrow('forming candle');
});

test.each(['expired', 'regressed'] as const)('rejects a %s pending hourly publication', async fault => {
  const f = fixture();
  subscribe(f.socket, f.time.wall);
  f.advance(start + (fault === 'expired' ? 30_000 : 500) - f.time.wall);
  if (fault === 'regressed') f.socket.frame(rollover('1h', start, 2));
  f.socket.frame({ type: 'update/candle', channel: 'candle:1:1h', timestamp: f.time.wall, candles: [row(start - hour, 1)] });
  expect(await f.result).toMatchObject({ status: 'failed', reason: expect.stringContaining('forming candle') });
});
