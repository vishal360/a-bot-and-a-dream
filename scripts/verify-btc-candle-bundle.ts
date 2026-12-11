/** Read-only exact-byte verification. The hash must come from a trusted outside record. */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { MAX_BODY_BYTES, MAX_REQUESTS } from '../src/lighter-candles';
import { verifyBtcCandleBundle } from '../src/btc-candle-provenance';
import { strictJsonParse } from '../src/paper-release-manifest';
import { createHash } from 'node:crypto';

export function readBoundedCandleFile(file: string, limit: number) {
  const path = assertSafePath(file);
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular candle evidence file');
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > limit) throw new Error('Invalid candle evidence file size or links');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length !== stat.size) throw new Error('Candle evidence file changed during read');
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

export function readCandleBundle(directory: string, expectedManifestSha256: string, maxPages = MAX_REQUESTS) {
  const root = assertSafePath(resolve(directory));
  const read = (name: string, limit: number) => readBoundedCandleFile(assertSafePath(join(root, name), root), limit);
  const manifestBytes = read('manifest.json', MAX_BODY_BYTES);
  if (createHash('sha256').update(manifestBytes).digest('hex') !== expectedManifestSha256) {
    throw new Error('Candle manifest anchor mismatch');
  }
  const manifest = strictJsonParse(manifestBytes) as { pages?: unknown[] };
  if (!Array.isArray(manifest?.pages) || manifest.pages.length < 1 || manifest.pages.length > maxPages) {
    throw new Error('Invalid candle manifest page count');
  }
  const pages = manifest.pages.map((_, index) =>
    read(`pages/page-${String(index + 1).padStart(4, '0')}.json`, MAX_BODY_BYTES));
  return { manifestBytes, expectedManifestSha256, pages, candleBytes: read('klines.json', 8 * MAX_BODY_BYTES) };
}

if (import.meta.main) {
  const [directory, pin, ...extra] = process.argv.slice(2);
  if (!directory || !pin || !/^[a-f0-9]{64}$/.test(pin) || extra.length) {
    throw new Error('Usage: bun scripts/verify-btc-candle-bundle.ts <bundle-directory> <trusted-manifest-sha256>');
  }
  console.log(JSON.stringify(await verifyBtcCandleBundle({ ...readCandleBundle(directory, pin), verifiedAtMs: Date.now() }), null, 2));
}
