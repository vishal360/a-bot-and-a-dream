/** Read-only archive and eligibility audit (docs/BTC_ROADMAP.md, phase P0a).
 *
 *  Scope: data integrity, observed per-market coverage and strategy metadata only.
 *  It never evaluates a strategy, computes trading results, opens the terminal
 *  database, uses the network or writes inside the archive.
 *
 *  Evidence rules:
 *  - Captures are located ONLY at the canonical in-root path DataEngine writes:
 *    <root>/<UTC day of startedMs>/<startedMs>-<captureId>.json. The absolute path
 *    recorded in index.jsonl is compared by name only and never opened.
 *  - "qualified" means local checks passed: raw file digest/bytes agree with the index
 *    and the detached manifest, the embedded capture digest is valid and frame
 *    semantics replay. It is NOT independent or off-machine verification.
 *  - A rolled successor (<epoch>-rN) starts mid-stream with a book update. It is
 *    stitched to its predecessor only with evidence: same epoch, predecessor rN-1 was
 *    'limited', predecessor endedMs equals successor startedMs and its first frame
 *    time, identical market/stale/stats settings, and the book's own begin_nonce
 *    continuity check. Without that it is reported unrooted and adds no coverage.
 *  - Coverage intervals end at the last observed frame. Book runs break on a gap
 *    larger than min(staleMs, 5000 ms) or a wall/monotonic clock inconsistency.
 *    Buckets are counted only when fully inside one continuous run of one segment;
 *    separate segments are never joined, and overlapping captures count once. */
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { assertSafePath, verifyBackup } from './backup-verification';
import { replayCapture, type ReplayCapture } from './lighter-evidence';
import { LighterBook, type BookClock, type StreamMarket } from './lighter-book';
import { EVALUATOR_LIMITS, type BookLevel, type BookObservation } from './btc-execution-evaluator';
import { parseStats, type MarketStats } from './lighter-stats';
import { parseTrades } from './lighter-trades';
import type { StrategyRegistry } from './strategies/registry';

export const ARCHIVE_AUDIT_VERSION = 'archive-audit/v1';
/** Mirrors the private source constant checked by replayCapture (tests assert agreement). */
export const CAPTURE_SOURCE = 'wss://mainnet.zklighter.elliot.ai/stream?readonly=true';
export const CLOCK_TOLERANCE_MS = 1000;
export const RESEARCH_MAX_GAP_MS = 5000;
export const MAX_CAPTURE_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_INDEX_BYTES = 64 * 1024 * 1024;
export const MAX_SIDECAR_BYTES = 64 * 1024;
export const MAX_INDEX_LINES = 200_000;
export const RESOLUTIONS = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000 } as const;
const SYMBOL = /^[A-Za-z0-9._/-]{1,80}$/;
const CAPTURE_ID = /^[A-Za-z0-9-]{1,100}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const STATES = ['closed', 'limited', 'interrupted'] as const;
const MAX_ENTRIES = 5000, MAX_SAMPLE = 100, MAX_TRADE_IDS = 2_000_000, MAX_DETAIL = 160;
const AUDIT_SOURCES = ['archive-audit.ts', 'lighter-evidence.ts', 'lighter-book.ts', 'lighter-stats.ts', 'lighter-trades.ts', 'paper-math.ts', 'path-safety.ts', 'backup-verification.ts'];

export class AuditInputError extends Error {}
export type Interval = [number, number];
type Scope = { qualified: number; includingLegacy: number };
type IndexRecord = { captureId: string; file: string; sha256: string; fileSha256?: string; markets: string[]; startedMs: number; endedMs: number | null; state: typeof STATES[number]; frames: number; sourceBytes: number; archiveBytes?: number };
type Integrity = 'qualified' | 'legacy-internal-hash-only' | 'refused';
type Semantic = 'rooted' | 'stitched' | 'unrooted-successor' | 'not-run';
type Entry = { captureId: string; file: string | null; startedMs: number | null; endedMs: number | null; state: string | null; frames: number | null; markets: string[];
  integrity: Integrity; semantic: Semantic; reason: string | null; detail: string | null; note: string | null; segment: string | null; recordedPathName: 'matches-canonical' | 'differs' | 'unparseable' | null };
type Run = { start: number; end: number; lastMono: number };

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const detail = (error: unknown) => String((error as Error)?.message ?? error).slice(0, MAX_DETAIL);

/** Recursively key-sorted JSON: the report digest depends only on content. */
export function canonicalJson(value: unknown, indent?: number): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(value), null, indent);
}
export function reportDigest(body: Record<string, unknown>): string {
  const { reportSha256: _ignored, ...rest } = body;
  return sha256(canonicalJson(rest));
}

/** Roll identity written by LighterStream: <epoch> then <epoch>-r1, -r2, ... */
export function parseRollId(captureId: string): { epoch: string; roll: number } {
  const match = /^(.+)-r([1-9]\d{0,8})$/.exec(captureId);
  return match ? { epoch: match[1], roll: Number(match[2]) } : { epoch: captureId, roll: 0 };
}

/** Same name DataEngine computes; the id regex keeps the mapping injective. */
export function canonicalRelativePath(startedMs: number, captureId: string): string {
  if (!CAPTURE_ID.test(captureId) || !Number.isSafeInteger(startedMs) || startedMs < 0 || startedMs > 8.64e15) throw new Error('unmapped capture identity');
  return `${day(startedMs)}/${startedMs}-${captureId}.json`;
}

export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]);
  }
  return out;
}
export function intersectIntervals(a: Interval[], b: Interval[]): Interval[] {
  const x = mergeIntervals(a), y = mergeIntervals(b), out: Interval[] = [];
  for (let i = 0, j = 0; i < x.length && j < y.length;) {
    const s = Math.max(x[i][0], y[j][0]), e = Math.min(x[i][1], y[j][1]);
    if (e > s) out.push([s, e]);
    if (x[i][1] < y[j][1]) i++; else j++;
  }
  return out;
}
const total = (intervals: Interval[]) => mergeIntervals(intervals).reduce((n, [s, e]) => n + e - s, 0);
/** Complete UTC buckets fully inside ONE interval. Never joins separate intervals. */
export function bucketsInside([s, e]: Interval, size: number, into: Set<number>) {
  for (let b = Math.ceil(s / size) * size; b + size <= e; b += size) into.add(b);
  return into;
}
/** Complete buckets inside one run. Adjacent runs from other segments are never joined. */
const bucketCount = ([s, e]: Interval, size: number) => Math.max(0, Math.floor(e / size) - Math.ceil(s / size));
function gapStats(intervals: Interval[]) {
  const merged = mergeIntervals(intervals), bins = { le5s: 0, le60s: 0, le5m: 0, le1h: 0, le24h: 0, gt24h: 0 };
  let count = 0, maxMs = 0, totalMs = 0;
  for (let i = 1; i < merged.length; i++) {
    const gap = merged[i][0] - merged[i - 1][1];
    count++; maxMs = Math.max(maxMs, gap); totalMs += gap;
    if (gap <= 5000) bins.le5s++; else if (gap <= 60_000) bins.le60s++; else if (gap <= 300_000) bins.le5m++;
    else if (gap <= 3_600_000) bins.le1h++; else if (gap <= 86_400_000) bins.le24h++; else bins.gt24h++;
  }
  return { count, maxMs, totalMs, bins };
}

