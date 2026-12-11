/** Read a pinned comparison bundle and report descriptive shadow economics. */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { assertSafePath } from '../src/path-safety';
import { isIso, sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { BTC_SHADOW_VETO_MAX_BYTES, compareBtcShadowVeto } from '../src/btc-shadow-veto';
import { exportShadowModelCosts } from '../src/agent-usage';
import { withShadowModelSnapshot } from './btc-shadow-model-costs';

const usage = 'Usage: bun scripts/btc-shadow-veto.ts <input.json> <input-sha256> <protocol-sha256> <as-of-utc> [--ledger <snapshot.sqlite> <snapshot-sha256>]';
const hex = /^[a-f0-9]{64}$/;

export function readBtcShadowVeto(path: string, inputSha256: string, protocolSha256: string, asOf: string, ledger?: { path: string; sha256: string }) {
  if (!hex.test(inputSha256) || !hex.test(protocolSha256) || !isIso(asOf) || Date.parse(asOf) > Date.now()) throw new Error(usage);
  const file = assertSafePath(path);
  if (!lstatSync(file).isFile()) throw new Error('Shadow input must be a bounded regular file');
  const descriptor = openSync(file, 'r');
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > BTC_SHADOW_VETO_MAX_BYTES) throw new Error('Shadow input must be a bounded regular file');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(descriptor, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    if (length !== stat.size) throw new Error('Shadow input changed while reading');
    const exactBytes = bytes.subarray(0, length);
    if (sha256Hex(exactBytes) !== inputSha256) throw new Error('Shadow input does not match its independent pin');
    const input = strictJsonParse(exactBytes);
    const result = ledger ? withShadowModelSnapshot(ledger.path, ledger.sha256, db => compareBtcShadowVeto(input, protocolSha256, asOf,
      scope => exportShadowModelCosts(db, { ...scope, snapshotSha256: ledger.sha256 }))) : compareBtcShadowVeto(input, protocolSha256, asOf);
    return { inputFileSha256: inputSha256, ...result };
  } finally { closeSync(descriptor); }
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else {
    try {
      if (args.length !== 4 && !(args.length === 7 && args[4] === '--ledger')) throw new Error(usage);
      const report = readBtcShadowVeto(args[0], args[1], args[2], args[3], args.length === 7 ? { path: args[5], sha256: args[6] } : undefined);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.status === 'unmeasurable' ? 1 : 3;
    } catch (error) { console.error((error as Error).message); process.exitCode = 64; }
  }
}
