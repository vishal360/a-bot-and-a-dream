/** Fetch one anonymous Tardis monthly sample of Lighter BTC trades. */
import { collectTardisPublicSamples } from '../src/tardis-public-datasets';

const usage = 'Usage: bun scripts/fetch-lighter-trade-sample.ts <new-directory> <completed-YYYY-MM-01>';
const [output, date, ...extra] = Bun.argv.slice(2);
try {
  if (output === '--help' && !date) console.log(usage);
  else {
    if (!output || !date || extra.length) throw new Error(usage);
    console.log(JSON.stringify(await collectTardisPublicSamples(output, [date], 'trades')));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