function validateRecord(raw: any): IndexRecord {
  const int = (v: unknown, min = 0) => Number.isSafeInteger(v) && (v as number) >= min;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('record is not an object');
  if (typeof raw.captureId !== 'string' || !CAPTURE_ID.test(raw.captureId)) throw new Error('unmapped or invalid captureId');
  if (typeof raw.file !== 'string' || !raw.file.length || raw.file.length > 4096) throw new Error('invalid file field');
  if (typeof raw.sha256 !== 'string' || !HEX64.test(raw.sha256)) throw new Error('invalid sha256');
  if (raw.fileSha256 !== undefined && (typeof raw.fileSha256 !== 'string' || !HEX64.test(raw.fileSha256))) throw new Error('invalid fileSha256');
  if (!Array.isArray(raw.markets) || raw.markets.length > 32 || raw.markets.some((m: unknown) => typeof m !== 'string' || !SYMBOL.test(m))) throw new Error('invalid markets');
  if (!int(raw.startedMs) || raw.startedMs > 8.64e15 || !(raw.endedMs === null || (int(raw.endedMs) && raw.endedMs >= raw.startedMs))) throw new Error('invalid capture times');
  if (!STATES.includes(raw.state)) throw new Error('invalid or non-terminal state');
  if (!int(raw.frames) || raw.frames > 2000 || !int(raw.sourceBytes) || (raw.archiveBytes !== undefined && !int(raw.archiveBytes))) throw new Error('invalid counts');
  return { captureId: raw.captureId, file: raw.file, sha256: raw.sha256, ...(raw.fileSha256 ? { fileSha256: raw.fileSha256 } : {}), markets: raw.markets,
    startedMs: raw.startedMs, endedMs: raw.endedMs, state: raw.state, frames: raw.frames, sourceBytes: raw.sourceBytes, ...(raw.archiveBytes !== undefined ? { archiveBytes: raw.archiveBytes } : {}) };
}

/** Envelope checks equivalent to the first part of replayCapture, usable for rolled successors. */
function checkEnvelope(c: any): string | null {
  const m = c?.manifest, frames = c?.frames;
  if (!m || m.version !== 1 || m.source !== CAPTURE_SOURCE || !Array.isArray(frames) || frames.length > 2000 || !Array.isArray(m.markets) || !m.markets.length || m.markets.length > 32 ||
      new Set(m.markets.map((x: any) => x?.market_id)).size !== m.markets.length || !Number.isFinite(m.staleMs) || m.staleMs < 1 || typeof m.marketStats !== 'boolean' ||
      frames.length !== m.frames || !STATES.includes(m.state) || typeof c.sha256 !== 'string') return 'envelope-invalid';
  let bytes = 0;
  for (const f of frames) {
    if (typeof f?.raw !== 'string' || f.raw.length > 524288) return 'envelope-invalid';
    bytes += Buffer.byteLength(f.raw, 'utf8');
    if (bytes > 8 * 1024 * 1024) return 'envelope-invalid';
  }
  if (bytes !== m.bytes || c.sha256 !== sha256(JSON.stringify({ manifest: m, frames }))) return 'embedded-digest-mismatch';
  return null;
}

type Track = { identity: string; marketId: number; book: Run | null; stats: Run | null; bookRuns: Interval[]; statsRuns: Interval[]; receipt: Interval | null };
type Delta = { book: Run | null; stats: Run | null; closedBook: Interval[]; closedStats: Interval[]; receipt: Interval | null; snapshots: number; bookUpdates: number;
  statsFrames: number; tradeFrames: number; tradeRecords: number; clockBreaks: number; fundingTs: Set<number>; fundingRates: Set<string>; tradeKeys: string[]; blockMin: number | null; blockMax: number | null };
/** observed* = accepted frame receipt times; manifest* = capture lifecycle (an interrupted capture can end long after its last frame). */
type Segment = { id: string; integrity: 'qualified' | 'legacy'; members: number; rolls: number; manifestStart: number; manifestEnd: number; observedStart: number | null; observedEnd: number | null; lastState: string; tracks: Map<number, Track> };
type Chain = { epoch: string; roll: number; state: string; endedMs: number | null; marketsJson: string; staleMs: number; marketStats: boolean; gapLimit: number;
  books: Map<number, LighterBook>; stats: Map<number, MarketStats>; tradeNonces: Map<number, number>; lastClock: BookClock | null; segment: Segment };
type Acc = { identity: string; segments: { id: string; integrity: string; members: number; rolls: number; observedStartMs: number | null; observedEndMs: number | null; manifestStartedMs: number; manifestEndedMs: number; lastState: string; bookHealthyMs: number; bookAndStatsMs: number }[];
  book: { iv: Interval; q: boolean }[]; stats: { iv: Interval; q: boolean }[]; bar: { iv: Interval; q: boolean }[]; receipt: Interval[]; durations: number[];
  buckets: Record<string, { bookQ: Set<number>; bookAll: Set<number>; barQ: Set<number>; barAll: Set<number> }>;
  counts: { snapshots: number; bookUpdates: number; statsFrames: number; tradeFrames: number; tradeRecords: number; clockBreaks: number };
  fundingTs: Set<number>; fundingRates: Set<string>; tradeIds: Set<string>; tradeIdsCapped: boolean; blockMin: number | null; blockMax: number | null };

function newAcc(identity: string): Acc {
  const buckets = Object.fromEntries(Object.keys(RESOLUTIONS).map(k => [k, { bookQ: new Set<number>(), bookAll: new Set<number>(), barQ: new Set<number>(), barAll: new Set<number>() }]));
  return { identity, segments: [], book: [], stats: [], bar: [], receipt: [], durations: [], buckets, counts: { snapshots: 0, bookUpdates: 0, statsFrames: 0, tradeFrames: 0, tradeRecords: 0, clockBreaks: 0 },
    fundingTs: new Set(), fundingRates: new Set(), tradeIds: new Set(), tradeIdsCapped: false, blockMin: null, blockMax: null };
}
const identityOf = (m: StreamMarket) => `${m.symbol}:${m.market_id}:p${m.supported_price_decimals}:s${m.supported_size_decimals}`;

/** Static metadata rule v1: classifies registered strategies by their declared inputs.
 *  It never calls evaluate and is not evidence that a ready BTC candidate exists. */
