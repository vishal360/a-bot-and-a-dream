/** Reproduce the persisted public BTC probe from disk without opening feed.sqlite. */
import { lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { canonicalJson } from '../src/archive-audit';
import { auditBtcProbeArchive } from '../src/btc-archive-continuity';
import { assertSafePath } from '../src/path-safety';

const hex = /^[a-f0-9]{64}$/;
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const USAGE = 'Usage: bun scripts/inspect-btc-archive-probe.ts <run-directory> [--expect-status-sha256 <hex>]';

export function inspectBtcArchiveProbe(directory: string, expectedStatusSha256?: string) {
  const root = assertSafePath(resolve(directory));
  function read(name: string, limit: number) {
    const file = assertSafePath(join(root, name), root), stat = lstatSync(file);
    if (!stat.isFile() || stat.size > limit) throw new Error(`Invalid or oversized ${name}`);
    const bytes = readFileSync(file);
    if (bytes.length !== stat.size) throw new Error(`${name} changed during read`);
    return bytes;
  }
  const statusBytes = read('status.json', 64 * 1024), statusSha256 = sha256(statusBytes);
  if (expectedStatusSha256 !== undefined && (!hex.test(expectedStatusSha256) || expectedStatusSha256 !== statusSha256)) {
    throw new Error('Probe status digest does not match its independent anchor');
  }
  const status = JSON.parse(statusBytes.toString('utf8'));
  if (status?.schema !== 'algory-btc-archive-probe-v1' || !['verified', 'failed'].includes(status.state) ||
      status.automationAuthorized !== false || status.executionEnabled !== false || status.venueFundingVerified !== false ||
      !status.replay || !hex.test(status.replay.digest) || !Number.isSafeInteger(status.counts?.accepted) || status.counts.accepted < 0 ||
      !status.metadata || !hex.test(status.metadata.sha256)) throw new Error('No finalized BTC probe with replay evidence');
  const metadata = read('metadata.json', 4 * 1024 * 1024);
  if (metadata.length !== status.metadata.bytes || sha256(metadata) !== status.metadata.sha256) throw new Error('Probe metadata digest does not match');
  if ((status.targetStartMs === null) !== (status.targetEndMs === null)) throw new Error('Incomplete probe target window');
  const coverageWindow = status.targetStartMs === null ? undefined : { fromMs: status.targetStartMs, toMs: status.targetEndMs };
  const retained = read('archive-audit.json', 32 * 1024 * 1024);
  const { audit: fresh, continuity } = auditBtcProbeArchive(join(root, 'archive'), coverageWindow);
  const regenerated = `${canonicalJson(fresh, 2)}\n`;
  if (fresh.reportSha256 !== status.replay.digest || !retained.equals(Buffer.from(regenerated, 'utf8'))) throw new Error('Archive replay does not reproduce the retained audit');
  if (continuity && (status.replay.continuitySha256 !== continuity.sha256 ||
      !read('archive-continuity.json', 256 * 1024).equals(Buffer.from(`${canonicalJson(continuity, 2)}\n`)) ||
      (status.state === 'verified' && !continuity.continuous))) throw new Error('Archive continuity does not reproduce the retained extended proof');
  if (!continuity && status.replay.continuitySha256 !== undefined) throw new Error('Unexpected extended continuity digest');
  const coverage = (fresh.coverage as { coverageWindow?: { coveredByOneQualifiedRun: boolean } }[])[0];
  if (status.state === 'verified' && (!Array.isArray(status.errors) || status.errors.length !== 0 || status.counts.recordingFailures !== 0 ||
      (coverageWindow && !continuity && coverage?.coverageWindow?.coveredByOneQualifiedRun !== true))) {
    throw new Error('Passed probe status disagrees with its disk coverage or failure evidence');
  }
  const captures = fresh.captures as { truncated: boolean; entries: { frames: number }[] };
  const archivedFrames = captures.entries.reduce((n, capture) => n + capture.frames, 0);
  const frameCountMatches = !captures.truncated && archivedFrames === status.replay.archivedFrames && archivedFrames === status.counts.accepted;
  return { statusSha256, anchoredStatus: expectedStatusSha256 !== undefined, auditSha256: fresh.reportSha256, auditBytesSha256: sha256(retained),
    replayVerified: true, recordedState: status.state, archivedFrames, acceptedFrames: status.counts.accepted, frameCountMatches,
    coverageWindow, ...(continuity ? { continuitySha256: continuity.sha256, continuous: continuity.continuous } : {}),
    venueFundingVerified: false, executionEnabled: false, automationAuthorized: false } as const;
}

if (import.meta.main) {
  try {
    const args = Bun.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') console.log(USAGE);
    else {
      if ((args.length !== 1 && args.length !== 3) || args[0].startsWith('--') || (args.length === 3 && args[1] !== '--expect-status-sha256')) throw new Error(USAGE);
      const report = inspectBtcArchiveProbe(args[0], args[2]);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.frameCountMatches && report.recordedState === 'verified' ? 0 : 1;
    }
  } catch (e) { console.error((e as Error).message); process.exitCode = 2; }
}
