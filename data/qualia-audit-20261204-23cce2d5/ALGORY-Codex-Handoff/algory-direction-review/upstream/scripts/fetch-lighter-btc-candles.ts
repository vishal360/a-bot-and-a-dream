/** Bounded public Lighter BTC 5-minute candle acquisition (docs/BTC_ROADMAP.md, P0c screening lane).
 *
 *  Usage:
 *    bun run scripts/fetch-lighter-btc-candles.ts --from 2026-08-31 --to 2026-11-29 --out <new directory>
 *
 *  [from, to) in UTC, aligned to 5 minutes, at most 90 days, ending at least one minute
 *  ago. Fixed public HTTPS endpoint, no credentials, sequential pages of <= 500 buckets at
 *  about one request per second. Writes a NEW directory once: raw page bodies, manifest.json
 *  and, only when status is "sealed", klines.json. Exit 0 = sealed, 1 = incomplete bundle
 *  written, 2 = input error (nothing written). Screening input only. */
import { CandleInputError, collectCandles, parseUtc, planPages, writeBundle } from '../src/lighter-candles';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const usage = 'Usage: bun run scripts/fetch-lighter-btc-candles.ts --from <UTC> --to <UTC> --out <new directory>';
async function main(argv: string[]): Promise<number> {
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--from', '--to', '--out'].includes(key) || value === undefined || value.startsWith('--') || options[key]) { console.error(usage); return 2; }
    options[key] = value;
  }
  if (Object.keys(options).length !== 3) { console.error(usage); return 2; }
  try {
    const fromMs = parseUtc(options['--from']), toMs = parseUtc(options['--to']), out = resolve(options['--out']);
    planPages(fromMs, toMs, Date.now());
    if (existsSync(out)) throw new CandleInputError('Output directory already exists; refusing overwrite');
    const bundle = await collectCandles({ fromMs, toMs, request: fetch });
    const target = writeBundle(out, bundle), m = bundle.manifest as any;
    console.log(JSON.stringify({ output: target, status: m.status, bundleSha256: m.bundleSha256, counts: m.counts, errors: m.errors, screeningOnly: true }, null, 2));
    return m.status === 'sealed' ? 0 : 1;
  } catch (error) {
    if (error instanceof CandleInputError) { console.error(`fetch-lighter-btc-candles: ${error.message}`); return 2; }
    throw error;
  }
}
process.exitCode = await main(process.argv.slice(2));
