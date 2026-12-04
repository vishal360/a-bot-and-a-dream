import { inspectBtcHoldoutRehearsal } from '../src/btc-holdout-rehearsal';

const usage = 'Usage: bun scripts/inspect-btc-holdout-rehearsal.ts <rehearsal-directory> <registration-id>';
if (import.meta.main) {
  try {
    const [directory, registrationId, ...extra] = Bun.argv.slice(2);
    if (directory === '--help' && registrationId === undefined) console.log(usage);
    else {
      if (!directory || !registrationId || extra.length) throw new Error(usage);
      const { holdout, trial, report } = inspectBtcHoldoutRehearsal(directory, registrationId);
      console.log(JSON.stringify({ fixtureOnly: true, state: holdout.state, trialStatus: trial?.status ?? null,
        artifactVerified: report !== null, resultSha256: trial?.terminal?.resultSha256 ?? null, outcome: report?.evaluation.combined.verdict ?? null,
        promotionAuthorized: false, ordersAuthorized: false }, null, 2));
      process.exitCode = report ? 0 : 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
