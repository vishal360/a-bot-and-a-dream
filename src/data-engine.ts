/** Durable data engine (docs/DATA_ENGINE.md).
 *
 *  The live feed records bounded captures into a small evidence ring (4 captures,
 *  2000 frames each) and evicts everything older forever: before this engine,
 *  recorded market depth was lost as soon as four captures rolled. The engine
 *  continuously exports terminal captures ('closed' | 'limited' | 'interrupted')
 *  into data/archive/<UTC-day>/<startedMs>-<captureId>.json — the exact
 *  ReplayCapture JSON the replay engine and research pipeline already consume —
 *  keeps an append-only JSONL index, and prunes the archive under operator
 *  retention limits (keepDays / keepBytes).
 *
 *  Integrity and honesty: the engine verifies the archive round-trip by
 *  recomputing the capture checksum before writing and records the value in the
 *  index; SEMANTIC validation (frame order, book replay) happens at replay time
 *  in replayCapture — the archive never vouches for edge content, only for
 *  "these are the bytes the recorder saw". Failures are audited and surfaced in
 *  status(); the engine never blocks or touches the feed's recording path. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertSafePath, atomicWrite, createManifest, digestFile, verifyBackup, verifiedIndependentCopy, writeFlushedFile, writeManifest, type IndependentCopyVerifier } from './backup-verification';
import { LighterEvidence } from './lighter-evidence';
import type { Store } from './store';

export type DataEngineOptions = {
  root?: string; keepDays?: number; keepBytes?: number; pollMs?: number; independentCopyVerifier?: IndependentCopyVerifier;
  /** Parse the index at construction but hash archive files later, in bounded batches after start().
   *  Pending records are treated as archived (never re-exported) and are never eligible for deletion. */
  deferIndexVerification?: boolean;
};
export type ArchiveRecord = {
  captureId: string; file: string; sha256: string; fileSha256?: string; integrity?: string; markets: string[]; startedMs: number;
  endedMs: number | null; state: string; frames: number; sourceBytes: number; archiveBytes: number; archivedAt: string;
};

const indexName = 'index.jsonl';
const blockedReportStepBytes = 1024 * 1024 * 1024;
const verifyBatchBytes = 64 * 1024 * 1024;
const verifyBatchRecords = 25;

type PendingIndexLine = { line: string; record: ArchiveRecord };

export class DataEngine {
  private root: string;
  private keepDays: number;
  private keepBytes: number;
  private pollMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private index = new Map<string, ArchiveRecord>();
  private refusedIndexLines: string[] = [];
  private refusedCaptureIds = new Set<string>();
  /** Index lines parsed but not yet hashed (deferIndexVerification). Kept in persistIndex. */
  private pendingIndex: PendingIndexLine[] = [];
  private pendingCaptureIds = new Map<string, number>();
  private verifiedIndexLines = 0;
  private verifyTimer: ReturnType<typeof setTimeout> | null = null;
  private failures: string[] = [];
  private lastArchivedAt: string | null = null;
  private busy = false;
  private retentionBlocked = false;
  private diskPressure = false;
  /** Local byte total at the last "retention blocked" audit; null while not blocked. */
  private blockedReportedBytes: number | null = null;

  constructor(private store: Store, private evidence: LighterEvidence, private options: DataEngineOptions = {}) {
    this.root = resolve(options.root ?? 'data/archive');
    this.keepDays = options.keepDays ?? 30;
    this.keepBytes = options.keepBytes ?? 2 * 1024 * 1024 * 1024;
    this.pollMs = options.pollMs ?? 10000;
    if (!Number.isInteger(this.keepDays) || this.keepDays < 1) throw new Error('Invalid archive keepDays');
    if (!Number.isSafeInteger(this.keepBytes) || this.keepBytes < 4096) throw new Error('Invalid archive keepBytes');
    if (!Number.isInteger(this.pollMs) || this.pollMs < 250) throw new Error('Invalid archive pollMs');
    assertSafePath(this.root);
    mkdirSync(this.root, { recursive: true });
    this.loadIndex();
  }

  private indexFile() { return join(this.root, indexName); }

  private loadIndex() {
    this.index.clear();
    this.refusedIndexLines = [];
    this.refusedCaptureIds.clear();
    this.pendingIndex = [];
    this.pendingCaptureIds.clear();
    this.verifiedIndexLines = 0;
    assertSafePath(this.indexFile(), this.root);
    if (!existsSync(this.indexFile())) return;
    for (const line of readFileSync(this.indexFile(), 'utf8').split(/\r?\n/).filter(Boolean)) {
      let captureId: string | undefined;
      try {
        const record = JSON.parse(line) as ArchiveRecord;
        if (!record || typeof record.captureId !== 'string' || typeof record.file !== 'string' || typeof record.sha256 !== 'string') throw new Error('bad record');
        captureId = record.captureId;
        assertSafePath(record.file, this.root);
        if (this.options.deferIndexVerification) {
          this.pendingIndex.push({ line, record });
          this.pendingCaptureIds.set(captureId, (this.pendingCaptureIds.get(captureId) ?? 0) + 1);
          continue;
        }
        this.verifyIndexRecord(record);
      } catch {
        this.refuseIndexLine(line, captureId);
      }
    }
  }

