/** Derive holdout capture references from a pinned index and verified continuous replay. */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalJson, MAX_INDEX_BYTES, parseRollId } from './archive-audit';
import { verifyBtcArchiveContinuity } from './btc-archive-continuity';
import { assertSafePath } from './path-safety';
import { HOLDOUT_CAPTURE_ID, HOLDOUT_LIMITS, HOLDOUT_VENUE, type HoldoutCapture } from './research-holdouts';
import { sha256Hex } from './research-trials';

type IndexRow = { captureId: string; fileSha256: string; startedMs: number; endedMs: number; frames: number };
const hex = /^[a-f0-9]{64}$/;

function readPinnedIndex(root: string, expectedSha256: string) {
  const path = assertSafePath(resolve(root, 'index.jsonl'), root);
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_INDEX_BYTES) throw new Error('BTC archive index must be a bounded ordinary file');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    for (let read = 0; offset < bytes.length; offset += read) {
      read = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (read === 0) break;
    }
    const content = bytes.subarray(0, offset);
    if (offset !== stat.size || sha256Hex(content) !== expectedSha256) throw new Error('BTC archive index differs from its pinned digest');
    return content.toString('utf8');
  } finally { closeSync(fd); }
}

export function verifyBtcHoldoutArchive(root: string, window: { fromMs: number; toMs: number }, expectedIndexSha256: string) {
  const directory = assertSafePath(resolve(root));
  const continuity = verifyBtcArchiveContinuity(directory, window, expectedIndexSha256);
  if (!continuity.continuous || !continuity.segmentId || !HOLDOUT_CAPTURE_ID.test(continuity.segmentId) ||
      parseRollId(continuity.segmentId).roll !== 0) throw new Error('BTC holdout requires one continuous qualified archive connection');
  const byId = new Map<string, IndexRow>();
  const index = readPinnedIndex(directory, expectedIndexSha256);
  for (const line of index.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as Partial<IndexRow> | null;
    if (!row || typeof row.captureId !== 'string') throw new Error('Malformed BTC archive index row');
    if (parseRollId(row.captureId).epoch !== continuity.segmentId) continue;
    if (!HOLDOUT_CAPTURE_ID.test(row.captureId) || !hex.test(row.fileSha256 ?? '') ||
        !Number.isSafeInteger(row.startedMs) || !Number.isSafeInteger(row.endedMs) || row.endedMs! < row.startedMs! ||
        !Number.isSafeInteger(row.frames) || row.frames! < 1) throw new Error('Malformed BTC archive connection member');
    const member = { captureId: row.captureId, fileSha256: row.fileSha256!, startedMs: row.startedMs!, endedMs: row.endedMs!, frames: row.frames! };
    const prior = byId.get(member.captureId);
    if (prior && canonicalJson(prior) !== canonicalJson(member)) throw new Error('Conflicting BTC archive connection member');
    byId.set(member.captureId, member);
  }
  const ordered = [...byId.values()].sort((a, b) => parseRollId(a.captureId).roll - parseRollId(b.captureId).roll);
  if (!ordered.length || ordered.some((member, i) => parseRollId(member.captureId).roll !== i ||
      (i > 0 && ordered[i - 1].endedMs !== member.startedMs))) throw new Error('BTC archive connection members do not form one touching roll chain');
  const members = ordered.flatMap(raw => {
    const startedMs = Math.max(window.fromMs, raw.startedMs), endedMs = Math.min(window.toMs, raw.endedMs);
    if (startedMs >= endedMs) return [];
    const capture: HoldoutCapture = { captureId: raw.captureId, sha256: raw.fileSha256, frames: raw.frames,
      startedMs, endedMs, marketId: HOLDOUT_VENUE.marketId, symbol: HOLDOUT_VENUE.symbol, source: HOLDOUT_VENUE.streamSource };
    return [{ raw, capture }];
  });
  if (!members.length || members.length > HOLDOUT_LIMITS.captures || members[0].capture.startedMs !== window.fromMs ||
      members.at(-1)!.capture.endedMs !== window.toMs) throw new Error('BTC archive members do not cover the frozen window within the registry limit');
  const body = { schema: 'algory-btc-holdout-archive-v1', continuity, members };
  return { ...body, sha256: sha256Hex(canonicalJson(body)) };
}
