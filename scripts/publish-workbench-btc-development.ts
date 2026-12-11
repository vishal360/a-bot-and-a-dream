/** Publish a local copy of a sealed Lighter development result for Workbench readback. */
import { resolve } from 'node:path';
import { trialsPath } from '../src/research-trials';
import { publishWorkbenchBtcDevelopment } from '../src/workbench-btc-evidence';

const usage = 'Usage: bun scripts/publish-workbench-btc-development.ts <trial-id> <campaign-directory> [catalog-directory]';
const [id, campaign, catalog, ...extra] = Bun.argv.slice(2);
try {
  if (id === '--help' && !campaign) console.log(usage);
  else {
    if (!id || !campaign || extra.length) throw new Error(usage);
    console.log(JSON.stringify(publishWorkbenchBtcDevelopment(trialsPath(process.cwd()),
      resolve(catalog ?? 'data/btc-workbench-evidence'), campaign, id), null, 2));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
