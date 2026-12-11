/** Dispatch one bounded benchmark attempt with isolated usage accounting. */
import { Database } from 'bun:sqlite';
import { closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { AgentUsageLedger, normalizeGeminiUsage } from '../src/agent-usage';
import { digestFile, writeFlushedFile } from '../src/backup-verification';
import { assertSafePath } from '../src/path-safety';
import { isIso, sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { canonicalHash } from '../research/workbench/src/ids';
import { bindReviewerProviderPredictions, parseReviewerPacket, reviewerUsageRole, validateReviewerCostPlan } from '../research/workbench/src/reviewer-benchmark';
import { readShadowModelCosts } from './btc-shadow-model-costs';

const limit = 256 * 1024;
const hex = /^[a-f0-9]{64}$/;
const modelName = /^gemini-[a-zA-Z0-9][a-zA-Z0-9._-]{0,88}$/;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const encode = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

function rates(input: unknown, model: string, cap: string, costPlanSha256: string, profile: string) {
  const card = record(input), reservation = Number(cap);
  if (!card || Object.keys(card).length !== 7 || card.schema !== `algory-${profile}-gemini-rate-v1` || card.model !== model ||
      card.costPlanSha256 !== costPlanSha256 ||
      typeof card.responseModelVersion !== 'string' || !modelName.test(card.responseModelVersion) ||
      !['inputMicrosPerMillion', 'outputMicrosPerMillion', 'cachedMicrosPerMillion'].every(key =>
        typeof card[key] === 'number' && Number.isSafeInteger(card[key]) && Number(card[key]) >= 0 && Number(card[key]) <= 1_000_000_000) ||
      !Number.isSafeInteger(reservation) || reservation <= 0 || reservation > 1_000_000_000) throw new Error('Invalid Reviewer Gemini price card or reservation cap');
  return { responseModelVersion: card.responseModelVersion,
    rate: { inputMicrosPerMillion: Number(card.inputMicrosPerMillion), outputMicrosPerMillion: Number(card.outputMicrosPerMillion),
      cachedMicrosPerMillion: Number(card.cachedMicrosPerMillion), reserveMicros: reservation } };
}

type ParseBytes = (bytes: Uint8Array) => unknown;

function pinned(input: { bytes: Buffer; sha256: string }, parse: ParseBytes = strictJsonParse) {
  if (!input.bytes.length || input.bytes.length > limit || !hex.test(input.sha256) || sha256Hex(input.bytes) !== input.sha256) {
    throw new Error('Reviewer dispatch input differs from its retained pin');
  }
  return parse(input.bytes);
}

async function boundedBody(response: Response) {
  if (!response.body) throw new Error('Missing Reviewer response body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > limit) { void reader.cancel().catch(() => {}); throw new Error('Reviewer response exceeded its byte limit'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

function providerAnswer(body: unknown, expectedVersion: string, parse: ParseBytes = strictJsonParse) {
  const response = record(body);
  if (response?.modelVersion !== expectedVersion || typeof response?.responseId !== 'string' ||
      !/^[\x21-\x7e]{1,256}$/.test(response.responseId) || !Array.isArray(response.candidates) || response.candidates.length !== 1) {
    throw new Error('Reviewer response did not identify the authorized model and candidate');
  }
  const candidate = record(response.candidates[0]), content = record(candidate?.content);
  if (candidate?.finishReason !== 'STOP' || content?.role !== 'model' || !Array.isArray(content.parts) || !content.parts.length) {
    throw new Error('Reviewer response did not finish normally');
  }
  const output = content.parts.map(part => {
    const text = record(part);
    if (!text || Object.keys(text).some(key => !['text', 'thought', 'thoughtSignature'].includes(key)) ||
        typeof text.text !== 'string' || (text.thought !== undefined && text.thought !== false) ||
        (text.thoughtSignature !== undefined && typeof text.thoughtSignature !== 'string')) throw new Error('Unexpected Reviewer output part');
    return text.text;
  }).join('');
  return { prediction: parse(Buffer.from(output)), responseId: response.responseId };
}

type Pinned = Parameters<typeof pinned>[0];
type Inputs = { packet: Pinned; costPlan: Pinned; rateCard: Pinned };
type Prompt = (packetSha256: string) => string;
type Transport = (url: string, options: RequestInit) => Promise<Response>;
type CostPlan = { model: string; from: string; to: string; maximumCostMicros: string; maximumPromptTokens?: number };
type BenchmarkProfile<Packet, Predictions> = {
  name: string;
  synthetic?: boolean;
  maxOutputTokens?: number;
  parsePacketBytes?: ParseBytes;
  parsePredictionBytes?: ParseBytes;
  costInputParser?: (packetSha256: string) => ParseBytes;
  parsePacket: (input: unknown) => Packet;
  packetIdentity?: (packet: Packet) => string;
  validateCostPlan: (input: unknown, packetSha256: string, model: string) => CostPlan;
  usageRole: (packetSha256: string) => string;
  bindPredictions: (packet: Packet, input: unknown, model: string, attemptId: string) => Predictions;
  countPredictions: (result: Predictions) => number;
};

export function readPinnedReviewerBytes(path: string, pin: string) {
  if (!hex.test(pin)) throw new Error('A pinned input SHA-256 is required');
  const descriptor = openSync(assertSafePath(path), 'r');
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > limit) throw new Error('Bounded ordinary benchmark input required');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(descriptor, buffer, length, buffer.length - length, null);
      if (!n) break;
      length += n;
    }
    const bytes = buffer.subarray(0, length);
    if (length !== stat.size || sha256Hex(bytes) !== pin) throw new Error('Benchmark input differs from its pinned digest');
    return bytes;
  } finally { closeSync(descriptor); }
}

function prepare<Packet, Predictions>(input: Inputs, buildPrompt: Prompt, profile: BenchmarkProfile<Packet, Predictions>) {
  const packet = profile.parsePacket(pinned(input.packet, profile.parsePacketBytes)), packetSha256 = profile.packetIdentity?.(packet) ?? canonicalHash(packet);
  const parseCostInput = profile.costInputParser?.(packetSha256) ?? strictJsonParse;
  const rawPlan = pinned(input.costPlan, parseCostInput), requestedModel = record(rawPlan)?.model;
  if (typeof requestedModel !== 'string' || !modelName.test(requestedModel)) throw new Error('An explicit Gemini model is required for Reviewer dispatch');
  const plan = profile.validateCostPlan(rawPlan, packetSha256, requestedModel);
  const { rate, responseModelVersion } = rates(pinned(input.rateCard, parseCostInput), requestedModel, plan.maximumCostMicros, input.costPlan.sha256, profile.name);
  const maxOutputTokens = profile.maxOutputTokens ?? 16_384;
  const generation = { contents: [{ role: 'user', parts: [{ text: buildPrompt(packetSha256) }, { text: JSON.stringify(packet) }] }],
    generationConfig: { responseMimeType: 'application/json', candidateCount: 1, maxOutputTokens } };
  const request = encode(generation), maximumPromptTokens = plan.maximumPromptTokens;
  if (request.length > limit) throw new Error('Reviewer request exceeded its byte limit');
  let countRequest: Buffer | null = null;
  if (maximumPromptTokens !== undefined) {
    if (!Number.isSafeInteger(maximumPromptTokens) || maximumPromptTokens < 1 || maximumPromptTokens > 100_000) {
      throw new Error('Invalid frozen prompt token limit');
    }
    const weighted = BigInt(maximumPromptTokens) * BigInt(Math.max(rate.inputMicrosPerMillion, rate.cachedMicrosPerMillion)) +
      BigInt(maxOutputTokens) * BigInt(rate.outputMicrosPerMillion);
    if ((weighted + 999_999n) / 1_000_000n > BigInt(rate.reserveMicros)) throw new Error('Token limits and prices exceed the frozen cost cap');
    countRequest = encode({ generateContentRequest: { model: `models/${requestedModel}`, ...generation } });
    if (countRequest.length > limit) throw new Error('Token count request exceeded its byte limit');
  }
  return { packet, packetSha256, plan, planId: canonicalHash(rawPlan), requestedModel, rate, responseModelVersion, request, countRequest, maxOutputTokens, parseCostInput,
    policyVersion: `${profile.name}-${input.rateCard.sha256.slice(0, 32)}`, usageRole: profile.usageRole(packetSha256) };
}

export function inspectGeminiDispatchPlan<Packet, Predictions>(input: Inputs & { root: string }, buildPrompt: Prompt, profile: BenchmarkProfile<Packet, Predictions>) {
  const { planId, plan, packetSha256, request } = prepare(input, buildPrompt, profile);
  return { directory: assertSafePath(join(input.root, planId), input.root), plan, packetSha256, requestSha256: sha256Hex(request) };
}

function readPromptCount(bytes: Buffer): number | null {
  const total = record(strictJsonParse(bytes, undefined, { exactNumbers: true }))?.totalTokens;
  return typeof total === 'number' && Number.isSafeInteger(total) && total > 0 ? total : null;
}

function promptCountReceipt(request: Buffer, countRequest: Buffer, maximumPromptTokens: number, observed: number | null,
  httpStatus: number | null, rawResponseSha256?: string | null) {
  return { schema: rawResponseSha256 === undefined ? 'algory-gemini-prompt-count-v1' : 'algory-gemini-prompt-count-v2', requestSha256: sha256Hex(request), countRequestSha256: sha256Hex(countRequest),
    maximumPromptTokens, observedPromptTokens: observed, httpStatus, ...(rawResponseSha256 === undefined ? {} : { rawResponseSha256 }) };
}

function withinTokenLimits(usage: ReturnType<typeof normalizeGeminiUsage>, maxPrompt: number, maxOutput: number) {
  return usage !== null && usage.prompt > 0 && usage.prompt <= maxPrompt && usage.output + usage.thoughts <= maxOutput;
}

export function verifyGeminiBenchmarkDispatch<Packet, Predictions>(
  input: Inputs & { root: string; receiptSha256: string }, buildPrompt: Prompt, profile: BenchmarkProfile<Packet, Predictions>,
) {
  const { packet, packetSha256, plan, planId, requestedModel, rate, responseModelVersion, request, countRequest, maxOutputTokens, parseCostInput, policyVersion, usageRole } = prepare(input, buildPrompt, profile);
  const dir = assertSafePath(join(input.root, planId), input.root);
  const read = (name: string, pin: string) => readPinnedReviewerBytes(join(dir, name), pin);
  const receipt = record(strictJsonParse(read('receipt.json', input.receiptSha256)));
  if (!receipt || receipt.schema !== `algory-${profile.name}-gemini-dispatch-v1` || receipt.state !== 'captured' ||
      receipt.packetSha256 !== packetSha256 || receipt.packetFileSha256 !== input.packet.sha256 || receipt.costPlanSha256 !== input.costPlan.sha256 ||
      receipt.rateCardSha256 !== input.rateCard.sha256 || receipt.model !== requestedModel || receipt.responseModelVersion !== responseModelVersion ||
      receipt.maximumCostMicros !== plan.maximumCostMicros || receipt.approval !== false || receipt.synthetic !== (profile.synthetic ?? true) ||
      receipt.billedCostVerified !== false || typeof receipt.httpStatus !== 'number' || receipt.httpStatus < 200 || receipt.httpStatus >= 300 ||
      typeof receipt.attemptId !== 'string' || typeof receipt.rawResponseSha256 !== 'string' || typeof receipt.predictionsFileSha256 !== 'string' ||
      typeof receipt.usageSha256 !== 'string' || receipt.requestSha256 !== sha256Hex(request)) throw new Error('Invalid or incomplete Reviewer dispatch receipt');
  read('request.json', receipt.requestSha256);
  let preflight: { tokens: number; rawResponseVerified: boolean } | undefined;
  if (countRequest && plan.maximumPromptTokens !== undefined) {
    if (typeof receipt.promptCountSha256 !== 'string') throw new Error('Provider prompt count is absent from the dispatch receipt');
    const bytes = read('prompt-count.json', receipt.promptCountSha256), count = record(strictJsonParse(bytes));
    const observed = count?.observedPromptTokens, status = count?.httpStatus;
    let rawPin: string | undefined;
    if (count?.schema === 'algory-gemini-prompt-count-v2') {
      if (typeof count.rawResponseSha256 !== 'string') throw new Error('Missing raw prompt count response pin');
      rawPin = count.rawResponseSha256;
      if (readPromptCount(read('prompt-count-response.json', rawPin)) !== observed) {
        throw new Error('Prompt count summary differs from provider response');
      }
    }
    if (typeof observed !== 'number' || !Number.isSafeInteger(observed) || observed < 1 || observed > plan.maximumPromptTokens ||
        typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status >= 300 ||
        !encode(promptCountReceipt(request, countRequest, plan.maximumPromptTokens, observed, status, rawPin)).equals(bytes)) {
      throw new Error('Provider prompt count differs from the frozen request or ceiling');
    }
    preflight = { tokens: observed, rawResponseVerified: rawPin !== undefined };
  }
  const body = parseCostInput(read('response.json', receipt.rawResponseSha256));
  const answer = providerAnswer(body, responseModelVersion, profile.parsePredictionBytes);
  const predictions = profile.bindPredictions(packet, answer.prediction, requestedModel, receipt.attemptId);
  if (answer.responseId !== receipt.responseId || !encode(predictions).equals(read('predictions.json', receipt.predictionsFileSha256))) {
    throw new Error('Reviewer prediction bytes do not match the captured provider response');
  }
  const usage = readShadowModelCosts(join(dir, 'usage.sqlite'), receipt.usageSha256, usageRole, plan.from, plan.to);
  const attempt = usage.attempts[0];
  const withinFrozenBudget = usage.costMicros === null ? null : BigInt(usage.costMicros) <= BigInt(plan.maximumCostMicros);
  const normalizedUsage = normalizeGeminiUsage(record(body)?.usageMetadata);
  if (usage.attempts.length !== 1 || attempt.id !== receipt.attemptId || attempt.model !== requestedModel || attempt.outcome !== 'response' ||
      attempt.policyVersion !== policyVersion || canonicalHash(attempt.rate) !== canonicalHash(rate) ||
      canonicalHash(attempt.usage) !== canonicalHash(normalizedUsage) ||
      usage.sha256 !== receipt.usageReceiptSha256 || usage.costMicros !== receipt.costMicros || withinFrozenBudget !== receipt.withinFrozenBudget) {
    throw new Error('Reviewer usage does not match the captured response');
  }
  if (plan.maximumPromptTokens !== undefined && (!withinFrozenBudget || !withinTokenLimits(normalizedUsage, plan.maximumPromptTokens, maxOutputTokens))) {
    throw new Error('Provider usage is unknown or exceeded the frozen limits');
  }
  return { receiptSha256: input.receiptSha256, packetSha256, model: requestedModel, attemptId: attempt.id, costMicros: usage.costMicros,
    withinFrozenBudget, ...(preflight && normalizedUsage ? { promptTokens: { preflight: preflight.tokens, generatedRequest: normalizedUsage.prompt,
      difference: normalizedUsage.prompt - preflight.tokens, rawPreflightVerified: preflight.rawResponseVerified } } : {}),
    predictionCount: profile.countPredictions(predictions), approval: false, billedCostVerified: false, packet, predictions };
}

export async function dispatchGeminiBenchmark<Packet, Predictions>(input: Inputs & { root: string; apiKey: string | undefined },
  buildPrompt: Prompt, profile: BenchmarkProfile<Packet, Predictions>, transport: Transport = fetch, clock = () => new Date().toISOString()) {
  const { packet, packetSha256, plan, planId, requestedModel, rate, responseModelVersion, request, countRequest, maxOutputTokens, parseCostInput, policyVersion, usageRole } = prepare(input, buildPrompt, profile);
  if (!input.apiKey || !/^[A-Za-z0-9_-]{16,256}$/.test(input.apiKey)) throw new Error(`A dedicated ${profile.name} Gemini API key is required`);
  const ensureWindow = () => {
    const at = clock();
    if (!isIso(at) || at < plan.from || at >= plan.to) throw new Error('Outside the frozen Reviewer dispatch window');
    return at;
  };
  ensureWindow();
  const root = assertSafePath(input.root), dir = assertSafePath(join(root, planId), root);
  mkdirSync(root, { recursive: true });
  mkdirSync(dir);
  writeFlushedFile(join(dir, 'request.json'), request);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${requestedModel}`;
  const send = (action: 'countTokens' | 'generateContent', body: Buffer, timeout: number) => transport(`${url}:${action}`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'x-goog-api-key': input.apiKey! },
    body: new Uint8Array(body), signal: AbortSignal.timeout(timeout),
  });
  let promptCountSha256: string | undefined;
  if (countRequest && plan.maximumPromptTokens !== undefined) {
    let observed: number | null = null, status: number | null = null, rawPin: string | null = null;
    try {
      const response = await send('countTokens', countRequest, 30_000);
      status = response.status;
      if (response.ok) {
        const bytes = await boundedBody(response);
        writeFlushedFile(join(dir, 'prompt-count-response.json'), bytes);
        rawPin = sha256Hex(bytes);
        observed = readPromptCount(bytes);
      } else { void response.body?.cancel().catch(() => {}); }
    } catch { /* Persist a failed preflight before refusing generation. */ }
    const receipt = encode(promptCountReceipt(request, countRequest, plan.maximumPromptTokens, observed, status, rawPin));
    writeFlushedFile(join(dir, 'prompt-count.json'), receipt);
    promptCountSha256 = sha256Hex(receipt);
    if (observed === null || observed > plan.maximumPromptTokens) throw new Error('Provider prompt count is unavailable or exceeds the frozen ceiling');
  }
  const ledgerFile = join(dir, 'usage.sqlite');
  const db = new Database(ledgerFile, { create: true, strict: true });
  const policy = JSON.stringify({ version: policyVersion, dailyMicros: rate.reserveMicros, models: { [requestedModel]: rate } });
  let outcome: Parameters<AgentUsageLedger['finish']>[1] = 'transport-error';
  let metadata: unknown, normalized: Predictions | null = null;
  let rawResponseSha256: string | null = null, responseId: string | null = null, httpStatus: number | null = null;
  let state = 'transport-error', attemptId: string;
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
    const ledger = new AgentUsageLedger(db, policy);
    const at = ensureWindow();
    const reservation = db.transaction(() => ledger.reserve(at.slice(0, 10), at, requestedModel, usageRole, 0)).immediate();
    attemptId = reservation.id;
    try {
      const response = await send('generateContent', request, 90_000);
      httpStatus = response.status;
      outcome = response.ok ? 'unverified-model' : 'http-error';
      state = response.ok ? 'unverified-response' : 'http-error';
      if (response.ok) {
        const bytes = await boundedBody(response);
        writeFlushedFile(join(dir, 'response.json'), bytes);
        rawResponseSha256 = sha256Hex(bytes);
        let body: unknown;
        try {
          body = parseCostInput(bytes);
          metadata = record(body)?.usageMetadata;
        } catch (error) {
          if (parseCostInput === strictJsonParse) throw error;
          // Recover model identity and answer text, but never price usage from a lossy parse.
          body = strictJsonParse(bytes);
        }
        if (record(body)?.modelVersion === responseModelVersion) outcome = 'response';
        const answer = providerAnswer(body, responseModelVersion, profile.parsePredictionBytes);
        responseId = answer.responseId;
        normalized = profile.bindPredictions(packet, answer.prediction, requestedModel, attemptId);
        state = 'captured';
      } else { void response.body?.cancel().catch(() => {}); }
    } catch {
      // A request may already have been billed. Keep the reservation and never retry here.
    } finally { ledger.finish(reservation, outcome, metadata); }
  } finally { db.close(); }
  const usageSha256 = digestFile(ledgerFile).sha256;
  const usage = readShadowModelCosts(ledgerFile, usageSha256, usageRole, plan.from, plan.to);
  if (usage.attempts.length !== 1 || usage.attempts[0].id !== attemptId) throw new Error('Reviewer ledger differs from the dispatch');
  const withinFrozenBudget = usage.costMicros === null ? null : BigInt(usage.costMicros) <= BigInt(plan.maximumCostMicros);
  if (plan.maximumPromptTokens !== undefined && state === 'captured') {
    if (withinFrozenBudget === null) state = 'usage-unverified';
    else if (!withinFrozenBudget || !withinTokenLimits(normalizeGeminiUsage(metadata), plan.maximumPromptTokens, maxOutputTokens)) state = 'budget-exceeded';
  }
  const predictions = normalized === null ? null : encode(normalized);
  if (predictions) writeFlushedFile(join(dir, 'predictions.json'), predictions);
  const receipt = {
    schema: `algory-${profile.name}-gemini-dispatch-v1`, state, packetSha256, packetFileSha256: input.packet.sha256,
    costPlanSha256: input.costPlan.sha256, rateCardSha256: input.rateCard.sha256, requestSha256: sha256Hex(request),
    model: requestedModel, responseModelVersion, attemptId, responseId, httpStatus, rawResponseSha256,
    predictionsFileSha256: predictions && sha256Hex(predictions), usageSha256, usageReceiptSha256: usage.sha256,
    costMicros: usage.costMicros, maximumCostMicros: plan.maximumCostMicros,
    withinFrozenBudget, ...(promptCountSha256 === undefined ? {} : { promptCountSha256 }),
    synthetic: profile.synthetic ?? true, approval: false, billedCostVerified: false,
  };
  const receiptBytes = encode(receipt);
  writeFlushedFile(join(dir, 'receipt.json'), receiptBytes);
  return { ...receipt, receiptFileSha256: sha256Hex(receiptBytes), directory: dir };
}

const reviewer = { name: 'reviewer', parsePacket: parseReviewerPacket, validateCostPlan: validateReviewerCostPlan,
  usageRole: reviewerUsageRole, bindPredictions: bindReviewerProviderPredictions,
  countPredictions: (predictions: ReturnType<typeof bindReviewerProviderPredictions>) => predictions.cases.length };

export function verifyWorkbenchReviewerDispatch(input: Inputs & { root: string; receiptSha256: string }, buildPrompt: Prompt) {
  const { packet, predictions, ...receipt } = verifyGeminiBenchmarkDispatch(input, buildPrompt, reviewer);
  return receipt;
}

export function dispatchWorkbenchReviewer(input: Inputs & { root: string; apiKey: string | undefined },
  buildPrompt: Prompt, transport?: Transport, clock?: () => string) {
  return dispatchGeminiBenchmark(input, buildPrompt, reviewer, transport, clock);
}
