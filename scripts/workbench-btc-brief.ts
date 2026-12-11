/** Print a sealed local evidence brief or verify claims against it. */
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { ResearchTrials, trialsPath } from '../src/research-trials';
import { buildWorkbenchBtcBrief, verifyWorkbenchBtcClaims } from '../src/workbench-btc-brief';

const usage = 'Usage: bun scripts/workbench-btc-brief.ts <trial-id> <report-sha256> <as-of-utc> [claims.json]';
const maxClaimBytes = 64 * 1024;
const [trialId, reportSha256, asOf, claims, ...extra] = Bun.argv.slice(2);
try {
  if (trialId === '--help' && !reportSha256) console.log(usage);
  else {
    if (!trialId || !reportSha256 || !asOf || extra.length) throw new Error(usage);
    const registry = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
    try {
      const packet = buildWorkbenchBtcBrief(resolve('data/btc-workbench-evidence'), registry, { trialId, reportSha256, asOf });
      if (!claims) console.log(JSON.stringify(packet, null, 2));
      else {
        const path = assertSafePath(claims);
        if (!lstatSync(path).isFile()) throw new Error('Claims must be a local JSON file');
        const bytes = await Bun.file(path).slice(0, maxClaimBytes + 1).arrayBuffer();
        if (bytes.byteLength > maxClaimBytes) throw new Error('Claims JSON exceeds 64 KiB');
        const raw = strictJsonParse(new Uint8Array(bytes));
        const result = verifyWorkbenchBtcClaims(packet, raw);
        console.log(JSON.stringify(result, null, 2));
        if (!result.valid) process.exitCode = 1;
      }
    } finally { registry.close(); }
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
