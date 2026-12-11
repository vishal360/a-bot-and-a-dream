/** Reproduce the local Windows witness for missing historical Lighter references. */
import { join } from 'node:path';
import { canonicalJson, canonicalRelativePath, extractBtcArchiveDepth, MAX_CAPTURE_FILE_BYTES, MAX_SIDECAR_BYTES } from '../src/archive-audit';
import { writeFlushedFile } from '../src/backup-verification';
import { assessBtcArchiveExitEvidence } from '../src/btc-archive-exit-evidence';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { readPinnedIocArtifact } from './lighter-ioc-audit-math';

type Sources = { developmentOnly: boolean; sourceIndexSha256: string; selectionIndexSha256: string; fileCount: number;
  files: { file: string; fileSha256: string; sidecarSha256: string }[] };
type Pair = { entryMs: number; exitMs: number; exit: { reason: string } | null };
type Weekly = { schema: string; authority: { developmentOnly: boolean; strategyScored: boolean; actualFillsObserved: boolean };
  policies: Record<string, { scenarios: { delayMs: number; pairs: Pair[] }[] }> };

// The December 1 case was independently replayed with Tardis.
const EXITS = [1795901100000, 1796045400000, 1796409900000];

export function verifyBtcArchiveExitEvidence(root: string, selectionPin: string, reportPath: string, reportPin: string) {
  root = assertSafePath(root);
  const source = strictJsonParse(readPinnedIocArtifact(join(root, 'selection.json'), selectionPin, 256 * 1024)) as Sources;
  if (source.developmentOnly !== true || !/^[a-f0-9]{64}$/.test(source.sourceIndexSha256) || !Array.isArray(source.files) ||
      source.fileCount !== source.files.length || source.fileCount < 1 || source.fileCount > 256) throw new Error('Invalid BTC archive selection');
  const index = readPinnedIocArtifact(join(root, 'index.jsonl'), source.selectionIndexSha256, 256 * 1024);
  const files = new Map(source.files.map(row => [row.file, row]));
  const lines = index.toString('utf8').split(/\r?\n/).filter(line => line.length > 0);
  if (lines.length !== files.size || lines.length !== source.fileCount) throw new Error('BTC selection and index inventory differ');
  for (const line of lines) {
    const row = strictJsonParse(Buffer.from(line)) as { captureId: string; startedMs: number; fileSha256: string };
    const file = canonicalRelativePath(row.startedMs, row.captureId).replaceAll('\\', '/');
    const expected = files.get(file);
    if (!expected || !files.delete(file) || row.fileSha256 !== expected.fileSha256) throw new Error('BTC selection does not bind the canonical capture');
    const path = assertSafePath(join(root, file), root);
    readPinnedIocArtifact(path, expected.fileSha256, MAX_CAPTURE_FILE_BYTES);
    readPinnedIocArtifact(`${path}.manifest.json`, expected.sidecarSha256, MAX_SIDECAR_BYTES);
  }
  const weekly = strictJsonParse(readPinnedIocArtifact(reportPath, reportPin, 16 * 1024 * 1024)) as Weekly;
  if (weekly.schema !== 'algory-lighter-book-ioc-feasibility-v1' || weekly.authority?.developmentOnly !== true ||
      weekly.authority.strategyScored !== false || weekly.authority.actualFillsObserved !== false) throw new Error('Expected pinned development IOC report');
  const origins = EXITS.map(exitMs => {
    const affected = Object.entries(weekly.policies).flatMap(([policy, data]) => data.scenarios.filter(s => s.delayMs === 700)
      .flatMap(s => s.pairs.filter(pair => pair.exitMs === exitMs && pair.exit?.reason === 'missing-reference').map(pair => ({ policy, pair }))));
    if (!affected.length || affected.some(row => row.pair.entryMs !== exitMs - 1_800_000)) throw new Error('Reported unresolved exit does not match the frozen case');
    return { entryMs: affected[0].pair.entryMs, exitMs, policies: affected.map(row => row.policy).sort() };
  });
  const results = origins.map(caseRow => {
    const projection = extractBtcArchiveDepth(root, { fromMs: caseRow.entryMs - 1500, toMs: caseRow.exitMs + 2500,
      priceDecimals: 1, sizeDecimals: 5, levels: 5, maxObservations: 100_000 });
    return { ...caseRow, archiveAuditSha256: projection.archiveAuditSha256, depthSha256: projection.sha256,
      projectedObservations: projection.observations.length, ...assessBtcArchiveExitEvidence(projection, caseRow.entryMs, caseRow.exitMs) };
  });
  return { schema: 'algory-btc-local-exit-evidence-v2', sourceIndexSha256: source.sourceIndexSha256,
    selectionIndexSha256: source.selectionIndexSha256, selectionSha256: selectionPin, weeklyReportSha256: reportPin,
    captureCount: source.fileCount, results, developmentOnly: true, modeledFillsAdded: 0, ordersAuthorized: false } as const;
}

if (import.meta.main) {
  const [root, selectionPin, reportPath, reportPin, output, ...extra] = Bun.argv.slice(2);
  try {
    if (!root || !selectionPin || !reportPath || !reportPin || !output || extra.length) {
      throw new Error('Usage: bun scripts/verify-btc-archive-exit-evidence.ts <archive-selection> <selection-sha256> <weekly-report> <report-sha256> <new-output>');
    }
    const report = verifyBtcArchiveExitEvidence(root, selectionPin, reportPath, reportPin), bytes = `${canonicalJson(report, 2)}\n`;
    writeFlushedFile(assertSafePath(output), bytes);
    console.log(JSON.stringify({ sha256: sha256Hex(bytes), results: report.results.map(({ exitMs, verdict }) => ({ exitMs, verdict })) }));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
