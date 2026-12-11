/** Read-only follow-up to the frozen December 4 Stage A replay. No job submission or admission. */
import { join, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { ResearchTrials } from '../src/research-trials';
import { readBoundedBtcReviewFile, reviewBtcDevelopmentJob } from '../src/workbench-btc-review';
import { canonicalJson, HEX64, sha256, UUID } from '../research/workbench/src/ids';
import { verifyStageAJobCheckpoint } from '../research/workbench/src/stage-a-job-checkpoint';

const root = resolve(import.meta.dir, '..', 'data');
const trialId = 'e2f71c7c-ef25-b479-751e-5aba8b72f11c';
const candidateId = 'btc-hourly-failed-auction-v1';
export const jobReviewScope = '<job-directory> <job-id> <completed-checkpoint-id> <evaluation-file-sha256>';

export async function reviewCompletedStageAJob(args: string[]) {
  const [directory, jobId, checkpointId, evaluationSha256] = args;
  if (args.length !== 4 || !UUID.test(jobId) || !UUID.test(checkpointId) || !HEX64.test(evaluationSha256))
    throw new Error('Expected ' + jobReviewScope);
  const dir = assertSafePath(resolve(directory), root);
  await verifyStageAJobCheckpoint(dir, jobId, checkpointId, evaluationSha256);
  const evaluation = readBoundedBtcReviewFile(join(dir, 'evaluation.json'), 2 * 1024 * 1024);
  const registry = new ResearchTrials(assertSafePath(join(root, 'research-trials.sqlite')), { readonly: true });
  try {
    const role = reviewBtcDevelopmentJob(join(root, 'btc-workbench-evidence'), registry, trialId,
      { jobId, checkpointId, evaluationSha256 }, evaluation);
    const candidates = registry.get(trialId).candidates.filter(candidate => candidate.strategyId === candidateId);
    if (candidates.length !== 1) throw new Error('Missing unique registered failed-auction candidate');
    return { ...role, candidate: candidates[0] };
  } finally { registry.close(); }
}

export function jobReviewBytes(review: Awaited<ReturnType<typeof reviewCompletedStageAJob>>) {
  return Buffer.from(canonicalJson(review) + '\n');
}

if (import.meta.main) {
  try {
    const bytes = jobReviewBytes(await reviewCompletedStageAJob(Bun.argv.slice(2)));
    process.stdout.write(bytes);
    console.error('Reviewer receipt SHA-256: ' + sha256(bytes));
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