export function strategyEligibility(registry: StrategyRegistry) {
  const rows = registry.list().map(meta => {
    const s = registry.get(meta.id), research = (s.artifactSources ?? []).includes('src/strategies/research.ts');
    return { id: meta.id, hash: meta.hash, researchOnly: meta.researchOnly, fundingDependent: s.fundingDependent === true, barNative: false,
      inputModel: research ? 'completed-minute-bars-from-observed-1-5s-mids' : '1s-mid-sample-window', contextLimitSamples: 3600,
      lanes: { fleetPaper: meta.researchOnly ? 'refused-research-only' : 'admissible-subject-to-promotion-gate-and-session-authorization',
        captureReplay: 'single-capture-prefix-max-2000-frames', researchLab: research ? 'requires-1-5s-cadence-candles' : 'candle-json-any-cadence-warmup-may-not-fit' },
      params: s.params.map(p => ({ key: p.key, min: p.min, max: p.max, default: p.default })) };
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { rule: 'static-metadata-rule/v1', registered: rows.length, barNativeCandidatePresent: rows.some(r => r.barNative), btcCandidateReady: false,
    note: 'Metadata/code classification only. No strategy was evaluated. Readiness requires a pre-registered bar-native candidate, qualified data and the attempts registry.', strategies: rows };
}

export type AuditOptions = { root: string; market?: string; registry?: StrategyRegistry; coverageWindow?: { fromMs: number; toMs: number } };

export function auditArchive(options: AuditOptions) {
  return inspectArchive(options).report;
}

export type BtcDepthRequest = {
  fromMs: number; toMs: number; priceDecimals: number; sizeDecimals: number; levels: number; maxObservations: number;
  hourlyWindows?: { markLookbackMs: number; attemptWindowMs: number };
};
const hourMs = 3_600_000;
function inDepthWindow(request: BtcDepthRequest, wall: number) {
  if (wall < request.fromMs || wall >= request.toMs) return false;
  if (!request.hourlyWindows) return true;
  const offset = (wall - request.fromMs) % hourMs;
  return offset < request.hourlyWindows.attemptWindowMs || hourMs - offset <= request.hourlyWindows.markLookbackMs;
}
type DepthFrame = Omit<BookObservation, 'seq'> & { captureFrame: number; receivedMonoMs: number; nonce: number };
type DepthFragment = { captureId: string; segmentId: string; fileSha256: string; embeddedSha256: string; frames: DepthFrame[] };

/** Reconstruct validated BTC depth for inspection. Local integrity and coverage remain distinct from admission. */
export function extractBtcArchiveDepth(root: string, request: BtcDepthRequest) {
  const integer = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;
  if (!request || !integer(request.fromMs, 0, 8.64e15) || !integer(request.toMs, request.fromMs + 1, 8.64e15) ||
      request.toMs - request.fromMs > EVALUATOR_LIMITS.maxWindowHours * hourMs ||
      !integer(request.priceDecimals, 0, 8) || !integer(request.sizeDecimals, 0, 8) ||
      !integer(request.levels, 1, EVALUATOR_LIMITS.maxLevelsPerSide) ||
      !integer(request.maxObservations, 1, EVALUATOR_LIMITS.maxObservations) || request.levels * request.maxObservations > 500_000) {
    throw new AuditInputError('Invalid BTC depth window, precision or output bounds');
  }
  if (request.hourlyWindows && (request.fromMs % hourMs || request.toMs % hourMs ||
      !integer(request.hourlyWindows.markLookbackMs, 1, EVALUATOR_LIMITS.maxQuoteAgeMs) ||
      !integer(request.hourlyWindows.attemptWindowMs, 1, hourMs))) throw new AuditInputError('BTC hourly depth windows require aligned bounds and valid offsets');
  const { report, depthFragments, depthExcluded, depthSpans } = inspectArchive({ root, market: 'BTC' }, request);
  const selectedFragments = depthFragments.filter(fragment => !depthExcluded.has(fragment.segmentId));
  const segments = [...new Set(selectedFragments.map(fragment => fragment.segmentId))].map(segmentId => {
    const [first, last] = depthSpans.get(segmentId)!;
    return { segmentId, firstBookReceiptMs: Math.max(first, request.fromMs), lastBookReceiptMs: Math.min(last, request.toMs - 1) };
  }).sort((a, b) => a.firstBookReceiptMs - b.firstBookReceiptMs);
  if (segments.some((segment, index) => index > 0 && segment.firstBookReceiptMs <= segments[index - 1].lastBookReceiptMs)) {
    throw new AuditInputError('BTC depth segments overlap in the requested window');
  }
  const observations: BookObservation[] = [];
  const seenSegments = new Set<string>();
  let previousSegment: string | undefined;
  const fragments = selectedFragments.map(fragment => {
    const { frames, ...source } = fragment;
    const newSegment = source.segmentId !== previousSegment;
    if (newSegment && seenSegments.has(source.segmentId)) throw new AuditInputError('BTC depth segments overlap or are interleaved');
    seenSegments.add(source.segmentId);
    const firstSequence = observations.length + 1;
    const sourceFrames = frames.map(({ captureFrame, receivedMonoMs, nonce, ...row }, index) => {
      const previous = observations.at(-1);
      if (previous && (row.receivedMs < previous.receivedMs || (row.receivedMs === previous.receivedMs &&
          newSegment && index === 0))) {
        throw new AuditInputError('BTC depth fragments overlap or regress in receipt time');
      }
      const seq = observations.length + 1;
      observations.push({ ...row, seq });
      return { seq, captureFrame, receivedMonoMs, nonce };
    });
    previousSegment = source.segmentId;
    return { ...source, firstSequence, sourceFrames };
  });
  const body = { schema: 'algory-btc-archive-depth-v1', market: { venue: 'lighter', symbol: 'BTC', marketId: 1 }, request, archiveAuditSha256: report.reportSha256,
    qualification: 'local-archive-integrity-only', coverageQualified: false, excludedSegments: [...depthExcluded].sort(), segments, fragments, observations };
  return { ...body, sha256: sha256(canonicalJson(body)) };
}

function inspectArchive(options: AuditOptions, depth?: BtcDepthRequest) {
  const market = options.market ?? 'BTC';
  const window = options.coverageWindow;
  if (window && (!Number.isSafeInteger(window.fromMs) || !Number.isSafeInteger(window.toMs) || window.fromMs < 0 ||
      window.toMs <= window.fromMs || window.fromMs % hourMs || window.toMs % hourMs || window.toMs - window.fromMs > 24 * hourMs)) {
    throw new AuditInputError('Archive coverage window requires aligned UTC bounds spanning one to 24 hours');
  }
  if (!SYMBOL.test(market)) throw new AuditInputError(`Unsupported market symbol: ${market.slice(0, 40)}`);
  const root = resolve(options.root);
  try { assertSafePath(root); } catch { throw new AuditInputError('Archive root is missing, aliased or a symlink'); }
  let rootStat;
  try { rootStat = statSync(root); } catch { throw new AuditInputError('Archive root does not exist'); }
  if (!rootStat.isDirectory()) throw new AuditInputError('Archive root is not a directory');
  const indexFile = join(root, 'index.jsonl');
  let indexBytes: Buffer;
  try {
    assertSafePath(indexFile, root);
    if (!lstatSync(indexFile).isFile()) throw new Error('not a file');
    if (statSync(indexFile).size > MAX_INDEX_BYTES) throw new AuditInputError('index.jsonl exceeds the audit size bound');
    indexBytes = readFileSync(indexFile);
  } catch (error) {
    if (error instanceof AuditInputError) throw error;
    throw new AuditInputError('index.jsonl not found or unsafe; nothing audited');
  }

  // 1. Index rows -> unique, validated records. Conflicts refuse every row for that id.
  const lines = indexBytes.toString('utf8').split(/\r?\n/);
  if (lines.length > MAX_INDEX_LINES) throw new AuditInputError('index.jsonl exceeds the audit line bound');
  const unparseable: number[] = [], invalid: { line: number; detail: string }[] = [];
  const byId = new Map<string, { rec: IndexRecord; canonical: string; lines: number[] }[]>();
  let rows = 0;
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    rows++;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { unparseable.push(i + 1); return; }
    try {
      const rec = validateRecord(raw), group = byId.get(rec.captureId) ?? [], canonical = canonicalJson(rec);
      const same = group.find(g => g.canonical === canonical);
      if (same) same.lines.push(i + 1); else group.push({ rec, canonical, lines: [i + 1] });
      byId.set(rec.captureId, group);
    } catch (error) { invalid.push({ line: i + 1, detail: detail(error) }); }
  });
  const entries: Entry[] = [], expected = new Set<string>();
  let duplicateRows = 0;
  const conflicting: string[] = [], ordered: IndexRecord[] = [];
  for (const [id, group] of byId) {
    duplicateRows += group.reduce((n, g) => n + g.lines.length - 1, 0);
    for (const g of group) expected.add(canonicalRelativePath(g.rec.startedMs, g.rec.captureId));
    if (group.length > 1) {
      conflicting.push(id);
      entries.push({ captureId: id, file: null, startedMs: null, endedMs: null, state: null, frames: null, markets: [], integrity: 'refused', semantic: 'not-run',
        reason: 'index-conflict', detail: `${group.length} different records`, note: null, segment: null, recordedPathName: null });
    } else ordered.push(group[0].rec);
  }
  ordered.sort((a, b) => a.startedMs - b.startedMs || parseRollId(a.captureId).roll - parseRollId(b.captureId).roll || a.captureId.localeCompare(b.captureId));

  // 2. Files present in day folders but absent from the index. Reported, never read.
  const dayFolders: string[] = [], unindexed: string[] = [];
  let tmpFiles = 0, skippedEntries = 0;
  for (const dirent of readdirSync(root, { withFileTypes: true })) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dirent.name)) continue;
    if (!dirent.isDirectory()) { skippedEntries++; continue; }
    try { assertSafePath(join(root, dirent.name), root); } catch { skippedEntries++; continue; }
    dayFolders.push(dirent.name);
    for (const f of readdirSync(join(root, dirent.name), { withFileTypes: true })) {
      if (f.name.endsWith('.tmp')) { tmpFiles++; continue; }
      if (!f.name.endsWith('.json') || f.name.endsWith('.manifest.json')) continue;
      if (!f.isFile()) { skippedEntries++; continue; }
      const rel = `${dirent.name}/${f.name}`;
      if (!expected.has(rel)) unindexed.push(rel);
    }
  }
  dayFolders.sort(); unindexed.sort();

  // 3. Captures one at a time, oldest first, stitching only evidenced roll chains.
  const accs = new Map<string, Acc>(), observed = new Set<string>(), chains = new Map<string, Chain>(), broken = new Map<string, number>();
  const depthFragments: DepthFragment[] = [], depthExcluded = new Set<string>(), depthSpans = new Map<string, Interval>();
  let depthCount = 0;
  const counts = { qualified: 0, legacy: 0, refused: conflicting.length, unrooted: 0, stitched: 0, rooted: 0, missing: 0, pathNameDiffers: 0 };
  const refusedByReason: Record<string, number> = conflicting.length ? { 'index-conflict': conflicting.length } : {};
  let observedFirst: number | null = null, observedLast: number | null = null, manifestFirst: number | null = null, manifestLast: number | null = null;
  const acc = (identity: string) => { let a = accs.get(identity); if (!a) accs.set(identity, a = newAcc(identity)); return a; };

  const finalize = (chain: Chain) => {
    const seg = chain.segment;
    if (depth && seg.integrity !== 'qualified') depthExcluded.add(seg.id);
    for (const t of seg.tracks.values()) {
      if (t.book) t.bookRuns.push([t.book.start, t.book.end]);
      if (t.stats) t.statsRuns.push([t.stats.start, t.stats.end]);
      if (depth && t.marketId === 1 && t.bookRuns.length) {
        depthSpans.set(seg.id, t.bookRuns.reduce<Interval>((span, [start, end]) => [Math.min(span[0], start), Math.max(span[1], end)], t.bookRuns[0]));
      }
      t.book = t.stats = null;
      const a = acc(t.identity), q = seg.integrity === 'qualified';
      const bookRuns = t.bookRuns.filter(([s, e]) => e > s), statsRuns = t.statsRuns.filter(([s, e]) => e > s);
      const bar = chain.marketStats ? intersectIntervals(bookRuns, statsRuns) : [];
      for (const iv of bookRuns) a.book.push({ iv, q });
      for (const iv of statsRuns) a.stats.push({ iv, q });
      for (const iv of bar) a.bar.push({ iv, q });
      if (t.receipt) a.receipt.push(t.receipt);
      for (const [label, size] of Object.entries(RESOLUTIONS)) {
        const b = a.buckets[label];
        for (const iv of bookRuns) { bucketsInside(iv, size, b.bookAll); if (q) bucketsInside(iv, size, b.bookQ); }
        for (const iv of bar) { bucketsInside(iv, size, b.barAll); if (q) bucketsInside(iv, size, b.barQ); }
      }
      a.segments.push({ id: seg.id, integrity: seg.integrity, members: seg.members, rolls: seg.rolls, observedStartMs: seg.observedStart, observedEndMs: seg.observedEnd,
        manifestStartedMs: seg.manifestStart, manifestEndedMs: seg.manifestEnd, lastState: seg.lastState,
        bookHealthyMs: total(bookRuns), bookAndStatsMs: total(bar) });
    }
    chains.delete(chain.epoch);
  };
  const breakEpoch = (epoch: string, roll: number) => { const c = chains.get(epoch); if (c) finalize(c); broken.set(epoch, roll); };

  /** Validate and apply frames to the chain; coverage changes are committed only on success. */
  const applyFrames = (chain: Chain, capture: ReplayCapture, extract: boolean) => {
    const deltas = new Map<number, Delta>();
    for (const [id, t] of chain.segment.tracks) deltas.set(id, { book: t.book && { ...t.book }, stats: t.stats && { ...t.stats }, closedBook: [], closedStats: [], receipt: t.receipt && [...t.receipt] as Interval,
      snapshots: 0, bookUpdates: 0, statsFrames: 0, tradeFrames: 0, tradeRecords: 0, clockBreaks: 0, fundingTs: new Set(), fundingRates: new Set(), tradeKeys: [], blockMin: null, blockMax: null });
    const seen = new Map<string, string>();
    const projected: DepthFrame[] = [];
    let projectionError: string | null = null;
    let clockBreak = false;
    let last = chain.lastClock;
    capture.frames.forEach((f, index) => {
      if (f.sequence !== index + 1 || !Number.isSafeInteger(f.clock?.wall) || !Number.isFinite(f.clock?.mono) || f.clock.mono < 0 || (last && f.clock.mono < last.mono)) throw new Error('Invalid replay receive order/clock');
      const clock: BookClock = { wall: f.clock.wall, mono: f.clock.mono };
      const jump = !!last && (clock.wall < last.wall || Math.abs((clock.wall - last.wall) - (clock.mono - last.mono)) > CLOCK_TOLERANCE_MS);
      if (jump) clockBreak = true;
      if (jump) for (const d of deltas.values()) {
        d.clockBreaks++;
        if (d.book) d.closedBook.push([d.book.start, d.book.end]);
        if (d.stats) d.closedStats.push([d.stats.start, d.stats.end]);
        d.book = d.stats = null;
      }
      last = clock;
      const frame = JSON.parse(f.raw), match = /^(order_book|market_stats|trade):(\d+)$/.exec(frame?.channel ?? ''), id = match ? Number(match[2]) : -1, book = chain.books.get(id);
      if (!book) throw new Error('Unexpected replay market');
      const d = deltas.get(id);
      if (d) d.receipt = d.receipt ? [d.receipt[0], clock.wall] : [clock.wall, clock.wall];
      const extend = (run: Run | null, closed: Interval[]): Run => {
        if (run && clock.mono - run.lastMono <= chain.gapLimit) return { start: run.start, end: clock.wall, lastMono: clock.mono };
        if (run) closed.push([run.start, run.end]);
        return { start: clock.wall, end: clock.wall, lastMono: clock.mono };
      };
      if (['subscribed/order_book', 'update/order_book'].includes(frame.type)) {
        book.apply(frame, clock);
        if (d) { if (frame.type === 'subscribed/order_book') d.snapshots++; else d.bookUpdates++; d.book = extend(d.book, d.closedBook); }
        if (extract && depth && !projectionError && id === 1 && book.market.symbol === 'BTC' && inDepthWindow(depth, clock.wall)) {
          // view() converts integer atoms to Number. Bound that conversion well below the half-atom precision limit.
          const decimal = (value: number, digits: number) => {
            if (value * 10 ** digits > 2 ** 51) throw new Error('BTC depth exceeds exact projection bounds');
            return value.toFixed(digits);
          };
          try {
            if (book.market.supported_price_decimals !== depth.priceDecimals || book.market.supported_size_decimals !== depth.sizeDecimals) {
              throw new Error('BTC capture precision differs from the requested depth precision');
            }
            if (depthCount + projected.length >= depth.maxObservations) throw new Error('BTC depth exceeds the requested observation cap');
            const view = book.view(clock, depth.levels);
            if (view.nonce === null || view.publicationTimeMs === null || !view.bids.length || !view.asks.length) throw new Error('Validated BTC depth is unavailable');
            const levels = (rows: typeof view.bids): BookLevel[] => rows.map(level => ({
              price: decimal(level.price, depth.priceDecimals), size: decimal(level.quantity, depth.sizeDecimals),
            }));
            projected.push({ captureFrame: f.sequence, receivedMonoMs: clock.mono, nonce: view.nonce, receivedMs: clock.wall,
              publicationMs: view.publicationTimeMs, bids: levels(view.bids), asks: levels(view.asks), source: `${capture.manifest.id}:${f.sequence}` });
          } catch (error) { projectionError = detail(error); }
        }
      } else if (chain.marketStats && ['subscribed/market_stats', 'update/market_stats'].includes(frame.type)) {
        const next = parseStats(frame, book.market, clock, chain.staleMs), old = chain.stats.get(id);
        if (old && next.publicationTimeMs < old.publicationTimeMs) throw new Error('Regressing replay stats');
        chain.stats.set(id, next);
        if (d) { d.statsFrames++; d.stats = extend(d.stats, d.closedStats); d.fundingTs.add(next.fundingTimestamp); if (d.fundingRates.size < 10_000) d.fundingRates.add(String(next.fundingRate)); }
      } else if (['subscribed/trade', 'update/trade'].includes(frame.type)) {
        const batch = parseTrades(frame, book.market, clock, chain.tradeNonces.get(id));
        chain.tradeNonces.set(id, batch.nonce);
        for (const t of batch.trades) {
          const key = `${id}:${t.id}`, payload = JSON.stringify(t), old = seen.get(key);
          if (old && old !== payload) throw new Error('Conflicting replay trade ID');
          seen.set(key, payload);
          if (d) { d.tradeKeys.push(key); d.blockMin = Math.min(d.blockMin ?? t.blockTimeMs, t.blockTimeMs); d.blockMax = Math.max(d.blockMax ?? t.blockTimeMs, t.blockTimeMs); }
        }
        if (d) { d.tradeFrames++; d.tradeRecords += batch.trades.length; }
      } else throw new Error('Unexpected replay message');
    });
    // Commit.
    chain.lastClock = last;
    for (const [id, d] of deltas) {
      const t = chain.segment.tracks.get(id)!, a = acc(t.identity);
      t.book = d.book; t.stats = d.stats; t.bookRuns.push(...d.closedBook); t.statsRuns.push(...d.closedStats); t.receipt = d.receipt;
      a.counts.snapshots += d.snapshots; a.counts.bookUpdates += d.bookUpdates; a.counts.statsFrames += d.statsFrames; a.counts.tradeFrames += d.tradeFrames;
      a.counts.tradeRecords += d.tradeRecords; a.counts.clockBreaks += d.clockBreaks;
      for (const ts of d.fundingTs) a.fundingTs.add(ts);
      for (const r of d.fundingRates) if (a.fundingRates.size < 10_000) a.fundingRates.add(r);
      for (const k of d.tradeKeys) { if (a.tradeIds.size < MAX_TRADE_IDS) a.tradeIds.add(k); else if (!a.tradeIds.has(k)) a.tradeIdsCapped = true; }
      if (d.blockMin !== null) a.blockMin = Math.min(a.blockMin ?? d.blockMin, d.blockMin);
      if (d.blockMax !== null) a.blockMax = Math.max(a.blockMax ?? d.blockMax, d.blockMax);
    }
    return { projected, projectionError, clockBreak };
  };

  for (const rec of ordered) {
    const rel = canonicalRelativePath(rec.startedMs, rec.captureId), file = join(root, ...rel.split('/'));
    const parts = rec.file.split(/[\\/]/);
    const recordedPathName = parts.length < 2 ? 'unparseable' : `${parts.at(-2)}/${parts.at(-1)}` === rel ? 'matches-canonical' : 'differs';
    if (recordedPathName !== 'matches-canonical') counts.pathNameDiffers++;
    const entry: Entry = { captureId: rec.captureId, file: rel, startedMs: rec.startedMs, endedMs: rec.endedMs, state: rec.state, frames: rec.frames, markets: rec.markets,
      integrity: 'refused', semantic: 'not-run', reason: null, detail: null, note: null, segment: null, recordedPathName };
    entries.push(entry);
    const { epoch, roll } = parseRollId(rec.captureId);
    const refuse = (reason: string, why: string | null = null) => {
      entry.integrity = 'refused'; entry.reason = reason; entry.detail = why; counts.refused++; refusedByReason[reason] = (refusedByReason[reason] ?? 0) + 1;
      if (reason === 'file-missing') counts.missing++;
      breakEpoch(epoch, roll);
    };
    // File stage: canonical location only, symlink/alias refusal, size bound, single read.
    let bytes: Buffer;
    try { assertSafePath(file, root); } catch { refuse('path-unsafe'); continue; }
    let stat;
    try { stat = lstatSync(file); } catch { refuse('file-missing'); continue; }
    if (!stat.isFile()) { refuse('path-unsafe'); continue; }
    if (stat.size > MAX_CAPTURE_FILE_BYTES) { refuse('file-too-large'); continue; }
    try { bytes = readFileSync(file); } catch { refuse('file-unreadable'); continue; }
    const rawSha = sha256(bytes);
    // Raw-file evidence: index fileSha256/archiveBytes and the detached manifest, where present.
    const sidecar = `${file}.manifest.json`;
    let hasSidecar = false, sidecarUnsafe = false, sidecarBytes = 0;
    try { const st = lstatSync(sidecar); hasSidecar = st.isFile(); sidecarUnsafe = !st.isFile(); sidecarBytes = st.size; } catch { hasSidecar = false; }
    if (sidecarUnsafe) { refuse('path-unsafe', 'detached manifest is not a regular file'); continue; }
    if (hasSidecar && sidecarBytes > MAX_SIDECAR_BYTES) { refuse('manifest-mismatch', 'detached manifest exceeds size bound'); continue; }
    if (rec.fileSha256 && (rec.fileSha256 !== rawSha || (rec.archiveBytes !== undefined && rec.archiveBytes !== bytes.length))) { refuse('raw-digest-mismatch'); continue; }
    if (hasSidecar) {
      try {
        // Pre-check kind so verifyBackup never treats a capture as SQLite; then compare our own read.
        if (JSON.parse(readFileSync(sidecar, 'utf8'))?.kind !== 'archive') throw new Error('manifest kind is not archive');
        const m = verifyBackup(file, sidecar);
        if (m.sha256 !== rawSha || m.bytes !== bytes.length || (rec.fileSha256 && rec.fileSha256 !== m.sha256)) { refuse('raw-digest-mismatch'); continue; }
      } catch (error) { refuse('manifest-mismatch', detail(error).split(root).join('<root>')); continue; }
    }
    const integrity: Exclude<Integrity, 'refused'> = rec.fileSha256 && hasSidecar ? 'qualified' : 'legacy-internal-hash-only';
    if (integrity !== 'qualified') entry.note = rec.fileSha256 ? 'raw digest attested by index only; no detached manifest' : hasSidecar ? 'raw digest attested by detached manifest only' : 'no raw-file digest; embedded capture hash only';
    let capture: any;
    try { capture = JSON.parse(bytes.toString('utf8')); } catch { refuse('json-invalid'); continue; }
    const envelope = checkEnvelope(capture);
    if (envelope) { refuse(envelope); continue; }
    const m = capture.manifest;
    if (m.id !== rec.captureId || m.startedMs !== rec.startedMs || m.endedMs !== rec.endedMs || m.state !== rec.state || m.frames !== rec.frames || m.bytes !== rec.sourceBytes ||
        capture.sha256 !== rec.sha256 || JSON.stringify(m.markets.map((x: any) => x?.symbol)) !== JSON.stringify(rec.markets)) { refuse('identity-mismatch'); continue; }
    for (const mk of m.markets) if (mk && typeof mk.symbol === 'string' && observed.size < 200) observed.add(identityOf(mk));

    // Semantic stage.
    let chain: Chain | undefined;
    if (roll === 0) {
      if (chains.has(epoch)) finalize(chains.get(epoch)!);
      broken.delete(epoch);
      try {
        const books = new Map<number, LighterBook>(m.markets.map((x: StreamMarket) => [x.market_id, new LighterBook(x, m.staleMs)]));
        const tracks = new Map<number, Track>();
        for (const x of m.markets as StreamMarket[]) if (x.symbol === market) tracks.set(x.market_id, { identity: identityOf(x), marketId: x.market_id, book: null, stats: null, bookRuns: [], statsRuns: [], receipt: null });
        chain = { epoch, roll, state: m.state, endedMs: m.endedMs, marketsJson: JSON.stringify(m.markets), staleMs: m.staleMs, marketStats: m.marketStats,
          gapLimit: Math.min(m.staleMs, RESEARCH_MAX_GAP_MS), books, stats: new Map(), tradeNonces: new Map(), lastClock: null,
          segment: { id: rec.captureId, integrity: integrity === 'qualified' ? 'qualified' : 'legacy', members: 0, rolls: 0, manifestStart: m.startedMs, manifestEnd: m.endedMs ?? m.startedMs, observedStart: null, observedEnd: null, lastState: m.state, tracks } };
      } catch (error) { refuse('semantic-invalid', detail(error)); continue; }
    } else {
      const c = chains.get(epoch);
      const evidence = c && c.roll === roll - 1 && c.state === 'limited' && c.endedMs === m.startedMs && capture.frames.length > 0 && capture.frames[0].clock?.wall === m.startedMs &&
        c.marketsJson === JSON.stringify(m.markets) && c.staleMs === m.staleMs && c.marketStats === m.marketStats;
      if (!evidence) {
        entry.integrity = integrity; entry.semantic = 'unrooted-successor';
        entry.reason = !c ? (broken.has(epoch) ? 'predecessor-unusable' : 'predecessor-absent') : 'roll-evidence-mismatch';
        counts.unrooted++; breakEpoch(epoch, roll); continue;
      }
      chain = c!;
    }
    // Roots must also pass the runtime validator before any coverage is committed.
    if (roll === 0) { try { replayCapture(capture as ReplayCapture); } catch (error) { refuse('semantic-invalid', detail(error)); continue; } }
    let applied: ReturnType<typeof applyFrames>;
    try { applied = applyFrames(chain, capture as ReplayCapture, !!depth && chain.segment.integrity === 'qualified' && integrity === 'qualified'); }
    catch (error) { refuse(roll === 0 ? 'validator-disagreement' : 'semantic-invalid', detail(error)); continue; }
    if (depth && applied.clockBreak) depthExcluded.add(chain.segment.id);
    if (depth && applied.projectionError && !depthExcluded.has(chain.segment.id)) throw new AuditInputError(applied.projectionError);
    if (applied.projected.length && !depthExcluded.has(chain.segment.id)) {
      depthCount += applied.projected.length;
      depthFragments.push({ captureId: rec.captureId, segmentId: chain.segment.id, fileSha256: rawSha, embeddedSha256: rec.sha256, frames: applied.projected });
    }
    if (roll === 0) chains.set(epoch, chain);
    // Accepted member.
    entry.integrity = integrity; entry.semantic = roll === 0 ? 'rooted' : 'stitched'; entry.segment = chain.segment.id;
    if (integrity === 'qualified') counts.qualified++; else { counts.legacy++; chain.segment.integrity = 'legacy'; }
    if (roll === 0) counts.rooted++; else counts.stitched++;
    const seg = chain.segment;
    seg.members++; if (roll > 0) seg.rolls++;
    const manifestEnd = m.endedMs ?? m.startedMs;
    seg.manifestEnd = Math.max(seg.manifestEnd, manifestEnd); seg.lastState = m.state;
    manifestFirst = Math.min(manifestFirst ?? m.startedMs, m.startedMs); manifestLast = Math.max(manifestLast ?? manifestEnd, manifestEnd);
    if (capture.frames.length) {
      let lo = Infinity, hi = -Infinity;
      for (const f of capture.frames) { lo = Math.min(lo, f.clock.wall); hi = Math.max(hi, f.clock.wall); }
      seg.observedStart = Math.min(seg.observedStart ?? lo, lo); seg.observedEnd = Math.max(seg.observedEnd ?? hi, hi);
      observedFirst = Math.min(observedFirst ?? lo, lo); observedLast = Math.max(observedLast ?? hi, hi);
      for (const t of seg.tracks.values()) acc(t.identity).durations.push(hi - lo);
    }
    chain.roll = roll; chain.state = m.state; chain.endedMs = m.endedMs;
    if (m.state !== 'limited') finalize(chain);
  }
  for (const chain of [...chains.values()]) finalize(chain);

  // 4. Report.
  const coverage = [...accs.values()].sort((a, b) => a.identity.localeCompare(b.identity)).map(a => {
    const pick = (list: { iv: Interval; q: boolean }[], q: boolean) => list.filter(x => !q || x.q).map(x => x.iv);
    const scoped = (list: { iv: Interval; q: boolean }[]): Scope => ({ qualified: total(pick(list, true)), includingLegacy: total(pick(list, false)) });
    const bookAll = pick(a.book, false), barAll = pick(a.bar, false);
    const days = new Map<string, { bookAndStatsMs: number; bookAndStatsQualifiedMs: number; bars1mBookAndStats: number; bars1mBookAndStatsQualified: number }>();
    const dayRow = (d: string) => { let r = days.get(d); if (!r) days.set(d, r = { bookAndStatsMs: 0, bookAndStatsQualifiedMs: 0, bars1mBookAndStats: 0, bars1mBookAndStatsQualified: 0 }); return r; };
    for (const q of [false, true]) for (const [s, e] of mergeIntervals(pick(a.bar, q))) {
      for (let cursor = s; cursor < e;) {
        const next = Math.min(e, (Math.floor(cursor / 86_400_000) + 1) * 86_400_000), r = dayRow(day(cursor));
        if (q) r.bookAndStatsQualifiedMs += next - cursor; else r.bookAndStatsMs += next - cursor;
        cursor = next;
      }
    }
    for (const b of a.buckets['1m'].barAll) dayRow(day(b)).bars1mBookAndStats++;
    for (const b of a.buckets['1m'].barQ) dayRow(day(b)).bars1mBookAndStatsQualified++;
    const bars = Object.fromEntries(Object.entries(RESOLUTIONS).map(([label, size]) => {
      const b = a.buckets[label];
      return [label, { bookOnly: { qualified: b.bookQ.size, includingLegacy: b.bookAll.size }, bookAndStats: { qualified: b.barQ.size, includingLegacy: b.barAll.size },
        longestWithinOneRunBookAndStats: { qualified: Math.max(0, ...a.bar.filter(x => x.q).map(x => bucketCount(x.iv, size))), includingLegacy: Math.max(0, ...a.bar.map(x => bucketCount(x.iv, size))) } }];
    }));
    const individual = bookAll.reduce((n, [s, e]) => n + Math.max(0, e - s), 0), segs = [...a.segments].sort((x, y) => (x.observedStartMs ?? x.manifestStartedMs) - (y.observedStartMs ?? y.manifestStartedMs) || x.id.localeCompare(y.id));
    const seen = segs.filter(x => x.observedStartMs !== null && x.observedEndMs !== null);
    let overlappingObservedSegmentPairs = 0;
    for (let i = 0; i < seen.length; i++) for (let j = i + 1; j < seen.length && seen[j].observedStartMs! < seen[i].observedEndMs!; j++) overlappingObservedSegmentPairs++;
    const durations = [...a.durations].sort((x, y) => x - y), fundingTs = [...a.fundingTs].sort((x, y) => x - y);
    return {
      identity: a.identity,
      receiptSpanMs: total(a.receipt),
      bookHealthyMs: scoped(a.book), statsFreshMs: scoped(a.stats), bookAndStatsMs: scoped(a.bar),
      overlap: { duplicateBookCoverageMs: individual - total(bookAll), overlappingObservedSegmentPairs, basis: 'observed frame receipt times' },
      gaps: { basis: 'union of observed runs across segments; touching runs from independent segments show no gap here but are never joined for bar counts', bookAndStats: gapStats(barAll), bookHealthy: gapStats(bookAll) },
      ...(window ? { coverageWindow: { fromMs: window.fromMs, toMs: window.toMs, coveredByOneQualifiedRun: a.bar.some(({ iv, q }) => q && iv[0] <= window.fromMs && iv[1] >= window.toMs) } } : {}),
      frames: a.counts,
      trades: { uniqueTradeIds: a.tradeIds.size, uniqueCountCapped: a.tradeIdsCapped, blockTimeFirstMs: a.blockMin, blockTimeLastMs: a.blockMax,
        continuity: 'unproven', venueNativeTradeCandles: 'not-derivable: public trade continuity is unproven' },
      bars, days: [...days.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([d, r]) => ({ day: d, ...r })),
      captureObservedFrameSpanMs: { count: durations.length, median: durations.length ? durations[Math.floor((durations.length - 1) / 2)] : null, max: durations.at(-1) ?? null },
      funding: { status: 'not-supplied', overlapChecked: false, venueCorroborated: false, accountSettlement: 'not-observable-from-public-captures',
        publicStatsObservations: { distinctFundingTimestamps: fundingTs.length, firstFundingTimestampMs: fundingTs[0] ?? null, lastFundingTimestampMs: fundingTs.at(-1) ?? null, distinctRates: a.fundingRates.size } },
      authentication: 'none: public read-only stream; no account, order, fill or settlement evidence',
      segments: { count: segs.length, truncated: segs.length > 1000, list: segs.slice(0, 1000) },
    };
  });
  const engineSources = AUDIT_SOURCES.map(file => ({ file: `src/${file}`, sha256: sha256(readFileSync(new URL(file, import.meta.url))) }));
  const body: Record<string, unknown> = {
    version: ARCHIVE_AUDIT_VERSION,
    scope: { market, purpose: 'data-integrity-coverage-and-strategy-metadata-only', strategyEvaluation: false, tradingResults: false },
    auditEngine: { sources: engineSources },
    inputs: { indexSha256: sha256(indexBytes), indexBytes: indexBytes.length, clockToleranceMs: CLOCK_TOLERANCE_MS, researchMaxGapMs: RESEARCH_MAX_GAP_MS,
      maxCaptureFileBytes: MAX_CAPTURE_FILE_BYTES, maxSidecarBytes: MAX_SIDECAR_BYTES, resolutionsMs: RESOLUTIONS },
    index: { rows, uniqueCaptureIds: byId.size, unparseableLines: { count: unparseable.length, sample: unparseable.slice(0, MAX_SAMPLE) },
      invalidRecords: { count: invalid.length, sample: invalid.slice(0, MAX_SAMPLE) }, duplicateRows, conflictingCaptureIds: { count: conflicting.length, sample: conflicting.sort().slice(0, MAX_SAMPLE) } },
    files: { dayFolders, missing: counts.missing, unindexed: { count: unindexed.length, sample: unindexed.slice(0, MAX_SAMPLE) }, tmpFiles, skippedEntries, recordedPathNameDiffers: counts.pathNameDiffers },
    integrity: { qualified: counts.qualified, legacyInternalHashOnly: counts.legacy, refused: counts.refused, refusedByReason,
      unrootedSuccessors: counts.unrooted, rootedCaptures: counts.rooted, stitchedSuccessors: counts.stitched, independentCopyVerified: false },
    span: { observedFirstFrameMs: observedFirst, observedLastFrameMs: observedLast, manifestFirstStartedMs: manifestFirst, manifestLastEndedMs: manifestLast,
      basis: 'observed = accepted frame receipt times; manifest = capture lifecycle bounds, which can extend long after the last frame' },
    markets: { observedIdentities: [...observed].sort(), selected: coverage.map(c => c.identity), selectedObserved: coverage.length > 0, identityConflict: coverage.length > 1 },
    coverage,
    strategies: options.registry ? strategyEligibility(options.registry) : null,
    captures: { count: entries.length, truncated: entries.length > MAX_ENTRIES, entries: entries.slice(0, MAX_ENTRIES) },
    limits: [
      'Local integrity only: hashes and manifests do not prove independent or off-machine copies.',
      'Coverage is observed public-feed coverage with intervals ending at the last observed frame; it is not a 24-hour feed acceptance result.',
      'Trade continuity is unproven; quote-derived bars are not venue trade candles and carry no traded volume.',
      'Funding is not supplied or settled here; public stats observations are not account settlement or venue corroboration.',
      'Strategy rows are a metadata classification; no strategy was evaluated and no trading result was computed.',
    ],
  };
  body.reportSha256 = reportDigest(body);
  return { report: body, depthFragments, depthExcluded, depthSpans };
}

