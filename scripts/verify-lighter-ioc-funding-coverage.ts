/** Bind modeled exposure hours to independently retained public funding bytes. */
import { join } from 'node:path';
import { fundingExposure, type FundingExposurePair } from '../src/btc-ioc-funding-coverage';
import { strictJsonParse } from '../src/paper-release-manifest';
import { readPinnedIocArtifact } from './lighter-ioc-audit-math';
import { readPublicFundingBundle } from './read-lighter-funding-bundle';

const usage = 'Usage: bun scripts/verify-lighter-ioc-funding-coverage.ts <ioc-directory> <plan-sha256> <report-sha256> <funding-bundle> <manifest-sha256>';
try {
  const [iocDirectory, planPin, reportPin, fundingDirectory, fundingPin, ...extra] = Bun.argv.slice(2);
  if (iocDirectory === '--help' && !planPin) console.log(usage);
  else {
    if (!iocDirectory || !planPin || !reportPin || !fundingDirectory || !fundingPin || extra.length) throw new Error(usage);
    const plan = strictJsonParse(readPinnedIocArtifact(join(iocDirectory, 'plan.json'), planPin, 512 * 1024)) as {
      schema: string; market: number; fromMs: number; toMs: number; holdMs: number;
    };
    const report = strictJsonParse(readPinnedIocArtifact(join(iocDirectory, 'report.json'), reportPin, 16 * 1024 * 1024)) as {
      schema: string; planSha256: string; authority: { developmentOnly: boolean; strategyScored: boolean; actualFillsObserved: boolean };
      policies: Record<string, { scenarios: { delayMs: number; pairs: FundingExposurePair[] }[] }>;
    };
    if (plan.schema !== 'algory-lighter-book-ioc-plan-v1' || report.schema !== 'algory-lighter-book-ioc-feasibility-v1' || plan.market !== 1 ||
        report.planSha256 !== planPin || report.authority.developmentOnly !== true || report.authority.strategyScored !== false ||
        report.authority.actualFillsObserved !== false) throw new Error('Expected the pinned modeled BTC IOC report');
    const verified = readPublicFundingBundle(fundingDirectory, fundingPin);
    const { request } = verified.manifest;
    if (request.marketId !== 1 || request.symbol !== 'BTC' || request.from * 1000 > plan.fromMs || request.to * 1000 < plan.toMs) {
      throw new Error('The funding bundle must cover the full labeled BTC IOC period');
    }
    const rows = new Map(verified.history.rows.map(row => [row.timestamp, row]));
    const needed = new Set<number>();
    const cases = Object.entries(report.policies).map(([policy, block]) => ({
      policy, scenarios: block.scenarios.map(({ delayMs, pairs }) => {
        const affected = pairs.map(pair => {
          if (pair.entryMs < plan.fromMs || pair.entryMs > plan.toMs || pair.exitMs - pair.entryMs !== plan.holdMs) {
            throw new Error('Unexpected funding exposure schedule');
          }
          const exposure = fundingExposure(pair, plan.toMs);
          for (const boundary of exposure.boundaries) {
            if (!rows.has(boundary.timestamp)) throw new Error('Missing public funding coverage at a modeled exposure boundary');
            needed.add(boundary.timestamp);
          }
          return { entryMs: pair.entryMs, exitMs: pair.exitMs, ...exposure };
        });
        return { delayMs, scheduledPairs: affected.length, pairsAcrossModeledHoldingBoundary: affected.filter(
          row => row.boundaries.some(b => b.coverage === 'modeled-holding')).length,
        pairsWithUnresolvedExit: affected.filter(row => row.disposition === 'exit-unresolved').length,
        pairsWithUncertainFundingBoundary: affected.filter(row => row.boundaries.some(b => b.coverage !== 'modeled-holding')).length,
        exposureWitnesses: affected.filter(row => row.boundaries.length > 0 || row.disposition === 'exit-unresolved') };
      }),
    }));
    console.log(JSON.stringify({ schema: 'algory-lighter-ioc-public-funding-coverage-v1', planSha256: planPin, iocReportSha256: reportPin,
      fundingManifestSha256: fundingPin, fundingSourceDigest: verified.manifest.sourceDigest, matchedPublicHours: needed.size,
      matchedPublicRecords: [...needed].sort((a, b) => a - b).map(at => rows.get(at)), cases,
      authority: { settlementVerified: false, cashFlowsScored: false, ordersAuthorized: false } }));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
