import { canonicalJson, extractBtcArchiveDepth } from '../src/archive-audit';
import { measureBtcDisplayedCosts } from '../src/btc-displayed-costs';

const fields = ['--archive', '--from-ms', '--to-ms', '--price-decimals', '--size-decimals', '--levels', '--max-observations'] as const;
const optional = ['--mark-lookback-ms', '--attempt-window-ms', '--displayed-cost-sizes'] as const;
const usage = `Usage: bun run scripts/extract-btc-depth.ts ${fields.map(field => `${field} <value>`).join(' ')} [--mark-lookback-ms <ms> --attempt-window-ms <ms> | --displayed-cost-sizes <BTC,BTC,...>]`;

function main(args: string[]) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return 0; }
  const options = new Map<string, string>();
  if (args.length >= fields.length * 2 && args.length <= (fields.length + optional.length) * 2) {
    for (let index = 0; index < args.length; index += 2) {
      const [key, value] = args.slice(index, index + 2);
      if (![...fields, ...optional].some(field => field === key) || options.has(key) || !value || value.startsWith('--') ||
          (key === '--displayed-cost-sizes' ? !/^\d{1,8}(?:\.\d{1,8})?(?:,\d{1,8}(?:\.\d{1,8})?){0,7}$/.test(value) :
            key !== '--archive' && !/^\d{1,16}$/.test(value))) break;
      options.set(key, value);
    }
  }
  if (options.size * 2 !== args.length || !fields.every(field => options.has(field)) ||
      options.has('--mark-lookback-ms') !== options.has('--attempt-window-ms') ||
      (options.has('--mark-lookback-ms') && options.has('--displayed-cost-sizes'))) { console.error(usage); return 2; }
  try {
    const report = extractBtcArchiveDepth(options.get('--archive')!, {
      fromMs: Number(options.get('--from-ms')), toMs: Number(options.get('--to-ms')),
      priceDecimals: Number(options.get('--price-decimals')), sizeDecimals: Number(options.get('--size-decimals')),
      levels: Number(options.get('--levels')), maxObservations: Number(options.get('--max-observations')),
      ...(options.has('--mark-lookback-ms') ? { hourlyWindows: { markLookbackMs: Number(options.get('--mark-lookback-ms')),
        attemptWindowMs: Number(options.get('--attempt-window-ms')) } } : {}),
    });
    const sizes = options.get('--displayed-cost-sizes');
    console.log(canonicalJson(sizes ? measureBtcDisplayedCosts(report, sizes.split(',')) : report));
    return 0;
  } catch (error) {
    console.error(`extract-btc-depth: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
