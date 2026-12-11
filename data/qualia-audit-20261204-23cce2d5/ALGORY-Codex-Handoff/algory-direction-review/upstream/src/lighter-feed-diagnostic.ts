/** Read-only BTC public feed diagnostic (docs/LIGHTER_FEED_DIAGNOSTIC.md).
 *
 *  Measures what the public Lighter WebSocket delivers for BTC (market 1) on one connection
 *  with three fixed subscriptions: book, single-market stats and the selected-market stats
 *  variant. It reports per-channel arrival and publication gaps, publication age, duplicates
 *  and content that repeats under a newer timestamp. It never re-labels, merges or
 *  "refreshes" data, has no retries, no database, no authentication and no order path, and
 *  produces no acceptance or health verdict. The existing stream and acceptance code are
 *  untouched. Clock and socket are injected so behaviour is reproducible in tests. */
import { lighterStreamUrl } from './lighter-stream';

export const FEED_DIAGNOSTIC_VERSION = 'lighter-feed-diagnostic/v1';
export const FEED_DOCS = 'https://docs.lighter.xyz/api/websocket.md';
/** Fixed subscriptions per the official docs: book, single-market stats, and the bare selected-market stats channel. */
export const SUBSCRIPTIONS = Object.freeze([
  { type: 'subscribe', channel: 'order_book/1' },
  { type: 'subscribe', channel: 'market_stats/1' },
  { type: 'subscribe', channel: 'market_stats', market_ids: [1] },
]);
/** Reply channels each subscription must produce for an observation to be complete. */
export const EXPECTED_CHANNELS = Object.freeze(['market_stats', 'market_stats:1', 'order_book:1']);
export const LIMITS = Object.freeze({ minDurationMs: 10_000, maxDurationMs: 900_000, maxFrames: 200_000, maxFrameChars: 524_288, connectTimeoutMs: 10_000, pingEveryMs: 30_000, maxErrors: 20 });
/** Reference threshold for counting long gaps. It is the stream's staleness limit, reported for comparison only. */
export const REFERENCE_GAP_MS = 5000;

export type Clock = () => { wall: number; mono: number };
export type DiagnosticSocket = { send(data: string): void; close(): void };
type ChannelStats = {
  frames: number; types: Record<string, number>; firstReceiveMs: number | null; lastReceiveMs: number | null;
  arrival: { maxGapMs: number; gapsOverReference: number }; publication: { frames: number; missing: number; maxGapMs: number; gapsOverReference: number; regressions: number; repeats: number; maxAgeMs: number | null; minAgeMs: number | null };
  duplicatesExact: number; sameContentNewerTimestamp: number; bookSequenceBreaks: number; identityMismatches: number;
  last: { mono: number; publication: number | null; raw: string; content: string; nonce: number | null } | null;
};
const newChannel = (): ChannelStats => ({ frames: 0, types: {}, firstReceiveMs: null, lastReceiveMs: null, arrival: { maxGapMs: 0, gapsOverReference: 0 },
  publication: { frames: 0, missing: 0, maxGapMs: 0, gapsOverReference: 0, regressions: 0, repeats: 0, maxAgeMs: null, minAgeMs: null },
  duplicatesExact: 0, sameContentNewerTimestamp: 0, bookSequenceBreaks: 0, identityMismatches: 0, last: null });
/** Payload with publication timestamps removed, to detect content re-sent under a newer timestamp. */
const content = (frame: any) => JSON.stringify(frame, (key, value) => key === 'timestamp' ? undefined : value);