/** One concise CLI summary for humans. The JSON report is the evidence. */
export function summarize(report: Record<string, any>): string {
  const hours = (ms: number) => (ms / 3_600_000).toFixed(2);
  const lines = [`${report.version} · market ${report.scope.market} · report sha256 ${report.reportSha256}`,
    `Index: ${report.index.rows} rows, ${report.index.uniqueCaptureIds} ids, unparseable ${report.index.unparseableLines.count}, invalid ${report.index.invalidRecords.count}, duplicate rows ${report.index.duplicateRows}, conflicting ids ${report.index.conflictingCaptureIds.count}`,
    `Captures: qualified ${report.integrity.qualified}, legacy (internal hash only) ${report.integrity.legacyInternalHashOnly}, refused ${report.integrity.refused}, unrooted successors ${report.integrity.unrootedSuccessors}, missing ${report.files.missing}, unindexed ${report.files.unindexed.count}`];
  const iso = (ms: number | null) => ms === null ? 'none' : new Date(ms).toISOString();
  lines.push(`Observed frames: ${iso(report.span.observedFirstFrameMs)} → ${iso(report.span.observedLastFrameMs)} (manifest lifecycle ${iso(report.span.manifestFirstStartedMs)} → ${iso(report.span.manifestLastEndedMs)})`);
  if (!report.coverage.length) lines.push(`${report.scope.market}: not observed in any validated capture`);
  for (const c of report.coverage) {
    lines.push(`${c.identity}: book+stats ${hours(c.bookAndStatsMs.qualified)} h qualified / ${hours(c.bookAndStatsMs.includingLegacy)} h incl. legacy; gaps ${c.gaps.bookAndStats.count} (max ${Math.round(c.gaps.bookAndStats.maxMs / 1000)} s); clock breaks ${c.frames.clockBreaks}`);
    lines.push(`  complete bars book+stats (qualified/incl. legacy): ${Object.entries(c.bars).map(([k, v]: [string, any]) => `${k} ${v.bookAndStats.qualified}/${v.bookAndStats.includingLegacy}`).join(', ')}; longest single-run 1m ${c.bars['1m'].longestWithinOneRunBookAndStats.qualified}`);
  }
  lines.push('Funding: not supplied; never venue corroborated. Trades: continuity unproven.');
  if (report.strategies) lines.push(`Strategies: ${report.strategies.registered} registered; bar-native candidate present: ${report.strategies.barNativeCandidatePresent ? 'yes' : 'no'}; BTC candidate ready: no`);
  return lines.join('\n');
}

/** Output must not land inside the audited archive. */
export function assertOutsideRoot(out: string, root: string) {
  const rel = relative(resolve(root), resolve(out));
  if (rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))) throw new AuditInputError('Report destination must be outside the archive root');
}
