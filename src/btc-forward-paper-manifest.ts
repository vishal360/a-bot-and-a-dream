/** Offline ID48 staging check. No caller-supplied pass receipt and no Paper session. */
import { createPublicKey, verify } from 'node:crypto';
import { resolve } from 'node:path';
import { readEvidenceFile } from '../scripts/lighter-acceptance-evidence';
import { inspectBtcForwardPaperEvidence } from './btc-forward-paper-evidence';
import { verifyRecordedBtcMarketMetadata } from './btc-input-lineage';
import { BTC_PREFLIGHT_INPUT_LIMITS, type BtcEvaluatorBinding } from './btc-preflight-binding';
import { parsePaperBtcExecution } from './paper-btc-execution';
import { units } from './paper-math';
import { canonicalBytes, canonicalJson, isIso, PAPER_RELEASE_FEE, RELEASE_POLICY, sha256Hex, strictJsonParse,
  type ReleaseManifest } from './paper-release-manifest';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES } from './paper-release-approval';
import { inspectPaperOperatorKey, paperOperatorIdPattern, type PaperOperatorKeys } from './paper-release-operator-keys';
import { validateHoldoutProtocol, type HoldoutProtocol } from './research-holdouts';
import { ResearchTrials } from './research-trials';
import { researchHash } from './research-lab';
import { assertSafePath } from './path-safety';

const schema = 'algory-btc-forward-paper-manifest-v1';
const intent = 'review-single-candidate-forward-paper-fixture';
const authority = Object.freeze({ paperAuthorized: false, ordersAuthorized: false, liveAuthorized: false, promotionAuthorized: false });
const hex = /^[a-f0-9]{64}$/;
export const FORWARD_MANIFEST_MAX_BYTES = 32 * 1024;
type EvidenceInput = Parameters<typeof inspectBtcForwardPaperEvidence>[0];
type Limits = ReleaseManifest['limits'];
type Proof = { bytes: Uint8Array; expectedSha256: string; keyDer: Uint8Array; signature: Uint8Array; keys: PaperOperatorKeys };
type Manifest = { schema: typeof schema; intent: typeof intent; operatorId: string; publicKeySha256: string;
  issuedAt: string; expiresAt: string; bindings: unknown; limits: Limits };
function exact(value: unknown, keys: string[]) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

