/** Offline recheck of the retained BTC public-pool funding comparison. */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lighterHosts } from '../src/lighter';
import { assertSafePath } from '../src/path-safety';
import { compareFundingEvidence, positionFundingRows, publicFundingRows } from './lighter-funding-evidence';

const hex = /^[a-f0-9]{64}$/;
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const required = ['official-funding.md', 'official-fundings.md', 'official-positionfunding.md', 'official-publicpoolsmetadata.md',
  'official-trades.md', 'official-timestamps.md', 'metadata.json', 'pools.json', 'account.json', 'position-funding-0.json', 'history-BTC.json', 'recent-trades.json'];
const gates = ['eligibilityVerified', 'boundaryOrderingVerified', 'publicUnitsContractVerified', 'roundingVerified', 'finalityVerified',
  'overnightMarksVerified', 'automationAuthorized', 'executionEnabled'] as const;
const USAGE = 'Usage: bun scripts/inspect-lighter-funding-evidence.ts <BTC-only bundle-directory> [--expect-report-sha256 <hex>]';

export function inspectLighterFundingEvidence(directory: string, expectedReportSha256?: string) {
  const root = assertSafePath(resolve(directory));
  const read = (name: string) => {
    const path = assertSafePath(join(root, name), root), stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error(`Invalid or oversized funding evidence ${name}`);
    const data = readFileSync(path);
    if (data.length !== stat.size) throw new Error(`Funding evidence changed during read: ${name}`);
    return data;
  };
  const reportBytes = read('report.json'), reportSha256 = sha256(reportBytes);
  if (expectedReportSha256 !== undefined && (!hex.test(expectedReportSha256) || expectedReportSha256 !== reportSha256)) throw new Error('Funding report digest differs from the independent anchor');
  const decode = (data: Uint8Array) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  const report = decode(reportBytes);
  if (report?.version !== 1 || report.source !== 'public Lighter protocol-pool corroboration' || report.complete !== true || report.error !== null ||
      !isDeepStrictEqual(report.markets, [{ symbol: 'BTC', marketId: 1 }]) || gates.some(key => report[key] !== false) ||
      !Array.isArray(report.artifacts) || report.artifacts.length < required.length || report.artifacts.length > required.length + 1) {
    throw new Error('Expected a completed BTC-only public-pool funding bundle with all authority flags disabled');
  }
  const artifacts = new Map<string, { source: string; data: Uint8Array }>();
  for (const artifact of report.artifacts) {
    const name = artifact?.file;
    if ((!required.includes(name) && name !== 'position-funding-1.json') || artifacts.has(name) || artifact.status !== 200 ||
        typeof artifact.source !== 'string' || !hex.test(artifact.sha256) || !Number.isSafeInteger(artifact.bytes)) throw new Error('Invalid or duplicate funding artifact entry');
    const data = read(name);
    if (data.length !== artifact.bytes || sha256(data) !== artifact.sha256) throw new Error(`Funding evidence digest mismatch: ${name}`);
    artifacts.set(name, { source: artifact.source, data });
  }
  if (required.some(name => !artifacts.has(name))) throw new Error('Required public funding evidence is missing');
  const json = (name: string) => decode(artifacts.get(name)!.data);
  const markets = json('metadata.json').order_book_details;
  if (!Array.isArray(markets) || markets.filter(m => m.market_id === 1 && m.symbol === 'BTC' && m.market_type === 'perp' && m.status === 'active').length !== 1) {
    throw new Error('Retained metadata does not identify active BTC perpetual market 1');
  }
  const pool = json('pools.json').public_pools?.[0];
  if (!Number.isSafeInteger(pool?.account_index) || pool.account_index < 0 || !isDeepStrictEqual(report.pool, { accountIndex: pool.account_index, name: pool.name, accountType: pool.account_type })) {
    throw new Error('Public pool identity differs from the retained discovery response');
  }
  const trades = json('recent-trades.json');
  if (trades?.code !== 200 || !Array.isArray(trades.trades) || trades.trades.length > 100 ||
      trades.trades.length !== report.recentTradeRows || !!trades.next_cursor !== report.tradesTruncated ||
      trades.trades.some((row: { ask_account_id?: unknown; bid_account_id?: unknown } | null) =>
        row?.ask_account_id !== pool.account_index && row?.bid_account_id !== pool.account_index)) {
    throw new Error('Retained trade page does not match the selected public pool and pagination status');
  }
  const historyArtifact = artifacts.get('history-BTC.json')!;
  const historySource = new URL(historyArtifact.source);
  if (historySource.origin !== lighterHosts.mainnet || historySource.pathname !== '/api/v1/fundings' ||
      historySource.searchParams.get('market_id') !== '1' || historySource.searchParams.get('resolution') !== '1h') throw new Error('Invalid public BTC history source');
  let previousCursor = '', bounds: { from: number; to: number } | undefined;
  const ids = new Set<number>(), hours = new Set<number>();
  const rows = [...artifacts.keys()].filter(name => /^position-funding-\d\.json$/.test(name)).sort().flatMap(name => {
    const source = new URL(artifacts.get(name)!.source), query = source.searchParams;
    const from = Number(query.get('start_timestamp')), to = Number(query.get('end_timestamp'));
    if (source.origin !== lighterHosts.mainnet || source.pathname !== '/api/v1/positionFunding' || query.get('account_index') !== String(pool.account_index) ||
        query.get('market_ids') !== '1' || (query.get('cursor') ?? '') !== previousCursor || (name === 'position-funding-1.json' && !previousCursor) ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from % 3600 || to - from !== 86400 ||
        (bounds && (bounds.from !== from || bounds.to !== to))) throw new Error('Position funding request does not match the pinned pool/window/cursor');
    bounds = { from, to };
    const body = json(name), page = positionFundingRows(body, [1]);
    if (body.next_cursor && body.next_cursor === previousCursor) throw new Error('Repeated funding cursor');
    previousCursor = body.next_cursor ?? '';
    for (const row of page) {
      if (row.timestamp < from || row.timestamp > to || ids.has(row.funding_id) || hours.has(row.timestamp)) throw new Error('Overlapping or out-of-window funding evidence');
      ids.add(row.funding_id); hours.add(row.timestamp);
    }
    return page;
  });
  const comparisons = compareFundingEvidence(rows, new Map([[1, publicFundingRows(decode(historyArtifact.data))]]));
  if (!rows.length || rows.length !== report.positionFundingRows || !!previousCursor !== report.fundingPaginationTruncated ||
      !isDeepStrictEqual(comparisons, report.comparisons)) throw new Error('Funding comparison does not reproduce from the retained evidence');
  return { reportSha256, status: 'verified-public-pool-comparison', anchoredReport: expectedReportSha256 !== undefined, sourceArtifacts: artifacts.size,
    rows: rows.length, candidateConsistent: comparisons.filter(row => row.status === 'candidate-consistent').length,
    missingPublicHours: comparisons.filter(row => row.status === 'public-hour-unavailable').length,
    positionHistoryTruncated: !!previousCursor, recentTradesTruncated: !!trades.next_cursor,
    settlementVerified: false, automationAuthorized: false, executionEnabled: false } as const;
}

if (import.meta.main) {
  try {
    const args = Bun.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') console.log(USAGE);
    else {
      if ((args.length !== 1 && args.length !== 3) || args[0].startsWith('--') || (args.length === 3 && args[1] !== '--expect-report-sha256')) throw new Error(USAGE);
      console.log(JSON.stringify(inspectLighterFundingEvidence(args[0], args[2]), null, 2));
    }
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}