  /** Full integrity check of one indexed archive file; throws on any mismatch. */
  private verifyIndexRecord(record: ArchiveRecord) {
    const verified = verifyBackup(record.file);
    if (verified.kind !== 'archive' || record.archiveBytes !== verified.bytes || record.fileSha256 !== verified.sha256) throw new Error('archive index integrity mismatch');
    this.index.set(record.captureId, record);
    this.verifiedIndexLines++;
  }

  private refuseIndexLine(line: string, captureId: string | undefined) {
    this.refusedIndexLines.push(line);
    if (captureId !== undefined) this.refusedCaptureIds.add(captureId);
    this.failures.push('index line unreadable and skipped');
  }

  /** Verifies a bounded batch of pending index lines, then yields before the next batch. */
  private verifyPendingBatch() {
    this.verifyTimer = null;
    let bytes = 0;
    try {
      for (let n = 0; n < verifyBatchRecords && bytes < verifyBatchBytes && this.pendingIndex.length; n++) {
        const { line, record } = this.pendingIndex.shift()!;
        const left = (this.pendingCaptureIds.get(record.captureId) ?? 1) - 1;
        if (left > 0) this.pendingCaptureIds.set(record.captureId, left); else this.pendingCaptureIds.delete(record.captureId);
        bytes += Number.isSafeInteger(record.archiveBytes) && record.archiveBytes > 0 ? record.archiveBytes : 0;
        try {
          assertSafePath(record.file, this.root);
          this.verifyIndexRecord(record);
        } catch {
          this.refuseIndexLine(line, record.captureId);
        }
      }
      this.report();
    } finally { this.scheduleIndexVerification(); }
  }

  private scheduleIndexVerification() {
    if (!this.timer || this.verifyTimer || !this.pendingIndex.length) return;
    this.verifyTimer = setTimeout(() => this.verifyPendingBatch(), 0);
  }