/** Authentication alone establishes neither evidence eligibility nor staging. */
export function authenticateForwardFixtureIntent(proof: Proof, now: string) {
  if (!proof.bytes.length || proof.bytes.length > FORWARD_MANIFEST_MAX_BYTES || sha256Hex(proof.bytes) !== proof.expectedSha256) {
    throw new Error('Forward manifest differs from its retained byte pin');
  }
  const m = strictJsonParse(proof.bytes, 16) as Manifest;
  if (!exact(m, ['schema', 'intent', 'operatorId', 'publicKeySha256', 'issuedAt', 'expiresAt', 'bindings', 'limits']) ||
      m.schema !== schema || m.intent !== intent || typeof m.operatorId !== 'string' || !paperOperatorIdPattern.test(m.operatorId) ||
      typeof m.publicKeySha256 !== 'string' || !hex.test(m.publicKeySha256) || !Buffer.from(proof.bytes).equals(canonicalBytes(m))) {
    throw new Error('Expected a canonical single-candidate forward fixture intent');
  }
  const enrollment = inspectPaperOperatorKey(proof.keys, m, { checkAt: now, approvedAt: m.issuedAt, approvalExpiresAt: m.expiresAt });
  if (m.expiresAt > enrollment.enrollmentExpiresAt ||
      Date.parse(m.expiresAt) - Date.parse(m.issuedAt) > RELEASE_POLICY.maxValidityDays * 86_400_000) {
    throw new Error('Forward fixture intent exceeds its validity envelope');
  }
  if (proof.keyDer.length !== ED25519_PUBLIC_KEY_BYTES || proof.signature.length !== ED25519_SIGNATURE_BYTES ||
      sha256Hex(proof.keyDer) !== m.publicKeySha256) throw new Error('Forward signing key or signature differs');
  const key = createPublicKey({ key: Buffer.from(proof.keyDer), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' || !key.export({ type: 'spki', format: 'der' }).equals(proof.keyDer) ||
      !verify(null, proof.bytes, key, proof.signature)) throw new Error('Forward fixture intent signature failed');
  return m;
}

export function checkForwardFixtureLimits(limits: Limits, config: HoldoutProtocol['config'], maxAttemptsPerIntent: number) {
  const positive = (n: unknown) => typeof n === 'string' && /^[1-9][0-9]{0,15}$/.test(n);
  if (!exact(limits, ['maxOrderNotionalMicros', 'maxGrossNotionalMicros', 'maxDailyLossMicros', 'maxLeverage', 'maxOrdersPerHour']) ||
      !positive(limits.maxOrderNotionalMicros) || !positive(limits.maxGrossNotionalMicros) || !positive(limits.maxDailyLossMicros) ||
      limits.maxLeverage !== 1 || config.leverage !== 1 || !Number.isSafeInteger(limits.maxOrdersPerHour) ||
      limits.maxOrdersPerHour < 1 || limits.maxOrdersPerHour > maxAttemptsPerIntent) throw new Error('Invalid forward fixture risk envelope');
  const order = BigInt(limits.maxOrderNotionalMicros), gross = BigInt(limits.maxGrossNotionalMicros);
  const loss = BigInt(limits.maxDailyLossMicros), cash = units(config.capital, 6);
  if (order > units(config.notionalPerOrderUsd, 6) || order > gross || gross > cash || loss > gross ||
      order > BigInt(RELEASE_POLICY.maxOrderNotionalMicros) || gross > BigInt(RELEASE_POLICY.maxGrossNotionalMicros) ||
      loss > BigInt(RELEASE_POLICY.maxDailyLossMicros)) throw new Error('Forward fixture risk exceeds frozen capital, order size or Paper ceilings');
}

export function checkForwardFixtureBindings(claimed: unknown, expected: Record<string, unknown>) {
  if (!exact(claimed, Object.keys(expected))) throw new Error('Forward manifest evidence fields differ');
  for (const [field, value] of Object.entries(expected)) {
    if (canonicalJson((claimed as Record<string, unknown>)[field]) !== canonicalJson(value)) throw new Error('Forward binding differs: ' + field);
  }
}

/** Join original bytes by their immutable trial input pins; equivalent, reserialized JSON is not the same input. */
export function checkForwardFixtureSources(input: {
  lineageBytes: Uint8Array; snapshotBytes: Uint8Array; bindingBytes: Uint8Array; metadataBytes: Uint8Array;
}, pins: { lineageSha256?: string; snapshotSha256?: string; registrationId: string; protocolSha256: string; market: BtcEvaluatorBinding['market'] }) {
  const { lineageSha256, snapshotSha256, market } = pins;
  if (input.lineageBytes.length > 16 * 1024 || sha256Hex(input.lineageBytes) !== lineageSha256 ||
      input.snapshotBytes.length > 16 * 1024 || sha256Hex(input.snapshotBytes) !== snapshotSha256) throw new Error('Forward snapshot or lineage differs from the sealed trial');
  const lineage = strictJsonParse(input.lineageBytes) as { schema: string; registrationId: string; snapshotSha256: string; marketMetadata: { sha256: string } };
  const snapshot = strictJsonParse(input.snapshotBytes) as { schema: string; registrationId: string; protocolSha256: string;
    inputs: { role: string; sha256: string; bytes: number }[] };
  if (lineage.schema !== 'algory-btc-input-lineage-v1' || lineage.registrationId !== pins.registrationId ||
      lineage.snapshotSha256 !== snapshotSha256 || snapshot.schema !== 'algory-btc-input-snapshot-v1' ||
      snapshot.registrationId !== pins.registrationId || snapshot.protocolSha256 !== pins.protocolSha256) throw new Error('Forward source registration differs');
  const bindingSha256 = sha256Hex(input.bindingBytes);
  const rows = snapshot.inputs.filter(row => row.role === 'binding');
  if (rows.length !== 1 || rows[0].sha256 !== bindingSha256 || rows[0].bytes !== input.bindingBytes.length) throw new Error('Forward binding differs from retained snapshot bytes');
  const metadata = verifyRecordedBtcMarketMetadata({ bytes: input.metadataBytes, expectedSha256: lineage.marketMetadata.sha256 });
  if (canonicalJson(metadata) !== canonicalJson(lineage.marketMetadata)) throw new Error('Forward metadata differs from the retained lineage');
  checkForwardMarket(metadata, market);
  return { snapshotSha256, lineageSha256, bindingSha256, marketMetadata: metadata };
}

function checkForwardMarket(metadata: ReturnType<typeof verifyRecordedBtcMarketMetadata>, market: BtcEvaluatorBinding['market']) {
  if (metadata.quoteDecimals !== 6 ||
      metadata.priceDecimals !== market.priceDecimals || metadata.sizeDecimals !== market.sizeDecimals ||
      units(metadata.minBaseAmount, market.sizeDecimals) !== units(market.minBaseAmount, market.sizeDecimals) ||
      units(metadata.minQuoteAmount, 6) !== units(market.minQuoteAmount, 6)) throw new Error('Forward market differs from the frozen metadata');
}

/** The acceptance and holdout captures may differ in bytes, but not in BTC precision or minimums. */
export async function checkForwardFixtureFeed(root: string, feed: { ref: string; sha256: string }, market: BtcEvaluatorBinding['market']) {
  const match = /^acceptance:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(feed.ref);
  if (!match) throw new Error('Expected a registered acceptance run ID');
  const dir = resolve(root, 'data/acceptance', match[1]);
  const report = await readEvidenceFile(dir, 'report.json');
  if (report.hash.sha256 !== feed.sha256) throw new Error('Acceptance report differs from the registration');
  const body = strictJsonParse(report.bytes) as { artifacts: { file: string; sha256: string; bytes: number }[] };
  const rows = body.artifacts.filter(row => row.file === 'metadata.json');
  const metadata = await readEvidenceFile(dir, 'metadata.json');
  if (rows.length !== 1 || rows[0].bytes !== metadata.hash.bytes || rows[0].sha256 !== metadata.hash.sha256) {
    throw new Error('Acceptance metadata differs from the registered report');
  }
  checkForwardMarket(verifyRecordedBtcMarketMetadata({ bytes: metadata.bytes, expectedSha256: rows[0].sha256 }), market);
  return { ...feed, metadataSha256: metadata.hash.sha256 };
}

export async function inspectBtcForwardPaperManifest(input: EvidenceInput & {
  proof: Proof; now: string; snapshotBytes: Uint8Array; lineageBytes: Uint8Array; metadataBytes: Uint8Array;
}) {
  const { registryPath, registrationId, repositoryRoot, now } = input;
  const manifest = authenticateForwardFixtureIntent(input.proof, now);
  const selected = manifest.bindings as Record<string, unknown> | null;
  if (selected?.registrationId !== registrationId || selected.protocolSha256 !== input.protocolSha256 ||
      selected.resultSha256 !== input.resultSha256) throw new Error('Forward intent differs from the requested registration, protocol or result pin');
  if (!(input.bindingBytes instanceof Uint8Array) || !input.bindingBytes.length || input.bindingBytes.length > BTC_PREFLIGHT_INPUT_LIMITS.binding) {
    throw new Error('Forward evaluator binding must be a bounded file');
  }
  const bindingBytes = Buffer.from(input.bindingBytes);
  const base = { schema: 'algory-btc-forward-paper-manifest-check-v1', manifestSha256: input.proof.expectedSha256, authority };
  const handoff = await inspectBtcForwardPaperEvidence({ ...input, bindingBytes });
  if (handoff.status === 'blocked') return { ...base, status: 'blocked' as const, reason: handoff.reason };
  const registry = new ResearchTrials(assertSafePath(registryPath), { readonly: true });
  try {
    const { registration, use } = registry.holdout(registrationId);
    const { protocol } = registration;
    const trial = registry.get(handoff.trialId);
    const { kind, refs, evaluationHash, ...evaluation } = trial.identity;
    if (researchHash(evaluation) !== handoff.evaluationHash || refs?.holdoutRegistration !== registration.id ||
        trial.candidates.length !== 1 || researchHash(trial.candidates) !== registration.candidateSha256 ||
        researchHash(protocol.config) !== registration.configSha256 || canonicalJson(evaluation.config) !== canonicalJson(protocol.config) ||
        registration.engineSha256 !== protocol.engine.hash) throw new Error('Forward trial and registration identity differ');
    const { ordinal, configId, ...candidate } = trial.candidates[0];
    if (canonicalJson(candidate) !== canonicalJson(handoff.candidate)) throw new Error('Forward candidate differs from the admitted trial');
    if (validateHoldoutProtocol(protocol).protocolSha256 !== handoff.protocolSha256 || protocol.candidates.length !== 1 ||
        use?.trialGroupId !== trial.id || trial.evaluationHash !== handoff.evaluationHash || !registry.verify(trial.id) ||
        trial.terminal?.resultSha256 !== handoff.resultSha256 || !isIso(trial.terminal.recordedAt) ||
        trial.terminal.recordedAt > manifest.issuedAt) throw new Error('Forward intent must follow the same sealed single-candidate registration');
    const feed = protocol.gates['sustained-feed'];
    if (feed.status !== 'satisfied' || feed.evidence.length !== 1) throw new Error('Expected one registered, verified BTC feed acceptance report');
    const sources = checkForwardFixtureSources({ ...input, bindingBytes }, {
      lineageSha256: trial.inputs.find(row => row.role === 'input-lineage')?.sha256,
      snapshotSha256: trial.inputs.find(row => row.role === 'input-manifest')?.sha256,
      registrationId: registration.id, protocolSha256: registration.protocolSha256, market: handoff.market,
    });
    const market = handoff.market;
    const { policy } = handoff;
    // Check representability in the actual scoped Paper IOC contract; no order is constructed or submitted.
    parsePaperBtcExecution({ ...market, maximumQuantity: policy.orderQuantity, deadlineMs: Date.parse(manifest.expiresAt),
      latencyMs: policy.latencyMs, maxQuoteAgeMs: policy.maxQuoteAgeMs, adverseCapBps: policy.adverseCapBps, maxDepthLevels: policy.maxDepthLevels });
    checkForwardFixtureLimits(manifest.limits, protocol.config, policy.maxAttemptsPerIntent);
    const binding = strictJsonParse(bindingBytes) as BtcEvaluatorBinding;
    const feedAcceptance = await checkForwardFixtureFeed(repositoryRoot, feed.evidence[0], market);
    checkForwardFixtureBindings(manifest.bindings, {
      registrationId: registration.id, protocolSha256: handoff.protocolSha256, trialId: trial.id, resultSha256: handoff.resultSha256,
      evaluationHash: handoff.evaluationHash, engineSha256: handoff.engineSha256, evaluatorPlanSha256: handoff.evaluatorPlanSha256,
      ...sources, evaluator: binding.evaluator, candidate: handoff.candidate, venue: handoff.venue,
      feedAcceptance, fee: PAPER_RELEASE_FEE, policy,
    });
    return { ...base, status: 'fixture-manifest-verified' as const, registrationId: registration.id, trialId: trial.id,
      operatorId: manifest.operatorId, checkedAt: now, expiresAt: manifest.expiresAt };
  } finally { registry.close(); }
}
