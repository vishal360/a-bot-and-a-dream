/** Strict, signed review of one BTC scoring admission. No execution or release authority. */
import { createPublicKey, verify } from 'node:crypto';
import { canonicalBytes, isIso, sha256Hex, strictJsonParse } from './paper-release-manifest';
import { fundingPayment } from './paper-ledger';
import { units } from './paper-math';
import { parseUtcWindow, type HoldoutProtocol } from './research-holdouts';
import { accountRateMatchesPublicPercent, positionFundingRows, publicFundingRows } from '../scripts/lighter-funding-evidence';
import { qualifyStageA, STAGE_A_QUALIFICATION_SCHEMA } from '../scripts/btc-stage-a';

const SHA = /^[a-f0-9]{64}$/;
const ATOMS = /^-?(?:0|[1-9]\d{0,15})$/;
const HOUR = 3600;
const PRODUCT_UNITS_PER_MICRO = 10n ** 10n; // 8-decimal inventory times 8-decimal USDC value.
const REVIEW_MAX_BYTES = 12 * 1024;
const MATERIAL_MAX_BYTES = 4 * 1024 * 1024;
const objectKeys = (v: unknown, keys: readonly string[]) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
function pinned(bytes: Uint8Array, sha: string, limit = MATERIAL_MAX_BYTES) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > limit || !SHA.test(sha) || sha256Hex(bytes) !== sha) {
    throw new Error('Holdout evidence differs from its exact-byte pin');
  }
  return strictJsonParse(bytes, 16);
}

function signedMicros(value: string) {
  return value.startsWith('-') ? -units(value.slice(1), 6) : units(value, 6);
}

export type BtcSettlementEvidence = { manifest: Uint8Array; pages: Uint8Array[]; publicHistory: Uint8Array; orderingWitness: Uint8Array };

/** Checks arithmetic and retained page identity. The signed reviewer corroborates authentication,
 * completeness, ordering provenance and account attribution of the private evidence. */
