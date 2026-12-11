/** Offline valuation audit. The expected SHA-256 must come from the retained capture manifest. */
import { lstatSync, readFileSync } from 'node:fs';
import { BTC_MARK_CAPTURE_MAX_BYTES, compareBtcRootMarks } from '../src/btc-mark-parity';
import { assertSafePath } from '../src/path-safety';
import { researchHash } from '../src/research-lab';

const usage = 'Usage: bun scripts/compare-btc-root-marks.ts <capture.json> <sha256> <from-ms> <exclusive-to-ms> <step-ms> <BTC-quantity>';
const args = Bun.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else {
    if (args.length !== 6 || args[0].startsWith('--') || args.slice(2, 5).some(value => !/^\d{1,16}$/.test(value))) throw new Error(usage);
    const [file, sha, from, to, step, quantity] = args;
    const path = assertSafePath(file), stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > BTC_MARK_CAPTURE_MAX_BYTES) throw new Error('Expected a bounded regular capture file');
    const bytes = readFileSync(path);
    if (bytes.length !== stat.size) throw new Error('Capture changed while reading');
    const report = compareBtcRootMarks(bytes, sha, { fromMs: Number(from), toMs: Number(to), stepMs: Number(step), quantity });
    console.log(JSON.stringify({ ...report, reportSha256: researchHash(report) }, null, 2));
    if (report.summary.commonMarkMismatches || !report.summary.commonMarkSamples) process.exitCode = 1;
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
