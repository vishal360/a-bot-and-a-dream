/** One read-only connection, one immutable dual-resolution BTC hour capture. */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, ftruncateSync, linkSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { inspectLighterBtcCandleHour } from '../scripts/inspect-lighter-btc-candle-hour';
import { readBoundedCandleFile } from '../scripts/verify-btc-candle-bundle';
import type { BookClock } from './lighter-book';
import { BTC_CANDLE_PUBLICATION_POLICY, readBtcCandlePublication, LIGHTER_BTC_CANDLE_SPANS, readLighterBtcCandleRollover, type LighterBtcCandleResolution } from './lighter-btc-candle-rollover';
import { lighterStreamUrl, type StreamSocket } from './lighter-stream';
import { sha256Hex, strictJsonParse } from './paper-release-manifest';
import { assertSafePath } from './path-safety';

const hour = LIGHTER_BTC_CANDLE_SPANS['1h'];
const MAX_BYTES = 16 * 1024 * 1024, MAX_FRAMES = 20_000, MAX_LINE_BYTES = 16_384;
const GRACE_MS = 30_000, IDLE_MS = 90_000, TICK_MS = 1_000;
// Same inclusive wall/monotonic divergence limit as scripts/record-btc-archive.ts.
const CLOCK_DRIFT_LIMIT_MS = 1_000;
const validWall = (n: number) => Number.isSafeInteger(n) && n >= 1e12 && n <= 8.64e15;
const reason = (error: unknown) => error instanceof Error && error.message ? error.message.slice(0, 200) : 'Recorder failure';

export interface CandleRecorderFixture {
  connect?: () => StreamSocket;
  clock?: () => BookClock;
  /** Invoke tick once per elapsed second. Return the cancellation function. */
  everySecond?: (tick: () => void) => () => void;
  /** Same contract as a positional synchronous write; enables short-write and disk-fault fixtures. */
  write?: (fd: number, bytes: Buffer, position: number) => number;
}
interface Options { output: string; hourStartMs: number; signal?: AbortSignal }
interface Result {
  status: 'target-reached' | 'failed';
  count: number;
  closedMs: number;
  reason?: string;
  sourceSha256?: string;
}

// On Windows a rename onto the heartbeat can briefly fail while another process (for example an
// antivirus scan) still holds the file through the just-unlinked exclusive-publication link.
const RENAME_RETRY_BUDGET_MS = 3_000;
const transientWindowsRename = (error: unknown, platform: string) => platform === 'win32' &&
  ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException)?.code ?? '');

type ReplaceDeps = {
  rename: (temp: string, target: string) => void;
  lstat: (path: string) => { isFile: () => boolean } | undefined;
  sleep: (ms: number) => void;
  now: () => number;
  platform: string;
};
const defaultReplaceDeps: ReplaceDeps = {
  rename: renameSync, lstat: path => lstatSync(path, { throwIfNoEntry: false }),
  sleep: Bun.sleepSync, now: () => performance.now(), platform: process.platform,
};

/** Retry only transient Windows sharing violations on a regular file. On failure rethrow the first rename error.
 * Synchronous publication prevents interleaving that could let a stale heartbeat overwrite a newer one.
 * Retry waits block the event loop for up to RENAME_RETRY_BUDGET_MS, delaying timestamps on queued frames.
 */
export function replaceFile(temp: string, target: string, deps = defaultReplaceDeps) {
  const deadline = deps.now() + RENAME_RETRY_BUDGET_MS;
  let original: unknown;
  for (let delayMs = 5; ; delayMs = Math.min(delayMs * 2, 200)) {
    try { return deps.rename(temp, target); }
    catch (error) {
      original ??= error;
      if (!transientWindowsRename(error, deps.platform)) break;
    }
    try {
      if (!deps.lstat(target)?.isFile() || deps.now() + delayMs >= deadline) break;
      deps.sleep(delayMs);
      if (deps.now() >= deadline) break;
    } catch { break; } // A failed probe or wait must preserve the rename diagnostic.
  }
  throw original;
}

