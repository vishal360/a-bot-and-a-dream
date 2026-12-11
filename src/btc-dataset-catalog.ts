/** Curated, read-only dataset evidence. Dataset selection never grants scoring authority. */
import { createHash } from 'node:crypto';
import { openSync, closeSync, fstatSync, lstatSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertSafePath } from './path-safety';

type DatasetFacts = {
  fromMs: number; toMs: number; gaps: number | null; digest: string;
  completeHours?: number; longestRunMinutes?: number; targetFromMs?: number; targetToMs?: number; outcome?: 'verified' | 'failed';
};
type Kind = 'screening' | 'execution-archive' | 'capture-probe';
type EvidenceAnchor = { path: string; sha256: string };
type Anchor = EvidenceAnchor & { title: string; source: string; kind: Kind; cadence: string; tapeAudit?: EvidenceAnchor };

export const BTC_DATASET_ANCHORS = [
  { path: 'verified-evidence/btc-roadmap/btc-5m-20260830-20261128-sealed-034918/manifest.json', sha256: 'c3b43f029b9bd683675db69165354330253761bc3a72830594dac0f2136e9f24',
    title: 'Lighter BTC historical candles', source: 'Lighter public candles API', kind: 'screening', cadence: '5 minutes' },
  { path: 'verified-evidence/independent-audit-archive-20261202-185809.json', sha256: '87c5da95cb2ea83340e7a1b36e2b6eaa035620094177fd480dd9bc5b54e6b598',
    title: 'BTC execution archive audit', source: 'Lighter public WebSocket tape', kind: 'execution-archive', cadence: 'Event-driven' },
  { path: 'verified-evidence/btc-archive-probes/2723710f-e98a-44f9-9a27-6fc0a6cd064c/status.json', sha256: 'f7b0a5e1d77ac49d909cb393b5565d2e5931b44fe7c8fea485e624359d257bcf',
    tapeAudit: { path: 'verified-evidence/btc-archive-probes/2723710f-e98a-44f9-9a27-6fc0a6cd064c/archive-audit.json', sha256: '2b7ececa1c222df3b22d62c1dd511752c3eb8eef2b8a79a14eae3f6d79251a52' },
    title: 'BTC disk replay smoke', source: 'Isolated Lighter public WebSocket recording', kind: 'capture-probe', cadence: 'Event-driven' },
  { path: 'verified-evidence/btc-archive-probes/3e2978df-10f9-4290-87f5-aff490c9deb3/status.json', sha256: '11c1128d1fd0fc048bdf78bbebee447e43b076cc0208251fd32b383848a32fb6',
    tapeAudit: { path: 'verified-evidence/btc-archive-probes/3e2978df-10f9-4290-87f5-aff490c9deb3/archive-audit.json', sha256: '27b61cf90f8296bcf53961ed1d63a38eb1e1f00933f6b7664bf0a58adfab258c' },
    title: 'BTC exact-hour probe', source: 'Isolated Lighter public WebSocket recording', kind: 'capture-probe', cadence: 'Event-driven' },
  { path: 'verified-evidence/btc-archive-probes/1babc9cf-9ed6-4994-937e-95202ecba838/status.json', sha256: 'f777a180c8aae02c0e67b0cb68c49901b51cb014b47efbc64f8ee0a51456eca6',
    tapeAudit: { path: 'verified-evidence/btc-archive-probes/1babc9cf-9ed6-4994-937e-95202ecba838/archive-audit.json', sha256: '784350b2fa7b60b5d3623414a3d6dea0c645ba01b6362920e9ca656e3a6ff13a' },
    title: 'BTC exact-hour continuity retry', source: 'Isolated Lighter public WebSocket recording', kind: 'capture-probe', cadence: 'Event-driven' },
  { path: 'verified-evidence/btc-archive-probes/fdc80627-4162-4bc0-9ff7-2dfd005a9f33/status.json', sha256: 'f992eae028185bb1ac4794cede0efd5470c667b8e19361faba0d2e5c179f7080',
    tapeAudit: { path: 'verified-evidence/btc-archive-probes/fdc80627-4162-4bc0-9ff7-2dfd005a9f33/archive-audit.json', sha256: 'b38a2e4e4e0501be5286892931c28c91f4acd91ddd1b8d65990ab19c3bd25f09' },
    title: 'BTC December 3 exact-hour retry', source: 'Isolated Lighter public WebSocket recording', kind: 'capture-probe', cadence: 'Event-driven' },
  { path: 'verified-evidence/btc-archive-probes/c361bbca-c31f-46b5-8551-db9d3c2acd2d/status.json', sha256: '446b9f3a1a2bb8caf4ea4ed6d2ca4c12c0761b26f5f318a79b756640e85a40af',
    tapeAudit: { path: 'verified-evidence/btc-archive-probes/c361bbca-c31f-46b5-8551-db9d3c2acd2d/archive-audit.json', sha256: '9363fb8e451f9d7e3c1efff219d1e86ec7887696af95325df61053d01bdb48b6' },
    title: 'BTC December 3 evening clock cutoff', source: 'Isolated Lighter public WebSocket recording', kind: 'capture-probe', cadence: 'Event-driven' },
  { path: 'verified-evidence/roadmap-operator-kit/azure-hour-ad59441a/status.json', sha256: '2a4495e9e293ad3713542054a9afb61af1e6cd3a7b96f142ca8f2f6067b926ec',
    tapeAudit: { path: 'verified-evidence/roadmap-operator-kit/azure-hour-ad59441a/archive-audit.json', sha256: '4d0238cb13f5e50046988cf74e57b82f778e59647ca0d1b342c5170f14dbd449' },
    title: 'BTC December 4 Azure exact-hour pass', source: 'Azure Lighter public WebSocket recording', kind: 'capture-probe', cadence: 'Event-driven' },
] as const satisfies readonly Anchor[];

