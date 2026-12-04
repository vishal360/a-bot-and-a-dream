/** Isolated public BTC recording and disk-only replay check. */
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalJson } from '../src/archive-audit';
import { auditBtcProbeArchive } from '../src/btc-archive-continuity';
import { atomicWrite, digestFile } from '../src/backup-verification';
import { DataEngine } from '../src/data-engine';
import { lighterHosts } from '../src/lighter';
import type { StreamMarket } from '../src/lighter-book';
import { LighterStream, type StreamSocket } from '../src/lighter-stream';
import { assertSafePath } from '../src/path-safety';
import { Store } from '../src/store';

const METADATA_URL = `${lighterHosts.mainnet}/api/v1/orderBookDetails`;
const HOUR = 3_600_000;
const MIB = 1024 * 1024;
const CLOCK_DRIFT_LIMIT_MS = 1_000;
const USAGE = 'Usage: bun scripts/record-btc-archive.ts [--seconds 60..86400 | --utc-hours 1..72] [--max-mib 64..8192]';

async function btcMarket(fetchMetadata: typeof fetch, signal: AbortSignal) {
  const response = await fetchMetadata(METADATA_URL, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  if (!response.ok || !response.body) throw new Error(`Public BTC metadata unavailable (HTTP ${response.status})`);
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4 * MIB) { await reader.cancel(); throw new Error('Public BTC metadata exceeds 4 MiB'); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(parts);
  const envelope = JSON.parse(bytes.toString('utf8'));
  const markets = envelope?.order_book_details;
  if (envelope?.code !== 200 || !Array.isArray(markets)) throw new Error('Invalid public BTC metadata response');
  const found = markets.filter(row => row?.market_id === 1);
  const m = found[0];
  if (found.length !== 1 || m.symbol !== 'BTC' || m.market_type !== 'perp' || m.status !== 'active' ||
      [m.supported_price_decimals, m.supported_size_decimals].some(n => !Number.isSafeInteger(n) || n < 0 || n > 8)) {
    throw new Error('Expected unique active Lighter BTC perpetual market 1 metadata');
  }
  const market: StreamMarket = { symbol: m.symbol, market_id: m.market_id, supported_price_decimals: m.supported_price_decimals, supported_size_decimals: m.supported_size_decimals };
  return { market, bytes };
}

type Schedule = { seconds: number } | { utcHours: number };
type ProbeOptions = {
  directory: string; schedule: Schedule; maxMiB: number; signal: AbortSignal;
  onProgress?: (message: string) => void;
};
type Fixture = { fetchMetadata?: typeof fetch; connect?: () => StreamSocket; clock?: () => { wall: number; mono: number }; sleep?: (ms: number) => Promise<void> };
type ClockSample = { observedAt: string; wallElapsedMs: number; monotonicElapsedMs: number; divergenceMs: number };
type ArchiveProof = {
  reportSha256: string; markets: { selected: string[] }; integrity: { qualified: number; refused: number; legacyInternalHashOnly: number; unrootedSuccessors: number };
  files: { unindexed: { count: number } }; index: { rows: number };
  captures: { truncated: boolean; entries: { frames: number }[] };
  coverage: { frames: { clockBreaks: number }; bookAndStatsMs: { qualified: number }; coverageWindow?: { coveredByOneQualifiedRun: boolean };
    bars: { '1h': { longestWithinOneRunBookAndStats: { qualified: number } } } }[];
};

export async function recordBtcArchive(options: ProbeOptions, fixture: Fixture = {}) {
  const { signal, schedule, maxMiB } = options;
  if (!Number.isInteger(maxMiB) || maxMiB < 64 || maxMiB > 8192 || ('seconds' in schedule
    ? !Number.isInteger(schedule.seconds) || schedule.seconds < 60 || schedule.seconds > 86400
    : !Number.isInteger(schedule.utcHours) || schedule.utcHours < 1 || schedule.utcHours > 72)) throw new Error(USAGE);
  const directory = assertSafePath(resolve(options.directory)), archiveRoot = join(directory, 'archive');
  mkdirSync(directory); // No adoption of an existing destination, even an empty one.
  const clock = fixture.clock ?? (() => ({ wall: Date.now(), mono: performance.now() }));
  const sleep = fixture.sleep ?? (ms => Bun.sleep(ms));
  const started = clock();
  const base = { schema: 'algory-btc-archive-probe-v1', startedAt: new Date(started.wall).toISOString(), schedule, maxMiB,
    scope: 'Lighter public BTC perpetual market 1', automationAuthorized: false, executionEnabled: false, venueFundingVerified: false } as const;
  let stream: LighterStream | undefined, archive: DataEngine | undefined, store: Store | undefined;
  let counts: ReturnType<LighterStream['status']>['counts'] | null = null;
  let metadata: ReturnType<typeof digestFile> | null = null, targetStartMs: number | null = null, targetEndMs: number | null = null;
  const clockEvidence = { maximumAllowedDivergenceMs: CLOCK_DRIFT_LIMIT_MS, anchorAt: null as string | null,
    latest: null as ClockSample | null, peak: null as ClockSample | null, cutoff: null as ClockSample | null };
  const errors: string[] = [];
  const note = (e: unknown) => { const message = String((e as Error)?.message ?? e).slice(0, 400); if (!errors.includes(message)) errors.push(message); };
  const write = (file: string, body: unknown) => atomicWrite(join(directory, file), `${canonicalJson(body, 2)}\n`);
  const checkClock = (time: { wall: number; mono: number }, ready: { wall: number; mono: number }) => {
    const wallElapsedMs = time.wall - ready.wall, monotonicElapsedMs = time.mono - ready.mono;
    const sample = { observedAt: new Date(time.wall).toISOString(), wallElapsedMs, monotonicElapsedMs, divergenceMs: wallElapsedMs - monotonicElapsedMs };
    clockEvidence.latest = sample;
    if (!clockEvidence.peak || Math.abs(sample.divergenceMs) > Math.abs(clockEvidence.peak.divergenceMs)) clockEvidence.peak = sample;
    if (Math.abs(sample.divergenceMs) > CLOCK_DRIFT_LIMIT_MS) {
      clockEvidence.cutoff = sample;
      throw new Error('Host wall time diverged from elapsed monotonic time');
    }
  };
  const flush = () => {
    archive!.tick();
    const status = archive!.status();
    if (status.diskPressure) throw new Error('Archive storage budget exceeded. Retained bytes were preserved.');
    if (status.failures.length) throw new Error(`Archive write failed: ${status.failures.at(-1)}`);
    if (stream!.status().counts.recordingFailures) throw new Error('Stream reported a durable recording failure');
    return status;
  };
  write('status.json', { ...base, state: 'starting' });
  try {
    signal.throwIfAborted();
    const { market, bytes } = await btcMarket(fixture.fetchMetadata ?? fetch, signal);
    atomicWrite(join(directory, 'metadata.json'), bytes);
    metadata = digestFile(join(directory, 'metadata.json'));
    store = new Store(join(directory, 'feed.sqlite'));
    stream = new LighterStream(store, { clock, connect: fixture.connect, marketStats: true, tradeEvidence: true });
    archive = new DataEngine(store, stream.evidence!, { root: archiveRoot, keepBytes: maxMiB * MIB });
    stream.watch([market]);
    stream.start();
    const warmup = clock().mono;
    while (!stream.status().healthy) {
      signal.throwIfAborted();
      flush();
      if (clock().mono - warmup >= 30_000) throw new Error('No healthy book and stats within 30 seconds');
      await sleep(250);
    }
    const ready = clock();
    clockEvidence.anchorAt = new Date(ready.wall).toISOString();
    if ('utcHours' in schedule) {
      targetStartMs = (Math.floor(ready.wall / HOUR) + 1) * HOUR;
      targetEndMs = targetStartMs + schedule.utcHours * HOUR;
    }
    // Use a monotonic deadline. Keep recording beyond the last required hour so disk replay
    // sees a frame past that boundary. A wall-clock jump cannot shorten the requested run.
    const duration = 'seconds' in schedule ? schedule.seconds * 1000 : targetEndMs! - ready.wall + 5_000;
    const deadline = ready.mono + duration;
    let nextProgress = ready.mono;
    while (clock().mono < deadline) {
      signal.throwIfAborted();
      const status = flush(), time = clock();
      checkClock(time, ready);
      if (time.mono >= nextProgress) {
        write('status.json', { ...base, state: 'recording', updatedAt: new Date(time.wall).toISOString(), targetStartMs, targetEndMs,
          elapsedMs: time.mono - ready.mono, remainingMs: Math.max(0, deadline - time.mono), captures: status.captures,
          archiveBytes: status.bytesOnDisk, healthy: stream.status().healthy, counts: stream.status().counts, clockEvidence });
        options.onProgress?.(`BTC archive recording · ${status.captures} flushed captures · ${Math.ceil((deadline - time.mono) / 1000)}s remaining`);
        nextProgress = time.mono + 10_000;
      }
      await sleep(Math.max(0, Math.min(500, deadline - clock().mono)));
    }
    signal.throwIfAborted();
    checkClock(clock(), ready);
  } catch (e) { note(e); }
  finally {
    if (stream) {
      try { stream.stop(); if (archive) flush(); } catch (e) { note(e); }
      try { counts = stream.status().counts; } catch (e) { note(e); }
    }
    try { store?.db.close(); } catch (e) { note(e); }
  }

  let replay: { digest: string; qualifiedCaptures: number; archivedFrames: number; bookAndStatsMs: number; longestContiguousHours: number;
    continuitySha256?: string } | null = null;
  try {
    if (!existsSync(join(archiveRoot, 'index.jsonl'))) throw new Error('No capture index was published');
    write('status.json', { ...base, state: 'verifying', updatedAt: new Date(clock().wall).toISOString(),
      targetStartMs, targetEndMs, counts, clockEvidence });
    const coverageWindow = targetStartMs !== null && targetEndMs !== null ? { fromMs: targetStartMs, toMs: targetEndMs } : undefined;
    const { audit: report, continuity } = auditBtcProbeArchive(archiveRoot, coverageWindow);
    write('archive-audit.json', report);
    if (continuity) write('archive-continuity.json', continuity);
    const proof = report as unknown as ArchiveProof;
    const coverage = proof.coverage.length === 1 && proof.markets.selected[0]?.startsWith('BTC:1:') ? proof.coverage[0] : null;
    const archivedFrames = proof.captures.entries.reduce((n, row) => n + row.frames, 0);
    if (!coverage || coverage.bookAndStatsMs.qualified <= 0 || proof.integrity.qualified === 0) note(new Error('No integrity-qualified BTC book and stats tape'));
    if (proof.captures.truncated || proof.integrity.refused || proof.integrity.legacyInternalHashOnly || proof.integrity.unrootedSuccessors ||
        proof.files.unindexed.count || proof.integrity.qualified !== proof.index.rows || coverage?.frames.clockBreaks) note(new Error('Disk replay identified a capture or clock integrity failure'));
    if (archivedFrames !== counts?.accepted) note(new Error(`Persisted frame count ${archivedFrames} does not match ${counts?.accepted ?? 0} accepted stream frames`));
    const longestContiguousHours = coverage?.bars['1h'].longestWithinOneRunBookAndStats.qualified ?? 0;
    if ('utcHours' in schedule && !(continuity?.continuous ?? coverage?.coverageWindow?.coveredByOneQualifiedRun)) {
      note(new Error('Requested UTC window lacked one continuous qualified archive run'));
    }
    replay = { digest: proof.reportSha256, qualifiedCaptures: proof.integrity.qualified, archivedFrames,
      bookAndStatsMs: coverage?.bookAndStatsMs.qualified ?? 0, longestContiguousHours,
      ...(continuity ? { continuitySha256: continuity.sha256 } : {}) };
  } catch (e) { note(e); }
  const result = { ...base, state: errors.length ? 'failed' : 'verified', finishedAt: new Date(clock().wall).toISOString(),
    targetStartMs, targetEndMs, counts, metadata, replay, clockEvidence, errors };
  write('status.json', result);
  return result;
}

if (import.meta.main) {
  try {
    const args = Bun.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') console.log(USAGE);
    else {
      const flags = new Map<string, number>();
      for (let i = 0; i < args.length; i += 2) {
        const flag = args[i], value = args[i + 1];
        if (!['--seconds', '--utc-hours', '--max-mib'].includes(flag) || flags.has(flag) || !/^\d{1,5}$/.test(value ?? '')) throw new Error(USAGE);
        flags.set(flag, Number(value));
      }
      if (flags.has('--seconds') && flags.has('--utc-hours')) throw new Error(USAGE);
      const root = assertSafePath(resolve(import.meta.dir, '../data/btc-archive-probes'));
      mkdirSync(root, { recursive: true });
      const directory = join(root, crypto.randomUUID());
      const abort = new AbortController();
      const interrupt = () => abort.abort(new Error('Recorder interrupted by operator'));
      process.on('SIGINT', interrupt);
      process.on('SIGTERM', interrupt);
      try {
        console.log(`BTC archive probe · ${directory}`);
        const result = await recordBtcArchive({ directory, schedule: flags.has('--utc-hours') ? { utcHours: flags.get('--utc-hours')! } : { seconds: flags.get('--seconds') ?? 60 },
          maxMiB: flags.get('--max-mib') ?? 4096, signal: abort.signal, onProgress: message => console.log(message) });
        console.log(JSON.stringify(result, null, 2));
        process.exitCode = result.state === 'verified' ? 0 : 1;
      } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
    }
  } catch (e) { console.error((e as Error).message); process.exitCode = 2; }
}
