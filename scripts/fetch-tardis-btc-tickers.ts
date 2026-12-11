/** Retain three public first-of-month BTC derivative-ticker CSVs. */
import { collectTardisPublicSamples } from '../src/tardis-public-datasets';

const usage = 'Usage: bun scripts/fetch-tardis-btc-tickers.ts <new-directory> <YYYY-MM-01> <YYYY-MM-01> <YYYY-MM-01>\n' +
  '       bun scripts/fetch-tardis-btc-tickers.ts --single <new-directory> <YYYY-MM-01>   (when fewer days are archived)';
const args = Bun.argv.slice(2);
const single = args[0] === '--single';
const [output, ...dates] = single ? args.slice(1) : args;
if (output === '--help' && !dates.length) console.log(usage);
else {
  try {
    const receipt = await collectTardisPublicSamples(output, dates, 'derivative_ticker', fetch, single);
    console.log(JSON.stringify(receipt, null, 2));
  } catch (error) { console.error(`${usage}\n${(error as Error).message}`); process.exitCode = 2; }
}
