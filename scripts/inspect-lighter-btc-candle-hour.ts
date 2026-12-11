/** Verify explicit native BTC closes from a pinned dual-resolution capture. */
import { isDeepStrictEqual } from 'node:util';
import { aggregateCompleteHours } from '../src/btc-hourly-breakout';
import { evaluatorDigest } from '../src/btc-execution-evaluator';
import { BTC_CANDLE_PUBLICATION_POLICY, readBtcCandlePublication, LIGHTER_BTC_CANDLE_SPANS, readLighterBtcCandleRollover, type LighterBtcCandleResolution } from '../src/lighter-btc-candle-rollover';
import { validateRow } from '../src/lighter-candles';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { readBoundedCandleFile } from './verify-btc-candle-bundle';

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_FRAMES = 20_000;
const MAX_INBOUND_SILENCE_MS = 90_000;
const { '5m': bucket, '1h': hour } = LIGHTER_BTC_CANDLE_SPANS;
type Rollover = NonNullable<ReturnType<typeof readLighterBtcCandleRollover>>;
type Frame = { type: string; channel?: string; timestamp?: number; candles?: unknown[] };
const epochMs = (value: number) => Number.isSafeInteger(value) && value >= 1e12 && value <= 8.64e15;
const parse = (line: string) => strictJsonParse(Buffer.from(line));

type Header = { type: string; publicationPolicy?: string; startMs: number; endMs: number; runId?: string; pid?: number; startedMs?: number; startedMonoMs?: number };
type Footer = { status?: string; count?: number; closedMs?: number; reason?: string };
type Observation = { receivedMs: number; receivedMonoMs?: number; frame?: Frame; raw?: string };
const clockSchema = 'algory-lighter-btc-candle-hour-clock-v1';
const monoMs = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const onlyFields = (record: object, fields: string[]) => Object.keys(record).every(key => fields.includes(key));

// The recorder writes raw alone on a strict parse failure; a decoded frame
// carries separate wire text only when it had to escape a multiline message.
function verifyRawObservation(entry: Observation) {
  if (entry.raw === undefined) return;
  let decoded: unknown;
  try { decoded = parse(entry.raw); }
  catch (error) {
    if (Object.hasOwn(entry, 'frame')) throw error;
    return;
  }
  // Compare the frame as the recorder serialized it (for example, -0 becomes 0).
  if (!Object.hasOwn(entry, 'frame') || !/[\r\n]/.test(entry.raw) ||
      !isDeepStrictEqual(parse(JSON.stringify(decoded)), entry.frame)) throw new Error('Durable BTC hour raw/frame mismatch');
}

