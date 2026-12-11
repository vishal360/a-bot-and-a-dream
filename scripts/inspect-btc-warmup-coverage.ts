/** Read-only: combine previously verified candle bytes with a pinned active-window archive. */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { BTC_WARMUP_CANDLE_LIMIT, inspectBtcWarmupCoverage } from '../src/btc-warmup-coverage';
import { assertSafePath } from '../src/path-safety';
import { parseUtcWindow } from '../src/research-holdouts';

const usage = 'Usage: bun scripts/inspect-btc-warmup-coverage.ts <archive> <index-sha256> <verified-klines.json> <candles-sha256> <UTC-start>/<UTC-end> <max-quote-age-ms>';
const args = Bun.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log(usage);
else {
  try {
    const [archiveRoot, expectedIndexSha256, candlePath, expectedCandleSha256, utcWindow, age] = args;
    const window = args.length === 6 ? parseUtcWindow(utcWindow) : null;
    if (!window || !/^[a-f0-9]{64}$/.test(expectedIndexSha256) || !/^[a-f0-9]{64}$/.test(expectedCandleSha256) ||
        !/^[1-9]\d{0,3}$/.test(age)) throw new Error(usage);
    const fd = openSync(assertSafePath(candlePath), 'r');
    let candleBytes: Buffer;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > BTC_WARMUP_CANDLE_LIMIT) throw new Error('Expected bounded ordinary candle file');
      candleBytes = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < candleBytes.length) {
        const count = readSync(fd, candleBytes, length, candleBytes.length - length, null);
        if (!count) break;
        length += count;
      }
      if (length !== stat.size) throw new Error('Candle size changed during read');
      candleBytes = candleBytes.subarray(0, length);
    } finally { closeSync(fd); }
    const result = inspectBtcWarmupCoverage({ archiveRoot, expectedIndexSha256, candleBytes, expectedCandleSha256,
      window: { fromMs: window.startMs, toMs: window.endMs }, maxQuoteAgeMs: Number(age) });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
