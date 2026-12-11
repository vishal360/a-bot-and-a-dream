/** Explicit, budgeted dispatch of registry-bound historical BTC role packets. */
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { isIso, sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { researchJson } from '../src/research-lab';
import { ResearchTrials, trialsPath } from '../src/research-trials';
import { buildBtcDevelopmentRolePacket, readBoundedBtcReviewFile, readBtcDevelopmentProviderInputs, readBtcDevelopmentReview,
  recordBtcDevelopmentReview, validateBtcDevelopmentRoleResponse, type BtcDevelopmentRole } from '../src/workbench-btc-review';
import { dispatchGeminiBenchmark, inspectGeminiDispatchPlan, readPinnedReviewerBytes, verifyGeminiBenchmarkDispatch } from './workbench-reviewer-dispatch';

type Dispatch = Parameters<typeof dispatchGeminiBenchmark>;
type Verify = Parameters<typeof verifyGeminiBenchmarkDispatch>;
export type BtcRoleDispatchInputs = Omit<Dispatch[0], 'packet' | 'apiKey'>;
export type BtcRoleSource = { evidenceRoot: string; registry: ResearchTrials; trialId: string; reportSha256: string; asOf: string };
type Inputs = BtcRoleDispatchInputs;
type Source = BtcRoleSource;
type Packet = ReturnType<typeof buildBtcDevelopmentRolePacket>;
type RoleProof = Inputs & { receiptSha256: string };
const maxOutputTokens = 4096;

function profileFor(expected: Packet) {
  return {
    name: 'btc-development-role', synthetic: false, maxOutputTokens,
    parsePacket(input: unknown) {
      if (researchJson(input) !== researchJson(expected)) throw new Error('Role packet differs from the sealed BTC trial');
      return expected;
    },
    packetIdentity: (packet: Packet) => packet.packetSha256,
    validateCostPlan(input: unknown, packetSha256: string, model: string) {
      const plan = input as { schema?: string; role?: string; packetSha256?: string; model?: string; from?: string; to?: string;
        maximumCostMicros?: string; maximumPromptTokens?: number } | null;
      if (!plan || typeof plan !== 'object' || Array.isArray(plan) || Object.keys(plan).length !== 8 ||
          plan.schema !== 'algory-btc-development-role-cost-plan-v1' || plan.role !== expected.role ||
          plan.packetSha256 !== packetSha256 || plan.model !== model || !isIso(plan.from) || !isIso(plan.to) ||
          plan.from < expected.asOf || plan.from >= plan.to || Date.parse(plan.to) - Date.parse(plan.from) > 86_400_000 ||
          typeof plan.maximumCostMicros !== 'string' || !/^[1-9]\d{0,9}$/.test(plan.maximumCostMicros) ||
          typeof plan.maximumPromptTokens !== 'number' || !Number.isSafeInteger(plan.maximumPromptTokens) ||
          plan.maximumPromptTokens < 1 || plan.maximumPromptTokens > 100_000) throw new Error('Invalid frozen BTC role cost plan');
      return { model, from: plan.from, to: plan.to, maximumCostMicros: plan.maximumCostMicros, maximumPromptTokens: plan.maximumPromptTokens };
    },
    usageRole: (packetSha256: string) => `btc-stage-a-${expected.role}-${packetSha256.slice(0, 32)}`,
    bindPredictions(packet: Packet, input: unknown, model: string, attemptId: string) {
      const checked = validateBtcDevelopmentRoleResponse(packet, input);
      return { response: checked.response, claimCount: checked.claimCount, responseSha256: checked.responseSha256, model, attemptId };
    },
    countPredictions: (result: { claimCount: number }) => result.claimCount,
  };
}

function prompt(packetSha256: string) {
  return [
    'Use the supplied historical BTC role packet only. Return one JSON object without markdown or additional fields.',
    'Keys are schema, role, packetSha256, claims, and decisions. Set schema to algory-btc-development-role-response-v1.',
    `Copy the role from the packet and set packetSha256 to ${packetSha256}.`,
    'Every requiredFields entry needs exactly one claim. For a fact use {claim:"value",evidenceId,value,unit}. For an unknown use {claim:"unknown",field,reason}. Copy exact values and units.',
    'For each scenario in order return {candidate,costBps,reason}, choosing one listed reason and adding the corresponding witnesses to claims. Deduplicate claims by field. Empty scenarios require empty decisions.',
    'Use no tools. Report no approval, execution authority, or claims outside the packet.',
  ].join('\n');
}

function pinnedPacket(source: Source, role: BtcDevelopmentRole) {
  if (role !== 'researcher' && role !== 'reviewer') throw new Error('Choose researcher or reviewer');
  const expected = buildBtcDevelopmentRolePacket(source.evidenceRoot, source.registry, source, role);
  const bytes = Buffer.from(researchJson(expected) + '\n');
  return { expected, packet: { bytes, sha256: sha256Hex(bytes) } };
}

export function dispatchBtcDevelopmentRole(source: Source, role: BtcDevelopmentRole, input: Inputs & { apiKey: string | undefined; authorized: boolean },
  transport?: Dispatch[3], clock?: () => string) {
  if (input.authorized !== true) throw new Error('Explicit BTC role provider authorization is required');
  const { expected, packet } = pinnedPacket(source, role);
  return dispatchGeminiBenchmark({ ...input, packet }, prompt, profileFor(expected), transport, clock);
}

export function verifyBtcDevelopmentRoleDispatch(source: Source, role: BtcDevelopmentRole, input: Omit<Verify[0], 'packet'>) {
  const { expected, packet } = pinnedPacket(source, role);
  const { packet: _packet, predictions, ...receipt } = verifyGeminiBenchmarkDispatch({ ...input, packet }, prompt, profileFor(expected));
  if (receipt.costMicros === null || receipt.withinFrozenBudget !== true) throw new Error('BTC role spend evidence did not clear the frozen limit');
  return { ...receipt, role, costMicros: receipt.costMicros, response: predictions.response, responseSha256: predictions.responseSha256 };
}

export function inspectBtcDevelopmentRolePlan(source: Source, role: BtcDevelopmentRole, input: Inputs) {
  const { expected, packet } = pinnedPacket(source, role);
  return inspectGeminiDispatchPlan({ ...input, packet }, prompt, profileFor(expected));
}

export function readBtcDevelopmentRoleAttempt(source: Source, role: BtcDevelopmentRole, input: Inputs) {
  const { directory, requestSha256 } = inspectBtcDevelopmentRolePlan(source, role, input);
  const file = assertSafePath(resolve(directory, 'receipt.json'), directory);
  if (!existsSync(file)) return { status: existsSync(directory) ? 'ambiguous' as const : 'unstarted' as const };
  const bytes = readBoundedBtcReviewFile(file);
  const saved = strictJsonParse(bytes) as Record<string, unknown> | null;
  if (!saved || saved.schema !== 'algory-btc-development-role-gemini-dispatch-v1' ||
      saved.costPlanSha256 !== input.costPlan.sha256 || saved.rateCardSha256 !== input.rateCard.sha256 ||
      saved.requestSha256 !== requestSha256) throw new Error(`The ${role} provider receipt differs from its frozen inputs`);
  if (saved.state !== 'captured') {
    if (typeof saved.state !== 'string' || !['transport-error', 'http-error', 'unverified-response', 'usage-unverified', 'budget-exceeded'].includes(saved.state)) {
      throw new Error(`The ${role} provider receipt has an invalid terminal state`);
    }
    return { status: 'refused' as const, reason: saved.state };
  }
  const verified = verifyBtcDevelopmentRoleDispatch(source, role, { ...input, receiptSha256: sha256Hex(bytes) });
  return { status: 'verified' as const, receiptSha256: verified.receiptSha256, costMicros: verified.costMicros, responseSha256: verified.responseSha256 };
}

export function sealBtcDevelopmentProviderReview(source: Source, researcherProof: RoleProof, reviewerProof: RoleProof) {
  const researcher = verifyBtcDevelopmentRoleDispatch(source, 'researcher', researcherProof);
  const reviewer = verifyBtcDevelopmentRoleDispatch(source, 'reviewer', reviewerProof);
  const reference = (proof: RoleProof) => ({ receiptSha256: proof.receiptSha256, costPlanSha256: proof.costPlan.sha256, rateCardSha256: proof.rateCard.sha256 });
  const providerReferences = { researcher: reference(researcherProof), reviewer: reference(reviewerProof) };
  const inputs = (proof: RoleProof) => ({ costPlan: proof.costPlan.bytes, rateCard: proof.rateCard.bytes });
  const receipt = recordBtcDevelopmentReview(source.evidenceRoot, source.registry, source, { researcher: researcher.response, reviewer: reviewer.response }, {
    references: providerReferences, inputs: { researcher: inputs(researcherProof), reviewer: inputs(reviewerProof) },
  });
  return { ...receipt, estimatedCostMicros: (BigInt(researcher.costMicros) + BigInt(reviewer.costMicros)).toString(), billedCostVerified: false,
    providerReferences };
}

/** Confirm the archived role outputs and usage before projecting a sealed provider review. */
export function readVerifiedBtcDevelopmentProviderReview(source: Omit<Source, 'asOf'>, dispatchRoot: string) {
  const review = readBtcDevelopmentReview(source.evidenceRoot, source.registry, source.trialId, source.reportSha256, 'provider');
  if (review.status === 'missing') return review;
  const references = review.providerReferences;
  if (!references) throw new Error('Provider review is missing its dispatch references');
  const inputs = readBtcDevelopmentProviderInputs(source.evidenceRoot, source.trialId, references);
  if (!inputs) return { status: 'provider-evidence-missing' as const, method: 'provider' as const };
  const verify = (role: BtcDevelopmentRole) => {
    const saved = references[role], files = inputs[role];
    const result = verifyBtcDevelopmentRoleDispatch({ ...source, asOf: review.asOf }, role, {
      root: dispatchRoot, receiptSha256: saved.receiptSha256,
      costPlan: { bytes: files.costPlan, sha256: saved.costPlanSha256 }, rateCard: { bytes: files.rateCard, sha256: saved.rateCardSha256 },
    });
    if (result.responseSha256 !== review.responseHashes[role]) throw new Error('Sealed role response differs from the archived dispatch');
    return result;
  };
  const researcher = verify('researcher'), reviewer = verify('reviewer');
  return { ...review, estimatedCostMicros: (BigInt(researcher.costMicros) + BigInt(reviewer.costMicros)).toString(), billedCostVerified: false as const };
}

const usage = [
  'bun scripts/workbench-btc-role-dispatch.ts dispatch <trial> <report-sha> <as-of> <role> <plan> <plan-sha> <rate> <rate-sha> --authorize-provider',
  'bun scripts/workbench-btc-role-dispatch.ts verify <trial> <report-sha> <as-of> <role> <plan> <plan-sha> <rate> <rate-sha> <receipt-sha>',
  'bun scripts/workbench-btc-role-dispatch.ts seal <trial> <report-sha> <as-of> <researcher-plan> <plan-sha> <researcher-rate> <rate-sha> <receipt-sha> <reviewer-plan> <plan-sha> <reviewer-rate> <rate-sha> <receipt-sha>',
].join('\n');

if (import.meta.main) {
  const [command, trialId, reportSha256, asOf, ...args] = Bun.argv.slice(2);
  try {
    if (command === '--help' && !trialId) console.log(usage);
    else {
      if (!trialId || !reportSha256 || !asOf || !(command === 'seal' ? args.length === 10 :
        (command === 'dispatch' || command === 'verify') && args.length === 6 && (args[0] === 'researcher' || args[0] === 'reviewer'))) {
        throw new Error(usage);
      }
      if (command === 'dispatch' && args[5] !== '--authorize-provider') throw new Error('Explicit BTC role provider authorization is required');
      const root = resolve('data/btc-workbench-role-dispatch');
      const load = (items: string[]) => ({
        root,
        costPlan: { bytes: readPinnedReviewerBytes(resolve(items[0]), items[1]), sha256: items[1] },
        rateCard: { bytes: readPinnedReviewerBytes(resolve(items[2]), items[3]), sha256: items[3] },
      });
      const registry = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
      try {
        const source = { evidenceRoot: resolve('data/btc-workbench-evidence'), registry, trialId, reportSha256, asOf };
        if (command === 'seal') {
          console.log(JSON.stringify(sealBtcDevelopmentProviderReview(source,
            { ...load(args.slice(0, 4)), receiptSha256: args[4] }, { ...load(args.slice(5, 9)), receiptSha256: args[9] }), null, 2));
        } else {
          const role = args[0] as BtcDevelopmentRole, inputs = load(args.slice(1, 5));
          if (command === 'dispatch') {
            const result = await dispatchBtcDevelopmentRole(source, role, { ...inputs, authorized: true, apiKey: process.env.ALGORY_BTC_ROLE_GEMINI_API_KEY });
            console.log(JSON.stringify(result, null, 2));
            if (result.state !== 'captured') process.exitCode = 1;
          } else console.log(JSON.stringify(verifyBtcDevelopmentRoleDispatch(source, role, { ...inputs, receiptSha256: args[5] }), null, 2));
        }
      } finally { registry.close(); }
    }
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
