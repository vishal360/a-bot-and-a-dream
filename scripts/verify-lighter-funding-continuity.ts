/** Rebuild a public BTC funding continuity receipt from independently pinned bundles. */
import { randomUUID } from 'node:crypto';
import { linkSync, rmSync } from 'node:fs';
import { writeFlushedFile } from '../src/backup-verification';
import { MAX_FUNDING_CONTINUITY_BUNDLES, verifyLighterBtcFundingContinuity } from '../src/lighter-funding-continuity';
import { sha256Hex } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { readPublicFundingBundle } from './read-lighter-funding-bundle';

const usage = 'Usage: bun scripts/verify-lighter-funding-continuity.ts <from-second> <to-second> <as-of-second> <new-report.json> <bundle-directory> <manifest-sha256> [...]';
const [from, to, asOf, path, ...sources] = Bun.argv.slice(2);
try {
  if (from === '--help' && to === undefined) console.log(usage);
  else {
    if (![from, to, asOf].every(value => /^\d{1,13}$/.test(value ?? '')) || !path || !sources.length ||
        sources.length % 2 || sources.length > 2 * MAX_FUNDING_CONTINUITY_BUNDLES) throw new Error(usage);
    const bundles = [];
    for (let index = 0; index < sources.length; index += 2) bundles.push(readPublicFundingBundle(sources[index], sources[index + 1]));
    const report = verifyLighterBtcFundingContinuity(bundles, { from: Number(from), to: Number(to), asOf: Number(asOf) });
    const bytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
    const destination = assertSafePath(path), temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      writeFlushedFile(temporary, bytes);
      linkSync(temporary, destination);
    } finally { rmSync(temporary, { force: true }); }
    console.log(JSON.stringify({ reportSha256: sha256Hex(bytes), totalHours: report.totalHours,
      repeatedlyObservedHours: report.repeatedlyObservedHours, authenticatedSettlement: false }));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
