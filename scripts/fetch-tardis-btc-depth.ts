/** Collect a bounded public, unauthenticated first-of-month research slice. */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { writeFlushedFile } from '../src/backup-verification';
import { sha256Hex } from '../src/paper-release-manifest';

const usage = 'Usage: bun scripts/fetch-tardis-btc-depth.ts <completed YYYY-MM-01> <new-output-directory> [minute-offset minute-count]';
const minute = 60_000, maxBytes = 32 * 1024 * 1024;

async function collect(date: string, output: string, offset: number, minutes: number) {
  const start = Date.parse(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-(?:0[1-9]|1[0-2])-01$/.test(date) || !Number.isSafeInteger(start) ||
      !Number.isInteger(offset) || !Number.isInteger(minutes) ||
      offset < 0 || minutes < 1 || minutes > 10 || offset + minutes > 1440) throw new Error(usage);
  const from = start + offset * minute, to = from + minutes * minute;
  if (to > Date.now()) throw new Error(usage);
  const root = assertSafePath(resolve(output));
  const url = new URL('https://api.tardis.dev/v1/data-feeds/lighter');
  url.search = new URLSearchParams({ from: date, offset: String(offset), sliceSize: String(minutes),
    filters: JSON.stringify([{ channel: 'order_book', symbols: ['1'] }]) }).toString();
  const response = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new Error(`Public Tardis Lighter slice ${date} returned HTTP ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > maxBytes) throw new Error('Tardis slice exceeds decoded byte limit');
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!length) throw new Error('Tardis slice is empty');
  const raw = Buffer.concat(chunks, length);
  const receipt = { schema: 'algory-tardis-btc-development-slice-v1', date, from, to, url: url.toString(),
    collectedAt: new Date().toISOString(), file: 'order-book.jsonl', bytes: raw.byteLength, sha256: sha256Hex(raw),
    scope: 'local-development-only' };
  mkdirSync(root);
  writeFlushedFile(join(root, receipt.file), raw);
  writeFlushedFile(join(root, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  return { ...receipt, directory: root };
}

const args = Bun.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log(usage);
else {
  try {
    if ((args.length !== 2 && args.length !== 4) || !args[1] || args[1].startsWith('--') ||
        !args.slice(2).every(value => /^\d{1,4}$/.test(value))) throw new Error(usage);
    console.log(JSON.stringify(await collect(args[0], args[1], Number(args[2] ?? '0'), Number(args[3] ?? '10')), null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
