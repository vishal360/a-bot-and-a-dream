/** Read pinned book bytes and completed Lighter candles. All output stays in the development lane. */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { assertSafePath } from '../src/path-safety';
import { TARDIS_SLICE_MAX_BYTES, replayTardisBtcIoc } from '../src/tardis-btc-ioc-pilot';

const usage = 'Usage: bun scripts/tardis-btc-ioc-pilot.ts <UTC-date> <minutes-from-midnight> <book.jsonl> <book-sha256> <verified-klines.json> <candle-sha256>';
function read(path: string) {
  const fd = openSync(assertSafePath(path), 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > TARDIS_SLICE_MAX_BYTES) throw new Error('Expected bounded ordinary pilot file');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw new Error('Pilot file size changed during read');
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

const args = Bun.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log(usage);
else {
  try {
    const [date, minutes, bookPath, bookSha256, candlePath, candleSha256] = args;
    const from = Date.parse(`${date}T00:00:00.000Z`);
    if (args.length !== 6 || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isSafeInteger(from) ||
        new Date(from).toISOString().slice(0, 10) !== date || !/^(?:[1-9]|10)$/.test(minutes) ||
        ![bookSha256, candleSha256].every(pin => /^[a-f0-9]{64}$/.test(pin))) throw new Error(usage);
    console.log(JSON.stringify(replayTardisBtcIoc({ from, to: from + Number(minutes) * 60_000,
      bookBytes: read(bookPath), bookSha256, candleBytes: read(candlePath), candleSha256 }), null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
