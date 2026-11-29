import { AuditInputError, canonicalJson, extractBtcArchiveDepth } from '../src/archive-audit';

const fields = ['--archive', '--from-ms', '--to-ms', '--price-decimals', '--size-decimals', '--levels', '--max-observations'] as const;
const optional = ['--mark-lookback-ms', '--attempt-window-ms'] as const;
const usage = `Usage: bun run scripts/extract-btc-depth.ts ${fields.map(field => `${field} <value>`).join(' ')} [--mark-lookback-ms <ms> --attempt-window-ms <ms>]`;

function main(args: string[]) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return 0; }
  const options = new Map<string, string>();
  if ([fields.length * 2, (fields.length + optional.length) * 2].includes(args.length)) {
    for (let index = 0; index < args.length; index += 2) {
      const [key, value] = args.slice(index, index + 2);
      if (![...fields, ...optional].some(field => field === key) || options.has(key) || !value || value.startsWith('--') ||
          (key !== '--archive' && !/^\d{1,16}$/.test(value))) break;
      options.set(key, value);
    }
  }
  if (options.size * 2 !== args.length || !fields.every(field => options.has(field)) ||
      options.has('--mark-lookback-ms') !== options.has('--attempt-window-ms')) { console.error(usage); return 2; }
  try {
    const report = extractBtcArchiveDepth(options.get('--archive')!, {
      fromMs: Number(options.get('--from-ms')), toMs: Number(options.get('--to-ms')),
      priceDecimals: Number(options.get('--price-decimals')), sizeDecimals: Number(options.get('--size-decimals')),
      levels: Number(options.get('--levels')), maxObservations: Number(options.get('--max-observations')),
      ...(options.has('--mark-lookback-ms') ? { hourlyWindows: { markLookbackMs: Number(options.get('--mark-lookback-ms')),
        attemptWindowMs: Number(options.get('--attempt-window-ms')) } } : {}),
    });
    console.log(canonicalJson(report));
    return 0;
  } catch (error) {
    if (!(error instanceof AuditInputError)) throw error;
    console.error(`extract-btc-depth: ${error.message}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