const hex = /^[0-9a-f]{64}$/;
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const millis = (value: unknown): value is number => natural(value) && value <= 8.64e15;

function archiveFacts(body: any): DatasetFacts {
  const coverage = body?.coverage?.[0];
  if (body?.version !== 'archive-audit/v1' || body.coverage.length !== 1 || !coverage?.identity?.startsWith('BTC:1:')) throw new Error('Not a BTC archive audit');
  return { fromMs: body.span.observedFirstFrameMs, toMs: body.span.observedLastFrameMs, gaps: coverage.gaps.bookAndStats.count,
    completeHours: coverage.bars['1h'].bookAndStats.qualified, longestRunMinutes: coverage.bars['1m'].longestWithinOneRunBookAndStats.qualified, digest: body.reportSha256 };
}

function facts(kind: Kind, body: any, tapeAudit: unknown): DatasetFacts {
  let row: DatasetFacts;
  if (kind === 'screening') {
    if (body?.version !== 'lighter-candles-bundle/v1' || body.status !== 'sealed' || body.market?.marketId !== 1 ||
        body.market.symbol !== 'BTC' || body.allExpectedPresent !== true || body.counts?.missingBuckets !== 0) throw new Error('Not a sealed BTC candle bundle');
    row = { fromMs: body.range.fromMs, toMs: body.range.toMs, gaps: 0, digest: body.bundleSha256 };
  } else if (kind === 'execution-archive') {
    row = archiveFacts(body);
  } else {
    if (body?.schema !== 'algory-btc-archive-probe-v1' || !['verified', 'failed'].includes(body.state) || body.venueFundingVerified !== false ||
        body.executionEnabled !== false || body.automationAuthorized !== false || !body.replay) throw new Error('Not a finalized BTC capture probe');
    row = { ...archiveFacts(tapeAudit), outcome: body.state };
    if (body.replay.digest !== row.digest) throw new Error('Probe status and disk audit differ');
    if (body.targetStartMs !== null || body.targetEndMs !== null) {
      if (!millis(body.targetStartMs) || !millis(body.targetEndMs) || body.targetEndMs <= body.targetStartMs) throw new Error('Malformed probe target');
      row.targetFromMs = body.targetStartMs; row.targetToMs = body.targetEndMs;
    }
  }
  if (!millis(row.fromMs) || !millis(row.toMs) || row.toMs <= row.fromMs || (row.gaps !== null && !natural(row.gaps)) ||
      typeof row.digest !== 'string' || !hex.test(row.digest) || (kind !== 'screening' && (!natural(row.completeHours) || !natural(row.longestRunMinutes)))) {
    throw new Error('Malformed dataset evidence');
  }
  return row;
}

export function readPinnedBtcDatasetRecord(root: string, anchor: EvidenceAnchor) {
  const file = assertSafePath(join(root, anchor.path), root);
  if (!lstatSync(file).isFile()) throw new Error('Unsupported evidence file');
  const descriptor = openSync(file, 'r');
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Unsupported evidence file');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) { const n = readSync(descriptor, bytes, length, bytes.length - length, null); if (!n) break; length += n; }
    if (length !== stat.size) throw new Error('Evidence changed while reading');
    const body = bytes.subarray(0, length);
    if (createHash('sha256').update(body).digest('hex') !== anchor.sha256) throw new Error('Evidence digest differs from its trusted anchor');
    return JSON.parse(body.toString('utf8')) as unknown;
  } finally { closeSync(descriptor); }
}

export function readBtcDatasetCatalog(directory: string, anchors: readonly Anchor[] = BTC_DATASET_ANCHORS) {
  const root = resolve(directory);
  return { version: 1, entries: anchors.map(anchor => {
    const label = { title: anchor.title, source: anchor.source, kind: anchor.kind, cadence: anchor.cadence,
      venue: 'Lighter', symbol: 'BTC', marketId: 1, evidenceSha256: anchor.sha256, executionQualified: false } as const;
    try {
      return { ...label, status: 'verified-record' as const, facts: facts(anchor.kind, readPinnedBtcDatasetRecord(root, anchor),
        anchor.tapeAudit && readPinnedBtcDatasetRecord(root, anchor.tapeAudit)) };
    } catch (error) {
      return { ...label, status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' as const : 'invalid' as const, facts: null };
    }
  }) };
}
export type BtcDatasetCatalog = ReturnType<typeof readBtcDatasetCatalog>;