export class FeedDiagnostic {
  private channels = new Map<string, ChannelStats>();
  private counters = { framesReceived: 0, parseErrors: 0, oversizeFrames: 0, unknownFrames: 0, foreignMarketFrames: 0,
    pingsReceived: 0, pongsSent: 0, pingsSent: 0, errorFrames: 0 };
  private errors: string[] = [];
  private started: { wall: number; mono: number } | null = null;
  private opened: number | null = null;
  private lastPing = 0;
  private stopped: string | null = null;
  constructor(private clock: Clock, private socket: DiagnosticSocket, readonly durationMs: number) {
    if (!Number.isInteger(durationMs) || durationMs < LIMITS.minDurationMs || durationMs > LIMITS.maxDurationMs) throw new Error('Duration must be 10..900 seconds');
    this.started = clock();
  }
  get done() { return this.stopped !== null; }
  private stop(reason: string) { if (this.stopped) return; this.stopped = reason; try { this.socket.close(); } catch {} }
  private error(message: string) { if (this.errors.length < LIMITS.maxErrors) this.errors.push(message.slice(0, 200)); }
  private send(payload: object): boolean {
    try { this.socket.send(JSON.stringify(payload)); return true; }
    catch { this.stop('socket send failed (no retry)'); return false; }
  }
  open() {
    if (this.stopped || this.opened !== null) return;
    this.opened = this.clock().mono; this.lastPing = this.opened;
    for (const s of SUBSCRIPTIONS) if (!this.send(s)) return;
  }
  message(raw: unknown) {
    if (this.stopped) return;
    const now = this.clock();
    this.counters.framesReceived++;
    if (this.counters.framesReceived > LIMITS.maxFrames) return this.stop('frame limit reached');
    if (typeof raw !== 'string' || raw.length > LIMITS.maxFrameChars) { this.counters.oversizeFrames++; return this.error('non-string or oversized frame'); }
    let frame: any;
    try { frame = JSON.parse(raw); } catch { this.counters.parseErrors++; return this.error('unparseable frame'); }
    if (frame?.type === 'ping') { this.counters.pingsReceived++; if (this.send({ type: 'pong' })) this.counters.pongsSent++; return; }
    if (frame?.type === 'pong' || frame?.type === 'connected') return;
    if (frame?.error || frame?.type === 'error' || frame?.type === 'shutdown') { this.counters.errorFrames++; this.error(`venue: ${String(frame?.error?.message ?? frame?.error ?? frame?.type)}`); return; }
    const channel = typeof frame?.channel === 'string' && frame.channel.length <= 80 ? frame.channel : null;
    if (!channel || !/^(order_book:\d+|market_stats(:\d+)?)$/.test(channel)) { this.counters.unknownFrames++; return; }
    if (!EXPECTED_CHANNELS.some(expected => expected === channel)) { this.counters.foreignMarketFrames++; return; }
    const family = channel === 'order_book:1' ? 'order_book' : 'market_stats';
    if (frame.type !== `subscribed/${family}` && frame.type !== `update/${family}`) { this.counters.unknownFrames++; return; }
    const c = this.channels.get(channel) ?? newChannel(); this.channels.set(channel, c);
    c.frames++; c.types[String(frame.type).slice(0, 40)] = (c.types[String(frame.type).slice(0, 40)] ?? 0) + 1;
    c.firstReceiveMs ??= now.wall; c.lastReceiveMs = now.wall;
    const publication = Number.isSafeInteger(frame.timestamp) && frame.timestamp > 0 ? frame.timestamp as number : null, body = content(frame);
    if (c.last) {
      const gap = now.mono - c.last.mono;
      c.arrival.maxGapMs = Math.max(c.arrival.maxGapMs, gap); if (gap > REFERENCE_GAP_MS) c.arrival.gapsOverReference++;
      if (raw === c.last.raw) c.duplicatesExact++;
      else if (body === c.last.content && publication !== null && c.last.publication !== null && publication > c.last.publication) c.sameContentNewerTimestamp++;
      if (publication !== null && c.last.publication !== null) {
        const pubGap = publication - c.last.publication;
        if (pubGap < 0) c.publication.regressions++; else if (pubGap === 0) c.publication.repeats++;
        c.publication.maxGapMs = Math.max(c.publication.maxGapMs, pubGap); if (pubGap > REFERENCE_GAP_MS) c.publication.gapsOverReference++;
      }
    }
    if (publication === null) c.publication.missing++;
    else {
      c.publication.frames++;
      const age = now.wall - publication;
      c.publication.maxAgeMs = Math.max(c.publication.maxAgeMs ?? age, age); c.publication.minAgeMs = Math.min(c.publication.minAgeMs ?? age, age);
    }
    // BTC identity: single-market stats carry one object; the bare selected-market reply is keyed by market ID.
    if (channel === 'market_stats:1') { const m = frame.market_stats; if (m?.market_id !== 1 || m?.symbol !== 'BTC') c.identityMismatches++; }
    else if (channel === 'market_stats') { const m = frame.market_stats?.['1']; if (m?.market_id !== 1 || m?.symbol !== 'BTC') c.identityMismatches++; }
    let nonce: number | null = null;
    if (channel.startsWith('order_book')) {
      const book = frame.order_book;
      nonce = Number.isSafeInteger(book?.nonce) ? book.nonce : null;
      if (frame.type === 'update/order_book' && (c.last?.nonce == null || book?.begin_nonce !== c.last.nonce)) c.bookSequenceBreaks++;
    }
    c.last = { mono: now.mono, publication: publication ?? c.last?.publication ?? null, raw, content: body, nonce: nonce ?? c.last?.nonce ?? null };
  }
  closed(reason = 'socket closed') { this.stop(`${reason} before the planned duration (no retry)`); }
  /** Called about once per second: ping cadence, connect timeout and planned end. */
  tick() {
    if (this.stopped) return;
    const now = this.clock().mono;
    if (this.opened === null) { if (now - this.started!.mono > LIMITS.connectTimeoutMs) this.stop('connect timeout (no retry)'); return; }
    if (now - this.opened >= this.durationMs) return this.stop('planned duration completed');
    if (now - this.lastPing >= LIMITS.pingEveryMs && this.send({ type: 'ping' })) { this.counters.pingsSent++; this.lastPing = now; }
  }
  report() {
    const end = this.clock(), start = this.started!;
    const channels = Object.fromEntries([...this.channels.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, { last, ...c }]) => [k, c]));
    const missingChannels = EXPECTED_CHANNELS.filter(k => !this.channels.get(k)?.frames);
    const identityMismatches = [...this.channels.values()].reduce((n, c) => n + c.identityMismatches, this.counters.foreignMarketFrames);
    const completedPlannedDuration = this.stopped === 'planned duration completed';
    return {
      version: FEED_DIAGNOSTIC_VERSION, purpose: 'diagnostic-measurement-only', endpoint: lighterStreamUrl, docs: FEED_DOCS, market: { marketId: 1, symbol: 'BTC' },
      subscriptions: SUBSCRIPTIONS, limits: LIMITS, referenceGapMs: REFERENCE_GAP_MS,
      startedAtUtc: new Date(start.wall).toISOString(), endedAtUtc: new Date(end.wall).toISOString(), plannedDurationMs: this.durationMs,
      observedMs: this.opened === null ? 0 : end.mono - this.opened, connectElapsedMs: this.opened === null ? null : this.opened - start.mono,
      stopReason: this.stopped ?? 'report requested before stop', completedPlannedDuration,
      expectedChannels: EXPECTED_CHANNELS, missingChannels, identityMismatches,
      // Complete means the planned duration ran and every expected channel delivered BTC frames; it is not a health verdict.
      observationComplete: completedPlannedDuration && missingChannels.length === 0 && identityMismatches === 0,
      counters: { ...this.counters }, errors: [...this.errors], channels,
      notes: [
        'Measurement only: no acceptance, health or trading verdict, and no thresholds were changed.',
        'Channels are keyed by the reply channel: order_book:1 (book), market_stats:1 (single-market stats) and market_stats (selected-market stats keyed by market ID).',
        'An observation is incomplete if the planned duration did not run, an expected channel delivered no frames, or a frame failed the BTC identity check.',
        'sameContentNewerTimestamp counts frames whose payload is unchanged apart from a newer timestamp; such a frame is not evidence of a newer market observation.',
        'Publication age uses the local wall clock; host clock uncertainty applies.',
      ],
    };
  }
}
