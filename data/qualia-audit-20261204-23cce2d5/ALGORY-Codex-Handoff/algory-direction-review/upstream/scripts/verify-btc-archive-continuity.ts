import { verifyBtcArchiveContinuity } from '../src/btc-archive-continuity';

const usage = 'Usage: bun scripts/verify-btc-archive-continuity.ts <archive> --from-ms <utc-ms> --to-ms <utc-ms> --expect-index-sha256 <hex>';

if (import.meta.main) {
  try {
    const [root, fromFlag, from, toFlag, to, hashFlag, sha256, ...extra] = Bun.argv.slice(2);
    if (root === '--help' && fromFlag === undefined) console.log(usage);
    else {
      if (!root || fromFlag !== '--from-ms' || toFlag !== '--to-ms' || hashFlag !== '--expect-index-sha256' || extra.length ||
          !/^\d{1,16}$/.test(from ?? '') || !/^\d{1,16}$/.test(to ?? '') || !/^[a-f0-9]{64}$/.test(sha256 ?? '')) throw new Error(usage);
      const proof = verifyBtcArchiveContinuity(root, { fromMs: Number(from), toMs: Number(to) }, sha256);
      console.log(JSON.stringify(proof, null, 2));
      process.exitCode = proof.continuous ? 0 : 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
