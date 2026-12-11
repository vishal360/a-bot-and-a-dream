/** A bounded role handoff over one completed Stage A trial, with reproducible receipts. */
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFlushedFile } from './backup-verification';
import { isIso, strictJsonParse } from './paper-release-manifest';
import { assertSafePath } from './path-safety';
import { researchHash, researchJson } from './research-lab';
import { sha256Hex, type ResearchTrials } from './research-trials';
import { projectWorkbenchBtcBrief, verifyWorkbenchBtcClaims } from './workbench-btc-brief';
import { readSealedWorkbenchBtcDevelopment } from './workbench-btc-evidence';

export type BtcDevelopmentRole = 'researcher' | 'reviewer';
export type BtcReviewMethod = 'deterministic' | 'imported' | 'provider';
type DispatchReference = { receiptSha256: string; costPlanSha256: string; rateCardSha256: string };
type ProviderReferences = Record<BtcDevelopmentRole, DispatchReference>;
type ProviderInputs = Record<BtcDevelopmentRole, { costPlan: Buffer; rateCard: Buffer }>;
type ProviderProof = { references: ProviderReferences; inputs: ProviderInputs };
type Request = { trialId: string; reportSha256: string; asOf: string };
type Brief = ReturnType<typeof projectWorkbenchBtcBrief>;
const authority = { researchOnly: true, approval: false, paperAuthorized: false, ordersAuthorized: false } as const;
const receiptSchema = 'algory-btc-development-role-review-v1';
const receiptName = 'receipt.json';
const responseSchema = 'algory-btc-development-role-response-v1';
const reviewCosts = [5, 10];
const maxBytes = 128 * 1024;
const maxProviderInputBytes = 256 * 1024;
const providerInputDirectory = 'dispatch-inputs-v1';
const providerInputFiles = ['researcher-plan.json', 'researcher-rate.json', 'reviewer-plan.json', 'reviewer-rate.json'] as const;
const source = {
  'simulation-failed': 'passed',
  'insufficient-sample': 'closedCycles',
  'cash-floor': 'excessCashMicros',
  'matched-floor': 'excessMatchedMicros',
  'drawdown-limit': 'drawdownMicros',
  'effect-below-floor': 'checks',
  'interval-overlaps-floor': 'checks',
  'frozen-gate': 'passed',
} as const;

function preparePackets(entry: ReturnType<typeof readSealedWorkbenchBtcDevelopment>, request: Request) {
  if (entry.reportSha256 !== request.reportSha256) throw new Error('Review differs from the independently retained report digest');
  const brief = projectWorkbenchBtcBrief(entry, request.asOf);
  const planFacts: Brief['facts'] = [...brief.facts.filter(fact => fact.sha256 === entry.planSha256), {
    field: 'policy.candidateFamily', evidenceId: `stage-a:${entry.trialId}/plan@${entry.planSha256}#policy.candidateFamily`,
    sha256: entry.planSha256, unit: 'label', value: entry.facts.candidates.map(candidate => candidate.rule).join(','),
  }];
  const scenarios = entry.facts.candidates.flatMap(candidate => candidate.scenarios.filter(row => reviewCosts.includes(row.cost)).map(row => {
    const prefix = `candidate.${candidate.rule}.cost.${row.cost}`;
    const checks: Brief['facts'][number] = { field: prefix + '.checks', sha256: entry.reportSha256,
      evidenceId: `stage-a:${entry.trialId}/report@${entry.reportSha256}#${prefix}.checks`, unit: 'label', value: row.checks.join(',') };
    const facts = [...brief.facts.filter(fact => fact.field.startsWith(prefix + '.')), checks];
    const reasons = row.checks.filter((reason): reason is keyof typeof source => Object.hasOwn(source, reason));
    if (!row.passed && (!reasons.length || reasons.length !== row.checks.length)) throw new Error('Missing required blocker evidence');
    const choices = row.passed ? [{ reason: 'criteria-cleared', witnesses: [prefix + '.passed'] }]
      : reasons.map(reason => ({ reason, witnesses: [...new Set([checks.field, prefix + '.' + source[reason]])] }));
    if (choices.some(choice => choice.witnesses.some(witness => !facts.some(fact => fact.field === witness)))) throw new Error('Review blocker has no sealed report fact');
    return { candidate: candidate.rule, costBps: row.cost, facts, passed: row.passed, choices };
  }));
  const common = { schema: 'algory-btc-development-role-packet-v1', trialId: entry.trialId,
    planSha256: entry.planSha256, asOf: request.asOf, authority } as const;
  const researcher = { ...common, role: 'researcher' as const, facts: planFacts, unknown: [],
    requiredFields: planFacts.map(fact => fact.field), scenarios: [] };
  const reviewer = { ...common, role: 'reviewer' as const, reportSha256: entry.reportSha256, sealedAt: entry.sealedAt,
    facts: [...planFacts, ...brief.facts.filter(fact => fact.field === 'development.outcome'), ...scenarios.flatMap(row => row.facts)],
    unknown: brief.unknown.filter(unknown => unknown.reason === 'outside-historical-simulation'),
    requiredFields: ['development.outcome', ...brief.unknown.filter(unknown => unknown.reason === 'outside-historical-simulation').map(unknown => unknown.field)],
    scenarios: scenarios.map(({ facts, ...row }) => row) };
  return {
    researcher: { ...researcher, packetSha256: researchHash(researcher) },
    reviewer: { ...reviewer, packetSha256: researchHash(reviewer) },
  };
}

