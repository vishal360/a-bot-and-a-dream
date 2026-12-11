import { expect, test } from 'bun:test';
import { withMinuteHeartbeats } from './fixtures/candle-hour-heartbeats';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectLighterBtcCandleHour } from '../scripts/inspect-lighter-btc-candle-hour';
import { sha256Hex } from '../src/paper-release-manifest';

const start = Date.UTC(2026, 11, 6, 12), hour = 3_600_000, end = start + hour, bucket = hour / 12;
const header = { type: 'scheduled', startMs: start, endMs: end };
const row = (t: number, i: number) => ({ t, o: 100, h: 102, l: 99, c: 101, v: 1, V: 100, i });
const update = (channel: string, timestamp: number, ...candles: ReturnType<typeof row>[]) => ({ type: 'update/candle', channel, timestamp, candles });
const capture = (frames: ReturnType<typeof makeFrames>, footer = { status: 'target-reached', count: frames.length, closedMs: end + 1500 }) =>
  Buffer.from([header, ...frames, footer].map(entry => JSON.stringify(entry)).join('\r\n') + '\r\n');
const run = (frames: ReturnType<typeof makeFrames>) => {
  const bytes = capture(frames);
  return inspectLighterBtcCandleHour(bytes, sha256Hex(bytes));
};

function makeFrames() {
  const fiveMinute = 'candle:1:5m', hourly = 'candle:1:1h';
  const frames = [
    { receivedMs: start - 500, frame: update('', 0) },
    { receivedMs: start - 400, frame: update(fiveMinute, start - 450, row(start - bucket, 1)) },
    { receivedMs: start - 300, frame: update(hourly, start - 350, row(start - hour, 1)) },
  ];
  frames[0].frame.type = 'connected';
  frames[1].frame.type = 'subscribed/candle';
  frames[2].frame.type = 'subscribed/candle';
  for (let slot = 1; slot <= 12; slot++) {
    const close = start + slot * bucket;
    frames.push({ receivedMs: close + 300, frame: update(fiveMinute, close + 100, row(close - bucket, slot * 4), row(close, slot * 4 + 1)) });
  }
  frames.push({ receivedMs: end + 400, frame: update(hourly, end + 130, { ...row(start, 48), v: 12, V: 1200 }, row(end, 49)) });
  return frames;
}

test('twelve explicit closes reconstruct the hour before the later native match is known', () => {
  const report = run(makeFrames());
  expect(report).toMatchObject({ status: 'hourly-match', missingFiveMinuteClosesMs: [], availableAtMs: end + 300, nativeMatchConfirmedAtMs: end + 400,
    combined: { t: start, o: 100, h: 102, l: 99, c: 101, v: 12, V: 1200, i: 48 }, native: { receivedMs: end + 400 },
    differences: [], scope: { forwardParityProven: false, orderAuthority: false } });
  const nativeFirst = makeFrames();
  nativeFirst.at(-1)!.receivedMs = end + 200;
  nativeFirst.sort((a, b) => a.receivedMs - b.receivedMs);
  expect(run(nativeFirst)).toMatchObject({ availableAtMs: end + 300, nativeMatchConfirmedAtMs: end + 300 });
  const tiny = makeFrames();
  tiny.at(-1)!.frame.candles[0].V += 0.00000000001;
  expect(run(tiny).status).toBe('hourly-match');
});

test('missing closes, native divergence and interrupted captures have distinct outcomes', () => {
  const frames = makeFrames();
  const removed = frames.splice(4, 1)[0];
  expect(run(frames)).toMatchObject({ status: 'coverage-incomplete', missingFiveMinuteClosesMs: [removed.receivedMs - 300] });
  const mismatch = makeFrames();
  mismatch.at(-1)!.frame.candles[0].c = 100.5;
  mismatch.at(-1)!.frame.candles[0].V += 1;
  expect(run(mismatch)).toMatchObject({ status: 'hourly-mismatch', nativeMatchConfirmedAtMs: null, differences: ['c', 'V'] });
  const unfinished = capture(mismatch, { count: mismatch.length, status: 'socket-error', closedMs: end + 1500 });
  expect(inspectLighterBtcCandleHour(unfinished, sha256Hex(unfinished))).toMatchObject({ status: 'capture-incomplete', reason: 'socket-error' });
});

