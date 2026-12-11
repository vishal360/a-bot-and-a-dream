/** Submit BTC document bytes to a signed, synthetic development workspace. */
import { resolve } from 'node:path';
import { strictJsonParse } from '../src/paper-release-manifest';
import { readBoundedBtcReviewFile } from '../src/workbench-btc-review';
import { submitBtcFixture } from '../research/workbench/src/btc-fixture-submission';

if (import.meta.main) {
  try {
    const args = Bun.argv.slice(2);
    if (args.length !== 5) throw new Error('Expected <workspace> <run> <hypothesis.json> <spec.json> <approval.json>');
    const [workspace, run, hypothesis, spec, approval] = args;
    const read = (path: string) => readBoundedBtcReviewFile(resolve(path), 16 * 1024);
    const result = await submitBtcFixture(resolve(workspace), run, read(hypothesis), read(spec), strictJsonParse(read(approval)));
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