function writeAll(fd: number, bytes: Buffer, write: (fd: number, data: Buffer, position: number) => number, position = 0) {
  for (let offset = 0; offset < bytes.length;) {
    const n = write(fd, bytes.subarray(offset), position + offset);
    if (!Number.isSafeInteger(n) || n <= 0 || n > bytes.length - offset) throw new Error('Incomplete synchronous write');
    offset += n;
  }
  fsyncSync(fd);
}

export async function recordLighterBtcCandleHour({ output, hourStartMs: startMs, signal }: Options, fixture: CandleRecorderFixture = {}): Promise<Result> {
  const endMs = startMs + hour;
  const clock = fixture.clock ?? (() => ({ wall: Date.now(), mono: performance.now() }));
  const anchor = { ...clock() };
  if (!validWall(startMs) || startMs % hour || !validWall(endMs) || !validWall(anchor.wall) ||
      !Number.isFinite(anchor.mono) || anchor.mono < 0 || anchor.wall >= startMs || startMs - anchor.wall > LIGHTER_BTC_CANDLE_SPANS['5m']) {
    throw new Error('Expected a future UTC hour within five minutes and valid starting clocks');
  }
  const capture = assertSafePath(output), heartbeat = assertSafePath(capture + '.heartbeat.json');
  const writeAt = (fd: number, bytes: Buffer, position: number) => writeSync(fd, bytes, 0, bytes.length, position);
  const write = fixture.write ?? writeAt;
  let fd = openSync(capture, 'wx', 0o600);
  function closeCapture() {
    if (fd < 0) return;
    const file = fd;
    fd = -1; // Do not retry close on a descriptor that the OS may have released.
    closeSync(file);
  }
  const runId = randomUUID();
  const hash = createHash('sha256');
  let size = 0, count = 0, last = anchor, heartbeatMono = anchor.mono;
  let ownsHeartbeat = false, prefixIntact = true;
  let ticksRemaining = Math.ceil((endMs + GRACE_MS - anchor.wall) / TICK_MS);
  function append(bytes: Buffer, verify?: () => void) {
    try {
      writeAll(fd, bytes, write, size);
      verify?.();
    } catch (error) {
      // A partial write may have moved the file offset past size. The next write uses size explicitly.
      try {
        ftruncateSync(fd, size);
        fsyncSync(fd);
      } catch (rollbackError) {
        prefixIntact = false;
        throw new Error(reason(error) + '; capture rollback failed: ' + reason(rollbackError));
      }
      throw error;
    }
    size += bytes.length;
    hash.update(bytes);
  }
  const line = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');
  function pulse(status: 'recording' | 'completed' | 'failed', extra: object = {}) {
    // Atomically publish complete JSON, including the very first (exclusive) heartbeat.
    const temp = heartbeat + '.' + randomUUID() + '.tmp';
    const file = openSync(temp, 'wx', 0o600);
    let renamed = false;
    try {
      try { writeAll(file, line({ ...extra, status, updatedAtMs: last.wall, pid: process.pid, runId, count }), writeAt); }
      finally { closeSync(file); }
      if (ownsHeartbeat) {
        replaceFile(temp, heartbeat);
        renamed = true;
      } else {
        linkSync(temp, heartbeat);
        ownsHeartbeat = true;
      }
    } finally { if (!renamed) unlinkSync(temp); }
    heartbeatMono = last.mono;
  }
  function checkClock() {
    const now = { ...clock() };
    if (!validWall(now.wall) || !Number.isFinite(now.mono) || now.wall < last.wall || now.mono < last.mono ||
        Math.abs((now.wall - anchor.wall) - (now.mono - anchor.mono)) > CLOCK_DRIFT_LIMIT_MS) throw new Error('Invalid or diverging receipt clocks');
    last = now;
    if (now.wall >= endMs + GRACE_MS || now.mono - anchor.mono >= endMs + GRACE_MS - anchor.wall) throw new Error('Capture deadline expired');
    return now;
  }
  let socket: StreamSocket | undefined, cancel: (() => void) | undefined;
  let connected = false, opened = false, finished = false;
  let lastFrameMono = anchor.mono, lastPingMono = anchor.mono, lastTick = anchor;
  const roots = new Set<LighterBtcCandleResolution>(), finalCloses = new Set<LighterBtcCandleResolution>();
  const lastOpen = new Map<LighterBtcCandleResolution, number>();
  let settle!: (result: Result) => void;
  const completion = new Promise<Result>(resolve => { settle = resolve; });
  function finish(failure?: string) {
    if (finished) return;
    finished = true;
    let result: Result = { status: 'failed', count, closedMs: last.wall, reason: failure };
    try {
      result.closedMs = checkClock().wall;
      if (!failure) {
        const prefix = readBoundedCandleFile(capture, MAX_BYTES);
        if (sha256Hex(prefix) !== hash.copy().digest('hex')) throw new Error('Durable capture prefix changed');
        const success: Result = { status: 'target-reached', count, closedMs: last.wall };
        const footer = line(success);
        const candidate = Buffer.concat([prefix, footer]), pin = sha256Hex(candidate);
        const report = inspectLighterBtcCandleHour(candidate, pin);
        if (report.status !== 'hourly-match') throw new Error(report.status);
        const identity = fstatSync(fd, { bigint: true });
        append(footer, () => {
          try {
            closeCapture();
            if (sha256Hex(readBoundedCandleFile(capture, MAX_BYTES)) !== pin) throw new Error('Durable capture digest mismatch');
            pulse('completed', { closedMs: success.closedMs, sha256: pin });
          } catch (error) {
            // Roll back only our own capture if closing, readback or heartbeat publication failed.
            const recovery = openSync(assertSafePath(capture), 'r+');
            try {
              const stat = fstatSync(recovery, { bigint: true });
              if (stat.dev !== identity.dev || stat.ino !== identity.ino || stat.nlink !== 1n) throw new Error('Capture replaced during finalization');
              fd = recovery;
            } finally { if (fd !== recovery) closeSync(recovery); }
            throw error;
          }
        });
        result = { ...success, sourceSha256: pin };
      }
    } catch (error) { result.reason = failure || reason(error); }
    if (result.status === 'failed') {
      if (size && prefixIntact) {
        try {
          append(line(result));
          closeCapture();
          const pin = hash.copy().digest('hex');
          if (sha256Hex(readBoundedCandleFile(capture, MAX_BYTES)) !== pin) throw new Error('Failed capture digest mismatch');
          result.sourceSha256 = pin;
        } catch (error) { result.reason += '; terminal capture failure: ' + reason(error); }
      }
      if (ownsHeartbeat || !size) {
        try { pulse('failed', { closedMs: result.closedMs, reason: result.reason, sha256: result.sourceSha256 }); }
        catch (error) { result.reason += '; heartbeat failure: ' + reason(error); }
      }
    }
    settle(result);
  }
  const abort = () => finish('interrupted');
  function handle(action: () => void) {
    if (finished) return;
    try { action(); } catch (error) { finish(reason(error)); }
  }
  function recordFrame(raw: unknown) {
    const { wall: receivedMs, mono: receivedMonoMs } = checkClock();
    if (receivedMonoMs - lastFrameMono > IDLE_MS) throw new Error('Socket heartbeat timeout');
    lastFrameMono = receivedMonoMs;
    if (typeof raw !== 'string' || raw.length > MAX_LINE_BYTES || count >= MAX_FRAMES) throw new Error('Invalid or excessive socket frames');
    const envelope = { receivedMs, receivedMonoMs };
    let frame: { type?: string; channel?: string; timestamp?: number; candles?: unknown[]; error?: unknown };
    function observation(bytes: Buffer) {
      if (bytes.length > MAX_LINE_BYTES || size + bytes.length + 1024 > MAX_BYTES) throw new Error('Capture byte bound exceeded');
      append(bytes);
      count++;
    }
    try { frame = strictJsonParse(Buffer.from(raw)) as typeof frame; }
    catch (error) { observation(line({ ...envelope, raw })); throw error; }
    // Embed the exact wire JSON. For pretty-printed messages retain its verbatim text separately.
    observation(/[\r\n]/.test(raw) ? line({ ...envelope, frame, raw }) :
      Buffer.from(`{"receivedMs":${receivedMs},"receivedMonoMs":${receivedMonoMs},"frame":${raw}}\n`));
    if (!frame || frame.error || frame.type === 'shutdown' || frame.type === 'error') throw new Error('Invalid frame or venue shutdown/error');
    if (frame.type === 'connected') {
      if (connected) throw new Error('Duplicate connection root');
      connected = true;
      return;
    }
    if (!connected) throw new Error('Missing connection root');
    if (frame.type === 'ping') { socket!.send('{"type":"pong"}'); return; }
    if (frame.type === 'pong') return;
    const resolution = frame.channel === 'candle:1:5m' ? '5m' : frame.channel === 'candle:1:1h' ? '1h' : null;
    if (!resolution) throw new Error('Unexpected candle channel');
    if (frame.type === 'subscribed/candle') {
      if (roots.has(resolution) || receivedMs > startMs) throw new Error('Duplicate or late candle snapshot');
      roots.add(resolution);
    } else if (frame.type !== 'update/candle' || !roots.has(resolution)) throw new Error('Unexpected candle update before snapshot');
    if (frame.candles?.length === 1 && Array.isArray(frame.candles)) {
      const row = readBtcCandlePublication(frame.candles[0], frame.timestamp ?? 0, receivedMs, resolution, lastOpen.get(resolution));
      lastOpen.set(resolution, row.t);
      return;
    }
    if (frame.type === 'subscribed/candle') throw new Error('Invalid candle snapshot');
    const rollover = readLighterBtcCandleRollover(frame, receivedMs, resolution);
    if (!rollover) throw new Error('Missing explicit BTC rollover');
    lastOpen.set(resolution, Math.max(lastOpen.get(resolution) ?? 0, rollover.nextOpenMs));
    if (rollover.closeMs === endMs) finalCloses.add(resolution);
    if (finalCloses.size === 2) finish();
  }
  function supervise() {
    const now = checkClock();
    if (now.wall > startMs && roots.size !== 2) throw new Error('Missing pre-window snapshots');
    if (!socket) {
      const ws = fixture.connect ? fixture.connect() : new WebSocket(lighterStreamUrl);
      socket = ws;
      lastFrameMono = lastPingMono = now.mono;
      ws.onopen = () => handle(() => {
        checkClock();
        if (opened) throw new Error('Duplicate socket open');
        opened = true;
        for (const channel of ['candle/1/5m', 'candle/1/1h']) ws.send(JSON.stringify({ type: 'subscribe', channel }));
      });
      ws.onmessage = event => handle(() => recordFrame(event.data));
      ws.onclose = () => finish('socket-disconnected');
      ws.onerror = () => finish('socket-error');
    }
    if (socket && now.mono - lastFrameMono > IDLE_MS) throw new Error('Socket heartbeat timeout');
    if (connected && now.mono - lastPingMono >= 30_000) {
      socket!.send('{"type":"ping"}');
      lastPingMono = now.mono;
    }
    if (now.mono - heartbeatMono >= 2_000) pulse('recording');
  }
  try {
    append(line({ type: 'scheduled', publicationPolicy: BTC_CANDLE_PUBLICATION_POLICY, runId, pid: process.pid, startMs, endMs, startedMs: anchor.wall, startedMonoMs: anchor.mono }));
    pulse('recording');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    handle(supervise);
    if (!finished) {
      const tick = () => handle(() => {
        if (--ticksRemaining < 0) throw new Error('Recorder timer exceeded capture duration');
        supervise();
        if (last.mono <= lastTick.mono || last.wall <= lastTick.wall) throw new Error('Stalled recorder clock');
        lastTick = last;
      });
      if (fixture.everySecond) cancel = fixture.everySecond(tick);
      else { const timer = setInterval(tick, TICK_MS); cancel = () => clearInterval(timer); }
    }
  } catch (error) { finish(reason(error)); }

  try {
    return await completion;
  } finally {
    try {
      cancel?.();
      signal?.removeEventListener('abort', abort);
      socket?.close();
    } finally { closeCapture(); }
  }
}
