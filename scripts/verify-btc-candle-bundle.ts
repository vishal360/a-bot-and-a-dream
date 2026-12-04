/** Read-only exact-byte verification. The hash must come from a trusted outside record. */
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { MAX_BODY_BYTES, MAX_REQUESTS } from '../src/lighter-candles';
import { verifyBtcCandleBundle } from '../src/btc-candle-provenance';
import { strictJsonParse } from '../src/paper-release-manifest';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
if (args.length !== 2 || !/^[a-f0-9]{64}$/.test(args[1])) {
  throw new Error('Usage: bun scripts/verify-btc-candle-bundle.ts <bundle-directory> <trusted-manifest-sha256>');
}
const directory = resolve(args[0]);
function read(relativePath: string, limit: number) {
  const path = join(directory, relativePath);
  assertSafePath(path);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error(`Invalid bundle file: ${relativePath}`);
  return readFileSync(path);
}
const manifestBytes = read('manifest.json', MAX_BODY_BYTES);
const expectedManifestSha256 = args[1];
if (createHash('sha256').update(manifestBytes).digest('hex') !== expectedManifestSha256) {
  throw new Error('Candle manifest anchor mismatch');
}
const manifest = strictJsonParse(manifestBytes) as { pages?: unknown[] };
if (!Array.isArray(manifest?.pages) || manifest.pages.length < 1 || manifest.pages.length > MAX_REQUESTS) {
  throw new Error('Invalid candle manifest page count');
}
const pages = manifest.pages.map((_, index) =>
  read(`pages/page-${String(index + 1).padStart(4, '0')}.json`, MAX_BODY_BYTES));
console.log(JSON.stringify(await verifyBtcCandleBundle({ manifestBytes, expectedManifestSha256, pages,
  candleBytes: read('klines.json', 8 * MAX_BODY_BYTES), verifiedAtMs: Date.now() }), null, 2));
