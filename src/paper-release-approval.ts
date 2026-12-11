/** Offline authentication of a paper release decision against externally pinned operator identity. */
import { createPublicKey, verify } from 'node:crypto';
import { canonicalBytes, isIso, limitsDigest, parseManifestBytes, sha256Hex, strictJsonParse, verifyPaperReleaseManifest,
  type ReleaseManifest, type VerifyInput } from './paper-release-manifest';
import { inspectPaperOperatorKey, paperOperatorIdPattern, type PaperOperatorIdentity, type PaperOperatorKeys } from './paper-release-operator-keys';

const schema = 'algory-btc-paper-operator-approval-v1';
const hex = /^[a-f0-9]{64}$/;
export const MAX_APPROVAL_BYTES = 4096;
export const ED25519_PUBLIC_KEY_BYTES = 44;
export const ED25519_SIGNATURE_BYTES = 64;
type Proof = { approvalBytes: Uint8Array; publicKeyDer: Uint8Array; signature: Uint8Array };

function decisionBytes(manifest: ReleaseManifest, identity: PaperOperatorIdentity, fields: {
  manifestSha256: string; expectedChainHead: string | null; approvedAt: string; expiresAt: string; reviewSha256: string;
}) {
  return canonicalBytes({ schema, intent: 'approve-paper-candidate-version', operatorId: identity.operatorId,
    publicKeySha256: identity.publicKeySha256, ...fields, releaseId: manifest.releaseId, sequence: manifest.sequence,
    limitsSha256: limitsDigest(manifest.limits) });
}

function checkProofShape(proof: Proof, identity: PaperOperatorIdentity) {
  if (proof.publicKeyDer.byteLength !== ED25519_PUBLIC_KEY_BYTES || proof.signature.byteLength !== ED25519_SIGNATURE_BYTES ||
      proof.approvalBytes.byteLength > MAX_APPROVAL_BYTES || sha256Hex(proof.publicKeyDer) !== identity.publicKeySha256) {
    throw new Error('Approval signature or public key does not match its expected size and pin');
  }
}

function checkSignature(proof: Proof, expected: Uint8Array) {
  if (!Buffer.from(expected).equals(Buffer.from(proof.approvalBytes))) throw new Error('Signed approval differs from the required release decision');
  const der = Buffer.from(proof.publicKeyDer);
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519' || !key.export({ format: 'der', type: 'spki' }).equals(der) ||
      !verify(null, proof.approvalBytes, key, proof.signature)) throw new Error('Operator signature verification failed');
}

/** Historical proof binds a signed decision to its recorded release and approval time. */
export function verifyRecordedPaperOperatorApproval(manifest: ReleaseManifest, identity: PaperOperatorIdentity, proof: Proof, record: {
  manifestSha256: string; expectedChainHead: string | null; recordedAt: string; expiresAt: string;
}) {
  if (typeof identity.operatorId !== 'string' || !paperOperatorIdPattern.test(identity.operatorId)) throw new Error('Recorded operator identity differs');
  checkProofShape(proof, identity);
  const approval = strictJsonParse(proof.approvalBytes) as { approvedAt?: unknown; reviewSha256?: unknown } | null;
  if (!isIso(approval?.approvedAt) || typeof approval.reviewSha256 !== 'string' || !hex.test(approval.reviewSha256) ||
      !isIso(record.recordedAt) || !isIso(record.expiresAt) ||
      approval.approvedAt < manifest.validity.issuedAt || approval.approvedAt > record.recordedAt ||
      record.recordedAt >= record.expiresAt || record.expiresAt > manifest.validity.expiresAt) {
    throw new Error('Recorded approval contents or validity differ');
  }
  checkSignature(proof, decisionBytes(manifest, identity, {
    manifestSha256: record.manifestSha256, expectedChainHead: record.expectedChainHead, approvedAt: approval.approvedAt,
    expiresAt: record.expiresAt, reviewSha256: approval.reviewSha256,
  }));
}

/** Bytes for a separately authorized operator to inspect and sign offline. */
export function paperApprovalPayload(input: VerifyInput, identity: PaperOperatorIdentity, validThrough: string, keys?: PaperOperatorKeys) {
  if (!paperOperatorIdPattern.test(identity.operatorId) || !hex.test(identity.publicKeySha256) || !isIso(input.now) || !isIso(validThrough)) {
    throw new Error('Invalid approval identity or time');
  }
  if (keys) inspectPaperOperatorKey(keys, identity, { checkAt: input.now, approvedAt: input.now, approvalExpiresAt: validThrough });
  const review = verifyPaperReleaseManifest(input);
  if (review.status !== 'prequalified-pending-external-prerequisites') throw new Error('Blocked release has no signable approval payload');
  const { manifest } = parseManifestBytes(input.manifestBytes);
  if (!manifest || validThrough <= input.now || validThrough > manifest.validity.expiresAt) throw new Error('Approval validity exceeds release validity');
  const bytes = decisionBytes(manifest, identity, { approvedAt: input.now, expiresAt: validThrough,
    manifestSha256: input.expectedManifestSha256, expectedChainHead: input.expectedChainHead,
    reviewSha256: sha256Hex(canonicalBytes(review)) });
  return { bytes, sha256: sha256Hex(bytes) };
}

export function verifyPaperOperatorApproval(input: VerifyInput, identity: PaperOperatorIdentity, pinned: Proof, keys?: PaperOperatorKeys) {
  checkProofShape(pinned, identity);
  const decision = strictJsonParse(pinned.approvalBytes) as { approvedAt?: unknown; expiresAt?: unknown } | null;
  if (!isIso(input.now) || !isIso(decision?.approvedAt) || !isIso(decision.expiresAt) || input.now < decision.approvedAt || input.now >= decision.expiresAt) {
    throw new Error('Operator decision is expired or not yet valid');
  }
  const enrollment = keys ? inspectPaperOperatorKey(keys, identity, { checkAt: input.now, approvedAt: decision.approvedAt, approvalExpiresAt: decision.expiresAt }) : null;
  const expected = paperApprovalPayload({ ...input, now: decision.approvedAt }, identity, decision.expiresAt);
  checkSignature(pinned, expected.bytes);
  const current = verifyPaperReleaseManifest(input);
  if (current.status !== 'prequalified-pending-external-prerequisites') throw new Error('Signed paper release is currently blocked');
  return { schema: 'algory-btc-paper-operator-approval-check-v1', signatureVerified: true,
    operatorId: identity.operatorId, publicKeySha256: identity.publicKeySha256, approvalSha256: expected.sha256,
    manifestSha256: input.expectedManifestSha256, checkedAt: input.now, expiresAt: decision.expiresAt,
    ...(enrollment ? { enrollment } : {}), authority: current.authority, externalPrerequisites: current.externalPrerequisites } as const;
}
