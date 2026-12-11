/** Read a pinned candle schedule and its original venue response bundles. */
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { inspectBtcPaperCandleSchedule, type BtcPaperCandleSchedule } from '../src/btc-paper-candle-clock';
import { strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { readBoundedCandleFile, readCandleBundle } from './verify-btc-candle-bundle';

const usage = 'Usage: bun scripts/btc-paper-candle-clock.ts <schedule.json> <trusted-schedule-sha256> <hourly-bundles-dir>';

if (import.meta.main) {
  const [file, pin, directory, ...extra] = Bun.argv.slice(2);
  if (file === '--help' && !pin) console.log(usage);
  else try {
    if (!file || !pin || !/^[a-f0-9]{64}$/.test(pin) || !directory || extra.length) throw new Error(usage);
    const bytes = readBoundedCandleFile(file, 128 * 1024);
    if (createHash('sha256').update(bytes).digest('hex') !== pin) throw new Error('BTC candle schedule anchor mismatch');
    const root = assertSafePath(resolve(directory));
    const plan = strictJsonParse(bytes) as BtcPaperCandleSchedule;
    if (plan?.checkedAtMs > Date.now()) throw new Error('BTC candle replay cannot be checked in the future');
    const report = await inspectBtcPaperCandleSchedule(plan, (closeMs, manifestSha256) =>
      readCandleBundle(assertSafePath(join(root, String(closeMs)), root), manifestSha256, 1));
    console.log(JSON.stringify({ ...report, scheduleFileSha256: pin }, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