type Packets = ReturnType<typeof preparePackets>;
type Packet = Packets[BtcDevelopmentRole];
function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length ||
      fields.some(field => !Object.hasOwn(value, field))) throw new Error('Unexpected fields in BTC role review');
  return value as Record<string, unknown>;
}

export function validateBtcDevelopmentRoleResponse(packet: Packet, raw: unknown) {
  const response = object(raw, ['schema', 'role', 'packetSha256', 'claims', 'decisions']);
  if (response.schema !== responseSchema || response.role !== packet.role || response.packetSha256 !== packet.packetSha256 ||
      !Array.isArray(response.decisions) || response.decisions.length !== packet.scenarios.length) throw new Error('Response belongs to a different BTC role packet');
  const decisions = Array.from(response.decisions, (rawDecision, index) => {
    const row = object(rawDecision, ['candidate', 'costBps', 'reason']), scenario = packet.scenarios[index]!;
    const choice = scenario.choices.find(choice => choice.reason === row.reason);
    if (!choice || row.candidate !== scenario.candidate || row.costBps !== scenario.costBps) throw new Error('Reviewer substituted a candidate, cost, or blocker');
    return { candidate: scenario.candidate, costBps: scenario.costBps, reason: choice.reason, witnesses: choice.witnesses };
  });
  const expected = new Set([...packet.requiredFields, ...decisions.flatMap(decision => decision.witnesses)]);
  const checked = verifyWorkbenchBtcClaims(packet, response.claims);
  if (!checked.valid || checked.results.length !== expected.size || checked.results.some(row => row.field === null || !expected.has(row.field))) {
    throw new Error('BTC role response is missing required evidence or contains unsupported claims');
  }
  return { response, decisions, claimCount: checked.results.length, responseSha256: researchHash(response) };
}

function baseline(packet: Packet) {
  const decisions = packet.scenarios.map(row => ({ candidate: row.candidate, costBps: row.costBps, reason: row.choices[0]!.reason }));
  const fields = [...packet.requiredFields, ...packet.scenarios.flatMap(row => row.choices[0]!.witnesses)];
  const claims = fields.map(field => {
    const fact = packet.facts.find(fact => fact.field === field);
    if (fact) return { claim: 'value', evidenceId: fact.evidenceId, unit: fact.unit, value: fact.value };
    const unknown = packet.unknown.find(unknown => unknown.field === field);
    if (unknown) return { claim: 'unknown', ...unknown };
    throw new Error('Baseline could not reproduce a required claim');
  });
  return { schema: responseSchema, role: packet.role, packetSha256: packet.packetSha256, claims, decisions };
}

export function buildBtcDevelopmentRolePacket(root: string, registry: ResearchTrials, request: Request, role: BtcDevelopmentRole) {
  return preparePackets(readSealedWorkbenchBtcDevelopment(root, registry, request.trialId), request)[role];
}

// The earlier role receipt has no job identity. Rebuild the Reviewer packet with
// facts from the replay and bind this response to the completed checkpoint.
export function reviewBtcDevelopmentJob(root: string, registry: ResearchTrials, trialId: string,
  job: { jobId: string; checkpointId: string; evaluationSha256: string }, evaluation: Buffer) {
  if (sha256Hex(evaluation) !== job.evaluationSha256) throw new Error('Job evaluation differs from the supplied digest');
  const entry = readSealedWorkbenchBtcDevelopment(root, registry, trialId, evaluation);
  const { reviewer } = preparePackets(entry, { trialId, asOf: entry.sealedAt, reportSha256: entry.reportSha256 });
  const { packetSha256: sealedPacketSha256, ...fields } = reviewer;
  const evaluationRef = `stage-a-job:${job.jobId}/checkpoint:${job.checkpointId}/evaluation@${job.evaluationSha256}`;
  const facts = fields.facts.map(fact => fact.field.startsWith('candidate.')
    ? { ...fact, sha256: job.evaluationSha256, evidenceId: evaluationRef + '#' + fact.field } : fact);
  const body = { ...fields, facts, sealedPacketSha256, job, scope: 'completed-development-replay' as const };
  const packet = { ...body, packetSha256: researchHash(body) };
  const checked = validateBtcDevelopmentRoleResponse(packet, baseline(packet));
  return { schema: 'algory-stage-a-job-review-v1', packet, response: checked.response, decisions: checked.decisions,
    responseSha256: checked.responseSha256 };
}

