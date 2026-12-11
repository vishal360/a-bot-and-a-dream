/** Project causal hourly BTC marks from the same verified connection used for depth. */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalRelativePath, MAX_CAPTURE_FILE_BYTES } from './archive-audit';
import { evaluatorDigest } from './btc-execution-evaluator';
import type { verifyBtcHoldoutArchive } from './btc-holdout-archive';
import { btcPriceAt } from './btc-valuation';
import { BTC_VENUE_MARK_HOUR_MS, BTC_VENUE_MARK_POLICY, validateBtcVenueMarkGrid, type BtcVenueMark, type BtcVenueMarkPoint } from './btc-venue-marks';
import type { ReplayCapture } from './lighter-evidence';
import { parseStats } from './lighter-stats';
import { strictJsonParse } from './paper-release-manifest';
import { assertSafePath } from './path-safety';

type Archive = ReturnType<typeof verifyBtcHoldoutArchive>;

function readCapture(root: string, member: Archive['members'][number]) {
  const { captureId, startedMs, endedMs, frames, fileSha256 } = member.raw;
  const path = assertSafePath(resolve(root, canonicalRelativePath(startedMs, captureId)), root);
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_CAPTURE_FILE_BYTES) throw new Error('Invalid BTC mark capture file');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset !== stat.size || createHash('sha256').update(bytes.subarray(0, offset)).digest('hex') !== fileSha256) {
      throw new Error('BTC mark capture differs from its verified archive member');
    }
    const data = strictJsonParse(bytes.subarray(0, offset)) as ReplayCapture;
    const manifest = data?.manifest;
    if (!manifest || manifest.id !== captureId || manifest.startedMs !== startedMs || manifest.endedMs !== endedMs ||
        manifest.frames !== frames || data.frames.length !== frames || !manifest.marketStats || manifest.markets.length !== 1 ||
        manifest.markets[0].market_id !== 1 || manifest.markets[0].symbol !== 'BTC') throw new Error('BTC mark capture identity disagrees with the archive');
    return data;
  } finally { closeSync(fd); }
}

/** Call with the continuity proof freshly rederived from the pinned index. Each file is hashed again at read time. */
export function projectBtcVenueMarks(archiveRoot: string, archive: Archive, maxAgeMs: number) {
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 5000) throw new Error('Invalid BTC venue mark age');
  const root = assertSafePath(resolve(archiveRoot));
  const { fromMs, toMs } = archive.continuity.window;
  const points: BtcVenueMarkPoint[] = [];
  let boundary = fromMs + BTC_VENUE_MARK_HOUR_MS;
  let latest: BtcVenueMark | null = null;
  let lastReceipt = -1;
  const emit = () => {
    points.push({ t: boundary, observation: btcPriceAt(latest, boundary, maxAgeMs) });
    boundary += BTC_VENUE_MARK_HOUR_MS;
  };
  for (const member of archive.members) {
    const { manifest, frames } = readCapture(root, member);
    for (const row of frames) {
      const receivedMs = row.clock.wall;
      if (receivedMs < lastReceipt) throw new Error('BTC mark archive receipt clock regressed');
      lastReceipt = receivedMs;
      if (receivedMs < fromMs) continue;
      if (receivedMs >= toMs) break;
      const frame = JSON.parse(row.raw);
      if (frame.type !== 'subscribed/market_stats' && frame.type !== 'update/market_stats') continue;
      while (boundary < receivedMs) emit();
      const mark = parseStats(frame, manifest.markets[0], row.clock, manifest.staleMs);
      latest = { receivedMs, publicationMs: mark.publicationTimeMs, price: frame.market_stats.mark_price,
        captureId: member.raw.captureId, fileSha256: member.raw.fileSha256, frame: row.sequence };
    }
  }
  while (boundary <= toMs) emit();
  const grid = validateBtcVenueMarkGrid({ policy: BTC_VENUE_MARK_POLICY, points }, { fromMs, toMs }, maxAgeMs);
  const body = { schema: 'algory-btc-venue-mark-projection-v1', archiveSha256: archive.sha256,
    indexSha256: archive.continuity.indexSha256, window: { fromMs, toMs }, maxAgeMs, grid };
  return { ...body, sha256: evaluatorDigest(body) };
}
