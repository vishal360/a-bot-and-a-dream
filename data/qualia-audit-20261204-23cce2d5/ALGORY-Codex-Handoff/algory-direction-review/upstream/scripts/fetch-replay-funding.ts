/** Read-only public history export. No keys, account endpoints or trading imports. */
import { dirname, join, resolve } from 'node:path';
import { mkdirSync, linkSync, unlinkSync, writeFileSync, existsSync, lstatSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { FUNDING_RESPONSE_MAX_BYTES, describePublicFundingBundle, publicFundingEndpoint, verifyPublicFundingBundle } from '../src/lighter-funding-bundle';
import { assertSafePath } from '../src/path-safety';
import { writeFlushedFile } from '../src/backup-verification';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: bun run scripts/fetch-replay-funding.ts --market-id N --symbol BTC --from EPOCH_SECONDS --to EPOCH_SECONDS (--out PATH | --bundle NEW_DIRECTORY)\n' +
    'Offline verification: --verify-bundle DIRECTORY --expect-manifest-sha256 HEX\n' +
    'Example (Lighter mainnet BTC perp is market 1): --market-id 1 --symbol BTC --from <epoch-s> --to <epoch-s> --out data/funding/btc-<window>.json\n' +
    'Public mainnet funding history only, one GET, no retries. Maximum 30-day span. --from/--to are inclusive; the upstream query is padded one hour on each side ' +
    'because the endpoint bounds are exclusive, and rows outside --from..--to are dropped before digest and validation. ' +
    'Does not verify venue eligibility/rounding or authorize trading. Existing files are never overwritten.');
  process.exit(0);
}
if (args[0] === '--verify-bundle') {
  if (args.length !== 4 || !args[1] || args[2] !== '--expect-manifest-sha256' || !/^[a-f0-9]{64}$/.test(args[3])) throw new Error('Expected --verify-bundle DIRECTORY --expect-manifest-sha256 HEX');
  const root = assertSafePath(resolve(args[1]));
  const read = (name: string, limit: number) => {
    const path = assertSafePath(join(root, name), root), stat = lstatSync(path);
    if (!stat.isFile() || stat.size > limit) throw new Error(`Invalid or oversized ${name}`);
    const data = readFileSync(path);
    if (data.length !== stat.size) throw new Error(`Funding bundle changed during read: ${name}`);
    return data;
  };
  const verified = verifyPublicFundingBundle(read('manifest.json', 8 * 1024), args[3], read('response.json', FUNDING_RESPONSE_MAX_BYTES), read('history.json', 256 * 1024));
  console.log(JSON.stringify({ status: 'verified-public-funding-bundle', manifestSha256: verified.manifestSha256, ...verified.manifest }, null, 2));
  process.exit(0);
}
const values = new Map<string, string>();
for (let i = 0; i < args.length; i += 2) {
  const key = args[i], value = args[i + 1];
  if (!['--market-id', '--symbol', '--from', '--to', '--out', '--bundle'].includes(key) || values.has(key) || !value || value.startsWith('--')) throw new Error('Unknown, duplicate or missing argument');
  values.set(key, value);
}
if (values.size !== 5 || values.has('--out') === values.has('--bundle')) throw new Error('Specify market, symbol, from, to and exactly one output; use --help');
const marketId = Number(values.get('--market-id')), symbol = values.get('--symbol')!;
const from = Number(values.get('--from')), to = Number(values.get('--to'));
const bundle = values.has('--bundle');
const output = assertSafePath(resolve(values.get(bundle ? '--bundle' : '--out')!));
if (existsSync(output) || existsSync(output + '.tmp')) throw new Error('Output already exists; refusing overwrite');
// Required boundaries are the aligned hours inside the INCLUSIVE window [from, to]. The public
// endpoint treats start_timestamp/end_timestamp as EXCLUSIVE (mainnet probe: 00:00->05:00 returned
// 01..04; 23:00->06:00 returned 00..05), so query one hour beyond each required boundary, clamped
// at the epoch. Padding rows are filtered out below; nothing else about the evidence changes.
const request = { marketId, symbol, from, to };
const { endpoint, startTimestamp, endTimestamp } = publicFundingEndpoint(request);
// Same request form as scripts/corroborate-lighter-funding.ts: fixed public GET, no redirects, bounded, single attempt.
const response = await fetch(endpoint, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000) });
if (!response.ok) throw new Error(`Public funding history HTTP ${response.status}`);
if (Number(response.headers.get('content-length')) > FUNDING_RESPONSE_MAX_BYTES) throw new Error('History response exceeds 2MiB');
if (!response.body) throw new Error('Missing funding response body');
const reader = response.body.getReader(), chunks: Uint8Array[] = [];
let bytes = 0;
try {
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    bytes += value.byteLength;
    if (bytes > FUNDING_RESPONSE_MAX_BYTES) { await reader.cancel(); throw new Error('History response exceeds 2MiB'); }
    chunks.push(value);
  }
} finally { reader.releaseLock(); }
const responseBytes = Buffer.concat(chunks);
const retained = describePublicFundingBundle(request, Math.floor(Date.now() / 1000), responseBytes);
mkdirSync(dirname(output), { recursive: true });
if (bundle) {
  mkdirSync(output); // Exclusive. A partial folder has no manifest and cannot verify.
  writeFlushedFile(join(output, 'response.json'), responseBytes);
  writeFlushedFile(join(output, 'history.json'), retained.historyBytes);
  const temporary = join(output, 'manifest.json.tmp');
  writeFlushedFile(temporary, retained.manifestBytes);
  linkSync(temporary, join(output, 'manifest.json'));
  unlinkSync(temporary);
} else {
  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, retained.historyBytes, { flag: 'wx' });
    linkSync(temporary, output);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}
console.log(JSON.stringify({ output, rows: retained.history.rows.length, sourceDigest: retained.history.sourceDigest, ...(bundle ? { manifestSha256: retained.manifestSha256 } : {}),
  query: { startTimestamp, endTimestamp, bounds: 'exclusive, padded one hour each side' }, venueCorroborated: false, canPromote: false,
  note: 'Public history bytes and declared collection time are evidence inputs, not account-payment/eligibility or finality verification. Replay validation refuses gaps and nonfinal event windows.' }, null, 2));
