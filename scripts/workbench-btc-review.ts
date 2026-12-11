/** Offline operator entry point for exact, sealed Stage A role reviews. */
import { resolve } from 'node:path';
import { strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { ResearchTrials, trialsPath } from '../src/research-trials';
import { buildBtcDevelopmentRolePacket, readBoundedBtcReviewFile, readBtcDevelopmentReview, recordBtcDevelopmentReview } from '../src/workbench-btc-review';

const usage = [
  'bun scripts/workbench-btc-review.ts packet <trial-id> <report-sha256> <as-of-utc> <researcher|reviewer>',
  'bun scripts/workbench-btc-review.ts record <trial-id> <report-sha256> <as-of-utc> [researcher.json reviewer.json]',
  'bun scripts/workbench-btc-review.ts verify <trial-id> <report-sha256> <deterministic|imported|provider> [receipt-sha256]',
].join('\n');
const [command, trialId, reportSha256, cutoff, ...args] = Bun.argv.slice(2);
try {
  if (command === '--help' && !trialId) console.log(usage);
  else {
    if (!trialId || !reportSha256 || !cutoff || !['packet', 'record', 'verify'].includes(command)) throw new Error(usage);
    const registry = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
    try {
      const root = resolve('data/btc-workbench-evidence'), request = { trialId, reportSha256, asOf: cutoff };
      const [role] = args;
      let result: unknown;
      if (command === 'packet' && args.length === 1 && (role === 'researcher' || role === 'reviewer')) {
        result = buildBtcDevelopmentRolePacket(root, registry, request, role);
      } else if (command === 'record' && (args.length === 0 || args.length === 2)) {
        const read = (path: string) => strictJsonParse(readBoundedBtcReviewFile(resolve(path)));
        result = recordBtcDevelopmentReview(root, registry, request, args.length === 0 ? undefined : { researcher: read(args[0]), reviewer: read(args[1]) });
      } else if (command === 'verify' && args.length <= 1 && (cutoff === 'deterministic' || cutoff === 'imported' || cutoff === 'provider')) {
        const proof = readBtcDevelopmentReview(root, registry, trialId, reportSha256, cutoff, args[0]);
        result = proof;
        if (proof.status !== 'verified') process.exitCode = 1;
      } else throw new Error(usage);
      console.log(JSON.stringify(result, null, 2));
    } finally { registry.close(); }
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
