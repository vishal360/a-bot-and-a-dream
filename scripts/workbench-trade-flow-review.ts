/** Offline handoff of the archived market-1 trade-flow feasibility decision. */
import { resolve } from 'node:path';
import { canonicalJson, HEX64, sha256 } from '../research/workbench/src/ids';
import { tradeFlowResearch, reviewTradeFlow, intakeTradeFlow } from '../research/workbench/src/trade-flow-review';
import { strictJsonParse } from '../src/paper-release-manifest';
import { readBoundedBtcReviewFile } from '../src/workbench-btc-review';

const root = resolve(import.meta.dir, '..');
const usage = 'Expected research | review <research.json> <sha256> | intake <research.json> <sha256> <review.json> <sha256>';

function readReceipt(file: string, pin: string) {
  if (!HEX64.test(pin)) throw new Error('Expected SHA-256 digest for input receipt');
  const bytes = readBoundedBtcReviewFile(resolve(file), 64 * 1024);
  if (sha256(bytes) !== pin) throw new Error('Input receipt differs from retained SHA-256');
  // The strict parser produces null-prototype records; restore ordinary JSON objects for the role boundary.
  return structuredClone(strictJsonParse(bytes));
}

function run(args: string[]) {
  const [role, researchFile, researchPin, reviewFile, reviewPin] = args;
  if (role === 'research' && args.length === 1) return tradeFlowResearch(root);
  if (role === 'review' && args.length === 3)
    return reviewTradeFlow(root, readReceipt(researchFile, researchPin));
  if (role === 'intake' && args.length === 5)
    return intakeTradeFlow(root, readReceipt(researchFile, researchPin), readReceipt(reviewFile, reviewPin));
  throw new Error(usage);
}

if (import.meta.main) {
  try {
    const bytes = Buffer.from(canonicalJson(run(Bun.argv.slice(2))) + '\n');
    process.stdout.write(bytes);
    console.error('Receipt file SHA-256: ' + sha256(bytes));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