  private persistIndex() {
    assertSafePath(this.indexFile(), this.root);
    const lines = [...this.index.values()].map(record => JSON.stringify(record));
    atomicWrite(this.indexFile(), [...lines, ...this.pendingIndex.map(pending => pending.line), ...this.refusedIndexLines].join('\n') + '\n');
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try { this.tick(); } catch (error) { this.fail(`tick failed: ${(error as Error).message}`); }
    }, this.pollMs);
    this.scheduleIndexVerification();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = null;
  }

  /** One archive cycle: export every unarchived terminal capture, then enforce retention.
   *  Retention waits until every indexed record has been verified. */
  tick(): { archived: string[]; pruned: string[] } {
    if (this.busy) return { archived: [], pruned: [] };
    this.busy = true;
    try {
      const archived = this.archiveNew();
      const pruned = this.pendingIndex.length ? [] : this.enforceRetention();
      if (archived.length) this.lastArchivedAt = new Date().toISOString();
      return { archived, pruned };
    } finally { this.busy = false; }
  }

  private archiveNew(): string[] {
    const archived: string[] = [];
    for (const manifest of this.evidence.list()) {
      if (manifest.state === 'capturing' || this.index.has(manifest.id) || this.pendingCaptureIds.has(manifest.id) || this.refusedCaptureIds.has(manifest.id)) continue;
      try {
        const capture = this.evidence.export(manifest.id);
        const recompute = new Bun.CryptoHasher('sha256').update(JSON.stringify({ manifest: capture.manifest, frames: capture.frames })).digest('hex');
        if (recompute !== capture.sha256) throw new Error(`round-trip checksum mismatch (${recompute.slice(0, 12)} vs ${capture.sha256.slice(0, 12)})`);
        const day = new Date(capture.manifest.startedMs).toISOString().slice(0, 10);
        const file = join(this.root, day, `${capture.manifest.startedMs}-${capture.manifest.id.replace(/[^A-Za-z0-9-]/g, '-')}.json`);
        assertSafePath(file, this.root);
        mkdirSync(dirname(file), { recursive: true });
        const bytes = Buffer.from(JSON.stringify(capture), 'utf8');
        const expectedFileSha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
        const sidecar = `${file}.manifest.json`;
        if (!existsSync(file)) {
          if (existsSync(sidecar)) throw new Error('unpaired archive manifest retained; refusing overwrite');
          const tmp = `${file}.${crypto.randomUUID()}.tmp`;
          assertSafePath(tmp, this.root);
          try {
            writeFlushedFile(tmp, bytes);
            if (digestFile(tmp).sha256 !== expectedFileSha256) throw new Error('archive readback mismatch');
            if (existsSync(file)) throw new Error('archive destination appeared during publication');
            renameSync(tmp, file);
          } finally { if (existsSync(tmp)) rmSync(tmp); }
        }
        const sealed = existsSync(sidecar);
        const integrityManifest = sealed ? verifyBackup(file) : createManifest(file, 'archive');
        if (integrityManifest.kind !== 'archive' || integrityManifest.sha256 !== expectedFileSha256) {
          throw new Error('archive differs from recorded capture; refusing overwrite');
        }
        if (!sealed) writeManifest(file, integrityManifest);
        const record: ArchiveRecord = {
          captureId: capture.manifest.id, file, sha256: capture.sha256, fileSha256: expectedFileSha256, integrity: 'ok',
          markets: capture.manifest.markets.map(m => m.symbol), startedMs: capture.manifest.startedMs,
          endedMs: capture.manifest.endedMs, state: capture.manifest.state, frames: capture.manifest.frames,
          sourceBytes: capture.manifest.bytes, archiveBytes: bytes.byteLength, archivedAt: integrityManifest.createdAt,
        };
        this.index.set(record.captureId, record);
        try { this.persistIndex(); }
        catch (error) { this.index.delete(record.captureId); throw error; }
        this.store.audit('DATA_ARCHIVE_CAPTURE', `${record.captureId}: ${record.frames} frames, ${record.markets.join('/')} -> ${record.file}`);
        archived.push(record.captureId);
      } catch (error) {
        this.fail(`archive ${manifest.id}: ${(error as Error).message}`);
      }
    }
    return archived;
  }

  private enforceRetention(): string[] {
    const pruned: string[] = [];
    this.retentionBlocked = false;
    const cutoff = Date.now() - this.keepDays * 86400000;
    let total = 0;
    for (const record of this.index.values()) total += record.archiveBytes;
    if (!this.options.independentCopyVerifier) {
      // No verifier means nothing can ever be deleted, so retention decides from the
      // index alone and never reads (or hashes) archive files.
      let eligible = false;
      for (const record of this.index.values()) if (record.startedMs < cutoff || total > this.keepBytes) { eligible = true; break; }
      this.retentionBlocked = eligible;
      this.diskPressure = total > this.keepBytes;
      this.reportRetentionBlocked(total);
      return pruned;
    }
    for (const record of [...this.index.values()].sort((a, b) => a.startedMs - b.startedMs)) {
      if (record.startedMs >= cutoff && total <= this.keepBytes) break;
      if (record.startedMs < cutoff || total > this.keepBytes) {
        try {
          assertSafePath(record.file, this.root);
          const manifest = verifyBackup(record.file);
          const receipt = verifiedIndependentCopy(record.file, manifest, this.options.independentCopyVerifier);
          if (!receipt) { this.retentionBlocked = true; continue; }
          this.store.audit('DATA_ARCHIVE_RETENTION_RECEIPT', JSON.stringify(receipt));
          if (existsSync(record.file)) rmSync(record.file);
          rmSync(`${record.file}.manifest.json`);
          total -= record.archiveBytes;
          this.index.delete(record.captureId);
          pruned.push(record.captureId);
        } catch (error) {
          this.retentionBlocked = true;
          this.fail(`prune ${record.captureId}: ${(error as Error).message}`);
        }
      }
    }
    this.diskPressure = total > this.keepBytes;
    this.reportRetentionBlocked(total);
    if (pruned.length) this.persistIndex();
    return pruned;
  }

  /** Audits "retention blocked" on entry into the blocked state, or when the blocked
   *  byte total moved by at least 1 GiB since the last report; not on every tick. */
  private reportRetentionBlocked(total: number) {
    if (!this.retentionBlocked) { this.blockedReportedBytes = null; return; }
    if (this.blockedReportedBytes !== null && Math.abs(total - this.blockedReportedBytes) < blockedReportStepBytes) return;
    this.blockedReportedBytes = total;
    this.fail(`retention blocked: no verified independent copy; local bytes=${total}, cap=${this.keepBytes}`);
  }

  private report() { while (this.failures.length > 10) this.failures.shift(); }
  private fail(message: string) {
    this.failures.push(message);
    this.report();
    this.store.audit('DATA_ARCHIVE_FAILURE', message);
  }

  status() {
    let bytesOnDisk = 0;
    for (const record of this.index.values()) bytesOnDisk += record.archiveBytes;
    return {
      retentionBlocked: this.retentionBlocked, diskPressure: this.diskPressure, remoteVerified: false, encryption: 'not-implemented',
      root: this.root, captures: this.index.size, bytesOnDisk, keepDays: this.keepDays, keepBytes: this.keepBytes,
      lastArchivedAt: this.lastArchivedAt, failures: this.failures.slice(-5),
      indexVerification: { pending: this.pendingIndex.length, verified: this.verifiedIndexLines, refused: this.refusedIndexLines.length },
      ring: this.evidence.list().map(m => ({ id: m.id, state: m.state, frames: m.frames, markets: m.markets.map(x => x.symbol) })),
    };
  }
}
