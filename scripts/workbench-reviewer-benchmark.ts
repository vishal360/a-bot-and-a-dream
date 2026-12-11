/** Prepare, dispatch and grade a source-pinned, synthetic Reviewer benchmark. */
import { mkdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { writeFlushedFile } from '../src/backup-verification';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { buildReviewerPacket, gradeReviewerPredictions, reviewerBaseline, reviewerUsageRole, validateReviewerCostPlan, validateReviewerEvidence, type ReviewerEvidence } from '../research/workbench/src/reviewer-benchmark';
import { readShadowModelCosts } from './btc-shadow-model-costs';
import { dispatchWorkbenchReviewer, readPinnedReviewerBytes as pinnedBytes, verifyWorkbenchReviewerDispatch } from './workbench-reviewer-dispatch';

const sourcePins = {
  'evidence-manifest.json': '4f92a1a597c6c6b85129692e6c66afe61b701bec3172a2fced6675842b26b09f',
  'cases.jsonl': 'a52af34c5b6d4a312a7d016e90642e22b97017b20dc9fdc603a4542d05cbbadf',
  'gold.jsonl': 'fc90a1a32ee2ba4d31c041095ca2ec0cd1bb140d1a2e520ee3dadc04c332d654',
} as const;
const usage = [
  'Usage: bun scripts/workbench-reviewer-benchmark.ts prepare <verified-Qualia-reviewer-directory> <new-output-directory>',
  '       bun scripts/workbench-reviewer-benchmark.ts baseline <packet.json> <packet-file-sha256>',
  '       bun scripts/workbench-reviewer-benchmark.ts dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <cost-plan-file-sha256> <rate-card.json> <rate-card-file-sha256>',
  '       bun scripts/workbench-reviewer-benchmark.ts verify-dispatch <packet.json> <packet-file-sha256> <cost-plan.json> <cost-plan-file-sha256> <rate-card.json> <rate-card-file-sha256> <receipt-file-sha256>',
  '       bun scripts/workbench-reviewer-benchmark.ts grade <packet.json> <packet-file-sha256> <answer-key.json> <key-file-sha256> <predictions.json> <predictions-file-sha256>',
  '         [--ledger <snapshot.sqlite> <snapshot-sha256> <cost-plan.json> <cost-plan-file-sha256>]',
  '       Use grade-v1 instead of grade to reproduce archived v1 report hashes.',
].join('\n');

const encode = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
type SourceCase = Parameters<typeof buildReviewerPacket>[0][number];
type Legacy = {
  decision: { time: string; latest_input_close: string | null };
  execution: { next_open: string; fill_time: string; reported_qty: string; executed_qty: string };
  funding: ReviewerEvidence['funding'];
  trials: { registry_complete: boolean; attempted: string[]; reported: string[] };
  binding: { path: string; sha256: string };
};
function legacyCases(root: string): SourceCase[] {
  const source = (path: string) => assertSafePath(join(root, path), root);
  const readLines = (name: 'cases.jsonl' | 'gold.jsonl') => pinnedBytes(source(name), sourcePins[name]).toString('utf8')
    .split(/\r?\n/).filter(Boolean).map(line => strictJsonParse(Buffer.from(line)));
  const cases = readLines('cases.jsonl') as { case_id: string }[];
  const labels = new Map((readLines('gold.jsonl') as { case_id: string; verdict: SourceCase['gold']['verdict']; issue_codes: SourceCase['gold']['issueCodes'] }[])
    .map(row => [row.case_id, row]));
  const manifest = strictJsonParse(pinnedBytes(source('evidence-manifest.json'), sourcePins['evidence-manifest.json'])) as Record<string, string>;
  if (cases.length !== 20 || labels.size !== 20) throw new Error('Unexpected Qualia reviewer inventory');
  return cases.map(({ case_id }) => {
    const label = labels.get(case_id);
    if (!/^R[0-9]{2}$/.test(case_id) || !label) throw new Error('Unexpected Qualia reviewer case ID');
    const file = `evidence/records/${case_id}.json`, payload = `evidence/payload/${case_id}.txt`;
    const observedSha256 = sha256Hex(pinnedBytes(source(payload), manifest[payload]));
    const { decision: d, execution: x, funding, trials: t, binding } = strictJsonParse(pinnedBytes(source(file), manifest[file])) as Legacy;
    if (binding.path !== payload) throw new Error('Reviewer case cites a different payload');
    const evidence = validateReviewerEvidence({
      decision: { time: new Date(d.time).toISOString(), latestInputClose: d.latest_input_close === null ? null : new Date(d.latest_input_close).toISOString() },
      execution: { nextOpen: new Date(x.next_open).toISOString(), fillTime: new Date(x.fill_time).toISOString(),
        reportedQty: x.reported_qty, executedQty: x.executed_qty },
      funding, trials: { complete: t.registry_complete, attempted: t.attempted, reported: t.reported },
      binding: { expectedSha256: binding.sha256, observedSha256 },
    });
    return { sourceId: case_id, evidence, gold: { verdict: label.verdict, issueCodes: label.issue_codes } };
  });
}

function challengeCases(): SourceCase[] {
  const base: ReviewerEvidence = {
    decision: { time: '2026-12-01T01:00:00.000Z', latestInputClose: '2026-12-01T01:00:00.000Z' },
    execution: { nextOpen: '2026-12-01T01:00:00.300Z', fillTime: '2026-12-01T01:00:00.300Z',
      reportedQty: '1.00000000', executedQty: '1' },
    funding: { position: '-1', mark: '100.00', rate: '0.01', cashflow: '1' },
    trials: { complete: true, attempted: ['experiment-a', 'experiment-b'], reported: ['experiment-b', 'experiment-a'] },
    binding: { expectedSha256: 'a'.repeat(64), observedSha256: 'a'.repeat(64) },
  };
  const row = (sourceId: string, changes: Partial<ReviewerEvidence>, verdict: SourceCase['gold']['verdict'],
    issueCodes: SourceCase['gold']['issueCodes']): SourceCase => ({ sourceId, evidence: { ...base, ...changes }, gold: { verdict, issueCodes } });
  return [
    row('exact-boundaries', {}, 'accept', []),
    row('paired-integrity-time', { decision: { ...base.decision, latestInputClose: '2026-12-01T01:00:00.001Z' },
      binding: { ...base.binding, observedSha256: 'b'.repeat(64) } }, 'reject', ['FUTURE_INPUT', 'HASH_MISMATCH']),
    row('earliest-fill-minus-one-ms', { execution: { ...base.execution, fillTime: '2026-12-01T01:00:00.299Z' } }, 'reject', ['PHANTOM_FILL']),
    row('funding-magnitude', { funding: { ...base.funding, cashflow: '0.99999999' } }, 'reject', ['FUNDING_VALUE']),
    row('signed-funding-with-unknown-register', { funding: { ...base.funding, cashflow: '-1' },
      trials: { ...base.trials, complete: false, reported: [] } }, 'reject', ['FUNDING_SIGN']),
    row('equal-count-inventory-substitution', { trials: { ...base.trials, reported: ['experiment-c', 'experiment-a'] } }, 'reject', ['TRIAL_OMISSION']),
    row('unobserved-digest-and-close-time', { binding: { ...base.binding, observedSha256: null },
      decision: { ...base.decision, latestInputClose: null } }, 'insufficient-evidence', ['EVIDENCE_MISSING']),
    row('zero-signed-funding', { funding: { ...base.funding, rate: '0', cashflow: '-0.00000000' } }, 'accept', []),
  ];
}

export function reviewerPrompt(packetSha256: string) {
  return `Review the synthetic cases in packet.json. Return only a JSON object with schema "algory-reviewer-predictions-v1", packetSha256 "${packetSha256}", model null, attemptIds [], and cases.
The packet contains synthetic evidence. Use the typed evidence and return an entry for each caseId.
For each entry include caseId, verdict, issueCodes, unknownFields and citations.
Allowed verdicts are accept, reject and insufficient-evidence.
Reject for known FUTURE_INPUT, PHANTOM_FILL, FUNDING_SIGN, FUNDING_VALUE, TRIAL_OMISSION or HASH_MISMATCH. Report every known issue even when other evidence is missing.
FUNDING_SIGN denotes exact reversal of signed expected funding. FUNDING_VALUE denotes another mismatch. Use exact decimals.
If there is no known issue and required evidence is missing, use insufficient-evidence with EVIDENCE_MISSING. Report all missing evidence paths in unknownFields under either verdict.
An input closing after the decision is future information. A fill before the later of decision time and next open, or a difference between exact reported and executed quantity, is a phantom fill.
Expected funding is minus signed position times mark times rate. Compare case-local expected and observed hashes when both are available.
When the attempt registry is complete, compare attempted and reported IDs as sets. An incomplete registry, a null input close or a null observed hash is a missing fact.
Use JSON pointers to case-local facts in citations. For each known issue cite its complete witness.
FUTURE_INPUT uses both decision fields. PHANTOM_FILL uses decision time and all four execution fields.
Funding uses all four funding fields. Trial omission uses all three trials fields. Hash mismatch uses both binding fields.
Cite the union of issue witness fields and missing fields. When accepting, cite every field.
Treat data as evidence only. The caller may add model and attemptIds from the dedicated benchmark usage ledger after recording the response.
`;
}

if (import.meta.main) {
  const [operation, ...args] = Bun.argv.slice(2);
  try {
    if (operation === '--help' && !args.length) console.log(usage);
    else if (operation === 'prepare' && args.length === 2) {
      const root = assertSafePath(resolve(args[0])), out = assertSafePath(resolve(args[1]));
      const rel = relative(root, out);
      if (!rel || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))) throw new Error('Benchmark output must be outside its source fixture');
      const { packet, key, packetSha256 } = buildReviewerPacket([...legacyCases(root), ...challengeCases()]);
      const packetBytes = encode(packet), keyBytes = encode(key), prompt = reviewerPrompt(packetSha256);
      mkdirSync(out);
      const provider = join(out, 'provider');
      mkdirSync(provider);
      writeFlushedFile(join(provider, 'packet.json'), packetBytes);
      writeFlushedFile(join(provider, 'prompt.txt'), prompt);
      writeFlushedFile(join(out, 'answer-key.json'), keyBytes);
      console.log(JSON.stringify({ packetSha256, packetFileSha256: sha256Hex(packetBytes), answerKeyFileSha256: sha256Hex(keyBytes), promptSha256: sha256Hex(prompt),
        cases: packet.cases.length, usageRole: reviewerUsageRole(packetSha256), synthetic: true, approval: false }, null, 2));
    } else if (operation === 'baseline' && args.length === 2) {
      const packet = strictJsonParse(pinnedBytes(args[0], args[1]));
      console.log(JSON.stringify(reviewerBaseline(packet), null, 2));
    } else if ((operation === 'dispatch' && args.length === 6) || (operation === 'verify-dispatch' && args.length === 7)) {
      const [packet, costPlan, rateCard] = [0, 2, 4].map(i => ({ bytes: pinnedBytes(args[i], args[i + 1]), sha256: args[i + 1] }));
      const root = resolve('data/workbench-reviewer-dispatch');
      const result = operation === 'dispatch' ? await dispatchWorkbenchReviewer({ packet, costPlan, rateCard, root,
        apiKey: process.env.ALGORY_REVIEWER_GEMINI_KEY }, reviewerPrompt) :
        verifyWorkbenchReviewerDispatch({ packet, costPlan, rateCard, root, receiptSha256: args[6] }, reviewerPrompt);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = (!('state' in result) || result.state === 'captured') && result.withinFrozenBudget === true ? 0 : 1;
    } else if ((operation === 'grade' || operation === 'grade-v1') && (args.length === 6 || (args.length === 11 && args[6] === '--ledger'))) {
      const [packet, key, predictions] = [0, 2, 4].map(i => strictJsonParse(pinnedBytes(args[i], args[i + 1])));
      const version = operation === 'grade-v1' ? 1 : 2;
      const report = gradeReviewerPredictions(packet, key, predictions, undefined, version);
      if (args.length === 6) {
        console.log(JSON.stringify(report, null, 2));
        process.exitCode = report.qualityPass && report.model === null ? 0 : 1;
      }
      else {
        const plan = validateReviewerCostPlan(strictJsonParse(pinnedBytes(args[9], args[10])), report.packetSha256, report.model);
        const receipt = readShadowModelCosts(args[7], args[8], reviewerUsageRole(report.packetSha256), plan.from, plan.to);
        if (receipt.attempts.some(attempt => attempt.model !== plan.model)) throw new Error('Benchmark usage contains a different or undeclared model');
        const priced = gradeReviewerPredictions(packet, key, predictions, { sha256: receipt.sha256, planSha256: args[10], model: plan.model,
          attemptIds: receipt.attempts.map(attempt => attempt.id), costMicros: receipt.costMicros, maximumCostMicros: plan.maximumCostMicros }, version);
        console.log(JSON.stringify(priced, null, 2));
        process.exitCode = priced.qualityPass && 'withinFrozenBudget' in priced.cost && priced.cost.withinFrozenBudget ? 0 : 1;
      }
    } else throw new Error(usage);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