// Replay the samples present on disk. The recorder emits no monotonic sample in the footer.
function inspectDurableClocks(header: Header, observationLines: string[], footer: Footer | null) {
  const { startedMs, startedMonoMs, runId, pid, startMs, endMs } = header;
  if (!onlyFields(header, ['type', 'runId', 'pid', 'startMs', 'endMs', 'startedMs', 'startedMonoMs', 'publicationPolicy']) ||
      (header.publicationPolicy !== undefined && header.publicationPolicy !== BTC_CANDLE_PUBLICATION_POLICY) ||
      typeof runId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(runId) ||
      typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 ||
      startedMs === undefined || !epochMs(startedMs) || startedMs >= startMs || startedMs < startMs - bucket || !monoMs(startedMonoMs)) {
    throw new Error('Invalid durable BTC hour recorder identity or clock anchor');
  }
  if (observationLines.length > MAX_FRAMES) throw new Error('Invalid durable BTC hour observation inventory');
  let lastWall = startedMs, lastMono = startedMonoMs, maxDivergenceMs = 0;
  const maximumAllowedDivergenceMs = 1000, deadline = endMs + 30_000;
  let venueClockLead: { observation: number; channel: string; venueMs: number; receivedMs: number; leadMs: number } | null = null;
  for (const [index, line] of observationLines.entries()) {
    const entry = parse(line) as Observation;
    if (!entry || !onlyFields(entry, ['receivedMs', 'receivedMonoMs', 'frame', 'raw']) ||
        (!Object.hasOwn(entry, 'frame') && typeof entry.raw !== 'string') ||
        (Object.hasOwn(entry, 'raw') && typeof entry.raw !== 'string')) throw new Error('Invalid durable BTC hour observation fields');
    verifyRawObservation(entry);
    const { receivedMs, receivedMonoMs } = entry;
    if (!epochMs(receivedMs) || !monoMs(receivedMonoMs) || receivedMs < lastWall || receivedMonoMs < lastMono ||
        receivedMs >= deadline || receivedMonoMs - startedMonoMs >= deadline - startedMs) throw new Error('Invalid durable BTC hour receipt clocks');
    if (receivedMonoMs - lastMono > MAX_INBOUND_SILENCE_MS) throw new Error('Durable BTC hour inbound silence exceeds 90 seconds');
    // Report the first impossible cross-clock ordering separately from local
    // wall/monotonic drift. Never use a venue timestamp to adjust the receipt.
    const venueMs = entry.frame?.timestamp;
    const channel = entry.frame?.channel;
    if (!venueClockLead && (channel === 'candle:1:5m' || channel === 'candle:1:1h') &&
        typeof venueMs === 'number' && epochMs(venueMs) && venueMs > receivedMs) {
      venueClockLead = { observation: index + 1, channel, venueMs, receivedMs, leadMs: venueMs - receivedMs };
    }
    const divergence = Math.abs((receivedMs - startedMs) - (receivedMonoMs - startedMonoMs));
    if (divergence > maximumAllowedDivergenceMs) throw new Error('Durable BTC hour receipt clocks diverge from anchor');
    maxDivergenceMs = Math.max(maxDivergenceMs, divergence);
    lastWall = receivedMs;
    lastMono = receivedMonoMs;
  }
  if (footer) {
    const failed = footer.status === 'failed';
    const fields = failed ? ['status', 'count', 'closedMs', 'reason'] : ['status', 'count', 'closedMs'];
    if (!onlyFields(footer, fields) || (failed ? typeof footer.reason !== 'string' : footer.status !== 'target-reached') ||
        footer.count !== observationLines.length || footer.closedMs === undefined || !epochMs(footer.closedMs) ||
        footer.closedMs < lastWall || (!failed && footer.closedMs >= deadline)) throw new Error('Invalid durable BTC hour terminal inventory or clock');
  }
  return { schema: clockSchema, status: observationLines.length ? 'receipt-clocks-verified' : 'anchor-only', runId, pid, startedMs, startedMonoMs,
    observations: observationLines.length, maximumAllowedDivergenceMs, maxDivergenceMs,
    lastReceipt: observationLines.length ? { receivedMs: lastWall, receivedMonoMs: lastMono } : null,
    terminalStatus: footer?.status ?? null, closedMs: footer?.closedMs ?? null,
    ...(footer?.status === 'failed' && { recorderReason: footer.reason, firstVenueClockLead: venueClockLead }) } as const;
}