test('rejects rewritten evidence, reconnects, regressions, and revisions of finalized closes', () => {
  const frames = makeFrames(), bytes = capture(frames);
  expect(() => inspectLighterBtcCandleHour(bytes, '0'.repeat(64))).toThrow('anchor mismatch');
  const reconnect = frames.slice();
  reconnect.splice(3, 0, { ...reconnect[0], receivedMs: start });
  expect(() => run(reconnect)).toThrow('multiple connections');
  const reversed = makeFrames();
  reversed[5].receivedMs = start;
  expect(() => run(reversed)).toThrow('receipt order');
  const revision = makeFrames();
  const changed = structuredClone(revision[3]);
  changed.receivedMs += 1;
  changed.frame.candles[0].c -= 0.5;
  revision.splice(4, 0, changed);
  expect(() => run(revision)).toThrow('was revised');
});

test('hour inspection CLI replays pinned bytes and distinguishes incomplete evidence', () => {
  const directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-candle-hour-'));
  try {
    const filename = join(directory, 'stream.ndjson');
    const cli = (bytes: Uint8Array) => {
      writeFileSync(filename, bytes);
      return Bun.spawnSync([process.execPath, 'scripts/inspect-lighter-btc-candle-hour.ts', filename, sha256Hex(bytes)]);
    };
    const complete = cli(capture(makeFrames()));
    expect(complete.exitCode).toBe(0);
    expect(JSON.parse(complete.stdout.toString()).status).toBe('hourly-match');
    const partial = cli(Buffer.from(JSON.stringify(header) + '\n'));
    expect(partial.exitCode).toBe(1);
    expect(JSON.parse(partial.stdout.toString()).status).toBe('capture-incomplete');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

const durableHeader = { ...header, pid: 321, runId: '00000000-0000-4000-8000-000000000001',
  startedMs: start - 1000, startedMonoMs: 50.25 };
function makeDurableFrames() {
  return withMinuteHeartbeats(makeFrames(), start).map(entry => ({ ...entry,
    receivedMonoMs: durableHeader.startedMonoMs + (entry.receivedMs - durableHeader.startedMs) }));
}
const ndjson = (entries: unknown[]) => Buffer.from(entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
const inspect = (bytes: Buffer) => inspectLighterBtcCandleHour(bytes, sha256Hex(bytes));

test('versioned clock evidence verifies recorder samples, separately from candle coverage', () => {
  const frames = makeDurableFrames();
  frames.at(-1)!.receivedMonoMs += 1000; // Inclusive recorder tolerance, measured from the anchor.
  const terminal = { status: 'target-reached', count: frames.length, closedMs: end + 400 };
  expect(inspect(ndjson([durableHeader, ...frames, terminal]))).toMatchObject({ status: 'hourly-match',
    clockEvidence: { schema: 'algory-lighter-btc-candle-hour-clock-v1', status: 'receipt-clocks-verified',
      runId: durableHeader.runId, startedMonoMs: 50.25, observations: frames.length,
      maximumAllowedDivergenceMs: 1000, maxDivergenceMs: 1000, terminalStatus: 'target-reached',
      lastReceipt: { receivedMs: end + 400, receivedMonoMs: frames.at(-1)!.receivedMonoMs } } });
  expect(inspect(ndjson([durableHeader, ...frames]))).toMatchObject({ status: 'capture-incomplete',
    reason: 'missing-terminal-footer', clockEvidence: { observations: frames.length, terminalStatus: null } });
  expect(inspect(ndjson([durableHeader]))).toMatchObject({ status: 'capture-incomplete',
    clockEvidence: { status: 'anchor-only', observations: 0, terminalStatus: null } });
  expect(run(makeFrames())).toMatchObject({ status: 'hourly-match', clockEvidence: { status: 'legacy-wall-only' } });
});

test('failed captures validate raw-only observations, footer count and wall clock', () => {
  const entry = { receivedMs: start, receivedMonoMs: 1050.25, raw: '{"bad"' };
  const failed = { status: 'failed', reason: 'invalid JSON', count: 1, closedMs: start };
  const replay = (observation: object, footer: object) => inspect(ndjson([durableHeader, observation, footer]));
  expect(replay(entry, failed)).toMatchObject({ status: 'capture-incomplete', reason: 'failed',
    clockEvidence: { observations: 1, terminalStatus: 'failed', maxDivergenceMs: 0 } });
  for (const footer of [{ ...failed, count: 0 }, { ...failed, closedMs: start - 1 }, { ...failed, reason: undefined },
    { ...failed, status: 'unknown' }, { ...failed, extra: 0 }]) {
    expect(() => replay(entry, footer)).toThrow('terminal inventory');
  }
  expect(() => replay({ ...entry, raw: undefined }, failed)).toThrow('observation fields');
  expect(() => replay({ ...entry, extra: 1 }, failed)).toThrow('observation fields');
});

test('failed capture distinguishes local clock continuity from a venue timestamp ahead of receipt', () => {
  const frame = { type: 'update/candle', channel: 'candle:1:1h', timestamp: start + 1 };
  const observation = { receivedMs: start, receivedMonoMs: 1050.25, frame };
  const footer = { status: 'failed', reason: 'Invalid BTC forming candle bucket or publication clock', count: 1, closedMs: start + 1 };
  const result = (timestamp: number) => inspect(ndjson([durableHeader, { ...observation, frame: { ...frame, timestamp } }, footer]));
  expect(result(start + 1)).toMatchObject({ status: 'capture-incomplete', clockEvidence: {
    status: 'receipt-clocks-verified', recorderReason: footer.reason, firstVenueClockLead: {
      observation: 1, channel: frame.channel, receivedMs: start, venueMs: start + 1, leadMs: 1 } } });
  expect(result(start)).toMatchObject({ status: 'capture-incomplete', clockEvidence: { firstVenueClockLead: null } });
});

test('durable clock replay rejects missing samples, regressions and cumulative drift even on prefixes', () => {
  const [first, second] = makeDurableFrames();
  for (const anchor of [{ ...durableHeader, startedMs: start }, { ...durableHeader, startedMs: start - bucket - 1 },
    { ...durableHeader, startedMonoMs: undefined }, { ...durableHeader, startedMonoMs: -1 },
    { ...durableHeader, runId: undefined }, { ...durableHeader, pid: '321' }]) {
    expect(() => inspect(ndjson([anchor, first]))).toThrow('anchor');
  }
  for (const entry of [{ ...first, receivedMonoMs: undefined }, { ...first, receivedMonoMs: '100' },
    { ...first, receivedMonoMs: durableHeader.startedMonoMs - 1 }, { ...first, receivedMs: durableHeader.startedMs - 1 }]) {
    expect(() => inspect(ndjson([durableHeader, entry]))).toThrow('receipt clocks');
  }
  expect(() => inspect(ndjson([durableHeader, first, { ...second, receivedMonoMs: first.receivedMonoMs - 1 }]))).toThrow('receipt clocks');
  expect(() => inspect(ndjson([durableHeader, first, { ...second, receivedMs: first.receivedMs - 1 }]))).toThrow('receipt clocks');
  expect(() => inspect(ndjson([durableHeader, { ...first, receivedMonoMs: first.receivedMonoMs + 600 },
    { ...second, receivedMonoMs: second.receivedMonoMs + 1001 }]))).toThrow('diverge from anchor');
});

test('repinning cannot hide durable NDJSON truncation or additional terminal lines', () => {
  const frames = makeDurableFrames();
  const footer = { status: 'target-reached', count: frames.length, closedMs: end + 400 };
  const complete = ndjson([durableHeader, ...frames, footer]);
  for (const bytes of [complete.subarray(0, -1), Buffer.concat([complete, Buffer.from('\n')]),
    Buffer.from(complete.toString().replaceAll('\n', '\r\n'))]) {
    expect(() => inspect(bytes)).toThrow('NDJSON framing');
  }
  expect(() => inspect(ndjson([durableHeader, ...frames, footer, footer]))).toThrow('observation fields');
  expect(() => inspect(ndjson([header, ...frames, footer]))).toThrow('lacks a clock anchor');
});

test('inbound silence uses monotonic elapsed time, including the first receipt from the anchor', () => {
  const receipt = (wallElapsed: number, monoElapsed: number) => ({
    receivedMs: durableHeader.startedMs + wallElapsed, receivedMonoMs: durableHeader.startedMonoMs + monoElapsed,
    frame: { type: 'pong' },
  });
  const first = { ...receipt(90_500, 90_000), frame: { type: 'connected' } };
  expect(inspect(ndjson([durableHeader, first, receipt(180_500, 180_000)])).status).toBe('capture-incomplete');
  expect(() => inspect(ndjson([durableHeader, receipt(90_000, 90_001)]))).toThrow('inbound silence');
  expect(() => inspect(ndjson([durableHeader, first, receipt(180_000, 180_001)]))).toThrow('inbound silence');
  const sparse = makeDurableFrames().filter(entry => entry.frame.type !== 'pong');
  expect(() => inspect(ndjson([durableHeader, ...sparse, { status: 'target-reached', count: sparse.length, closedMs: end + 400 }]))).toThrow('inbound silence');
});

test('a durable hour requires valid forming rows in the published bucket of each resolution', () => {
  const frames = makeDurableFrames();
  const replay = (frame: unknown) => inspect(ndjson([durableHeader, ...frames.slice(0, 3),
    { receivedMs: start, receivedMonoMs: durableHeader.startedMonoMs + 1000, frame }, ...frames.slice(3),
    { status: 'target-reached', count: frames.length + 1, closedMs: end + 400 }]));
  const forming = update('candle:1:1h', start, row(start, 1));
  expect(replay(forming).status).toBe('hourly-match');
  for (const invalid of [{ ...forming, candles: [null] }, { ...forming, timestamp: start + 1 },
    { ...forming, timestamp: start - 1 }, { ...forming, candles: [row(start - bucket, 1)] },
    update('candle:1:5m', start, row(start - bucket, 1))]) {
    expect(() => replay(invalid)).toThrow();
  }
  const legacy = makeFrames();
  legacy.splice(3, 0, { receivedMs: start, frame: { ...forming, candles: [row(start - bucket, 1)] } });
  expect(run(legacy).status).toBe('hourly-match');
});

test('a durable multiline wire message must strictly decode to its retained frame', () => {
  const frames = makeDurableFrames();
  const first = frames[0];
  const replay = (raw: string) => inspect(ndjson([durableHeader, { ...first, raw }, ...frames.slice(1),
    { status: 'target-reached', count: frames.length, closedMs: end + 400 }]));
  expect(replay(JSON.stringify(first.frame, null, 2)).status).toBe('hourly-match');
  for (const raw of [JSON.stringify(first.frame), '{\n"type":"pong"}', '{\n"type":"ping","type":"connected"}', '{\n']) {
    expect(() => replay(raw)).toThrow();
  }
  const rawOnly = { ...first, frame: undefined, raw: JSON.stringify(first.frame) };
  expect(() => inspect(ndjson([durableHeader, rawOnly]))).toThrow('raw/frame mismatch');
});
