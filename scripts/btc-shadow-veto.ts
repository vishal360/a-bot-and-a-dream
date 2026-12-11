/** Read a pinned comparison bundle and report descriptive shadow economics. */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { assertSafePath } from '../src/path-safety';
import { isIso, sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { BTC_SHADOW_VETO_MAX_BYTES, compareBtcShadowVeto } from '../src/btc-shadow-veto';
import { shadowModelCostReadback } from '../src/agent-usage';
import { withShadowModelSnapshot } from './btc-shadow-model-costs';

const usage = 'Usage: bun scripts/btc-shadow-veto.ts <input.json> <input-sha256> <protocol-sha256> <as-of-utc> [--ledger <snapshot.sqlite> <snapshot-sha256> [--decision-links <links.json> <links-sha256> [--fixture-pricing <plan.json> <independent-plan-sha256>]]]';
const hex = /^[a-f0-9]{64}$/;

type PinnedFile = { path: string; sha256: string };

function readBundleBytes(path: string, limit = BTC_SHADOW_VETO_MAX_BYTES) {
  const file = assertSafePath(path);
  if (!lstatSync(file).isFile()) throw new Error('Shadow input must be a bounded regular file');
  const descriptor = openSync(file, 'r');
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > limit) throw new Error('Shadow input must be a bounded regular file');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(descriptor, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    if (length !== stat.size) throw new Error('Shadow input changed while reading');
    return bytes.subarray(0, length);
  } finally { closeSync(descriptor); }
}

export function readBtcShadowVeto(path: string, inputSha256: string, protocolSha256: string, asOf: string,
  ledger?: PinnedFile, decisionLinks?: PinnedFile, fixturePricing?: PinnedFile) {
  if (fixturePricing && (!ledger || !decisionLinks)) throw new Error('Paired fixture pricing requires a ledger and v2 decision links');
  if (!hex.test(inputSha256) || !hex.test(protocolSha256) || !isIso(asOf) || Date.parse(asOf) > Date.now()) throw new Error(usage);
  const bytes = readBundleBytes(path);
  if (sha256Hex(bytes) !== inputSha256) throw new Error('Shadow input does not match its independent pin');
  const input = strictJsonParse(bytes);
  const links = decisionLinks && { bytes: readBundleBytes(decisionLinks.path), sha256: decisionLinks.sha256 };
  const pricing = fixturePricing && { bytes: readBundleBytes(fixturePricing.path, 32_768), sha256: fixturePricing.sha256 };
  const result = ledger
    ? withShadowModelSnapshot(ledger.path, ledger.sha256, db => compareBtcShadowVeto(input, protocolSha256, asOf,
        shadowModelCostReadback(db, ledger.sha256, pricing), links))
    : compareBtcShadowVeto(input, protocolSha256, asOf, undefined, links);
  return { inputFileSha256: inputSha256, ...(pricing && { fixturePricingFileSha256: pricing.sha256 }), ...result };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else {
    try {
      if (![4, 7, 10, 13].includes(args.length) || (args.length >= 7 && args[4] !== '--ledger') ||
          (args.length >= 10 && args[7] !== '--decision-links') || (args.length === 13 && args[10] !== '--fixture-pricing')) throw new Error(usage);
      const report = readBtcShadowVeto(args[0], args[1], args[2], args[3],
        args.length >= 7 ? { path: args[5], sha256: args[6] } : undefined,
        args.length >= 10 ? { path: args[8], sha256: args[9] } : undefined,
        args.length === 13 ? { path: args[11], sha256: args[12] } : undefined);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.status === 'unmeasurable' ? 1 : 3;
    } catch (error) { console.error((error as Error).message); process.exitCode = 64; }
  }
}