export function inspectLighterBtcCandleHour(bytes: Uint8Array, pin: string) {
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES || sha256Hex(bytes) !== pin) throw new Error('BTC candle hour capture anchor mismatch');
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const lines = decoded.trimEnd().split(/\r?\n/);
  if (lines.length > MAX_FRAMES + 2 || lines.some(line => line.length > 16_384)) {
    throw new Error('BTC candle hour capture exceeds the frame bounds');
  }
  const header = parse(lines[0]) as Header;
  if (header?.type !== 'scheduled' || !epochMs(header.startMs) || !epochMs(header.endMs) || header.startMs % hour ||
      header.endMs - header.startMs !== hour) throw new Error('Invalid UTC hour capture window');
  const { startMs, endMs } = header;
  const durable = ['publicationPolicy', 'runId', 'startedMs', 'startedMonoMs'].some(key => Object.hasOwn(header, key));
  if (durable && (bytes[0] !== 0x7b || !decoded.endsWith('}\n') || decoded.includes('\r') ||
      lines.some(line => Buffer.byteLength(line) + 1 > 16_384))) throw new Error('Invalid durable BTC hour NDJSON framing');
  const footer = parse(lines.at(-1)!) as Footer;
  const hasFooter = lines.length > 1 && footer != null && Object.hasOwn(footer, 'status');
  const observationLines = lines.slice(1, hasFooter ? -1 : undefined);
  const clockEvidence = durable ? inspectDurableClocks(header, observationLines, hasFooter ? footer : null)
    : { schema: clockSchema, status: 'legacy-wall-only' } as const;
  const scheduledCloses = Array.from({ length: hour / bucket }, (_, index) => startMs + (index + 1) * bucket);
  const base = { schema: 'algory-lighter-btc-candle-hour-v1', sourceSha256: pin, startMs, endMs, clockEvidence,
    scope: { clock: 'local-wall-diagnostic', forwardParityProven: false, orderAuthority: false } } as const;
  if (footer?.status !== 'target-reached') return { ...base, status: 'capture-incomplete' as const,
    reason: typeof footer?.status === 'string' ? footer.status : 'missing-terminal-footer' };
  const closedMs = footer.closedMs ?? 0;
  if (lines.length < 3 || footer.count !== lines.length - 2 || !epochMs(closedMs) || closedMs < endMs) {
    throw new Error('BTC candle hour capture footer disagrees with the frame inventory or window');
  }

  const fiveMinute = new Map<number, Rollover>(), hourly = new Map<number, Rollover>();
  const roots = new Map<LighterBtcCandleResolution, number>();
  const lastOpen = new Map<LighterBtcCandleResolution, number>();
  let previousReceipt = startMs - bucket, connected = false;
  for (const line of observationLines) {
    const entry = parse(line) as Observation;
    if (!durable && Object.hasOwn(entry, 'receivedMonoMs')) throw new Error('BTC hour monotonic receipt lacks a clock anchor');
    const { receivedMs, frame } = entry;
    if (!epochMs(receivedMs) || receivedMs < previousReceipt || receivedMs > closedMs || !frame) {
      throw new Error('Invalid BTC hour frame receipt order');
    }
    previousReceipt = receivedMs;
    if (frame.type === 'connected') {
      if (connected) throw new Error('BTC candle hour capture spans multiple connections');
      connected = true;
      continue;
    }
    if (!connected) throw new Error('BTC candle hour frame arrived before connection root');
    if (frame.type === 'ping' || frame.type === 'pong') continue;
    const resolution = frame.channel === 'candle:1:5m' ? '5m' : frame.channel === 'candle:1:1h' ? '1h' : null;
    if (!resolution) throw new Error('Unexpected BTC candle hour capture channel');
    if (frame.type === 'subscribed/candle') {
      const venueMs = frame.timestamp ?? 0;
      if (roots.has(resolution) || receivedMs > startMs || !epochMs(venueMs) || venueMs > receivedMs ||
          !Array.isArray(frame.candles) || frame.candles.length !== 1) throw new Error('BTC candle channel lacks a unique pre-window snapshot');
      const root = validateRow(frame.candles[0]);
      const span = LIGHTER_BTC_CANDLE_SPANS[resolution];
      if (root.t % span || root.t > venueMs || root.t + span <= venueMs) throw new Error('Invalid BTC candle snapshot bucket');
      roots.set(resolution, receivedMs);
      lastOpen.set(resolution, root.t);
      continue;
    }
    if (frame.type !== 'update/candle' || !roots.has(resolution)) throw new Error('Unexpected BTC candle update before subscription');
    if (durable && Array.isArray(frame.candles) && frame.candles.length === 1) {
      const previousOpen = header.publicationPolicy === BTC_CANDLE_PUBLICATION_POLICY ? lastOpen.get(resolution) : undefined;
      const row = readBtcCandlePublication(frame.candles[0], frame.timestamp ?? 0, receivedMs, resolution, previousOpen);
      lastOpen.set(resolution, row.t);
      continue;
    }
    const next = readLighterBtcCandleRollover(frame, receivedMs, resolution);
    if (next) lastOpen.set(resolution, Math.max(lastOpen.get(resolution) ?? 0, next.nextOpenMs));
    if (!next || next.closeMs <= startMs || next.closeMs > endMs) continue;
    const rows = resolution === '5m' ? fiveMinute : hourly;
    const prior = rows.get(next.closeMs);
    if (prior && evaluatorDigest(prior.closed) !== evaluatorDigest(next.closed)) throw new Error('A closed BTC candle was revised');
    if (!prior) rows.set(next.closeMs, next);
  }

  const rollovers = [...fiveMinute.values()].sort((a, b) => a.closeMs - b.closeMs);
  const missingFiveMinuteClosesMs = scheduledCloses.filter(close => !fiveMinute.has(close));
  const native = hourly.get(endMs) ?? null;
  const evidence = { ...base, roots: Object.fromEntries(roots), rollovers, missingFiveMinuteClosesMs, native };
  if (roots.size !== 2 || !native || missingFiveMinuteClosesMs.length) return { ...evidence, status: 'coverage-incomplete' as const };
  if (rollovers.some((row, index) => index > 0 && (row.closed.i <= rollovers[index - 1].closed.i || row.receivedMs < rollovers[index - 1].receivedMs))) {
    throw new Error('Finalized five-minute BTC candles regress in trade identity or receipt time');
  }
  const { bars } = aggregateCompleteHours(rollovers.map(({ closed, closeMs }) => ({ openTime: closed.t, closeTime: closeMs - 1,
    open: closed.o, high: closed.h, low: closed.l, close: closed.c, volume: closed.v })));
  if (bars.length !== 1) throw new Error('The twelve rollovers do not produce one complete BTC hour');
  const { open, high, low, close, volume } = bars[0];
  const combined = { t: startMs, o: open, h: high, l: low, c: close, v: volume,
    V: rollovers.reduce((sum, row) => sum + row.closed.V, 0), i: rollovers.at(-1)!.closed.i };
  if (!Number.isFinite(combined.V)) throw new Error('Combined BTC quote volume is out of range');
  const stableFields = ['t', 'o', 'h', 'l', 'c', 'i'] as const;
  const differences: string[] = stableFields.filter(field => combined[field] !== native.closed[field]);
  // The feed serializes cumulative volume as binary floats. Keep a small rounding allowance for summing twelve values.
  const volumes = (['v', 'V'] as const).map(field => {
    const delta = combined[field] - native.closed[field];
    const tolerance = Math.max(1e-9, Math.abs(native.closed[field]) * 1e-11);
    if (Math.abs(delta) > tolerance) differences.push(field);
    return { field, delta, tolerance };
  });
  // availableAtMs is the legacy five-minute reconstruction clock. The native
  // match is knowable only once both streams have delivered their closes.
  const availableAtMs = rollovers.at(-1)!.receivedMs;
  const nativeMatchConfirmedAtMs = differences.length ? null : Math.max(availableAtMs, native.receivedMs);
  return { ...evidence, status: differences.length ? 'hourly-mismatch' as const : 'hourly-match' as const,
    combined, differences, volumes, availableAtMs, nativeMatchConfirmedAtMs };
}

if (import.meta.main) {
  try {
    const [path, pin, ...extra] = Bun.argv.slice(2);
    if (!path || !pin || !/^[a-f0-9]{64}$/.test(pin) || extra.length) {
      throw new Error('Usage: bun scripts/inspect-lighter-btc-candle-hour.ts <capture.ndjson> <trusted-sha256>');
    }
    const report = inspectLighterBtcCandleHour(readBoundedCandleFile(path, MAX_BYTES), pin);
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'hourly-match') process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
