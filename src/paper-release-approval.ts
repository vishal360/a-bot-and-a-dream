/** Offline authentication of a paper release decision against externally pinned operator identity. */
import { createPublicKey, verify } from 'node:crypto';
import { canonicalBytes, isIso, limitsDigest, parseManifestBytes, sha256Hex, strictJsonParse, verifyPaperReleaseManifest,
  type VerifyInput } from './paper-release-manifest';

const schema = 'algory-btc-paper-operator-approval-v1';
const hex = /^[a-f0-9]{64}$/;
const operatorPattern = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const MAX_APPROVAL_BYTES = 4096;
export const ED25519_PUBLIC_KEY_BYTES = 44;
export const ED25519_SIGNATURE_BYTES = 64;
type Identity = { operatorId: string; publicKeySha256: string };

/** Bytes for a separately authorized operator to inspect and sign offline. */
export function paperApprovalPayload(input: VerifyInput, identity: Identity, validThrough: string) {
  if (!operatorPattern.test(identity.operatorId) || !hex.test(identity.publicKeySha256) || !isIso(input.now) || !isIso(validThrough)) {
    throw new Error('Invalid approval identity or time');
  }
  const review = verifyPaperReleaseManifest(input);
  if (review.status !== 'prequalified-pending-external-prerequisites') throw new Error('Blocked release has no signable approval payload');
  const { manifest } = parseManifestBytes(input.manifestBytes);
  if (!manifest || validThrough <= input.now || validThrough > manifest.validity.expiresAt) throw new Error('Approval validity exceeds release validity');
  const bytes = canonicalBytes({ schema, intent: 'approve-paper-candidate-version', operatorId: identity.operatorId,
    publicKeySha256: identity.publicKeySha256, approvedAt: input.now, expiresAt: validThrough,
    manifestSha256: input.expectedManifestSha256, expectedChainHead: input.expectedChainHead,
    releaseId: manifest.releaseId, sequence: manifest.sequence, reviewSha256: sha256Hex(canonicalBytes(review)),
    limitsSha256: limitsDigest(manifest.limits) });
  return { bytes, sha256: sha256Hex(bytes) };
}

export function verifyPaperOperatorApproval(input: VerifyInput, identity: Identity, pinned: {
  approvalBytes: Uint8Array; publicKeyDer: Uint8Array; signature: Uint8Array;
}) {
  if (pinned.publicKeyDer.byteLength !== ED25519_PUBLIC_KEY_BYTES || pinned.signature.byteLength !== ED25519_SIGNATURE_BYTES ||
      pinned.approvalBytes.byteLength > MAX_APPROVAL_BYTES || sha256Hex(pinned.publicKeyDer) !== identity.publicKeySha256) {
    throw new Error('Approval signature or public key does not match its expected size and pin');
  }
  const decision = strictJsonParse(pinned.approvalBytes) as { approvedAt?: unknown; expiresAt?: unknown } | null;
  if (!isIso(input.now) || !isIso(decision?.approvedAt) || !isIso(decision.expiresAt) || input.now < decision.approvedAt || input.now >= decision.expiresAt) {
    throw new Error('Operator decision is expired or not yet valid');
  }
  const expected = paperApprovalPayload({ ...input, now: decision.approvedAt }, identity, decision.expiresAt);
  if (!Buffer.from(expected.bytes).equals(Buffer.from(pinned.approvalBytes))) throw new Error('Signed approval differs from the required release decision');
  const key = createPublicKey({ key: Buffer.from(pinned.publicKeyDer), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, pinned.approvalBytes, key, pinned.signature)) throw new Error('Operator signature verification failed');
  const current = verifyPaperReleaseManifest(input);
  if (current.status !== 'prequalified-pending-external-prerequisites') throw new Error('Signed paper release is currently blocked');
  return { schema: 'algory-btc-paper-operator-approval-check-v1', signatureVerified: true,
    operatorId: identity.operatorId, publicKeySha256: identity.publicKeySha256, approvalSha256: expected.sha256,
    manifestSha256: input.expectedManifestSha256, checkedAt: input.now, expiresAt: decision.expiresAt,
    authority: current.authority, externalPrerequisites: current.externalPrerequisites } as const;
}