function providerReferences(value: unknown): ProviderReferences {
  const roles = object(value, ['researcher', 'reviewer']);
  function reference(raw: unknown) {
    const fields = object(raw, ['receiptSha256', 'costPlanSha256', 'rateCardSha256']);
    if (Object.values(fields).some(pin => typeof pin !== 'string' || !/^[a-f0-9]{64}$/.test(pin))) throw new Error('Provider review requires exact dispatch pins');
    return fields as DispatchReference;
  }
  const researcher = reference(roles.researcher), reviewer = reference(roles.reviewer);
  if (researcher.receiptSha256 === reviewer.receiptSha256) throw new Error('Provider review requires two distinct role dispatch receipts');
  return { researcher, reviewer };
}

function assemble(evidence: Packets, method: BtcReviewMethod, responses: { researcher: unknown; reviewer: unknown }, provider?: unknown) {
  const researcher = validateBtcDevelopmentRoleResponse(evidence.researcher, responses.researcher);
  const reviewer = validateBtcDevelopmentRoleResponse(evidence.reviewer, responses.reviewer);
  if (method === 'deterministic' && (researcher.responseSha256 !== researchHash(baseline(evidence.researcher)) ||
      reviewer.responseSha256 !== researchHash(baseline(evidence.reviewer)))) throw new Error('Saved deterministic responses do not match the baseline');
  const receipt = {
    schema: receiptSchema, method, trialId: evidence.reviewer.trialId, asOf: evidence.reviewer.asOf,
    planSha256: evidence.reviewer.planSha256, reportSha256: evidence.reviewer.reportSha256,
    roles: { researcher: researcher.response, reviewer: reviewer.response }, authority,
    ...(method === 'provider' ? { providerReferences: providerReferences(provider) } : {}),
  };
  return { receipt, researcher, reviewer };
}

export function readBoundedBtcReviewFile(path: string, byteLimit = maxBytes) {
  const file = assertSafePath(path);
  if (!lstatSync(file).isFile()) throw new Error('Review input must be a bounded ordinary file');
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > byteLimit) throw new Error('Review input must be a bounded ordinary file');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length !== stat.size) throw new Error('Review input changed while reading');
    return buffer.subarray(0, length);
  } finally { closeSync(fd); }
}

function receiptPath(root: string, trialId: string, method: BtcReviewMethod) {
  return assertSafePath(join(root, trialId, `role-review-v1-${method}`, receiptName), root);
}

const encode = (receipt: ReturnType<typeof assemble>['receipt']) => Buffer.from(researchJson(receipt) + '\n');

function inputPins(references: ProviderReferences) {
  return [references.researcher.costPlanSha256, references.researcher.rateCardSha256,
    references.reviewer.costPlanSha256, references.reviewer.rateCardSha256];
}

function providerInputBytes(directory: string, references: ProviderReferences) {
  const pins = inputPins(references);
  return providerInputFiles.map((name, index) => {
    const bytes = readBoundedBtcReviewFile(assertSafePath(join(directory, name), directory), maxProviderInputBytes);
    if (sha256Hex(bytes) !== pins[index]) throw new Error('Archived provider input differs from the review pin');
    return bytes;
  });
}

export function readBtcDevelopmentProviderInputs(root: string, trialId: string, references: ProviderReferences): ProviderInputs | null {
  const target = dirname(receiptPath(root, trialId, 'provider'));
  const directory = assertSafePath(join(target, providerInputDirectory), target);
  if (!existsSync(directory)) return null;
  const [researcherPlan, researcherRate, reviewerPlan, reviewerRate] = providerInputBytes(directory, references);
  return { researcher: { costPlan: researcherPlan, rateCard: researcherRate }, reviewer: { costPlan: reviewerPlan, rateCard: reviewerRate } };
}

