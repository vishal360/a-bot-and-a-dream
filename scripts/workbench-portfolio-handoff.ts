/** Persist or replay an offline, evidence-only handoff from a pinned Portfolio Adviser preview. */
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { canonicalJson, HEX64, sha256 } from '../research/workbench/src/ids';
import { verifyPreviewDigest } from '../research/workbench/src/advisory-preview';
import { assertSafePath, writeFlushedFile } from '../src/backup-verification';
import { developmentScope, portfolioExecutionPreview, reviewedDevelopmentPreview } from './workbench-portfolio-preview';

const scope = '<snapshot.sqlite> <snapshot-sha256> <decision-id> <prior-submission-id> <as-of-utc> <strategy-sha256> <response-sha256>';
const usage = [
  `bun scripts/workbench-portfolio-handoff.ts pin ${scope}`,
  `bun scripts/workbench-portfolio-handoff.ts save|replay ${scope} <handoff.json> <handoff-sha256>`,
  `Optional suffix for each action: --development-review ${developmentScope}`,
].join('\n');

function matchFile(file: string, expected: Buffer) {
  const stat = lstatSync(assertSafePath(file));
  if (!stat.isFile() || stat.size !== expected.length || !readFileSync(file).equals(expected)) {
    throw new Error('Saved handoff differs from reconstructed bytes');
  }
}

function save(file: string, bytes: Buffer) {
  // Fast idempotent retry. linkSync below also handles simultaneous first writers.
  if (existsSync(file)) {
    matchFile(file, bytes);
    return 'already-saved';
  }
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFlushedFile(temp, bytes);
    try { linkSync(temp, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      matchFile(file, bytes);
      return 'already-saved';
    }
    return 'saved';
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function handoff(args: string[]) {
  const reviewIndex = args.indexOf('--development-review');
  const reviewArgs = reviewIndex === -1 ? undefined : args.slice(reviewIndex + 1);
  if (reviewArgs) args = args.slice(0, reviewIndex);
  const [action, snapshot, snapshotSha, decision, prior, asOf, strategySha256, responseSha256, output, expected] = args;
  if (!(action === 'pin' && args.length === 8 || (action === 'save' || action === 'replay') && args.length === 10) ||
      ![decision, prior].every(id => /^[1-9][0-9]{0,15}$/.test(id)) ||
      ![strategySha256, responseSha256].every(pin => HEX64.test(pin)) ||
      (action !== 'pin' && (!HEX64.test(expected) || !output.endsWith('.json')))) throw new Error(usage);
  if ([snapshot, output].some(path => path && /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path))) {
    throw new Error('Expected local filesystem paths');
  }
  if (process.platform === 'win32' && [snapshot, output].some(path => path && path.replace(/^[a-z]:/i, '').includes(':'))) {
    throw new Error('Alternate data streams are not local evidence files');
  }
  const decisionId = Number(decision), priorSubmissionId = Number(prior);
  const preview = portfolioExecutionPreview(snapshot, snapshotSha, decisionId, priorSubmissionId, asOf, reviewArgs?.[4]);
  verifyPreviewDigest(preview, responseSha256);
  const { packet, response } = preview;
  if (response.status !== 'preview' || !response.recommendation) throw new Error('Cannot hand off a blocked portfolio preview');
  for (const id of [decisionId, priorSubmissionId]) {
    const citation = `fleet-decision:${id}:strategyHash`;
    if (!packet.facts.some(f => f.evidenceId === citation && f.field === 'strategyHash' && f.unit === 'sha256' && f.value === strategySha256)) {
      throw new Error('Recorded strategy evidence differs from the pinned strategy');
    }
  }
  const retrospectiveDevelopment = reviewArgs && reviewedDevelopmentPreview(strategySha256, reviewArgs);
  if (retrospectiveDevelopment && retrospectiveDevelopment.packet.asOf > asOf) throw new Error('Development review cutoff is later than the handoff cutoff');
  const record = retrospectiveDevelopment
    ? { schema: 'algory-portfolio-adviser-handoff-v2', strategySha256, ...preview, retrospectiveDevelopment }
    : { schema: 'algory-portfolio-adviser-handoff-v1', strategySha256, ...preview };
  const bytes = Buffer.from(canonicalJson(record) + '\n');
  const handoffSha256 = sha256(bytes);
  if (action === 'pin') return { status: 'pinned', handoffSha256, record };
  if (handoffSha256 !== expected) throw new Error('Reconstructed handoff differs from its expected pin');
  const file = resolve(output);
  assertSafePath(dirname(file)); // The destination itself is only read with matchFile or created exclusively.
  if (action === 'save') return { status: save(file, bytes), handoffSha256 };
  matchFile(file, bytes);
  return { status: 'replayed', handoffSha256, record };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === '--help') console.log(usage);
    else console.log(JSON.stringify(handoff(args), null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
