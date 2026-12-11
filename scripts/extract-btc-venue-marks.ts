/** Offline observation projection on a single qualified connection. No trial or order authority. */
import { verifyBtcHoldoutArchive } from '../src/btc-holdout-archive';
import { projectBtcVenueMarks } from '../src/btc-venue-mark-provenance';

const usage = 'Usage: bun scripts/extract-btc-venue-marks.ts <archive-root> <trusted-index-sha256> <from-ms> <to-ms> <max-age-ms>';
const args = Bun.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help') console.log(usage);
  else {
    if (args.length !== 5 || args[0].startsWith('--') || args.slice(2).some(value => !/^\d{1,16}$/.test(value))) throw new Error(usage);
    const [root, index, from, to, age] = args;
    const archive = verifyBtcHoldoutArchive(root, { fromMs: Number(from), toMs: Number(to) }, index);
    console.log(JSON.stringify(projectBtcVenueMarks(root, archive, Number(age)), null, 2));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
