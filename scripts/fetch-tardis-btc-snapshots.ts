/** Retain three public first-of-month BTC top-five order book snapshots. */
import { collectTardisPublicSamples } from '../src/tardis-public-datasets';

const usage = 'Usage: bun scripts/fetch-tardis-btc-snapshots.ts <new-directory> <YYYY-MM-01> <YYYY-MM-01> <YYYY-MM-01>';
const [output, ...dates] = Bun.argv.slice(2);
if (output === '--help' && !dates.length) console.log(usage);
else {
  try {
    const receipt = await collectTardisPublicSamples(output, dates, 'book_snapshot_5');
    console.log(JSON.stringify(receipt, null, 2));
  } catch (error) { console.error(`${usage}\n${(error as Error).message}`); process.exitCode = 2; }
}
