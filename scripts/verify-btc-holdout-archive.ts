import { canonicalJson } from '../src/archive-audit';
import { verifyBtcHoldoutArchive } from '../src/btc-holdout-archive';
import { parseUtcWindow } from '../src/research-holdouts';

const usage = 'Usage: bun scripts/verify-btc-holdout-archive.ts <archive-directory> <UTC-start>/<UTC-end> <pinned-index-sha256>';
const args = Bun.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log(usage);
else {
  try {
    const window = args.length === 3 ? parseUtcWindow(args[1]) : null;
    if (!window || !/^[a-f0-9]{64}$/.test(args[2])) throw new Error(usage);
    const receipt = verifyBtcHoldoutArchive(args[0], { fromMs: window.startMs, toMs: window.endMs }, args[2]);
    console.log(canonicalJson(receipt, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