export function verifyBtcSettlementEvidence(input: BtcSettlementEvidence, expected: string, before: string) {
  const value = pinned(input.manifest, expected, 256 * 1024) as { schema: string; marketId: number; symbol: string; feeTier: string;
    accountSha256: string; accountSettlementVerified: boolean; observedAt: string; boundaryPolicy: string; rounding: string; finalityLagSeconds: number;
    publicHistorySha256: string; orderingWitnessSha256: string; pageSha256: string[];
    boundarySamples: { timestamp: number; beforeAtoms: string; atBoundaryDeltaAtoms: string }[] };
  if (!objectKeys(value, ['schema', 'marketId', 'symbol', 'feeTier', 'accountSha256', 'accountSettlementVerified', 'observedAt',
      'boundaryPolicy', 'rounding', 'finalityLagSeconds', 'publicHistorySha256', 'orderingWitnessSha256', 'pageSha256', 'boundarySamples']) ||
      value.schema !== 'algory-lighter-btc-settlement-corroboration-v1' || value.marketId !== 1 || value.symbol !== 'BTC' || value.feeTier !== 'standard' ||
      value.accountSettlementVerified !== true || !SHA.test(value.accountSha256) || !isIso(value.observedAt) || !isIso(before) || value.observedAt > before ||
      value.boundaryPolicy !== 'pre-boundary-inventory' || value.rounding !== 'floor-micros' ||
      !Number.isSafeInteger(value.finalityLagSeconds) || value.finalityLagSeconds < HOUR ||
      !Array.isArray(value.pageSha256) || value.pageSha256.length < 1 || value.pageSha256.length > 16 ||
      value.pageSha256.length !== input.pages.length || new Set(value.pageSha256).size !== input.pages.length ||
      !Array.isArray(value.boundarySamples) || value.boundarySamples.length < 48 || value.boundarySamples.length > 750) {
    throw new Error('Settlement evidence must corroborate at least 48 BTC Standard boundaries under the model');
  }
  // Ordering witness bytes can be a private document or a transcript. Their digest
  // is part of the reviewed settlement manifest, independently of its media format.
  if (!input.orderingWitness.byteLength || input.orderingWitness.byteLength > MATERIAL_MAX_BYTES ||
      sha256Hex(input.orderingWitness) !== value.orderingWitnessSha256) throw new Error('Settlement ordering witness pin mismatch');
  const history = new Map(publicFundingRows(pinned(input.publicHistory, value.publicHistorySha256)).map(row => [row.timestamp, row]));
  const cursors = new Set<string>();
  const accounts = input.pages.flatMap((page, index) => {
    const body = pinned(page, value.pageSha256[index]) as { next_cursor?: string | null } | null;
    const next = body?.next_cursor ?? '';
    // Match the collector's null terminal convention without changing the pinned bytes.
    const rows = positionFundingRows(body?.next_cursor === null ? { ...body, next_cursor: undefined } : body, [1]);
    if (next) {
      if (!rows.length || !/^[\x21-\x7e]{1,2048}$/.test(next) || cursors.has(next)) {
        throw new Error('Invalid or repeated settlement continuation cursor');
      }
      if (index === input.pages.length - 1) throw new Error('Settlement continuation cursor lacks its next page');
      cursors.add(next);
    } else if (index < input.pages.length - 1) {
      throw new Error('Unexpected settlement page after terminal cursor');
    }
    return rows;
  });
  const accountByHour = new Map(accounts.map(row => [row.timestamp, row]));
  if (accountByHour.size !== accounts.length || new Set(accounts.map(row => row.funding_id)).size !== accounts.length) {
    throw new Error('Settlement evidence repeats an account boundary or funding event');
  }
  const signs = new Set<bigint>();
  let zeroRate = false, distinguishesOrdering = false;
  let distinguishesCredit = false, distinguishesDebit = false;
  let comparedAccountRows = 0;
  let previous = 0;
  const observedSecond = Date.parse(value.observedAt) / 1000;
  for (const sample of value.boundarySamples) {
    if (!objectKeys(sample, ['timestamp', 'beforeAtoms', 'atBoundaryDeltaAtoms']) || !Number.isSafeInteger(sample.timestamp) ||
        sample.timestamp <= previous || (previous > 0 && sample.timestamp !== previous + HOUR) || sample.timestamp % HOUR !== 0 ||
        sample.timestamp > observedSecond - value.finalityLagSeconds || typeof sample.beforeAtoms !== 'string' ||
        typeof sample.atBoundaryDeltaAtoms !== 'string' || !ATOMS.test(sample.beforeAtoms) || !ATOMS.test(sample.atBoundaryDeltaAtoms)) {
      throw new Error('Settlement must cover consecutive final UTC boundaries and exact inventory atoms');
    }
    previous = sample.timestamp;
    const held = BigInt(sample.beforeAtoms), delta = BigInt(sample.atBoundaryDeltaAtoms), row = history.get(sample.timestamp);
    if (!row) throw new Error('Missing public funding value for a reviewed account boundary');
    const amount = fundingPayment(held, row.value, row.direction), account = accountByHour.get(sample.timestamp);
    if (account && (held === 0n || account.position_side !== (held > 0n ? 'long' : 'short') ||
        units(account.position_size, 8) !== (held < 0n ? -held : held) || Number(account.discount) !== 0 || signedMicros(account.change) !== amount)) {
      throw new Error('Account funding disagrees with inventory, discount or modeled quote micros');
    }
    if (!account && amount !== 0n) throw new Error('Missing account funding for a nonzero cash flow');
    signs.add(held === 0n ? 0n : held > 0n ? 1n : -1n);
    const valueAtoms = units(row.value, 8);
    if (held !== 0n && valueAtoms === 0n) zeroRate = true;
    if (account) {
      if (!accountRateMatchesPublicPercent(account.rate, row)) throw new Error('Account funding rate disagrees with public percent or payer');
      comparedAccountRows++;
      const product = (row.direction === 'long' ? -held : held) * valueAtoms;
      // Measured from the signed floor, strictly above half excludes every nearest tie policy.
      const aboveFloor = product - amount * PRODUCT_UNITS_PER_MICRO;
      if (2n * aboveFloor > PRODUCT_UNITS_PER_MICRO) {
        if (product > 0n) distinguishesCredit = true;
        if (product < 0n) distinguishesDebit = true;
      }
    }
    if (account && delta && fundingPayment(held + delta, row.value, row.direction) !== amount) distinguishesOrdering = true;
  }
  if (signs.size !== 3 || !zeroRate || !distinguishesOrdering) throw new Error('Settlement did not exercise long, short, flat, zero-value and distinguishing boundary-fill cases');
  if (!distinguishesCredit || !distinguishesDebit) {
    throw new Error('Settlement must distinguish floor rounding on both fractional credit and debit account rows');
  }
  return { sha256: expected, boundaries: value.boundarySamples.length, accountRows: comparedAccountRows, finalityLagSeconds: value.finalityLagSeconds } as const;
}