export function recordBtcDevelopmentReview(root: string, registry: ResearchTrials, request: Request,
  responses?: { researcher: unknown; reviewer: unknown }, provider?: ProviderProof) {
  const evidence = preparePackets(readSealedWorkbenchBtcDevelopment(root, registry, request.trialId), request);
  if (provider !== undefined && !responses) throw new Error('Provider review requires checked responses for both roles');
  const method = provider !== undefined ? 'provider' : responses ? 'imported' : 'deterministic';
  const { receipt } = assemble(evidence, method, responses ?? { researcher: baseline(evidence.researcher), reviewer: baseline(evidence.reviewer) }, provider?.references);
  const file = receiptPath(root, request.trialId, method), target = dirname(file), bytes = encode(receipt);
  const staging = mkdtempSync(join(dirname(target), '.role-review-'));
  const temp = join(staging, receiptName);
  const stagedInputs = join(staging, providerInputDirectory);
  let state: 'recorded' | 'already-recorded' = 'recorded';
  try {
    writeFlushedFile(temp, bytes);
    if (provider) {
      const { researcher, reviewer } = provider.inputs;
      const providerBytes = [researcher.costPlan, researcher.rateCard, reviewer.costPlan, reviewer.rateCard];
      const pins = inputPins(provider.references);
      if (providerBytes.some((input, index) => input.length < 1 || input.length > maxProviderInputBytes || sha256Hex(input) !== pins[index])) {
        throw new Error('Provider input differs from the review pin');
      }
      mkdirSync(stagedInputs);
      providerInputFiles.forEach((name, index) => writeFlushedFile(join(stagedInputs, name), providerBytes[index]));
    }
    try { renameSync(staging, target); }
    catch (error) {
      if (!existsSync(target)) throw error;
      if (!readBoundedBtcReviewFile(file).equals(bytes)) throw new Error('A different review is already recorded for this trial and method');
      if (provider) {
        const archived = assertSafePath(join(target, providerInputDirectory), target);
        if (!existsSync(archived)) {
          try { renameSync(stagedInputs, archived); }
          catch (failure) { if (!existsSync(archived)) throw failure; }
        }
        providerInputBytes(archived, provider.references);
      }
      state = 'already-recorded';
    }
  } finally {
    if (existsSync(staging)) {
      if (existsSync(stagedInputs)) {
        for (const name of providerInputFiles) {
          const staged = join(stagedInputs, name);
          if (existsSync(staged)) unlinkSync(staged);
        }
        rmdirSync(stagedInputs);
      }
      if (existsSync(temp)) unlinkSync(temp);
      rmdirSync(staging);
    }
  }
  return { state, method, trialId: receipt.trialId, receiptSha256: sha256Hex(bytes) };
}

export function readBtcDevelopmentReview(root: string, registry: ResearchTrials, trialId: string, reportSha256: string,
  method: BtcReviewMethod, expectedReceiptSha256?: string) {
  // Check the trial and exact upstream seal before reading its optional receipt.
  const entry = readSealedWorkbenchBtcDevelopment(root, registry, trialId);
  if (entry.reportSha256 !== reportSha256) throw new Error('Review differs from the independently retained report digest');
  const file = receiptPath(root, trialId, method);
  let bytes: Buffer;
  try { bytes = readBoundedBtcReviewFile(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(dirname(file))) return { status: 'missing' as const, method };
    throw error;
  }
  const receiptSha256 = sha256Hex(bytes);
  if (expectedReceiptSha256 !== undefined && receiptSha256 !== expectedReceiptSha256) throw new Error('Review receipt differs from the independently retained digest');
  const fields = ['schema', 'method', 'trialId', 'asOf', 'planSha256', 'reportSha256', 'roles', 'authority'];
  if (method === 'provider') fields.push('providerReferences');
  const raw = object(strictJsonParse(bytes), fields);
  if (raw.method !== method || typeof raw.asOf !== 'string' || !isIso(raw.asOf)) throw new Error('Invalid saved review cutoff or method');
  const roles = object(raw.roles, ['researcher', 'reviewer']);
  const evidence = preparePackets(entry, { trialId, reportSha256, asOf: raw.asOf });
  const { receipt, researcher, reviewer } = assemble(evidence, method, { researcher: roles.researcher, reviewer: roles.reviewer }, raw.providerReferences);
  if (!bytes.equals(encode(receipt))) throw new Error('Saved receipt differs from its verified inputs');
  return { status: 'verified' as const, method, asOf: receipt.asOf, decisions: reviewer.decisions,
    researcherClaims: researcher.claimCount, reviewerClaims: reviewer.claimCount,
    responseHashes: { researcher: researcher.responseSha256, reviewer: reviewer.responseSha256 },
    receiptSha256, authority, ...(receipt.providerReferences ? { providerReferences: receipt.providerReferences } : {}) };
}