export type BtcCandidateReview = { bytes: Uint8Array; stageADirectory: string };
export function verifyBtcCandidateReview(input: BtcCandidateReview, protocol: HoldoutProtocol, registryPath: string, beforeMs: number) {
  const expected = protocol.btcStageAQualificationSha256;
  if (!expected) throw new Error('The production protocol must pin the Stage A qualification');
  const claimed = pinned(input.bytes, expected, 64 * 1024) as { schema?: string; planSha256?: string } | null;
  if (claimed?.schema !== STAGE_A_QUALIFICATION_SCHEMA || typeof claimed.planSha256 !== 'string' || !SHA.test(claimed.planSha256)) {
    throw new Error('Stage B requires an audited Stage A v2 qualification');
  }
  const { qualification: q, bytes, sha256 } = qualifyStageA(input.stageADirectory, claimed.planSha256, registryPath);
  const window = parseUtcWindow(protocol.window), [candidate] = protocol.candidates;
  if (sha256 !== expected || !bytes.equals(Buffer.from(input.bytes))) throw new Error('Stage A qualification differs from the reproduced seals');
  if (!window || !Number.isFinite(beforeMs) || q.confirmationWindow.toMs > Math.min(beforeMs, window.startMs) ||
      Date.parse(q.confirmationSealedAt) > beforeMs || protocol.candidates.length !== 1 || candidate.strategyId !== q.ruleId ||
      Object.keys(candidate.params).length !== 0 || candidate.artifactHash !== q.ruleSha256) {
    throw new Error('Stage A chronology or exact rule source does not qualify this Stage B candidate');
  }
  return Object.freeze({ qualificationSha256: sha256, developmentTrialId: q.developmentTrialId, developmentResultSha256: q.developmentResultSha256,
    confirmationTrialId: q.confirmationTrialId, confirmationResultSha256: q.confirmationResultSha256 });
}

export type BtcReviewFacts = { registrationId: string; protocolSha256: string; engineSha256: string; window: string;
  manifestSha256: string; lineageSha256: string; settlementSha256: string; candidateReviewSha256: string };

export function btcHoldoutReviewBytes(facts: BtcReviewFacts, reviewKeySha256: string, reviewedAt: string, expiresAt: string) {
  return canonicalBytes({ schema: 'algory-btc-holdout-admission-review-v1', ...facts, reviewKeySha256, reviewedAt, expiresAt,
    priorAccessVerified: true, executionCoverageQualified: true, accountSettlementVerified: true, purpose: 'score-this-holdout-once' });
}

export type SignedBtcReview = { bytes: Uint8Array; keyDer: Uint8Array; signature: Uint8Array; keySha256: string };
export function verifyBtcHoldoutReview(input: SignedBtcReview, facts: BtcReviewFacts, now: string) {
  if (input.bytes.byteLength > REVIEW_MAX_BYTES || input.signature.byteLength !== 64 || input.keyDer.byteLength !== 44 ||
      !SHA.test(input.keySha256) || sha256Hex(input.keyDer) !== input.keySha256) throw new Error('BTC review signature material does not match its independently pinned key');
  const value = strictJsonParse(input.bytes) as { reviewedAt?: string; expiresAt?: string } | null;
  const window = parseUtcWindow(facts.window);
  if (!window || !isIso(now) || !isIso(value?.reviewedAt) || !isIso(value.expiresAt) ||
      Date.parse(value.reviewedAt) < window.endMs || value.reviewedAt > now || now >= value.expiresAt) {
    throw new Error('BTC custody review must cover the closed window and remain valid at admission');
  }
  const canonical = btcHoldoutReviewBytes(facts, input.keySha256, value.reviewedAt, value.expiresAt);
  const key = createPublicKey({ key: Buffer.from(input.keyDer), format: 'der', type: 'spki' });
  if (!Buffer.from(input.bytes).equals(Buffer.from(canonical)) || key.asymmetricKeyType !== 'ed25519' || !verify(null, canonical, key, input.signature)) {
    throw new Error('BTC custody signature or reviewed evidence binding differs');
  }
  return { sha256: sha256Hex(canonical), signedEnvelopeSha256: sha256Hex(Buffer.concat([canonical, Buffer.from(input.signature)])),
    expiresAt: value.expiresAt, reviewedAt: value.reviewedAt } as const;
}
